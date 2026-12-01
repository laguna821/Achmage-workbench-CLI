import { describe, expect, it } from "vitest";
import type { StepState } from "@workbench/contracts";
import { moveStep, STEP_EVENTS, STEP_STATES, type StepEvent, type TurnFacts } from "./run-machine.ts";

// The step machine as a GENERATED table (0.5.7 B5 / B6): every state × every event → the state it goes to, or a
// refusal. The expectation below is written as the plan reads (§ 3.8), not derived from the code: what is allowed is
// listed; everything not listed must be refused. `turn_completed` is generated over every combination of its facts.

type Expect = StepState | `${StepState}+` /* attempt + 1 */;
const ALLOWED: Record<Exclude<StepEvent, "turn_completed">, Partial<Record<StepState, Expect>>> = {
  start: { pending: "dispatched", rework: "dispatched" },
  retry: { needs_check: "dispatched+", failed: "dispatched+" },
  check_turn: { needs_check: "dispatched" },
  skip: { pending: "skipped", turn_done: "skipped", waiting_person: "skipped", waiting_external: "skipped", rework: "skipped", failed: "skipped", needs_check: "skipped" },
  answer: { waiting_person: "dispatched" },
  signal: { waiting_external: "dispatched" },
  lost: { dispatched: "needs_check", running: "needs_check" },
  rejected: { dispatched: "failed" },
  turn_started: { dispatched: "running", running: "running", needs_check: "running" },
  ask: { dispatched: "waiting_person", running: "waiting_person" },
  hold: { dispatched: "waiting_person", running: "waiting_person" },
  wait: { dispatched: "waiting_external", running: "waiting_external" },
  declare: { dispatched: "dispatched", running: "running" },
  turn_failed: { dispatched: "failed", running: "failed", needs_check: "failed", waiting_person: "waiting_person", waiting_external: "waiting_external" },
  // A restart at EVERY state: only a step in flight changes, and only to needs_check (never dispatched again).
  restart: { pending: "pending", dispatched: "needs_check", running: "needs_check", turn_done: "turn_done", verified: "verified", waiting_person: "waiting_person",
    waiting_external: "waiting_external", rework: "rework", failed: "failed", needs_check: "needs_check", skipped: "skipped" },
  pass: { turn_done: "verified" },
  rework: { turn_done: "rework+", verified: "rework+" },
  reset: { turn_done: "pending+", verified: "pending+" },
  budget: { pending: "waiting_person", rework: "waiting_person", needs_check: "waiting_person", failed: "waiting_person", waiting_external: "waiting_person" },
};

/** turn_completed by the plan: declared + outputs found → turn_done; declared, outputs missing → needs_check; no done → one nudge, then needs_check. */
function turnCompleted(state: StepState, facts: TurnFacts): Expect | "nudge" | null {
  if (state === "waiting_person" || state === "waiting_external") return state;
  if (state !== "dispatched" && state !== "running" && state !== "needs_check") return null;
  if (facts.declared) return facts.outputsOk ? "turn_done" : "needs_check";
  if (facts.checking || state === "needs_check" || facts.nudged) return "needs_check";
  return "nudge";
}

const rows: [StepState, StepEvent, TurnFacts | null][] = [];
for (const state of STEP_STATES) for (const event of STEP_EVENTS) {
  if (event !== "turn_completed") { rows.push([state, event, null]); continue; }
  for (const declared of [false, true]) for (const outputsOk of [false, true]) for (const nudged of [false, true]) for (const checking of [false, true]) rows.push([state, event, { declared, outputsOk, nudged, checking }]);
}

describe("step machine (generated table)", () => {
  it("covers every state and event", () => {
    expect(STEP_STATES).toHaveLength(11);
    expect(STEP_EVENTS).toHaveLength(20);
    expect(rows.length).toBe(11 * 19 + 11 * 16);
  });

  it.each(rows.map(([state, event, facts]) => [`${state} × ${event}${facts ? ` ${JSON.stringify(facts)}` : ""}`, state, event, facts] as const))("%s", (_name, state, event, facts) => {
    const move = moveStep(state, event, facts ?? undefined);
    const expected = event === "turn_completed" ? turnCompleted(state, facts!) : ALLOWED[event][state] ?? null;
    if (expected === null) {
      expect(move.ok, "refused").toBe(false);
      if (!move.ok) expect(move.refusal).toMatch(/[가-힣]/);
      return;
    }
    expect(move.ok).toBe(true);
    if (!move.ok) return;
    if (expected === "nudge") {
      expect(move).toMatchObject({ state: "dispatched", attempt: "same", nudge: true });
      return;
    }
    const next = expected.endsWith("+");
    expect(move.state).toBe(next ? expected.slice(0, -1) : expected);
    expect(move.attempt).toBe(next ? "next" : "same");
    expect(move.nudge ?? false).toBe(false);
  });

  it("never sends again by itself: no event but a person's or the gateway's start leaves needs_check for dispatched", () => {
    for (const event of STEP_EVENTS) {
      const move = moveStep("needs_check", event, { declared: false, outputsOk: false, nudged: false, checking: false });
      if (move.ok && move.state === "dispatched") expect(["retry", "check_turn"]).toContain(event);
    }
  });

  it("the attempt rises only by a person's retry or a review's verdict", () => {
    for (const [state, event, facts] of rows) {
      const move = moveStep(state, event, facts ?? undefined);
      if (move.ok && move.attempt === "next") expect(["retry", "rework", "reset"]).toContain(event);
    }
  });
});
