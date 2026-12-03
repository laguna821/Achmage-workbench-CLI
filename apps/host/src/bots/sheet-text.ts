import { inertQuote } from "./text-guard.ts";
import {
  NO_RECORD, WEEKLY_INNER_DEFAULT, WEEKLY_INNER_LEGACY, WEEKLY_QUESTIONS_DEFAULT,
  type SheetLine, type SheetSource, type WeeklyFormat,
} from "@workbench/contracts";

// The words and the writing of the three pages made by rule (0.5.8 unit 55c). Pure: no records are read here.
//
// Inert text (rule 12, the vault's originals): a page never creates a tag, a link or an embed. Every piece of text that
// came from a record (a title, a question, an answer, a path, a person's line) goes through `inert` before it is written:
// the characters that make links, tags or embeds — `[` `]` (wiki links, links, embeds), `#` (tags), `<` (HTML),
// `%%` (comments), `://` (bare links), a line-leading `>` `-` `+` `!` — are escaped with a backslash,
// which every Markdown reader shows as the plain character. No helper for this existed in the tree when this unit was
// written (checked in the neighbouring worktrees too), so this rule is the unit's own.

/** One line of a record made inert: a single line, Markdown structure characters escaped. */
export function inert(text: string, max = 400): string {
  let line = String(text ?? "").normalize("NFC").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u206f]/g, "").replace(/\s+/g, " ").trim();
  if (line.length > max) line = `${line.slice(0, max - 1)}…`;
  return line
    .replace(/\\(?=[[\]<#%:/])/g, "\\\\")
    .replace(/([[\]<#])/g, "\\$1")
    .replace(/%%/g, "\\%\\%")
    .replace(/:\/\//g, ":\\/\\/")
    .replace(/^([-+>!])/, "\\$1");
}

/** The page's own escapes taken off again (exactly what `inert` added), to hand a line on to `sheetInertQuote`. */
export const unInert = (text: string) => text.replace(/\\([\\[\]<#%:/>+!-])/g, "$1");

/**
 * THE one function by which rule-made text goes into a note in the vault (the kept 주간 돌아보기): text in, quoted inert
 * Markdown out — each line quoted with "> ", hidden characters written out (「⟦U+200B⟧」), `\ # [ ] ! \`` escaped, `< > &`
 * as entities, credentials scrubbed. Same contract as the integration branch's `text-guard.ts inertQuote(text, scrub)`
 * — since the merge this function calls it. The person's own typed lines never pass
 * here (they stay verbatim, as the talk unit's `quoteVerbatim` keeps them).
 */
export function sheetInertQuote(text: string, scrub: (text: string) => string = (value) => value): string {
  // Merged (coordinator): the shared helper does the work — hidden characters first, then the secret scan, then the quoting
  // and escapes (text-guard.ts). A bare address is broken as well, so a rule-made line cannot become a link by itself.
  return inertQuote(String(text ?? ""), scrub).replace(/:\/\//g, ":\\/\\/");
}

/** 12-03 14:05 (the PC's local time). */
export function when(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
/** 12-03 */
export function day(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** 2026-12-03 (the PC's local date). */
export function isoDay(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The fixed sentence under every page's first line (what the page is and what it is not). */
export const RULE_MADE = "> 이 글은 Workbench가 기록에서 규칙으로 만들었습니다. AI가 쓴 글이 아니고, 내가 확인했다는 뜻도 아닙니다. 줄마다 어느 기록에서 왔는지 Workbench 화면에서 볼 수 있습니다.";
export const WEEKLY_RULE_MADE = "> 아래 네 질문의 칸은 Workbench가 이번 주 기록에서 규칙으로 채웠습니다. AI가 쓴 글이 아니고, 내가 확인했다는 뜻도 아닙니다.";
export const WEEKLY_FACTS = "> Workbench가 업무일지와 프로젝트 기록에서 모았습니다.";
export const WEEKLY_EMPTY_HEAD = "아래 칸은 비워 두었습니다 — 나만 씁니다.";

/**
 * The page as it is written: lines appended in order, each either FIXED (the page's own words: headings, the rule-made
 * sentence, 「기록에 없음」) or carrying the records it came from. `build` gives the Markdown and its side map.
 */
export class PageWriter {
  private readonly rows: { text: string; sources: SheetSource[]; fixed: boolean }[] = [];

  fixed(text: string) { this.rows.push({ text, sources: [], fixed: true }); return this; }
  blank() { this.rows.push({ text: "", sources: [], fixed: true }); return this; }
  heading(level: number, text: string) { this.rows.push({ text: `${"#".repeat(level)} ${text}`, sources: [], fixed: true }); return this; }
  /** A line from records: refused (as a fault) without a source. */
  line(text: string, sources: SheetSource[]) {
    const unique = sources.filter((source, index) => sources.findIndex((other) => other.kind === source.kind && other.id === source.id) === index);
    if (!unique.length) throw new Error(`a page line without a source: ${text}`);
    this.rows.push({ text, sources: unique, fixed: false });
    return this;
  }
  /** A part of the page: its lines, or 「기록에 없음」 (or the given empty words) when the record has none. */
  part(lines: { text: string; sources: SheetSource[] }[], empty = NO_RECORD) {
    if (!lines.length) this.fixed(`- ${empty}`);
    for (const entry of lines) this.line(entry.text, entry.sources);
    return this;
  }

  get lineNumber(): number { return this.rows.length; }

  build(): { markdown: string; lines: SheetLine[] } {
    const lines: SheetLine[] = [];
    this.rows.forEach((row, index) => {
      if (!row.text.trim()) return;
      lines.push({ line: index + 1, text: row.text, sources: row.sources, ...(row.fixed ? { fixed: true } : {}) });
    });
    return { markdown: `${this.rows.map((row) => row.text).join("\n")}\n`, lines };
  }
}

// ── the weekly template ─────────────────────────────────────────────────────────────────────────

export type ParsedTemplate = { questions: string[]; inner: string[]; problem: string | null };

const plainHeading = (line: string) => line.replace(/^#+\s*/, "").replace(/\s+/g, " ").trim();

/**
 * The person's template, read by rule: under 「## 네 질문」 exactly four lines `1.` … `4.` (the filling rule follows the
 * number, the words are the person's); under 「## 내면 질문」 one to five lines `- …`. Anything else → the default, with a
 * plain line saying why (the page is still made).
 */
export function parseTemplate(text: string, format: WeeklyFormat = /^## 네\s*질문\s*$/m.test(text) ? "legacy" : "dikm"): ParsedTemplate {
  const legacy = format === "legacy";
  const factsTitle = legacy ? "네 질문" : "이번 주 업무 기록";
  const reflectionTitle = legacy ? "내면 질문" : "나의 돌아보기";
  const defaults = legacy ? WEEKLY_INNER_LEGACY : WEEKLY_INNER_DEFAULT;
  const fallback = (problem: string): ParsedTemplate => ({ questions: [...WEEKLY_QUESTIONS_DEFAULT], inner: [...defaults], problem });
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  let section: "none" | "four" | "inner" = "none";
  const four = new Map<number, string>();
  const inner: string[] = [];
  let sawInner = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^##\s/.test(line)) {
      const head = plainHeading(line);
      const facts = legacy ? /네\s*질문/.test(head) : head === factsTitle;
      const reflections = legacy ? /내면\s*질문/.test(head) : head === reflectionTitle;
      section = facts ? "four" : reflections ? "inner" : "none";
      if (section === "inner") sawInner = true;
      continue;
    }
    if (section === "four") {
      const found = /^([1-9])[.)]\s*(.*)$/.exec(line);
      if (!found) continue;
      const number = Number(found[1]);
      const words = found[2]!.replace(/\s+/g, " ").trim();
      if (number > 4) return fallback(`양식의 「${factsTitle}」에 ${number}번 줄이 있습니다 — 1번부터 4번까지 네 줄이어야 합니다.`);
      if (four.has(number)) return fallback(`양식의 「${factsTitle}」에 ${number}번 줄이 두 번 있습니다.`);
      if (!words) return fallback(`양식의 「${factsTitle}」 ${number}번 줄이 비어 있습니다.`);
      if (words.length > 200) return fallback(`양식의 「${factsTitle}」 ${number}번 줄이 200자를 넘습니다.`);
      four.set(number, words);
    } else if (section === "inner") {
      const found = /^[-*]\s+(.*)$/.exec(line);
      if (!found) continue;
      const words = found[1]!.replace(/\s+/g, " ").trim();
      if (!words) continue;
      if (words.length > 200) return fallback(`양식의 「${reflectionTitle}」 한 줄이 200자를 넘습니다.`);
      inner.push(words);
    }
  }
  if (four.size === 0) return fallback(`양식에서 「## ${factsTitle}」 아래 1. – 4. 줄을 찾지 못했습니다.`);
  for (let number = 1; number <= 4; number += 1) if (!four.has(number)) return fallback(`양식의 「${factsTitle}」에 ${number}번 줄이 없습니다.`);
  if (!legacy && inner.length !== 4) return fallback("「나의 돌아보기」에 네 질문을 한 줄씩 적어 주세요.");
  if (inner.length > 5) return fallback("양식의 「내면 질문」은 다섯 줄까지입니다.");
  return { questions: [1, 2, 3, 4].map((number) => four.get(number)!), inner: sawInner && inner.length ? inner : [...defaults], problem: null };
}

/** The plain line a broken template leaves on the page. */
export const templateFellBack = (problem: string) => `양식을 그대로 쓰지 못해 기본 질문으로 만들었습니다: ${problem}`;
