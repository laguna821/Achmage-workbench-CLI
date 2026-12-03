import { diffArrays } from "diff";

type Hunk = { side: "current" | "proposed"; start: number; end: number; lines: string[] };
type Group = { start: number; end: number; hunks: Hunk[] };
const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

function edits(base: string[], next: string[], side: Hunk["side"]): Hunk[] {
  const chunks = diffArrays(base, next, { maxEditLength: 1200 });
  // In a large ambiguous comparison, ask the person to compare the whole region.
  if (!chunks) return [{ side, start: 0, end: base.length, lines: next }];
  const edits: Hunk[] = [];
  let offset = 0;
  let change: Hunk | null = null;
  for (const chunk of chunks) {
    if (!chunk.added && !chunk.removed) {
      change = null; offset += chunk.value.length;
      continue;
    }
    if (!change) { change = { side, start: offset, end: offset, lines: [] }; edits.push(change); }
    if (chunk.added) change.lines = change.lines.concat(chunk.value);
    else { offset += chunk.value.length; change.end = offset; }
  }
  return edits;
}

function overlap(a: { start: number; end: number }, b: { start: number; end: number }) {
  if (a.start === a.end || b.start === b.end) return a.start <= b.end && b.start <= a.end;
  return a.start < b.end && b.start < a.end;
}

/** Line ranges use offsets of the common immutable base. All line endings and untouched bytes survive. */
export function textMerge(baseText: string, currentText: string, proposedText: string) {
  const base = linesOf(baseText);
  const hunks = [...edits(base, linesOf(currentText), "current"), ...edits(base, linesOf(proposedText), "proposed")].sort((a, b) => a.start - b.start || a.end - b.end);
  const groups: Group[] = [];
  for (const hunk of hunks) {
    const group = groups.at(-1);
    if (!group || !group.hunks.some((old) => overlap(old, hunk))) groups.push({ ...hunk, hunks: [hunk] });
    else { group.end = Math.max(group.end, hunk.end); group.hunks.push(hunk); }
  }
  const conflicts: { start: number; end: number; base: string; current: string; proposed: string }[] = [];
  const segments: (string | number)[] = [];
  let offset = 0;
  for (const group of groups) {
    segments.push(base.slice(offset, group.start).join(""));
    const render = (side: Hunk["side"]) => {
      let start = group.start;
      const words: string[] = [];
      for (const edit of group.hunks.filter((hunk) => hunk.side === side)) {
        words.push(base.slice(start, edit.start).join(""), edit.lines.join("")); start = edit.end;
      }
      words.push(base.slice(start, group.end).join(""));
      return words.join("");
    };
    const before = base.slice(group.start, group.end).join("");
    const current = render("current"), proposed = render("proposed");
    if (current === proposed || proposed === before) segments.push(current);
    else if (current === before) segments.push(proposed);
    else {
      segments.push(conflicts.length);
      conflicts.push({ start: group.start, end: group.end, base: before, current, proposed });
    }
    offset = group.end;
  }
  segments.push(base.slice(offset).join(""));
  const resolve = (choices: readonly ("current" | "proposed")[]) => segments.map((piece) => typeof piece === "string" ? piece : conflicts[piece]![choices[piece] ?? "current"]).join("");
  return { conflicts, suggested: resolve([]), resolve };
}
