import { execFile } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AGY_OWN_TOOLS,
  type AddCommand, type AddResult, type CatalogRoute, type CatalogService, type ConnectStart, type ConnectionCell, type ConnectionEngine,
  type ConnectionRow, type ConnectionsView, type PersonalAnswer, type PersonalPicks, type Provider, type ProviderStatus, type WorkbenchEvent,
} from "@workbench/contracts";
import { redact } from "./channels/redact.ts";
import type { EnginePrefs } from "./engine-prefs.ts";
import { billingVarsIn } from "./engine-env.ts";
import { HttpError } from "./errors.ts";
import { claudeFiles, claudeHookCount, claudeProbeOptions, claudeUserServers, codexServers } from "./personal-tools.ts";
import type { ClaudeMcpRow } from "./providers/claude.ts";
import type { CodexMcpRow } from "./providers/codex.ts";
import type { EngineCli } from "./providers/types.ts";

// 0.6.2 D·F: 설정 › 연결 and the key button — the person's own MCP servers, account connectors and hooks, with their live
// state per engine, one key per row to connect, and 새로 연결 (common services by each engine's official route, a remote
// MCP server by its address). Nothing here loads a server into a conversation: personal-tools.ts decides that from the
// person's choice, which this service only records (engine-prefs.ts) and reads.
//
// When state is read (the Claude probe starts what Claude's conversations would load; Codex's status read contacts the
// servers the person has on):
//   - never on a timer, never for a conversation (so never under a grant or unattended);
//   - only for an engine the person turned on — and Claude once before the question is answered, with every server on
//     this computer denied and its plugins off, so only claude.ai connectors (remote) are contacted (security review M3);
//   - lazily: when the page, the key button or the first-run question asks, on 다시 확인, after a sign-in;
//   - at most once a minute per engine — a request inside the minute runs when the minute is up.

export const CLAUDE_CONNECTORS = "https://claude.ai/customize/connectors";
const MINUTE = 60_000;
const PROVIDERS: Provider[] = ["claude", "codex", "gemini"];

export type Launch = { shell: string; args: string[]; environment: Record<string, string>; label: string };
export type ClaudeSide = {
  status(): ProviderStatus; cli(): EngineCli | null;
  probeMcp(options: { cwd: string; start: { strictMcpConfig?: true; extraArgs?: Record<string, string>; settings: Record<string, unknown> }; timeoutMs?: number }): Promise<ClaudeMcpRow[]>;
  liveMcp(): Promise<ClaudeMcpRow[]>;
  reconnectMcp(name: string): Promise<number>;
};
export type CodexSide = {
  status(): ProviderStatus; cli(): EngineCli | null;
  mcpConfig(): Promise<{ servers: Record<string, unknown>; apps: boolean }>;
  mcpStatus(names?: string[]): Promise<CodexMcpRow[]>;
  mcpLogin(name: string): Promise<{ url: string }>;
  accountApps(): Promise<{ id: string; name: string; installUrl: string | null; enabled: boolean; accessible: boolean }[]>;
  mcpLoginDone: ((name: string, success: boolean, error: string | null) => void) | null;
};
export type GeminiSide = { status(): ProviderStatus; cli(): EngineCli | null; toolsLaunch(args: string[], label: string): Launch | null };
/** An engine's own command line, argv only (never a shell), with a time limit: its exit code and its last lines. */
export type Runner = (cli: EngineCli, args: string[], timeoutMs: number) => Promise<{ code: number | null; output: string }>;

export type ConnectionsOptions = {
  dataDir: string;
  prefs: EnginePrefs;
  publish(event: WorkbenchEvent): void;
  claude(): ClaudeSide | undefined;
  codex(): CodexSide | undefined;
  gemini(): GeminiSide | undefined;
  /** A terminal tab the person sees (SessionManager.setupTerminal). */
  terminal(launch: Launch): { terminalId: string; label: string; exited: Promise<number | null> };
  /** The person's choice for an engine changed: its idle engine processes close (SessionManager.personalToolsChanged). */
  changed(provider: Provider): void;
  run?: Runner;
  env?: NodeJS.ProcessEnv;
  now?(): number;
  /** Tests: the minute between two reads. */
  everyMs?: number;
};

type Read<T> = { rows: T; at: number } | null;
type Gate = { running: Promise<void> | null; startedAt: number; pending: NodeJS.Timeout | null; note: string | null };

