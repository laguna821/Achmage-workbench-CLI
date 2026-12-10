// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { Artifact, Work } from "@workbench/contracts";
import { initialState, type State } from "./state.ts";
import { docEntries } from "./overview.ts";
import { workDocs } from "./tree.ts";
import { inShown, setDocsSplit } from "./shelf.ts";
import { groupByChat } from "./components/nav/WorkFilesSection.tsx";

afterEach(() => localStorage.clear());

const work = { id: "w", title: "강의", folderId: null, archivedAt: null } as unknown as Work;
const doc = (id: string, place?: "docs" | "work", sessionId?: string, at = 1): Artifact => ({ id, workId: "w", name: `${id}.md`, path: `/w/${id}.md`, format: "markdown", revision: 1, updatedAt: at, ...(place ? { shelf: { place, by: "rule", reason: place === "work" ? "not-handed-over" : "handed-over", at, sessionId: sessionId ?? null } } : {}) }) as unknown as Artifact;
const state = (): State => ({ ...initialState, works: { w: work }, artifacts: { a: doc("a"), b: doc("b", "docs"), c: doc("c", "work", "s1", 3), d: doc("d", "work", "s2", 2) } });

describe("문서 and AI 작업 산출물 on screen (0.6.3 D)", () => {
  it("lists show 문서 by default, AI work files or both when asked; 지금 and cards count 문서 only", () => {
    expect(workDocs(state(), "w").map((entry) => entry.id).sort()).toEqual(["a", "b"]);
    expect(workDocs(state(), "w", "work").map((entry) => entry.id)).toEqual(["c", "d"]);
    expect(workDocs(state(), "w", "all")).toHaveLength(4);
    expect(docEntries(state()).map((entry) => entry.artifact.id).sort()).toEqual(["a", "b"]);
    expect(docEntries(state(), "work").map((entry) => entry.artifact.id).sort()).toEqual(["c", "d"]);
  });

  it("「나누지 않고 모두 문서로 보기」 shows everything as 문서", () => {
    setDocsSplit(false);
    expect(workDocs(state(), "w")).toHaveLength(4);
    expect(workDocs(state(), "w", "work")).toHaveLength(0);
    expect(inShown(doc("x", "work"), "docs")).toBe(true);
    setDocsSplit(true);
    expect(inShown(doc("x", "work"), "docs")).toBe(false);
  });

  it("groups AI work files by the conversation that made them", () => {
    const rows = workDocs(state(), "w", "work").map((artifact) => ({ type: "doc" as const, id: artifact.id, depth: 0, artifact, work, agents: [] }));
    const groups = groupByChat(rows, (id) => (id === "s1" ? "보고서 쓰기" : null));
    expect(groups.map((group) => [group.label, group.rows.length])).toEqual([["보고서 쓰기", 1], ["대화 없음", 1]]);
  });
});
