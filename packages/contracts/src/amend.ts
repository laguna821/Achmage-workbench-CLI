import type { CardPlace, StopChoiceDef, StopKindDef } from "./cards.ts";

// 0.5.8 unit 55a (plan ux/backlog-058.md § 5 B3 · Z5 · Z6, § 5.9 「다시 불려 오는 때」; rules 2, 3, 9, 10, 16; HC-04, HC-19,
// HC-21, HC-22). One act ends all three: a NEW revision of the plan the person approves. Nothing here changes a plan, a
// run, a team or a grant until that approval (bound to the revision's hash, as 0.5.7's approval is):
//
//   B3 — 남은 계획 고치기: an approved re-entry revision (amend / reframe / shorten / tools-changed) is APPLIED to the
//        team's live run as ONE recorded transition (steps, run, team, grant, journal in one database transaction).
//        Finished steps are never touched; an in-flight step the new revision changes waits for the person's ONE choice
//        (그대로 끝내게 둔다 / 멈추고 새 계획대로); the rest is replaced. A wider grant is shown apart, line by line, on the
//        card that is approved (「허락 범위가 넓어집니다」) — the card's revision binds those lines.
//   Z5 — 다음에는 더 짧게: when a repeated run ends, ONE suggestion picked BY RULE from the ledger's queries.
//   Z6 — 도구가 바뀌면 다시 묻기: once per (plan revision, tool change), a passage that lists the steps and checks with
//        "무엇을 막으려고 있는가" and "마지막으로 걸린 때" (by rule from the journal).

// ── the three card kinds (registry entries; spread into cards.ts STOP_KINDS) ───────────────────────────────

const c = (id: string, label: string, extra: Partial<StopChoiceDef> = {}): StopChoiceDef => ({ id, label, widens: false, outward: false, ...extra });

export type AmendStopKind = "amend_approval" | "amend_inflight" | "shorten_suggestion";

/** The amendment's approval, the in-flight choice and the 「더 짧게」 suggestion — each with its judgement (HC-15). */
export const AMEND_STOP_KINDS: Record<AmendStopKind, StopKindDef> = {
  amend_approval: { kind: "amend_approval", title: "고친 계획 승인", systemInitiated: false,
    judgement: "돌고 있는 팀의 남은 단계를 이 판으로 바꿔도 되는지(넓어지는 허락 범위가 있으면 그것까지) 정한다.",
    prevents: "사람이 보지 않은 계획으로 남은 단계가 바뀌거나, 보지 않은 만큼 허락 범위가 넓어지는 것",
    choices: [c("approve", "이 판으로 바꾸기", { widens: true }), c("snooze", "나중에"), c("decline", "하지 않기")] },
  amend_inflight: { kind: "amend_inflight", title: "하던 단계를 어떻게 할까요", systemInitiated: false,
    judgement: "새 판이 바꾸는, 지금 일하는 중인 단계를 그대로 끝내게 둘지, 멈추고 새 계획대로 할지 정한다.",
    prevents: "하던 일이 사람 모르게 멈춰 그 결과를 잃거나, 바뀐 계획과 다른 일이 끝까지 가는 것",
    // `stop:<seq>` choices are added per step when more than one in-flight step changes (one card, every combination
    // the person needs: all kept, all stopped, or one stopped).
    choices: [c("keep", "그대로 끝내게 둔다"), c("stop", "멈추고 새 계획대로")] },
  shorten_suggestion: { kind: "shorten_suggestion", title: "다음에는 더 짧게", systemInitiated: true,
    judgement: "기록을 보니 줄일 수 있어 보이는 단계를, 다음 판에서 빼거나 합치거나 도구 · 스킬로 바꿀지 정한다.",
    prevents: "같은 일을 열 번째에도 처음처럼 하는 것 — 그리고 사람이 고르지 않은 단계가 저절로 빠지는 것",
    // Per item: `remove:<n>` · `merge:<n>` · `tool:<n>` · `keep:<n>` (n = the item's number on the card).
    choices: [c("remove", "빼기"), c("merge", "합치기"), c("tool", "도구 · 스킬로 바꾸기"), c("keep", "그대로")] },
};

