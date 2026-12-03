import {
  CARD_PLACE_LABEL, LEDGER_UNITS, OUTSIDE_ROW_DAYS, durationLine,
  type LedgerItem, type LedgerUnitId, type PersonLedger,
} from "@workbench/contracts";

// The words of the person's ledger on screen (0.5.8 unit 51h). A record, not a score: the line is the gateway's own
// sentence (the same bytes as the project note's), the list is one plain sentence per recorded fact, the table puts the
// same units side by side. Never a percentage, a chart, a streak, a ranking, a total "saved" or a colour for better /
// worse; 「모름」 is never shown as 0.

/** Said beside the line while the run is going (the counts so far). */
export const LIVE = "진행 중";
export const LEDGER_TITLE = "사람의 장부";
/** What the section is (rule 9: what it is there for, and what it is not). */
export const LEDGER_LEAD = "끝난 일감마다 내가 직접 한 것을 같은 단위로 적은 기록입니다. 점수가 아니어서 단계 수와 기다린 시간은 합치지 않습니다.";
/** Why the outside row asks (rule 9) and what happens when it is not answered. */
export const OUTSIDE_WHY = `Workbench 밖에서 한 일은 기록에 남지 않아 한 번만 묻습니다. 답하지 않아도 됩니다 — ${OUTSIDE_ROW_DAYS}일이 지나면 이 줄은 사라지고 장부에는 「모름」으로 남습니다.`;
export const OUTSIDE_SOME_HINT = "무엇을 고쳤는지 한 줄 (적지 않아도 됩니다)";
/** The legend under the table. */
export const TABLE_FOOT = "「—」는 이 판에서 아직 세지 않는 것입니다. 「모름」은 0이 아닙니다.";

const where = (item: LedgerItem) => (item.place ? CARD_PLACE_LABEL[item.place] : null);
const waited = (item: LedgerItem) => (item.waitedMs !== null && item.waitedMs > 0 ? `${durationLine(item.waitedMs)} 기다림` : null);

/** One recorded fact as one plain sentence. */
export function sentence(item: LedgerItem): string {
  const place = where(item);
  switch (item.unit) {
    case "decided_card":
      return [item.label, place ? `${place}에서 정함` : null, waited(item)].filter(Boolean).join(" · ");
    case "answered_question": case "edited": case "took_over": case "chose":
      return [item.label, place ? `${place}에서` : null, item.unit === "chose" ? null : waited(item)].filter(Boolean).join(" · ");
    default:
      return item.label;
  }
}

/** 「밖에서 손으로 한 일」 as the note says it. */
export function outsideWords(ledger: Pick<PersonLedger, "outside" | "ended">): string {
  switch (ledger.outside.state) {
    case "none": return "없음";
    case "some": return ledger.outside.line ? `있음 — 「${ledger.outside.line}」` : "있음";
    case "skipped": return "모름(건너뜀)";
    case "expired": return "모름(답 없이 지남)";
    case "open": return "아직 답 없음";
    default: return ledger.ended ? "묻지 않음" : "일감이 끝나면 한 번 묻습니다";
  }
}

/** The table cell: short; 「모름」 never 0. */
export function outsideCell(ledger: Pick<PersonLedger, "outside">): string {
  switch (ledger.outside.state) {
    case "none": return "없음";
    case "some": return "있음";
    case "open": return "아직 답 없음";
    default: return "모름";
  }
}

export type LedgerGroup = { unit: LedgerUnitId | "unknown"; title: string; rows: string[]; empty: string };

const label = (unit: LedgerUnitId) => LEDGER_UNITS.find((entry) => entry.id === unit)!.label;

