import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { CaseService } from "./case-service.ts";

// `/api/bots/cases*` (0.5.7 D1): the person's side of cases. Mounted in bots/http.ts behind the gateway's token check.
// The person's actions only: no route files a case (that is the engine tool's way in) and nothing is read from a body
// but the action's own field. A paired phone (the device gateway names it with `x-workbench-device`, which no device
// sets itself; devices/scope.ts admits the same split) reads cases and snoozes or dismisses one; it never accepts,
// links, merges, splits or resolves (those stay at the PC, as approving does).
//
//   GET  /api/bots/cases[?all=1]              → { cases: Case[] } (open: open, offered, snoozed, accepted; all: closed too; merged never)
//   GET  /api/bots/cases/:id                  → CaseView { case, candidates }
//   POST /api/bots/cases/:id/accept           {} → CaseAcceptance (프로젝트로; unit D2 starts the proposal)
//   POST /api/bots/cases/:id/link             { workId } → Case (기존 프로젝트에 넣기)
//   POST /api/bots/cases/:id/snooze           { until? } → Case (나중에; default a day, ≤ 90 days)
//   POST /api/bots/cases/:id/dismiss          {} → Case (넘기기)
//   POST /api/bots/cases/:id/resolve          {} → Case (끝남)
//   POST /api/bots/cases/:id/merge            { other } → Case (the other goes into this one)
//   POST /api/bots/cases/:id/split            { other } → { case, restored }
//   POST /api/bots/cases/:id/separate         { other } → CaseView (다른 일: not a candidate of each other again)

const PHONE_ACTIONS = new Set(["snooze", "dismiss"]);

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, 8_000);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

/** Handle one cases request (`parts` after /api/bots); false when it is not one of these routes. */
export async function handleCases(cases: CaseService, req: IncomingMessage, res: ServerResponse, url: URL, parts: string[]): Promise<boolean> {
  const method = req.method ?? "GET";
  const device = req.headers["x-workbench-device"] !== undefined;
  if (parts.length === 1 && method === "GET") return (sendJson(res, 200, { cases: cases.list(url.searchParams.get("all") === "1") }), true);
  const id = parts[1];
  if (!id) return false;
  if (parts.length === 2 && method === "GET") return (sendJson(res, 200, cases.view(id)), true);
  if (parts.length !== 3 || method !== "POST") return false;
  const action = parts[2]!;
  if (device && !PHONE_ACTIONS.has(action)) throw new HttpError(403, "pc_only", "사안을 프로젝트로 만들거나 합치는 일은 이 PC의 화면에서 합니다.");
  const body = await readJson(req);
  switch (action) {
    case "accept": return (sendJson(res, 200, cases.accept(id)), true);
    case "link": return (sendJson(res, 200, cases.linkWork(id, body.workId)), true);
    case "snooze": return (sendJson(res, 200, cases.snooze(id, body.until)), true);
    case "dismiss": return (sendJson(res, 200, cases.close(id, "dismissed")), true);
    case "resolve": return (sendJson(res, 200, cases.close(id, "resolved")), true);
    case "merge": return (sendJson(res, 200, cases.merge(id, body.other)), true);
    case "split": return (sendJson(res, 200, cases.split(id, body.other)), true);
    case "separate": return (sendJson(res, 200, cases.separate(id, body.other)), true);
    default: return false;
  }
}
