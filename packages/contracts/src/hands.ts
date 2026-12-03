import type { CardPlace } from "./cards.ts";
import type { StepOutput, StepState } from "./bots.ts";

// 0.5.8 unit 53a — the person's hands on a running job (plan § 5 B1 · B2 · B4, the optional "왜" line; § 5.10 M4; rules 2,
// 3, 13, 16; HC-02, HC-03, HC-25). What a person does with their own hands is the person's initiative, never a stop: the
// screens show these as quiet actions, not cards. Every one of them goes through the gateway (bots/run-service.ts), the
// place written by the gateway from the route or the messenger adapter it came through — never from a body.
//
//   B1 「이 단계는 내가」 — take a running, waiting or failed step over; the member's turn is stopped and what it made so far
//      is kept as an earlier attempt (never overwritten); the person's result becomes the step's result, checked as a
//      member's `done` is (the files exist, hashed); 「팀원에게 다시 맡기기」 gives it back before it is finished.
//   B2 「인계 문서 고치기」 — the hand-over document between two steps edited by the person: the saved revision (판) is what
//      the next step's request names; a next step that already started with the older revision gets ONE choice
//      (「고친 판으로 이 단계 다시」 / 「그대로 두기」), never a silent replay.
//   B4 「이 단계 다시」 — one sentence from the person and the same step again (the sentence framed as the person's
//      instruction for that attempt); the previous attempt stays as an earlier attempt, restorable (「이전 결과로 되돌리기」).
//   왜 — at B1, B2, B4 the person MAY add one line of why (never required, never asked twice): kept with the attempt, shown
//      in the journal, and readable by later units as the reason and the condition beside the result (`HandReason`, E3).

/** One line of why (optional, at most this many characters). */
export const WHY_MAX = 200;
/** B4: the person's one sentence for the step's next attempt. */
export const AGAIN_NOTE_MAX = 500;
/** B1: the person's own text result (it becomes the step's hand-over document for a work step). */
export const HAND_TEXT_MAX = 20_000;
/** B1: files the person names as the step's result (as `done --output`). */
export const HAND_OUTPUTS_MAX = 10;

/** What a person did with their hands on a step (the step's `hands` log, oldest first). */
export type HandKind =
  /** B1: took the step over (the member's turn interrupted, its work so far kept as an earlier attempt). */
  | "took_over"
  /** B1: the person's result became the step's result. */
  | "handed_in"
  /** B1: gave a taken-over step back to its member (a new attempt of the member). */
  | "given_back"
  /** B2: the hand-over document this step left was corrected by the person (a new revision). */
  | "handover_edited"
  /** B2: the step started with an earlier revision of the hand-over it reads; the person chose to do it again with the corrected one. */
  | "handover_again"
  /** B2: … and chose to leave it as it is. */
  | "handover_kept"
  /** B4: the same step again with the person's sentence. */
  | "again"
  /** B4: an earlier attempt's result restored as the step's result. */
  | "restored"
  /** The step was set back to wait for its turn because the person did an earlier step again (its result kept as an attempt). */
  | "set_back";

export type HandEvent = {
  kind: HandKind;
  at: number;
  /** Where the person did it (written by the gateway from the route / adapter). */
  place: CardPlace;
  /** The person's one line of why, when given. */
  why: string | null;
  /** The step's attempt this made (the new one), or the attempt it was about. */
  attempt: number;
  /** B2: the revisions (판) of the hand-over document — the one before and the corrected one. B4 restore: `from` = the attempt restored. */
  from?: number | null;
  to?: number | null;
  /** B4: the person's sentence. */
  note?: string | null;
};

/** An earlier attempt of a step, kept as it was when it was set aside (its files kept by hash; never overwritten). */
export type StepAttempt = {
  attempt: number;
  /** Who made it. */
  by: "member" | "person";
  /** Why it was set aside. */
  ended: "interrupted" | "replaced" | "given_back" | "set_back";
  /** The state it had then (running, turn_done, failed …). */
  state: StepState;
  /** What it had made (paths in the project, sha256 by the gateway; a document's revision when it is one). */
  outputs: StepOutput[];
  summary: string | null;
  /** B4: the person's sentence this attempt ran with. */
  note: string | null;
  /** The person's why at the moment it was set aside. */
  why: string | null;
  at: number;
};

/** B1: the step is with the person now. */
export type StepTakeOver = {
  at: number;
  place: CardPlace;
  why: string | null;
  /** The state it was taken from. */
  from: StepState;
  /** What the member had made so far (the person starts from it); empty: from nothing. */
  draft: StepOutput[];
};

/** B2: one correction of the hand-over document a step left. */
export type StepHandoverEdit = { path: string; artifactId: string | null; from: number | null; to: number; sha256: string; at: number; place: CardPlace; why: string | null };

/** B2, on the NEXT step: it had started with an earlier revision of the hand-over the person corrected — one choice waits. */
export type HandoverStale = { fromStepId: string; fromSeq: number; path: string; from: number | null; to: number; at: number };

/** B4: the person's sentence the step's current attempt runs with. */
export type StepPersonNote = { text: string; why: string | null; at: number; place: CardPlace };

/** What the person may do with their hands on a step now (the screens offer only these). */
export type HandAction = "take_over" | "hand_in" | "give_back" | "again" | "restore" | "edit_handover" | "handover_again" | "handover_keep";

