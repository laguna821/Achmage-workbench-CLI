import type {
  AgentProfile, Case, OfferMessage, PolicyAuditRow, RunView, Team, WorkflowRun, CaseAcceptance, CaseView, Expert, ExpertStarter, ExpertView, Mission, MissionRun, MissionView, ProjectProposal, ProposalSummary, Schedule, Session,
} from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";

// The expert screens' calls into the gateway's 0.5.7 routes (apps/host/src/bots/expert-http.ts, mission-http.ts,
// case-http.ts, http.ts). Nothing here decides anything; this file only names the routes and their shapes. A paired
// phone reaches the reads, take / drop of a memory candidate and snooze / dismiss of a case (devices/scope.ts).

const id = (value: string) => encodeURIComponent(value);

export const expertsApi = (api: Api) => ({
  list: () => api.request<{ experts: Expert[] }>("GET", "/api/experts").then((answer) => answer.experts),
  view: (expertId: string) => api.request<ExpertView>("GET", `/api/experts/${id(expertId)}`),
  remove: (expertId: string, expectedRevision: number) => api.request("DELETE", "/api/experts/" + id(expertId), { expectedRevision }),
  state: (expertId: string, action: "pause" | "retire" | "restore", expectedRevision: number) => api.request<ExpertView>("POST", `/api/experts/${id(expertId)}/${action}`, { expectedRevision }),
  writeRole: (expertId: string, text: string, expectedRevision: number) => api.request<ExpertView["role"]>("PUT", `/api/experts/${id(expertId)}/role`, { text, expectedRevision }),
  desk: (expertId: string) => api.request<{ session: Session }>("POST", `/api/experts/${id(expertId)}/desk`, {}),
  take: (expertId: string, candidateId: string) => api.request<ExpertView>("POST", `/api/experts/${id(expertId)}/memory/candidates/${id(candidateId)}/take`, {}),
  drop: (expertId: string, candidateId: string) => api.request<ExpertView>("POST", `/api/experts/${id(expertId)}/memory/candidates/${id(candidateId)}/drop`, {}),
  takeAll: (expertId: string) => api.request<ExpertView>("POST", `/api/experts/${id(expertId)}/memory/candidates/take-all`, {}),
  editLine: (expertId: string, index: number, before: string, text: string, expectedRevision: number) => api.request<ExpertView>("PUT", `/api/experts/${id(expertId)}/memory/lines/${index}`, { before, text, expectedRevision }),
  removeLine: (expertId: string, index: number, before: string, expectedRevision: number) => api.request<ExpertView>("DELETE", `/api/experts/${id(expertId)}/memory/lines/${index}`, { before, expectedRevision }),
  undo: (expertId: string, changeId: string) => api.request<ExpertView>("POST", `/api/experts/${id(expertId)}/memory/changes/${id(changeId)}/undo`, {}),
  /** 0.6.4 E1: 참고 자료 (an absolute path the gateway checks exists). */
  addReference: (expertId: string, kind: "folder" | "file", path: string) => api.request<ExpertView>("POST", `/api/experts/${id(expertId)}/references`, { kind, path }),
  removeReference: (expertId: string, referenceId: string) => api.request<ExpertView>("DELETE", `/api/experts/${id(expertId)}/references/${id(referenceId)}`),
  promote: (profileId: string) => api.request<ExpertView>("POST", "/api/experts/promote", { profileId }),
  profiles: () => api.request<{ profiles: AgentProfile[] }>("GET", "/api/agent-profiles").then((answer) => answer.profiles),
  missions: (expertId: string) => api.request<{ missions: Mission[] }>("GET", `/api/experts/${id(expertId)}/missions`).then((answer) => answer.missions),
  mission: (expertId: string, missionId: string) => api.request<MissionView>("GET", `/api/experts/${id(expertId)}/missions/${id(missionId)}`),
  missionState: (expertId: string, missionId: string, action: "pause" | "resume" | "end", expectedRevision: number) => api.request<Mission>("POST", `/api/experts/${id(expertId)}/missions/${id(missionId)}/${action}`, { expectedRevision }),
  editMission: (expertId: string, missionId: string, patch: Partial<Pick<Mission, "purpose" | "notifyWhen" | "reviewAt" | "sources">>, expectedRevision: number) => api.request<Mission>("PATCH", `/api/experts/${id(expertId)}/missions/${id(missionId)}`, { ...patch, expectedRevision }),
  lookNow: (expertId: string, missionId: string) => api.request<{ run: MissionRun }>("POST", `/api/experts/${id(expertId)}/missions/${id(missionId)}/run`, {}),
  setSchedule: (scheduleId: string, enabled: boolean) => api.request<Schedule>("PATCH", `/api/schedules/${id(scheduleId)}`, { enabled }),
  cases: (all = false) => api.request<{ cases: Case[] }>("GET", `/api/bots/cases${all ? "?all=1" : ""}`).then((answer) => answer.cases),
  caseView: (caseId: string) => api.request<CaseView>("GET", `/api/bots/cases/${id(caseId)}`),
  caseAction: (caseId: string, action: "snooze" | "dismiss" | "resolve") => api.request<Case>("POST", `/api/bots/cases/${id(caseId)}/${action}`, {}),
  accept: (caseId: string) => api.request<CaseAcceptance>("POST", `/api/bots/cases/${id(caseId)}/accept`, {}),
  link: (caseId: string, workId: string) => api.request<Case>("POST", `/api/bots/cases/${id(caseId)}/link`, { workId }),
  merge: (caseId: string, other: string) => api.request<Case>("POST", `/api/bots/cases/${id(caseId)}/merge`, { other }),
  separate: (caseId: string, other: string) => api.request<CaseView>("POST", `/api/bots/cases/${id(caseId)}/separate`, { other }),
  /** 「프로젝트로」 through a proposal (another unit's route): absent on this gateway → 404, and the key is hidden. */
  propose: (caseId: string, into: "new" | string = "new") => api.request<{ proposal: ProjectProposal; session: Session | null; sent: boolean; problem: string | null; again: boolean }>("POST", `/api/bots/cases/${id(caseId)}/propose`, { into }),
  /** 그대로 진행 → 메신저로 보내기 (the revision on screen). */
  sendOffer: (proposalId: string, hash: string) => api.request<OfferMessage[]>("POST", "/api/bots/offers/send", { proposalId, hash }),
  snoozeProposal: (proposalId: string) => api.request<ProjectProposal>("POST", `/api/bots/proposals/${id(proposalId)}/snooze`, {}),
  offerSettings: () => api.request<{ messenger: boolean }>("GET", "/api/bots/offers/settings"),
  setOfferSettings: (messenger: boolean) => api.request<{ messenger: boolean }>("POST", "/api/bots/offers/settings", { messenger }),
  teams: () => api.request<Team[]>("GET", "/api/bots/teams"),
  runs: (workId: string) => api.request<WorkflowRun[]>("GET", `/api/bots/runs?workId=${id(workId)}`),
  run: (runId: string) => api.request<RunView>("GET", `/api/bots/runs/${id(runId)}`),
  /** 기록 (F2): the broker's record, newest first; `before` pages. */
  audit: (filter: { grantId?: string; sessionId?: string; before?: number | null; limit?: number }) => api.request<{ rows: (PolicyAuditRow & { requestId?: string | null })[] }>("GET", `/api/policy/audit?${new URLSearchParams(Object.entries({ grantId: filter.grantId, sessionId: filter.sessionId, before: filter.before ?? undefined, limit: filter.limit }).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, String(value)])).toString()}`),
  proposals: () => api.request<ProposalSummary[]>("GET", "/api/bots/proposals"),
  startCreator: (body: { description?: string; starter?: ExpertStarter | null }) =>
    api.request<{ proposal: ProjectProposal; session: Session; sent: boolean; problem: string | null }>("POST", "/api/bots/creators", { entrance: "expert", ...body, activate: true }),
});

export type ExpertsApi = ReturnType<typeof expertsApi>;

/** The route is not on this gateway (a 404 the router gives for an unknown path, or 501): hide what needs it. */
export const missingRoute = (error: unknown) => error instanceof ApiRequestError && ((error.status === 404 && /^(not_found|route|unknown)/.test(error.code)) || error.status === 405 || error.status === 501);