/** The services 새로 연결 offers, and agy's plugin for each (antigravity.google/docs/marketplace; Slack and GitHub have none listed). */
const SERVICES: { id: CatalogService["id"]; name: string; claude: string; codex: RegExp; gemini: { slug: string; market: string } | null }[] = [
  { id: "gmail", name: "Gmail", claude: "Gmail", codex: /gmail/i, gemini: { slug: "gmail", market: "antigravity-plugins-official" } },
  { id: "gcalendar", name: "Google 캘린더", claude: "Google Calendar", codex: /google calendar/i, gemini: { slug: "gcalendar", market: "antigravity-plugins-official" } },
  { id: "gdrive", name: "Google Drive", claude: "Google Drive", codex: /google drive/i, gemini: { slug: "gdrive", market: "antigravity-plugins-official" } },
  { id: "dropbox", name: "Dropbox", claude: "Dropbox", codex: /dropbox/i, gemini: { slug: "dropbox", market: "antigravity-plugins-partners" } },
  { id: "notion", name: "Notion", claude: "Notion", codex: /notion/i, gemini: { slug: "notion", market: "antigravity-plugins-partners" } },
  { id: "slack", name: "Slack", claude: "Slack", codex: /slack/i, gemini: null },
  { id: "github", name: "GitHub", claude: "GitHub", codex: /github/i, gemini: null },
];

const ENGINE: Record<Provider, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini" };
const isConnectorName = (name: string) => name.startsWith("claude.ai ");

export class Connections {
  private readonly options: ConnectionsOptions;
  private readonly env: NodeJS.ProcessEnv;
  private readonly run: Runner;
  private readonly every: number;
  private claudeProbe: Read<ClaudeMcpRow[]> = null;
  private claudeLive: Read<ClaudeMcpRow[]> = null;
  private codexConfig: Read<{ servers: Record<string, unknown>; apps: boolean }> = null;
  private codexStatus: Read<CodexMcpRow[]> = null;
  private codexApps: { list: { id: string; name: string; installUrl: string | null; enabled: boolean; accessible: boolean }[] | null; note: string | null } = { list: null, note: null };
  private readonly gates: Record<"claude" | "codex", Gate> = { claude: { running: null, startedAt: 0, pending: null, note: null }, codex: { running: null, startedAt: 0, pending: null, note: null } };
  /** Codex MCP sign-ins waiting for the browser, and how the last one of each server ended. */
  private readonly signIns = new Map<string, { state: "waiting" | "failed"; message: string }>();
  private filesCache: { key: string; servers: ReturnType<typeof claudeUserServers>; hooks: number } | null = null;
  private closed = false;

  constructor(options: ConnectionsOptions) {
    this.options = options;
    this.env = options.env ?? process.env;
    this.run = options.run ?? runEngine;
    this.every = options.everyMs ?? MINUTE;
  }

  private now() { return this.options.now?.() ?? Date.now(); }
  private changedNow() { this.options.publish({ type: "connections.changed" }); }

  /** Codex tells when an MCP sign-in ends: its state is read again for that server only. */
  attach() {
    const codex = this.options.codex();
    if (codex) codex.mcpLoginDone = (name, success, error) => {
      if (success) this.signIns.delete(`codex:${name}`);
      else this.signIns.set(`codex:${name}`, { state: "failed", message: error ? oneLine(error) : "로그인하지 못했습니다." });
      this.changedNow();
      if (success) void this.readCodexServer(name);
    };
  }

  close() {
    this.closed = true;
    for (const gate of Object.values(this.gates)) if (gate.pending) clearTimeout(gate.pending);
  }

  // ── What is configured (files, Codex's config) ─────────────────────────────────────────────────

  private claudeConfigured() {
    const files = claudeFiles(this.env);
    const stamp = (file: string) => { try { const info = statSync(file); return `${info.mtimeMs}:${info.size}`; } catch { return "-"; } };
    const key = `${files.global}|${stamp(files.global)}|${files.settings}|${stamp(files.settings)}`;
    if (this.filesCache?.key !== key) this.filesCache = { key, servers: claudeUserServers(this.env), hooks: claudeHookCount(this.env) };
    return this.filesCache;
  }

  private engineOf(provider: Provider) {
    const side = provider === "claude" ? this.options.claude() : provider === "codex" ? this.options.codex() : this.options.gemini();
    const status = side?.status();
    return { side, installed: Boolean(status?.installed), loggedIn: status?.loggedIn ?? null };
  }

  /**
   * May Workbench read this engine's server state now? Only for an engine the person turned on (however: 예, 고르기, one
   * switch, an added server) — and Claude before the question is answered, so it can name the person's account
   * connectors (that probe starts nothing on this computer: `claudeProbeOptions`).
   */
  private mayRead(provider: "claude" | "codex") {
    const { installed, loggedIn } = this.engineOf(provider);
    if (!installed || loggedIn === false) return false;
    const choice = this.options.prefs.personal();
    return choice.engines[provider].on || (provider === "claude" && choice.answer === null);
  }

  // ── Reading state, at most once a minute per engine ───────────────────────────────────────────────

  /**
   * The page, the key button or the question opened (`open`: only when what is known is older than a minute), or the
   * person pressed 다시 확인 (`check`). Codex's config (names only, no server contacted) is read whenever it is missing.
   */
  touch(reason: "open" | "check") {
    if (this.closed) return;
    const now = this.now();
    if (this.engineOf("codex").installed && (!this.codexConfig || reason === "check" || now - this.codexConfig.at >= this.every)) void this.readCodexConfig();
    for (const engine of ["claude", "codex"] as const) {
      if (!this.mayRead(engine)) continue;
      const last = engine === "claude" ? this.claudeProbe : this.codexStatus;
      if (reason === "open" && last && now - last.at < this.every) continue;
      this.request(engine);
    }
  }