/** The hand-over document a step left, as the person can open and correct it. */
export type HandoverDoc = {
  runId: string;
  stepId: string;
  seq: number;
  role: string;
  /** Project-relative path. */
  path: string;
  artifactId: string | null;
  /** The revision (판) the next step reads now. */
  revision: number | null;
  /** The document's revision on disk now (higher than `revision` once the person saved a correction not yet handed). */
  current: number | null;
  sha256: string | null;
  by: "member" | "person";
  /** The step that reads it, and whether it already started with the revision it read. */
  next: { stepId: string; seq: number; role: string; started: boolean } | null;
};

/** Per step of a run view: what the hands can do, the hand-over it left, its earlier attempts, a waiting B2 choice. */
export type StepHands = {
  stepId: string;
  actions: HandAction[];
  handover: HandoverDoc | null;
  attempts: StepAttempt[];
  stale: HandoverStale | null;
  /** Who made the step's current result. */
  by: "member" | "person" | null;
};

/** E3: the reason and the condition beside a result — what later units read (`RunService.reasons`). */
export type HandReason = {
  runId: string;
  stepId: string;
  seq: number;
  role: string;
  kind: HandKind;
  why: string;
  /** By rule, what the result depended on (「팀원의 초안 2개에서 시작」, 「인계 문서 2판 → 3판」, 「사람의 말: …」). */
  condition: string;
  attempt: number;
  place: CardPlace;
  at: number;
};

// ── inputs (routes; the place is never one of them) ─────────────────────────────────────────────

export type TakeOverInput = { why?: string | null };
/**
 * B1's result. Work step: `text` (becomes the hand-over document at the step's own place when no `handover` is named),
 * `handover` (a project path, e.g. the document the person corrected), `outputs` (project paths). Review / verify step:
 * `verdict` ("pass" | "rework") and `note` (needed for rework).
 */
export type HandInInput = { text?: string | null; outputs?: string[]; handover?: string | null; verdict?: "pass" | "rework" | null; note?: string | null; why?: string | null };
export type GiveBackInput = { why?: string | null };
export type AgainInput = { note: string; why?: string | null };
export type RestoreInput = { attempt: number; why?: string | null };
/** B2: the revision the person saved and saw (bound: a different revision now answers 「바뀌었습니다」). */
export type HandoverInput = { revision: number; why?: string | null };
export type HandoverChoiceInput = { choice: "again" | "keep" };

/** Screen words (plain Korean; the messenger uses the same). */
export const HAND_LABEL: Record<HandAction, string> = {
  take_over: "이 단계는 내가",
  hand_in: "결과 넣기",
  give_back: "팀원에게 다시 맡기기",
  again: "이 단계 다시",
  restore: "이전 결과로 되돌리기",
  edit_handover: "인계 문서 고치기",
  handover_again: "고친 판으로 이 단계 다시",
  handover_keep: "그대로 두기",
};

/** What each does, one line beside it (rule 9: what it is there for). */
export const HAND_EFFECT: Record<HandAction, string> = {
  take_over: "팀원의 턴을 멈추고 이 단계를 직접 합니다. 팀원이 만든 것은 이전 시도로 남고, 그것에서 시작할 수 있습니다.",
  hand_in: "내 결과를 이 단계의 결과로 넣습니다. 파일이 실제로 있는지 확인한 뒤 다음 단계가 이것을 받습니다.",
  give_back: "끝내기 전에 이 단계를 팀원에게 돌려줍니다. 팀원이 새 시도로 다시 합니다.",
  again: "내 말 한 문장을 붙여 이 단계만 다시 합니다. 앞 시도의 결과는 이전 시도로 남습니다.",
  restore: "이전 시도의 결과를 이 단계의 결과로 되돌립니다. 지금 결과도 이전 시도로 남습니다.",
  edit_handover: "다음 단계가 받을 인계 문서를 탭에서 엽니다. 저장한 뒤 「고친 판을 넘기기」를 누르면 다음 단계가 그 판을 받습니다.",
  handover_again: "다음 단계가 앞 판으로 이미 시작했습니다. 고친 판으로 그 단계를 다시 합니다(앞 시도는 남습니다).",
  handover_keep: "다음 단계를 앞 판으로 한 그대로 둡니다. 고친 판은 문서에 남습니다.",
};

/** The optional why field: its placeholder (never required, never asked twice). */
export const WHY_PLACEHOLDER = "왜 (안 적어도 됩니다)";
/** B2's bar in the document tab. */
export const HANDOVER_BAR = "고친 판을 넘기기";

/** Messenger words (M4). 「내가」 + text or a file; 「이렇게 고쳐서 넘겨」 + the whole corrected file; 「다시: <한 문장>」. */
export const HAND_WORDS = { takeOver: "내가", correct: "이렇게 고쳐서 넘겨", again: "다시" } as const;

/** 0.5.8 53a routes (PC; `/api/bots` is not forwarded to a paired device). */
export const HANDS_ROUTES = {
  takeOver: "POST /api/bots/runs/:id/steps/:stepId/take-over",
  handIn: "POST /api/bots/runs/:id/steps/:stepId/hand-in",
  giveBack: "POST /api/bots/runs/:id/steps/:stepId/give-back",
  again: "POST /api/bots/runs/:id/steps/:stepId/again",
  restore: "POST /api/bots/runs/:id/steps/:stepId/restore",
  handover: "GET /api/bots/runs/:id/steps/:stepId/handover",
  handoverSave: "POST /api/bots/runs/:id/steps/:stepId/handover",
  handoverChoice: "POST /api/bots/runs/:id/steps/:stepId/handover-choice",
  handoverOf: "GET /api/bots/hands/handover?artifactId=",
  reasons: "GET /api/bots/runs/:id/reasons",
} as const;