/** The line on every card and screen where an amended grant allows more than the grant in force (HC-04). */
export const AMEND_WIDENS_LINE = "허락 범위가 넓어집니다";
/** And where it allows less. */
export const AMEND_NARROWS_LINE = "허락 범위가 좁아집니다";
/** A finished step on the 바뀌는 것 list (rule 3: never re-run). */
export const AMEND_FINISHED_LINE = "그대로(끝난 단계는 다시 돌지 않습니다)";
/** A member the amended plan no longer has: its conversation is kept, marked. */
export const AMEND_LEFT_LINE = "이 일감에서 빠짐";
/** The journal's line when a reframed step starts afresh. */
export const REFRAME_RESET_LINE = "질문을 바꿔 이 단계의 목표가 새로 적혔고, 되풀이 세기는 처음부터 다시 셉니다.";

// ── B3: what changes ───────────────────────────────────────────────────────────────────────────────────────

/** One plain line of 바뀌는 것 (old → new per step); finished steps are listed as 그대로. */
export type AmendChangeKind = "same" | "finished" | "added" | "removed" | "moved" | "instruction" | "member" | "kind";
export type AmendChange = {
  kind: AmendChangeKind;
  /** The step's number in the run now (null: a step the new revision adds). */
  seq: number | null;
  /** Its number in the new revision (null: removed). */
  newSeq: number | null;
  role: string;
  old: string | null;
  new: string | null;
  /** The plain line (「3단계 「검토」: 지시 — "…" → "…"」). */
  line: string;
  /** The run's step is in flight now (dispatched, running, waiting, needs checking, taken over …). */
  inFlight?: boolean;
};

/** The grant compared with the grant in force, line by line (plain words; never ids). */
export type GrantDiff = { widening: string[]; narrowing: string[] };

/** Pinned output as it stood before an amendment. No output or completed step is rewritten by review. */
export type PriorResultReview = {
  id: string; runId: string; stepId: string; seq: number; attempt: number;
  path: string | null; artifactId: string | null; revision: number | null; sha256: string | null; planHash: string | null;
  state: "affected" | "unknown" | "unchanged";
  reasons: string[];
  decision?: { choice: "keep" | "revise"; reason: string; at: number; place: CardPlace };
};

/** What approving this re-entry revision would do now (`GET /api/bots/amend/proposals/:id`; the card carries the same). */
export type AmendPreview = {
  proposalId: string;
  entrance: import("./plan-shape.ts").CreatorReentry;
  hash: string | null;
  /** The team's live run it applies to, or null: the team's plan moves for its next run (a run that ended, a shorten). */
  runId: string | null;
  teamId: string | null;
  /** 바뀌는 것, in the new order. */
  changes: AmendChange[];
  /** The plan-level lines: 목표 · 완료 기준 · 쓰임 · 맡은 사람(팀원) added / removed. */
  plan: string[];
  /** The grant in force's revision the comparison was made with (the approval is bound to it with the hash). */
  grantRevision: number | null;
  grant: GrantDiff;
  /** In-flight steps the new revision changes: the ONE choice after approval asks about these. */
  inFlight: { stepId: string; seq: number; role: string; line: string }[];
  membersAdded: string[];
  membersRemoved: string[];
  results?: PriorResultReview[];
  /** Where it stands: open (not approved), approved (waiting for the in-flight choice or the apply), applied, kept. */
  state: AmendState | "open";
  /** One plain line of what approving does. */
  line: string;
};

/**
 * An amendment's record (`plan_amendments`): written BEFORE the approval (its intent, bound to the grant revision and the
 * widening lines the person saw), then `approved` → (`choosing`) → `applied`; `kept` when no live run took it (the
 * team's next run uses it); `stale` when the grant in force moved so that the widening differs from what was approved.
 */
export type AmendState = "intent" | "approved" | "choosing" | "applied" | "kept" | "stale";
export type InFlightChoice = { keep: number[]; stop: number[]; place: CardPlace; at: number; attempts?: { stepId: string; seq: number; attempt: number }[] };
export type PlanAmendment = {
  proposalId: string;
  hash: string;
  entrance: import("./plan-shape.ts").CreatorReentry;
  workId: string;
  teamId: string | null;
  runId: string | null;
  state: AmendState;
  grantRevision: number | null;
  widening: string[];
  choice: InFlightChoice | null;
  place: CardPlace | null;
  results?: PriorResultReview[];
  /** What it did (the journal's lines), once applied. */
  lines: string[];
  problem: string | null;
  createdAt: number;
  updatedAt: number;
};

// ── Z5: 다음에는 더 짧게 ───────────────────────────────────────────────────────────────────────────────────────

