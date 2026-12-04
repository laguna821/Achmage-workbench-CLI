import { isUnseen, RUN_STATE_LABEL, STEP_STATE_LABEL, type RunState, type Session, type StepState } from "@workbench/contracts";

// ONE state word for a conversation, everywhere it is shown (skin 2, ruling S3): the list column
// (both levels), the tabs' marks, 활동, 지금/home, the project page, the document head. Plain data
// (no React) so every surface and the tests read the same table. The words, in precedence order:
//   확인 필요 › 실패 › 진행 중 › 새 답 › 예약 › 완료
// 완료 is derived, not stored: idle, nothing unseen, no error, and a finished reply exists.
// A conversation that never answered (just created) has no word: `rowState` returns null.

export type RowStateId = "attention" | "failed" | "running" | "waiting" | "unseen" | "queued" | "done";

/**
 * The glyph is a name from the one icon set (`Icon`), except "turn": the quiet turning mark of a
 * running conversation (drawn by `StateMark`, nav/rows.tsx). `tone` is the CSS hook
 * (`tone-<tone>` on the glyph and the word); colour never says the state alone — the word does.
 */
export type RowStateGlyph = "alert" | "x" | "turn" | "dot" | "clock" | "check";
export type RowStateTone = "attention" | "error" | "active" | "new" | "queued" | "done";

export type RowStateInfo = { id: RowStateId; word: string; glyph: RowStateGlyph; tone: RowStateTone; rank: number };

/** The table, in precedence order (rank 0 wins). */
export const ROW_STATES: Record<RowStateId, RowStateInfo> = {
  attention: { id: "attention", word: "확인 필요", glyph: "alert", tone: "attention", rank: 0 },
  failed: { id: "failed", word: "실패", glyph: "x", tone: "error", rank: 1 },
  running: { id: "running", word: "진행 중", glyph: "turn", tone: "active", rank: 2 },
  // 0.5.3: a request waits for a free slot (the resource manager's line); 예약's mark, its own word.
  waiting: { id: "waiting", word: "대기 중", glyph: "clock", tone: "queued", rank: 2.5 },
  unseen: { id: "unseen", word: "새 답", glyph: "dot", tone: "new", rank: 3 },
  queued: { id: "queued", word: "예약", glyph: "clock", tone: "queued", rank: 4 },
  done: { id: "done", word: "완료", glyph: "check", tone: "done", rank: 5 },
};

export const ROW_STATE_ORDER: RowStateId[] = ["attention", "failed", "running", "waiting", "unseen", "queued", "done"];

export const isWorking = (session: Pick<Session, "status">) => session.status === "starting" || session.status === "running" || session.status === "interrupting";

/** Requests kept after a stop, a failure or a restart: they go only when the person sends them. */
export const heldCount = (session: Pick<Session, "queued">) => (session.queued ?? []).filter((entry) => entry.held).length;

export type RowStateOptions = {
  /** The conversation is on screen now: its reply is being read, so it is not "새 답". */
  onScreen?: boolean;
};

/**
 * The one state of a conversation (or a document/web AI — they are conversations too).
 * - 확인 필요: waits for an approval, or holds requests a stop left behind (only the person sends them)
 * - 실패: the engine failed (status error), or the last turn left an error and nothing runs
 * - 진행 중: starting, running or stopping
 * - 대기 중: a request waits for a free slot (0.5.3)
 * - 새 답: a reply not looked at (or marked unread), unless it is on screen
 * - 예약: requests wait for the turn to end
 * - 완료: idle, nothing unseen, a finished reply exists
 * - null: never answered yet (no word; rows show the hollow mark)
 */
export function rowState(session: Session, options: RowStateOptions = {}): RowStateInfo | null {
  if (session.status === "awaitingApproval") return ROW_STATES.attention;
  const working = isWorking(session);
  if (session.status === "error" || (!working && session.lastError)) return ROW_STATES.failed;
  if (!working && heldCount(session) > 0) return ROW_STATES.attention;
  if (working) return ROW_STATES.running;
  if (session.queued?.some((entry) => entry.slot && !entry.held)) return ROW_STATES.waiting;
  if (!options.onScreen && isUnseen(session)) return ROW_STATES.unseen;
  if (session.queued?.length) return ROW_STATES.queued;
  if (session.previewAt || session.preview) return ROW_STATES.done;
  return null;
}

