import type { StepState } from "@workbench/contracts";

// The step machine of a project team's run (0.5.7 B5 / B6, plan § 3.8), as one pure function: a step's state and an
// event → the next state, or a refusal. No model, no clock, no I/O — run-service.ts feeds it what it observed (a receipt,
// a turn's start and end, a tool call, a person's choice, a restart) and records the answer.
//
//   pending → dispatched → running → turn_done → verified
//                        ↘ waiting_person | waiting_external | rework | failed | needs_check | skipped
//
// - Delivery is not completion: a delivered request stays `dispatched`; `running` needs the request's own user item.
// - `turn_done` needs the member's `done` / `verdict` in that request AND the outputs found; then `pass` (no review step
//   follows, or the review / verify step passed it) → `verified`.
// - A turn that ended without `done`: one nudge (same attempt), then `needs_check`. A lost answer or a restart while
//   `dispatched` / `running` → `needs_check`; nothing here ever dispatches again by itself.
// - The attempt rises only by a person's 「다시 실행」 or a review's verdict (`rework` / `reset`) — and, 0.5.8 (53a), by the
//   person's hands: taking a step over, giving it back, 「이 단계 다시」, restoring an earlier attempt, and a later step set
//   back because an earlier one was done again. `taken_over` is the person's: nothing is in flight; only the person's
//   result (`hand_in`), 「팀원에게 다시 맡기기」 (`give_back`), a restore or 「건너뛰기」 ends it.

export type StepEvent =
  /** The gateway sends the step's request (its turn came: pending, or rework after a verdict). */
  | "start"
  /** A person: 「다시 실행」 (attempt + 1). */
  | "retry"
  /** A person: 「원본 확인 턴」 — a read-only request asking the member what it did. */
  | "check_turn"
  /** A person: 「건너뛰기」. */
  | "skip"
  /** A person answered the step's card. */
  | "answer"
  /** What an outside wait was for arrived (회신 옴, the date, a hub delivery, a file). */
  | "signal"
  /** The request's answer was lost (outcome unknown). */
  | "lost"
  /** The request was refused before it reached the conversation. */
  | "rejected"
  /** The request's own turn started (its user item). */
  | "turn_started"
  /** The member asked the person (`workbench-team ask`). */
  | "ask"
  /** The member waits for something outside (`workbench-team wait`). */
  | "wait"
  /** The member is blocked by a tool, until the person retries. */
  | "wait_tool"
  | "retry_tool"
  /** The approval broker held a request outside the grant (unit B2). */
  | "hold"
  /** The member handed in `done` / `verdict` during the turn (checked when the turn ends). */
  | "declare"
  /** The request's turn ended `completed` (facts say what was handed in). */
  | "turn_completed"
  /** The request's turn failed or was interrupted (not by a restart). */
  | "turn_failed"
  /** The request's turn was cut by the app restarting, or the gateway started again with the step in flight. */
  | "restart"
  /** The step is accepted: no review step follows it, or the following review / verify step passed it. */
  | "pass"
  /** A review / verify verdict sent the step back (attempt + 1). */
  | "rework"
  /** A step after the reworked one goes back to wait for its turn again (attempt + 1). */
  | "reset"
  /** The grant's budget refused the request the gateway was about to send (nothing was sent): the person decides. */
  | "budget"
  /** 0.5.8 B1: a person takes the step over (attempt + 1, by the person); a turn in flight is interrupted by the service. */
  | "take_over"
  /** 0.5.8 B1: the person's result is handed in (checked as a member's `done`). */
  | "hand_in"
  /** 0.5.8 B1: the person gives the step back to its member before finishing it (a new attempt, sent by the gateway). */
  | "give_back"
  /** 0.5.8 B4: the same step again with the person's sentence (attempt + 1; a turn in flight is interrupted first). */
  | "again"
  /** 0.5.8 B4: an earlier attempt's result becomes the step's result (attempt + 1). */
  | "restore"
  /** 0.5.8: a later step goes back to wait for its turn because the person did an earlier step again (attempt + 1). */
  | "set_back";

