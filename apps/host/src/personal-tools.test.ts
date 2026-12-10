import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  claudeEnabledPlugins, claudeHookCount, claudeKeptServers, claudeLocalNames, claudeProbeOptions, claudeStrictKept, claudeToolOptions, claudeUserServers,
  codexListed, codexServers, codexThreadOverrides, expandVars, geminiServers, narrows, personalStdio, planKey, toolPlan, writeKeptConfig, type PersonalStdio,
} from "./personal-tools.ts";

// 0.6.2 C: the person's choice → what each engine is started with. The two rules of 0.5.7/0.5.8 do not change:
// a conversation under a grant or unattended loads nothing; a local team member loads servers (never hooks).
// Security review M1: a choice that keeps a list ("only these") is fail-closed on every engine.

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const folder = () => { const dir = mkdtempSync(join(tmpdir(), "wb-personal-tools-")); dirs.push(dir); return dir; };

const plain = { local: false, concerned: false };
/** 예, then three names switched off (an engine that loads everything else). */
const narrowed = { on: true, hooks: false, off: ["lightpanda", "claude.ai Notion", "plugin:github:github"], only: null };
/** 고르기 (or one switch, an added server): exactly these. */
const kept = (only: string[], hooks = false) => ({ on: true, hooks, off: [], only });

describe("toolPlan: one decision for every engine", () => {
  it("never answered, 나중에, or a 0.5.3 switch that is off: nothing", () => {
    expect(toolPlan(false, plain)).toEqual({ personal: false, hooks: false, denied: [], only: null });
    expect(toolPlan({ on: false, hooks: true, off: ["x"], only: ["y"] }, plain)).toEqual({ personal: false, hooks: false, denied: [], only: null });
  });
  it("예 (or 0.5.3's switch on): servers and hooks; an off list; a kept list (고르기) as it is", () => {
    expect(toolPlan(true, plain)).toEqual({ personal: true, hooks: true, denied: [], only: null });
    expect(toolPlan(narrowed, plain)).toEqual({ personal: true, hooks: false, denied: ["claude.ai Notion", "lightpanda", "plugin:github:github"], only: null });
    expect(toolPlan(kept(["b", "a"], true), plain)).toEqual({ personal: true, hooks: true, denied: [], only: ["a", "b"] });
  });
  it("under a grant or unattended: nothing, whatever was chosen (0.5.7 B2)", () => {
    expect(toolPlan(true, { local: false, concerned: true })).toEqual({ personal: false, hooks: false, denied: [], only: null });
  });
  it("a team member on this PC under an active grant: servers without hooks, the off list and a kept list still apply (0.5.8)", () => {
    expect(toolPlan(false, { local: true, concerned: true })).toEqual({ personal: true, hooks: false, denied: [], only: null });
    expect(toolPlan(narrowed, { local: true, concerned: true })).toEqual({ personal: true, hooks: false, denied: ["claude.ai Notion", "lightpanda", "plugin:github:github"], only: null });
  });
  it("the plan key changes with the off list, the kept list and the hooks, not with the order of names", () => {
    expect(planKey(toolPlan({ on: true, hooks: true, off: ["b", "a"] }, plain))).toBe(planKey(toolPlan({ on: true, hooks: true, off: ["a", "b"] }, plain)));
    expect(planKey(toolPlan({ on: true, hooks: true, off: ["a"] }, plain))).not.toBe(planKey(toolPlan({ on: true, hooks: false, off: ["a"] }, plain)));
    expect(planKey(toolPlan(kept(["a"]), plain))).not.toBe(planKey(toolPlan(kept(["a", "b"]), plain)));
  });
  it("narrows (security review H1, L6): loading less is never deferred; loading more may wait", () => {
    const all = toolPlan(true, plain);
    expect(narrows(all, toolPlan(true, { local: false, concerned: true }))).toBe(true);
    expect(narrows(all, toolPlan({ on: true, hooks: false, off: [] }, plain))).toBe(true);
    expect(narrows(all, toolPlan({ on: true, hooks: true, off: ["x"] }, plain))).toBe(true);
    expect(narrows(all, toolPlan(kept(["x"], true), plain))).toBe(true);
    expect(narrows(toolPlan(kept(["x", "y"]), plain), toolPlan(kept(["x"]), plain))).toBe(true);
    expect(narrows(toolPlan(kept(["x"]), plain), toolPlan(kept(["x", "y"]), plain))).toBe(false);
    expect(narrows(toolPlan(false, plain), all)).toBe(false);
    expect(narrows(toolPlan({ on: true, hooks: true, off: ["x"] }, plain), all)).toBe(false);
  });
});