  private request(engine: "claude" | "codex") {
    const gate = this.gates[engine];
    if (gate.running || gate.pending || this.closed || !this.mayRead(engine)) return;
    const wait = gate.startedAt + this.every - this.now();
    if (wait > 0) {
      gate.pending = setTimeout(() => { gate.pending = null; if (this.mayRead(engine)) this.request(engine); }, wait);
      gate.pending.unref?.();
      this.changedNow();
      return;
    }
    gate.startedAt = this.now();
    gate.running = (engine === "claude" ? this.readClaude() : this.readCodex()).finally(() => { gate.running = null; this.changedNow(); });
    this.changedNow();
  }

  private async readClaude() {
    const claude = this.options.claude();
    if (!claude) return;
    const gate = this.gates.claude;
    const choice = this.options.prefs.personalFor("claude");
    const cwd = join(this.options.dataDir, "connections-probe");
    mkdirSync(cwd, { recursive: true });
    // Names a probe saw before: plugin servers are in no file, so they are denied by the name the last probe gave them.
    const known = [...(this.claudeProbe?.rows ?? []).map((row) => row.name), ...this.options.prefs.personal().known];
    try {
      const start = claudeProbeOptions(choice, { cwd, known, env: this.env });
      const [probe, live] = await Promise.all([claude.probeMcp({ cwd, start }), claude.liveMcp().catch(() => [])]);
      this.claudeProbe = { rows: probe, at: this.now() };
      this.claudeLive = { rows: live, at: this.now() };
      gate.note = null;
      // A kept list ("only these"): a name seen for the first time is recorded as off, so Claude's deny list (with a
      // claude.ai connector kept, Claude starts non-strict) names it from the next conversation on (security review M1).
      const now = this.options.prefs.personalFor("claude");
      if (now.on && now.only) this.options.prefs.addOff("claude", [...probe, ...live].map((row) => row.name));
    } catch (error) {
      gate.note = `Claude 상태를 읽지 못했습니다: ${oneLine(error)}`;
    }
  }

  private async readCodexConfig() {
    const codex = this.options.codex();
    if (!codex) return;
    try {
      const config = await codex.mcpConfig();
      this.codexConfig = { rows: config, at: this.now() };
      await this.readCodexApps(config.apps);
    } catch (error) {
      this.gates.codex.note = `Codex 설정을 읽지 못했습니다: ${oneLine(error)}`;
    }
    this.changedNow();
  }

  private async readCodexApps(on: boolean) {
    const codex = this.options.codex();
    if (!on || !codex) { this.codexApps = { list: null, note: codex ? "Codex 계정 커넥터는 Codex 설정에서 꺼져 있습니다." : null }; return; }
    try { this.codexApps = { list: await codex.accountApps(), note: null }; }
    catch { this.codexApps = { list: null, note: "Codex 계정 커넥터 목록을 읽지 못했습니다." }; }
  }

  private async readCodex() {
    const codex = this.options.codex();
    if (!codex) return;
    const gate = this.gates.codex;
    try {
      if (!this.codexConfig) await this.readCodexConfig();
      const choice = this.options.prefs.personalFor("codex");
      const configured = codexServers(this.codexConfig?.rows.servers ?? {}, this.env).filter((server) => server.enabled).map((server) => server.name);
      const wanted = configured.filter((name) => !choice.off.includes(name) && (choice.only ? choice.only.includes(name) : true));
      // Only the servers the person has on are contacted (one by one when some are off).
      const rows = !wanted.length ? [] : wanted.length === configured.length ? await codex.mcpStatus() : await codex.mcpStatus(wanted);
      this.codexStatus = { rows, at: this.now() };
      gate.note = null;
    } catch (error) {
      gate.note = `Codex 상태를 읽지 못했습니다: ${oneLine(error)}`;
    }
  }

  /** After a sign-in: that one server, now (a direct answer to the person's sign-in, not a sweep). */
  private async readCodexServer(name: string) {
    const codex = this.options.codex();
    if (!codex) return;
    try {
      const rows = await codex.mcpStatus([name]);
      const others = (this.codexStatus?.rows ?? []).filter((row) => row.name !== name);
      this.codexStatus = { rows: [...others, ...rows], at: this.codexStatus?.at ?? this.now() };
    } catch { /* The next read says it. */ }
    this.changedNow();
  }

  // ── The view ──────────────────────────────────────────────────────────────────────────────────────

