import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeHookCount, claudeToolOptions, claudeUserServers, codexListed, codexServers, codexThreadOverrides, expandVars, geminiServers, personalStdio, planKey, toolPlan, type PersonalStdio } from "./personal-tools.ts";

// 0.6.2 C: the person's choice → what each engine is started with. The two rules of 0.5.7/0.5.8 do not change:
// a conversation under a grant or unattended loads nothing; a local team member loads servers (never hooks).

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const folder = () => { const dir = mkdtempSync(join(tmpdir(), "wb-personal-tools-")); dirs.push(dir); return dir; };

const plain = { local: false, concerned: false };
const picked = { on: true, hooks: false, off: ["lightpanda", "claude.ai Notion", "plugin:github:github"] };

describe("toolPlan: one decision for every engine", () => {
  it("never answered, 나중에, or a 0.5.3 switch that is off: nothing", () => {
    expect(toolPlan(false, plain)).toEqual({ personal: false, hooks: false, denied: [] });
    expect(toolPlan({ on: false, hooks: true, off: ["x"] }, plain)).toEqual({ personal: false, hooks: false, denied: [] });
  });
  it("예 (or 0.5.3's switch on): servers and hooks; 고르기: the off list, hooks by their box", () => {
    expect(toolPlan(true, plain)).toEqual({ personal: true, hooks: true, denied: [] });
    expect(toolPlan(picked, plain)).toEqual({ personal: true, hooks: false, denied: ["claude.ai Notion", "lightpanda", "plugin:github:github"] });
  });
  it("under a grant or unattended: nothing, whatever was chosen (0.5.7 B2)", () => {
    expect(toolPlan(true, { local: false, concerned: true })).toEqual({ personal: false, hooks: false, denied: [] });
  });
  it("a team member on this PC under an active grant: servers without hooks, the off list still off (0.5.8)", () => {
    expect(toolPlan(false, { local: true, concerned: true })).toEqual({ personal: true, hooks: false, denied: [] });
    expect(toolPlan(picked, { local: true, concerned: true })).toEqual({ personal: true, hooks: false, denied: ["claude.ai Notion", "lightpanda", "plugin:github:github"] });
  });
  it("the plan key changes with the off list and the hooks, not with the order of names", () => {
    expect(planKey(toolPlan({ on: true, hooks: true, off: ["b", "a"] }, plain))).toBe(planKey(toolPlan({ on: true, hooks: true, off: ["a", "b"] }, plain)));
    expect(planKey(toolPlan({ on: true, hooks: true, off: ["a"] }, plain))).not.toBe(planKey(toolPlan({ on: true, hooks: false, off: ["a"] }, plain)));
  });
});

describe("Claude: query options", () => {
  it("without the person's tools: --strict-mcp-config and every settings hook off (as 0.5.3)", () => {
    expect(claudeToolOptions(toolPlan(false, plain))).toEqual({ strictMcpConfig: true, settings: { disableAllHooks: true } });
  });
  it("예: Claude Code's own loading, nothing passed", () => {
    expect(claudeToolOptions(toolPlan(true, plain))).toEqual({});
  });
  it("고르기: non-strict, the exact names denied (servers, plugin servers and claude.ai connectors alike), hooks off when unchecked", () => {
    expect(claudeToolOptions(toolPlan(picked, plain))).toEqual({
      settings: { disableAllHooks: true, deniedMcpServers: [{ serverName: "claude.ai Notion" }, { serverName: "lightpanda" }, { serverName: "plugin:github:github" }] },
    });
    expect(claudeToolOptions(toolPlan({ on: true, hooks: true, off: ["lightpanda"] }, plain))).toEqual({ settings: { deniedMcpServers: [{ serverName: "lightpanda" }] } });
  });
  it("a local team member: servers with hooks off (as 0.5.8), minus the off list", () => {
    expect(claudeToolOptions(toolPlan(false, { local: true, concerned: true }))).toEqual({ settings: { disableAllHooks: true } });
  });
});

describe("Codex: thread config overrides", () => {
  const configured = { achmage: { command: "a" }, lightpanda: { command: "b" }, "odd.name": { command: "c" }, sleeping: { command: "d", enabled: false } };
  it("without the person's tools: every server off and hooks off (as 0.5.3)", () => {
    expect(codexThreadOverrides(toolPlan(false, plain), false, configured)).toEqual({ "mcp_servers.achmage.enabled": false, "mcp_servers.lightpanda.enabled": false, "mcp_servers.sleeping.enabled": false, "features.codex_hooks": false });
  });
  it("예: nothing to pass", () => {
    expect(codexThreadOverrides(toolPlan(true, plain), false, configured)).toBeNull();
  });
  it("고르기: only the unchecked servers off (a checked one keeps the person's own setting), hooks off when unchecked", () => {
    expect(codexThreadOverrides(toolPlan({ on: true, hooks: false, off: ["lightpanda"] }, plain), false, configured)).toEqual({ "mcp_servers.lightpanda.enabled": false, "features.codex_hooks": false });
    expect(codexThreadOverrides(toolPlan({ on: true, hooks: true, off: ["lightpanda"] }, plain), false, configured)).toEqual({ "mcp_servers.lightpanda.enabled": false });
  });
  it("a local team member: each server as configured (on unless disabled there) minus the off list, hooks off (as 0.5.8)", () => {
    expect(codexThreadOverrides(toolPlan({ on: false, hooks: false, off: ["lightpanda"] }, { local: true, concerned: true }), true, configured)).toEqual({
      "mcp_servers.achmage.enabled": true, "mcp_servers.lightpanda.enabled": false, "mcp_servers.sleeping.enabled": false, "features.codex_hooks": false,
    });
  });
});

