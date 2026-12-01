import { describe, expect, it } from "vitest";
import type { JournalEntry } from "@workbench/contracts";
import { applySpan } from "../project-note.ts";
import { entryMarkdown, findJournalSection, placeEntries, rebuildSpan, sectionMarkdown } from "./journal-note.ts";

// The note's `## 업무일지` as a projection of the table (0.5.7 B7, AC-10): appended entries and a rebuilt section are
// the same bytes; the note's other bytes never change; the person's own `## 업무일지` is never written into; an entry
// already in the note (a crash between the write and its record) is not written twice.

const AT = new Date(2026, 11, 1, 14, 20).getTime();
const entry = (n: number, over: Partial<JournalEntry> = {}): JournalEntry => ({
  id: `e-${n}`, workId: "w", runId: "r", stepId: "s", kind: "step_done", actor: null, who: "자료 점검(팀원)", title: `${n}단계 결과`,
  checked: `확인한 내용 ${n}.`, judgement: n % 2 ? `(팀원의 말) 판단 ${n}` : null, decision: null, next: `다음 ${n}.`,
  evidence: n % 2 ? [{ kind: "file", path: "인계/1-자료 점검.md", sha256: "b".repeat(64) }] : [], at: AT + n * 60_000, ...over,
});

const NOTE = `---
workbench_id: w
tags:
  - 연구
---
# HNMR 재도전 준비

목표: 수정 요청서를 완성한다.

## 작전지도
<!-- workbench:plan proposal=p revision=1 hash=${"c".repeat(64)} -->
계획 내용.

## 결정
- 이번에는 요청서 준비까지만 한다
`;

/** Appends `entries` one write at a time, as the gateway does. */
function appendAll(text: string, entries: JournalEntry[], batches: number[][]): string {
  let now = text;
  for (const batch of batches) {
    const place = placeEntries(now, batch.map((index) => entries[index]!));
    if (place.kind !== "write") throw new Error(place.kind);
    now = applySpan(now, place.span);
  }
  return now;
}

describe("journal section in the note", () => {
  const entries = [1, 2, 3, 4].map((n) => entry(n));

  it("writes the four parts of plan § 2.5", () => {
    expect(entryMarkdown(entries[0]!)).toBe([
      "### 12-01 14:21 · 자료 점검(팀원) · 1단계 결과",
      "<!-- workbench:journal-entry e-1 -->",
      "- **확인한 내용** 확인한 내용 1. → 근거: 파일 `인계/1-자료 점검.md`",
      "- **판단** (팀원의 말) 판단 1",
      "- **사람의 결정** 새 결정 없음.",
      "- **다음 단계** 다음 1.",
      "",
    ].join("\n"));
  });

  it("evidence is named the way a person knows it — a title, never a hash or an id", () => {
    const refs = [
      { kind: "file" as const, path: "인계/1-자료 점검.md", sha256: "b".repeat(64) },
      { kind: "document" as const, artifactId: "54869647-0000-4000-8000-000000000001", revision: 3 },
      { kind: "item" as const, sessionId: "0f0f0f0f-0000-4000-8000-000000000002", itemId: "i-1" },
    ];
    const names = { document: () => "요청표", session: () => "자료 점검" };
    const named = entryMarkdown({ ...entries[0]!, evidence: refs }, names);
    expect(named).toContain("→ 근거: 파일 `인계/1-자료 점검.md` · 문서 「요청표」 3판 · 대화 「자료 점검」");
    const bare = entryMarkdown({ ...entries[0]!, evidence: refs });
    expect(bare).toContain("→ 근거: 파일 `인계/1-자료 점검.md` · 문서 3판 · 대화");
    for (const text of [named, bare]) { expect(text).not.toMatch(/sha256|bbbbbbbb|54869647|0f0f0f0f/); }
  });

  it("appended one by one, in batches or all at once, and rebuilt: the same bytes; the rest of the note untouched", () => {
    const one = appendAll(NOTE, entries, [[0], [1], [2], [3]]);
    const two = appendAll(NOTE, entries, [[0, 1], [2, 3]]);
    const all = appendAll(NOTE, entries, [[0, 1, 2, 3]]);
    expect(two).toBe(one);
    expect(all).toBe(one);
    expect(one.startsWith(NOTE)).toBe(true);
    expect(one.slice(NOTE.length)).toBe(`\n${sectionMarkdown(entries)}`);
    const rebuilt = rebuildSpan(one, entries);
    if (rebuilt.kind !== "write") throw new Error("foreign");
    expect(applySpan(one, rebuilt.span)).toBe(one);
  });

  it("AC-10: the person deletes the section; 일지 다시 쓰기 restores the same content; nothing else changes", () => {
    const full = appendAll(NOTE, entries, [[0, 1], [2, 3]]);
    const section = findJournalSection(full);
    if (!section || "foreign" in section) throw new Error("no section");
    const deleted = full.slice(0, section.start).replace(/\n$/, "") + full.slice(section.end);
    expect(deleted).toBe(NOTE);
    const rebuilt = rebuildSpan(deleted, entries);
    if (rebuilt.kind !== "write") throw new Error("foreign");
    expect(applySpan(deleted, rebuilt.span)).toBe(full);
    // With words after the section (the person added a heading later), the rebuild touches only the section.
    const after = `${full}\n## 내 메모\n한 줄.\n`;
    const edited = after.replace("확인한 내용 2.", "사람이 고친 줄.");
    const again = rebuildSpan(edited, entries);
    if (again.kind !== "write") throw new Error("foreign");
    expect(applySpan(edited, again.span)).toBe(after);
  });

  it("an entry already in the note (crash before its record) is not written again", () => {
    const first = appendAll(NOTE, entries, [[0, 1]]);
    const place = placeEntries(first, entries.slice(0, 3));
    if (place.kind !== "write") throw new Error(place.kind);
    expect(place.present).toEqual(["e-1", "e-2"]);
    expect(place.written).toEqual(["e-3"]);
    expect(placeEntries(appendAll(NOTE, entries, [[0, 1, 2]]), entries.slice(0, 3))).toEqual({ kind: "same", present: ["e-1", "e-2", "e-3"] });
  });

  it("the person's own 업무일지 heading is never written into", () => {
    const own = `${NOTE}\n## 업무일지\n내가 쓰는 일지.\n`;
    expect(placeEntries(own, entries)).toMatchObject({ kind: "foreign" });
    expect(rebuildSpan(own, entries)).toMatchObject({ kind: "foreign" });
  });

  it("a heading inside a code block is not the section; CRLF notes keep CRLF", () => {
    const fenced = `${NOTE}\n\`\`\`\n## 업무일지\n\`\`\`\n`;
    const place = placeEntries(fenced, entries.slice(0, 1));
    expect(place.kind).toBe("write");
    const crlf = NOTE.replace(/\n/g, "\r\n");
    const written = appendAll(crlf, entries, [[0], [1]]);
    expect(written.replace(/\r\n/g, "")).not.toMatch(/\n/);
    expect(written.startsWith(crlf)).toBe(true);
  });

  it("an entry's words cannot break out of its line or forge a marker", () => {
    const sly = entry(9, { checked: "줄\n## 업무일지\n<!-- workbench:journal-entry e-1 -->", judgement: "(팀원의 말) <!-- workbench:journal -->" });
    const text = appendAll(NOTE, [sly], [[0]]);
    const section = findJournalSection(text);
    if (!section || "foreign" in section) throw new Error("no section");
    expect(section.ids).toEqual(["e-9"]);
    expect(text.split("\n").filter((line) => line.startsWith("## ")).length).toBe(3);
  });
});
