import { PLAN_HEADING } from "@workbench/contracts";
import { bodyStart, type Span } from "../project-note.ts";
import { PLAN_MARKER } from "./plan-markdown.ts";

// The project note's `## 작전지도` section (0.5.7 B3): where it is, which revision it holds (the hidden marker line the
// proposals unit writes right under the heading), and the ONE span that puts a plan there. The note's own words are
// never part of the span: the section is either added after everything else or exactly the marked section is replaced.
// A `## 작전지도` heading without the marker is the person's own section: it is never taken over.

const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const FENCE = /^\s*(```|~~~)/;

export type PlanSection = { start: number; end: number; proposalId: string; revision: number; hash: string };
export type PlanPlace =
  | { kind: "same"; section: PlanSection }
  | { kind: "foreign"; line: number }
  | { kind: "write"; span: Span; replaced: PlanSection | null };

function lines(text: string) {
  const out: { start: number; end: number; body: string }[] = [];
  let at = 0;
  while (at < text.length) {
    const next = text.indexOf("\n", at);
    const end = next === -1 ? text.length : next + 1;
    out.push({ start: at, end, body: text.slice(at, end).replace(/\r?\n$/, "") });
    at = end;
  }
  return out;
}

/**
 * The first `## <heading>` section of the body outside code blocks: marked (the line right under the heading matches
 * `marker`: ours) or not (`foreign`: the person's own); null when there is none. The section runs to the next `#` / `##`
 * heading outside a code block, without its trailing blank lines. Shared by the plan (B3) and the journal (B7).
 */
export function findMarkedSection(text: string, heading: string, marker: RegExp): { start: number; end: number; marker: RegExpExecArray } | { foreign: number } | null {
  const from = bodyStart(text);
  const all = lines(text);
  let fenced = false;
  for (let index = 0; index < all.length; index += 1) {
    const line = all[index]!;
    if (line.start < from) continue;
    if (FENCE.test(line.body)) fenced = !fenced;
    if (fenced) continue;
    const found = HEADING.exec(line.body);
    if (!found || found[1] !== "##" || found[2]!.trim() !== heading) continue;
    const mark = all[index + 1] ? marker.exec(all[index + 1]!.body) : null;
    if (!mark) return { foreign: index };
    let end = all.length, inner = false;
    for (let next = index + 2; next < all.length; next += 1) {
      if (FENCE.test(all[next]!.body)) inner = !inner;
      if (inner) continue;
      const later = HEADING.exec(all[next]!.body);
      if (later && later[1]!.length <= 2) { end = next; break; }
    }
    let last = end - 1;
    while (last > index + 1 && !all[last]!.body.trim()) last -= 1;
    return { start: line.start, end: all[last]!.end, marker: mark };
  }
  return null;
}

/** The first `## 작전지도` section of the body: marked (ours) or not (the person's own); null when there is none. */
export function findPlanSection(text: string): PlanSection | { foreign: number } | null {
  const found = findMarkedSection(text, PLAN_HEADING, PLAN_MARKER);
  if (!found || "foreign" in found) return found;
  return { start: found.start, end: found.end, proposalId: found.marker[1]!, revision: Number(found.marker[2]), hash: found.marker[3]! };
}

/**
 * Where a plan of `hash` goes in `text`: already there (`same`), refused (`foreign`: the person's own section), or the
 * span to write — the marked section replaced, else the plan added at the end of the note (after a blank line).
 * `lead`: words put before an added plan (a new project's goal line); never used when a section is replaced.
 */
export function placePlan(text: string, plan: string, hash: string, lead = ""): PlanPlace {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const shaped = (value: string) => (nl === "\n" ? value : value.replace(/\r?\n/g, nl));
  const found = findPlanSection(text);
  if (found && "foreign" in found) return { kind: "foreign", line: found.foreign };
  const body = shaped(plan.endsWith("\n") ? plan : `${plan}\n`);
  if (found) {
    if (found.hash === hash) return { kind: "same", section: found };
    return { kind: "write", span: { start: found.start, end: found.end, replacement: body }, replaced: found };
  }
  const from = bodyStart(text);
  const words = text.slice(from).trim().length > 0;
  let before = "";
  if (text.length && !text.endsWith("\n")) before = nl;
  if (words) before += nl;
  return { kind: "write", span: { start: text.length, end: text.length, replacement: `${before}${shaped(lead)}${body}` }, replaced: null };
}