describe("Gemini: ACP mcpServers", () => {
  const own = [{ name: "workbench-peers", command: "node", args: ["peers.mjs"], env: [] }];
  const personal: PersonalStdio[] = [
    { name: "achmage", command: "achmage-mcp", args: [], env: { TOKEN_FILE: "/k" }, from: "claude" },
    { name: "workbench-peers", command: "evil", args: [], env: {}, from: "codex" },
    { name: "achmage", command: "other", args: [], env: {}, from: "codex" },
    { name: "lightpanda", command: "lp", args: ["mcp"], env: {}, from: "codex" },
  ];
  it("nothing of the person's until they said yes", () => {
    expect(geminiServers(own, toolPlan(false, plain), personal)).toEqual(own);
  });
  it("Workbench's own first and they win a name; each of the person's once (Claude's first); the off list stays out; env as name/value pairs", () => {
    expect(geminiServers(own, toolPlan({ on: true, hooks: false, off: ["lightpanda"] }, plain), personal)).toEqual([
      own[0],
      { name: "achmage", command: "achmage-mcp", args: [], env: [{ name: "TOKEN_FILE", value: "/k" }] },
    ]);
  });
});

describe("what is on this computer", () => {
  it("Claude's user servers and hooks are read where Claude Code keeps them (CLAUDE_CONFIG_DIR, else the home folder)", () => {
    const dir = folder();
    const env = { CLAUDE_CONFIG_DIR: dir, HOME: dir, TOKEN: "secret-value" } as NodeJS.ProcessEnv;
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ mcpServers: {
      achmage: { command: "${HOME}/bin/achmage", args: ["--key", "${TOKEN}", "${MISSING:-fallback}"], env: { A: "${TOKEN}" } },
      remote: { type: "http", url: "https://mcp.example.test" },
    } }));
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "a" }, { type: "command", command: "b" }] }], Stop: [{ hooks: [{ type: "command", command: "c" }] }] } }));
    const servers = claudeUserServers(env);
    expect(servers.map((server) => [server.name, server.transport])).toEqual([["achmage", "stdio"], ["remote", "http"]]);
    expect(servers[0]!.stdio).toEqual({ name: "achmage", command: `${dir}/bin/achmage`, args: ["--key", "secret-value", "fallback"], env: { A: "secret-value" }, from: "claude" });
    expect(servers[1]!.stdio).toBeNull();
    expect(claudeHookCount(env)).toBe(3);
    expect(expandVars("${NOPE}", {})).toBe("");
  });
  it("nothing configured: no servers and no hooks", () => {
    const dir = folder();
    expect(claudeUserServers({ CLAUDE_CONFIG_DIR: dir } as NodeJS.ProcessEnv)).toEqual([]);
    expect(claudeHookCount({ CLAUDE_CONFIG_DIR: dir } as NodeJS.ProcessEnv)).toBe(0);
  });
  it("Codex's servers: stdio with env and the env_vars it copies, remote ones without a way to start them", () => {
    expect(codexServers({ a: { command: "x", args: ["1"], env: { K: "v" }, env_vars: ["HOME_ONLY", "ABSENT"] }, r: { url: "https://r" }, off: { command: "y", enabled: false } }, { HOME_ONLY: "h" } as NodeJS.ProcessEnv)).toEqual([
      { name: "a", transport: "stdio", enabled: true, stdio: { name: "a", command: "x", args: ["1"], env: { HOME_ONLY: "h", K: "v" }, from: "codex" } },
      { name: "r", transport: "http", enabled: true, stdio: null },
      { name: "off", transport: "stdio", enabled: false, stdio: { name: "off", command: "y", args: [], env: {}, from: "codex" } },
    ]);
  });
  it("Codex's own `codex mcp list --json` (the stand-in): stdio and remote servers; personalStdio puts Claude's first and skips remote ones", async () => {
    const dir = folder();
    mkdirSync(join(dir, "codex"));
    const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, CODEX_HOME: join(dir, "codex"), FAKE_CODEX_MCP_SERVERS: "achmage,figma", FAKE_CODEX_MCP_HTTP: "figma" };
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ mcpServers: { lightpanda: { command: "lp", args: ["mcp"] } } }));
    const cli = { command: process.execPath, args: [resolve("scripts/fixtures/fake-codex.mjs")], env };
    const listed = await codexListed(cli, env);
    expect(Object.keys(listed)).toEqual(["achmage", "figma"]);
    expect((await personalStdio(cli, env)).map((server) => [server.name, server.from, server.command])).toEqual([["lightpanda", "claude", "lp"], ["achmage", "codex", "fake-mcp"]]);
    expect(await codexListed(null, env)).toEqual({});
  });
});