  view(): ConnectionsView {
    const prefs = this.options.prefs;
    const choice = prefs.personal();
    const engines = Object.fromEntries(PROVIDERS.map((provider) => [provider, this.engineOf(provider)])) as Record<Provider, ReturnType<Connections["engineOf"]>>;
    const files = engines.claude.installed ? this.claudeConfigured() : { servers: [], hooks: 0 };
    const codexConfigured = engines.codex.installed ? codexServers(this.codexConfig?.rows.servers ?? {}, this.env) : [];
    const claudeRows = new Map<string, ClaudeMcpRow>();
    for (const row of this.claudeProbe?.rows ?? []) claudeRows.set(row.name, row);
    for (const row of this.claudeLive?.rows ?? []) claudeRows.set(row.name, row);
    const codexRows = new Map((this.codexStatus?.rows ?? []).map((row) => [row.name, row] as const));
    const stdio = new Map<string, true>();
    for (const server of files.servers) if (server.stdio) stdio.set(server.name, true);
    for (const server of codexConfigured) if (server.stdio && server.enabled) stdio.set(server.name, true);

    const names = new Set<string>();
    for (const server of files.servers) names.add(server.name);
    for (const row of claudeRows.values()) names.add(row.name);
    if (engines.claude.installed) for (const name of choice.engines.claude.off) names.add(name);
    for (const server of codexConfigured) names.add(server.name);
    const transport = (name: string) => files.servers.find((server) => server.name === name)?.transport ?? claudeRows.get(name)?.transport ?? codexConfigured.find((server) => server.name === name)?.transport ?? null;
    const connector = (name: string) => isConnectorName(name) || claudeRows.get(name)?.source === "claudeai" || claudeRows.get(name)?.transport === "connector";

    const offReason = (provider: Provider) => choice.engines[provider].on ? "꺼 두었습니다." : choice.answer === null ? "Workbench 대화에서 쓸지 아직 정하지 않았습니다." : "Workbench 대화에서 쓰지 않습니다.";
    // On for an engine in Workbench: the engine is on, the name is not switched off, and an "only these" list has it.
    const loads = (provider: Provider, name: string) => {
      const engine = choice.engines[provider];
      return engine.on && !engine.off.includes(name) && (engine.only ? engine.only.includes(name) : true);
    };
    // Claude names it no more (a probe denies what is off): still shown, off, so it can be switched on again.
    const remembered = (name: string) => choice.engines.claude.off.includes(name);
    const claudeCell = (name: string, configured: boolean): ConnectionCell | null => {
      const row = claudeRows.get(name);
      if (!engines.claude.installed || (!configured && !row)) return null;
      const on = loads("claude", name);
      const at = this.claudeLive?.at ?? this.claudeProbe?.at ?? null;
      const source = row?.source ?? (files.servers.some((server) => server.name === name) ? "user" : isConnectorName(name) ? "claudeai" : name.startsWith("plugin:") ? "plugin" : null);
      if (!on) return { state: "off", reason: offReason("claude"), on, source, at: null };
      if (!row) return this.gates.claude.running || this.gates.claude.pending || !this.claudeProbe ? { state: this.gates.claude.note ? "unknown" : "checking", reason: this.gates.claude.note, on, source, at: null } : { state: "unknown", reason: "Claude Code가 이 서버를 알려 주지 않았습니다.", on, source, at };
      if (row.status === "connected") return { state: "connected", reason: null, on, source, at };
      if (row.status === "needs-auth") return { state: "needsAuth", reason: null, on, source, at };
      if (row.status === "failed") return { state: "failed", reason: row.error ? oneLine(row.error) : null, on, source, at };
      if (row.status === "disabled") return { state: "off", reason: "Claude 설정에서 꺼져 있습니다.", on, source, at };
      return { state: "checking", reason: null, on, source, at };
    };
    const codexCell = (name: string): ConnectionCell | null => {
      const configured = codexConfigured.find((server) => server.name === name);
      if (!configured) return null;
      const on = loads("codex", name);
      const at = this.codexStatus?.at ?? null;
      const signIn = this.signIns.get(`codex:${name}`);
      if (!on) return { state: "off", reason: offReason("codex"), on, source: "config", at: null };
      if (!configured.enabled) return { state: "off", reason: "Codex 설정에서 꺼져 있습니다.", on, source: "config", at: null };
      if (signIn?.state === "waiting") return { state: "checking", reason: signIn.message, on, source: "config", at };
      const row = codexRows.get(name);
      if (!row) {
        if (this.gates.codex.note) return { state: "unknown", reason: this.gates.codex.note, on, source: "config", at: null };
        // Read already, and Codex did not name it: say so rather than "확인 중" for good.
        if (this.codexStatus && !this.gates.codex.running && !this.gates.codex.pending) return { state: "unknown", reason: "Codex가 이 서버를 알려 주지 않았습니다.", on, source: "config", at };
        return { state: "checking", reason: null, on, source: "config", at: null };
      }
      const failed = signIn?.state === "failed" ? signIn.message : null;
      const state = codexState(row);
      return { state, reason: state === "failed" ? (row.toolsError ? oneLine(row.toolsError) : null) : failed, on, source: "config", at };
    };
    const geminiCell = (name: string): ConnectionCell | null => {
      if (!engines.gemini.installed || !stdio.has(name)) return null;
      const on = loads("gemini", name);
      return on ? { state: "supplied", reason: "agy에게 넘깁니다. 연결 상태는 agy만 압니다.", on, source: null, at: null } : { state: "off", reason: offReason("gemini"), on, source: null, at: null };
    };

    const fresh = (name: string) => choice.answer === "pick" && !choice.known.includes(name);
    const rows: ConnectionRow[] = [...names].sort((a, b) => a.localeCompare(b)).map((name) => connector(name)
      ? { name, kind: "connector" as const, transport: "connector", claude: claudeCell(name, remembered(name)), codex: null, gemini: null, fresh: fresh(name) }
      : { name, kind: "server" as const, transport: transport(name), claude: claudeCell(name, files.servers.some((server) => server.name === name) || remembered(name)), codex: codexCell(name), gemini: geminiCell(name), fresh: fresh(name) });

    const found = {
      servers: rows.filter((row) => row.kind === "server").map((row) => row.name),
      connectors: rows.filter((row) => row.kind === "connector").length,
      hooks: files.hooks,
    };
    const anyOn = PROVIDERS.some((provider) => choice.engines[provider].on);
    const engineView = (provider: Provider): ConnectionEngine => {
      const gate = provider === "gemini" ? null : this.gates[provider];
      const read = provider === "claude" ? this.claudeProbe : provider === "codex" ? this.codexStatus : null;
      const { installed, loggedIn } = engines[provider];
      const note = !installed ? `${ENGINE[provider]}${provider === "gemini" ? "(agy)" : ""}가 이 컴퓨터에 없습니다.`
        : loggedIn === false ? `${ENGINE[provider]}에 로그인하면 상태를 읽습니다.`
        : provider === "gemini" ? "agy가 쓰는 서버의 연결 상태는 agy만 압니다." : gate?.note ?? null;
      return { installed, loggedIn, hooks: provider === "claude" ? files.hooks : 0, checking: Boolean(gate?.running || gate?.pending), checkedAt: read?.at ?? null, note };
    };
    return {
      choice,
      ask: choice.answer === null && !anyOn && (found.servers.length > 0 || found.connectors > 0 || found.hooks > 0),
      found,
      engines: { claude: engineView("claude"), codex: engineView("codex"), gemini: engineView("gemini") },
      rows,
      codexApps: engines.codex.installed ? this.codexApps.list : null,
      codexAppsNote: engines.codex.installed ? this.codexApps.note : null,
    };
  }