export const STEP_EVENTS: StepEvent[] = ["start", "retry", "check_turn", "skip", "answer", "signal", "lost", "rejected", "turn_started", "ask", "wait", "wait_tool", "retry_tool", "hold", "declare", "turn_completed", "turn_failed", "restart", "pass", "rework", "reset", "budget",
  "take_over", "hand_in", "give_back", "again", "restore", "set_back"];
export const STEP_STATES: StepState[] = ["pending", "dispatched", "running", "turn_done", "verified", "waiting_person", "waiting_tool", "waiting_external", "rework", "failed", "needs_check", "skipped", "taken_over"];

/** What the service knows when a turn ended completed. */
export type TurnFacts = {
  /** `done` / `verdict` was handed in for this request. */
  declared: boolean;
  /** Every declared output is there now (inside the project, a regular file, hashed). */
  outputsOk: boolean;
  /** The one nudge of this attempt was already sent. */
  nudged: boolean;
  /** The request was a 원본 확인 턴 (never nudged). */
  checking: boolean;
};

export type StepMove =
  | { ok: true; state: StepState; attempt: "same" | "next"; nudge?: boolean; problem?: "no_done" | "outputs" | "lost" | "restart" | "check" }
  | { ok: false; refusal: string };

const IN_FLIGHT: ReadonlySet<StepState> = new Set(["dispatched", "running"]);
const FINAL: ReadonlySet<StepState> = new Set(["verified", "skipped"]);
const go = (state: StepState, attempt: "same" | "next" = "same", extra: Partial<Extract<StepMove, { ok: true }>> = {}): StepMove => ({ ok: true, state, attempt, ...extra });
const no = (refusal: string): StepMove => ({ ok: false, refusal });

export const REFUSAL = {
  busy: "이 단계는 지금 일하는 중입니다. 턴이 끝난 뒤에 다시 해 주세요.",
  final: "이 단계는 이미 끝났습니다.",
  notWaiting: "이 단계는 지금 답을 기다리지 않습니다.",
  notExternal: "이 단계는 지금 회신을 기다리지 않습니다.",
  notCheck: "이 단계는 결과 확인이 필요한 상태가 아닙니다.",
  notRetry: "다시 실행은 결과 확인이 필요하거나 실패한 단계에서만 할 수 있습니다.",
  notInFlight: "이 단계는 지금 요청을 처리하는 중이 아닙니다.",
  notTurn: "이 단계의 턴이 끝나기를 기다리는 중이 아닙니다.",
  notStart: "이 단계는 시작할 차례가 아닙니다.",
  notReviewed: "이 단계는 검토를 기다리지 않습니다.",
  notTakeOver: "이 단계는 넘겨받을 수 없습니다(이미 끝났거나 사람이 하는 중입니다).",
  notTaken: "이 단계는 사람이 하는 중이 아닙니다. 먼저 「이 단계는 내가」를 눌러 주세요.",
  notAgain: "이 단계는 다시 할 결과가 없습니다(시작 전이거나 건너뛰었거나 사람이 하는 중입니다).",
  notRestore: "건너뛴 단계는 되돌릴 수 없습니다.",
  notSetBack: "이 단계는 시작 전이거나 건너뛰어 되돌릴 것이 없습니다.",
} as const;

/** 0.5.8 53a: the states a person may take over from (running, waiting, failed — and not started yet). */
const TAKEABLE: ReadonlySet<StepState> = new Set(["pending", "rework", "dispatched", "running", "waiting_person", "waiting_tool", "waiting_external", "failed", "needs_check"]);
/** 0.5.8 53a: the states 「이 단계 다시」 applies to (the step has run in this attempt). */
const AGAINABLE: ReadonlySet<StepState> = new Set(["dispatched", "running", "turn_done", "verified", "waiting_person", "waiting_tool", "waiting_external", "rework", "failed", "needs_check"]);

