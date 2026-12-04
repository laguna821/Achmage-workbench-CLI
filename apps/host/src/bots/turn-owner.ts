import type { TranscriptItem, WorkflowStep } from "@workbench/contracts";

type End = Extract<TranscriptItem, { kind: "turnEnd" }>;

/** A steer shares its running native turn's end. Older transcripts record that relationship in delivery order. */
export function endsStep(step: WorkflowStep, end: End, items: readonly TranscriptItem[]): boolean {
  if (!step.requestId || !end.requestId) return false;
  if (step.requestId === end.requestId) return true;
  const base = step.commandId;
  if (!base || !step.requestId.startsWith(base + ".")) return false;
  if (end.requestId !== base && !end.requestId.startsWith(base + ".")) return false;
  let root = false;
  let delivered = false;
  for (const item of items) {
    if (item.id === end.id) return root && delivered;
    if (item.kind === "turnEnd" && (!item.requestId || item.requestId === end.requestId)) { root = false; delivered = false; }
    if (item.kind !== "user" || item.undelivered) continue;
    const owner = item.actor?.kind === "team" && item.actor.runId === step.runId && item.actor.stepId === step.id;
    if (!item.steered) {
      root = owner && item.id === `user:${end.requestId}`;
      delivered = false;
    } else if (root && owner && item.id === `user:${step.requestId}`) delivered = true;
  }
  return false;
}
