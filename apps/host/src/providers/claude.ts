import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  forkSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  query,
  type CanUseTool,
  type EffortLevel,
  type ModelInfo,
  type PermissionMode,
  type PermissionResult,
  type Query,
  type SDKControlInterruptResponse,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type { AccessMode, ApprovalDecision, PolicyDecision, EngineCommand, ModelOption, ProviderStatus, Session, UsageWindow, Work, NativeTaskControl, NativeTaskIdentity } from "@workbench/contracts";
import { ClaudeTranscriptMapper, describeTool, type MapperOutput } from "@workbench/provider-claude";
import { launchEnv, resolveClaude, sdkBundledBinary, type ResolvedBinary } from "../binaries.ts";
import { billingVarsIn } from "../engine-env.ts";
import { parseClaudeAuthStatus } from "../engine-login.ts";
import { isWebAddress } from "../open-url.ts";
import { emptyStatus, type AdapterSink, type AttachedFile, type ClaudeLaunch, type EngineCli, type LoginStart, type NativeConversation, type PolicyHook, type ProviderAdapter } from "./types.ts";
import { claudeRequest } from "../bots/policy-request.ts";
import { claudeHistory, isRequest } from "../imports.ts";
import { isImage, mentionFiles } from "../attachments.ts";
import type { BrowserEngineHooks } from "../browse.ts";
import { MODEL_CACHE_TTL, modelCacheKey, readModelCache } from "./model-cache.ts";
import { ClaudeChildren } from "./claude-children.ts";
import { engineScope, spawnEngine } from "../resources/engine-scope.ts";
import { claudeKeptServers, claudeLocalNames, claudeStrictKept, claudeToolOptions, engineChoice, narrows, planKey, toolPlan, writeKeptConfig, type ToolPlan } from "../personal-tools.ts";
import { claudeServerOf, isClaudeAuthTool, needsSignIn, signInCard } from "../sign-in-card.ts";

const run = promisify(execFile);

/** Async iterable fed by `send`; keeps one Claude Code process per active session. */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private readonly items: SDKUserMessage[] = [];
  private waiting: ((result: IteratorResult<SDKUserMessage>) => void) | null = null;
  private closed = false;

  push(message: SDKUserMessage) {
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve({ value: message, done: false });
    } else {
      this.items.push(message);
    }
  }

  close() {
    this.closed = true;
    this.waiting?.({ value: undefined, done: true });
    this.waiting = null;
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item) {
          return Promise.resolve({ value: item, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => {
          this.waiting = resolve;
        });
      },
    };
  }
}

type PendingApproval = {
  recheck?: () => boolean;
  agentId?: string;
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
  resolve: (result: PermissionResult) => void;
  item: { kind: "approval"; id: string; title: string; detail: string | null; reason: string | null; decision: null; at: number };
};

type Runtime = {
  sessionId: string;
  /** The access Claude Code was last told to use (its permission mode). */
  access: AccessMode;
  /** The running turn compacts the conversation on request (not a reply). */
  compacting: boolean;
  /** Model and effort the running Claude Code process was last told to use. */
  model: string | null;
  effort: string | null;
  /** Model Claude Code last reported answering with, and the effort when it names one (its init frame). */
  engineModel: string | null;
  engineEffort: string | null;
  /** Started with the agent browser's instructions in its system prompt. */
  browser: string | null;
  input: InputQueue;
  query: Query;
  mcp?: import("@workbench/contracts").TeamMcpServer[];
  mapper: ClaudeTranscriptMapper;
  children: ClaudeChildren;
  turnKey: string;
  /** The request the running turn answers (null for a turn nobody here sent, or a compaction). */
  requestId: string | null;
  /** Requests steered into the running turn, in order (each may become the next turn). */
  steered: { turnKey: string; uuid: string }[];
  turnActive: boolean;
  interrupting: boolean;
  approvals: Map<string, PendingApproval>;
  idleTimer: NodeJS.Timeout | null;
  /** When it last went idle (its idle timer counts from here). */
  idleSince: number;
  /** In Claude Code's plan mode ("계획 먼저") until the plan is approved. */
  planning: boolean;
  /** Started with the person's own MCP servers and hooks (never under a grant, B2). */
  personal: boolean;
  /** 0.6.2 C: the whole plan it was started with (servers switched off, hooks) and its key (`planKey`). */
  tools: string;
  plan: ToolPlan;
  /** 0.6.2 M1: the file its kept servers were handed over in (a strict start), removed when the process ends. */
  keptFile?: string | null;
  /** 0.6.2 E1: MCP tool calls waiting for their result (tool use id → server), to tell a failed sign-in. */
  mcpCalls?: Map<string, string>;
};

/** What each access means to Claude Code. */
const PERMISSION_MODE: Record<AccessMode, PermissionMode> = { ask: "default", auto: "acceptEdits", full: "bypassPermissions" };

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** Whether an access lets a tool through without asking (as Claude Code's mode would). */
function allows(access: AccessMode, toolName: string) {
  return access === "full" || (access === "auto" && EDIT_TOOLS.has(toolName));
}

/** The access the user's own Claude Code settings give (permissions.defaultMode). */
export function configuredAccess(settingsJson: string | null): AccessMode | null {
  try {
    const mode = (JSON.parse(settingsJson ?? "") as { permissions?: { defaultMode?: unknown } }).permissions?.defaultMode;
    if (mode === "bypassPermissions") return "full";
    if (mode === "acceptEdits" || mode === "auto") return "auto";
    if (mode === "default" || mode === "plan" || mode === "dontAsk") return "ask";
  } catch {
    // No settings file, or not JSON.
  }
  return null;
}

function readSettings(): string | null {
  try {
    return readFileSync(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json"), "utf8");
  } catch {
    return null;
  }
}

/** Plan limits as `usage` (get_usage) reports them: utilization 0–100, reset as an ISO time. */
/** "fable" → "Fable", "sonnet_4" → "Sonnet 4": a model named in a plan key, as a person reads it. */
const modelWords = (key: string) => key.split("_").filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1)).join(" ");

/**
 * A plan key as a label (atlas-look, the owner: every limit the engine reports, Fable too). The rule is
 * general, so a model the plan starts reporting tomorrow is not dropped: five_hour → 5시간, seven_day →
 * 주간, seven_day_<model> → 주간 <Model>, five_hour_<model> → 5시간 <Model>; any other key with a numeric
 * utilization keeps its own words. No middle dots.
 */
export function planLabel(key: string): string {
  if (key === "five_hour") return "5시간";
  if (key === "seven_day") return "주간";
  if (key.startsWith("five_hour_")) return `5시간 ${modelWords(key.slice(10))}`;
  if (key.startsWith("seven_day_")) return `주간 ${modelWords(key.slice(10))}`;
  return modelWords(key);
}

/** 5시간, 주간, then the per-model weekly ones (Fable first), then the rest; names in code-point order within a rank. */
function planRank(key: string): number {
  if (key === "five_hour") return 0;
  if (key === "seven_day") return 1;
  if (key === "seven_day_fable") return 2;
  if (key.startsWith("seven_day_")) return 3;
  if (key.startsWith("five_hour_")) return 4;
  return 5;
}

