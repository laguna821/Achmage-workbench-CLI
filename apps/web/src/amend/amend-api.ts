import type { AmendPreview, ProposalApproval, ToolsAnswer, ToolsSheet } from "@workbench/contracts";
import type { Api } from "../api.ts";

// 0.5.8 unit 55a: the screens' calls into the amend unit's routes (apps/host/src/bots/amend-http.ts). Nothing here decides:
// the gateway does. A re-entry's revision is approved through its card (the same as 지금, the messengers and the phone),
// or through the 0.5.7 route with the grant revision the screen showed (the widening lines are on what is approved).

const id = (value: string) => encodeURIComponent(value);

export const amendApi = (api: Api) => ({
  preview: (proposalId: string) => api.request<AmendPreview>("GET", `/api/bots/amend/proposals/${id(proposalId)}`),
  approve: (proposalId: string, hash: string, proceed: boolean, grantRevision: number | null) =>
    api.request<ProposalApproval & { amendment?: unknown }>("POST", `/api/bots/proposals/${id(proposalId)}/approve`, { hash, grantRevision, ...(proceed ? { proceed: true } : {}) }),
  toolsOpen: (workId: string) => api.request<{ sheet: ToolsSheet | null }>("POST", `/api/bots/amend/works/${id(workId)}/tools/open`, {}),
  toolsAnswer: (workId: string, answer: ToolsAnswer) => api.request<{ line: string; proposalId: string | null }>("POST", `/api/bots/amend/works/${id(workId)}/tools`, answer),
  /** The phone's text box: 「남은 계획 고치기」 with the person's line (the creator called back; nothing changes until approved). */
  start: (runId: string, line: string) => api.request<{ line: string }>("POST", `/api/bots/runs/${id(runId)}/amend`, { line }),
});