describe("Claude: query options", () => {
  it("without the person's tools: --strict-mcp-config and every settings hook off (as 0.5.3)", () => {
    expect(claudeToolOptions(toolPlan(false, plain))).toEqual({ strictMcpConfig: true, settings: { disableAllHooks: true } });
  });
  it("예: Claude Code's own loading, nothing passed", () => {
    expect(claudeToolOptions(toolPlan(true, plain))).toEqual({});
  });
  it("예 with names switched off: non-strict, the exact names denied (servers, plugin servers and claude.ai connectors alike), hooks off when unchecked", () => {
    expect(claudeToolOptions(toolPlan(narrowed, plain))).toEqual({
      settings: { disableAllHooks: true, deniedMcpServers: [{ serverName: "claude.ai Notion" }, { serverName: "lightpanda" }, { serverName: "plugin:github:github" }] },
    });
    expect(claudeToolOptions(toolPlan({ on: true, hooks: true, off: ["lightpanda"] }, plain))).toEqual({ settings: { deniedMcpServers: [{ serverName: "lightpanda" }] } });
  });
  it("a kept list without a connector (M1): strict, exactly the kept servers from a file; hooks only: strict with no server", () => {
    expect(claudeStrictKept(toolPlan(kept(["achmage"]), plain))).toBe(true);
    expect(claudeToolOptions(toolPlan(kept(["achmage"]), plain), { keptFile: "/data/engine-mcp/s.json", alsoDeny: ["lightpanda"] })).toEqual({
      strictMcpConfig: true, extraArgs: { "mcp-config": "/data/engine-mcp/s.json" }, settings: { disableAllHooks: true },
    });
    expect(claudeToolOptions(toolPlan(kept([], true), plain))).toEqual({ strictMcpConfig: true });
  });
  it("a kept list with a claude.ai connector (M1): non-strict, every other name known from the files and the off list denied", () => {
    const plan = toolPlan({ on: true, hooks: false, off: ["plugin:x:y"], only: ["claude.ai Gmail", "achmage"] }, plain);
    expect(claudeStrictKept(plan)).toBe(false);
    expect(claudeToolOptions(plan, { alsoDeny: ["achmage", "lightpanda", "project-one"] })).toEqual({
      settings: { disableAllHooks: true, deniedMcpServers: [{ serverName: "lightpanda" }, { serverName: "plugin:x:y" }, { serverName: "project-one" }] },
    });
  });
  it("a local team member: servers with hooks off (as 0.5.8), minus the off list", () => {
    expect(claudeToolOptions(toolPlan(false, { local: true, concerned: true }))).toEqual({ settings: { disableAllHooks: true } });
  });
});

