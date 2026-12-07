import type {
  ApprovalGrant, GrantDraft, NoTeamAcceptance, ProjectProposal, ReentryStart, ProposalApproval, ProposalSummary, ProposalView, ProvisionOperation, PermissionRequest,
  RunView, RunWaitingList, Session, Team, WorkflowRun,
} from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";

// The screens' calls into the gateway's 0.5.7 routes (apps/host/src/bots/http.ts, grant-http.ts). Nothing here
// decides anything: the gateway does; this file only names the routes and their shapes.

const q = (workId: string | null | undefined) => (workId ? `?workId=${encodeURIComponent(workId)}` : "");
const id = (value: string) => encodeURIComponent(value);

/** What the held-request answer may carry once the broker is wired to it: what went into the scope and what could not. */
export type HoldOutcome = { added?: PermissionRequest[]; notAdded?: { request: PermissionRequest; why: string }[] };
export type AnswerResult = RunView & { hold?: HoldOutcome | null };

export const teamApi = (api: Api) => ({
  teams: (workId: string) => api.request<Team[]>("GET", `/api/bots/teams${q(workId)}`),
  readiness: (teamId: string) => api.request<import("@workbench/contracts").MemberToolReadiness[]>("GET", `/api/bots/teams/${id(teamId)}/readiness`),
  access: (team: Team, localAccess: boolean) => api.request<Team>("POST", `/api/bots/teams/${id(team.id)}/access`, { revision: team.revision, localAccess }),
  memberAccess: (team: Team, memberId: string, access: "inherit" | "plan") => api.request<Team>("POST", `/api/bots/teams/${id(team.id)}/access`, { revision: team.revision, memberId, access }),
  removeMember: (teamId: string, memberId: string, replacementId: string | null, revision: number) => api.request<Team>("POST", "/api/bots/teams/" + id(teamId) + "/remove-member", { memberId, replacementId, revision }),
  forget: (teamId: string) => api.request("DELETE", "/api/bots/teams/" + id(teamId)),
  disband: (teamId: string) => api.request<Team>("POST", `/api/bots/teams/${id(teamId)}/disband`, {}),
  runs: (workId: string) => api.request<WorkflowRun[]>("GET", `/api/bots/runs${q(workId)}`),
  run: (runId: string) => api.request<RunView>("GET", `/api/bots/runs/${id(runId)}`),
  waiting: () => api.request<RunWaitingList>("GET", "/api/bots/runs/waiting"),
  proposals: (workId: string) => api.request<ProposalSummary[]>("GET", `/api/bots/proposals${q(workId)}`),
  proposal: (proposalId: string) => api.request<ProposalView>("GET", `/api/bots/proposals/${id(proposalId)}`),
  answerQuestion: (proposalId: string, questionId: string, answer: string, hash: string | null) =>
    api.request<{ proposal: ProjectProposal; hash: string }>("POST", `/api/bots/proposals/${id(proposalId)}/answers`, { questionId, answer, ...(hash ? { hash } : {}) }),
  answerQuestions: (proposalId: string, answers: { questionId: string; answer: string }[], hash: string) =>
    api.request<{ proposal: ProjectProposal; hash: string }>("POST", `/api/bots/proposals/${id(proposalId)}/answers`, { answers, hash }),
  reviewOptions: (proposalId: string, hash: string) =>
    api.request<import("@workbench/contracts").TeamReviewOptions>("GET", `/api/bots/proposals/${id(proposalId)}/review-options?hash=${id(hash)}`),
  startReview: (proposalId: string, hash: string, review: import("@workbench/contracts").TeamStartReview, proceed: boolean) =>
    api.request<ProposalApproval>("POST", `/api/bots/proposals/${id(proposalId)}/start-review`, { hash, review, proceed }),
  approve: (proposalId: string, hash: string, proceed: boolean, localAccess = false) =>
    api.request<ProposalApproval>("POST", `/api/bots/proposals/${id(proposalId)}/approve`, { hash, ...(proceed ? { proceed: true } : {}), ...(localAccess ? { localAccess: true } : {}) }),
  provision: (provisionId: string) => api.request<ProvisionOperation>("GET", `/api/bots/provisions/${id(provisionId)}`),
  retryProvision: (provisionId: string) => api.request<ProvisionOperation>("POST", `/api/bots/provisions/${id(provisionId)}/retry`, {}),
  startCreator: (body: { entrance: "team"; workId: string; tabs?: { title: string; url: string }[] } | { entrance: "repeat"; sessionId: string; tabs?: { title: string; url: string }[] }) =>
    api.request<{ proposal: ProjectProposal; session: Session; sent: boolean; problem: string | null }>("POST", "/api/bots/creators", { ...body, activate: true }),
  /** 0.5.8 51d: a re-entry of the creator (남은 계획 고치기 = amend, 질문을 바꾼다 = reframe); its conversation opens. */
  startReentry: (body: Pick<ReentryStart, "entrance" | "runId" | "stepId" | "workId" | "lines">) =>
    api.request<{ proposal: ProjectProposal; session: Session; sent: boolean; problem: string | null }>("POST", "/api/bots/creators", { ...body, activate: true }),
  /** 0.5.8 51d: 「이대로 받기」 — a no-team answer taken, bound to the revision's hash; the line goes into the project note. */
  acceptNoTeam: (proposalId: string, hash: string, proceed: boolean) =>
    api.request<NoTeamAcceptance>("POST", `/api/bots/proposals/${id(proposalId)}/accept`, { hash, ...(proceed ? { proceed: true } : {}) }),
  answerStep: (runId: string, stepId: string, input: { choice: string } | { answer: string }) =>
    api.request<AnswerResult>("POST", `/api/bots/runs/${id(runId)}/steps/${id(stepId)}/answer`, input),
  arrived: (runId: string, stepId: string, note: string) =>
    api.request<RunView>("POST", `/api/bots/runs/${id(runId)}/steps/${id(stepId)}/arrived`, note.trim() ? { note: note.trim() } : {}),
  stepAction: (runId: string, stepId: string, action: "check" | "retry" | "skip") =>
    api.request<RunView>("POST", `/api/bots/runs/${id(runId)}/steps/${id(stepId)}/${action}`, {}),
  criterion: (runId: string, criterionId: string, state: "met" | "open") =>
    api.request<RunView>("POST", `/api/bots/runs/${id(runId)}/criteria/${id(criterionId)}`, { state }),
  end: (runId: string) => api.request<RunView>("POST", `/api/bots/runs/${id(runId)}/end`, {}),
  rebuildJournal: (workId: string) => api.request<{ entries: number }>("POST", `/api/bots/journal/${id(workId)}/rebuild`, {}),
  grants: (workId: string) => api.request<{ grants: ApprovalGrant[] }>("GET", `/api/grants${q(workId)}`),
  /** One grant with every revision as approved (a widening is a new revision; nothing is edited). */
  grant: (grantId: string) => api.request<{ grant: ApprovalGrant; revisions: { revision: number; draft: GrantDraft; at: number; by: string }[] }>("GET", `/api/grants/${id(grantId)}`),
  grantAction: (grantId: string, action: "pause" | "resume" | "revoke") => api.request<{ grant: ApprovalGrant }>("POST", `/api/grants/${id(grantId)}/${action}`, {}),
});

export type TeamApi = ReturnType<typeof teamApi>;

/** The gateway has no such route (an older gateway, or this part not wired): the screens say so instead of failing. */
export const notThere = (error: unknown) => error instanceof ApiRequestError && (error.status === 404 && /^(not_found|route)/.test(error.code) || error.status === 501);

/** A gateway that keeps this to the PC refused a paired device (an older gateway, or a route not admitted to phones). */
export const pcOnly = (error: unknown) => error instanceof ApiRequestError && error.status === 403 && (error.code === "pc_only" || error.code === "CAPABILITY_DENIED");

/** A plain line for an error a route answered (its own Korean line), never a code or a status. */
export function errorLine(error: unknown, fallback = "지금은 할 수 없습니다. 잠시 뒤 다시 해 주세요."): string {
  if (error instanceof ApiRequestError) return error.message || fallback;
  if (error instanceof Error && error.message && !/fetch|network|json/i.test(error.message)) return error.message;
  return fallback;
}

export const codeOf = (error: unknown) => (error instanceof ApiRequestError ? error.code : null);
