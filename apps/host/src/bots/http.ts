import type { IncomingMessage, ServerResponse } from "node:http";
import { isReentry, matchPhoneRoute } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import { handleCards, placeOf } from "./card-http.ts";
import type { CardService } from "./card-service.ts";
import { handleCases } from "./case-http.ts";
import type { CaseService } from "./case-service.ts";
import { handleOffers } from "./offer-http.ts";
import type { OfferService } from "./offer-service.ts";
import type { ProvisionService } from "./provision-service.ts";
import { NOT_A_DOCUMENT, type RunService } from "./run-service.ts";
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
//                                                 0.5.8 51d, the creator called back (plan-shape.ts `ReentryStart`):
//                                                 { entrance: "amend", runId, provider?, activate? }            남은 계획 고치기
//                                                 { entrance: "reframe", runId, stepId, lines?, … }             질문을 바꾼다
//                                                 { entrance: "shorten", workId | runId, lines, … }             더 짧게
//                                                 { entrance: "tools-changed", workId | runId, lines?, … }      도구가 바뀜
//                                                 (its approved revision is never provisioned here: applying it is unit B3's)
//   POST /api/bots/proposals/:id/accept           { hash, proceed? } → NoTeamAcceptance (0.5.8 51d: a no-team answer —
//                                                 없애기 · 도구 하나 — taken; its line goes into the project note; nothing is made)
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
// 0.5.8 53a, the person's hands (run-service.ts; the place is this route's — "pc" — never the body's):
//   POST /api/bots/runs/:id/steps/:stepId/take-over      { why? } → RunView (이 단계는 내가)
//   POST /api/bots/runs/:id/steps/:stepId/hand-in        { text?, outputs?, handover?, verdict?, note?, why? } → RunView (결과 넣기)
//   POST /api/bots/runs/:id/steps/:stepId/give-back      { why? } → RunView (팀원에게 다시 맡기기)
//   POST /api/bots/runs/:id/steps/:stepId/again          { note, why? } → RunView (이 단계 다시)
//   POST /api/bots/runs/:id/steps/:stepId/restore        { attempt, why? } → RunView (이전 결과로 되돌리기)
//   GET  /api/bots/runs/:id/steps/:stepId/handover       → HandoverDoc (인계 문서 고치기: recorded as a document first)
//   POST /api/bots/runs/:id/steps/:stepId/handover       { revision, why? } → RunView (고친 판을 넘기기; bound to the revision)
//   POST /api/bots/runs/:id/steps/:stepId/handover-choice { choice: "again" | "keep" } → RunView
//   POST /api/bots/runs/:id/steps/:stepId/handover-text  { text, shown: <revision> | "not_a_document", why? } → RunView
//                                                 (0.5.8 54c: the phone's 고친 판을 넘기기; every check before the write)
//   GET  /api/bots/runs/:id/reasons                      → HandReason[] (E3)
//   GET  /api/bots/hands/handover?artifactId=            → HandoverDoc[] (the bar in a document tab)
//
// 0.5.8 51a: GET /api/bots/cards, POST /api/bots/cards/:id/decide, POST /api/bots/runs/:id/pause | resume (card-http.ts).
//
// 0.5.7 D1, cases (사안): /api/bots/cases… → bots/case-http.ts. The one part of /api/bots a paired phone reaches: it reads
// cases and snoozes or dismisses one (case-http.ts refuses the rest from a device; devices/scope.ts admits the same).

/** 0.5.8 51d: what approving a re-entry's revision answers instead of a provisioning (55a: the amend unit applies it to the team). */
export const REENTRY_APPROVED = "고친 계획은 새 팀을 만들지 않습니다. 승인하면 돌고 있는 팀의 남은 단계에 적용됩니다.";

