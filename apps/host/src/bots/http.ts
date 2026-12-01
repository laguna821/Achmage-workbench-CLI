import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import { handleCases } from "./case-http.ts";
import type { CaseService } from "./case-service.ts";
import { handleOffers } from "./offer-http.ts";
import type { OfferService } from "./offer-service.ts";
import type { ProvisionService } from "./provision-service.ts";
import type { RunService } from "./run-service.ts";
import type { BotService } from "./service.ts";

// `/api/bots/*` (0.5.7 B1): the PC screen's routes for proposals. Mounted by http.ts behind the same token check as
// every other API route, like project-http.ts. Who approves is the person at this PC: the sender is never read from a
// body; a paired device's request (the device gateway names it with `x-workbench-device`, which no device can set
// itself) is refused here as well as by the device gateway's own route list (devices/scope.ts has no /api/bots);
// the engine tool `workbench-bot` has no approve or create command; the workbench MCP server lists none of these.
//
// What still cannot be told apart: a program running as the same OS user that has read the gateway's token (an engine
// in 전체 접근 could) can call these routes as the window does. Unit B2's deny list covers the gateway's own address.
//
//   GET  /api/bots/proposals[?workId=]            → ProposalSummary[]
//   GET  /api/bots/proposals/:id                  → ProposalView (the plan Markdown of the current revision)
//   POST /api/bots/creators                       { entrance: "team", workId, tabs?, provider?, activate? }
//                                                 { entrance: "repeat", sessionId, tabs?, provider?, activate? }
//                                                 { entrance: "expert", description?, starter?, provider?, activate? } (0.5.7 C4:
//                                                 「전문가 만들기」; no project — the creator place; a starter is revision 1)
//                                                 → { proposal, session, sent, problem }
//   POST /api/bots/proposals/:id/answers          { questionId, answer, hash? } → { proposal, hash }
//   POST /api/bots/proposals/:id/approve          { hash, proceed? } → ProposalApproval (+ provision, provisionProblem: 0.5.7 B3
//                                                 refuses first when the project has another team, then starts the provisioning)
//   POST /api/bots/proposals/:id/provision        {} → ProvisionOperation (start or go on; the same approval is the same operation)
//   GET  /api/bots/provisions/:id                 → ProvisionOperation
//   POST /api/bots/provisions/:id/retry           {} → ProvisionOperation (after needs_person)
//   GET  /api/bots/teams[?workId=]                → Team[]
//   GET  /api/bots/teams/:id                      → Team
//   POST /api/bots/teams/:id/disband              {} → Team
//   POST /api/bots/proposals/:id/decline          {} → ProjectProposal
//   POST /api/bots/proposals/:id/snooze           { until? } → ProjectProposal
//
// 0.5.7 B5–B7, a team's runs (run-service.ts). Reads and a person's actions, all at this PC:
//   GET  /api/bots/runs[?workId=]                 → WorkflowRun[]
//   GET  /api/bots/runs/waiting[?workId=]         → RunWaitingList (지금: 사람 / 회신 / 결과 확인 필요)
//   GET  /api/bots/runs/:id                       → RunView (run, journal, one state word per member, actions)
//   POST /api/bots/runs/:id/steps/:stepId/answer  { answer? | choice? (index or text) } → RunView (정하기; a held request: 이번만 허용 / 범위에 추가 / 거절)
//   POST /api/bots/runs/:id/steps/:stepId/arrived { note?, file? (a path in the project) } → RunView (회신 옴)
//   POST /api/bots/runs/:id/steps/:stepId/check   {} → RunView (원본 확인 턴)
//   POST /api/bots/runs/:id/steps/:stepId/retry   {} → RunView (다시 실행: attempt + 1)
//   POST /api/bots/runs/:id/steps/:stepId/skip    {} → RunView (건너뛰기)
//   POST /api/bots/runs/:id/criteria/:criterionId { state: "met" | "unmet" | "open", evidence? } → RunView
//   POST /api/bots/runs/:id/end                   {} → RunView (여기까지)
//   GET  /api/bots/journal/:workId                → JournalEntry[] (oldest first)
//   POST /api/bots/journal/:workId/rebuild        {} → { entries } (일지 다시 쓰기)
//
// 0.5.7 D1, cases (사안): /api/bots/cases… → bots/case-http.ts. The one part of /api/bots a paired phone reaches: it reads
// cases and snoozes or dismisses one (case-http.ts refuses the rest from a device; devices/scope.ts admits the same).

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, 64_000);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