export function usageFromPlan(limits: unknown): UsageWindow[] {
  const windows = (limits && typeof limits === "object" ? limits : {}) as Record<string, { utilization?: unknown; resets_at?: unknown } | null | undefined>;
  return Object.keys(windows)
    .filter((key) => { const window = windows[key]; return Boolean(window) && typeof window === "object" && typeof window!.utilization === "number"; })
    .sort((a, b) => planRank(a) - planRank(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map((key) => {
      const window = windows[key]!;
      const resets = typeof window.resets_at === "string" ? Date.parse(window.resets_at) : NaN;
      return { label: planLabel(key), usedPercent: Math.round((window.utilization as number) * 10) / 10, resetsAt: Number.isFinite(resets) ? resets : null };
    });
}

export function modelsFromInfo(models: ModelInfo[]): ModelOption[] {
  const hasDefault = models.some((model) => model.value === "default");
  return models.map((model, index) => ({
    id: model.value,
    label: model.displayName || model.value,
    description: model.description || null,
    resolvedModel: model.resolvedModel ?? null,
    efforts: model.supportedEffortLevels ?? [],
    defaultEffort: null,
    isDefault: hasDefault ? model.value === "default" : index === 0,
  }));
}

/** How long an idle engine of a conversation that is not on screen stays (A11); on screen it is `idleMs`. */
export const OFF_SCREEN_IDLE_MS = 150_000;

export class ClaudeAdapter implements ProviderAdapter {
  readonly provider = "claude" as const;
  private current: ProviderStatus = emptyStatus("claude");
  private binary: ResolvedBinary | null = null;
  private readonly runtimes = new Map<string, Runtime>();
  private readonly sink: AdapterSink;
  private readonly idleMs: number;
  /** An idle engine of a conversation not on screen is closed after this (A11). */
  private readonly offScreenIdleMs: number;
  /**
   * The person's own tools for Claude (0.6.2 C, engine-prefs.ts): off by default in the public build (owner,
   * 2026-11-16); a boolean is 0.5.3's switch (tests).
   */
  private readonly personalTools: () => boolean | import("@workbench/contracts").PersonalEngineChoice;
  /** The conversations some window shows now (the window says, `shownChanged`). */
  private shown: ReadonlySet<string> = new Set();
  private readonly usage = new Map<string, UsageWindow>();
  private initializing: Promise<void> | null = null;
  /** The app is closing: processes it closes do not end their turns here (the next start does). */
  private closing = false;

  private readonly modelCache: string | null;
  private modelScope: string | null = null;
  private modelsLoadedAt = 0;
  private modelsLoading: Promise<void> | null = null;
  private readonly browser: BrowserEngineHooks | null;

  private readonly attachmentsDir: string | null;

  private readonly launch: ClaudeLaunch | null;

  /** The approval broker (0.5.7 B2); absent (tests): exactly 0.5.6. */
  private readonly policy: PolicyHook | null;

  constructor(
    sink: AdapterSink,
    options?: { idleMs?: number; offScreenIdleMs?: number; modelCacheFile?: string; attachmentsDir?: string; browser?: BrowserEngineHooks | null; launch?: ClaudeLaunch; personalTools?: () => boolean | import("@workbench/contracts").PersonalEngineChoice; policy?: PolicyHook | null; mcpConfigDir?: string },
  ) {
    this.sink = sink;
    this.personalTools = options?.personalTools ?? (() => false);
    this.current = { ...this.current, personalTools: engineChoice(this.personalTools()).on };
    this.idleMs = options?.idleMs ?? 10 * 60_000;
    this.offScreenIdleMs = Math.min(this.idleMs, options?.offScreenIdleMs ?? OFF_SCREEN_IDLE_MS);
    this.modelCache = options?.modelCacheFile ?? null;
    this.attachmentsDir = options?.attachmentsDir ?? null;
    this.browser = options?.browser ?? null;
    this.launch = options?.launch ?? null;
    this.policy = options?.policy ?? null;
    // 0.6.2 M1: the kept servers of a strict start are handed over in 0600 files here (one per process). The gateway's
    // own folder is emptied at start (files an earlier run could not remove); without one, a fresh folder of this adapter.
    this.mcpConfigDir = options?.mcpConfigDir ?? join(tmpdir(), `workbench-claude-mcp-${randomUUID()}`);
    if (options?.mcpConfigDir) rmSync(this.mcpConfigDir, { recursive: true, force: true });
  }

  /** Where the kept servers of a strict start are written (0700 folder, 0600 files, removed with their process). */
  private readonly mcpConfigDir: string;

  /**
   * The model list comes from Claude Code itself (initialize response). It is cached so the picker
   * works before the first message, and refreshed in the background at most once a day.
   */
  private async loadModels(force = false): Promise<void> {
    if (!this.binary || !this.current.loggedIn) {
      this.modelScope = null;
      this.modelsLoadedAt = 0;
      this.publish({ models: [], catalog: null });
      return;
    }
    const key = this.currentModelScope();
    if (this.modelsLoading) {
      await this.modelsLoading;
      if (key !== this.modelScope || force) return this.loadModels(force);
      return;
    }
    if (key !== this.modelScope) {
      this.modelScope = key;
      this.modelsLoadedAt = 0;
      this.publish({ models: [], catalog: null });
    }
    if (!force && Date.now() - this.modelsLoadedAt < MODEL_CACHE_TTL) return;
    this.modelsLoading = this.fetchModels(key, force);
    try { await this.modelsLoading; } finally { this.modelsLoading = null; }
  }

  private currentModelScope() {
    return modelCacheKey([this.binary?.path, this.binary?.args, this.binary?.version, process.env.CLAUDE_CONFIG_DIR ?? null, this.current.loggedIn, this.current.loginMethod, this.current.account, this.current.plan]);
  }

  private async fetchModels(key: string, force: boolean) {
    if (!force && this.modelCache) {
      try {
        const cache = JSON.parse(readFileSync(this.modelCache, "utf8"));
        const models = readModelCache(cache, key);
        if (models) {
          this.modelsLoadedAt = cache.at;
          this.publish({ models, catalog: { source: "Claude Code", checkedAt: cache.at } });
          return;
        }
      } catch {
        // No cache yet.
      }
    }
    const input = new InputQueue();
    const probe = query({ prompt: input, options: { ...this.sdkLaunch(), settingSources: [] } });
    try {
      const init = await probe.initializationResult();
      const models = modelsFromInfo(init.models);
      if (!models.length) throw new Error("Claude Code가 모델 목록을 반환하지 않았습니다.");
      if (key === this.currentModelScope()) {
        this.modelsLoadedAt = Date.now();
        this.publish({ models, catalog: { source: "Claude Code", checkedAt: this.modelsLoadedAt } });
        if (this.modelCache) writeFileSync(this.modelCache, JSON.stringify({ key, at: this.modelsLoadedAt, models }));
      }
    } catch (error) {
      if (key === this.currentModelScope()) this.publish({ catalog: { source: "Claude Code", checkedAt: this.modelsLoadedAt, error: error instanceof Error ? error.message : String(error) } });
    } finally {
      input.close();
      probe.close();
    }
  }

  status() {
    return this.current;
  }

  memberMcp(session: Session) {
    return this.runtimes.get(session.id)?.mcp ?? null;
  }

  // ── 0.6.2 D: the person's MCP servers as Claude Code sees them (설정 › 연결, the key button) ─────────────────

  /**
   * One status read without a conversation (connections.ts decides when: never on a timer, never for a grant, never
   * while Claude is off unless the question is still open). A gateway-owned Claude Code process that is never sent a
   * prompt: the person's settings with every hook off, no session kept, closed right after `mcpServerStatus()`. `start`
   * (personal-tools.ts `claudeProbeOptions`) decides what it may start: with Claude off, no local server and no plugin
   * (only claude.ai connectors are contacted); with Claude on, what its conversations would start.
   */
  async probeMcp(options: { cwd: string; start: { strictMcpConfig?: true; extraArgs?: Record<string, string>; settings: Record<string, unknown> }; timeoutMs?: number }): Promise<ClaudeMcpRow[]> {
    if (!this.binary) await this.resolve();
    if (!this.binary) throw new Error("claude를 찾지 못했습니다.");
    const input = new InputQueue();
    const probe = query({ prompt: input, options: {
      ...this.sdkLaunch(),
      cwd: options.cwd,
      settingSources: ["user", "project", "local"],
      persistSession: false,
      // personal-tools.ts `claudeProbeOptions`: hooks always off; with Claude off only claude.ai connectors are contacted.
      ...options.start,
      settings: { ...options.start.settings, disableAllHooks: true },
    } });
    const end = Date.now() + (options.timeoutMs ?? 45_000);
    try {
      await within(probe.initializationResult(), end);
      let list = await within(probe.mcpServerStatus(), end);
      while (list.some((entry) => entry.status === "pending") && Date.now() + 1000 < end) {
        await new Promise((done) => setTimeout(done, 1000));
        list = await within(probe.mcpServerStatus(), end);
      }
      return list.map(claudeMcpRow);
    } finally {
      input.close();
      probe.close();
    }
  }

  /** What the running conversations that loaded the person's servers say now (no new process; a few seconds at most). */
  async liveMcp(): Promise<ClaudeMcpRow[]> {
    const rows = new Map<string, ClaudeMcpRow>();
    for (const runtime of [...this.runtimes.values()].filter((entry) => entry.personal)) {
      const list = await within(runtime.query.mcpServerStatus(), Date.now() + 3000).catch(() => null);
      for (const row of list ? list.map(claudeMcpRow) : (runtime.mcp ?? []).map((entry) => ({ name: entry.name, status: entry.state === "needs_auth" ? "needs-auth" : entry.state, source: null, error: null, transport: null }) as ClaudeMcpRow)) rows.set(row.name, row);
    }
    return [...rows.values()];
  }

  /**
   * 0.6.2 E1: a sign-in card in the conversation when a call to an MCP server fails because it needs a sign-in —
   * Claude Code's own `authenticate` stand-in for such a server, or a 401-shaped error from the server's tool. Only
   * the card: the person presses 다시 로그인 (D's connect key) and says 계속.
   */
  private watchSignIn(runtime: Runtime, message: SDKMessage) {
    if (message.type === "assistant") {
      const known = (runtime.mcp ?? []).map((entry) => entry.name);
      for (const part of message.message.content) {
        if (part.type !== "tool_use" || !part.name.startsWith("mcp__")) continue;
        const server = claudeServerOf(part.name, known);
        if (!server) continue;
        if (isClaudeAuthTool(part.name)) this.sink.upsertItem(runtime.sessionId, signInCard("claude", server, runtime.turnKey));
        else {
          runtime.mcpCalls ??= new Map();
          runtime.mcpCalls.set(part.id, server);
          if (runtime.mcpCalls.size > 200) runtime.mcpCalls.delete(runtime.mcpCalls.keys().next().value!);
        }
      }
      return;
    }
    if (message.type !== "user" || !Array.isArray(message.message.content)) return;
    for (const part of message.message.content) {
      if (part.type !== "tool_result") continue;
      const server = runtime.mcpCalls?.get(part.tool_use_id);
      if (!server) continue;
      runtime.mcpCalls!.delete(part.tool_use_id);
      if (!part.is_error) continue;
      const text = typeof part.content === "string" ? part.content : Array.isArray(part.content) ? part.content.map((block) => ("text" in block && typeof block.text === "string" ? block.text : "")).join(" ") : "";
      const state = runtime.mcp?.find((entry) => entry.name === server)?.state;
      if (needsSignIn(text) || state === "needs_auth") this.sink.upsertItem(runtime.sessionId, signInCard("claude", server, runtime.turnKey));
    }
  }

  /** After a sign-in: the running conversations that know this server connect to it again; how many were asked. */
  async reconnectMcp(name: string): Promise<number> {
    let asked = 0;
    for (const runtime of [...this.runtimes.values()].filter((entry) => entry.personal && !entry.turnActive)) {
      if (!(runtime.mcp ?? []).some((entry) => entry.name === name)) continue;
      await within(runtime.query.reconnectMcpServer(name), Date.now() + 15_000).then(() => { asked++; }, () => undefined);
    }
    return asked;
  }

  private publish(patch: Partial<ProviderStatus>) {
    this.current = { ...this.current, ...patch };
    this.sink.providerStatus(this.current);
  }

  init() {
    this.initializing ??= this.initOnce();
    return this.initializing;
  }

  private async initOnce() {
    await this.resolve();
    if (!this.binary) return;
    await this.refreshStatus();
    void this.loadModels();
  }

  /** Find the engine (again) and say where it is. */
  private async resolve() {
    this.binary = await resolveClaude(sdkBundledBinary());
    if (!this.binary) {
      this.publish({ installed: false, binary: null, binarySource: null, origin: null, version: null, error: "claude를 찾지 못했습니다." });
      return;
    }
    this.publish({ installed: true, binary: this.binary.path, binarySource: this.binary.source, origin: this.binary.origin, version: this.binary.version, billingVars: billingVarsIn(), error: null });
  }

  /** Look again (after an install, or the user installed it meanwhile); running sessions keep theirs. */
  async locate() {
    const before = this.binary;
    await this.resolve();
    if (this.binary && (this.binary.command !== before?.command || this.binary.version !== before?.version || !this.current.loggedIn)) {
      await this.refreshStatus();
      void this.loadModels();
    }
  }

  /**
   * How the Agent SDK starts this engine: a native binary, or a JavaScript entry on the gateway's Node.
   * `scope`: a conversation's engine — on Linux with user scopes it starts in a scope of its own, with the
   * per-conversation memory cap when one is set (resources/engine-scope.ts); elsewhere exactly as before.
   */
  private sdkLaunch(options: { paths?: string[]; extra?: Record<string, string>; scope?: string } = {}) {
    // Agent SDK 0.3.348: the settings of a start go on the command line, said outright. A later SDK will send them
    // over stdin by default, which a Claude Code older than 2.1.327 refuses at startup — and the Claude Code here is
    // the one the person installed, of any age. To change this, first check the installed version.
    const base = { ...this.sdkLaunchBase(options), settingsDelivery: "argv" as const };
    const label = options.scope;
    if (!label || !engineScope.enabled) return base;
    const binary = this.binary!;
    const inner = "spawnClaudeCodeProcess" in base;
    return {
      ...base,
      // Decided at each start: after the fail-safe turned wrapping off, engines start plainly again.
      spawnClaudeCodeProcess: (spawnOptions: SpawnOptions) => {
        const target = inner ? { command: process.execPath, args: [...binary.args, ...spawnOptions.args] } : { command: spawnOptions.command, args: spawnOptions.args };
        return spawnEngine(target.command, target.args, { cwd: spawnOptions.cwd, env: spawnOptions.env, signal: spawnOptions.signal }, label, true) as unknown as SpawnedProcess;
      },
    };
  }

  private sdkLaunchBase(options: { paths?: string[]; extra?: Record<string, string> } = {}) {
    const binary = this.binary!;
    const env = launchEnv(binary, { paths: options.paths, extra: { CLAUDE_AGENT_SDK_CLIENT_APP: "achmage-workbench/0.1", ...options.extra } });
    const strings = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    if (binary.kind === "node") {
      const script = binary.args[0]!;
      // The SDK runs a .js/.mjs script with `executable`; a GUI app may have no `node` on PATH, so name ours.
      if (/\.(m?js|jsx?|tsx?)$/i.test(script)) return { pathToClaudeCodeExecutable: script, executable: process.execPath as "node", executableArgs: binary.args.slice(1), env: strings };
      // Any other script the SDK would start as a program: start it on our Node instead.
      return {
        pathToClaudeCodeExecutable: script,
        env: strings,
        spawnClaudeCodeProcess: (options: SpawnOptions) =>
          spawn(process.execPath, [...binary.args, ...options.args], { cwd: options.cwd, env: options.env, signal: options.signal, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }) as unknown as SpawnedProcess,
      };
    }
    return { pathToClaudeCodeExecutable: binary.command, env: strings };
  }

  cli(): EngineCli | null {
    const binary = this.binary;
    return binary ? { command: binary.command, args: binary.args, env: launchEnv(binary) } : null;
  }

  async refreshStatus(forceCatalog = false): Promise<ProviderStatus> {
    if (forceCatalog || !this.binary) await this.resolve();
    if (!this.binary) {
      return this.current;
    }
    // The same environment the sessions get, so the status names the login they will use.
    const env = launchEnv(this.binary);
    let stdout = "";
    let failure: unknown = null;
    try {
      stdout = (await run(this.binary.command, [...this.binary.args, "auth", "status", "--json"], { timeout: 20_000, env, windowsHide: true })).stdout;
    } catch (error) {
      // `auth status` exits non-zero when logged out, with the JSON still on stdout.
      stdout = (error as { stdout?: string }).stdout ?? "";
      failure = error;
    }
    this.publish({ configuredAccess: configuredAccess(readSettings()) });
    const login = parseClaudeAuthStatus(stdout);
    if (!login) {
      this.publish({ error: failure instanceof Error ? failure.message : "로그인 상태를 읽지 못했습니다." });
    } else if (!login.signedIn) {
      this.publish({ loggedIn: false, loginMethod: null, account: null, plan: null, error: null });
    } else {
      this.publish({ loggedIn: true, loginMethod: login.method, account: login.account, plan: login.plan, error: null });
      void this.readPlanUsage();
    }
    if (forceCatalog) await this.loadModels(true);
    else void this.loadModels().catch(() => undefined);
    return this.current;
  }

  /**
   * Plan limits (5시간 · 주간) without waiting for a reply to carry them: asked of a running
   * session's Claude Code, or of a short-lived one when none runs. No model is called.
   */
  private async readPlanUsage(from?: Runtime) {
    if (!this.binary) return;
    const runtime = from ?? [...this.runtimes.values()][0];
    type UsageQuery = { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: () => Promise<{ rate_limits?: unknown }> };
    let probe: { input: InputQueue; query: Query } | null = null;
    try {
      let target = runtime?.query as (Query & UsageQuery) | undefined;
      if (!target) {
        const input = new InputQueue();
        probe = { input, query: query({ prompt: input, options: { ...this.sdkLaunch(), settingSources: [] } }) };
        target = probe.query as Query & UsageQuery;
      }
      const usage = await target.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?.();
      const windows = usageFromPlan(usage?.rate_limits);
      if (windows.length) {
        for (const window of windows) this.usage.set(window.label, window);
        this.publish({ usage: [...this.usage.values()], usageObservedAt: Date.now() });
      }
    } catch {
      // Older Claude Code, or no plan limits (API key): the limits arrive with replies instead.
    } finally {
      probe?.input.close();
      probe?.query.close();
    }
  }

  /** After a turn: how full the context is (exactly, as /context counts it) and the plan limits. */
  private async afterTurn(runtime: Runtime) {
    try {
      const usage = await runtime.query.getContextUsage();
      this.sink.updateSession(runtime.sessionId, {
        context: {
          used: usage.totalTokens,
          window: usage.maxTokens || null,
          compactAt: usage.isAutoCompactEnabled ? (usage.autoCompactThreshold ?? null) : null,
          at: Date.now(),
        },
      });
    } catch {
      // Older Claude Code: the figure from the turn's own usage stays.
    }
    await this.readPlanUsage(runtime);
  }

  /** The engine's own login (`claude auth login`) while it waits for the browser. */
  private loginProcess: ChildProcessWithoutNullStreams | null = null;

  /**
   * Claude Code's own login: it opens the browser itself and listens on this computer for the
   * page to hand the login back. It also prints an address for when the browser did not open; that
   * page shows a code, which Claude Code takes on its input ("로그인 코드"). Done when it exits.
   */
  async login(): Promise<LoginStart> {
    if (!this.binary) await this.resolve();
    const binary = this.binary;
    if (!binary) {
      throw new Error("claude를 찾지 못했습니다.");
    }
    await this.cancelLogin();
    const child = spawn(binary.command, [...binary.args, "auth", "login", "--claudeai"], { stdio: ["pipe", "pipe", "pipe"], env: launchEnv(binary), windowsHide: true });
    this.loginProcess = child;
    child.stdin.on("error", () => undefined);
    let output = "";
    let url: string | null = null;
    const waiting = (message: string) => this.publish({ login: { state: "waiting", url, userCode: null, acceptsCode: true, opened: true, message, at: Date.now() } });
    const found = new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 15_000);
      const onData = (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(-8000);
        const address = loginAddress(output);
        if (address && !url) {
          url = address;
          clearTimeout(timer);
          resolve(address);
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.on("exit", () => {
        clearTimeout(timer);
        resolve(null);
      });
    });
    // Ten minutes for the browser; then the login stops and can be started again.
    const limit = setTimeout(() => {
      if (this.loginProcess !== child) return;
      child.kill();
      this.publish({ login: { state: "failed", url: null, userCode: null, acceptsCode: false, opened: true, message: "로그인을 기다리다 멈췄습니다. 다시 눌러 주세요.", at: Date.now() } });
    }, 10 * 60_000);
    child.on("error", () => undefined);
    child.on("exit", (code) => {
      clearTimeout(limit);
      if (this.loginProcess !== child) return;
      this.loginProcess = null;
      const reason = loginFailure(output);
      this.publish({
        login:
          code === 0
            ? { state: "done", url: null, userCode: null, acceptsCode: false, opened: true, message: "로그인했습니다.", at: Date.now() }
            : { state: "failed", url: null, userCode: null, acceptsCode: false, opened: true, message: `로그인하지 못했습니다${reason ? `: ${reason}` : "."}`, at: Date.now() },
      });
      void this.refreshStatus().then(() => {
        if (this.current.loggedIn) void this.loadModels();
      });
    });
    waiting("브라우저에서 Claude 로그인을 마치면 자동으로 연결됩니다.");
    // The address arrives a moment later; the screen then offers it ("브라우저가 열리지 않았다면").
    await found;
    if (this.loginProcess === child) waiting("브라우저에서 Claude 로그인을 마치면 자동으로 연결됩니다.");
    return { url, message: "브라우저에서 Claude 로그인을 마치면 자동으로 연결됩니다." };
  }

  /** The code the login page showed (`코드#상태`), handed to the waiting login. Never logged. */
  async loginCode(code: string) {
    const child = this.loginProcess;
    const value = code.trim();
    if (!child || child.exitCode !== null) throw new Error("기다리는 로그인이 없습니다. 로그인을 다시 눌러 주세요.");
    if (!/^[A-Za-z0-9._~+/=-]{4,4096}#[A-Za-z0-9._~+/=-]{4,4096}$/.test(value)) throw new Error("코드 전체를 붙여 넣어 주세요(# 앞뒤 모두).");
    child.stdin.write(`${value}\n`);
  }

  async cancelLogin() {
    const child = this.loginProcess;
    if (!child) return;
    this.loginProcess = null;
    child.kill();
    if (this.current.login?.state === "waiting") this.publish({ login: null });
  }

  /** 로그아웃: Claude Code's own `claude auth logout`; the status is read again afterwards. */
  async logout() {
    if (!this.binary) await this.resolve();
    const binary = this.binary;
    if (!binary) throw new Error("claude를 찾지 못했습니다.");
    await this.cancelLogin();
    const child = spawn(binary.command, [...binary.args, "auth", "logout"], { stdio: ["ignore", "pipe", "pipe"], env: launchEnv(binary), windowsHide: true });
    let output = "";
    const collect = (chunk: Buffer) => { output = (output + chunk.toString("utf8")).slice(-4000); };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const code = await new Promise<number | null>((resolve) => { child.on("error", () => resolve(-1)); child.on("exit", resolve); });
    if (code !== 0) throw new Error(`로그아웃하지 못했습니다${output.trim() ? `: ${output.trim().split("\n").at(-1)}` : "."}`);
    this.publish({ loggedIn: false, loginMethod: null, account: null, plan: null, usage: [], login: null });
    await this.refreshStatus().catch(() => undefined);
  }

  private startRuntime(session: Session & { access: AccessMode; plan?: boolean }, work: Work): Runtime {
    if (!this.binary) {
      throw new Error("claude를 찾지 못했습니다.");
    }
    const input = new InputQueue();
    const browser = this.browser?.instructions(session) ?? null;
    const extraTools = this.browser?.extraInstructions?.(session) ?? null;
    const tools = this.toolPlanFor(session.id);
    const runtime: Runtime = {
      sessionId: session.id,
      access: session.access,
      compacting: false,
      model: session.model,
      effort: session.effort,
      engineModel: null,
      engineEffort: null,
      browser,
      input,
      query: undefined as unknown as Query,
      mapper: new ClaudeTranscriptMapper(),
      children: undefined as unknown as ClaudeChildren,
      turnKey: "",
      requestId: null,
      steered: [],
      turnActive: false,
      interrupting: false,
      approvals: new Map(),
      idleTimer: null,
      idleSince: Date.now(),
      planning: Boolean(session.plan),
      // 0.6.2 C: the person's own tools for this conversation (personal-tools.ts decides; see `toolPlanFor`).
      personal: tools.personal,
      tools: planKey(tools),
      plan: tools,
    };
    // A kept list without connectors starts strict with exactly those servers, from the person's own entries (a 0600
    // file Claude Code reads with --mcp-config, so no value is on a command line); with a connector, every other name
    // configured for this folder is denied as well.
    const kept = claudeStrictKept(tools) ? claudeKeptServers(tools.only ?? [], work.cwd) : {};
    runtime.keptFile = Object.keys(kept).length ? writeKeptConfig(join(this.mcpConfigDir, `${session.id}-${randomUUID()}.json`), kept) : null;
    runtime.children = new ClaudeChildren(session.nativeSessionId, {
      query: () => this.runtimes.get(session.id) === runtime ? runtime.query : null,
      publish: (tasks, source) => this.sink.nativeTasks?.(session.id, tasks, source),
      settled: () => { if (!runtime.turnActive && this.runtimes.get(session.id) === runtime) this.scheduleIdle(runtime); },
    });
    this.childRecords.set(session.id, runtime.children);
    // 0.5.7 B2: under a grant every tool use is checked before Claude Code's own rules (acceptEdits would let an edit
    // through without asking): the PreToolUse check below denies what the broker refuses and makes Claude Code ask for
    // what the person must answer; what it allows goes on to Claude Code's own rules, and `canUseTool` finds the
    // decision here instead of asking the broker twice. Without a grant (`governed` false) the check says nothing.
    const policy = this.policy;
    const decided = new Map<string, PolicyDecision>();
    const policyCheck = policy ? {
      hooks: [async (input: import("@anthropic-ai/claude-agent-sdk").HookInput) => {
        if (input.hook_event_name !== "PreToolUse" || !policy.governed(session.id)) return {};
        const request = claudeRequest(input.tool_name, input.tool_input, input.cwd || work.cwd, undefined, policy.localTools?.(session.id));
        if (!request) return {};
        const decision = policy.decide(session.id, request);
        decided.set(input.tool_use_id, decision);
        if (decided.size > 200) decided.delete(decided.keys().next().value!);
        if (decision.decision === "allow") return {};
        if (decision.decision === "ask") return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "ask" as const } };
        return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: decision.message } };
      }],
    } : null;
    const canUseTool: CanUseTool = (toolName, toolInput, options) =>
      new Promise<PermissionResult>((resolve) => {
        // The end of plan mode: the plan waits for the user's go-ahead, whatever the access.
        if (toolName === "ExitPlanMode") {
          const itemId = `approval:${options.toolUseID}`;
          const item = {
            kind: "approval" as const,
            id: itemId,
            title: "이 계획대로 진행할까요?",
            detail: typeof toolInput.plan === "string" ? toolInput.plan : null,
            reason: null,
            decision: null,
            plan: true,
            at: Date.now(),
          };
          runtime.approvals.set(itemId, { toolUseId: options.toolUseID, agentId: options.agentID, toolName, input: toolInput, resolve, item });
          this.sink.upsertItem(session.id, item);
          if (!runtime.children.approval(options.agentID, item, true)) this.sink.updateSession(session.id, { status: "awaitingApproval", activity: "계획 확인 필요" });
          return;
        }
        // 0.5.7 B2: the broker's answer, when it has one (a grant, or nobody there to ask).
        let recheck: (() => boolean) | undefined;
        const governed = policy?.governed(session.id) ?? false;
        if (policy && (governed || (!allows(runtime.access, toolName) && policy.concerns(session.id)))) {
          const known = decided.get(options.toolUseID);
          decided.delete(options.toolUseID);
          const request = claudeRequest(toolName, toolInput, work.cwd, undefined, policy.localTools?.(session.id));
          const decision = known ?? (request ? policy.decide(session.id, request) : { decision: "ask" as const });
          if (decision.decision === "allow") { resolve({ behavior: "allow", updatedInput: toolInput }); return; }
          if (decision.decision === "deny" || decision.decision === "hold") { resolve({ behavior: "deny", message: decision.message }); return; }
          if (request && !runtime.planning) recheck = policy.pendingTeamApproval?.(session.id, request);
        }
        // The access was raised while Claude Code was deciding: let it through as the new mode would.
        // A bare playwright-cli command is the agent browser's to judge (it asks by the same access).
        if (!governed && (allows(runtime.access, toolName) || (toolName === "Bash" && typeof toolInput.command === "string" && this.browser?.allowsCommand(session.id, toolInput.command)))) {
          resolve({ behavior: "allow", updatedInput: toolInput });
          return;
        }
        const view = describeTool(toolName, toolInput);
        const itemId = `approval:${options.toolUseID}`;
        const item = {
          kind: "approval" as const,
          id: itemId,
          title: options.title ?? `${toolName} 사용을 허용할까요?`,
          detail: view.title,
          reason: options.decisionReason ?? options.description ?? null,
          decision: null,
          at: Date.now(),
        };
        runtime.approvals.set(itemId, { toolUseId: options.toolUseID, agentId: options.agentID, toolName, input: toolInput, resolve, item, recheck });
        this.sink.upsertItem(session.id, item);
        if (!runtime.children.approval(options.agentID, item, true)) this.sink.updateSession(session.id, { status: "awaitingApproval", activity: "승인 필요" });
        options.signal.addEventListener("abort", () => {
          if (runtime.approvals.delete(itemId)) {
            this.sink.upsertItem(session.id, { ...item, decision: "expired" });
            runtime.children.approval(options.agentID, { ...item, decision: "expired" }, false);
            resolve({ behavior: "deny", message: "Request aborted" });
          }
        });
      });
    // The context card and the vault guard (pkm.ts), for every process this session starts.
    const extras = this.launch?.(session, work) ?? null;
    runtime.query = query({
      prompt: input,
      options: {
        ...(extras?.hooks || policyCheck ? { hooks: { ...(extras?.hooks ?? {}), ...(policyCheck ? { PreToolUse: [...(extras?.hooks?.PreToolUse ?? []), policyCheck] } : {}) } } : {}),
        cwd: work.cwd,
        // Files attached to requests are read from here without asking.
        ...(this.attachmentsDir ? { additionalDirectories: [this.attachmentsDir] } : {}),
        resume: session.nativeSessionId ?? undefined,
        model: session.model ?? undefined,
        effort: (session.effort as EffortLevel | null) ?? undefined,
        permissionMode: session.plan ? "plan" : PERMISSION_MODE[session.access],
        // Lets "전체 접근" be switched on later in the same process (it is not on by itself).
        allowDangerouslySkipPermissions: true,
        canUseTool,
        includePartialMessages: true,
        settingSources: ["user", "project", "local"],
        // The person's own MCP servers (user ~/.claude.json, project .mcp.json, plugins) and hooks (settings
        // files, plugins) start with every conversation process; by default they are not loaded here. The
        // user settings themselves stay (permissions, model, env, CLAUDE.md, skills); Workbench's own hooks
        // (context card, vault guard) are SDK callbacks, not settings hooks, and keep running.
        // 0.5.7 B2 (fourth look F3): a conversation under a grant, or a request nobody watches, never loads the person's
        // own MCP servers and hooks, whatever the setting says. 0.6.2 C: the servers switched off stay off (deny list).
        ...claudeToolOptions(tools, { keptFile: runtime.keptFile, alsoDeny: tools.only ? claudeLocalNames(work.cwd) : [] }),
        // The context card (pkm.ts) and the agent browser's instructions, after Claude Code's own.
        systemPrompt: { type: "preset", preset: "claude_code", ...(extras?.append || browser || extraTools ? { append: [extras?.append, browser, extraTools].filter(Boolean).join("\n\n") } : {}) },
        // Never an API key or cloud route left in the gateway's environment: the user's login.
        // The agent browser's playwright-cli is on PATH, and names this session's browser while on.
        // WORKBENCH_SESSION: the memory readout tells this conversation's process by it (B1).
        ...this.sdkLaunch({ paths: this.browser?.pathDirs(), extra: { ...this.browser?.sessionEnv(session), WORKBENCH_SESSION: session.id }, scope: session.id }),
      },
    });
    this.runtimes.set(session.id, runtime);
    void this.consume(runtime);
    return runtime;
  }

  /** Record the model that actually answers, so a picker change can be checked against the engine. */
  private noteModel(runtime: Runtime, message: SDKMessage) {
    if (message.type === "system" && message.subtype === "init" && Array.isArray(message.mcp_servers)) {
      runtime.mcp = message.mcp_servers.map(({ name, status }) => ({
        name, state: status === "needs-auth" ? "needs_auth" : status === "connected" || status === "disabled" || status === "pending" || status === "failed" ? status : "unknown",
      }));
    }
    // Newer Claude Code also names the effort it sends on its init frame.
    if (message.type === "system" && message.subtype === "init" && message.effort !== undefined && (message.effort ?? null) !== runtime.engineEffort) {
      runtime.engineEffort = message.effort ?? null;
      this.sink.updateSession(runtime.sessionId, { engineEffort: runtime.engineEffort });
    }
    const model =
      message.type === "assistant" ? message.message.model : message.type === "system" && message.subtype === "init" ? message.model : null;
    if (!model || model === runtime.engineModel) return;
    runtime.engineModel = model;
    this.sink.updateSession(runtime.sessionId, { engineModel: model });
  }

  private async consume(runtime: Runtime) {
    const sessionId = runtime.sessionId;
    let failure: string | null = null;
    try {
      for await (const message of runtime.query) {
        if (runtime.children.observe(message, runtime.requestId)) continue;
        this.noteModel(runtime, message);
        for (const output of runtime.mapper.handle(message, runtime.turnKey)) {
          this.apply(runtime, output);
        }
        // 0.6.2 E1: after the step it is about, so the card follows the failed call in the conversation.
        this.watchSignIn(runtime, message);
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      if (this.runtimes.get(sessionId) === runtime) {
        this.runtimes.delete(sessionId);
      }
      if (runtime.idleTimer) {
        clearTimeout(runtime.idleTimer);
      }
      for (const [id, pending] of runtime.approvals) {
        runtime.approvals.delete(id);
        pending.resolve({ behavior: "deny", message: "The provider runtime closed before approval." });
        this.sink.upsertItem(sessionId, { ...pending.item, decision: "expired" });
      }
      runtime.children.disconnected();
      if (runtime.keptFile) rmSync(runtime.keptFile, { force: true });
      if (runtime.turnActive && !this.closing) this.lost(runtime, failure);
    }
  }

  /**
   * Claude Code ended in the middle of a turn (its process died): the turn still ends, with its cause,
   * so the gateway settles what it left — the waiting requests stay, a changed working copy becomes a
   * proposal — and the session shows the error under '오류·멈춤'.
   */
  private lost(runtime: Runtime, failure: string | null) {
    const sessionId = runtime.sessionId;
    const stopping = runtime.interrupting;
    runtime.turnActive = false;
    runtime.interrupting = false;
    // Nobody waits for these answers any more (the process is gone): the cards only expire.
    for (const [itemId, pending] of runtime.approvals) {
      runtime.approvals.delete(itemId);
      this.sink.upsertItem(sessionId, { ...pending.item, decision: "expired" });
    }
    // Requests steered in may or may not have reached it: they wait again above the input.
    if (runtime.steered.length) this.sink.steerDropped(sessionId, runtime.steered.map((entry) => entry.turnKey), true);
    runtime.steered = [];
    const error = failure ? `Claude 실행이 중단되었습니다: ${failure}` : "Claude Code가 응답을 마치지 못하고 끝났습니다.";
    if (!stopping) this.sink.upsertItem(sessionId, { kind: "notice", id: `error:${Date.now()}`, level: "error", text: error, at: Date.now() });
    // A compaction asked for by the user is not a reply: no end line under the last request.
    if (!runtime.compacting) {
      this.sink.upsertItem(sessionId, {
        kind: "turnEnd",
        id: `end:${runtime.turnKey}`,
        status: stopping ? "interrupted" : "failed",
        cause: stopping ? "stop" : "crash",
        durationMs: null,
        at: Date.now(),
        requestId: runtime.requestId,
      });
    }
    runtime.compacting = false;
    this.sink.updateSession(sessionId, { status: "idle", activity: null, lastError: stopping ? null : error });
  }

  /**
   * A turn nobody here sent (a message from another session, also one folded in after a turn):
   * the session is busy with it like with any other, and it gets an end line of its own.
   */
  private beginOwnTurn(runtime: Runtime, turnKey: string, activity: string) {
    runtime.turnKey = turnKey;
    runtime.requestId = null;
    runtime.turnActive = true;
    if (runtime.idleTimer) {
      clearTimeout(runtime.idleTimer);
      runtime.idleTimer = null;
    }
    this.sink.updateSession(runtime.sessionId, { status: "running", activity, lastError: null });
  }

  private apply(runtime: Runtime, output: MapperOutput) {
    const sessionId = runtime.sessionId;
    // Output while no turn is open: Claude Code is answering something that did not come from here.
    if (!runtime.turnActive && (output.type === "delta" || (output.type === "upsert" && (output.item.kind === "assistant" || output.item.kind === "tool")))) {
      this.beginOwnTurn(runtime, `own:${Date.now()}`, "응답 중");
    }
    switch (output.type) {
      case "init":
        this.sink.updateSession(sessionId, { nativeSessionId: output.nativeSessionId });
        break;
      case "upsert":
        this.sink.upsertItem(sessionId, output.item);
        break;
      case "images":
        this.sink.toolImages(sessionId, output.itemId, output.images);
        break;
      case "peer":
        // Another Claude Code session wrote here and Claude Code answers it on its own.
        if (output.starts && !runtime.turnActive) this.beginOwnTurn(runtime, output.item.id, "다른 세션의 메시지에 답하는 중");
        this.sink.upsertItem(sessionId, output.item);
        break;
      case "delta":
        this.sink.delta(sessionId, output.itemId, output.text);
        break;
      case "activity":
        if (runtime.turnActive && runtime.approvals.size === 0) {
          this.sink.updateSession(sessionId, { activity: output.text, status: output.text ? "running" : "idle" });
        }
        break;
      case "usage":
        this.usage.set(output.window.label, output.window);
        this.publish({ usage: [...this.usage.values()], usageObservedAt: Date.now() });
        break;
      case "context":
        this.sink.updateSession(sessionId, { context: { used: output.used, window: output.window, compactAt: null, at: Date.now() } });
        break;
      case "authError":
        this.publish({ loggedIn: false, error: output.message });
        break;
      case "turnEnd": {
        const status = runtime.interrupting ? "interrupted" : output.status;
        // A request steered in after the last tool step was not folded into this turn: Claude Code
        // runs it as the next turn right away, so the session keeps working under that request
        // (also after a stop, when this Claude Code could not cancel it).
        const follows = output.queued > 0 && runtime.steered.length > 0;
        if (follows) {
          if (status === "failed" && output.error) {
            this.sink.upsertItem(sessionId, { kind: "notice", id: `error:${runtime.turnKey}`, level: "error", text: output.error, at: Date.now() });
          }
          this.sink.upsertItem(sessionId, { kind: "turnEnd", id: `end:${runtime.turnKey}`, status, ...(status === "interrupted" ? { cause: "stop" as const } : {}), durationMs: output.durationMs, at: Date.now(), requestId: runtime.requestId });
          runtime.turnKey = runtime.steered.shift()!.turnKey;
          runtime.requestId = runtime.turnKey;
          runtime.interrupting = false;
          this.sink.updateSession(sessionId, { status: "running", activity: "이어서 보낸 요청에 답하는 중" });
          break;
        }
        runtime.steered = [];
        runtime.turnActive = false;
        runtime.interrupting = false;
        if (status === "failed" && output.error) {
          this.sink.upsertItem(sessionId, { kind: "notice", id: `error:${runtime.turnKey}`, level: "error", text: output.error, at: Date.now() });
        }
        // A compaction asked for by the user is not a reply: no end line under the last request.
        if (!runtime.compacting) {
          this.sink.upsertItem(sessionId, {
            kind: "turnEnd",
            id: `end:${runtime.turnKey}`,
            status,
            ...(status === "interrupted" ? { cause: "stop" as const } : {}),
            durationMs: output.durationMs,
            at: Date.now(),
            requestId: runtime.requestId,
          });
        }
        runtime.compacting = false;
        this.sink.updateSession(sessionId, { status: "idle", activity: null, lastError: status === "failed" ? output.error : null });
        this.scheduleIdle(runtime);
        void this.afterTurn(runtime);
        break;
      }
    }
  }

  private closeRuntime(runtime: Runtime) {
    if (this.runtimes.get(runtime.sessionId) === runtime) this.runtimes.delete(runtime.sessionId);
    if (runtime.idleTimer) clearTimeout(runtime.idleTimer);
    runtime.children.disconnected();
    runtime.input.close();
    runtime.query.close();
  }

  /**
   * Close the Claude Code process after inactivity; the next message resumes the session. On screen
   * after `idleMs` (10 min), off screen sooner (A11: `offScreenIdleMs`, 2.5 min) — counted from when it
   * went idle, so a conversation taken off screen long after its turn closes at once.
   */
  private scheduleIdle(runtime: Runtime, since = Date.now()) {
    if (runtime.idleTimer) {
      clearTimeout(runtime.idleTimer);
    }
    runtime.idleSince = since;
    const limit = this.shown.has(runtime.sessionId) ? this.idleMs : this.offScreenIdleMs;
    runtime.idleTimer = setTimeout(() => {
      runtime.idleTimer = null;
      if (!runtime.turnActive && !runtime.children.hasActive() && this.runtimes.get(runtime.sessionId) === runtime) {
        this.runtimes.delete(runtime.sessionId);
        runtime.input.close();
        runtime.query.close();
      }
    }, Math.max(0, since + limit - Date.now()));
  }

  private idle(runtime: Runtime) {
    return !runtime.turnActive && !runtime.children.hasActive() && runtime.approvals.size === 0;
  }

  /** One Claude Code process per conversation (B1); told apart in the process table by WORKBENCH_SESSION. */
  engineProcesses() {
    return [...this.runtimes.values()].map((runtime) => ({ provider: "claude" as const, sessionIds: [runtime.sessionId], pid: null, marker: runtime.sessionId, idle: this.idle(runtime) }));
  }

  /**
   * 0.6.2 C: what this conversation's engine starts with of the person's own tools — the ONE place Claude decides it
   * (personal-tools.ts `toolPlan`): a local team member under an active grant loads the servers without hooks (0.5.8),
   * a conversation under a grant or unattended loads nothing (0.5.7), any other loads what the person chose.
   */
  private toolPlanFor(sessionId: string): ToolPlan {
    return toolPlan(this.personalTools(), { local: Boolean(this.policy?.localTools?.(sessionId)), concerned: Boolean(this.policy?.concerns(sessionId)) });
  }

  /** The choice changed: the status says so, and idle processes close so the next message starts with it. */
  personalToolsChanged() {
    this.publish({ personalTools: engineChoice(this.personalTools()).on });
    this.closeIdleEngines();
  }

  /** "쉬는 엔진 지금 끄기": every idle process closes now; the next message resumes its conversation. */
  closeIdleEngines() {
    let closed = 0;
    for (const runtime of [...this.runtimes.values()]) {
      if (!this.idle(runtime)) continue;
      this.closeRuntime(runtime);
      closed++;
    }
    return closed;
  }

  /** The window says which conversations are on screen: idle engines get the time that goes with it. */
  shownChanged(shown: ReadonlySet<string>) {
    const before = this.shown;
    this.shown = new Set(shown);
    for (const runtime of this.runtimes.values()) {
      if (!runtime.idleTimer || before.has(runtime.sessionId) === this.shown.has(runtime.sessionId)) continue;
      this.scheduleIdle(runtime, runtime.idleSince);
    }
  }

  async send(session: Session & { access: AccessMode; plan?: boolean }, work: Work, text: string, turnKey: string, files: AttachedFile[] = []) {
    await this.init();
    let current = this.runtimes.get(session.id);
    // A process started with the person's own MCP servers and hooks, now asked under a grant (or unattended): a new
    // process without them resumes the same session (B2, fourth look F3). The same for any plan that loads less (0.6.2
    // security review L6: a server or hooks switched off, a local team member's hooks), background tasks or not; a busy
    // process refuses the request. A plan that only adds replaces an idle process without background tasks.
    const plan = this.toolPlanFor(session.id);
    const replan = current !== undefined && current.tools !== planKey(plan);
    const urgent = current !== undefined && (current.personal !== plan.personal || (replan && narrows(current.plan, plan)));
    if (current && urgent && current.turnActive) throw new Error("팀 권한이나 연결 설정이 바뀌었습니다. 진행 중인 차례가 끝나면 새 설정으로 이어 갑니다.");
    // The browser was switched since this process started. Its instructions are part of the system
    // prompt, so a new process resumes the same session with the new ones.
    if (current && !current.turnActive && (urgent || (!current.children.hasActive() && (replan || current.browser !== (this.browser?.instructions(session) ?? null))))) {
      this.closeRuntime(current);
      current = undefined;
    }
    const runtime = current ?? this.startRuntime(session, work);
    // "계획 먼저" is Claude Code's own plan mode for this request; otherwise the session's access.
    const planning = Boolean(session.plan);
    if (runtime.access !== session.access || runtime.planning !== planning) {
      await runtime.query.setPermissionMode(planning ? "plan" : PERMISSION_MODE[session.access]);
      runtime.access = session.access;
      runtime.planning = planning;
    }
    if (runtime.idleTimer) {
      clearTimeout(runtime.idleTimer);
      runtime.idleTimer = null;
    }
    // A model or effort picked since the process started applies from this message on.
    if (runtime.model !== session.model) {
      await runtime.query.setModel(session.model ?? undefined);
      runtime.model = session.model;
    }
    if (runtime.effort !== session.effort) {
      await runtime.query.applyFlagSettings({ effortLevel: (session.effort as EffortLevel | null) ?? null });
      runtime.effort = session.effort;
    }
    runtime.turnKey = turnKey;
    runtime.requestId = turnKey;
    runtime.turnActive = true;
    runtime.input.push({
      type: "user",
      message: { role: "user", content: claudeContent(text, files) },
      parent_tool_use_id: null,
      origin: { kind: "human" },
    });
  }

  /**
   * Put a request into the running turn: Claude Code folds it in between tool steps ("next"), or
   * runs it right after the turn when the turn has no further step.
   */
  async steer(session: Session, _work: Work, text: string, turnKey: string, files: AttachedFile[] = []): Promise<boolean | "starting"> {
    const runtime = this.runtimes.get(session.id);
    if (runtime?.interrupting) return false;
    // 0.6.4 K1: the process is starting, or `send` still applies the access / model / effort before the turn is marked.
    if (!runtime || !runtime.turnActive) return "starting";
    // The uuid lets a stop name exactly which of these Claude Code dropped.
    const uuid = randomUUID();
    runtime.steered.push({ turnKey, uuid });
    runtime.input.push({
      type: "user",
      message: { role: "user", content: claudeContent(text, files) },
      parent_tool_use_id: null,
      origin: { kind: "human" },
      priority: "next",
      uuid,
    });
    return true;
  }

  /**
   * "/" in the input: Claude Code's commands and the user's, project's and plugins' commands and
   * skills, from this session's own process (started now when it is not running; the next
   * request uses it, and it closes when idle like any other).
   */
  async commands(session: Session & { access: AccessMode }, work: Work): Promise<EngineCommand[]> {
    await this.init();
    let runtime = this.runtimes.get(session.id);
    if (!runtime) {
      runtime = this.startRuntime(session, work);
      this.scheduleIdle(runtime);
    }
    const list = await runtime.query.supportedCommands();
    return list.map((command) => ({ name: command.name, description: command.description, hint: command.argumentHint || null, kind: command.builtin ? "command" : "skill" }));
  }

  /** "이 요청 전으로": Claude Code's own fork of the session file, cut just before that request. */
  async forkNative(session: Session, work: Work, keep: { turns: number; requests: number }) {
    const records = await getSessionMessages(session.nativeSessionId!, { dir: work.cwd });
    const requests = records.flatMap((record, index) => (isRequest(record) ? [index] : []));
    const at = requests[keep.requests];
    if (at === undefined || at === 0) throw new Error("Claude Code 기록에서 이 요청을 찾지 못했습니다.");
    const { sessionId } = await forkSession(session.nativeSessionId!, { dir: work.cwd, upToMessageId: records[at - 1]!.uuid, title: `${session.purpose} · 갈래` });
    return sessionId;
  }

  /**
   * "가져오기": Claude Code's conversations on this computer (its own session files). Those run
   * through the SDK count too: desktop hosts and Workbench itself start Claude Code that way.
   */
  async listNative(query: string): Promise<NativeConversation[]> {
    const q = query.trim().toLowerCase();
    return (await listSessions({ limit: 1000, includeProgrammatic: true }))
      .map((info) => ({ nativeSessionId: info.sessionId, title: titleOf(info), cwd: info.cwd ?? null, updatedAt: info.lastModified }))
      .filter((entry) => !q || entry.title.toLowerCase().includes(q) || (entry.cwd ?? "").toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async nativeHistory(nativeSessionId: string) {
    const info = await getSessionInfo(nativeSessionId);
    if (!info) throw new Error("Claude Code 대화를 찾지 못했습니다.");
    const records = await getSessionMessages(nativeSessionId, info.cwd ? { dir: info.cwd } : {});
    return {
      nativeSessionId,
      title: titleOf(info),
      cwd: info.cwd ?? null,
      updatedAt: info.lastModified,
      items: claudeHistory(records, info.createdAt ?? info.lastModified, info.lastModified),
    };
  }

  async recheckTeamApprovals(session: Session) {
    const runtime = this.runtimes.get(session.id);
    if (!runtime || runtime.planning) return;
    for (const [id, pending] of runtime.approvals) {
      if (pending.recheck?.()) await this.answerApproval(session, id, "accept");
    }
  }

  /** A new access reaches Claude Code at once; approvals the new mode would not ask for are given. */
  async setAccess(session: Session & { access: AccessMode }) {
    const runtime = this.runtimes.get(session.id);
    if (!runtime) return;
    // While planning, plan mode stays; the new access applies once the plan is approved.
    if (!runtime.planning) await runtime.query.setPermissionMode(PERMISSION_MODE[session.access]);
    runtime.access = session.access;
    for (const [itemId, pending] of runtime.approvals) {
      if (pending.toolName !== "ExitPlanMode" && allows(session.access, pending.toolName)) await this.answerApproval(session, itemId, "accept");
    }
  }

  /** Compact now: Claude Code's own /compact, as a turn that is not a reply. */
  async compact(session: Session & { access: AccessMode }, work: Work) {
    await this.init();
    const runtime = this.runtimes.get(session.id) ?? this.startRuntime(session, work);
    if (runtime.turnActive) return false;
    if (runtime.idleTimer) {
      clearTimeout(runtime.idleTimer);
      runtime.idleTimer = null;
    }
    runtime.turnKey = `compact:${Date.now()}`;
    runtime.requestId = null;
    runtime.turnActive = true;
    runtime.compacting = true;
    this.sink.updateSession(session.id, { status: "running", activity: "대화를 압축하는 중", lastError: null });
    runtime.input.push({ type: "user", message: { role: "user", content: "/compact" }, parent_tool_use_id: null, origin: { kind: "human" } });
    return true;
  }

  async interrupt(session: Session) {
    const runtime = this.runtimes.get(session.id);
    if (!runtime || !runtime.turnActive) {
      this.sink.updateSession(session.id, { status: "idle", activity: null });
      return;
    }
    runtime.interrupting = true;
    this.sink.updateSession(session.id, { status: "interrupting", activity: "중단하는 중" });
    for (const [itemId, pending] of runtime.approvals) {
      if (pending.agentId) continue;
      runtime.approvals.delete(itemId);
      pending.resolve({ behavior: "deny", message: "User interrupted", interrupt: true });
      this.sink.upsertItem(session.id, { ...pending.item, decision: "decline" });
    }
    // Stop means stop: requests steered in but not yet taken would otherwise run right after the
    // stop as turns of their own. Newer Claude Code cancels them with the interrupt; older ones list
    // them as still queued and are asked to drop each.
    const control = runtime.query as unknown as {
      interrupt(options?: { cancelQueued?: boolean }): Promise<SDKControlInterruptResponse | undefined>;
      cancelAsyncMessage?(uuid: string): Promise<boolean>;
    };
    const receipt = await control.interrupt({ cancelQueued: true });
    const dropped = new Set(receipt?.cancelled ?? []);
    for (const uuid of receipt?.still_queued ?? []) {
      if (await control.cancelAsyncMessage?.(uuid).catch(() => false)) dropped.add(uuid);
    }
    const lost = runtime.steered.filter((entry) => dropped.has(entry.uuid));
    if (lost.length) {
      runtime.steered = runtime.steered.filter((entry) => !dropped.has(entry.uuid));
      this.sink.steerDropped(session.id, lost.map((entry) => entry.turnKey));
    }
  }

  async answerApproval(session: Session, itemId: string, decision: ApprovalDecision) {
    const runtime = this.runtimes.get(session.id);
    const pending = runtime?.approvals.get(itemId);
    if (!runtime || !pending) {
      return false;
    }
    runtime.approvals.delete(itemId);
    if (pending.toolName === "ExitPlanMode") {
      // Going ahead leaves plan mode for the session's access; otherwise Claude keeps planning.
      if (decision === "accept") {
        runtime.planning = false;
        const mode = PERMISSION_MODE[runtime.access];
        pending.resolve({ behavior: "allow", updatedInput: pending.input, updatedPermissions: [{ type: "setMode", mode, destination: "session" }] });
        void runtime.query.setPermissionMode(mode).catch(() => undefined);
      } else {
        pending.resolve({ behavior: "deny", message: "The user wants to refine the plan before going ahead. Stop here and wait for their next message." });
      }
    } else if (decision === "accept") {
      pending.resolve({ behavior: "allow", updatedInput: pending.input });
    } else {
      pending.resolve({ behavior: "deny", message: "The user declined this action." });
      const declined = runtime.mapper.markDeclined(pending.toolUseId);
      if (declined) {
        this.sink.upsertItem(session.id, declined);
      }
    }
    this.sink.upsertItem(session.id, { ...pending.item, decision });
    runtime.children.approval(pending.agentId, { ...pending.item, decision }, false);
    if (!pending.agentId && ![...runtime.approvals.values()].some(entry => !entry.agentId)) {
      this.sink.updateSession(session.id, { status: "running", activity: "응답 준비 중" });
    }
    return true;
  }

  private readonly childRecords = new Map<string, ClaudeChildren>();
  nativeTasks(session: Session) { return this.childRecords.get(session.id)?.list() ?? []; }
  private childrenFor(session: Session) {
    let children = this.childRecords.get(session.id);
    if (!children) {
      children = new ClaudeChildren(session.nativeSessionId, { query: () => null, publish: (tasks, source) => this.sink.nativeTasks?.(session.id, tasks, source), settled: () => undefined });
      this.childRecords.set(session.id, children);
    }
    return children;
  }
  async refreshNativeTasks(session: Session, work: Work) { return this.childrenFor(session).refresh(work.cwd); }
  async controlNativeTask(session: Session, _work: Work, target: NativeTaskIdentity, command: NativeTaskControl) { await this.childrenFor(session).control(target, command); }
  async nativeTaskHistory(session: Session, work: Work, target: NativeTaskIdentity) { return this.childrenFor(session).history(target, work.cwd); }

  async shutdown() {
    this.closing = true;
    this.loginProcess?.kill();
    this.loginProcess = null;
    for (const runtime of this.runtimes.values()) {
      runtime.input.close();
      runtime.query.close();
    }
    this.runtimes.clear();
  }
}

/** 0.6.2 D: one MCP server as Claude Code reports it (`mcpServerStatus()`), without its config or tools. */
export type ClaudeMcpRow = { name: string; status: "connected" | "failed" | "needs-auth" | "pending" | "disabled"; source: string | null; error: string | null; transport: string | null };

function claudeMcpRow(entry: import("@anthropic-ai/claude-agent-sdk").McpServerStatus): ClaudeMcpRow {
  const type = (entry.config as { type?: unknown } | undefined)?.type;
  return {
    name: entry.name,
    status: entry.status,
    source: entry.source ?? entry.scope ?? null,
    // The engine's own one-line reason (a failure): first line, clipped; never the server's config.
    error: entry.error ? String(entry.error).split("\n")[0]!.slice(0, 300) : null,
    transport: type === "claudeai-proxy" ? "connector" : typeof type === "string" ? type : null,
  };
}

/** A promise or a refusal at `end` (epoch ms). */
function within<T>(promise: Promise<T>, end: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Claude Code가 제때 답하지 않았습니다.")), Math.max(1, end - Date.now())); })]).finally(() => clearTimeout(timer));
}

/** Base64 limits of the Messages API: larger files go by path, and Claude Code reads them itself. */
const IMAGE_INLINE = 3_750_000;
const PDF_INLINE = 20_000_000;

/** A request with its files: pictures and PDFs as content blocks, anything else named by path. */
export function claudeContent(text: string, files: AttachedFile[]): SDKUserMessage["message"]["content"] {
  if (!files.length) return text;
  const blocks: Exclude<SDKUserMessage["message"]["content"], string> = [];
  const named: AttachedFile[] = [];
  for (const file of files) {
    const size = statSync(file.path).size;
    if (isImage(file.mime) && size <= IMAGE_INLINE) {
      const media = file.mime as "image/png" | "image/jpeg" | "image/webp" | "image/gif";
      blocks.push({ type: "image", source: { type: "base64", media_type: media, data: readFileSync(file.path).toString("base64") } });
    } else if (file.mime === "application/pdf" && size <= PDF_INLINE) {
      blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: readFileSync(file.path).toString("base64") }, title: file.name });
    } else {
      named.push(file);
    }
  }
  return [...blocks, { type: "text", text: mentionFiles(text, named) }];
}

/** What a conversation is called: the user's title, else Claude Code's summary or first request. */
function titleOf(info: { customTitle?: string; summary: string; firstPrompt?: string }) {
  return (info.customTitle ?? info.summary ?? info.firstPrompt ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || "제목 없음";
}

/** Terminal escapes (colours, OSC 8 links) out of an engine's output. */
export function plainText(text: string) {
  return text.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "").replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, "");
}

/** The address `claude auth login` prints for when the browser did not open. */
export function loginAddress(output: string): string | null {
  const text = plainText(output);
  const line = text.split(/\r?\n/).find((entry) => /https?:\/\//.test(entry));
  const url = line ? /https?:\/\/\S+/.exec(line)?.[0] ?? null : null;
  return url && isWebAddress(url) ? url : null;
}

/** Why the login failed, as the engine said it (one short line). */
export function loginFailure(output: string): string | null {
  const lines = plainText(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const line = [...lines].reverse().find((entry) => /fail|error|invalid|denied|expired/i.test(entry));
  return line ? line.slice(0, 200) : null;
}
