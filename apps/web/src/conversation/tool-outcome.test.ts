import { describe, expect, it } from "vitest";
import type { TranscriptItem } from "@workbench/contracts";
import { exitCodeOf, failureLook, reallyFailed, searchCommand } from "./tool-outcome.ts";

// 0.6.2 A4: what a step the engine reports as failed is shown as. The stored status is never changed.
type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;
const step = (title: string, over: Partial<ToolItem> = {}): ToolItem => ({ kind: "tool", id: "t", tool: "command", title, detail: null, output: null, status: "failed", at: 1, ...over });
const WAITING = "workbench-team: 이 단계는 지금 기다리는 중입니다. 답이나 회신이 오면 Workbench가 요청을 보냅니다.\n";
const REPAIR = "workbench-team: 도구 복구 대기 중입니다. 사용자가 도구 다시 시도를 누르면 이어 갑니다.\n";

describe("failureLook", () => {
  it("no results: a search's exit code 1 with nothing printed is quiet (Codex as it reports it, with and without its shell)", () => {
    for (const title of ["rg -n 'TODO|FIXME' src", "/bin/bash -lc \"rg -n 'never here' apps\"", "cd apps && grep -rn 없는말 .", "git grep -n foo", "git -C repo grep foo", "LC_ALL=C /usr/bin/grep -q x file"]) {
      expect(failureLook(step(title, { exitCode: 1, output: "" })), title).toEqual({ kind: "empty", word: "결과 없음", code: 1 });
    }
    // An item from before 0.6.2 (no exit code kept) that printed nothing.
    expect(failureLook(step("rg -n 'never here' src"))?.kind).toBe("empty");
  });

  it("waiting: Workbench's own tool saying its step waits is not a failure (command and MCP; Claude's closing exit line too)", () => {
    expect(failureLook(step("workbench-team done --note 초안", { exitCode: 1, output: WAITING }))).toEqual({ kind: "waiting", word: "기다리는 중", code: 1 });
    expect(failureLook(step("/bin/bash -lc 'workbench-team verdict passed'", { exitCode: 1, output: REPAIR }))?.kind).toBe("waiting");
    expect(failureLook(step("workbench-team done", { output: `${WAITING}Exit code 1` }))?.kind).toBe("waiting");
    expect(failureLook(step("workbench-team · done", { tool: "mcp", output: WAITING.trim() }))?.kind).toBe("waiting");
  });

  it("a real error stays a failure and says its exit code", () => {
    expect(failureLook(step("rg -n '(' src", { exitCode: 2, output: "rg: regex parse error:\n    (\n    ^\nerror: unclosed group\n" }))).toEqual({ kind: "failed", word: "실패 · 종료 코드 2", code: 2 });
    expect(failureLook(step("npm test", { output: "1 failed\nExit code 1" }))).toEqual({ kind: "failed", word: "실패 · 종료 코드 1", code: 1 });
    // Exit code 1 with nothing printed, but not a search: a failure.
    expect(failureLook(step("test -f notes.md", { exitCode: 1, output: "" }))?.kind).toBe("failed");
    // A search that printed an error, or whose last command is not the search.
    expect(failureLook(step("grep -rn x missing/", { exitCode: 2, output: "grep: missing/: No such file or directory\n" }))?.kind).toBe("failed");
    expect(failureLook(step("rg x src | wc -l && false", { exitCode: 1, output: "" }))?.kind).toBe("failed");
    // The waiting words without Workbench's own prefix, or another tool's prefix not in the command, are failures.
    expect(failureLook(step("./deploy.sh", { exitCode: 1, output: "서버가 대기 중입니다\n" }))?.kind).toBe("failed");
    expect(failureLook(step("cat log.txt && false", { exitCode: 1, output: WAITING }))?.kind).toBe("failed");
    expect(failureLook(step("workbench-team status", { exitCode: 1, output: "workbench-team: 지금 맡은 단계가 없습니다. Workbench가 단계 요청을 보낸 뒤에 쓸 수 있습니다.\n" }))).toEqual({ kind: "failed", word: "실패 · 종료 코드 1", code: 1 });
    // An MCP failure has no exit code.
    expect(failureLook(step("achmage · research_record", { tool: "mcp", output: "Unknown research request fields: foo" }))).toEqual({ kind: "failed", word: "실패", code: null });
  });

  it("only failed steps are looked at; reallyFailed keeps the quiet ones out of the folded problems", () => {
    expect(failureLook(step("rg x", { status: "completed", exitCode: 0 }))).toBeNull();
    expect(failureLook(step("rg x", { status: "declined" }))).toBeNull();
    expect(reallyFailed(step("rg x", { exitCode: 1, output: "" }))).toBe(false);
    expect(reallyFailed(step("workbench-team done", { exitCode: 1, output: WAITING }))).toBe(false);
    expect(reallyFailed(step("make", { exitCode: 2, output: "make: *** [all] Error 1" }))).toBe(true);
  });
});

describe("exitCodeOf and searchCommand", () => {
  it("the exit code: Codex's own, else Claude Code's last 'Exit code N' line", () => {
    expect(exitCodeOf(step("ls", { exitCode: 127 }))).toBe(127);
    expect(exitCodeOf(step("ls", { output: "Exit code 3\nmore\nExit code 2" }))).toBe(2);
    expect(exitCodeOf(step("ls", { output: "no code here" }))).toBeNull();
    expect(exitCodeOf(step("a · b", { tool: "mcp", output: "Exit code 2" }))).toBeNull();
  });
  it("a search is the line's last command; quoted pipes do not split it", () => {
    expect(searchCommand("rg 'a|b' src")).toBe(true);
    expect(searchCommand("grep x f | head")).toBe(false);
    expect(searchCommand("rg x || true")).toBe(false);
    expect(searchCommand("git log --grep x")).toBe(false);
    expect(searchCommand("ls")).toBe(false);
  });
});
