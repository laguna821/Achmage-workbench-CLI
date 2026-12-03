import type { WorkflowRun } from "@workbench/contracts";
import type { LedgerExtraItem } from "./ledger-count.ts";

// 0.5.8 unit 53a: the two ledger units 51e reserved — 넘겨받은 것 (B1) and 내가 고친 것 (B2, and B4: the person corrected an
// attempt with a sentence or put an earlier result back) — read by rule from each step's `hands` log (run-service.ts). The
// unit list does not change. The person's hand-in, giving a step back, the B2 choice and a later step set back are parts
// of the one act already counted (one take-over, one correction), so they add nothing.

const EDITED = new Set(["handover_edited", "again", "restored"]);

export function handsLedger(run: WorkflowRun): LedgerExtraItem[] {
  const items: LedgerExtraItem[] = [];
  for (const step of run.steps) for (const event of step.hands ?? []) {
    if (event.kind === "took_over") items.push({ unit: "took_over", label: `${step.seq}단계를 넘겨받아 직접 함`, at: event.at, place: event.place, stepSeq: step.seq });
    else if (EDITED.has(event.kind)) {
      const label = event.kind === "handover_edited" ? `${step.seq}단계 인계 문서를 고침(${event.from ?? "?"}판 → ${event.to ?? "?"}판)`
        : event.kind === "again" ? `${step.seq}단계를 내 말을 붙여 다시 함` : `${step.seq}단계를 이전 결과로 되돌림`;
      items.push({ unit: "edited", label, at: event.at, place: event.place, stepSeq: step.seq });
    }
  }
  return items;
}
