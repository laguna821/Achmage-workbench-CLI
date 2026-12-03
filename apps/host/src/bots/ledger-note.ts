import { CARD_PLACE_LABEL, LEDGER_HEADING, LEDGER_KIND_LABEL, LEDGER_VERSION, durationLine, type LedgerItem, type PersonLedger } from "@workbench/contracts";
import { bodyStart, type Span } from "../project-note.ts";
import { stamp } from "./journal-note.ts";
import { findMarkedSection } from "./provision-note.ts";

// The project note's `## 사람의 장부` section (0.5.8 unit 51e, rule 13): plain Korean lines a person reads without Workbench,
// one block per run that ended under this gateway, no ids. It is a PROJECTION of the records: the whole section is made
// again from them and replaces exactly our (marked) section — so writing it twice is the same bytes, and a later answer
// (밖에서 한 일) rewrites it. A `## 사람의 장부` heading without the marker is the person's own: never written into.

export const LEDGER_MARKER = /^<!-- workbench:ledger -->$/;
export const LEDGER_MARKER_LINE = "<!-- workbench:ledger -->";

const flat = (text: string) => text.replace(/[\r\n\u2028\u2029]+/g, " ");
const where = (item: LedgerItem) => (item.place ? `(${CARD_PLACE_LABEL[item.place]})` : "");

function grouped(items: readonly LedgerItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    const label = LEDGER_KIND_LABEL[item.kind as keyof typeof LEDGER_KIND_LABEL] ?? item.kind;
    const by = item.kind === "allowed_in_scope" ? Number(/(\d+)$/.exec(item.label)?.[1] ?? 1) : 1;
    counts.set(label, (counts.get(label) ?? 0) + by);
  }
  return [...counts.entries()].map(([label, count]) => `${label} ${count}`).join(" · ");
}

function outsideLine(ledger: PersonLedger): string {
  switch (ledger.outside.state) {
    case "none": return "없음";
    case "some": return `있음${ledger.outside.line ? ` — 「${flat(ledger.outside.line)}」` : ""}`;
    case "skipped": return "모름(건너뜀)";
    case "expired": return "모름(답 없이 지남)";
    case "open": return "아직 답 없음";
    default: return "묻지 않음";
  }
}

/** One ended run as plain lines. */
export function runBlock(ledger: PersonLedger): string {
  const of = (unit: LedgerItem["unit"]) => ledger.items.filter((item) => item.unit === unit);
  const list = (unit: LedgerItem["unit"]) => of(unit).map((item) => `${flat(item.label)}${where(item)}`).join(" · ");
  const waits = ledger.items.filter((item) => item.waitedMs !== null && item.waitedMs > 0 && item.unit !== "chose");
  const lines = [
    `### ${ledger.endedAt !== null ? stamp(ledger.endedAt) : "끝난 때 모름"} 끝난 일감 · ${flat(ledger.title)}`,
    `- ${flat(ledger.line)}`,
    `- **답한 질문 ${ledger.counts.answered_question}**${of("answered_question").length ? `: ${list("answered_question")}` : ""}`,
    `- **정한 카드 ${ledger.counts.decided_card}**${of("decided_card").length ? `: ${list("decided_card")}` : ""}`,
    ...(ledger.counts.edited || ledger.counts.took_over ? [`- **고친 것 ${ledger.counts.edited} · 넘겨받은 것 ${ledger.counts.took_over}**`] : []),
    `- **나를 기다린 시간** ${ledger.waitedMs > 0 ? `${durationLine(ledger.waitedMs)} (${waits.map((item) => `${flat(LEDGER_KIND_LABEL[item.kind as keyof typeof LEDGER_KIND_LABEL] ?? item.kind)} ${durationLine(item.waitedMs!)}`).join(" · ")})${ledger.waitIncomplete ? " 이상 (일부 모름)" : ""}` : (ledger.waitIncomplete ? "모름" : "없음")}`,
    `- **묻지 않고 지나간 것 ${ledger.counts.passed}**${of("passed").length ? `: ${grouped(of("passed"))}` : ""}`,
    ...(of("chose").length ? [`- **내가 골라서 한 것 ${ledger.counts.chose}**: ${grouped(of("chose"))}`] : []),
    `- **시스템이 먼저 꺼낸 말 ${ledger.counts.system_first}**${of("system_first").length ? `: ${grouped(of("system_first"))}` : ""}`,
    `- **밖에서 손으로 한 일** ${outsideLine(ledger)}`,
    // 0.5.8 55a (Z6): what a run that ended well ran with.
    ...(ledger.conditions ? [`- **잘 끝난 조건** ${flat(ledger.conditions)}`] : []),
    ...ledger.unknown.map((line) => `- 기록으로 알 수 없는 것: ${flat(line)}`),
    "",
  ];
  return lines.join("\n");
}

/** The whole section for these ended runs (oldest first). */
export function ledgerSection(ledgers: readonly PersonLedger[]): string {
  const lead = `세는 단위 ${LEDGER_VERSION}판. 점수가 아니라 기록입니다 — 단계 수와 기다린 시간은 따로 적고 합치지 않습니다.`;
  return `## ${LEDGER_HEADING}\n${LEDGER_MARKER_LINE}\n${lead}\n${ledgers.map((ledger) => `\n${runBlock(ledger)}`).join("")}`;
}

const shape = (text: string, value: string) => (text.includes("\r\n") ? value.replace(/\r?\n/g, "\r\n") : value);

export type LedgerPlace = { kind: "foreign"; line: number } | { kind: "same" } | { kind: "write"; span: Span };

/** Where the section goes: our marked section replaced, or added at the end of the note (after a blank line). */
export function placeLedger(text: string, ledgers: readonly PersonLedger[]): LedgerPlace {
  const found = findMarkedSection(text, LEDGER_HEADING, LEDGER_MARKER);
  if (found && "foreign" in found) return { kind: "foreign", line: found.foreign };
  const body = shape(text, ledgerSection(ledgers).replace(/\n$/, ""));
  if (found) {
    const keepsNewline = text[found.end - 1] === "\n" || text[found.end - 1] === "\r";
    const replacement = keepsNewline ? `${body}${text.includes("\r\n") ? "\r\n" : "\n"}` : body;
    if (text.slice(found.start, found.end) === replacement) return { kind: "same" };
    return { kind: "write", span: { start: found.start, end: found.end, replacement } };
  }
  const words = text.slice(bodyStart(text)).trim().length > 0;
  let before = text.length && !text.endsWith("\n") ? "\n" : "";
  if (words) before += "\n";
  return { kind: "write", span: { start: text.length, end: text.length, replacement: shape(text, `${before}${ledgerSection(ledgers).replace(/\n$/, "")}\n`) } };
}

export const FOREIGN_LEDGER = `노트에 사람이 쓴 「## ${LEDGER_HEADING}」 절이 있어 그 안에 쓰지 않았습니다. 그 절의 제목을 바꾸면 Workbench가 따로 덧붙입니다.`;
