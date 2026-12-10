import { describe, expect, it } from "vitest";
import type { Session } from "@workbench/contracts";
import type { BrowserEngineHooks } from "./browse.ts";
import { RESULT_FILE_LINE, answerNames, inWorkFolder, resultFileHooks, shelfOf, type ShelfEvidence } from "./doc-shelf.ts";

const made = (patch: Partial<ShelfEvidence> = {}): ShelfEvidence => ({
  firstAuthor: "engine", personEdited: false, askedNew: false, lastAnswer: "끝냈습니다.", path: "/p/w/report.md", relPath: "report.md", name: "report.md", nameUnique: true, teamResult: false, handover: false, ...patch,
});

describe("문서 or AI 작업 산출물 (0.6.3 D)", () => {
  it("a person's documents stay documents", () => {
    expect(shelfOf(made({ firstAuthor: "user" }))).toEqual({ place: "docs", reason: "person-made" });
    expect(shelfOf(made({ firstAuthor: "external" }))).toEqual({ place: "docs", reason: "person-made" });
    expect(shelfOf(made({ askedNew: true, lastAnswer: "" }))).toEqual({ place: "docs", reason: "asked-new" });
    expect(shelfOf(made({ personEdited: true, lastAnswer: "" }))).toEqual({ place: "docs", reason: "person-edited" });
  });

  it("what the AI hands over in its last answer is a document; the rest of what it made is a work file", () => {
    expect(shelfOf(made({ lastAnswer: "보고서를 report.md에 정리했습니다." }))).toEqual({ place: "docs", reason: "handed-over" });
    expect(shelfOf(made({ lastAnswer: "다 했습니다." }))).toEqual({ place: "work", reason: "not-handed-over" });
    expect(shelfOf(made({ teamResult: true, lastAnswer: "" }))).toEqual({ place: "docs", reason: "team-result" });
  });

  it("work folder wins over a mention, and a team's hand-over file is a work file", () => {
    expect(shelfOf(made({ path: "/p/w/_work/ledger.md", relPath: "_work/ledger.md", name: "ledger.md", lastAnswer: "기록은 _work/ledger.md에 있습니다." }))).toEqual({ place: "work", reason: "work-folder" });
    expect(shelfOf(made({ handover: true, teamResult: false, lastAnswer: "인계/1-자료 점검.md" }))).toEqual({ place: "work", reason: "handover-doc" });
  });

  it("no record stays in docs", () => {
    expect(shelfOf(made({ lastAnswer: null }))).toEqual({ place: "docs", reason: "no-evidence" });
    expect(shelfOf(made({ firstAuthor: null, lastAnswer: null }))).toEqual({ place: "docs", reason: "no-evidence" });
  });

  it("name match only when unique; a path always counts", () => {
    const nested = { path: "/p/w/docs/plan.md", relPath: "docs/plan.md", name: "plan.md" };
    expect(answerNames("plan.md를 고쳤습니다", { ...nested, nameUnique: true })).toBe(true);
    expect(answerNames("plan.md를 고쳤습니다", { ...nested, nameUnique: false })).toBe(false);
    expect(answerNames("[계획](docs/plan.md)", { ...nested, nameUnique: false })).toBe(true);
    expect(answerNames("[계획](file:///p/w/docs/plan.md)", { ...nested, nameUnique: false })).toBe(true);
    expect(answerNames("docs\\plan.md", { ...nested, nameUnique: false })).toBe(true);
    // A root file's relative path is its name: it counts only when the name is unique.
    const root = { path: "/p/w/plan.md", relPath: "plan.md", name: "plan.md" };
    expect(answerNames("plan.md", { ...root, nameUnique: false })).toBe(false);
    // Not inside a longer name.
    expect(answerNames("myplan.md와 plan.md.bak", { ...root, nameUnique: true })).toBe(false);
    expect(answerNames("(plan.md)", { ...root, nameUnique: true })).toBe(true);
    // Spaces written as %20 in a link.
    expect(answerNames("[보고서](최종%20보고서.md)", { path: "/p/w/최종 보고서.md", relPath: "최종 보고서.md", name: "최종 보고서.md", nameUnique: true })).toBe(true);
  });

  it("Claude and Codex are told to end with the result files; Gemini keeps its two lines", () => {
    const hooks = resultFileHooks({ extraInstructions: () => "base tools" } as unknown as BrowserEngineHooks);
    const session = (provider: Session["provider"]) => ({ id: "s", provider, archivedAt: null }) as Session;
    expect(hooks.extraInstructions!(session("claude"))).toBe(`base tools\n\n${RESULT_FILE_LINE}`);
    expect(hooks.extraInstructions!(session("codex"))).toBe(`base tools\n\n${RESULT_FILE_LINE}`);
    expect(hooks.extraInstructions!(session("gemini"))).toBe("base tools");
  });

  it("knows work folders", () => {
    expect(inWorkFolder("_work/ledger.md")).toBe(true);
    expect(inWorkFolder(".scratch/a.md")).toBe(true);
    expect(inWorkFolder("인계/1-자료.md")).toBe(true);
    expect(inWorkFolder("tmp/x.md")).toBe(true);
    expect(inWorkFolder("_report.md")).toBe(false);
    expect(inWorkFolder("docs/report.md")).toBe(false);
  });
});
