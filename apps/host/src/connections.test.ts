import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGY_OWN_TOOLS, type ProviderStatus, type Session, type TranscriptItem, type WorkbenchEvent } from "@workbench/contracts";
import { addArgs, checkAddName, checkAddUrl, CLAUDE_CONNECTORS, Connections, type ClaudeSide, type CodexSide, type GeminiSide, type Launch } from "./connections.ts";
import { handleConnections } from "./connections-http.ts";
import { EnginePrefs } from "./engine-prefs.ts";
import { ClaudeAdapter, type ClaudeMcpRow } from "./providers/claude.ts";
import { CodexAdapter, type CodexMcpRow } from "./providers/codex.ts";
import type { AdapterSink } from "./providers/types.ts";

// 0.6.2 D·F: 설정 › 연결's service. Stub engines for the rules; the stand-in Claude and Codex for the whole road.

const dirs: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => { const dir = mkdtempSync(join(tmpdir(), "wb-connections-")); dirs.push(dir); return dir; };
const until = async (what: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end && !what()) await new Promise((done) => setTimeout(done, 25)); return what(); };
const status = (provider: "claude" | "codex" | "gemini", over: Partial<ProviderStatus> = {}) => ({ provider, installed: true, loggedIn: true, binary: null, binarySource: null, version: null, loginMethod: null, billingVars: [], account: null, plan: null, usage: [], usageObservedAt: null, models: [], configuredAccess: null, error: null, ...over }) as ProviderStatus;
const cli = (name: string) => ({ command: `/opt/${name}`, args: [], env: {} });

type ProbeStart = Parameters<ClaudeSide["probeMcp"]>[0]["start"];
const deniedIn = (start: ProbeStart) => ((start.settings.deniedMcpServers ?? []) as { serverName: string }[]).map((entry) => entry.serverName);