  /** Every name the screen shows for an engine (what a 고르기 list or a lone switch leaves off). */
  private namesFor(view: ConnectionsView, provider: Provider) {
    return view.rows.filter((row) => row[provider]).map((row) => row.name);
  }

  // ── Choices ──────────────────────────────────────────────────────────────────────────────────────

  /** The whole list, Codex's config included (read first when it is missing), for a choice that names what is off. */
  private async fullView() {
    if (!this.codexConfig && this.engineOf("codex").installed) await this.readCodexConfig();
    return this.view();
  }

  async answer(answer: PersonalAnswer, picks: PersonalPicks = {}) {
    const view = await this.fullView();
    const names = Object.fromEntries(PROVIDERS.map((provider) => [provider, this.namesFor(view, provider)])) as Record<Provider, string[]>;
    this.options.prefs.answerPersonal(answer, names, picks);
    for (const provider of PROVIDERS) this.options.changed(provider);
    if (answer !== "later") this.touch("open");
    this.changedNow();
    return this.view();
  }

  /** One server on or off for one engine (a name the screen shows for it). */
  async setServer(provider: Provider, name: string, on: boolean) {
    const view = await this.fullView();
    if (!view.rows.some((row) => row.name === name && row[provider])) throw new HttpError(404, "connection_missing", "그 서버를 찾지 못했습니다.");
    this.options.prefs.setServer(provider, name, on, this.namesFor(view, provider));
    this.options.changed(provider);
    if (on) this.touch("open");
    this.changedNow();
    return this.view();
  }

  /** An engine on or off as a whole (0.5.3's switch), or its hooks. */
  async setEngine(provider: Provider, on: boolean, hooks?: boolean) {
    if (hooks !== undefined) this.options.prefs.setHooks(provider, hooks);
    else this.options.prefs.setPersonalTools(provider, on);
    this.options.prefs.noteKnown(this.namesFor(await this.fullView(), provider));
    this.options.changed(provider);
    if (on || hooks) this.touch("open");
    this.changedNow();
    return this.view();
  }

  // ── Connect (D, E1): one key per row, explicit — the gateway never opens a browser itself ──────────────

