import { describe, expect, it } from "vitest";
import { mapThreadItem } from "./map.ts";
import type { ThreadItem } from "./generated/v2/ThreadItem.ts";

const item = (value: unknown) => value as ThreadItem;

describe("mapThreadItem", () => {
  it("marks a completed command with a non-zero exit code as failed", () => {
    const mapped = mapThreadItem(
      item({ type: "commandExecution", id: "c1", command: "false", cwd: "/w", status: "completed", exitCode: 1, aggregatedOutput: "x", commandActions: [] }),
      1,
      false,
    );
    expect(mapped).toMatchObject({ kind: "tool", tool: "command", title: "false", status: "failed", output: "x" });
  });

  it("says which files a command read, as Codex parsed it, made absolute", () => {
    const mapped = mapThreadItem(
      item({
        type: "commandExecution",
        id: "c2",
        command: "sed -n '1,40p' notes/a.md && cat /v/b.md && ls",
        cwd: "/w",
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "",
        commandActions: [
          { type: "read", command: "sed -n '1,40p' notes/a.md", name: "a.md", path: "notes/a.md" },
          { type: "read", command: "cat /v/b.md", name: "b.md", path: "/v/b.md" },
          { type: "listFiles", command: "ls", path: null },
        ],
      }),
      1,
      false,
    );
    expect(mapped).toMatchObject({ kind: "tool", tool: "command", reads: ["/w/notes/a.md", "/v/b.md"] });
    expect(mapThreadItem(item({ type: "commandExecution", id: "c3", command: "ls", cwd: "/w", status: "completed", exitCode: 0, aggregatedOutput: "", commandActions: [] }), 1, false)).not.toHaveProperty("reads");
  });

  it("summarizes multi-file changes", () => {
    const mapped = mapThreadItem(
      item({ type: "fileChange", id: "f1", status: "inProgress", changes: [{ path: "a.md", kind: "add", diff: "+a" }, { path: "b.md", kind: "update", diff: "+b" }] }),
      1,
      true,
    );
    expect(mapped).toMatchObject({ kind: "tool", tool: "fileChange", title: "파일 2개 변경", status: "running" });
  });

  it("streams agent messages and skips user messages", () => {
    expect(mapThreadItem(item({ type: "agentMessage", id: "a1", text: "hi" }), 1, true)).toMatchObject({ kind: "assistant", streaming: true });
    expect(mapThreadItem(item({ type: "userMessage", id: "u1", content: [] }), 1, false)).toBeNull();
  });

  // 0.6.2 A4: a failed command's row says its exit code.
  it("keeps a command's exit code (failed and completed); none while it runs", () => {
    const command = (exitCode: number | null, status: string) => mapThreadItem(item({ type: "commandExecution", id: "c4", command: "rg -n x src", cwd: "/w", status, exitCode, aggregatedOutput: "", commandActions: [] }), 1, status === "inProgress");
    expect(command(1, "completed")).toMatchObject({ status: "failed", exitCode: 1 });
    expect(command(2, "failed")).toMatchObject({ status: "failed", exitCode: 2 });
    expect(command(0, "completed")).toMatchObject({ status: "completed", exitCode: 0 });
    expect(command(null, "inProgress")).not.toHaveProperty("exitCode");
  });
});

// 0.6.2 A3: an MCP call keeps what it answered — a failed call's reason was dropped and the row said only "실패".
describe("mapThreadItem · MCP calls", () => {
  const mcp = (over: Record<string, unknown>) => mapThreadItem(item({ type: "mcpToolCall", id: "m1", server: "achmage", tool: "research_record", status: "failed", arguments: { spec: {} }, appContext: null, mcpAppUi: null, pluginId: null, readOnlyHint: null, result: null, error: null, durationMs: 5, ...over }), 1, false);

  it("a failure's reason from its answer (isError) or its error", () => {
    expect(mcp({ result: { content: [{ type: "text", text: "Unknown research request fields: foo" }], structuredContent: null, _meta: null, isError: true } })).toMatchObject({ tool: "mcp", title: "achmage · research_record", status: "failed", output: "Unknown research request fields: foo" });
    expect(mcp({ error: { message: "Collection is not enabled" } })).toMatchObject({ status: "failed", output: "Collection is not enabled" });
    expect(mcp({})).toMatchObject({ status: "failed", output: null });
  });

  it("a completed call's answer too: its texts, else its structured content; pictures alone leave no text", () => {
    expect(mcp({ status: "completed", result: { content: [{ type: "text", text: "첫 결과" }, { type: "image", data: "aGk=", mimeType: "image/png" }, { type: "text", text: "둘째 결과" }], structuredContent: null, _meta: null } })).toMatchObject({ status: "completed", output: "첫 결과\n\n둘째 결과" });
    expect(mcp({ status: "completed", result: { content: [], structuredContent: { hits: 2 }, _meta: null } })).toMatchObject({ output: "{\"hits\":2}" });
    expect(mcp({ status: "completed", result: { content: [{ type: "image", data: "aGk=", mimeType: "image/png" }], structuredContent: null, _meta: null } })).toMatchObject({ output: null });
  });

  it("a long answer is clipped as a command's output is", () => {
    const long = "가".repeat(25_000);
    const output = (mcp({ status: "completed", result: { content: [{ type: "text", text: long }], structuredContent: null, _meta: null } }) as { output: string }).output;
    expect(output.length).toBeLessThan(20_010);
    expect(output.endsWith("\n…")).toBe(true);
  });
});
