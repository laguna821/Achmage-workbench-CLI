import type { WorkflowRun } from "@workbench/contracts";
import type { PhoneBots } from "./scope.ts";

// 0.5.8 54c: whose project a team's run, a proposal or a person's card is, read from the gateway's own records — the
// device gateway admits a phone screen's route only for a project the device holds (devices/scope.ts `phoneRoute`).
// Nothing here reads a body; a card is known by the id the card builders give it (bots/card-build.ts, outward-text.ts).

export type PhoneBotsSources = {
  /** Every run (live and ended): a decided card stays known after its run moves on. */
  runs: () => WorkflowRun[];
  proposal: (proposalId: string) => { workId: string | null } | null;
  grant: (grantId: string) => { workId: string } | null;
  draft: (draftId: string) => { workId: string } | null;
  /** 0.5.8 55a: a 「더 짧게」 suggestion (bots/amend-store.ts), by its id. */
  shorten?: (offerId: string) => { workId: string } | null;
};

/** The card kinds whose id names a step (`<kind>:<stepId>:…`), a run (`<kind>:<runId>`) or no project. */
const STEP_CARDS = new Set(["hold", "usage", "limit", "question", "again", "wait", "check", "failed"]);
const RUN_CARDS = new Set(["paused", "end"]);
const EXPERT_CARDS = new Set(["case", "memory"]);

export function phoneBots(sources: PhoneBotsSources): PhoneBots {
  const runWork = (runId: string) => sources.runs().find((run) => run.id === runId)?.workId;
  return {
    runWork,
    proposalWork: (proposalId) => { const found = sources.proposal(proposalId); return found ? found.workId : undefined; },
    cardWork(cardId) {
      const at = cardId.indexOf(":");
      if (at < 1) return undefined;
      const kind = cardId.slice(0, at), rest = cardId.slice(at + 1);
      if (!rest) return undefined;
      if (EXPERT_CARDS.has(kind)) return null;
      if (RUN_CARDS.has(kind)) return runWork(rest);
      if (STEP_CARDS.has(kind)) {
        for (const run of sources.runs()) if (run.steps.some((step) => rest === step.id || rest.startsWith(`${step.id}:`))) return run.workId;
        return undefined;
      }
      // 0.5.8 55a: the amended plan's approval and its in-flight choice are the proposal's project; 「더 짧게」 its run's.
      if (kind === "plan" || kind === "amend" || kind === "amend-inflight") { const found = sources.proposal(rest); return found ? found.workId : undefined; }
      if (kind === "shorten") return sources.shorten?.(rest)?.workId;
      if (kind === "widen" || kind === "withdraw") {
        for (let index = rest.indexOf(":"); index > 0; index = rest.indexOf(":", index + 1)) { const found = sources.grant(rest.slice(0, index)); if (found) return found.workId; }
        return undefined;
      }
      if (kind === "outward") return sources.draft(rest)?.workId;
      return undefined;
    },
  };
}