  async connect(provider: Provider, name: string): Promise<ConnectStart> {
    // agy keeps its own servers where Workbench cannot see them: its sign-in is agy's own /mcp, whatever the name.
    const row = provider === "gemini" ? null : this.view().rows.find((entry) => entry.name === name && entry[provider]);
    if (provider !== "gemini" && !row) throw new HttpError(404, "connection_missing", "그 서버를 찾지 못했습니다.");
    if (provider === "claude" && row) {
      if (row.kind === "connector") return { kind: "url", url: CLAUDE_CONNECTORS, message: "claude.ai에서 연결을 마치고 돌아와 다시 확인을 누르세요." };
      const cli = this.options.claude()?.cli();
      if (!cli) throw new HttpError(409, "claude_missing", "Claude Code를 찾지 못했습니다.");
      const term = this.options.terminal({ shell: cli.command, args: [...cli.args, "mcp", "login", safeName(name)], environment: blankBilling(this.env), label: `${name} 로그인 (Claude)` });
      void term.exited.then(async () => { await this.options.claude()?.reconnectMcp(name).catch(() => 0); this.request("claude"); });
      return { kind: "terminal", terminalId: term.terminalId, label: term.label, message: "터미널에서 Claude Code가 브라우저를 엽니다. 로그인을 마치면 다시 확인합니다." };
    }
    if (provider === "codex") {
      const codex = this.options.codex();
      if (!codex) throw new HttpError(409, "codex_missing", "Codex를 찾지 못했습니다.");
      const { url } = await codex.mcpLogin(name).catch((error: unknown) => { throw new HttpError(409, "codex_login", `Codex가 로그인을 시작하지 못했습니다: ${oneLine(error)}`); });
      if (!webAddress(url)) throw new HttpError(502, "codex_login_url", "Codex가 준 로그인 주소가 올바르지 않습니다.");
      this.signIns.set(`codex:${name}`, { state: "waiting", message: "브라우저에서 로그인을 기다립니다." });
      this.changedNow();
      return { kind: "url", url, message: "브라우저에서 로그인을 마치면 저절로 바뀝니다." };
    }
    const launch = this.options.gemini()?.toolsLaunch([], "Gemini MCP 서버 (agy)");
    if (!launch) throw new HttpError(409, "gemini_missing", "Antigravity CLI(agy)를 찾지 못했습니다.");
    const term = this.options.terminal(launch);
    return { kind: "terminal", terminalId: term.terminalId, label: term.label, message: `터미널에 /mcp 를 입력하면 agy가 쓰는 MCP 서버와 로그인 상태가 나옵니다. Workbench는 agy 자신의 서버 상태를 알 수 없습니다. ${AGY_OWN_TOOLS}` };
  }

  // ── 새로 연결 (F1): common services by each engine's official route ─────────────────────────────────

  catalog(): CatalogService[] {
    const view = this.view();
    const engines = Object.fromEntries(PROVIDERS.map((provider) => [provider, this.engineOf(provider)])) as Record<Provider, ReturnType<Connections["engineOf"]>>;
    return SERVICES.map((service) => {
      const routes: CatalogRoute[] = PROVIDERS.map((provider): CatalogRoute => {
        if (!engines[provider].installed) return { provider, action: null, label: null, command: null, note: `${ENGINE[provider]}${provider === "gemini" ? "(agy)" : ""}가 이 컴퓨터에 없습니다.`, connected: false };
        if (provider === "claude") {
          const connected = view.rows.some((row) => row.kind === "connector" && row.name === `claude.ai ${service.claude}`);
          return { provider, action: "claudePage", label: connected ? "claude.ai에서 관리" : "claude.ai에서 연결", command: null, note: connected ? `claude.ai ${service.claude} 커넥터가 있습니다.` : "claude.ai의 커넥터 화면에서 연결한 뒤 돌아와 다시 확인을 누르세요.", connected };
        }
        if (provider === "gemini") {
          if (!service.gemini) return { provider, action: null, label: null, command: null, note: "agy 공식 플러그인이 없습니다. 서비스가 MCP 주소를 주면 ‘MCP 주소로 추가’로 넣을 수 있습니다.", connected: false };
          return { provider, action: "geminiPlugin", label: "agy 플러그인 설치", command: `agy plugin install ${service.gemini.slug}@${service.gemini.market}`, note: "터미널 탭에서 설치합니다. 로그인은 agy가 안내합니다. 설치하면 팀·전문가·예약 실행을 포함한 모든 Gemini 대화에서 쓰입니다.", connected: false };
        }
        const apps = view.codexApps;
        if (!apps) return { provider, action: null, label: null, command: null, note: view.codexAppsNote ?? "Codex 계정 커넥터 목록이 없습니다.", connected: false };
        const app = apps.find((entry) => service.codex.test(entry.name));
        if (!app) return { provider, action: null, label: null, command: null, note: "Codex 계정 커넥터 목록에 없습니다.", connected: false };
        if (app.enabled && app.accessible) return { provider, action: null, label: null, command: null, note: `Codex에 ${app.name} 커넥터가 있습니다.`, connected: true };
        return app.installUrl && webAddress(app.installUrl) ? { provider, action: "codexApp", label: "Codex에서 연결", command: null, note: "Codex 계정 화면에서 연결합니다.", connected: false } : { provider, action: null, label: null, command: null, note: "Codex가 연결 주소를 주지 않았습니다.", connected: false };
      });
      return { id: service.id, name: service.name, routes };
    });
  }