// 0.5.7 project teams: a step's (and so a team member's) state and a run's, in the plan's words
// (contracts STEP_STATE_LABEL / RUN_STATE_LABEL) on this table's glyphs and tones. Ranks keep the same
// precedence: what waits for the person first, then failures, work going on, quiet waits, the rest.
const teamWord = (base: RowStateInfo, word: string, rank: number): RowStateInfo => ({ ...base, word, rank });
const STEP_ROW: Record<StepState, RowStateInfo> = {
  needs_check: teamWord(ROW_STATES.attention, STEP_STATE_LABEL.needs_check, 0),
  waiting_person: teamWord(ROW_STATES.attention, STEP_STATE_LABEL.waiting_person, 0.1),
  failed: teamWord(ROW_STATES.failed, STEP_STATE_LABEL.failed, 1),
  running: teamWord(ROW_STATES.running, STEP_STATE_LABEL.running, 2),
  rework: teamWord(ROW_STATES.waiting, STEP_STATE_LABEL.rework, 2.1),
  turn_done: teamWord(ROW_STATES.waiting, STEP_STATE_LABEL.turn_done, 2.2),
  // Delivered is not done (plan § 2.1-4): the request reached the conversation, its turn has not begun.
  dispatched: teamWord(ROW_STATES.waiting, STEP_STATE_LABEL.dispatched, 2.4),
  waiting_tool: teamWord(ROW_STATES.queued, STEP_STATE_LABEL.waiting_tool, 2.6),
  waiting_external: teamWord(ROW_STATES.queued, STEP_STATE_LABEL.waiting_external, 2.6),
  pending: teamWord(ROW_STATES.queued, STEP_STATE_LABEL.pending, 4),
  verified: teamWord(ROW_STATES.done, STEP_STATE_LABEL.verified, 5),
  skipped: teamWord(ROW_STATES.done, STEP_STATE_LABEL.skipped, 5.1),
  // 0.5.8 53a: the person took the step over — work going on (theirs), never an attention mark (it is not a stop).
  taken_over: teamWord(ROW_STATES.waiting, STEP_STATE_LABEL.taken_over, 2.05),
};
const RUN_ROW: Record<RunState, RowStateInfo> = {
  needs_check: teamWord(ROW_STATES.attention, RUN_STATE_LABEL.needs_check, 0),
  waiting_person: teamWord(ROW_STATES.attention, RUN_STATE_LABEL.waiting_person, 0.1),
  failed: teamWord(ROW_STATES.failed, RUN_STATE_LABEL.failed, 1),
  running: teamWord(ROW_STATES.running, RUN_STATE_LABEL.running, 2),
  verifying: teamWord(ROW_STATES.waiting, RUN_STATE_LABEL.verifying, 2.2),
  waiting_tool: teamWord(ROW_STATES.queued, RUN_STATE_LABEL.waiting_tool, 2.6),
  waiting_external: teamWord(ROW_STATES.queued, RUN_STATE_LABEL.waiting_external, 2.6),
  planned: teamWord(ROW_STATES.queued, RUN_STATE_LABEL.planned, 4),
  done: teamWord(ROW_STATES.done, RUN_STATE_LABEL.done, 5),
  cancelled: teamWord(ROW_STATES.done, RUN_STATE_LABEL.cancelled, 5.1),
};

/** A workflow step's one state (a team member's row shows its current or last step's). Null: no step yet. */
export function stepRowState(state: StepState | null | undefined): RowStateInfo | null {
  return state ? STEP_ROW[state] : null;
}

/**
 * 0.5.7 F1: a step held by a limit (the budget-style card). Never "작업 중": the grant's limit and a repeat wait for the
 * person; the engine's usage waits quietly and goes on by itself when it frees.
 */
export function limitStepRowState(cause: "budget" | "usage" | "repeat" | null | undefined): RowStateInfo {
  if (cause === "usage") return quiet("사용 한도 기다림", "clock", 2.7);
  return teamWord(ROW_STATES.attention, cause === "repeat" ? "같은 요청 반복" : "한도에 걸림", 0.15);
}

/** A step's word with its limit when one holds it (the member row, the run card, the card's head). */
export function heldStepRowState(step: { state: StepState; pausedNudge?: boolean; waiting?: { kind: string; budget?: { cause?: "budget" | "usage" | "repeat" } } | null } | null | undefined): RowStateInfo | null {
  if (step?.pausedNudge) return quiet("이어 가기 대기", "clock", 2.7);
  if (step?.waiting?.kind === "person" && step.waiting.budget) return limitStepRowState(step.waiting.budget.cause ?? "budget");
  return stepRowState(step?.state ?? null);
}

/** A workflow run's one state (the run card, the team's folded section). */
export function runRowState(state: RunState | null | undefined): RowStateInfo | null {
  return state ? RUN_ROW[state] : null;
}

/** A readiness item of a plan (실행 준비 상태): 됨 / 안 됨. */
export function readyRowState(ok: boolean): RowStateInfo {
  return ok ? teamWord(ROW_STATES.done, "됨", 5) : teamWord(ROW_STATES.attention, "안 됨", 0);
}

/** A step of making the team (생성 작업): done, doing (or waiting to go on), not yet, failed. */
export function provisionRowState(state: "pending" | "doing" | "done" | "failed"): RowStateInfo {
  return state === "done" ? teamWord(ROW_STATES.done, "됨", 5) : state === "doing" ? teamWord(ROW_STATES.running, "하는 중", 2)
    : state === "failed" ? teamWord(ROW_STATES.failed, "실패", 1) : teamWord(ROW_STATES.queued, "아직", 4);
}

