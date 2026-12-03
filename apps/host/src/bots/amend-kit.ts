import type { CreatorReentry, ProposalDraft, ProposalRevision, ShortenOffer, WorkbenchEvent } from "@workbench/contracts";
import { AmendService, type AmendGrants } from "./amend-service.ts";
import type { RunRig } from "./run-kit.ts";
import { startedRun } from "./run-kit.ts";
import { BotService } from "./service.ts";
import { facts } from "./test-kit.ts";

// Tests only (0.5.8 55a): the amend service over a real gateway's run records (bots/run-kit.ts) with a real BotService
// (its creator engine is a stand-in that records what it was sent), and how each amend card kind is brought about —
// shared by the amend tests and HC-22's generator (channels/cardmsg-hc22-table.ts: messenger and phone places).

export type CreatorSent = { sessionId: string; requestId: string; text: string; engineText: string; origin?: import("@workbench/contracts").RequestOrigin };

export function amendParts(t: RunRig, options: { scrub?: (text: string) => string; subscribe?: boolean; grants?: AmendGrants | null; clock?: { now: number } } = {}) {
  const creatorSent: CreatorSent[] = [];
  const scrub = options.scrub ?? ((text: string) => text);
  const now = () => options.clock?.now ?? t.clock.now;
  const service = new BotService({
    store: t.store.bots, publish: (event: WorkbenchEvent) => t.bus.publish(event),
    sessions: () => t.manager.view.sessions, works: () => t.manager.view.works,
    createSession: (workId, request, activate) => t.manager.createSession(workId, request, activate),
    markCreator: (sessionId, proposalId) => t.manager.markCreator(sessionId, proposalId),
    send: async (sessionId, requestId, text, engineText, origin) => { creatorSent.push({ sessionId, requestId, text, engineText, ...(origin ? { origin } : {}) }); },
    note: (work) => t.projects.note(work), documents: () => [], items: (sessionId) => t.manager.items(sessionId).items,
    skills: async () => [], facts: facts(), defaultProvider: () => "claude", scrub, now,
  });
  const amend = new AmendService({
    store: t.store.amend, bots: t.store.bots, service, runs: t.runs, provisions: t.provisions, transaction: (run) => t.store.transaction(run),
    works: () => t.manager.view.works, sessions: () => t.manager.view.sessions, publish: (event) => t.bus.publish(event),
    ...(options.subscribe ? { subscribe: (listener: (event: WorkbenchEvent) => void) => t.bus.subscribe(listener) } : {}),
    scrub, now, grants: options.grants ?? null, notice: (sessionId, item) => t.manager.sink.upsertItem(sessionId, item),
  });
  return { service, amend, creatorSent };
}
export type AmendParts = ReturnType<typeof amendParts>;

/** The draft of an approved revision (what a creator would hand in again, changed by `edit`). */
export function draftOf(revision: ProposalRevision): ProposalDraft {
  const { hash: _h, at: _a, by: _b, readiness: _r, ...draft } = revision;
  return JSON.parse(JSON.stringify(draft)) as ProposalDraft;
}

/** A re-entry proposal for a run with ONE revision the creator wrote (`edit` of the run's approved revision). */
export async function amendProposal(t: RunRig, parts: AmendParts, runId: string, edit: (draft: ProposalDraft) => ProposalDraft, entrance: CreatorReentry = "amend", extra: { stepId?: string; lines?: string[] } = {}): Promise<{ id: string; revision: ProposalRevision }> {
  const run = t.runs.run(runId);
  const { proposal } = await parts.service.startCreator({ entrance, runId, ...(extra.stepId ? { stepId: extra.stepId } : {}), lines: extra.lines ?? (entrance === "shorten" ? ["기록 한 줄"] : []) });
  const base = t.store.bots.revisions(run.proposalId!).find((entry) => entry.hash === run.revisionHash)!;
  const appended = t.store.bots.append(proposal.id, edit(draftOf(base)), [], { kind: "relay", fromSessionId: proposal.creatorSessionId ?? "creator" }, t.clock.now, () => undefined);
  // As `workbench-bot propose` does after a revision: the screens and the messengers look again.
  t.bus.publish({ type: "bots.changed", proposalId: proposal.id, workId: run.workId });
  return { id: proposal.id, revision: appended.revision };
}

/** The amended plan every HC-22 setup uses: step 2's instruction changed and a verify step added (nothing widens). */
export const changeLater = (draft: ProposalDraft): ProposalDraft => ({
  ...draft, steps: [
    draft.steps[0]!, { ...draft.steps[1]!, instruction: "대조표의 근거와 빠진 항목을 함께 확인합니다" },
    { seq: 3, role: "검토", kind: "verify", instruction: "완료 기준을 하나씩 확인합니다", handsOver: [] },
  ],
});
/** The amended plan that changes the step in flight (step 1). */
export const changeFirst = (draft: ProposalDraft): ProposalDraft => ({ ...draft, steps: [{ ...draft.steps[0]!, instruction: "회신 PDF 두 건으로 요청표 5개 항목을 대조합니다" }, draft.steps[1]!] });

/** HC-22's setups for the amend kinds (on the mobile kit's gateway: `k.t` the run rig, `k.amend` these parts). */
export const AMEND_SETUPS = {
  amend_approval: async (k: { t: RunRig; amend: AmendParts }) => {
    const { run } = await startedRun(k.t);
    await amendProposal(k.t, k.amend, run.id, changeLater);
  },
  amend_inflight: async (k: { t: RunRig; amend: AmendParts }) => {
    const { run } = await startedRun(k.t);
    const made = await amendProposal(k.t, k.amend, run.id, changeFirst);
    const preview = k.amend.amend.preview(made.id);
    await k.amend.amend.approveRoute(made.id, made.revision.hash, preview.grantRevision, true, "pc");
  },
  shorten_suggestion: async (k: { t: RunRig; amend: AmendParts }) => {
    const { run } = await startedRun(k.t);
    const at = k.t.clock.now;
    const offer: ShortenOffer = { id: "offer-1", runId: run.id, workId: run.workId, teamId: run.teamId, planHash: run.revisionHash ?? "", state: "open", createdAt: at, updatedAt: at, proposalId: null,
      items: [{ key: "untouched:x", source: "untouched", seq: 2, role: "검토", what: "2단계 「검토」 — 대조표의 근거를 확인합니다", record: "지난 3번 모두 손대지 않고 지나감" }] };
    k.t.store.amend.saveOffer(offer);
    k.t.bus.publish({ type: "bots.changed", proposalId: null, workId: run.workId, runId: run.id, cards: true });
  },
};
