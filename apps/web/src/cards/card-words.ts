import { CARD_PLACE_LABEL, STOP_KINDS, type CardDecision, type CardPassage, type CardSubject, type PassageKind, type PersonCard, type StopKind } from "@workbench/contracts";

// The cards' words on screen (plain Korean; no ids, no hashes). The cards' own text is the gateway's (made by rule).

/** "오후 3:10" — the decided line's clock. */
export const clock12 = (at: number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit", hour12: true });

/** "정함: 이번만 허용 · 텔레그램에서 · 오후 3:10" — a decided card in one line. */
export function decidedLine(card: Pick<PersonCard, "choices"> | null, decision: CardDecision): string {
  const label = card?.choices.find((choice) => choice.id === decision.choiceId)?.label ?? decision.choiceId;
  return `정함: ${label} · ${CARD_PLACE_LABEL[decision.place]}에서 · ${clock12(decision.at)}`;
}

/** The one key filled per card (the decision the card is about); the others are quiet keys. */
export const PRIMARY: Record<StopKind, string> = {
  hold: "once", limit_budget: "continue", limit_repeat: "continue", question: "answer", needs_check: "check", step_failed: "retry",
  run_end: "end", plan_approval: "approve", case: "propose", memory: "take_all", widen_suggestion: "add", withdraw_suggestion: "withdraw",
  // 0.5.8 53b: the open draft's key; once handed over the first choice (보냈음) is the filled one.
  outward: "send",
  // 0.5.8 55a: the amended plan's approval, the in-flight choice (keep is the safe default), 「더 짧게」 (no one filled key).
  amend_approval: "approve", amend_inflight: "keep", shorten_suggestion: "remove",
};

/** A widening choice said plainly (rule 7: the person widens). */
export const WIDENS = "허락 범위가 넓어집니다";
/** A system-initiated suggestion (rule 14): nothing changes until a choice is pressed. */
export const NOTHING_UNTIL_PRESSED = "누르기 전에는 아무것도 바뀌지 않습니다.";

/** The quiet rows (passages): what they are, on the 지금 list and the run card. */
export const PASSAGE_TITLE: Record<PassageKind, string> = {
  usage_wait: "사용 한도로 기다림 — 저절로 이어 감",
  waiting_tool: "도구 복구 대기",
  waiting_external: "회신 기다림",
  answered_again: "이미 답한 질문에 기록으로 답함",
  paused: "멈춤",
};

/**
 * What a paused run answers to an action that would send (the gateway's line, run-service.ts PAUSED_LINE): the keys
 * that would send are disabled with it while paused.
 */
export const PAUSED_REASON = "멈춘 일감입니다. 「이어 가기」를 누른 뒤에 해 주세요.";

/** The choices that would send something to a member (disabled while the run is paused; D-5). */
export const SENDS = new Set(["once", "add", "deny", "continue", "answer", "check", "retry", "retry_local", "retry_tool", "now", "arrived"]);
export const sends = (choiceId: string) => SENDS.has(choiceId) || choiceId.startsWith("pick:");

/** Where the card is: the person's names only. */
export function subjectLine(subject: CardSubject): string {
  const parts = [subject.work, subject.run ? `일감 「${subject.run}」` : null, subject.step, subject.expert && !subject.step ? `전문가 ${subject.expert}` : null]
    .filter((part): part is string => Boolean(part && part.trim()));
  return parts.join(" · ");
}

export const kindTitle = (card: Pick<PersonCard, "kind">) => STOP_KINDS[card.kind].title;

/** A document's revision on screen: a number reads 「N판」; anything else (a content hash) is not shown. */
export const revisionWord = (revision: string | number | null) => (typeof revision === "number" ? `${revision}판` : /^\d+$/.test(String(revision ?? "")) ? `${revision}판` : null);

/**
 * The request block is shown unless the headline already holds the request whole (one line, not shortened): the request
 * is said once on the PC (51f). A long, multi-line or shortened request is shown in full in the basis.
 */
export const showsRequest = (card: PersonCard) => {
  const text = card.basis.request?.text;
  if (!text) return false;
  return !(text === text.trim() && !/\s{2,}|\n/.test(text) && card.headline.endsWith(`: ${text}`));
};

/**
 * The basis is folded when it is longer than about five lines (51f; never cut: every line stays in the card, behind its
 * key). Counted as a person sees it: the request block, the place, the rule, the documents (one line), the counters
 * (one line) and each further line.
 */
export const LONG_BASIS = 5;
export const basisSize = (card: PersonCard) => card.basis.lines.length + (card.basis.places.length ? 1 : 0) + (card.basis.documents.length ? 1 : 0)
  + (card.basis.counts.length ? 1 : 0) + (showsRequest(card) ? 2 : 0) + (card.basis.rule ? 1 : 0);

/**
 * 0.5.8 51f (plan B3): 「질문을 바꾼다」 beside 다시 / 건너뛰기 — on the repeat-guard card, and on a step that failed three
 * times (the attempt is the last part of the failed card's id, made by the gateway's builder). It is not a choice of the
 * card: the card keeps waiting; the creator is called back for that step (entrance `reframe`).
 */
export const REFRAME_AFTER = 3;
export function reframeOffered(card: Pick<PersonCard, "kind" | "id" | "subject">): boolean {
  if (!card.subject.runId || !card.subject.stepId) return false;
  if (card.kind === "limit_repeat") return true;
  if (card.kind !== "step_failed") return false;
  const attempt = Number(card.id.split(":").at(-1));
  return Number.isFinite(attempt) && attempt >= REFRAME_AFTER;
}
export const REFRAME_LABEL = "질문을 바꾼다";
export const REFRAME_EFFECT = "크리에이터를 다시 불러 이 단계의 목표를 결과로 다시 적고 다른 길을 찾습니다. 새 판은 승인해야 바뀌고, 이 카드는 그대로 기다립니다.";

export const passageKey = (passage: CardPassage) => `${passage.id}@${passage.revision}`;
