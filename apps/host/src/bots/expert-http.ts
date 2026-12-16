import type { IncomingMessage, ServerResponse } from "node:http";
import type { ExpertInput, Provider } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { ExpertPatch, ExpertService } from "./experts.ts";
import { handleMissions } from "./mission-http.ts";
import type { MissionService } from "./missions.ts";

// `/api/experts/*` (0.5.7): experts as the screens and a paired phone reach them. Mounted by http.ts behind the same
// token check as every other management route (no engine holds that token). A paired phone may read experts and take
// or drop candidates (devices/scope.ts); it never creates or retires one. Since 0.5.8 (54c) a phone that holds EVERY project,
// with 「AI 요청 승인」, may edit the role note (the same revision check as the PC); any other phone reads it only. There is no route that offers a
// memory candidate: that is the engine tool's way in (`ExpertService.offer`), and nothing an engine sends over HTTP
// writes the memory.
//
//   GET    /api/experts                                   → { experts: Expert[] }
//   POST   /api/experts                ExpertInput        → 201 ExpertView
//   POST   /api/experts/promote        { profileId, name? } → 201 ExpertView
//   GET    /api/experts/:id                               → ExpertView
//   PATCH  /api/experts/:id            { expectedRevision, name?, provider?, model?, effort?, skills? } → ExpertView
//   POST   /api/experts/:id/pause|retire|restore  { expectedRevision } → ExpertView
//   GET    /api/experts/:id/role                          → { text, revision, path }
//   PUT    /api/experts/:id/role       { text, expectedRevision } → { text, revision, path }
//   POST   /api/experts/:id/desk       { provider? }      → { session }
//   POST   /api/experts/:id/references { kind: folder|file, path } → ExpertView   (0.6.4 E1: 참고 자료)
//   DELETE /api/experts/:id/references/:refId             → ExpertView
//   POST   /api/experts/:id/memory/candidates/:cid/take   → ExpertView
//   POST   /api/experts/:id/memory/candidates/:cid/drop   → ExpertView
//   POST   /api/experts/:id/memory/candidates/take-all    → ExpertView
//   PUT    /api/experts/:id/memory/lines/:index  { before, text, expectedRevision } → ExpertView
//   DELETE /api/experts/:id/memory/lines/:index  { before, expectedRevision }       → ExpertView
//   POST   /api/experts/:id/memory/changes/:changeId/undo → ExpertView
//   …      /api/experts/:id/missions…                     → mission-http.ts (0.5.7 C3: standing missions)

async function readJson(req: IncomingMessage, limit = 64_000): Promise<Record<string, unknown>> {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

const PROVIDERS = new Set(["claude", "codex", "gemini"]);
const providerOf = (value: unknown): Provider | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !PROVIDERS.has(value)) throw new HttpError(400, "invalid_provider", "지원하지 않는 엔진입니다.");
  return value as Provider;
};

function patchOf(body: Record<string, unknown>): ExpertPatch {
  const patch: ExpertPatch = {};
  if (typeof body.name === "string") patch.name = body.name;
  if ("provider" in body) patch.provider = body.provider === null ? null : providerOf(body.provider) ?? null;
  for (const key of ["model", "effort"] as const) if (key in body) patch[key] = typeof body[key] === "string" ? (body[key] as string) : null;
  if ("skills" in body) patch.skills = body.skills as string[];
  return patch;
}

/**
 * Handle one expert request; false when the path is not one of these routes. A memory candidate is offered only by the
 * engine tool `workbench-bot remember` in an expert's conversation (0.5.7 D1, bots/case-tool.ts): no route offers one
 * (the stand-in rig's route of C2 is gone).
 */
export async function handleExperts(experts: ExpertService, req: IncomingMessage, res: ServerResponse, url: URL, options: { missions?: MissionService | null; missionsRig?: boolean } = {}): Promise<boolean> {
  const method = req.method ?? "GET";
  const parts = url.pathname.replace(/^\/api\/experts\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (!parts.length) {
    if (method === "GET") return (sendJson(res, 200, { experts: experts.list() }), true);
    if (method === "POST") return (sendJson(res, 201, experts.create(await readJson(req) as unknown as ExpertInput)), true);
    return false;
  }
  if (parts[0] === "promote" && parts.length === 1 && method === "POST") {
    const body = await readJson(req, 4_000);
    return (sendJson(res, 201, experts.promote(String(body.profileId ?? ""), typeof body.name === "string" ? body.name : undefined)), true);
  }
  const [id, part, a, b, c] = parts as [string, string | undefined, string | undefined, string | undefined, string | undefined];
  if (part === "missions" && options.missions) return handleMissions(options.missions, id, parts.slice(2), req, res, url, { rigTick: options.missionsRig === true });
  if (part === undefined) {
    if (method === "DELETE") return (sendJson(res, 200, experts.deleteRetired(id, (await readJson(req, 1_000)).expectedRevision)), true);
    if (method === "GET") return (sendJson(res, 200, experts.view(id)), true);
    if (method === "PATCH") { const body = await readJson(req, 8_000); return (sendJson(res, 200, experts.update(id, patchOf(body), body.expectedRevision)), true); }
    return false;
  }
  if ((part === "pause" || part === "retire" || part === "restore") && parts.length === 2 && method === "POST") {
    const body = await readJson(req, 1_000);
    return (sendJson(res, 200, experts[part](id, body.expectedRevision)), true);
  }
  if (part === "role" && parts.length === 2) {
    if (method === "GET") return (sendJson(res, 200, experts.role(id)), true);
    if (method === "PUT") { const body = await readJson(req, 200_000); return (sendJson(res, 200, experts.writeRole(id, body.text, body.expectedRevision)), true); }
    return false;
  }
  if (part === "desk" && parts.length === 2 && method === "POST") {
    const body = await readJson(req, 1_000);
    return (sendJson(res, 200, { session: experts.desk(id, providerOf(body.provider)) }), true);
  }
  if (part === "references") {
    if (parts.length === 2 && method === "POST") { const body = await readJson(req, 4_000); return (sendJson(res, 200, experts.addReference(id, { kind: body.kind, path: body.path })), true); }
    if (parts.length === 3 && a && method === "DELETE") return (sendJson(res, 200, experts.removeReference(id, a)), true);
    return false;
  }
  if (part === "memory") {
    if (a === "candidates" && b === "take-all" && parts.length === 4 && method === "POST") return (sendJson(res, 200, experts.takeAll(id)), true);
    if (a === "candidates" && b && (c === "take" || c === "drop") && parts.length === 5 && method === "POST") return (sendJson(res, 200, c === "take" ? experts.take(id, b) : experts.drop(id, b)), true);
    if (a === "lines" && b !== undefined && parts.length === 4 && /^\d+$/.test(b)) {
      const body = await readJson(req, 8_000);
      if (method === "PUT") return (sendJson(res, 200, experts.editLine(id, Number(b), body.before, body.text, body.expectedRevision)), true);
      if (method === "DELETE") return (sendJson(res, 200, experts.removeLine(id, Number(b), body.before, body.expectedRevision)), true);
    }
    if (a === "changes" && b && c === "undo" && parts.length === 5 && method === "POST") return (sendJson(res, 200, experts.undo(id, b)), true);
  }
  return false;
}
