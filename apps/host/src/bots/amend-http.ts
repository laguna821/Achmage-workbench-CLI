import type { IncomingMessage, ServerResponse } from "node:http";
import { matchPhoneRoute } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { AmendService } from "./amend-service.ts";
import { placeOf } from "./card-http.ts";
import type { CardService } from "./card-service.ts";

// 0.5.8 unit 55a — the amend unit's routes (mounted before bots/http.ts; the same token check as every API route).
// The place is the route's (`placeOf`: "phone" for a request the device gateway forwarded, else "pc"), never a body's.
// A paired device reaches only what packages/contracts/src/phone.ts PHONE_ROUTES lists (the device gateway admits by it,
// and this file checks again).
//
//   GET  /api/bots/amend/proposals/:proposalId          → AmendPreview (바뀌는 것, the grant's lines, the in-flight steps)
//   POST /api/bots/amend/works/:workId/tools/open       → { sheet: ToolsSheet | null } (Z6: shown once, then remembered)
//   POST /api/bots/amend/works/:workId/tools            { key, choice: "keep" | "recheck", lines? } → { line, proposalId }
//   POST /api/bots/runs/:runId/amend                    { line } → { line } (남은 계획 고치기 from the phone's text box)
//   POST /api/bots/proposals/:id/approve               { hash, proceed?, grantRevision } → ProposalApproval + amendment (a re-entry's
//                                                       revision only; every other proposal goes on to bots/http.ts as in 0.5.7)

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, 16_000);
  if (!body.length) return {};
  try { const parsed = JSON.parse(body.toString("utf8")) as unknown; return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}; }
  catch { throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다."); }
}

export async function handleAmend(amend: AmendService, cards: CardService, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  const method = req.method ?? "GET";
  // The 0.5.7 approve route, for a re-entry's revision: bound to the hash AND the grant revision the screen showed (the
  // widening lines are on what the person approves); then applied. PC only, as the route always was (a phone: its card).
  const approve = /^\/api\/bots\/proposals\/([^/]+)\/approve$/.exec(path);
  if (approve && method === "POST" && amend.owns(decodeURIComponent(approve[1]!))) {
    if (req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "제안의 승인과 팀 꾸리기는 이 PC의 화면에서만 합니다.");
    const id = decodeURIComponent(approve[1]!);
    const body = await readJson(req);
    const done = await amend.approveRoute(id, body.hash, body.grantRevision, body.proceed === true, "pc");
    return (sendJson(res, 200, { ...amend.approvalOf(id), provision: null, provisionProblem: done.line, amendment: done.amendment }), true);
  }
  const amendPath = path.startsWith("/api/bots/amend/");
  const runAmend = /^\/api\/bots\/runs\/[^/]+\/amend$/.test(path);
  if (!amendPath && !runAmend) return false;
  if (req.headers["x-workbench-device"] !== undefined && !matchPhoneRoute(method, path)) throw new HttpError(403, "pc_only", "이 일은 이 PC의 화면에서 합니다.");
  const parts = path.replace(/^\/api\/bots\//, "").split("/").map(decodeURIComponent);
  if (runAmend && method === "POST") {
    const body = await readJson(req);
    const line = typeof body.line === "string" ? body.line : "";
    return (sendJson(res, 200, { line: await cards.amendFrom(placeOf(req), parts[1]!, line) }), true);
  }
  if (parts[1] === "proposals" && parts[3] === "results" && parts.length === 5 && method === "POST") {
    const body = await readJson(req);
    return (sendJson(res, 200, amend.reviewResult(parts[2]!, parts[4]!, body.hash, body.choice, body.reason, placeOf(req))), true);
  }
  if (parts[1] === "proposals" && parts.length === 3 && method === "GET") return (sendJson(res, 200, amend.preview(parts[2]!)), true);
  if (parts[1] === "works" && parts[3] === "tools") {
    const workId = parts[2]!;
    const team = amend.liveTeam(workId);
    if (parts.length === 5 && parts[4] === "open" && method === "POST") { await readJson(req); return (sendJson(res, 200, { sheet: team ? amend.toolsOpen(team.id) : null }), true); }
    if (parts.length === 4 && method === "POST") {
      const body = await readJson(req);
      if (!team) throw new HttpError(404, "team_missing", "이 프로젝트에 팀이 없습니다.");
      return (sendJson(res, 200, await amend.toolsAnswer(team.id, { key: body.key as string, choice: body.choice as "keep" | "recheck", lines: body.lines as string[] }, placeOf(req))), true);
    }
  }
  return false;
}
