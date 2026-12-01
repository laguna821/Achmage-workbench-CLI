import type { IncomingMessage, ServerResponse } from "node:http";
import type { MissionInput } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { MissionPatch, MissionService } from "./missions.ts";

// `/api/experts/:id/missions…` (0.5.7 C3), reached through the experts' route file (expert-http.ts) behind the same
// token check. A paired phone may read missions and pause / resume one (devices/scope.ts); it never creates, edits,
// ends, schedules or runs one. No route writes a mission's grant (`attachGrant` is for gateway callers only).
//
//   GET    /api/experts/:id/missions                          → { missions: Mission[] }
//   POST   /api/experts/:id/missions          MissionInput    → 201 Mission
//   GET    /api/experts/:id/missions/:mid                     → MissionView { mission, schedules, runs }
//   PATCH  /api/experts/:id/missions/:mid     { expectedRevision, ...MissionInput fields } → Mission
//   POST   /api/experts/:id/missions/:mid/pause|resume|end   { expectedRevision } → Mission
//   POST   /api/experts/:id/missions/:mid/schedules  { when, policy? } → 201 Schedule
//   POST   /api/experts/:id/missions/:mid/run                 → 202 { run: MissionRun, receipt: CommandReceipt }
//   GET    /api/experts/:id/missions/:mid/runs[?limit=]       → { runs: MissionRun[] }
//   POST   /api/experts/:id/missions/:mid/rig-tick            → MissionView   (only with WORKBENCH_MISSIONS_RIG=1; else 404)

async function readJson(req: IncomingMessage, limit = 32_000): Promise<Record<string, unknown>> {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

const FIELDS = ["purpose", "sources", "wakeOn", "precheck", "notifyWhen", "autonomy", "reviewAt", "projects"] as const;

/** Only the fields a person writes: anything else in the body (a grant, a state, a conversation) is not read. */
function patchOf(body: Record<string, unknown>): MissionPatch {
  const patch: Record<string, unknown> = {};
  for (const key of FIELDS) if (key in body) patch[key] = body[key];
  return patch as MissionPatch;
}

/** `parts`: the path after `/api/experts/`, already split (`[id, "missions", …]`). False when not one of these routes. */
export async function handleMissions(missions: MissionService, expertId: string, rest: string[], req: IncomingMessage, res: ServerResponse, url: URL, options: { rigTick?: boolean } = {}): Promise<boolean> {
  const method = req.method ?? "GET";
  const [missionId, action] = rest as [string | undefined, string | undefined];
  if (missionId === undefined) {
    if (method === "GET") return (sendJson(res, 200, { missions: missions.list(expertId) }), true);
    if (method === "POST") return (sendJson(res, 201, missions.create(expertId, patchOf(await readJson(req)) as MissionInput)), true);
    return false;
  }
  if (rest.length === 1) {
    if (method === "GET") return (sendJson(res, 200, missions.view(expertId, missionId)), true);
    if (method === "PATCH") { const body = await readJson(req); return (sendJson(res, 200, missions.update(expertId, missionId, patchOf(body), body.expectedRevision)), true); }
    return false;
  }
  if (rest.length !== 2) return false;
  if ((action === "pause" || action === "resume" || action === "end") && method === "POST") {
    const body = await readJson(req, 1_000);
    return (sendJson(res, 200, missions[action](expertId, missionId, body.expectedRevision)), true);
  }
  if (action === "schedules" && method === "POST") {
    const body = await readJson(req, 4_000);
    return (sendJson(res, 201, missions.addSchedule(expertId, missionId, { when: body.when, policy: body.policy as never })), true);
  }
  // scripts/missions-check.ts only: the mission's schedules are due now and the schedules tick once (a real tick).
  if (options.rigTick && action === "rig-tick" && method === "POST") return (sendJson(res, 200, await missions.rigTick(expertId, missionId)), true);
  if (action === "run" && method === "POST") return (sendJson(res, 202, await missions.runNow(expertId, missionId)), true);
  if (action === "runs" && method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? 50);
    return (sendJson(res, 200, { runs: missions.runs(expertId, missionId, Number.isFinite(limit) ? limit : 50) }), true);
  }
  return false;
}
