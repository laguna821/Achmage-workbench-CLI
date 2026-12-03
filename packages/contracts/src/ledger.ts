import type { CardPlace } from "./cards.ts";
import type { RunState } from "./bots.ts";

// The person's ledger (사람의 장부, 0.5.8 unit 51e, plan § 1.4 and Z1). For one run of a team, counted BY RULE from what the
// gateway already records (the work journal, the approved plan, the cards' decisions, the grant's record) — no new step for
// the person, no model. It is a record, not a score: the counts are never weighted, summed into a number of merit, turned
// into percentages or ranked; the time the work waited for the person stands beside the counts, never multiplied in.
//
// The counting units are FIXED and VERSIONED (rule: "the unit must be the same before and after"). A later version may ADD
// a unit; it never renames, removes or changes the rule of one, and a count made under version 1 is never recomputed under
// another rule (a stored ledger keeps its `version`).

export const LEDGER_VERSION = 1 as const;

/** The counting units of version 1 (ids are stable). */
export type LedgerUnitId =
  | "answered_question" | "decided_card" | "edited" | "took_over"
  | "chose" | "waited_on_me" | "passed" | "system_first" | "outside";

/**
 * `step`: a step the person MUST do to finish the job (these and only these add up to 「이번에 실제로 한 것」);
 * `chosen`: something the person chose to do though the work did not need it (멈춤, 이어 가기, 회신 옴, 지금 보내기);
 * `duration`: time, shown beside the counts; `passage`: what went on without asking; `system`: what the system said first;
 * `outside`: work done by hand outside Workbench, as the person said it (unknown when not said).
 */
export type LedgerUnitClass = "step" | "chosen" | "duration" | "passage" | "system" | "outside";

export type LedgerUnitDef = {
  id: LedgerUnitId;
  label: string;
  class: LedgerUnitClass;
  /** The unit that will count it (reserved now so the list does not change when it arrives); null: counted now. */
  reserved: string | null;
  /** The version that added it. */
  since: number;
};

/** Version 1 — pinned by a test. Add only at the end, with a higher `since`. */
export const LEDGER_UNITS: readonly LedgerUnitDef[] = [
  { id: "answered_question", label: "내가 답한 질문", class: "step", reserved: null, since: 1 },
  { id: "decided_card", label: "내가 정한 카드", class: "step", reserved: null, since: 1 },
  { id: "edited", label: "내가 고친 것", class: "step", reserved: "B2", since: 1 },
  { id: "took_over", label: "넘겨받은 것", class: "step", reserved: "B1", since: 1 },
  { id: "chose", label: "내가 골라서 한 것", class: "chosen", reserved: null, since: 1 },
  { id: "waited_on_me", label: "나를 기다린 시간", class: "duration", reserved: null, since: 1 },
  { id: "passed", label: "묻지 않고 지나간 것", class: "passage", reserved: null, since: 1 },
  { id: "system_first", label: "시스템이 먼저 꺼낸 말", class: "system", reserved: null, since: 1 },
  { id: "outside", label: "밖에서 한 일", class: "outside", reserved: null, since: 1 },
];

/** The units whose counts make 「이번에 실제로 한 것」 (class `step`). */
export const LEDGER_STEP_UNITS = LEDGER_UNITS.filter((unit) => unit.class === "step").map((unit) => unit.id);

/** What a ledger line is about, per unit. */
export type LedgerQuestionKind = "plan" | "today" | "member";
export type LedgerCardKind = "plan_approval" | "hold" | "limit_budget" | "limit_repeat" | "limit_usage" | "needs_check" | "step_failed" | "criterion" | "run_end";
export type LedgerChoiceKind = "paused" | "unpaused" | "arrived" | "usage_now" | "suggestion";
export type LedgerPassageKind = "usage_wait" | "answered_again" | "answered_from_record" | "allowed_in_scope" | "external_signal";