describe("Claude: what is configured for a folder, and the status probe (M3)", () => {
  function claudeHome() {
    const dir = folder();
    const cwd = join(dir, "project");
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({
      mcpServers: { achmage: { command: "achmage-mcp", env: { TOKEN: "user-scope" } }, lightpanda: { command: "lp" } },
      projects: { [cwd]: { mcpServers: { achmage: { command: "achmage-mcp", env: { TOKEN: "local-scope" } }, scratch: { command: "s" } } } },
    }));
    writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { repo: { command: "from-the-repository" } } }));
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ enabledPlugins: { "demo@market": true, "gone@market": true, "off@market": false } }));
    writeFileSync(join(cwd, ".claude", "settings.local.json"), JSON.stringify({ enabledPlugins: { "gone@market": false, "local@market": true } }));
    return { cwd, env: { CLAUDE_CONFIG_DIR: dir } as NodeJS.ProcessEnv };
  }
  it("every name configured for the folder (user, local, the folder's .mcp.json); kept entries from local then user scope, never the repository's", () => {
    const { cwd, env } = claudeHome();
    expect(claudeLocalNames(cwd, env)).toEqual(["achmage", "lightpanda", "repo", "scratch"]);
    expect(claudeKeptServers(["achmage", "lightpanda", "repo", "missing"], cwd, env)).toEqual({ achmage: { command: "achmage-mcp", env: { TOKEN: "local-scope" } }, lightpanda: { command: "lp" } });
    expect(claudeEnabledPlugins(cwd, env)).toEqual(["demo@market", "local@market"]);
  });
  it("the kept file is the person's own entries, readable by the person only", () => {
    const file = writeKeptConfig(join(folder(), "engine-mcp", "s.json"), { achmage: { command: "a" } });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mcpServers: { achmage: { command: "a" } } });
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });
  it("Claude off (never answered, 나중에): every local name and every plugin server seen before denied, every plugin off; connectors only", () => {
    const { cwd, env } = claudeHome();
    expect(claudeProbeOptions({ on: false, hooks: true, off: [], only: null }, { cwd, known: ["plugin:demo:echo", "claude.ai Gmail"], env })).toEqual({ settings: {
      disableAllHooks: true,
      deniedMcpServers: ["achmage", "lightpanda", "plugin:demo:echo", "repo", "scratch"].map((serverName) => ({ serverName })),
      enabledPlugins: { "demo@market": false, "local@market": false },
    } });
  });
  it("a kept list: only the kept names start (connectors are listed, never denied); 예: all but the off list", () => {
    const { cwd, env } = claudeHome();
    expect(claudeProbeOptions(kept(["achmage", "claude.ai Gmail"]), { cwd, known: ["plugin:demo:echo", "claude.ai Drive"], env })).toEqual({ settings: {
      disableAllHooks: true,
      deniedMcpServers: ["lightpanda", "plugin:demo:echo", "repo", "scratch"].map((serverName) => ({ serverName })),
      enabledPlugins: { "demo@market": false, "local@market": false },
    } });
    // A kept plugin server: plugins stay on, the others are denied by name.
    expect(claudeProbeOptions(kept(["plugin:demo:echo"]), { cwd, known: ["plugin:demo:other"], env }).settings).not.toHaveProperty("enabledPlugins");
    expect(claudeProbeOptions({ on: true, hooks: true, off: ["lightpanda", "claude.ai Drive"], only: null }, { cwd, known: ["plugin:demo:echo"], env })).toEqual({ settings: {
      disableAllHooks: true, deniedMcpServers: [{ serverName: "lightpanda" }],
    } });
  });
});

describe("Codex: thread config overrides", () => {
  const configured = { achmage: { command: "a" }, lightpanda: { command: "b" }, "odd.name": { command: "c" }, sleeping: { command: "d", enabled: false } };
  it("without the person's tools: every server off, hooks off (as 0.5.3), and Codex's account apps off (M2)", () => {
    expect(codexThreadOverrides(toolPlan(false, plain), false, configured)).toEqual({ "mcp_servers.achmage.enabled": false, "mcp_servers.lightpanda.enabled": false, "mcp_servers.sleeping.enabled": false, "features.codex_hooks": false, "features.apps": false, "features.plugins": false });
    expect(codexThreadOverrides(toolPlan(true, { local: false, concerned: true }), false, configured)).toMatchObject({ "features.apps": false, "features.plugins": false, "features.codex_hooks": false });
  });
  it("예: nothing to pass", () => {
    expect(codexThreadOverrides(toolPlan(true, plain), false, configured)).toBeNull();
  });
  it("예 with names switched off: only those off (a kept one keeps the person's own setting), hooks off when unchecked", () => {
    expect(codexThreadOverrides(toolPlan({ on: true, hooks: false, off: ["lightpanda"] }, plain), false, configured)).toEqual({ "mcp_servers.lightpanda.enabled": false, "features.codex_hooks": false });
    expect(codexThreadOverrides(toolPlan({ on: true, hooks: true, off: ["lightpanda"] }, plain), false, configured)).toEqual({ "mcp_servers.lightpanda.enabled": false });
  });
  it("a kept list (M1): every configured name not kept is off, whether the screen ever showed it or not", () => {
    expect(codexThreadOverrides(toolPlan(kept(["achmage"], true), plain), false, configured)).toEqual({ "mcp_servers.lightpanda.enabled": false, "mcp_servers.sleeping.enabled": false, "features.apps": false, "features.plugins": false });
    expect(codexThreadOverrides(toolPlan(kept([], true), plain), false, configured)).toEqual({ "mcp_servers.achmage.enabled": false, "mcp_servers.lightpanda.enabled": false, "mcp_servers.sleeping.enabled": false, "features.apps": false, "features.plugins": false });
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
  it("a kept list (M1): only the kept names, a server that appears later is never passed", () => {
    expect(geminiServers(own, toolPlan(kept(["lightpanda"]), plain), personal).map((server) => server.name)).toEqual(["workbench-peers", "lightpanda"]);
    expect(geminiServers(own, toolPlan(kept([]), plain), personal)).toEqual(own);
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