function rig(options: { claudeRows?: ClaudeMcpRow[]; codexRows?: CodexMcpRow[]; codexServers?: Record<string, unknown>; apps?: boolean; gemini?: boolean; files?: Record<string, unknown>; hooks?: number; plugins?: Record<string, boolean>; everyMs?: number } = {}) {
  const dir = folder();
  const config = join(dir, "claude");
  mkdirSync(config);
  writeFileSync(join(config, ".claude.json"), JSON.stringify({ mcpServers: options.files ?? {} }));
  writeFileSync(join(config, "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: Array.from({ length: options.hooks ?? 0 }, () => ({ type: "command", command: "x" })) }] }, ...(options.plugins ? { enabledPlugins: options.plugins } : {}) }));
  const prefs = new EnginePrefs(dir);
  const calls = { probes: [] as string[][], starts: [] as ProbeStart[], codexStatus: [] as (string[] | undefined)[], logins: [] as string[], terminals: [] as Launch[], runs: [] as string[][], changed: [] as string[] };
  const events: WorkbenchEvent[] = [];
  const claude: ClaudeSide = {
    status: () => status("claude"), cli: () => cli("claude"),
    probeMcp: async ({ start }) => {
      const denied = deniedIn(start);
      calls.probes.push(denied);
      calls.starts.push(start);
      return (options.claudeRows ?? []).filter((row) => !denied.includes(row.name));
    },
    liveMcp: async () => [], reconnectMcp: async () => 0,
  };
  const codex: CodexSide = {
    status: () => status("codex"), cli: () => cli("codex"),
    mcpConfig: async () => ({ servers: options.codexServers ?? {}, apps: options.apps === true }),
    mcpStatus: async (names) => { calls.codexStatus.push(names); return (options.codexRows ?? []).filter((row) => !names || names.includes(row.name)); },
    mcpLogin: async (name) => { calls.logins.push(name); return { url: `https://auth.example.test/${name}` }; },
    accountApps: async () => [{ id: "gmail", name: "Gmail", installUrl: "https://chatgpt.com/apps/gmail", enabled: false, accessible: false }],
    mcpLoginDone: null,
  };
  const gemini: GeminiSide = {
    status: () => status("gemini", { installed: options.gemini === true }), cli: () => cli("agy"),
    toolsLaunch: (args, label) => ({ shell: "/opt/agy", args, environment: {}, label }),
  };
  const run = vi.fn(async (_cli: { command: string }, args: string[]) => { calls.runs.push([_cli.command, ...args]); return { code: 0, output: "Added" }; });
  const connections = new Connections({
    dataDir: dir, prefs, publish: (event) => events.push(event), claude: () => claude, codex: () => codex, gemini: () => gemini,
    terminal: (launch) => { calls.terminals.push(launch); return { terminalId: `t${calls.terminals.length}`, label: launch.label, exited: Promise.resolve(0) }; },
    changed: (provider) => calls.changed.push(provider), run, env: { CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: "billing-key-value" }, everyMs: options.everyMs ?? 60_000,
  });
  connections.attach();
  closers.push(() => connections.close());
  return { connections, prefs, calls, events, codex, run, dir };
}
const settle = () => new Promise((done) => setTimeout(done, 30));

describe("the one-time question (C)", () => {
  it("asks only when something was found and the person never answered (nor switched it on before)", async () => {
    expect(rig().connections.view().ask).toBe(false);
    const found = rig({ files: { achmage: { command: "achmage" } }, hooks: 13 });
    const view = found.connections.view();
    expect(view.ask).toBe(true);
    expect(view.found).toEqual({ servers: ["achmage"], connectors: 0, hooks: 13 });
    found.prefs.setPersonalTools("claude", true);
    expect(found.connections.view().ask).toBe(false);
  });
  it("names the account connectors once Claude's one read before the answer finds them — a read that starts nothing on this computer (M3)", async () => {
    const { connections, calls } = rig({ files: { achmage: { command: "achmage-mcp" } }, plugins: { "demo@market": true },
      claudeRows: [{ name: "claude.ai Google Drive", status: "connected", source: "claudeai", error: null, transport: "connector" }, { name: "achmage", status: "connected", source: "user", error: null, transport: "stdio" }] });
    connections.touch("open");
    await settle();
    // Every server configured on this computer denied, every plugin off, hooks off: only claude.ai connectors answer.
    expect(calls.starts).toEqual([{ settings: { disableAllHooks: true, deniedMcpServers: [{ serverName: "achmage" }], enabledPlugins: { "demo@market": false } } }]);
    expect(connections.view()).toMatchObject({ ask: true, found: { servers: ["achmage"], connectors: 1 } });
  });
});

describe("reading state (D): lazily, at most once a minute per engine, never after 나중에", () => {
  it("a second 다시 확인 inside the minute runs when the minute is up, not at once", async () => {
    const { connections, calls, prefs } = rig({ everyMs: 300, files: { achmage: { command: "a" } } });
    prefs.answerPersonal("yes", { claude: ["achmage"] });
    connections.touch("check");
    await settle();
    connections.touch("check");
    connections.touch("check");
    await settle();
    expect(calls.probes).toHaveLength(1);
    expect(connections.view().engines.claude.checking).toBe(true);
    expect(await until(() => calls.probes.length === 2, 2000)).toBe(true);
    // Opening the page with a fresh read reads nothing.
    connections.touch("open");
    await settle();
    expect(calls.probes).toHaveLength(2);
  });
  it("나중에: no Claude probe and no Codex status read; the rows say 꺼짐 from the files", async () => {
    const { connections, calls, prefs } = rig({ files: { achmage: { command: "a" } }, codexServers: { achmage: { command: "a" } } });
    prefs.answerPersonal("later");
    connections.touch("check");
    await settle();
    expect(calls.probes).toEqual([]);
    expect(calls.codexStatus).toEqual([]);
    const row = connections.view().rows.find((entry) => entry.name === "achmage")!;
    expect([row.claude?.state, row.codex?.state, row.claude?.reason]).toEqual(["off", "off", "Workbench 대화에서 쓰지 않습니다."]);
    // M3: a sign-in terminal that ends asks for a read — none while Claude is off.
    await connections.connect("claude", "achmage");
    await settle();
    expect(calls.probes).toEqual([]);
  });
  it("M3: a read waiting for its minute does not run once the person has switched the engine off", async () => {
    const { connections, calls, prefs } = rig({ everyMs: 300, files: { achmage: { command: "a" } } });
    prefs.answerPersonal("yes", { claude: ["achmage"] });
    connections.touch("check");
    await settle();
    connections.touch("check");
    expect(connections.view().engines.claude.checking).toBe(true);
    prefs.setPersonalTools("claude", false);
    await new Promise((done) => setTimeout(done, 500));
    expect(calls.probes).toHaveLength(1);
  });
  it("M1: the engine that is on is read whatever the answer was (one switch after 나중에), with only its kept server started", async () => {
    const { connections, calls } = rig({ files: { achmage: { command: "a" }, lightpanda: { command: "b" } }, plugins: { "demo@market": true } });
    await connections.answer("later");
    await connections.setServer("claude", "achmage", true);
    await settle();
    expect(calls.starts).toEqual([{ settings: { disableAllHooks: true, deniedMcpServers: [{ serverName: "lightpanda" }], enabledPlugins: { "demo@market": false } } }]);
  });
  it("고르기: the switched-off servers are not started by the probe, and Codex is asked only about the servers that are on", async () => {
    const { connections, calls, prefs } = rig({ files: { achmage: { command: "a" }, lightpanda: { command: "b" } }, codexServers: { achmage: { command: "a" }, lightpanda: { command: "b" }, later: { command: "c" } }, codexRows: [{ name: "achmage", runtime: null, auth: "unsupported", tools: 3, toolsError: null, remote: false }] });
    prefs.answerPersonal("pick", { claude: ["achmage", "lightpanda"], codex: ["achmage", "lightpanda"] }, { claude: { servers: ["achmage"] }, codex: { servers: ["achmage"] } });
    connections.touch("check");
    await settle();
    expect(calls.probes).toEqual([["lightpanda"]]);
    // `later` appeared in Codex's config after the choice: not kept, so not contacted either.
    expect(calls.codexStatus).toEqual([["achmage"]]);
    expect(connections.view().rows.find((row) => row.name === "later")!.codex).toMatchObject({ state: "off", on: false });
  });
});

describe("the rows (D): one state word per server and engine", () => {
  it("connected, needs sign-in, failed with the engine's own line, off, and Gemini's 전달함; connectors apart; new names marked after 고르기", async () => {
    const claudeRows: ClaudeMcpRow[] = [
      { name: "achmage", status: "connected", source: "user", error: null, transport: "stdio" },
      { name: "broken", status: "failed", source: "user", error: "spawn broken-mcp ENOENT\nmore", transport: "stdio" },
      { name: "claude.ai Notion", status: "needs-auth", source: "claudeai", error: null, transport: "connector" },
      { name: "plugin:github:github", status: "connected", source: "plugin", error: null, transport: "http" },
    ];
    const { connections, prefs } = rig({ gemini: true, claudeRows, files: { achmage: { command: "a" }, broken: { command: "b" } },
      codexServers: { achmage: { command: "a" }, figma: { url: "https://figma.example.test/mcp" } },
      codexRows: [{ name: "achmage", runtime: null, auth: "unsupported", tools: 2, toolsError: null, remote: false }, { name: "figma", runtime: null, auth: "notLoggedIn", tools: 0, toolsError: null, remote: true }] });
    prefs.answerPersonal("pick", { claude: ["achmage", "broken", "claude.ai Notion"], codex: ["achmage", "figma"], gemini: ["achmage", "broken"] },
      { claude: { servers: ["achmage", "broken", "claude.ai Notion"] }, codex: { servers: ["achmage", "figma"] }, gemini: { servers: ["achmage"] } });
    connections.touch("check");
    await settle();
    await settle();
    const view = connections.view();
    const cell = (name: string, engine: "claude" | "codex" | "gemini") => { const row = view.rows.find((entry) => entry.name === name)!; return row[engine] ? [row[engine]!.state, row[engine]!.reason] : null; };
    expect(cell("achmage", "claude")).toEqual(["connected", null]);
    expect(cell("achmage", "codex")).toEqual(["connected", null]);
    expect(cell("achmage", "gemini")).toEqual(["supplied", "agy에게 넘깁니다. 연결 상태는 agy만 압니다."]);
    expect(cell("broken", "claude")).toEqual(["failed", "spawn broken-mcp ENOENT"]);
    expect(cell("broken", "gemini")).toEqual(["off", "꺼 두었습니다."]);
    expect(cell("figma", "codex")).toEqual(["needsAuth", null]);
    // A remote server is never handed to agy.
    expect(cell("figma", "gemini")).toBeNull();
    expect(view.rows.filter((row) => row.kind === "connector").map((row) => row.name)).toEqual(["claude.ai Notion"]);
    expect(cell("claude.ai Notion", "claude")).toEqual(["needsAuth", null]);
    // Found after the person chose (a plugin server they never saw in the list): marked new, and recorded as off — Claude
    // keeps a claude.ai connector here, so it starts non-strict and the deny list must name it (M1).
    expect(view.rows.find((row) => row.name === "plugin:github:github")).toMatchObject({ fresh: true, claude: { state: "off", on: false } });
    expect(prefs.personalFor("claude").off).toContain("plugin:github:github");
    expect(view.rows.find((row) => row.name === "achmage")!.fresh).toBe(false);
    expect(view.codexApps).toBeNull();
    expect(view.codexAppsNote).toBe("Codex 계정 커넥터는 Codex 설정에서 꺼져 있습니다.");
  });
});

describe("choices (C, D)", () => {
  it("고르기 sends what stays checked; everything else the screen showed for that engine is switched off; idle engines are told", async () => {
    const { connections, prefs, calls } = rig({ files: { achmage: { command: "a" }, lightpanda: { command: "b" } }, codexServers: { achmage: { command: "a" } } });
    // Codex's config was never read before the answer: it is read first, so its server counts as shown (and unchecked).
    await connections.answer("pick", { claude: { servers: ["achmage"], hooks: true }, codex: { servers: [] } });
    expect(prefs.personalFor("claude")).toEqual({ on: true, hooks: true, off: ["lightpanda"], only: ["achmage"] });
    expect(prefs.personalFor("codex")).toEqual({ on: false, hooks: false, off: ["achmage"], only: [] });
    expect(calls.changed).toEqual(["claude", "codex", "gemini"]);
  });
  it("a lone switch turns on only its server; a name the screen does not show is refused", async () => {
    const { connections, prefs } = rig({ files: { achmage: { command: "a" }, lightpanda: { command: "b" } } });
    await connections.setServer("claude", "achmage", true);
    expect(prefs.personalFor("claude")).toEqual({ on: true, hooks: false, off: ["lightpanda"], only: ["achmage"] });
    await expect(connections.setServer("claude", "nobody", true)).rejects.toThrow("그 서버를 찾지 못했습니다.");
  });
});

describe("connect keys (D): explicit, never a browser opened by the gateway", () => {
  it("Claude's own server: `claude mcp login <name>` in a terminal tab, billing variables blanked; a connector: claude.ai's page", async () => {
    const { connections, calls, prefs } = rig({ claudeRows: [{ name: "claude.ai Notion", status: "needs-auth", source: "claudeai", error: null, transport: "connector" }], files: { sentry: { type: "http", url: "https://mcp.sentry.dev/mcp" } } });
    prefs.answerPersonal("yes", { claude: ["sentry"] });
    connections.touch("check");
    await settle();
    expect(await connections.connect("claude", "claude.ai Notion")).toMatchObject({ kind: "url", url: CLAUDE_CONNECTORS });
    const start = await connections.connect("claude", "sentry");
    expect(start).toMatchObject({ kind: "terminal", terminalId: "t1" });
    expect(calls.terminals[0]).toEqual({ shell: "/opt/claude", args: ["mcp", "login", "sentry"], environment: { ANTHROPIC_API_KEY: "" }, label: "sentry 로그인 (Claude)" });
    await expect(connections.connect("claude", "nobody")).rejects.toThrow("그 서버를 찾지 못했습니다.");
  });
  it("Codex: the app-server's sign-in address for the click; when it says done, only that server is read again", async () => {
    const { connections, calls, prefs, codex } = rig({ codexServers: { figma: { url: "https://figma.example.test/mcp" } }, codexRows: [{ name: "figma", runtime: null, auth: "notLoggedIn", tools: 0, toolsError: null, remote: true }] });
    prefs.answerPersonal("yes", { codex: ["figma"] });
    connections.touch("check");
    await settle();
    expect(await connections.connect("codex", "figma")).toEqual({ kind: "url", url: "https://auth.example.test/figma", message: "브라우저에서 로그인을 마치면 저절로 바뀝니다." });
    expect(connections.view().rows[0]!.codex).toMatchObject({ state: "checking", reason: "브라우저에서 로그인을 기다립니다." });
    codex.mcpLoginDone!("figma", true, null);
    await settle();
    expect(calls.codexStatus.at(-1)).toEqual(["figma"]);
    // L3: Codex's own failure line is blanked like every other one.
    codex.mcpLoginDone!("figma", false, "token exchange failed: Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345\nmore");
    expect(JSON.stringify(connections.view())).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
  });
  it("Gemini: agy itself in a terminal tab (its own /mcp); Workbench cannot see agy's own state, and says agy's own servers run everywhere", async () => {
    const { connections, prefs, calls } = rig({ gemini: true, files: { achmage: { command: "a" } } });
    prefs.answerPersonal("yes", { gemini: ["achmage"] });
    const start = await connections.connect("gemini", "achmage");
    expect(start).toMatchObject({ kind: "terminal" });
    expect(start.message).toContain(AGY_OWN_TOOLS);
    expect(calls.terminals[0]!.args).toEqual([]);
  });
});

describe("새로 연결 (F1): each engine's official route, or a plain line why there is none", () => {
  it("Claude: claude.ai's connector page; Gemini: agy's plugin for Gmail, none for Slack; Codex: one line while its account connectors are off", async () => {
    const { connections } = rig({ gemini: true });
    await settle();
    connections.touch("open");
    await settle();
    const catalog = connections.catalog();
    expect(catalog.map((service) => service.name)).toEqual(["Gmail", "Google 캘린더", "Google Drive", "Dropbox", "Notion", "Slack", "GitHub"]);
    const gmail = Object.fromEntries(catalog[0]!.routes.map((route) => [route.provider, route]));
    expect(gmail.claude).toMatchObject({ action: "claudePage", label: "claude.ai에서 연결" });
    expect(gmail.gemini).toMatchObject({ action: "geminiPlugin", command: "agy plugin install gmail@antigravity-plugins-official" });
    // M2: agy's own plugins run in every Gemini conversation, team and expert runs included — said on the route.
    expect(gmail.gemini!.note).toContain("팀·전문가·예약 실행을 포함한 모든 Gemini 대화에서 쓰입니다");
    expect(gmail.codex).toMatchObject({ action: null, note: "Codex 계정 커넥터는 Codex 설정에서 꺼져 있습니다." });
    const dropbox = catalog.find((service) => service.id === "dropbox")!.routes.find((route) => route.provider === "gemini")!;
    expect(dropbox.command).toBe("agy plugin install dropbox@antigravity-plugins-partners");
    const slack = catalog.find((service) => service.id === "slack")!.routes.find((route) => route.provider === "gemini")!;
    expect(slack).toMatchObject({ action: null, note: "agy 공식 플러그인이 없습니다. 서비스가 MCP 주소를 주면 ‘MCP 주소로 추가’로 넣을 수 있습니다." });
  });
  it("an engine that is not here is named, not hidden; a Codex app with an address when its connectors are on", async () => {
    const { connections, calls } = rig({ apps: true });
    connections.touch("open");
    await settle();
    const gmail = Object.fromEntries(connections.catalog()[0]!.routes.map((route) => [route.provider, route]));
    expect(gmail.gemini).toMatchObject({ action: null, note: "Gemini(agy)가 이 컴퓨터에 없습니다." });
    expect(gmail.codex).toMatchObject({ action: "codexApp", label: "Codex에서 연결" });
    expect(connections.catalogStart("gmail", "codex")).toMatchObject({ kind: "url", url: "https://chatgpt.com/apps/gmail" });
    expect(connections.catalogStart("gmail", "claude")).toMatchObject({ kind: "url", url: CLAUDE_CONNECTORS });
    expect(() => connections.catalogStart("gmail", "gemini")).toThrow("이 엔진으로 연결할 길이 없습니다.");
    expect(calls.terminals).toEqual([]);
  });
  it("Gemini's plugin key runs agy's own install in a terminal tab, with the command from Workbench's table", async () => {
    const { connections, calls } = rig({ gemini: true });
    const start = connections.catalogStart("gdrive", "gemini");
    expect(start).toMatchObject({ kind: "terminal" });
    expect(start.message).toContain(AGY_OWN_TOOLS);
    expect(calls.terminals[0]!.args).toEqual(["plugin", "install", "gdrive@antigravity-plugins-official"]);
  });
});

describe("새로 연결 (F2): a remote MCP server by its address, through each engine's own CLI", () => {
  it("the name is one word that is never a flag; the address is https with nothing secret in it", () => {
    expect(checkAddName("notion_2-a")).toBe("notion_2-a");
    for (const bad of ["-x", "has space", "", "a".repeat(65), "한글", "a/b", 7]) expect(() => checkAddName(bad)).toThrow();
    expect(checkAddUrl(" https://mcp.notion.com/mcp ")).toBe("https://mcp.notion.com/mcp");
    for (const bad of ["http://mcp.example.test", "https://user:pass@mcp.example.test", "https://mcp.example.test/?api_key=abc", "https://x.test/?token=1", "https://x.test/#frag", "ftp://x.test", "https://x.test/a b", "notaurl"]) expect(() => checkAddUrl(bad)).toThrow();
  });
  it("shows the exact commands before running: Claude's and Gemini's run here, Codex's in a terminal tab", () => {
    const { connections } = rig({ gemini: true });
    expect(connections.addCommands("notion", "https://mcp.notion.com/mcp", ["codex", "claude", "gemini"])).toEqual([
      { provider: "claude", command: "claude mcp add --transport http --scope user notion https://mcp.notion.com/mcp", visible: false },
      { provider: "codex", command: "codex mcp add notion --url https://mcp.notion.com/mcp", visible: true },
      { provider: "gemini", command: "agy mcp add --type http notion https://mcp.notion.com/mcp", visible: false },
    ]);
    expect(() => connections.addCommands("notion", "https://mcp.notion.com/mcp", [])).toThrow("넣을 엔진을 하나 이상 골라 주세요.");
    expect(addArgs("codex", "n", "https://u.test")).toEqual(["mcp", "add", "n", "--url", "https://u.test"]);
  });
  it("runs each engine's own command (argv, no shell), then switches the new server on for it even after 고르기", async () => {
    const { connections, calls, prefs } = rig({ gemini: true, files: { achmage: { command: "a" } } });
    prefs.answerPersonal("pick", { claude: ["achmage"] }, { claude: { servers: [] } });
    const results = await connections.add("notion", "https://mcp.notion.com/mcp", ["claude", "codex", "gemini"]);
    expect(calls.runs).toEqual([
      ["/opt/claude", "mcp", "add", "--transport", "http", "--scope", "user", "notion", "https://mcp.notion.com/mcp"],
      ["/opt/agy", "mcp", "add", "--type", "http", "notion", "https://mcp.notion.com/mcp"],
    ]);
    expect(calls.terminals[0]).toMatchObject({ shell: "/opt/codex", args: ["mcp", "add", "notion", "--url", "https://mcp.notion.com/mcp"], label: "notion 추가 (Codex)" });
    expect(results.map((result) => [result.provider, result.ok, result.canSignIn, Boolean(result.terminal)])).toEqual([["claude", true, true, false], ["codex", true, true, true], ["gemini", true, true, false]]);
    // Switched on for Claude though 고르기 left everything off — only it (M1); achmage stays off.
    expect(prefs.personalFor("claude")).toEqual({ on: true, hooks: false, off: ["achmage"], only: ["notion"] });
    // agy keeps it in its own config: Workbench's pass-through to agy is not switched on (M1), and agy's reach is said (M2).
    expect(prefs.personalFor("gemini").on).toBe(false);
    expect(results.find((result) => result.provider === "gemini")!.message).toContain(AGY_OWN_TOOLS);
  });
  it("an engine's refusal comes back as its own line, secrets blanked; nothing is switched on", async () => {
    const { connections, run, prefs } = rig();
    run.mockResolvedValueOnce({ code: 1, output: "Error: Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345 rejected" });
    const [result] = await connections.add("notion", "https://mcp.notion.com/mcp", ["claude"]);
    expect(result!.ok).toBe(false);
    expect(result!.message).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
    expect(prefs.personalFor("claude").on).toBe(false);
  });
});

describe("the routes", () => {
  it("a plain GET never reads state (so the screen's refetch on connections.changed cannot start the next read); read=open does; a phone's request is refused", async () => {
    const touches: string[] = [];
    const fake = { touch: (reason: string) => touches.push(reason), view: () => ({ rows: [] }) } as unknown as Connections;
    const server = createServer((req, res) => {
      void handleConnections(fake, req, res, new URL(req.url!, "http://local")).catch((error: { status?: number; message?: string }) => { res.writeHead(error.status ?? 500); res.end(String(error.message)); });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise<void>((done) => server.close(() => done())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await fetch(`${base}/api/connections`)).status).toBe(200);
    expect(touches).toEqual([]);
    await fetch(`${base}/api/connections?read=open`);
    expect(touches).toEqual(["open"]);
    expect((await fetch(`${base}/api/connections`, { headers: { "x-workbench-device": "phone-1" } })).status).toBe(403);
    expect(touches).toEqual(["open"]);
  });
});

// ── The whole road with the stand-in engines (no real engine, no real config) ─────────────────────────────────

function recorder(): AdapterSink {
  return { upsertItem: (_id: string, _item: TranscriptItem) => undefined, delta: () => undefined, updateSession: (_id: string, _patch: Partial<Session>) => undefined, providerStatus: () => undefined, steerDropped: () => undefined, toolImages: () => undefined };
}

describe("with the stand-in Claude and Codex", () => {
  it("Claude's probe (no prompt, hooks off, switched-off names denied) and Codex's status read give the rows; a Codex sign-in turns 로그인 필요 into 연결됨", async () => {
    const dir = folder();
    const claudeConfig = join(dir, "claude");
    mkdirSync(claudeConfig);
    writeFileSync(join(claudeConfig, ".claude.json"), JSON.stringify({ mcpServers: { achmage: { command: "achmage-mcp" }, lightpanda: { command: "lightpanda" } } }));
    const claudeMcp = join(dir, "claude-mcp.json");
    writeFileSync(claudeMcp, JSON.stringify([
      { name: "achmage", status: "connected", source: "user", transport: "stdio" },
      { name: "lightpanda", status: "failed", source: "user", error: "spawn lightpanda ENOENT", transport: "stdio" },
      { name: "claude.ai Notion", status: "needs-auth", source: "claudeai", transport: "connector" },
    ]));
    const codexStatus = join(dir, "codex-status.json");
    writeFileSync(codexStatus, JSON.stringify([{ name: "achmage", tools: 3 }, { name: "figma", authStatus: "notLoggedIn", remote: true }]));
    const log = join(dir, "args.log");
    vi.stubEnv("WORKBENCH_CLAUDE_BIN", resolve("scripts/fixtures/fake-claude.mjs"));
    vi.stubEnv("WORKBENCH_CODEX_BIN", resolve("scripts/fixtures/fake-codex.mjs"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", claudeConfig);
    vi.stubEnv("FAKE_CLAUDE_MCP_FILE", claudeMcp);
    vi.stubEnv("FAKE_CODEX_MCP_SERVERS", "achmage,figma");
    vi.stubEnv("FAKE_CODEX_MCP_HTTP", "figma");
    vi.stubEnv("FAKE_CODEX_MCP_STATUS_FILE", codexStatus);
    vi.stubEnv("FAKE_ENGINE_ARGS_LOG", log);
    const prefs = new EnginePrefs(dir);
    prefs.answerPersonal("pick", { claude: ["achmage", "lightpanda", "claude.ai Notion"], codex: ["achmage", "figma"] }, { claude: { servers: ["achmage", "claude.ai Notion"] }, codex: { servers: ["achmage", "figma"] } });
    const claude = new ClaudeAdapter(recorder(), { idleMs: 60_000, personalTools: () => prefs.personalFor("claude") });
    const codex = new CodexAdapter(recorder(), { idleMs: 60_000, personalTools: () => prefs.personalFor("codex") });
    closers.push(() => claude.shutdown(), () => codex.shutdown());
    await Promise.all([claude.init(), codex.init()]);
    const events: WorkbenchEvent[] = [];
    const connections = new Connections({ dataDir: dir, prefs, publish: (event) => events.push(event), claude: () => claude, codex: () => codex, gemini: () => undefined,
      terminal: () => { throw new Error("no terminal here"); }, changed: () => undefined });
    connections.attach();
    closers.push(() => connections.close());
    connections.touch("check");
    const cell = (name: string, engine: "claude" | "codex") => connections.view().rows.find((row) => row.name === name)?.[engine]?.state;
    expect(await until(() => cell("achmage", "claude") === "connected" && cell("figma", "codex") === "needsAuth", 30_000)).toBe(true);
    // lightpanda was switched off: Claude Code never started it (denied), so it reads 꺼짐, not 연결 실패.
    expect(cell("lightpanda", "claude")).toBe("off");
    expect(cell("claude.ai Notion", "claude")).toBe("needsAuth");
    expect(cell("achmage", "codex")).toBe("connected");
    const probe = readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { engine: string; args?: string[] }).find((entry) => entry.engine === "claude" && entry.args?.some((arg) => arg.includes("deniedMcpServers")));
    expect(probe?.args).toContain("--no-session-persistence");
    const settings = probe!.args!.find((arg) => arg.startsWith("--settings="))?.slice(11) ?? probe!.args![probe!.args!.indexOf("--settings") + 1]!;
    // Claude keeps a claude.ai connector here (non-strict): every other name it knows is denied, Codex's figma too.
    expect(JSON.parse(settings)).toEqual({ disableAllHooks: true, deniedMcpServers: [{ serverName: "figma" }, { serverName: "lightpanda" }] });
    // Codex's sign-in: the stand-in's callback page opened (as the person's browser would), then 연결됨.
    const start = await connections.connect("codex", "figma");
    expect(start.kind).toBe("url");
    await fetch((start as { url: string }).url);
    expect(await until(() => cell("figma", "codex") === "connected", 15_000)).toBe(true);
  }, 60_000);
});