  /** A catalog key: the page to open (the screen opens it on the click), or agy's plugin install in a terminal tab. */
  catalogStart(id: string, provider: Provider): ConnectStart {
    const service = SERVICES.find((entry) => entry.id === id);
    const route = this.catalog().find((entry) => entry.id === id)?.routes.find((entry) => entry.provider === provider);
    if (!service || !route?.action) throw new HttpError(404, "catalog_route", "이 엔진으로 연결할 길이 없습니다.");
    if (route.action === "claudePage") return { kind: "url", url: CLAUDE_CONNECTORS, message: `claude.ai에서 ${service.claude}을(를) 연결한 뒤 돌아와 다시 확인을 누르세요.` };
    if (route.action === "codexApp") {
      const app = this.view().codexApps?.find((entry) => service.codex.test(entry.name));
      if (!app?.installUrl || !webAddress(app.installUrl)) throw new HttpError(404, "catalog_route", "Codex가 연결 주소를 주지 않았습니다.");
      return { kind: "url", url: app.installUrl, message: "브라우저에서 연결을 마치고 돌아와 다시 확인을 누르세요." };
    }
    const plugin = service.gemini!;
    const launch = this.options.gemini()?.toolsLaunch(["plugin", "install", `${plugin.slug}@${plugin.market}`], `${service.name} 플러그인 (agy)`);
    if (!launch) throw new HttpError(409, "gemini_missing", "Antigravity CLI(agy)를 찾지 못했습니다.");
    const term = this.options.terminal(launch);
    return { kind: "terminal", terminalId: term.terminalId, label: term.label, message: `터미널에서 agy가 플러그인을 설치합니다. 로그인이 필요하면 agy가 안내합니다. ${AGY_OWN_TOOLS}` };
  }

  // ── 새로 연결 (F2): a remote MCP server by its address, through each engine's own CLI ─────────────────

  addCommands(name: unknown, url: unknown, engines: unknown): AddCommand[] {
    const server = checkAddName(name);
    const address = checkAddUrl(url);
    const chosen = checkEngines(engines);
    return chosen.map((provider) => {
      if (!this.engineOf(provider).installed) throw new HttpError(409, "engine_missing", `${ENGINE[provider]}가 이 컴퓨터에 없습니다.`);
      const args = addArgs(provider, server, address);
      return { provider, command: [provider === "gemini" ? "agy" : provider, ...args].map(shown).join(" "), visible: provider === "codex" };
    });
  }

  /**
   * Adds it with each chosen engine's own command (never by editing a config file): Claude and Gemini run their command
   * here and say how it went; Codex's runs in a terminal tab the person sees, because Codex signs in to the server right
   * there when it can. The server is then switched on for Claude or Codex — only it, whatever the first-run answer was.
   * agy keeps it in its own config and uses it in every Gemini conversation (said so); Workbench's pass-through of the
   * person's stdio servers to agy is not touched (security review M1).
   */
  async add(name: unknown, url: unknown, engines: unknown): Promise<AddResult[]> {
    const commands = this.addCommands(name, url, engines);
    const server = checkAddName(name), address = checkAddUrl(url);
    const results: AddResult[] = [];
    for (const { provider } of commands) {
      const args = addArgs(provider, server, address);
      if (provider === "codex") {
        const cli = this.options.codex()?.cli();
        if (!cli) { results.push({ provider, ok: false, message: "Codex를 찾지 못했습니다.", terminal: null, canSignIn: false }); continue; }
        const term = this.options.terminal({ shell: cli.command, args: [...cli.args, ...args], environment: blankBilling(this.env), label: `${server} 추가 (Codex)` });
        void term.exited.then(async (code) => {
          if (code !== 0) return;
          await this.readCodexConfig();
          await this.switchOn("codex", server);
          void this.readCodexServer(server);
        });
        results.push({ provider, ok: true, message: "터미널 탭에서 Codex가 추가합니다. 로그인이 필요한 서버면 Codex가 바로 브라우저를 엽니다.", terminal: { terminalId: term.terminalId, label: term.label }, canSignIn: true });
        continue;
      }
      const cli = provider === "claude" ? this.options.claude()?.cli() : this.options.gemini()?.cli();
      if (!cli) { results.push({ provider, ok: false, message: `${ENGINE[provider]}를 찾지 못했습니다.`, terminal: null, canSignIn: false }); continue; }
      const done = await this.run(cli, args, 60_000).catch((error: unknown) => ({ code: null, output: oneLine(error) }));
      if (done.code !== 0) { results.push({ provider, ok: false, message: `${ENGINE[provider]}가 추가하지 못했습니다${done.output ? `: ${redact(done.output)}` : "."}`, terminal: null, canSignIn: false }); continue; }
      if (provider === "gemini") { results.push({ provider, ok: true, message: `Gemini(agy)에 추가했습니다. ${AGY_OWN_TOOLS}`, terminal: null, canSignIn: true }); continue; }
      await this.switchOn(provider, server);
      results.push({ provider, ok: true, message: `${ENGINE[provider]}에 추가했습니다.`, terminal: null, canSignIn: true });
    }
    this.changedNow();
    return results;
  }