/** 0.5.8 54c: the largest corrected hand-over a screen sends (the device channel carries 32 MB a request). */
const HANDOVER_TEXT_BYTES = 2 * 1024 * 1024;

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

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** Handle one bots request; false when the path is not one of these routes. */
export async function handleBots(service: BotService, req: IncomingMessage, res: ServerResponse, url: URL, provisions?: ProvisionService, runs?: RunService, cases?: CaseService | null, offers?: OfferService | null, cards?: CardService | null): Promise<boolean> {
  if (url.pathname !== "/api/bots" && !url.pathname.startsWith("/api/bots/")) return false;
  const parts = url.pathname.replace(/^\/api\/bots\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  // 0.5.7 D2: /api/bots/cases/:id/propose and /api/bots/offers… (bots/offer-http.ts; PC only).
  if (offers && await handleOffers(offers, req, res, url, parts)) return true;
  if (cases && parts[0] === "cases") return handleCases(cases, req, res, url, parts);
  // 0.5.8 51a: the person's cards and a run's 멈춤 / 이어 가기 (bots/card-http.ts; the place is this route's).
  if (cards && await handleCards(cards, req, res, parts)) return true;
  const method = req.method ?? "GET";
  // 0.5.8 54c: a paired device reaches only the phone screen's routes (packages/contracts/src/phone.ts PHONE_ROUTES, the
  // same list devices/scope.ts admits by); the place of what it does is "phone", from this header, never from the body.
  if (req.headers["x-workbench-device"] !== undefined) {
    const phone = matchPhoneRoute(method, url.pathname);
    // A list of one project only (?workId=): every project's list stays at the PC.
    if (!phone || (phone.route.scope === "workQuery" && !url.searchParams.get("workId"))) throw new HttpError(403, "pc_only", "제안의 승인과 팀 꾸리기는 이 PC의 화면에서만 합니다.");
  }
  if (parts[0] === "creators" && parts.length === 1 && method === "POST") {
    const body = await readJson(req);
    if (body.entrance !== "team" && body.entrance !== "repeat" && body.entrance !== "expert" && !isReentry(body.entrance)) throw new HttpError(400, "entrance", "입구는 team, repeat, expert, amend, reframe, shorten, tools-changed 중 하나입니다.");
    return (sendJson(res, 200, await service.startCreator({ entrance: body.entrance, workId: body.workId, sessionId: body.sessionId, tabs: body.tabs, provider: body.provider, activate: body.activate, description: body.description, starter: body.starter, runId: body.runId, stepId: body.stepId, lines: body.lines })), true);
  }
  if (provisions && (parts[0] === "provisions" || parts[0] === "teams")) return handleTeams(provisions, req, res, url, parts, method);
  if (runs && parts[0] === "hands" && parts[1] === "handover" && parts.length === 2 && method === "GET") return (sendJson(res, 200, runs.handoverOf(url.searchParams.get("artifactId") ?? "")), true);
  if (runs && (parts[0] === "runs" || parts[0] === "journal")) return handleRuns(runs, req, res, url, parts, method);
  if (parts[0] !== "proposals") return false;
  if (parts.length === 1 && method === "GET") return (sendJson(res, 200, service.summaries(url.searchParams.get("workId"))), true);
  const id = parts[1];
  if (!id) return false;
  if (parts.length === 2 && method === "GET") return (sendJson(res, 200, await service.view(id)), true);
  if (provisions && parts.length === 3 && parts[2] === "review-options" && method === "GET") return (sendJson(res, 200, provisions.reviewOptions(id, url.searchParams.get("hash") ?? "")), true);
  if (parts.length !== 3 || method !== "POST") return false;
  const body = await readJson(req);
  switch (parts[2]) {
    case "answers": return (sendJson(res, 200, service.answer(id, { questionId: body.questionId, answer: body.answer, answers: body.answers, hash: body.hash }, placeOf(req))), true);
    case "accept": return (sendJson(res, 200, service.acceptNoTeam(id, body.hash, body.proceed === true)), true);
    case "start-review": {
      if (!provisions || req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "팀 구성은 PC에서 확정해 주세요.");
      const options = provisions.reviewOptions(id, typeof body.hash === "string" ? body.hash : "");
      const card = cards && (await cards.list()).cards.find(entry => entry.kind === "plan_approval" && entry.subject.proposalId === id && entry.subject.proposalHash === body.hash);
      const approval = await service.approveReview(id, body.hash, body.review, options, hash => provisions.precheck(id, hash), () => {
        provisions.reserveTeam(id);
        if (card) cards?.recordTeamReview(card);
      }, body.proceed === true);
      const provision = await provisions.start(id);
      return (sendJson(res, 200, { ...approval, provision, provisionProblem: null }), true);
    }
    case "approve": {
      // 0.5.8 51d: a no-team answer is never approved into a team (409 with the line naming 「이대로 받기」).
      service.refuseNoTeam(id, typeof body.hash === "string" ? body.hash : null);
      if (!provisions) return (sendJson(res, 200, service.approve(id, body.hash, body.proceed === true)), true);
      // A re-entry's revision is approved (bound to its hash) but not provisioned: applying it is a later unit's.
      if (service.reentryOf(id)) return (sendJson(res, 200, { ...service.approve(id, body.hash, body.proceed === true), provision: null, provisionProblem: REENTRY_APPROVED }), true);
      // A project with another team: refused before anything is approved (the line names that team).
      if (typeof body.hash === "string") provisions.precheck(id, body.hash);
      const localAccess = body.localAccess === true;
      if (localAccess && (req.headers["x-workbench-device"] !== undefined || !(await service.view(id)).proposal.creatorSessionId)) throw new HttpError(403, "pc_only", "내 PC에서 꾸리는 팀의 작전지도를 열어 접근 방식을 정해 주세요.");
      const approval = service.approve(id, body.hash, body.proceed === true);
      let provision = null, provisionProblem: string | null = null;
      try { provision = await provisions.start(id, localAccess); } catch (error) { provisionProblem = error instanceof Error ? error.message : String(error); }
      return (sendJson(res, 200, { ...approval, provision, provisionProblem }), true);
    }
    case "provision":
      if (!provisions) return false;
      service.refuseNoTeam(id);
      if (service.reentryOf(id)) throw new HttpError(409, "reentry", REENTRY_APPROVED);
      return (sendJson(res, 200, await provisions.start(id)), true);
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
  if (parts.length === 3 && parts[2] === "readiness" && method === "GET") {
    if (req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "팀원 도구 연결은 PC에서 확인할 수 있습니다.");
    return (sendJson(res, 200, await provisions.memberReadiness(id)), true);
  }
  if (parts.length === 3 && parts[2] === "access" && method === "POST") {
    const body = await readJson(req);
    if (typeof body.memberId === "string" && (body.access === "plan" || body.access === "inherit") && typeof body.revision === "number" && Number.isSafeInteger(body.revision)) return (sendJson(res, 200, await provisions.setMemberAccess(id, body.memberId, body.access, body.revision)), true);
    if (typeof body.localAccess !== "boolean" || typeof body.revision !== "number" || !Number.isSafeInteger(body.revision)) throw new HttpError(400, "team_access", "팀 접근 방식과 확인한 판이 필요합니다.");
    return (sendJson(res, 200, await provisions.setLocalAccess(id, body.localAccess, body.revision)), true);
  }
  if (parts.length === 2 && method === "DELETE") return (sendJson(res, 200, provisions.forgetTeam(id)), true);
  if (parts.length === 3 && parts[2] === "remove-member" && method === "POST") {
    const body = await readJson(req);
    if (typeof body.memberId !== "string" || (body.replacementId !== null && typeof body.replacementId !== "string") || typeof body.revision !== "number") throw new HttpError(400, "member_input", "팀원과 확인한 판이 필요합니다.");
    return (sendJson(res, 200, provisions.removeMember(id, body.memberId, body.replacementId, body.revision)), true);
  }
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
  // Every project's waiting list: the PC's (a device's /runs/:id reads one run of its own projects).
  if (parts.length === 2 && parts[1] === "waiting" && req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "모든 프로젝트의 기다리는 목록은 이 PC의 화면에서만 봅니다.");
  if (parts.length === 2 && parts[1] === "waiting" && method === "GET") return (sendJson(res, 200, runs.waiting(url.searchParams.get("workId") || null)), true);
  const id = parts[1];
  if (!id) return false;
  if (parts.length === 2 && method === "GET") return (sendJson(res, 200, runs.view(id)), true);
  if (parts.length === 3 && parts[2] === "reasons" && method === "GET") return (sendJson(res, 200, runs.reasons(id)), true);
  if (parts.length === 5 && parts[2] === "steps" && parts[4] === "handover" && method === "GET") return (sendJson(res, 200, await runs.openHandover(id, parts[3]!)), true);
  if (method !== "POST") return false;
  if (parts.length === 3 && parts[2] === "end") { await readJson(req); return (sendJson(res, 200, await runs.end(id)), true); }
  if (parts.length === 4 && parts[2] === "criteria") { const body = await readJson(req); return (sendJson(res, 200, await runs.tickCriterion(id, parts[3]!, { state: body.state, evidence: body.evidence })), true); }
  if (parts.length !== 5 || parts[2] !== "steps") return false;
  const stepId = parts[3]!;
  // 0.5.8 54c: 「고친 판을 넘기기」 from the phone screen — the WHOLE corrected Markdown (the messenger's path,
  // RunService.editHandoverWith), bound to the hand-over revision the screen showed (`shown`).
  if (parts[4] === "handover-text") {
    const body = await readJson(req, HANDOVER_TEXT_BYTES);
    if (typeof body.text !== "string" || !body.text.trim()) throw new HttpError(400, "handover_empty", "고친 인계 문서가 비어 있습니다.");
    // Review F2: REQUIRED — the revision the screen showed, or NOT_A_DOCUMENT when the hand-over had none.
    const shown = body.shown === NOT_A_DOCUMENT ? NOT_A_DOCUMENT : typeof body.shown === "number" && Number.isSafeInteger(body.shown) && body.shown > 0 ? body.shown : null;
    if (shown === null) throw new HttpError(400, "handover_shown", "본 판(shown)이 필요합니다: 화면에 보인 판 번호, 또는 아직 문서가 아니었으면 \"not_a_document\".");
    return (sendJson(res, 200, await runs.editHandoverWith(id, stepId, { data: Buffer.from(body.text.replace(/\r\n?/g, "\n"), "utf8"), shown, why: str(body.why) }, placeOf(req))), true);
  }
  const body = await readJson(req);
  switch (parts[4]) {
    case "answer": return (sendJson(res, 200, await runs.answer(id, stepId, { answer: body.answer, choice: body.choice })), true);
    case "arrived": return (sendJson(res, 200, await runs.arrived(id, stepId, { note: body.note, file: body.file })), true);
    case "check": return (sendJson(res, 200, await runs.checkTurn(id, stepId)), true);
    case "retry": return (sendJson(res, 200, await runs.retry(id, stepId)), true);
    case "skip": return (sendJson(res, 200, await runs.skip(id, stepId)), true);
    // 0.5.8 53a: the person's hands; the place is the route's (54c: a forwarded device request is "phone").
    case "take-over": return (sendJson(res, 200, await runs.takeOver(id, stepId, { why: str(body.why) }, placeOf(req))), true);
    case "hand-in": return (sendJson(res, 200, await runs.handIn(id, stepId, { text: str(body.text), outputs: Array.isArray(body.outputs) ? body.outputs.filter((entry): entry is string => typeof entry === "string") : [], handover: str(body.handover),
      verdict: body.verdict === "pass" || body.verdict === "rework" ? body.verdict : null, note: str(body.note), why: str(body.why) }, placeOf(req))), true);
    case "give-back": return (sendJson(res, 200, await runs.giveBack(id, stepId, { why: str(body.why) }, placeOf(req))), true);
    case "again": return (sendJson(res, 200, await runs.again(id, stepId, { note: str(body.note) ?? "", why: str(body.why) }, placeOf(req))), true);
    case "restore": return (sendJson(res, 200, await runs.restore(id, stepId, { attempt: Number(body.attempt), why: str(body.why) }, placeOf(req))), true);
    case "handover": return (sendJson(res, 200, await runs.editHandover(id, stepId, { revision: Number(body.revision), why: str(body.why) }, placeOf(req))), true);
    case "handover-choice": return (sendJson(res, 200, await runs.handoverChoice(id, stepId, { choice: body.choice === "again" ? "again" : body.choice === "keep" ? "keep" : (null as never) }, placeOf(req))), true);
    default: return false;
  }
}
