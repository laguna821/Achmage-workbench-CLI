import { CARD_PLACE_LABEL, type CardPlace, type JournalEntry } from "@workbench/contracts";
import { OVERRULE_DECISION } from "./limit-rules.ts";

// Reading the work journal for the person's ledger (0.5.8 unit 51e). The journal (bot_journal, run-store.ts) keeps each
// transition as sentences the GATEWAY wrote from fixed patterns (journal-text.ts) — so what happened can be read back by
// rule from (kind, who, title, decision), with no new logging and no model. ledger.test.ts runs every fact through
// `journalText` and back through `readEntry`, so a change of a sentence pattern fails there, not silently here.
// Entries written by 0.5.7 read the same way (the patterns are 0.5.7's; 0.5.8 added the place suffix and three kinds).

export type RaiseKind = "question" | "hold" | "limit_budget" | "limit_repeat" | "limit_usage" | "needs_check" | "step_failed";

export type LedgerEvent =
  /** A card was raised for the person on a step (the stop shown). `target`: what it is about (a question, a command). */
  | { e: "raise"; card: RaiseKind; target: string | null }
  | { e: "answer"; answer: string; place: CardPlace }
  | { e: "hold_choice"; choice: "once" | "add" | "deny"; place: CardPlace }
  | { e: "continue"; overrule: boolean; place: CardPlace }
  | { e: "person_step"; action: "retry" | "skip" | "check_turn"; place: CardPlace }
  | { e: "tick"; place: CardPlace }
  | { e: "end_person"; place: CardPlace }
  | { e: "end_rule" }
  | { e: "usage_freed" }
  | { e: "answered_again"; question: string | null }
  | { e: "signal" }
  | { e: "arrived"; place: CardPlace }
  | { e: "paused"; place: CardPlace }
  | { e: "unpaused"; place: CardPlace }
  /** 0.5.8 53b: the person's choice on a member's draft (내가 보낸다 · 보냈음 · 고쳐서 다시 · 보내지 않기). */
  | { e: "outward"; choice: string; place: CardPlace }
  | { e: "amend_approval" | "amend_inflight" | "shorten_answer" | "shorten_offer" | "review_result"; place: CardPlace | null }
  /** Everything else (a step started, done, a verdict, a lesson…): not counted. */
  | { e: "other" };

const PERSON = "사람";
const WORKBENCH = "Workbench";
const PLACES = Object.entries(CARD_PLACE_LABEL) as [CardPlace, string][];

/** Where the person decided: the suffix the gateway writes (run-service.ts placeSuffix); none = a 0.5.7 route (the PC). */
export function placeOf(decision: string | null): CardPlace {
  if (!decision) return "pc";
  for (const [place, label] of PLACES) if (decision.endsWith(` · ${label}에서 정함`)) return place;
  return "pc";
}

/** The step number a title starts with (「3단계 · …」), or null. */
export function seqOf(title: string): number | null {
  const found = /^(\d+)단계 · /.exec(title);
  return found ? Number(found[1]) : null;
}

/** The member's own words as the journal marks them ("(팀원의 말) …"). */
const memberWords = (text: string | null) => (text && text.startsWith("(팀원의 말) ") ? text.slice("(팀원의 말) ".length) : null);
const stripPlace = (decision: string) => decision.replace(/ · [^·]+에서 정함$/, "");

/** What one journal entry tells the ledger. */
export function readEntry(entry: Pick<JournalEntry, "kind" | "who" | "title" | "checked" | "judgement" | "decision" | "action" | "place">): LedgerEvent {
  const { kind, who, title } = entry;
  const decision = entry.decision ?? "";
  // v0.5.8 journaled the approval, choice and reply with these fixed titles, before structured actions existed.
  let action = entry.action;
  if (!action && kind === "decided" && who === PERSON) {
    if (/ · 고친 판 [0-9]+$/.test(title) && decision.startsWith("새 판을 승인함(사람)")) action = "amend_approval";
    else if (title.endsWith(" · 하던 단계")) action = "amend_inflight";
    else if (/^다음에는 더 짧게 · [0-9]+번$/.test(title)) action = "shorten_answer";
  }
  if (action) return { e: action, place: entry.place ?? PLACES.find(([, label]) => decision.endsWith(` · ${label}에서 정함`))?.[0] ?? null };
  switch (kind) {
    case "waiting":
      return title.endsWith("· 사람에게 질문") ? { e: "raise", card: "question", target: memberWords(entry.judgement) } : { e: "other" };
    case "held": {
      if (title.endsWith("· 허락 범위 밖")) return { e: "raise", card: "hold", target: /허락 범위 밖이라 실행하지 않았습니다: 「(.*)」\.$/.exec(entry.checked)?.[1] ?? null };
      if (title.endsWith("· 사용 한도")) return { e: "raise", card: "limit_usage", target: null };
      if (title.endsWith("· 같은 요청 반복")) return { e: "raise", card: "limit_repeat", target: null };
      if (title.endsWith("· 허락 범위의 한도")) return { e: "raise", card: "limit_budget", target: null };
      return { e: "other" };
    }
    case "needs_check": return { e: "raise", card: "needs_check", target: null };
    case "failed": return { e: "raise", card: "step_failed", target: null };
    case "resumed": return who === PERSON ? { e: "arrived", place: placeOf(decision) } : { e: "signal" };
    case "ended": return who === PERSON ? { e: "end_person", place: placeOf(decision) } : { e: "end_rule" };
    case "decided": {
      if (who === WORKBENCH) {
        if (title.endsWith("· 사용 한도 풀림")) return { e: "usage_freed" };
        if (title.endsWith("· 앞서 한 답으로 이어 감")) return { e: "answered_again", question: memberWords(entry.judgement) };
        return { e: "other" };
      }
      if (who !== PERSON) return { e: "other" };
      const place = placeOf(decision);
      const plain = stripPlace(decision);
      if (title.endsWith("· 사람의 답")) return { e: "answer", answer: plain.replace(/^질문에 답함\(사람\): /, ""), place };
      if (title.endsWith("· 사람의 선택")) return { e: "hold_choice", choice: plain.startsWith("이번만 허용") ? "once" : plain.startsWith("범위에 추가") ? "add" : "deny", place };
      if (title.endsWith("· 사람의 결정")) {
        if (plain.startsWith("이어서 하기(사람)")) return { e: "continue", overrule: false, place };
        if (plain.startsWith(OVERRULE_DECISION)) return { e: "continue", overrule: true, place };
        if (plain.includes("다시 실행하기로 함")) return { e: "person_step", action: "retry", place };
        if (plain.includes("건너뛰기로 함")) return { e: "person_step", action: "skip", place };
        if (plain.includes("원본 확인 턴을 보내기로 함")) return { e: "person_step", action: "check_turn", place };
        return { e: "other" };
      }
      if (title.startsWith("완료 기준 ")) return { e: "tick", place };
      // 0.5.8 53b: a decision on a member's draft (journal-text.ts `outward`) is a decided card.
      if (title.endsWith("· 보낼 초안")) return { e: "outward", choice: plain.replace(/\(사람이 고름\).*$|\(.*$/, "").trim(), place };
      if (title === "일감 멈춤") return { e: "paused", place };
      if (title === "일감 이어 가기") return { e: "unpaused", place };
      return { e: "other" };
    }
    default: return { e: "other" };
  }
}