/** The step's next state for `event`, or why not. `facts`: only for `turn_completed`. */
export function moveStep(state: StepState, event: StepEvent, facts?: TurnFacts): StepMove {
  switch (event) {
    case "start":
      return state === "pending" || state === "rework" ? go("dispatched") : no(REFUSAL.notStart);
    case "retry":
      return state === "needs_check" || state === "failed" ? go("dispatched", "next") : IN_FLIGHT.has(state) ? no(REFUSAL.busy) : no(REFUSAL.notRetry);
    case "check_turn":
      return state === "needs_check" ? go("dispatched") : IN_FLIGHT.has(state) ? no(REFUSAL.busy) : no(REFUSAL.notCheck);
    case "skip":
      return FINAL.has(state) ? no(REFUSAL.final) : IN_FLIGHT.has(state) ? no(REFUSAL.busy) : go("skipped");
    case "answer":
      return state === "waiting_person" ? go("dispatched") : no(REFUSAL.notWaiting);
    case "signal":
      return state === "waiting_external" ? go("dispatched") : no(REFUSAL.notExternal);
    case "retry_tool":
      return state === "waiting_tool" ? go("dispatched") : no(REFUSAL.notRetry);
    case "lost":
      return IN_FLIGHT.has(state) ? go("needs_check", "same", { problem: "lost" }) : no(REFUSAL.notInFlight);
    case "rejected":
      return state === "dispatched" ? go("failed") : no(REFUSAL.notInFlight);
    case "turn_started":
      // A request that was delivered, then the gateway restarted or lost its answer: its own turn starting is a fact.
      return state === "dispatched" || state === "running" || state === "needs_check" ? go("running") : no(REFUSAL.notInFlight);
    case "hold": return state === "waiting_tool" || IN_FLIGHT.has(state) ? go("waiting_person") : no(REFUSAL.notInFlight);
    case "ask":
      return IN_FLIGHT.has(state) ? go("waiting_person") : no(REFUSAL.notInFlight);
    case "wait_tool": return IN_FLIGHT.has(state) ? go("waiting_tool") : no(REFUSAL.notInFlight);
    case "wait":
      return IN_FLIGHT.has(state) ? go("waiting_external") : no(REFUSAL.notInFlight);
    case "declare":
      return IN_FLIGHT.has(state) ? go(state) : no(REFUSAL.notInFlight);
    case "turn_completed": {
      // The member asked or waits: the turn ending is what it should do.
      if (state === "waiting_person" || state === "waiting_external" || state === "waiting_tool") return go(state);
      if (!IN_FLIGHT.has(state) && state !== "needs_check") return no(REFUSAL.notTurn);
      const f = facts ?? { declared: false, outputsOk: false, nudged: false, checking: false };
      if (f.declared) return f.outputsOk ? go("turn_done") : go("needs_check", "same", { problem: "outputs" });
      if (f.checking) return go("needs_check", "same", { problem: "check" });
      if (state === "needs_check") return go("needs_check", "same", { problem: "no_done" });
      return f.nudged ? go("needs_check", "same", { problem: "no_done" }) : go("dispatched", "same", { nudge: true });
    }
    case "turn_failed":
      if (state === "waiting_person" || state === "waiting_external" || state === "waiting_tool") return go(state);
      return IN_FLIGHT.has(state) || state === "needs_check" ? go("failed") : no(REFUSAL.notTurn);
    case "restart":
      return IN_FLIGHT.has(state) ? go("needs_check", "same", { problem: "restart" }) : go(state);
    case "pass":
      return state === "turn_done" ? go("verified") : no(REFUSAL.notReviewed);
    case "rework":
      return state === "turn_done" || state === "verified" ? go("rework", "next") : no(REFUSAL.notReviewed);
    case "budget":
      return state === "pending" || state === "rework" || state === "needs_check" || state === "failed" || state === "waiting_external" || state === "waiting_tool" ? go("waiting_person") : no(REFUSAL.notStart);
    case "reset":
      return state === "turn_done" || state === "verified" ? go("pending", "next") : no(REFUSAL.notReviewed);
    case "take_over":
      return TAKEABLE.has(state) ? go("taken_over", "next") : no(REFUSAL.notTakeOver);
    case "hand_in":
      return state === "taken_over" ? go("turn_done") : no(REFUSAL.notTaken);
    case "give_back":
      return state === "taken_over" ? go("pending", "next") : no(REFUSAL.notTaken);
    case "again":
      return AGAINABLE.has(state) ? go("dispatched", "next") : no(REFUSAL.notAgain);
    case "restore":
      return state === "skipped" ? no(REFUSAL.notRestore) : go("turn_done", "next");
    case "set_back":
      return state === "pending" || state === "skipped" ? no(REFUSAL.notSetBack) : go("pending", "next");
  }
}