/** The list the line opens to: what I answered, what I decided and where, what I chose, what passed without asking, what the system said first. */
export function groups(ledger: PersonLedger): LedgerGroup[] {
  const of = (unit: LedgerUnitId) => ledger.items.filter((item) => item.unit === unit).map(sentence);
  const list: LedgerGroup[] = [
    { unit: "answered_question", title: `${label("answered_question")} ${ledger.counts.answered_question}`, rows: of("answered_question"), empty: "없음" },
    { unit: "decided_card", title: `${label("decided_card")} ${ledger.counts.decided_card}`, rows: of("decided_card"), empty: "없음" },
  ];
  if (ledger.counts.edited || ledger.counts.took_over) {
    list.push({ unit: "edited", title: `${label("edited")} ${ledger.counts.edited} · ${label("took_over")} ${ledger.counts.took_over}`, rows: [...of("edited"), ...of("took_over")], empty: "없음" });
  }
  list.push(
    { unit: "waited_on_me", title: label("waited_on_me"), rows: [ledger.waitedMs > 0 ? durationLine(ledger.waitedMs) + (ledger.waitIncomplete ? " 이상 (일부 모름)" : "") : ledger.waitIncomplete ? "모름" : "없음"], empty: "없음" },
    { unit: "passed", title: `${label("passed")} ${ledger.counts.passed}`, rows: of("passed"), empty: "없음" },
  );
  if (ledger.counts.chose) list.push({ unit: "chose", title: `${label("chose")} ${ledger.counts.chose}`, rows: of("chose"), empty: "없음" });
  list.push(
    { unit: "system_first", title: `${label("system_first")} ${ledger.counts.system_first}`, rows: of("system_first"), empty: "없음" },
    { unit: "outside", title: "밖에서 손으로 한 일", rows: [outsideWords(ledger)], empty: "" },
  );
  if (ledger.unknown.length) list.push({ unit: "unknown", title: "기록으로 알 수 없는 것", rows: ledger.unknown, empty: "" });
  return list;
}

// ── the runs side by side ─────────────────────────────────────────────────────────────────────

export type LedgerColumn = { id: string; /** The column head (short); `full` is the unit's own label (the head's title). */ title: string; full: string; cell: (ledger: PersonLedger) => string };

const today = (ledger: PersonLedger) => (ledger.baseline.today === undefined ? "적힌 것 없음" : ledger.baseline.today === null ? "모름" : `${ledger.baseline.today}가지`);
const plan = (ledger: PersonLedger) => (ledger.baseline.plan === null ? "적힌 것 없음" : `${ledger.baseline.plan}가지`);
/** A unit another version will count (B1 / B2): 「—」 while it is 0, never a counted 0. */
const count = (unit: Exclude<LedgerUnitId, "waited_on_me" | "outside">) => (ledger: PersonLedger) => {
  const reserved = LEDGER_UNITS.find((entry) => entry.id === unit)?.reserved;
  return reserved && !ledger.counts[unit] ? "—" : String(ledger.counts[unit]);
};

/** The same units in the same order for every run: the plan's expectation beside what happened. */
export const COLUMNS: readonly LedgerColumn[] = [
  { id: "today", title: "지금 하던 것", full: "지금 내가 하던 것", cell: today },
  { id: "plan", title: "계획", full: "계획", cell: plan },
  { id: "steps", title: "실제로 한 것", full: "이번에 실제로 한 것", cell: (ledger) => `${ledger.steps}가지${ledger.stepsAtLeast ? " 이상" : ""}` },
  { id: "answered_question", title: "답한 질문", full: label("answered_question"), cell: count("answered_question") },
  { id: "decided_card", title: "정한 카드", full: label("decided_card"), cell: count("decided_card") },
  { id: "edited", title: "고친 것", full: label("edited"), cell: count("edited") },
  { id: "took_over", title: "넘겨받은 것", full: label("took_over"), cell: count("took_over") },
  { id: "waited_on_me", title: "기다린 시간", full: label("waited_on_me"), cell: (ledger) => (ledger.waitedMs > 0 ? durationLine(ledger.waitedMs) + (ledger.waitIncomplete ? " 이상 (일부 모름)" : "") : ledger.waitIncomplete ? "모름" : "없음") },
  { id: "passed", title: "묻지 않고 지나감", full: label("passed"), cell: count("passed") },
  { id: "system_first", title: "먼저 꺼낸 말", full: label("system_first"), cell: count("system_first") },
  { id: "outside", title: "밖에서 한 일", full: label("outside"), cell: outsideCell },
];