export const LEDGER_KIND_LABEL: Record<LedgerQuestionKind | LedgerCardKind | LedgerChoiceKind | LedgerPassageKind, string> = {
  plan: "작전지도의 정할 것", today: "지금은 이 일을 어떻게 하시나요", member: "팀원의 질문",
  plan_approval: "작전지도 승인", hold: "허락 범위 밖 요청", limit_budget: "허락 범위의 한도", limit_repeat: "같은 요청 반복",
  limit_usage: "사용 한도", needs_check: "결과 확인 필요", step_failed: "단계 실패", criterion: "완료 기준 표시", run_end: "여기까지",
  paused: "멈춤", unpaused: "이어 가기", arrived: "회신 옴", usage_now: "사용 한도 중 지금 보내기", suggestion: "제안에 답함",
  usage_wait: "사용 한도가 풀려 저절로 이어 감", answered_again: "앞서 한 답으로 이어 감", answered_from_record: "기록에서 채운 정할 것",
  allowed_in_scope: "허락 범위 안이라 묻지 않음", external_signal: "회신 · 날짜 · 폴더로 기다림이 끝남",
};

/** One counted fact. `label` is one plain line; no ids. */
export type LedgerItem = {
  unit: LedgerUnitId;
  kind: LedgerQuestionKind | LedgerCardKind | LedgerChoiceKind | LedgerPassageKind | string;
  label: string;
  at: number;
  /** Where the person decided (cards and answers); null when the record does not say or nobody decided. */
  place: CardPlace | null;
  stepSeq: number | null;
  /** Cards: from when it was raised to when it was decided (ms); null when the record does not show when it was raised. */
  waitedMs: number | null;
  journalId?: string;
  attempt?: number;
  /** The plan maker / operator can be the same person. This distinguishes work phases. */
  phase?: "setup" | "run";
  /** What the card or question was about (the question, the command), for the facts over runs. */
  target?: string;
  /** How the person answered it (the choice's words, the answer). */
  answer?: string;
};

/** 「Workbench 밖에서 손으로 고친 것이 있었나요?」 — asked once, at the end of a run, as a quiet row (a passage, never a stop). */
export type LedgerOutsideState = "not_asked" | "open" | "none" | "some" | "skipped" | "expired";
export type LedgerOutside = { state: LedgerOutsideState; line: string | null; at: number | null; place: CardPlace | null };
export const OUTSIDE_QUESTION = "Workbench 밖에서 손으로 고친 것이 있었나요?";
export type OutsideAnswer = "none" | "some" | "skip";
export const OUTSIDE_CHOICES: readonly { id: OutsideAnswer; label: string }[] = [
  { id: "none", label: "없음" }, { id: "some", label: "있음" }, { id: "skip", label: "건너뛰기" },
];
/** The row is offered this long after the run ended; unanswered, it goes away and the ledger says 「모름」. */
export const OUTSIDE_ROW_DAYS = 7;
export const OUTSIDE_LINE_MAX = 200;

/** The plan's baseline (51d `planLedger`): `today` null = 「모름」, undefined = not written; `plan` null = the plan has no natures. */
export type LedgerBaseline = { today: number | null | undefined; plan: number | null; unmarked: number; noTeam: boolean };

export type LedgerCounts = Record<Exclude<LedgerUnitId, "waited_on_me" | "outside">, number>;

/** Observations with exact command identity. A legacy run or an unidentified operation has no measurement. */
export type PermissionLoop = {
  stepSeq: number;
  approvals: number;
  repeatedApprovals: number;
  refusedRetries: number;
  /** Time from the most recent approval to the first observed successful shared-browser response, when linked. */
  executionDelayMs: number | null;
};
export type PersonLedger = {
  permissionLoops?: PermissionLoop[] | null;
  people?: { creator: number | null; recipient: number | null };
  waitIncomplete?: boolean;
  version: typeof LEDGER_VERSION;
  runId: string;
  workId: string;
  title: string;
  state: RunState;
  ended: boolean;
  endedAt: number | null;
  counts: LedgerCounts;
  /** 「이번에 실제로 한 것」: the sum of the `step` units. */
  steps: number;
  /** Outside work was said to exist: the real number is at least `steps + 1` (shown as 「…이상」). */
  stepsAtLeast: boolean;
  /** Outside work is not known (not asked yet, skipped, or not answered in time): shown as 「밖에서 한 일은 모름」. */
  outsideUnknown: boolean;
  /** 나를 기다린 시간 — the sum over cards (ms); beside the counts. */
  waitedMs: number;
  outside: LedgerOutside;
  baseline: LedgerBaseline;
  items: LedgerItem[];
  /** The before / after line (plain Korean, no percentages, no "saved"). */
  line: string;
  /** What the record cannot tell for this run (one line each). */
  unknown: string[];
  /** 0.5.8 55a (Z6): a run that ended well — the conditions it ran with (engine and model per role, forms, who did which step). */
  conditions?: string | null;
};

