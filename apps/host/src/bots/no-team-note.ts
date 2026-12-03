import type { ProjectNote, ProjectWrite, Work } from "@workbench/contracts";
import type { Span } from "../project-note.ts";
import type { NoteWriter } from "./reentry.ts";

// A no-team answer taken (0.5.8 51d): its line 「이 일은 팀 없이: …」 goes into the project note, a Markdown file readable
// without Workbench (rule 13). Added at the end under its own heading (so the journal's or the plan's marked section,
// which runs to the next heading, never takes it in), with a hidden marker naming the proposal and revision so that
// taking it twice writes it once. Nothing the person wrote is replaced.

export type NoTeamProjects = {
  note: (work: Work, snapshot?: boolean) => ProjectNote;
  initializeNote: (workId: string) => ProjectWrite;
  writePlanSpan: (workId: string, summary: string, span: (text: string) => Span | null, baseRevision: number | null) => ProjectWrite;
};

export const noTeamMarker = (proposalId: string, hash: string) => `<!-- workbench:no-team proposal=${proposalId} hash=${hash} -->`;

/** The block added to the note. */
export function noTeamBlock(entry: { proposalId: string; hash: string; line: string; title: string }): string {
  const title = entry.title.replace(/\s+/g, " ").replace(/^#+\s*/, "").trim();
  return `## 팀 없이${title ? ` · ${title}` : ""}\n${noTeamMarker(entry.proposalId, entry.hash)}\n${entry.line.replace(/\s+/g, " ").trim()}\n`;
}

/** The span that adds the block at the end of `text` (null: it is there already). */
export function noTeamSpan(text: string, entry: { proposalId: string; hash: string; line: string; title: string }): Span | null {
  if (text.includes(noTeamMarker(entry.proposalId, entry.hash))) return null;
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  let before = "";
  if (text.length && !text.endsWith("\n")) before = nl;
  if (text.trim().length) before += nl;
  const block = noTeamBlock(entry);
  return { start: text.length, end: text.length, replacement: `${before}${nl === "\n" ? block : block.replace(/\n/g, nl)}` };
}

export function noTeamNoteWriter(projects: NoTeamProjects): NoteWriter {
  return (work, entry) => {
    let note = projects.note(work, true);
    if (note.problem) return { written: false, problem: `프로젝트 노트를 읽지 못했습니다: ${note.problem}` };
    if (!note.exists) { projects.initializeNote(work.id); note = projects.note(work, true); }
    if ((note.source ?? "").includes(noTeamMarker(entry.proposalId, entry.hash))) return { written: true, problem: null };
    projects.writePlanSpan(work.id, "팀 없이 끝낸 일", (text) => noTeamSpan(text, entry), note.exists ? note.revision : null);
    return { written: true, problem: null };
  };
}