export const SHORTEN_LINE = "다음에는 더 짧게 할 수 있습니다";
/** At most this many items on one suggestion. */
export const SHORTEN_ITEMS_MAX = 4;
/** A suggestion not answered is gone after this many days (rule 14: it does not pile up). */
export const SHORTEN_DAYS = 7;
export type ShortenSource = "untouched" | "format_only" | "same_answer";
export type ShortenAnswer = "remove" | "merge" | "tool" | "keep";
export const SHORTEN_ANSWER_LABEL: Record<ShortenAnswer, string> = { remove: "빼기", merge: "합치기", tool: "도구 · 스킬로 바꾸기", keep: "그대로" };
export type ShortenItem = {
  /** Stable within the plan revision (the 그대로 memory is keyed on it). */
  key: string;
  source: ShortenSource;
  seq: number | null;
  role: string | null;
  /** What it is (「3단계 「서식 맞추기」」, 「허락 범위 밖 요청 · make report」). */
  what: string;
  /** Its record, by rule (「지난 3번 모두 손대지 않고 지나감」). */
  record: string;
  answer?: ShortenAnswer | null;
};
export type ShortenOffer = { id: string; runId: string; workId: string; teamId: string; planHash: string; items: ShortenItem[]; state: "open" | "sent" | "kept" | "gone"; createdAt: number; updatedAt: number; proposalId?: string | null };

// ── Z6: 도구가 바뀌면 다시 묻기 ─────────────────────────────────────────────────────────────────────────────────

/** The role note's two parts (new notes are written so; existing notes are not rewritten). */
export const ROLE_NOTE_PARTS = ["오래 남길 것", "다시 살필 절차"] as const;
export const ROLE_NOTE_GUIDE_VERSION = 1;
/** One sentence of the creator's guidance (versioned; appended to its instructions). */
export const ROLE_NOTE_GUIDE = `[역할 노트 두 부분 · ${ROLE_NOTE_GUIDE_VERSION}판] 새 역할 노트(전문가의 역할)는 「## ${ROLE_NOTE_PARTS[0]}」(맡은 일, 절대 하지 않는 것, 받는 사람의 요구)과 「## ${ROLE_NOTE_PARTS[1]}」(순서, 중간 요약, 되묻기처럼 도구가 좋아지면 덜어 낼 수 있는 절차) 두 부분으로 나눠 쓰세요. 이미 있는 노트는 고쳐 쓰지 마세요. (막으려는 것: 도구가 바뀐 뒤에도 무엇을 덜어 낼지 몰라 낡은 절차가 그대로 남는 것)`;
export const NEVER_CAUGHT = "한 번도 걸린 적 없음";
/** What changed since the plan's last approval (one plain line each). */
export type ToolsChange = { kind: "engine" | "model" | "build"; role: string | null; from: string | null; to: string | null; line: string };
export type ToolsItem = {
  key: string;
  kind: "step" | "check" | "limit" | "recheck";
  seq: number | null;
  role: string | null;
  text: string;
  /** 무엇을 막으려고 있는가 (the plan's `why`; 「아직 안 적음」 when none). */
  why: string;
  /** 마지막으로 걸린 때, by rule from the journal (or NEVER_CAUGHT). */
  lastCaught: string;
};
/** `GET /api/bots/amend/tools?teamId=` — null when nothing changed or it was already shown for this change. */
export type ToolsSheet = { teamId: string; workId: string; runId: string | null; planHash: string; key: string; title: string; changes: ToolsChange[]; items: ToolsItem[];
  pending?: { lines: string[]; state: "retry" | "check" };
};
/** What the person chose on the sheet (그대로 둔다 / 다시 살핀다 with lines). */
export type ToolsAnswer = { key: string; choice: "keep" | "recheck"; lines?: string[] };

/** What a run that ended well ran with, by rule (the journal's closing entry and the note's ledger section). */
export type RunConditions = { roles: { role: string; engine: string; model: string | null }[]; forms: string[]; hands: { seq: number; role: string; by: "person" | "member" | "workbench" }[]; line: string };

/** The routes (apps/host/src/bots/amend-http.ts). */
export const AMEND_ROUTES = {
  preview: "GET /api/bots/amend/proposals/:id",
  tools: "GET /api/bots/amend/tools?teamId=",
  toolsAnswer: "POST /api/bots/amend/tools/:teamId",
  start: "POST /api/bots/runs/:id/amend",
} as const;
/** The prefix a person types in a run's 줄기 on a messenger (and the phone's text box sends the rest). */
export const AMEND_WORDS = "남은 계획 고치기";