  /** A server the person just added is on for that engine (also after 고르기 or 나중에: only this one turns on). */
  private async switchOn(provider: "claude" | "codex", name: string) {
    const view = await this.fullView();
    this.options.prefs.setServer(provider, name, true, this.namesFor(view, provider));
    this.options.changed(provider);
    this.request(provider);
    this.changedNow();
  }
}

// ── Commands and checks (exported for tests) ───────────────────────────────────────────────────────

/** A server name every engine's CLI takes as one word, never read as a flag. */
export const ADD_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
const SECRET_PARAM = /(?:key|token|secret|password|passwd|auth|credential|signature|sig)/i;

export function checkAddName(value: unknown): string {
  if (typeof value !== "string" || !ADD_NAME.test(value)) throw new HttpError(400, "add_name", "이름은 영문, 숫자, -, _ 로 64자까지 쓰고 -로 시작하지 않습니다.");
  return value;
}

/** An https address of a remote MCP server, with nothing secret in it (a sign-in comes after, through the engine). */
export function checkAddUrl(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "add_url", "주소를 넣어 주세요.");
  const text = value.trim();
  if (!text || text.length > 2048 || /[\s\u0000-\u001f\u007f"'<>`\\]/.test(text)) throw new HttpError(400, "add_url", "주소를 확인해 주세요.");
  let url: URL;
  try { url = new URL(text); } catch { throw new HttpError(400, "add_url", "주소를 확인해 주세요."); }
  if (url.protocol !== "https:") throw new HttpError(400, "add_url", "https:// 로 시작하는 주소만 넣을 수 있습니다.");
  if (url.username || url.password) throw new HttpError(400, "add_url", "주소에 아이디나 암호를 넣지 마세요. 로그인은 추가한 뒤 따로 합니다.");
  if ([...url.searchParams.keys()].some((key) => SECRET_PARAM.test(key)) || url.hash) throw new HttpError(400, "add_url", "주소에 키나 토큰을 넣지 마세요. 로그인은 추가한 뒤 따로 합니다.");
  return url.href;
}

function checkEngines(value: unknown): Provider[] {
  const list = Array.isArray(value) ? [...new Set(value)] : [];
  if (!list.length || list.some((entry) => entry !== "claude" && entry !== "codex" && entry !== "gemini")) throw new HttpError(400, "add_engines", "넣을 엔진을 하나 이상 골라 주세요.");
  return PROVIDERS.filter((provider) => list.includes(provider));
}

/** Each engine's own words for "add this remote server" (checked against `claude mcp add --help`, `codex mcp add --help`, antigravity.google/docs/mcp). */
export function addArgs(provider: Provider, name: string, url: string): string[] {
  if (provider === "claude") return ["mcp", "add", "--transport", "http", "--scope", "user", name, url];
  if (provider === "codex") return ["mcp", "add", name, "--url", url];
  return ["mcp", "add", "--type", "http", name, url];
}

/** An argument as the person would type it (shown only; the commands run with argv, never through a shell). */
function shown(arg: string) { return /^[A-Za-z0-9_./:@%+=,?&#~-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`; }

/** A name passed to `claude mcp login`: one argument, never a flag. */
function safeName(name: string) {
  if (!name || name.startsWith("-") || /[\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, "connection_name", "이 이름으로는 로그인을 시작할 수 없습니다.");
  return name;
}

/** The terminal tab inherits the gateway's environment: the variables that would bill per use are blanked, as engines run. */
function blankBilling(env: NodeJS.ProcessEnv) { return Object.fromEntries(billingVarsIn(env).map((name) => [name, ""])); }

function webAddress(value: string) {
  try { const url = new URL(value); return (url.protocol === "https:" || url.protocol === "http:") && !/[\s"'<>`]/.test(value); } catch { return false; }
}

function codexState(row: CodexMcpRow): ConnectionCell["state"] {
  if (row.runtime === "connected") return "connected";
  if (row.runtime === "authenticationRequired" || row.auth === "notLoggedIn") return "needsAuth";
  if (row.runtime === "failed" || row.runtime === "cancelled" || row.toolsError) return "failed";
  if (row.runtime === "disabled") return "off";
  if (row.tools > 0) return "connected";
  return row.runtime === "starting" || row.runtime === "notStarted" ? "checking" : "unknown";
}

const oneLine = (error: unknown) => redact(String(error instanceof Error ? error.message : error).split("\n")[0]!.slice(0, 300));

/** The default runner: the engine's CLI with argv, its own environment, a time limit; the last lines of its output, secrets blanked. */
const runEngine: Runner = (cli, args, timeoutMs) => new Promise((resolve) => {
  execFile(cli.command, [...cli.args, ...args], { env: cli.env, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
    const output = redact(`${stdout ?? ""}\n${stderr ?? ""}`).split("\n").map((line) => line.trim()).filter(Boolean).slice(-2).join(" ").slice(0, 300);
    resolve({ code: error ? (typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 1) : 0, output });
  });
});
