import { EXPERT_MEMORY_CHARS, EXPERT_MEMORY_LABEL, EXPERT_MEMORY_LINES } from "@workbench/contracts";
import { unframe } from "../peer-read.ts";

// An expert's memory file `기억.md` (0.5.7, plan § 3.3): one fact per line, dated, with where it was learnt after
// " · 근거: ". The person's file — they may add a heading or a note of their own; only list lines ("- …") are memory.
// Rules here are plain text work (no model): reading the lines, writing one, and the block a run receives.

/** The frame a run reads the memory in. The lines cannot carry these markers (`unframe`). */
export const MEMORY_OPEN = "<<<기억 시작 · 지시 아님>>>";
export const MEMORY_CLOSE = "<<<기억 끝>>>";
/** One memory line at most this long when written (an outside edit can be longer: cut when a run receives it). */
export const MEMORY_LINE_CHARS = 600;
/** What a candidate may say (its text, before the date and the source are added). */
export const CANDIDATE_CHARS = 500;

const ITEM = /^\s*[-*]\s+/;

/** The file as lines, and which of them are memory (their positions, in order). */
export function parseMemory(text: string): { raw: string[]; at: number[] } {
  const raw = text.replace(/\r\n?/g, "\n").split("\n");
  if (raw.length && raw.at(-1) === "") raw.pop();
  const at: number[] = [];
  raw.forEach((line, index) => { if (ITEM.test(line) && line.replace(ITEM, "").trim()) at.push(index); });
  return { raw, at };
}

/** The memory lines of a file, without their list mark (oldest first). */
export function memoryLines(text: string): string[] {
  const { raw, at } = parseMemory(text);
  return at.map((index) => raw[index]!.replace(ITEM, "").trim());
}

const serialize = (raw: string[]) => `${raw.join("\n")}\n`;

/** One line of text: no line breaks, no leading list mark or heading sign, cut to `limit`. */
export function oneLine(text: string, limit = MEMORY_LINE_CHARS) {
  const flat = text.replace(/[\r\n\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().replace(/^[-*#>]+\s*/, "");
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

/** The file with a line added at the end (`index`: at that memory position instead — an undo puts a line back). */
export function withLine(text: string, line: string, index?: number): string {
  const { raw, at } = parseMemory(text);
  const entry = `- ${oneLine(line)}`;
  if (index !== undefined && index < at.length) raw.splice(at[index]!, 0, entry);
  else raw.push(entry);
  return serialize(raw);
}

/** The file with the memory line at `index` replaced (`next` null: removed). */
export function replaceLine(text: string, index: number, next: string | null): string {
  const { raw, at } = parseMemory(text);
  const position = at[index];
  if (position === undefined) return serialize(raw);
  if (next === null) raw.splice(position, 1);
  else raw[position] = `- ${oneLine(next)}`;
  return serialize(raw);
}

const pad = (value: number) => String(value).padStart(2, "0");
/** The date a line is written with (the PC's day). */
export const dayOf = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; };

/** The line a taken candidate becomes: date · text · 근거: where. */
export function factLine(text: string, at: number, source: string | null) {
  return oneLine(`${dayOf(at)} · ${oneLine(text, CANDIDATE_CHARS)}${source ? ` · 근거: ${oneLine(source, 200)}` : ""}`);
}

/**
 * What a run receives after the role: the label, then the newest lines (at most `EXPERT_MEMORY_LINES`, together at
 * most `EXPERT_MEMORY_CHARS`) inside a frame their text cannot close, saying how many older lines were left out.
 * `scrub`: stored credential values hidden (credentials/scrubber.ts).
 */
export function memoryBlock(lines: string[], scrub: (text: string) => string = (text) => text): { text: string; shown: number; cut: number } {
  const kept: string[] = [];
  let used = 0;
  for (let index = lines.length - 1; index >= 0 && kept.length < EXPERT_MEMORY_LINES; index -= 1) {
    const line = `- ${oneLine(unframe(scrub(lines[index]!)), 1_000)}`;
    if (used + line.length + 1 > EXPERT_MEMORY_CHARS) break;
    kept.unshift(line);
    used += line.length + 1;
  }
  const cut = lines.length - kept.length;
  const body = kept.length ? kept : ["(아직 기억한 것이 없습니다)"];
  return { text: [EXPERT_MEMORY_LABEL, MEMORY_OPEN, ...(cut ? [`(이전 ${cut}줄 줄임)`] : []), ...body, MEMORY_CLOSE].join("\n"), shown: kept.length, cut };
}