/** Handle one bots request; false when the path is not one of these routes. */
export async function handleBots(service: BotService, req: IncomingMessage, res: ServerResponse, url: URL, provisions?: ProvisionService, runs?: RunService, cases?: CaseService | null, offers?: OfferService | null): Promise<boolean> {
  if (url.pathname !== "/api/bots" && !url.pathname.startsWith("/api/bots/")) return false;
  const parts = url.pathname.replace(/^\/api\/bots\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  // 0.5.7 D2: /api/bots/cases/:id/propose and /api/bots/offers… (bots/offer-http.ts; PC only).
  if (offers && await handleOffers(offers, req, res, url, parts)) return true;
  if (cases && parts[0] === "cases") return handleCases(cases, req, res, url, parts);
  if (req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "제안의 승인과 팀 꾸리기는 이 PC의 화면에서만 합니다.");
  const method = req.method ?? "GET";
  if (parts[0] === "creators" && parts.length === 1 && method === "POST") {
    const body = await readJson(req);
    if (body.entrance !== "team" && body.entrance !== "repeat" && body.entrance !== "expert") throw new HttpError(400, "entrance", "입구는 team, repeat, expert 중 하나입니다.");
    return (sendJson(res, 200, await service.startCreator({ entrance: body.entrance, workId: body.workId, sessionId: body.sessionId, tabs: body.tabs, provider: body.provider, activate: body.activate, description: body.description, starter: body.starter })), true);
  }
  if (provisions && (parts[0] === "provisions" || parts[0] === "teams")) return handleTeams(provisions, req, res, url, parts, method);
  if (runs && (parts[0] === "runs" || parts[0] === "journal")) return handleRuns(runs, req, res, url, parts, method);
  if (parts[0] !== "proposals") return false;
  if (parts.length === 1 && method === "GET") return (sendJson(res, 200, service.summaries(url.searchParams.get("workId"))), true);
  const id = parts[1];
  if (!id) return false;
  if (parts.length === 2 && method === "GET") return (sendJson(res, 200, await service.view(id)), true);
  if (parts.length !== 3 || method !== "POST") return false;
  const body = await readJson(req);
  switch (parts[2]) {
    case "answers": return (sendJson(res, 200, service.answer(id, { questionId: body.questionId, answer: body.answer, hash: body.hash })), true);
    case "approve": {
      if (!provisions) return (sendJson(res, 200, service.approve(id, body.hash, body.proceed === true)), true);
      // A project with another team: refused before anything is approved (the line names that team).
      if (typeof body.hash === "string") provisions.precheck(id, body.hash);
      const approval = service.approve(id, body.hash, body.proceed === true);
      let provision = null, provisionProblem: string | null = null;
      try { provision = await provisions.start(id); } catch (error) { provisionProblem = error instanceof Error ? error.message : String(error); }
      return (sendJson(res, 200, { ...approval, provision, provisionProblem }), true);
    }
    case "provision": if (provisions) return (sendJson(res, 200, await provisions.start(id)), true); return false;
    case "decline": return (sendJson(res, 200, service.decline(id)), true);
    case "snooze": return (sendJson(res, 200, service.snooze(id, body.until)), true);
    default: return false;
  }
}

/** `/api/bots/provisions/*` and `/api/bots/teams/*` (0.5.7 B3 / B4). */
async function handleTeams(provisions: ProvisionService, req: IncomingMessage, res: ServerResponse, url: URL, parts: string[], method: string): Promise<boolean> {
  const id = parts[1];
  if (parts[0] === "provisions") {
    if (!id) return false;
    if (parts.length === 2 && method === "GET") return (sendJson(res, 200, provisions.get(id)), true);
    if (parts.length === 3 && parts[2] === "retry" && method === "POST") { await readJson(req); return (sendJson(res, 200, await provisions.retry(id)), true); }
    return false;
  }
  if (parts.length === 1 && method === "GET") return (sendJson(res, 200, provisions.teams(url.searchParams.get("workId") || null)), true);
  if (!id) return false;
  if (parts.length === 2 && method === "GET") return (sendJson(res, 200, provisions.team(id)), true);
  if (parts.length === 3 && parts[2] === "disband" && method === "POST") { await readJson(req); return (sendJson(res, 200, await provisions.disband(id)), true); }
  return false;
}

/** `/api/bots/runs/*` and `/api/bots/journal/*` (0.5.7 B5–B7). */
async function handleRuns(runs: RunService, req: IncomingMessage, res: ServerResponse, url: URL, parts: string[], method: string): Promise<boolean> {
  if (parts[0] === "journal") {
    const workId = parts[1];
    if (!workId) return false;
    if (parts.length === 2 && method === "GET") return (sendJson(res, 200, runs.entries(workId)), true);
    if (parts.length === 3 && parts[2] === "rebuild" && method === "POST") { await readJson(req); return (sendJson(res, 200, await runs.rebuildJournal(workId)), true); }
    return false;
  }
  if (parts.length === 1 && method === "GET") return (sendJson(res, 200, runs.runs(url.searchParams.get("workId") || null)), true);
  if (parts.length === 2 && parts[1] === "waiting" && method === "GET") return (sendJson(res, 200, runs.waiting(url.searchParams.get("workId") || null)), true);
  const id = parts[1];
  if (!id) return false;
  if (parts.length === 2 && method === "GET") return (sendJson(res, 200, runs.view(id)), true);
  if (method !== "POST") return false;
  if (parts.length === 3 && parts[2] === "end") { await readJson(req); return (sendJson(res, 200, await runs.end(id)), true); }
  if (parts.length === 4 && parts[2] === "criteria") { const body = await readJson(req); return (sendJson(res, 200, await runs.tickCriterion(id, parts[3]!, { state: body.state, evidence: body.evidence })), true); }
  if (parts.length !== 5 || parts[2] !== "steps") return false;
  const stepId = parts[3]!;
  const body = await readJson(req);
  switch (parts[4]) {
    case "answer": return (sendJson(res, 200, await runs.answer(id, stepId, { answer: body.answer, choice: body.choice })), true);
    case "arrived": return (sendJson(res, 200, await runs.arrived(id, stepId, { note: body.note, file: body.file })), true);
    case "check": return (sendJson(res, 200, await runs.checkTurn(id, stepId)), true);
    case "retry": return (sendJson(res, 200, await runs.retry(id, stepId)), true);
    case "skip": return (sendJson(res, 200, await runs.skip(id, stepId)), true);
    default: return false;
  }
}
