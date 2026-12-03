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
  skip: { pending: "skipped", turn_done: "skipped", waiting_person: "skipped", waiting_tool: "skipped", waiting_external: "skipped", rework: "skipped", failed: "skipped", needs_check: "skipped", taken_over: "skipped" },
  answer: { waiting_person: "dispatched" },
  signal: { waiting_external: "dispatched" },
  retry_tool: { waiting_tool: "dispatched" },
  lost: { dispatched: "needs_check", running: "needs_check" },
  rejected: { dispatched: "failed" },
  turn_started: { dispatched: "running", running: "running", needs_check: "running" },
  ask: { dispatched: "waiting_person", running: "waiting_person" },
  hold: { waiting_tool: "waiting_person", dispatched: "waiting_person", running: "waiting_person" },
  wait_tool: { dispatched: "waiting_tool", running: "waiting_tool" },
  wait: { dispatched: "waiting_external", running: "waiting_external" },
  declare: { dispatched: "dispatched", running: "running" },
  turn_failed: { dispatched: "failed", running: "failed", needs_check: "failed", waiting_person: "waiting_person", waiting_tool: "waiting_tool", waiting_external: "waiting_external" },
  // A restart at EVERY state: only a step in flight changes, and only to needs_check (never dispatched again).
  restart: { pending: "pending", dispatched: "needs_check", running: "needs_check", turn_done: "turn_done", verified: "verified", waiting_person: "waiting_person",
    waiting_tool: "waiting_tool", waiting_external: "waiting_external", rework: "rework", failed: "failed", needs_check: "needs_check", skipped: "skipped", taken_over: "taken_over" },
  pass: { turn_done: "verified" },
  rework: { turn_done: "rework+", verified: "rework+" },
  reset: { turn_done: "pending+", verified: "pending+" },
  budget: { pending: "waiting_person", rework: "waiting_person", needs_check: "waiting_person", failed: "waiting_person", waiting_tool: "waiting_person", waiting_external: "waiting_person" },
  // 0.5.8 53a (plan § 5 B1 · B4): the person's hands. Taking over: from a step running, waiting or failed (or not started);
  // never from a finished one. Again: a step that ran in this attempt. Restore: anything but a skipped step.
  take_over: { pending: "taken_over+", rework: "taken_over+", dispatched: "taken_over+", running: "taken_over+", waiting_person: "taken_over+", waiting_tool: "taken_over+", waiting_external: "taken_over+", failed: "taken_over+", needs_check: "taken_over+" },
  hand_in: { taken_over: "turn_done" },
  give_back: { taken_over: "pending+" },
  again: { dispatched: "dispatched+", running: "dispatched+", turn_done: "dispatched+", verified: "dispatched+", waiting_person: "dispatched+", waiting_tool: "dispatched+", waiting_external: "dispatched+", rework: "dispatched+", failed: "dispatched+", needs_check: "dispatched+" },
  restore: { pending: "turn_done+", dispatched: "turn_done+", running: "turn_done+", turn_done: "turn_done+", verified: "turn_done+", waiting_person: "turn_done+", waiting_tool: "turn_done+", waiting_external: "turn_done+", rework: "turn_done+", failed: "turn_done+", needs_check: "turn_done+", taken_over: "turn_done+" },
  set_back: { dispatched: "pending+", running: "pending+", turn_done: "pending+", verified: "pending+", waiting_person: "pending+", waiting_tool: "pending+", waiting_external: "pending+", rework: "pending+", failed: "pending+", needs_check: "pending+", taken_over: "pending+" },
};

/** turn_completed by the plan: declared + outputs found → turn_done; declared, outputs missing → needs_check; no done → one nudge, then needs_check. */
function turnCompleted(state: StepState, facts: TurnFacts): Expect | "nudge" | null {
  if (state === "waiting_person" || state === "waiting_tool" || state === "waiting_external") return state;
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
    // 0.5.8 53a: + taken_over, + take_over / hand_in / give_back / again / restore / set_back.
    expect(STEP_STATES).toHaveLength(13);
    expect(STEP_EVENTS).toHaveLength(28);
    expect(rows.length).toBe(13 * 27 + 13 * 16);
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
      // 0.5.8 53a: 「이 단계 다시」 is the person's too.
      if (move.ok && move.state === "dispatched") expect(["retry", "check_turn", "again"]).toContain(event);
    }
  });

  it("the attempt rises only by a person's retry or a review's verdict (0.5.8: or the person's hands)", () => {
    for (const [state, event, facts] of rows) {
      const move = moveStep(state, event, facts ?? undefined);
      if (move.ok && move.attempt === "next") expect(["retry", "rework", "reset", "take_over", "give_back", "again", "restore", "set_back"]).toContain(event);
    }
  });

  it("0.5.8 53a: nothing leaves taken_over but the person's result, giving it back, a restore, a skip or a set-back; a restart keeps it", () => {
    for (const event of STEP_EVENTS) {
      const move = moveStep("taken_over", event, { declared: true, outputsOk: true, nudged: false, checking: false });
      if (move.ok && move.state !== "taken_over") expect(["hand_in", "give_back", "restore", "skip", "set_back"]).toContain(event);
    }
    expect(moveStep("taken_over", "restart")).toMatchObject({ ok: true, state: "taken_over" });
    expect(moveStep("verified", "take_over").ok).toBe(false);
    expect(moveStep("turn_done", "take_over").ok).toBe(false);
  });
});
