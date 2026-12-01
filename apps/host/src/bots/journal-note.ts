import { JOURNAL_HEADING, type JournalEntry } from "@workbench/contracts";
import { bodyStart, type Span } from "../project-note.ts";
import { evidenceLine, type EvidenceNames } from "./journal-text.ts";
import { findMarkedSection } from "./provision-note.ts";

// The project note's `## 업무일지` section (0.5.7 B7, plan § 2.5 / § 3.9): a PROJECTION of the `bot_journal` table. The
// gateway appends the entries the note does not have yet as ONE span at the end of its own (marked) section, newest
// last; "일지 다시 쓰기" replaces exactly that section with every entry of the table. Both render through `entryMarkdown`,
// so an appended section and a rebuilt one are the same bytes. Each entry carries a hidden marker line with its id, so
// after a crash between the write and its record the gateway sees what is already there and never writes it twice.
// A `## 업무일지` heading without the marker is the person's own section: it is never written into.

export const JOURNAL_MARKER = /^<!-- workbench:journal -->$/;
export const JOURNAL_MARKER_LINE = "<!-- workbench:journal -->";
const ENTRY_MARKER = /^<!-- workbench:journal-entry ([A-Za-z0-9-]{1,80}) -->$/gm;

const pad = (value: number) => String(value).padStart(2, "0");
/** The entry's time as the journal writes it (local time): 12-01 14:20. */
export const stamp = (at: number) => { const date = new Date(at); return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`; };

/**
 * One entry in four parts (plan § 2.5). Every part is one line already (journal-text.ts); the heading cannot be broken.
 * The parts are list items: as bare lines a Markdown reader joins them into one paragraph (seen in the project note).
 */
export function entryMarkdown(entry: JournalEntry, names: EvidenceNames = {}): string {
  const flat = (text: string) => text.replace(/[\r\n\u2028\u2029]+/g, " ");
  const evidence = evidenceLine(entry.evidence, names);
  return [
    `### ${stamp(entry.at)} · ${flat(entry.who)} · ${flat(entry.title)}`,
    `<!-- workbench:journal-entry ${entry.id} -->`,
    `- **확인한 내용** ${flat(entry.checked)}${evidence ? ` → 근거: ${flat(evidence)}` : ""}`,
    `- **판단** ${entry.judgement ? flat(entry.judgement) : "없음."}`,
    `- **사람의 결정** ${entry.decision ? flat(entry.decision) : "새 결정 없음."}`,
    `- **다음 단계** ${entry.next ? flat(entry.next) : "없음."}`,
    "",
  ].join("\n");
}

/** The whole section for these entries (heading, marker, each entry after a blank line). */
export function sectionMarkdown(entries: readonly JournalEntry[], names: EvidenceNames = {}): string {
  return `## ${JOURNAL_HEADING}\n${JOURNAL_MARKER_LINE}\n${entries.map((entry) => `\n${entryMarkdown(entry, names)}`).join("")}`;
}

export type JournalSection = { start: number; end: number; ids: string[] };

/** Our `## 업무일지` section and the entry ids in it; `foreign`: the person's own heading; null: none. */
export function findJournalSection(text: string): JournalSection | { foreign: number } | null {
  const found = findMarkedSection(text, JOURNAL_HEADING, JOURNAL_MARKER);
  if (!found || "foreign" in found) return found;
  const ids = [...text.slice(found.start, found.end).matchAll(ENTRY_MARKER)].map((match) => match[1]!);
  return { start: found.start, end: found.end, ids };
}

export type JournalPlace =
  | { kind: "foreign"; line: number }
  /** Everything is there already: `present` are the entries found in the note. */
  | { kind: "same"; present: string[] }
  | { kind: "write"; span: Span; written: string[]; present: string[] };

const shape = (text: string, value: string) => (text.includes("\r\n") ? value.replace(/\r?\n/g, "\r\n") : value);

/**
 * Where entries not yet in the note go: after the last line of our section (or a new section at the end of the note,
 * after a blank line). Entries already in the section (by their marker) are not written again.
 */
export function placeEntries(text: string, entries: readonly JournalEntry[], names: EvidenceNames = {}): JournalPlace {
  const found = findJournalSection(text);
  if (found && "foreign" in found) return { kind: "foreign", line: found.foreign };
  const present = found ? entries.filter((entry) => found.ids.includes(entry.id)).map((entry) => entry.id) : [];
  const missing = entries.filter((entry) => !present.includes(entry.id));
  if (!missing.length) return { kind: "same", present };
  if (found) {
    const before = found.end > 0 && text[found.end - 1] !== "\n" ? "\n" : "";
    const add = missing.map((entry) => `\n${entryMarkdown(entry, names)}`).join("");
    return { kind: "write", span: { start: found.end, end: found.end, replacement: shape(text, `${before}${add}`) }, written: missing.map((entry) => entry.id), present };
  }
  const words = text.slice(bodyStart(text)).trim().length > 0;
  let before = text.length && !text.endsWith("\n") ? "\n" : "";
  if (words) before += "\n";
  return { kind: "write", span: { start: text.length, end: text.length, replacement: shape(text, `${before}${sectionMarkdown(missing, names)}`) }, written: missing.map((entry) => entry.id), present };
}

/** 「일지 다시 쓰기」: our section replaced by every entry of the table (or added at the end when the person removed it). */
export function rebuildSpan(text: string, entries: readonly JournalEntry[], names: EvidenceNames = {}): { kind: "foreign"; line: number } | { kind: "write"; span: Span } {
  const found = findJournalSection(text);
  if (found && "foreign" in found) return { kind: "foreign", line: found.foreign };
  const body = sectionMarkdown(entries, names).replace(/\n$/, "");
  if (found) {
    // The section's last line keeps the newline it had (the span ends after it).
    const keepsNewline = text[found.end - 1] === "\n";
    return { kind: "write", span: { start: found.start, end: found.end, replacement: shape(text, keepsNewline ? `${body}\n` : body) } };
  }
  const words = text.slice(bodyStart(text)).trim().length > 0;
  let before = text.length && !text.endsWith("\n") ? "\n" : "";
  if (words) before += "\n";
  return { kind: "write", span: { start: text.length, end: text.length, replacement: shape(text, `${before}${body}\n`) } };
}
