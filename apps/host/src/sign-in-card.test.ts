import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session, TranscriptItem, Work } from "@workbench/contracts";
import { ClaudeAdapter } from "./providers/claude.ts";
import { CodexAdapter } from "./providers/codex.ts";
import type { AdapterSink } from "./providers/types.ts";
import { claudeServerOf, needsSignIn, signInCard } from "./sign-in-card.ts";

// 0.6.2 E1: a tool call that fails because its MCP server needs a sign-in leaves a card in the conversation (and only
// a card: nothing opens a browser, nothing is sent again). Stand-in engines only.

const dirs: string[] = [];
const adapters: { shutdown(): Promise<void> }[] = [];
afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.shutdown();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const until = async (what: () => boolean, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end && !what()) await new Promise((done) => setTimeout(done, 40)); return what(); };
const session = (id: string, provider: "claude" | "codex"): Session & { access: "full" } => ({
  id, workId: "w", provider, hostId: "h", nativeSessionId: null, purpose: "", purposeSource: "user", model: null, effort: null, engineModel: null, engineEffort: null,
  preview: null, previewAt: null, status: "idle", activity: null, lastError: null, pinned: false, sort: 0, archivedAt: null, seenAt: null, unread: false, queued: [], context: null,
  createdAt: 0, updatedAt: 0, access: "full",
});
const work = (cwd: string): Work => ({ id: "w", title: "w", titleSource: "user", folderId: null, cwd, cwdManaged: false, activeSessionId: null, pinned: false, sort: 0, archivedAt: null, createdAt: 0, updatedAt: 0 });
function recorder() {
  const items: TranscriptItem[] = [];
  const sink: AdapterSink = { upsertItem: (_id, item) => { const at = items.findIndex((entry) => entry.id === item.id); if (at >= 0) items[at] = item; else items.push(item); }, delta: () => undefined, updateSession: () => undefined, providerStatus: () => undefined, steerDropped: () => undefined, toolImages: () => undefined };
  return { items, sink, cards: () => items.filter((item): item is Extract<TranscriptItem, { kind: "notice" }> => item.kind === "notice" && Boolean(item.signIn)), ended: () => items.some((item) => item.kind === "turnEnd") };
}

describe("what counts as a sign-in failure", () => {
  it("401-shaped words from engines and servers; not an ordinary failure", () => {
    for (const text of ["HTTP 401 Unauthorized", "authentication required", "The access token expired", "token has expired", "MCP server needs authentication", "not logged in", "needs-auth", "Please re-authenticate"]) expect(needsSignIn(text)).toBe(true);
    for (const text of ["ENOENT", "timeout after 30s", "rate limited (429)", "", null]) expect(needsSignIn(text)).toBe(false);
  });
  it("Claude's safe server name is mapped back to the real one when the conversation knows it", () => {
    expect(claudeServerOf("mcp__claude_ai_Notion__authenticate", ["claude.ai Notion", "achmage"])).toBe("claude.ai Notion");
    expect(claudeServerOf("mcp__achmage__search", [])).toBe("achmage");
    expect(claudeServerOf("Bash", [])).toBeNull();
    expect(signInCard("claude", "claude.ai Notion", "k1")).toMatchObject({ kind: "notice", id: "signin:claude:claude.ai Notion:k1", text: "Notion 로그인이 필요합니다", signIn: { provider: "claude", server: "claude.ai Notion", connector: true } });
  });
});

describe("the card in the conversation", () => {
  it("Claude: its authenticate stand-in for a connector, and a server's 401, each leave one card naming the real server", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "wb-signin-claude-"));
    dirs.push(cwd);
    const mcp = join(cwd, "mcp.json");
    writeFileSync(mcp, JSON.stringify([{ name: "claude.ai Notion", status: "needs-auth", source: "claudeai", transport: "connector" }, { name: "sentry", status: "connected", source: "user", transport: "http" }]));
    vi.stubEnv("WORKBENCH_CLAUDE_BIN", resolve("scripts/fixtures/fake-claude.mjs"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(cwd, "claude"));
    vi.stubEnv("FAKE_CLAUDE_MCP_FILE", mcp);
    const { sink, cards, ended } = recorder();
    const adapter = new ClaudeAdapter(sink, { idleMs: 60_000, personalTools: () => true });
    adapters.push(adapter);
    await adapter.send(session("s-claude", "claude"), work(cwd), "노션에서 찾아 줘 [[mcp-auth claude.ai Notion]] [[mcp-401 sentry]]", "turn-1");
    expect(await until(ended)).toBe(true);
    expect(cards().map((card) => [card.text, card.signIn])).toEqual([
      ["Notion 로그인이 필요합니다", { provider: "claude", server: "claude.ai Notion", connector: true }],
      ["sentry 로그인이 필요합니다", { provider: "claude", server: "sentry", connector: false }],
    ]);
  }, 40_000);

  it("Codex: a failed MCP call with a 401 leaves the card; an ordinary turn leaves none", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "wb-signin-codex-"));
    dirs.push(cwd);
    vi.stubEnv("WORKBENCH_CODEX_BIN", resolve("scripts/fixtures/fake-codex.mjs"));
    const { sink, cards, ended } = recorder();
    const adapter = new CodexAdapter(sink, { idleMs: 60_000, personalTools: () => true });
    adapters.push(adapter);
    await adapter.send(session("s-codex", "codex"), work(cwd), "피그마 파일 찾아 줘 [[mcp-401 figma]]", "turn-1");
    expect(await until(ended)).toBe(true);
    expect(cards().map((card) => [card.text, card.signIn])).toEqual([["figma 로그인이 필요합니다", { provider: "codex", server: "figma", connector: false }]]);
  }, 40_000);
});