// ── over runs of the same plan (facts for Z5 「다음에는 더 짧게」; the queries, not the suggestion) ─────────────────────────

/** A step as it is matched across runs: the plan's role, kind and instruction (normalised). */
export type LedgerStepRef = { key: string; seq: number; role: string; kind: "work" | "review" | "verify"; instruction: string };
/** Steps the person never touched in each of the last `runs` runs (no answer, card, edit or take-over on that step). */
export type LedgerUntouched = LedgerStepRef & { runs: number };
/** Cards of the same kind and target answered the same way every time (at least twice). */
export type LedgerSameAnswer = { step: LedgerStepRef | null; kind: LedgerCardKind | LedgerQuestionKind; target: string; answer: string; times: number; runs: number };
/** Steps whose only recorded purpose is a format fix of the previous step (the plan's `nature` and `why`, by rule). */
export type LedgerFormatOnly = LedgerStepRef & { why: string; word: string; previous: string };

export type LedgerPlanFacts = {
  /** The plan the runs share (the proposal, else the team): runs are grouped by it, newest first. */
  title: string;
  runs: number;
  /** The N of 「the last N runs」 used for `untouched`. */
  lastRuns: number;
  untouched: LedgerUntouched[];
  sameAnswer: LedgerSameAnswer[];
  formatOnly: LedgerFormatOnly[];
};

export type WorkLedger = { projectDecisions?: Pick<import("./bots.ts").JournalEntry, "id" | "title" | "decision" | "at" | "place">[]; version: typeof LEDGER_VERSION; workId: string; runs: PersonLedger[]; plans: LedgerPlanFacts[] };

/** Default N for 「the last N runs」. */
export const LEDGER_LAST_RUNS = 3;
/** A rule / criteria step whose `why` holds one of these words (and is not the first step) is a format fix (pinned). */
export const FORMAT_FIX_WORDS: readonly string[] = ["꼴", "형식", "서식", "양식", "포맷", "모양", "변환", "바꾸기", "맞추"];

/** The note section the gateway writes when a run ends (rule 13); plain lines, rewritable, never inside the person's own. */
export const LEDGER_HEADING = "사람의 장부";

/**
 * Routes (the place of an answer is the ROUTE's: pc, or phone for a forwarded device request; never from the body).
 *   GET  /api/bots/runs/:id/ledger            → PersonLedger
 *   GET  /api/bots/works/:id/ledger           → WorkLedger (the project's runs, newest first, and the facts over runs)
 *   GET  /api/bots/ledger/outside             → LedgerOutsideRow[] (the quiet rows still offered)
 *   POST /api/bots/runs/:id/ledger/outside    { answer: "none" | "some" | "skip", line? } → PersonLedger (once per run)
 * Event: `bots.changed` with `ledger: true` (and the runId / workId) when a run's ledger row changed.
 */
export const LEDGER_ROUTES = {
  run: "/api/bots/runs/:id/ledger",
  work: "/api/bots/works/:id/ledger",
  outsideRows: "/api/bots/ledger/outside",
  outside: "/api/bots/runs/:id/ledger/outside",
} as const;

export type LedgerOutsideRow = { runId: string; workId: string; title: string; endedAt: number; question: string; choices: typeof OUTSIDE_CHOICES; until: number };
export type OutsideInput = { answer: OutsideAnswer; line?: string };

/** 40분 · 1시간 5분 · 2일 3시간 · 1분 미만 (ms → plain words). */
export function durationLine(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "1분 미만";
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), rest = minutes % 60;
  if (days) return hours ? `${days}일 ${hours}시간` : `${days}일`;
  if (hours) return rest ? `${hours}시간 ${rest}분` : `${hours}시간`;
  return `${rest}분`;
}