/** A grant's state (허락 범위): on, paused, ended. */
export function grantRowState(state: "active" | "paused" | "expired" | "revoked" | "exhausted"): RowStateInfo {
  return state === "active" ? teamWord(ROW_STATES.done, "켜짐", 5) : state === "paused" ? teamWord(ROW_STATES.queued, "멈춤", 4)
    : teamWord(ROW_STATES.failed, state === "revoked" ? "거둠" : state === "expired" ? "기한 지남" : "다 씀", 1);
}

// 0.5.7 experts (C4): ONE state word for an expert's row and page, a mission's, a mission run's and a case's — on this
// table's glyphs and tones, never painted by hand on a screen.
const quiet = (word: string, glyph: RowStateGlyph, rank: number): RowStateInfo => ({ id: "queued", word, glyph, tone: "queued", rank });

/**
 * An expert's one state: 퇴역 › 멈춤 › 알릴 것 있음 (something waits for the person: memory candidates, open cases,
 * proposals) › 살펴보는 중 (one of its conversations works now) › 쉬는 중.
 */
export function expertRowState(expert: { state: "active" | "paused" | "retired" }, facts: { needs: number; working: boolean }): RowStateInfo {
  if (expert.state === "retired") return { id: "done", word: "퇴역", glyph: "x", tone: "done", rank: 6 };
  if (expert.state === "paused") return quiet("멈춤", "x", 4.5);
  if (facts.needs > 0) return teamWord(ROW_STATES.attention, "알릴 것 있음", 0.2);
  if (facts.working) return teamWord(ROW_STATES.running, "살펴보는 중", 2);
  return quiet("쉬는 중", "clock", 4.8);
}

/** A standing mission's state: on, paused, ended. */
export function missionRowState(state: "active" | "paused" | "ended"): RowStateInfo {
  return state === "active" ? teamWord(ROW_STATES.done, "켜짐", 5) : state === "paused" ? quiet("멈춤", "x", 4.5) : { id: "done", word: "끝남", glyph: "check", tone: "done", rank: 6 };
}

/** One wake of a mission: looked (with "새로 알릴 것 없음" when it filed nothing), skipped by the precheck, refused. */
export function missionRunRowState(run: { status: "sent" | "skipped" | "refused"; nothingNew?: boolean; casesFiled?: number; limit?: { kind: "budget" | "busy" | "usage" | "quiet" } | null }): RowStateInfo {
  // 0.5.7 F1: why a wake was not sent, by its limit (never "작업 중").
  if (run.limit && run.status !== "sent") {
    switch (run.limit.kind) {
      case "budget": return teamWord(ROW_STATES.failed, "오늘 한도", 1.1);
      case "usage": return quiet("사용 한도", "clock", 4.3);
      case "busy": return quiet("모아 둠", "clock", 4.35);
      case "quiet": return quiet("간격 늘림", "clock", 4.4);
    }
  }
  if (run.status === "refused") return teamWord(ROW_STATES.failed, "하지 않음", 1);
  if (run.status === "skipped") return quiet("건너뜀", "clock", 4.6);
  if (run.casesFiled) return teamWord(ROW_STATES.attention, `사안 ${run.casesFiled}건`, 0.3);
  if (run.nothingNew) return teamWord(ROW_STATES.done, "새로 알릴 것 없음", 5);
  return teamWord(ROW_STATES.done, "살펴봄", 5);
}

/** A case's state (사안): new (wants the person), later, taken to a project, passed on, ended. */
export function caseRowState(state: "open" | "offered" | "snoozed" | "accepted" | "dismissed" | "resolved"): RowStateInfo {
  switch (state) {
    case "open": case "offered": return teamWord(ROW_STATES.attention, "새 사안", 0.2);
    case "snoozed": return quiet("나중에", "clock", 4.4);
    case "accepted": return teamWord(ROW_STATES.done, "프로젝트로", 5);
    case "dismissed": return { id: "done", word: "넘김", glyph: "x", tone: "done", rank: 6 };
    case "resolved": return teamWord(ROW_STATES.done, "끝남", 5.2);
  }
}

/** The state that wins among several (a document's AIs, a project's conversations). */
export function leadState<T>(items: T[], stateOf: (item: T) => RowStateInfo | null): { item: T; state: RowStateInfo } | null {
  let best: { item: T; state: RowStateInfo } | null = null;
  for (const item of items) {
    const state = stateOf(item);
    if (state && (!best || state.rank < best.state.rank)) best = { item, state };
  }
  return best;
}

/** Does this state ask the person for something (the number on project rows and on 지금)? */
export const needsPerson = (state: RowStateInfo | null) => state?.id === "attention" || state?.id === "failed";

/**
 * A project's (or any group's) summary for its row: how many conversations need the person
 * (확인 필요 + 실패 → the small number pill) and how many run (→ the quiet running mark).
 */
export function groupState(sessions: Session[], onScreenId: string | null = null): { needs: number; running: number; unseen: number } {
  let needs = 0;
  let running = 0;
  let unseen = 0;
  for (const session of sessions) {
    const state = rowState(session, { onScreen: session.id === onScreenId });
    if (needsPerson(state)) needs += 1;
    else if (state?.id === "running") running += 1;
    else if (state?.id === "unseen") unseen += 1;
  }
  return { needs, running, unseen };
}
