import type { AccessMode, ApprovalDecision, EngineCommand, ModelOption, ProviderStatus, Session, UsageWindow, Work, NativeTaskControl, NativeTaskIdentity } from "@workbench/contracts";
import { CodexRpc, mapPlanSteps, mapThreadItem, type RpcNotification, type RpcServerRequest } from "@workbench/provider-codex";
import type { AgentMessageDeltaNotification } from "@workbench/provider-codex/src/generated/v2/AgentMessageDeltaNotification.ts";
import type { CommandExecutionRequestApprovalParams } from "@workbench/provider-codex/src/generated/v2/CommandExecutionRequestApprovalParams.ts";
import type { ErrorNotification } from "@workbench/provider-codex/src/generated/v2/ErrorNotification.ts";
import type { FileChangeRequestApprovalParams } from "@workbench/provider-codex/src/generated/v2/FileChangeRequestApprovalParams.ts";
import type { GetAccountRateLimitsResponse } from "@workbench/provider-codex/src/generated/v2/GetAccountRateLimitsResponse.ts";
import type { GetAccountResponse } from "@workbench/provider-codex/src/generated/v2/GetAccountResponse.ts";
import type { ItemCompletedNotification } from "@workbench/provider-codex/src/generated/v2/ItemCompletedNotification.ts";
import type { ItemStartedNotification } from "@workbench/provider-codex/src/generated/v2/ItemStartedNotification.ts";
import type { ReasoningEffort } from "@workbench/provider-codex/src/generated/ReasoningEffort.ts";
import type { ConfigReadResponse } from "@workbench/provider-codex/src/generated/v2/ConfigReadResponse.ts";
import type { ModelListResponse } from "@workbench/provider-codex/src/generated/v2/ModelListResponse.ts";
import type { ModelProviderCapabilitiesReadResponse } from "@workbench/provider-codex/src/generated/v2/ModelProviderCapabilitiesReadResponse.ts";
import type { ThreadReadResponse } from "@workbench/provider-codex/src/generated/v2/ThreadReadResponse.ts";
import type { ThreadSettingsUpdatedNotification } from "@workbench/provider-codex/src/generated/v2/ThreadSettingsUpdatedNotification.ts";
import type { LoginAccountResponse } from "@workbench/provider-codex/src/generated/v2/LoginAccountResponse.ts";
import type { PermissionsRequestApprovalParams } from "@workbench/provider-codex/src/generated/v2/PermissionsRequestApprovalParams.ts";
import type { RateLimitSnapshot } from "@workbench/provider-codex/src/generated/v2/RateLimitSnapshot.ts";
import type { ReasoningSummaryTextDeltaNotification } from "@workbench/provider-codex/src/generated/v2/ReasoningSummaryTextDeltaNotification.ts";
import type { ThreadStartResponse } from "@workbench/provider-codex/src/generated/v2/ThreadStartResponse.ts";
import type { TurnCompletedNotification } from "@workbench/provider-codex/src/generated/v2/TurnCompletedNotification.ts";
import type { TurnPlanUpdatedNotification } from "@workbench/provider-codex/src/generated/v2/TurnPlanUpdatedNotification.ts";
import type { TurnStartResponse } from "@workbench/provider-codex/src/generated/v2/TurnStartResponse.ts";
import type { UserInput } from "@workbench/provider-codex/src/generated/v2/UserInput.ts";
import type { SkillsListResponse } from "@workbench/provider-codex/src/generated/v2/SkillsListResponse.ts";
import type { ThreadListResponse } from "@workbench/provider-codex/src/generated/v2/ThreadListResponse.ts";
import type { ThreadForkResponse } from "@workbench/provider-codex/src/generated/v2/ThreadForkResponse.ts";
import { codexHistory, type CodexTurn } from "../imports.ts";
import type { TurnStartedNotification } from "@workbench/provider-codex/src/generated/v2/TurnStartedNotification.ts";
import type { McpServerElicitationRequestParams } from "@workbench/provider-codex/src/generated/v2/McpServerElicitationRequestParams.ts";
import type { AskForApproval } from "@workbench/provider-codex/src/generated/v2/AskForApproval.ts";
import type { Config } from "@workbench/provider-codex/src/generated/v2/Config.ts";
import type { SandboxMode } from "@workbench/provider-codex/src/generated/v2/SandboxMode.ts";
import type { SandboxPolicy } from "@workbench/provider-codex/src/generated/v2/SandboxPolicy.ts";
import type { ThreadTokenUsageUpdatedNotification } from "@workbench/provider-codex/src/generated/v2/ThreadTokenUsageUpdatedNotification.ts";
import { launchEnv, resolveCodex, type ResolvedBinary } from "../binaries.ts";
import { billingVarsIn } from "../engine-env.ts";
import { codexAccountInfo } from "../engine-login.ts";
import { openUrl } from "../open-url.ts";
import type { AccountLoginCompletedNotification } from "@workbench/provider-codex/src/generated/v2/AccountLoginCompletedNotification.ts";
import { emptyStatus, type AdapterSink, type AttachedFile, type CodexLaunch, type EngineCli, type LoginStart, type NativeConversation, type PolicyHook, type ProviderAdapter, type ToolImage } from "./types.ts";
import { codexApprovalKey, codexChangePaths, codexRequest } from "../bots/policy-request.ts";
import { isImage, mentionFiles } from "../attachments.ts";
import type { BrowserEngineHooks } from "../browse.ts";
import { CodexChildren } from "./codex-children.ts";
import { spawnEngine } from "../resources/engine-scope.ts";
import { codexListed, codexThreadOverrides, engineChoice, narrows, planKey, toolPlan, type ToolPlan } from "../personal-tools.ts";
import { needsSignIn, signInCard } from "../sign-in-card.ts";

const CLIENT_VERSION = "0.1.0";

type PendingApproval = { rpcId: number | string; method: string; params: unknown; sessionId: string; recheck?: () => boolean };

const ACTIVITY: Record<string, string> = {
  agentMessage: "응답 작성 중",
  reasoning: "생각하는 중",
  commandExecution: "명령 실행 중",
  fileChange: "파일 수정 중",
  mcpToolCall: "도구 사용 중",
  webSearch: "웹 검색 중",
  contextCompaction: "대화를 압축하는 중",
  imageGeneration: "그림 그리는 중",
};

/** What each access means to Codex: when to ask, and the sandbox around commands. */
const ACCESS: Record<AccessMode, { approvalPolicy: AskForApproval; sandbox: SandboxMode }> = {
  ask: { approvalPolicy: "untrusted", sandbox: "workspace-write" },
  auto: { approvalPolicy: "on-request", sandbox: "workspace-write" },
  full: { approvalPolicy: "never", sandbox: "danger-full-access" },
};

/**
 * `roots`: folders writable besides the work folder (the agent browser's spool for its session).
 * `excludeTmp`: a vault in a temporary folder stays out of the writable roots (pkm-guard.ts).
 */
function sandboxPolicy(mode: SandboxMode, roots: string[] = [], excludeTmp = false): SandboxPolicy {
  if (mode === "danger-full-access") return { type: "dangerFullAccess" };
  if (mode === "read-only") return { type: "readOnly", networkAccess: false };
  return { type: "workspaceWrite", writableRoots: roots, networkAccess: false, excludeTmpdirEnvVar: excludeTmp, excludeSlashTmp: excludeTmp };
}

/** The access the user's own Codex settings give (config.toml approval_policy / sandbox_mode). */
export function configuredAccess(config: Pick<Config, "approval_policy" | "sandbox_mode"> | null | undefined): AccessMode | null {
  const approval = config?.approval_policy ?? null;
  const sandbox = config?.sandbox_mode ?? null;
  if (approval === "never" && sandbox === "danger-full-access") return "full";
  if (approval === "untrusted" || sandbox === "read-only") return "ask";
  return approval || sandbox ? "auto" : null;
}

function windowLabel(minutes: number | null): string {
  if (minutes === 300) return "5시간";
  if (minutes === 10080) return "주간";
  if (!minutes) return "한도";
  return minutes % 1440 === 0 ? `${minutes / 1440}일` : `${Math.round(minutes / 60)}시간`;
}

export function usageFromSnapshot(snapshot: RateLimitSnapshot | null | undefined): UsageWindow[] {
  if (!snapshot) {
    return [];
  }
  return [snapshot.primary, snapshot.secondary]
    .filter((window): window is NonNullable<typeof window> => window !== null)
    .map((window) => ({
      label: windowLabel(window.windowDurationMins),
      usedPercent: window.usedPercent,
      resetsAt: window.resetsAt ? window.resetsAt * 1000 : null,
    }));
}

/**
 * Picker options from `model/list`. The user's config.toml (`model`, `model_reasoning_effort`)
 * decides what "default" means, so it overrides the built-in default marks when it names a listed model.
 */
export function modelsFromList(list: ModelListResponse, configured?: { model: string | null; effort: string | null }): ModelOption[] {
  const options = list.data
    .filter((model) => !model.hidden)
    .map((model) => ({
      id: model.model || model.id,
      label: model.displayName || model.model,
      description: model.description || null,
      efforts: model.supportedReasoningEfforts.map((option) => option.reasoningEffort),
      defaultEffort: model.defaultReasoningEffort ?? null,
      isDefault: model.isDefault,
    }));
  const base = options.find((option) => option.id === configured?.model) ?? options.find((option) => option.isDefault);
  if (!base) return options;
  const effort = configured?.effort && base.efforts.includes(configured.effort) ? configured.effort : base.defaultEffort;
  return options.map((option) => (option.id === base.id ? { ...option, isDefault: true, defaultEffort: effort } : { ...option, isDefault: false }));
}

/** Read the whole current engine catalog; cursors and model ids are opaque. */
export async function currentModels(rpc: Pick<CodexRpc, "request">): Promise<ModelListResponse> {
  const data: ModelListResponse["data"] = [], cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: ModelListResponse = await rpc.request<ModelListResponse>("model/list", { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) });
    data.push(...page.data);
    cursor = page.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error("Codex 모델 목록의 다음 페이지를 확인하지 못했습니다.");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return { data: [...new Map(data.map(model => [model.model || model.id, model])).values()], nextCursor: null };
}

/**
 * Codex keeps a turn's model and effort for later turns, so every turn names them explicitly;
 * otherwise going back to "default" in the picker would silently keep the last override.
 */
export function turnSettings(session: Pick<Session, "model" | "effort">, models: ModelOption[]) {
  const chosen = (session.model && models.find((model) => model.id === session.model)) || (!session.model && models.find((model) => model.isDefault)) || null;
  return { model: session.model ?? chosen?.id ?? null, effort: session.effort ?? chosen?.defaultEffort ?? null };
}

/** An MCP elicitation that is a tool-call approval: Codex marks it, or it asks for nothing but yes/no. */
export function isToolApproval(params: McpServerElicitationRequestParams) {
  const meta = params._meta as { codex_approval_kind?: unknown } | null;
  if (meta && typeof meta === "object" && meta.codex_approval_kind === "mcp_tool_call") return true;
  if (params.mode !== "form") return false;
  const schema = params.requestedSchema as { properties?: Record<string, unknown> } | null;
  return !schema?.properties || Object.keys(schema.properties).length === 0;
}

/** How long the app-server stays idle when none of its conversations is on screen (A11). */
const OFF_SCREEN_IDLE_MS = 150_000;

export class CodexAdapter implements ProviderAdapter {
  readonly provider = "codex" as const;
  private rpc: CodexRpc | null = null;
  private ready: Promise<void> | null = null;
  private current: ProviderStatus = emptyStatus("codex");
  private readonly sink: AdapterSink;
  private readonly children: CodexChildren;
  /** Fixed by the environment for tests (WORKBENCH_CODEX_APPROVAL / _SANDBOX); otherwise per session. */
  private readonly forced: { approvalPolicy?: string; sandbox?: string };
  /** threadId -> what its turns run with now: access, vault guard and browser roots ("plan" for a turn that only plans) */
  private readonly threadAccess = new Map<string, string>();
  private readonly extraToolInstructions = new Map<string, string>();
  private readonly browserInstructions = new Map<string, string>();
  /** cwd -> skills Codex found there (name -> path), for "/name" requests */
  private readonly skills = new Map<string, Map<string, { name: string; description: string; path: string }>>();
  /** sessionId -> the access the user last set (approvals arriving meanwhile follow it) */
  private readonly sessionAccess = new Map<string, AccessMode>();
  /** threads compacting on request (their turn is not a reply) */
  private readonly compacting = new Set<string>();
  /** model_auto_compact_token_limit from the user's settings, when set */
  private compactLimit: number | null = null;
  /** threadId -> sessionId */
  private readonly threads = new Map<string, string>();
  /** threadIds resumed or started in this app-server process */
  private readonly loaded = new Set<string>();
  /** threadId -> active turn id */
  private readonly activeTurns = new Map<string, string>();
  /** threadId -> the request its running turn answers */
  private readonly turnRequests = new Map<string, string>();
  /** The app is closing: an app-server it stops does not end the turns here (the next start does). */
  private closing = false;
  private readonly interrupting = new Set<string>();
  /** threadId -> steered requests (turn keys) Codex has not yet taken into the conversation */
  private readonly steers = new Map<string, string[]>();
  /** threadId -> user messages Codex recorded in the running turn (the first is the request itself) */
  private readonly userMessages = new Map<string, number>();
  /** approval item id -> pending server request */
  private readonly approvals = new Map<string, PendingApproval>();
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly idleMs: number;
  /** The app-server stops after this when none of its conversations is on screen (A11). */
  private readonly offScreenIdleMs: number;
  /**
   * The person's own tools for Codex (0.6.2 C, engine-prefs.ts): off by default in the public build (owner,
   * 2026-11-16); a boolean is 0.5.3's switch (tests).
   */
  private readonly personalTools: () => boolean | import("@workbench/contracts").PersonalEngineChoice;
  /** The conversations some window shows now. */
  private shown: ReadonlySet<string> = new Set();
  /** The idle stop after use (not the short one after a status read): when it started counting. */
  private idleSince: number | null = null;
  /** The engine as last found (how to start it). */
  private binary: ResolvedBinary | null = null;
  /** A login waiting for the browser: its id (to cancel it) and when it gives up. */
  private pendingLogin: { loginId: string; timer: NodeJS.Timeout } | null = null;
  private readonly browser: BrowserEngineHooks | null;

  private readonly launch: CodexLaunch | null;

  /** The approval broker (0.5.7 B2); absent (tests): exactly 0.5.6. */
  private readonly policy: PolicyHook | null;
  /** fileChange item id -> the paths it changes (from `item/started`, which comes before its approval); only with a broker. */
  private readonly fileChanges = new Map<string, string[]>();
  /** threadId -> running MCP calls (item id -> server and tool); only with a broker. */
  private readonly mcpCalls = new Map<string, Map<string, { server: string; tool: string }>>();
  /** Command approvals already put to the broker (item + approval id): asked again = a retry outside the sandbox. */
  private readonly askedApprovals = new Set<string>();
  /** sessionId -> its work folder (relative paths in an approval are taken against it). */
  private readonly sessionCwd = new Map<string, string>();

  constructor(sink: AdapterSink, options?: { approvalPolicy?: string; sandbox?: string; idleMs?: number; offScreenIdleMs?: number; browser?: BrowserEngineHooks | null; launch?: CodexLaunch; personalTools?: () => boolean | import("@workbench/contracts").PersonalEngineChoice; policy?: PolicyHook | null }) {
    this.sink = sink;
    this.personalTools = options?.personalTools ?? (() => false);
    this.current = { ...this.current, personalTools: engineChoice(this.personalTools()).on };
    this.children = new CodexChildren({ rpc: () => this.rpc, root: id => this.threads.get(id), request: id => this.turnRequests.get(id) ?? null, publish: (id, tasks, source) => this.sink.nativeTasks?.(id, tasks, source) });
    this.forced = { approvalPolicy: options?.approvalPolicy, sandbox: options?.sandbox };
    this.idleMs = options?.idleMs ?? 10 * 60_000;
    this.offScreenIdleMs = Math.min(this.idleMs, options?.offScreenIdleMs ?? OFF_SCREEN_IDLE_MS);
    this.browser = options?.browser ?? null;
    this.launch = options?.launch ?? null;
    this.policy = options?.policy ?? null;
  }

  /**
   * The access Codex is run with: under a grant (0.5.7 B2) 자동 becomes Codex's `untrusted` policy (as 묻기), so every
   * command that is not a known read-only one and every patch reaches the gateway, where the broker answers by the grant.
   */
  private runAccess(session: Session & { access: AccessMode }): AccessMode {
    return session.access === "auto" && this.policy?.governed(session.id) ? "ask" : session.access;
  }

  /**
   * The app-server is only kept while Codex is in use. When nothing runs and no approval is
   * pending it is stopped; the next request starts it again and resumes the same threads.
   */
  /**
   * The idle stop after use: after `idleMs` (10 min) while one of its conversations is on screen, after
   * `offScreenIdleMs` (2.5 min) when none is (A11), counted from when it went idle.
   */
  private scheduleIdle(since = Date.now()) {
    const onScreen = [...this.threads.values()].some((sessionId) => this.shown.has(sessionId));
    const limit = onScreen ? this.idleMs : this.offScreenIdleMs;
    this.scheduleIdleStop(Math.max(0, since + limit - Date.now()));
    this.idleSince = since;
  }

  private engineIdle() {
    return this.activeTurns.size === 0 && !this.children.hasActive() && this.approvals.size === 0 && !this.pendingLogin && this.mcpLogins.size === 0;
  }

  /** The choice changed: the status says so; an idle app-server stops so threads are resumed with it. */
  personalToolsChanged() {
    this.publish({ personalTools: engineChoice(this.personalTools()).on });
    this.closeIdleEngines();
  }

  /**
   * A thread's config overrides (0.6.2 C: personal-tools.ts decides). Without the person's tools each MCP server the
   * effective config names (the person's config.toml and the project's) is turned off for the thread, and hooks too;
   * with them only the servers switched off, and hooks unless kept. Null: nothing to pass.
   */
  private async threadConfig(cwd: string, sessionId?: string): Promise<Record<string, boolean> | null> {
    // 0.5.7 B2 (fourth look F3): a thread started or resumed for a conversation under a grant (or unattended) leaves the
    // person's own MCP servers and hooks off, whatever the setting says; a local team member keeps its servers (0.5.8).
    const { plan, local } = this.toolPlanFor(sessionId);
    if (plan.personal && !local && plan.hooks && !plan.denied.length && !plan.only) return null;
    const config = await this.rpc?.request<ConfigReadResponse>("config/read", { cwd }).catch(() => null);
    let servers = (config?.config as { mcp_servers?: unknown } | undefined)?.mcp_servers as Record<string, unknown> | undefined;
    // Security review L2: without Codex's own reading, its own listing (`codex mcp list`), so a thread that must turn
    // servers off never starts with all of them for want of their names.
    if (!config) servers = await codexListed(this.cli());
    return codexThreadOverrides(plan, local, servers);
  }

  /**
   * 0.6.2 C/H1: what a conversation's thread runs with of the person's own tools — the ONE place Codex decides it
   * (personal-tools.ts `toolPlan`), and its key: a loaded thread started with another key is forked before reuse.
   */
  private toolPlanFor(sessionId?: string) {
    const local = Boolean(sessionId && this.policy?.localTools?.(sessionId));
    const plan = toolPlan(this.personalTools(), { local, concerned: Boolean(sessionId && this.policy?.concerns(sessionId)) });
    return { plan, local, key: `${local}|${planKey(plan)}` };
  }

  /**
   * thread/start or thread/resume with the overrides; a Codex that refuses a feature key (hooks, apps, plugins — older
   * versions do not know all of them) is asked again with the server switches only.
   */
  private async threadRequest(method: "thread/start" | "thread/resume" | "thread/fork", params: Record<string, unknown>, config: Record<string, boolean> | null) {
    const rpc = this.rpc!;
    if (!config) return rpc.request<ThreadStartResponse>(method, params);
    try {
      return await rpc.request<ThreadStartResponse>(method, { ...params, config });
    } catch (error) {
      if (!Object.keys(config).some((name) => name.startsWith("features.")) || !rpc.running) throw error;
      const servers = Object.fromEntries(Object.entries(config).filter(([name]) => !name.startsWith("features.")));
      return rpc.request<ThreadStartResponse>(method, { ...params, ...(Object.keys(servers).length ? { config: servers } : {}) });
    }
  }

  /** The one app-server, with the conversations whose threads it has loaded (B1). */
  engineProcesses() {
    const rpc = this.rpc;
    if (!rpc?.running) return [];
    const sessionIds = [...new Set([...this.loaded].map((threadId) => this.threads.get(threadId)).filter((id): id is string => Boolean(id)))];
    return [{ provider: "codex" as const, sessionIds, pid: rpc.pid, marker: null, idle: this.engineIdle() }];
  }

  /** "쉬는 엔진 지금 끄기": the app-server stops when nothing runs or waits on it; the next request resumes the threads. */
  closeIdleEngines() {
    if (!this.rpc?.running || !this.engineIdle()) return 0;
    this.cancelIdleStop();
    this.rpc.stop();
    return 1;
  }

  /** The window says which conversations are on screen: the idle stop gets the time that goes with it. */
  shownChanged(shown: ReadonlySet<string>) {
    this.shown = new Set(shown);
    if (this.idleTimer && this.idleSince !== null) this.scheduleIdle(this.idleSince);
  }

  private scheduleIdleStop(ms: number) {
    this.idleSince = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      // The login's callback server lives in the app-server: keep it while a login (also an MCP server's) waits.
      if (this.activeTurns.size === 0 && !this.children.hasActive() && this.approvals.size === 0 && !this.pendingLogin && this.mcpLogins.size === 0) {
        this.rpc?.stop();
      }
    }, ms);
  }

  private cancelIdleStop() {
    this.idleSince = null;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  async memberMcp(session: Session): Promise<import("@workbench/contracts").TeamMcpServer[] | null> {
    const threadId = session.nativeSessionId;
    if (!this.rpc?.running || !threadId || !this.loaded.has(threadId) || this.threads.get(threadId) !== session.id) return null;
    const states = { connected: "connected", starting: "pending", authenticationRequired: "needs_auth", failed: "failed", disabled: "disabled", cancelled: "failed", notStarted: "pending" } as const;
    const rows: import("@workbench/contracts").TeamMcpServer[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: import("@workbench/provider-codex/src/generated/v2/ListMcpServerStatusResponse.ts").ListMcpServerStatusResponse =
        await this.rpc.request("mcpServerStatus/list", { threadId, detail: "toolsAndAuthOnly", limit: 100, cursor }, 4000);
      rows.push(...page.data.map(({ name, runtimeStatus }) => ({ name, state: runtimeStatus && states[runtimeStatus] || "unknown" as const })));
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) return null;
      if (cursor) seen.add(cursor);
    } while (cursor && seen.size < 10);
    return cursor ? null : rows;
  }

  // ── 0.6.2 D: the person's MCP servers as Codex sees them (설정 › 연결, the key button) ──────────────────────────

  /** MCP sign-ins waiting for the browser (server name → its time limit): the app-server holds their callback. */
  private readonly mcpLogins = new Map<string, NodeJS.Timeout>();
  /** Told when an MCP sign-in ends (connections.ts reads the server's state again). */
  mcpLoginDone: ((name: string, success: boolean, error: string | null) => void) | null = null;

  /**
   * One request to the app-server outside a conversation: started if needed, and given back its idle stop after
   * (the after-use one when it had it, else the short one of a status read) unless something now keeps it.
   */
  private async outsideTurn<T>(work: (rpc: CodexRpc) => Promise<T>): Promise<T> {
    const since = this.idleTimer ? this.idleSince : null;
    try {
      for (let attempt = 0; ; attempt++) {
        await this.ensureRunning();
        const rpc = this.rpc!;
        try {
          return await work(rpc);
        } catch (error) {
          // An idle stop a moment ago (a changed choice closes idle engines): the request met the app-server on its
          // way out. Once more on a fresh one, after the old one has gone.
          if (attempt > 0 || !/app-server exited/.test(error instanceof Error ? error.message : String(error))) throw error;
          for (let waited = 0; rpc.running && waited < 5000; waited += 50) await new Promise((done) => setTimeout(done, 50));
          // Its exit cleared it here (onExit); one that has not gone is left alone.
          if (rpc.running) throw error;
        }
      }
    } finally {
      if (this.rpc?.running && this.engineIdle()) {
        if (since !== null) this.scheduleIdle(since);
        else this.scheduleIdleStop(60_000);
      }
    }
  }

  /** Codex's effective user config: its MCP servers (as config.toml has them) and whether its account connectors (`features.apps`) are on. */
  async mcpConfig(): Promise<{ servers: Record<string, unknown>; apps: boolean }> {
    return this.outsideTurn(async (rpc) => {
      const read = await rpc.request<ConfigReadResponse>("config/read", {});
      const config = read.config as { mcp_servers?: unknown; features?: { apps?: unknown } };
      // config/read leaves defaults out, and apps are on by default in Codex 0.153: on unless the config says false.
      return { servers: config.mcp_servers && typeof config.mcp_servers === "object" ? config.mcp_servers as Record<string, unknown> : {}, apps: config.features?.apps !== false };
    });
  }

  /**
   * Each server's state without a thread (`mcpServerStatus/list`): connection, sign-in and tool discovery. `names`: only
   * these servers (the ones the person has on) — the others are not contacted.
   */
  async mcpStatus(names?: string[]): Promise<CodexMcpRow[]> {
    return this.outsideTurn(async (rpc) => {
      const rows: CodexMcpRow[] = [];
      for (const serverName of names ?? [null]) {
        const seen = new Set<string>();
        let cursor: string | null = null;
        do {
          const page: import("@workbench/provider-codex/src/generated/v2/ListMcpServerStatusResponse.ts").ListMcpServerStatusResponse =
            await rpc.request("mcpServerStatus/list", { detail: "toolsAndAuthOnly", limit: 100, cursor, ...(serverName ? { serverName } : {}) }, 45_000);
          rows.push(...page.data.map(codexMcpRow));
          cursor = page.nextCursor;
          if (cursor && seen.has(cursor)) break;
          if (cursor) seen.add(cursor);
        } while (cursor && seen.size < 10);
      }
      return rows;
    });
  }

  /**
   * An MCP server's own OAuth sign-in (`mcpServer/oauth/login`): the address for the person's browser — opened by the
   * screen on their click, never here. The app-server is kept for ten minutes while it waits for the browser.
   */
  async mcpLogin(name: string): Promise<{ url: string }> {
    return this.outsideTurn(async (rpc) => {
      const { authorizationUrl } = await rpc.request<{ authorizationUrl: string }>("mcpServer/oauth/login", { name }, 30_000);
      clearTimeout(this.mcpLogins.get(name));
      this.mcpLogins.set(name, setTimeout(() => this.mcpLoginCompleted({ name, success: false, error: "로그인을 기다리다 멈췄습니다. 다시 눌러 주세요." }), 10 * 60_000));
      return { url: authorizationUrl };
    });
  }

  private mcpLoginCompleted(params: { name?: string; success?: boolean; error?: string }) {
    const name = typeof params.name === "string" ? params.name : "";
    const timer = this.mcpLogins.get(name);
    if (timer) clearTimeout(timer);
    this.mcpLogins.delete(name);
    this.mcpLoginDone?.(name, params.success === true, params.error ? String(params.error).split("\n")[0]!.slice(0, 300) : null);
    if (this.rpc?.running && this.engineIdle()) this.scheduleIdleStop(60_000);
  }

  /** Servers Codex said need their sign-in again (`mcpServer/startupStatus/updated`, reauthenticationRequired). */
  private readonly reauth = new Set<string>();

  /**
   * 0.6.2 E1: a sign-in card when an MCP call failed because its server needs a sign-in (a 401-shaped error, or a
   * server Codex already said needs one). Only the card: the person presses 다시 로그인 and says 계속.
   */
  private watchSignIn(sessionId: string, threadId: string, item: unknown) {
    const call = item as { status?: string; server?: string; error?: { message?: string } | null };
    if (call.status !== "failed" || typeof call.server !== "string" || !call.server) return;
    if (needsSignIn(call.error?.message) || this.reauth.has(call.server)) this.sink.upsertItem(sessionId, signInCard("codex", call.server, this.activeTurns.get(threadId) ?? threadId));
  }

  /** Codex's account connectors (`app/list`, experimental; only asked when `features.apps` is on). */
  async accountApps(): Promise<{ id: string; name: string; installUrl: string | null; enabled: boolean; accessible: boolean }[]> {
    return this.outsideTurn(async (rpc) => {
      const page = await rpc.request<{ data: { id: string; name: string; installUrl: string | null; isEnabled: boolean; isAccessible: boolean }[] }>("app/list", { limit: 100 }, 30_000);
      return page.data.map((app) => ({ id: app.id, name: app.name, installUrl: app.installUrl, enabled: app.isEnabled, accessible: app.isAccessible }));
    });
  }

  status() {
    return this.current;
  }

  async init() {
    // Read login and usage once, then let the engine go idle until Codex is actually used.
    await this.ensureRunning().catch(() => undefined);
    this.scheduleIdleStop(60_000);
  }

  private publish(patch: Partial<ProviderStatus>) {
    this.current = { ...this.current, ...patch };
    this.sink.providerStatus(this.current);
  }

  private ensureRunning(): Promise<void> {
    this.cancelIdleStop();
    if (this.rpc?.running && this.ready) {
      return this.ready;
    }
    this.ready = (async () => {
      const binary = await resolveCodex();
      this.binary = binary;
      if (!binary) {
        this.publish({ installed: false, binary: null, binarySource: null, origin: null, version: null, error: "codex를 찾지 못했습니다." });
        throw new Error("codex를 찾지 못했습니다.");
      }
      this.publish({ installed: true, binary: binary.path, binarySource: binary.source, origin: binary.origin, version: binary.version, billingVars: billingVarsIn(), error: null });
      // On Linux with user scopes the app-server starts in a scope of its own (resources/engine-scope.ts): an
      // OOM kill ends it, not the app. It serves every Codex conversation, so no per-conversation cap here.
      const rpc = new CodexRpc({
        binary: binary.command,
        prefixArgs: binary.args,
        // Behind the fail-safe (a start that fails through the wrapper is started plainly, once).
        spawn: (command, args, options) => spawnEngine(command, args, options, "codex", false),
        // The agent browser's playwright-cli on PATH; commands find their session by CODEX_THREAD_ID.
        env: launchEnv(binary, { paths: this.browser?.pathDirs() }),
        onNotification: (notification) => this.onNotification(notification),
        onServerRequest: (request) => this.onServerRequest(request),
        onExit: (code, stderr) => this.onExit(rpc, code, stderr),
      });
      this.rpc = rpc;
      this.loaded.clear();
      rpc.start();
      await rpc.request("initialize", {
        clientInfo: { name: "achmage_workbench", title: "Achmage Workbench", version: CLIENT_VERSION },
        capabilities: { experimentalApi: false, requestAttestation: false },
      });
      rpc.notify("initialized");
      await this.refreshStatus();
    })();
    this.ready.catch(() => {
      this.ready = null;
    });
    return this.ready;
  }

  /**
   * The app-server ended. A turn it was running still ends here, with its cause, so the gateway
   * settles what it left (the waiting requests stay, a changed working copy becomes a proposal) and
   * the session shows the error; the next request starts Codex again and resumes the thread.
   */
  private onExit(rpc: CodexRpc, code: number | null, stderr: string) {
    // One replaced meanwhile is not the one running the turns.
    if (this.rpc && this.rpc !== rpc) return;
    this.rpc = null;
    this.ready = null;
    const tail = stderr.split("\n").map((line) => line.trim()).filter(Boolean).at(-1)?.slice(0, 300);
    const error = `Codex 엔진이 종료되었습니다(${tail || `코드 ${code}`}).`;
    if (this.pendingLogin) {
      clearTimeout(this.pendingLogin.timer);
      this.pendingLogin = null;
      this.publish({ login: { state: "failed", url: null, userCode: null, acceptsCode: false, opened: false, message: "Codex 엔진이 종료되어 로그인을 멈췄습니다. 다시 눌러 주세요.", at: Date.now() } });
    }
    // MCP sign-ins waiting for the browser end with it (their callback lived in this app-server).
    for (const name of [...this.mcpLogins.keys()]) this.mcpLoginCompleted({ name, success: false, error: "Codex 엔진이 종료되어 로그인을 멈췄습니다. 다시 눌러 주세요." });
    for (const [threadId, sessionId] of this.threads) {
      if (!this.activeTurns.has(threadId) || this.closing) continue;
      const stopping = this.interrupting.has(threadId);
      for (const [itemId, pending] of this.approvals) {
        if (pending.sessionId !== sessionId) continue;
        this.approvals.delete(itemId);
        this.sink.upsertItem(sessionId, { ...this.approvalItem(itemId, pending), decision: "expired" });
      }
      // Steered requests Codex had not taken into the conversation went with it.
      const dropped = this.steers.get(threadId) ?? [];
      if (dropped.length) this.sink.steerDropped(sessionId, dropped);
      if (!stopping) {
        this.sink.upsertItem(sessionId, {
          kind: "notice",
          id: `exit:${Date.now()}`,
          level: "error",
          text: "Codex 엔진이 종료되어 응답이 끊겼습니다. 다시 보내면 이어서 진행합니다.",
          at: Date.now(),
        });
      }
      // A compaction asked for by the user is not a reply: no end line under the last request.
      if (!this.compacting.has(threadId)) {
        this.sink.upsertItem(sessionId, {
          kind: "turnEnd",
          id: `end:${this.activeTurns.get(threadId)}`,
          status: stopping ? "interrupted" : "failed",
          cause: stopping ? "stop" : "crash",
          durationMs: null,
          at: Date.now(),
          requestId: this.turnRequests.get(threadId) ?? null,
        });
      }
      this.sink.updateSession(sessionId, { status: "idle", activity: null, lastError: stopping ? null : error });
    }
    this.children.disconnected();
    for (const [itemId, pending] of this.approvals) this.sink.upsertItem(pending.sessionId, { ...this.approvalItem(itemId, pending), decision: "expired" });
    this.activeTurns.clear();
    this.approvals.clear();
    this.turnRequests.clear();
    this.interrupting.clear();
    this.compacting.clear();
    this.steers.clear();
    this.userMessages.clear();
  }

  async refreshStatus(forceCatalog = false): Promise<ProviderStatus> {
    if (forceCatalog && this.rpc?.running && this.engineIdle()) {
      const previous = this.rpc, next = await resolveCodex();
      if (next && previous === this.rpc && this.engineIdle() && (next.path !== this.binary?.path || next.version !== this.binary.version)) {
        this.cancelIdleStop();
        this.rpc = null;
        this.ready = null;
        previous.stop();
      }
    }
    if (!this.rpc?.running) {
      // Explicit refresh: start briefly to read account and usage.
      await this.ensureRunning().catch(() => undefined);
      this.scheduleIdleStop(60_000);
    }
    const rpc = this.rpc;
    if (!rpc?.running) {
      return this.current;
    }
    try {
      const account = await rpc.request<GetAccountResponse>("account/read", { refreshToken: false });
      const login = codexAccountInfo(account);
      const loggedIn = Boolean(login?.signedIn);
      if (!login?.signedIn || login.account !== this.current.account || login.method !== this.current.loginMethod) this.publish({ models: [], catalog: null });
      this.publish(
        login?.signedIn
          ? { loggedIn, loginMethod: login.method, account: login.account ?? (login.method === "metered" ? "API 키" : null), plan: login.plan }
          : { loggedIn, loginMethod: null, account: null, plan: null },
      );
      // The user's own settings decide what a session's default access is, and when Codex compacts.
      const config = await rpc.request<ConfigReadResponse>("config/read", {}).catch(() => null);
      this.compactLimit = config?.config.model_auto_compact_token_limit ? Number(config.config.model_auto_compact_token_limit) : null;
      this.publish({ configuredAccess: configuredAccess(config?.config) });
      // Whether its built-in image tool can draw here ("그림"); unknown when Codex does not say.
      const capabilities = await rpc.request<ModelProviderCapabilitiesReadResponse>("modelProvider/capabilities/read", {}).catch(() => null);
      this.publish({ imageGeneration: capabilities ? capabilities.imageGeneration : null });
      if (loggedIn) {
        // Refresh even when an earlier catalog exists. Usage lookup failures must
        // not hide a newly available model or prevent this account's model lookup.
        const models = await currentModels(rpc);
        this.publish({ models: modelsFromList(models, { model: config?.config.model ?? null, effort: config?.config.model_reasoning_effort ?? null }), catalog: { source: "Codex model/list", checkedAt: Date.now() }, error: null });
        const limits = await rpc.request<GetAccountRateLimitsResponse>("account/rateLimits/read", undefined).catch(() => null);
        if (limits) this.publish({ usage: usageFromSnapshot(limits.rateLimits), usageObservedAt: Date.now() });
      }
    } catch (error) {
      this.publish({ error: error instanceof Error ? error.message : String(error) });
    }
    return this.current;
  }

  /**
   * ChatGPT login through the app-server: it serves the browser's callback on this computer and
   * says when the login completed (`account/login/completed`). When its callback port is taken,
   * the device login gives an address and a code to type there instead.
   */
  async login(): Promise<LoginStart> {
    await this.ensureRunning();
    const rpc = this.rpc!;
    await this.cancelLogin().catch(() => undefined);
    let response: LoginAccountResponse;
    try {
      response = await rpc.request<LoginAccountResponse>("account/login/start", { type: "chatgpt" });
    } catch {
      response = await rpc.request<LoginAccountResponse>("account/login/start", { type: "chatgptDeviceCode" });
    }
    const url = response.type === "chatgpt" ? response.authUrl : response.type === "chatgptDeviceCode" ? response.verificationUrl : null;
    const loginId = response.type === "chatgpt" || response.type === "chatgptDeviceCode" ? response.loginId : null;
    if (!url || !loginId) {
      void this.refreshStatus();
      return { url: null, message: "로그인을 시작했습니다." };
    }
    const userCode = response.type === "chatgptDeviceCode" ? response.userCode : null;
    // Ten minutes for the browser; then the login stops and can be started again.
    const timer = setTimeout(() => {
      if (this.pendingLogin?.loginId !== loginId) return;
      void this.cancelLogin();
      this.publish({ login: { state: "failed", url: null, userCode: null, acceptsCode: false, opened: false, message: "로그인을 기다리다 멈췄습니다. 다시 눌러 주세요.", at: Date.now() } });
    }, 10 * 60_000);
    this.pendingLogin = { loginId, timer };
    const opened = await openUrl(url);
    const message = userCode
      ? `브라우저에서 ChatGPT에 로그인한 뒤 코드 ${userCode}를 입력하세요.`
      : opened
        ? "브라우저에서 ChatGPT 로그인을 마치면 자동으로 연결됩니다."
        : "브라우저가 열리지 않았습니다. 아래 주소를 열어 로그인하세요.";
    this.publish({ login: { state: "waiting", url, userCode, acceptsCode: false, opened, message, at: Date.now() } });
    return { url, message };
  }

  async cancelLogin() {
    const pending = this.pendingLogin;
    if (!pending) return;
    this.pendingLogin = null;
    clearTimeout(pending.timer);
    await this.rpc?.request("account/login/cancel", { loginId: pending.loginId }).catch(() => undefined);
    if (this.current.login?.state === "waiting") this.publish({ login: null });
    this.scheduleIdleStop(60_000);
  }

  /** 로그아웃: the app-server's own account logout; the status then says signed out. */
  async logout() {
    await this.cancelLogin().catch(() => undefined);
    await this.ensureRunning();
    await this.rpc!.request("account/logout", undefined);
    this.publish({ loggedIn: false, loginMethod: null, account: null, plan: null, models: [], usage: [], login: null });
    this.scheduleIdleStop(60_000);
  }

  /** The browser came back: logged in (the status then names the account) or not. */
  private loginCompleted(params: AccountLoginCompletedNotification) {
    const pending = this.pendingLogin;
    // Codex also reports a login that was cancelled (by "로그인 그만두기" or a new login): only
    // the one waiting here changes what the screen says.
    if (!pending || (params.loginId && params.loginId !== pending.loginId)) {
      void this.refreshStatus();
      return;
    }
    clearTimeout(pending.timer);
    this.pendingLogin = null;
    this.publish({
      login: params.success
        ? { state: "done", url: null, userCode: null, acceptsCode: false, opened: true, message: "로그인했습니다.", at: Date.now() }
        : { state: "failed", url: null, userCode: null, acceptsCode: false, opened: true, message: `로그인하지 못했습니다${params.error ? `: ${params.error.slice(0, 200)}` : "."}`, at: Date.now() },
    });
    void this.refreshStatus().finally(() => this.scheduleIdleStop(60_000));
  }

  /** Look again after an install: the next start resolves the engine anew. */
  async locate() {
    if (!this.rpc?.running) {
      this.ready = null;
      await this.refreshStatus();
    }
  }

  cli(): EngineCli | null {
    const binary = this.binary;
    return binary ? { command: binary.command, args: binary.args, env: launchEnv(binary) } : null;
  }

  /** Approval and sandbox for an access, unless the environment fixes them (tests); read-only where the work folder overlaps the vault. */
  private policyFor(access: AccessMode, readOnly = false) {
    return {
      approvalPolicy: (this.forced.approvalPolicy ?? ACCESS[access].approvalPolicy) as AskForApproval,
      sandbox: (this.forced.sandbox ?? (readOnly && access !== "full" ? "read-only" : ACCESS[access].sandbox)) as SandboxMode,
    };
  }

  /** The context card and the vault guard of a session (pkm.ts), and the key that says when its turn policy changed. */
  private guardOf(session: Session & { access: AccessMode }, work: Work) {
    const extras = this.launch?.(session, work) ?? { instructions: null, readOnly: false, excludeTmp: false };
    return { ...extras, access: this.runAccess(session), key: `${this.runAccess(session)}|${extras.readOnly}|${extras.excludeTmp}` };
  }

  private readonly threadLocalTools = new Map<string, boolean>();
  /** threadId -> the tool plan it was started, resumed or forked with (security review H1). */
  private readonly threadPlans = new Map<string, { key: string; plan: ToolPlan }>();

  /**
   * A loaded thread runs with another plan than this request's (security review H1): one that loads less is always
   * forked before the request (refused while the thread is busy, below); one that only adds once nothing runs on it.
   */
  private replan(threadId: string, sessionId: string, now: { key: string; plan: ToolPlan }) {
    const before = this.threadPlans.get(threadId);
    if (!before) return true;
    if (before.key === now.key) return false;
    return narrows(before.plan, now.plan) || !(this.activeTurns.has(threadId) || this.children.hasActive(sessionId));
  }

  /** The session's thread, started or resumed in this app-server with the session's access. */
  private async threadFor(session: Session & { access: AccessMode }, work: Work) {
    let threadId = session.nativeSessionId;
    const guard = this.guardOf(session, work);
    // The thread starts without the temporary-folder exclusion (a mode cannot say it): the first turn passes it.
    const startKey = `${guard.access}|${guard.readOnly}|false`;
    const localTools = this.policy?.localTools?.(session.id) ?? false;
    // Security review H1: the plan is checked again before a loaded thread is reused — a request now under a grant or
    // nobody watching (or a narrowed choice) forks it with the new config, as a changed team permission does.
    const planNow = this.toolPlanFor(session.id);
    if (!threadId) {
      // Developer instructions given at the start stay in the thread's history (also across resumes).
      const browsing = this.browser?.instructions(session) ?? null;
      const extraTools = this.browser?.extraInstructions?.(session) ?? null;
      const instructions = [guard.instructions, browsing, extraTools].filter(Boolean).join("\n\n") || null;
      const started = await this.threadRequest("thread/start", {
        cwd: work.cwd,
        model: session.model,
        ...this.policyFor(guard.access, guard.readOnly),
        serviceName: "achmage_workbench",
        // A new session's context card (pkm.ts: its work, the vault rule, its pinned notes) and the agent
        // browser's instructions.
        ...(instructions ? { developerInstructions: instructions } : {}),
      }, await this.threadConfig(work.cwd, session.id));
      threadId = started.thread.id;
      if (extraTools) this.extraToolInstructions.set(threadId, extraTools);
      if (browsing) {
        this.browserInstructions.set(threadId, browsing);
        this.browser?.setTold(session.id, true);
      }
      this.sink.updateSession(session.id, { nativeSessionId: threadId, engineModel: started.model, engineEffort: started.reasoningEffort });
      this.loaded.add(threadId);
      this.threadAccess.set(threadId, `${startKey}|`);
    } else if (!this.loaded.has(threadId) || (this.threadLocalTools.get(threadId) ?? false) !== localTools || this.replan(threadId, session.id, planNow)) {
      const config = await this.threadConfig(work.cwd, session.id);
      const options = { threadId, cwd: work.cwd, ...this.policyFor(guard.access, guard.readOnly), excludeTurns: true };
      if (this.loaded.has(threadId)) {
        // Resuming a live Codex thread rejoins its existing MCP connections. Carry its
        // conversation into a native fork with the new configuration; other threads keep running.
        if (this.activeTurns.has(threadId) || this.children.hasActive(session.id)) throw new Error("Codex의 진행 중인 작업이 끝나면 새 팀 권한·연결 설정을 적용할 수 있습니다.");
        const previous = threadId;
        const fork = await this.threadRequest("thread/fork", options, config);
        threadId = fork.thread.id;
        this.sink.updateSession(session.id, { nativeSessionId: threadId, engineModel: fork.model, engineEffort: fork.reasoningEffort });
        this.loaded.delete(previous);
        this.threads.delete(previous);
        this.threadLocalTools.delete(previous);
        this.threadPlans.delete(previous);
        this.threadAccess.delete(previous);
        await this.rpc!.request("thread/unsubscribe", { threadId: previous }).catch(() => undefined);
      } else {
        await this.threadRequest("thread/resume", options, config);
      }
      this.loaded.add(threadId);
      this.threadAccess.set(threadId, `${startKey}|`);
    }
    this.threadLocalTools.set(threadId, localTools);
    this.threadPlans.set(threadId, { key: planNow.key, plan: planNow.plan });
    this.threads.set(threadId, session.id);
    this.sessionCwd.set(session.id, work.cwd);
    this.sessionAccess.set(session.id, session.access);
    return threadId;
  }

  async send(session: Session & { access: AccessMode; plan?: boolean }, work: Work, text: string, turnKey: string, files: AttachedFile[] = []) {
    await this.ensureRunning();
    const rpc = this.rpc!;
    const threadId = await this.threadFor(session, work);
    await this.tellBrowser(session, threadId);
    // Model and effort are per turn, so a change in the picker applies to the next message.
    const { model, effort } = turnSettings(session, this.current.models);
    // So is access: a change since the thread started is passed with the turn (and kept by Codex).
    // A turn that only plans reads without asking and changes nothing (read-only sandbox); otherwise
    // the vault guard may make it read-only or keep /tmp out, and the agent browser adds its spool.
    const guard = this.guardOf(session, work);
    const roots = session.plan ? [] : (this.browser?.writableRoots(session) ?? []);
    const policy = session.plan ? { approvalPolicy: "never" as AskForApproval, sandbox: "read-only" as SandboxMode } : this.policyFor(guard.access, guard.readOnly);
    const key = session.plan ? "plan" : `${guard.key}|${roots.join("\n")}`;
    const changed = this.threadAccess.get(threadId) !== key;
    this.threadAccess.set(threadId, key);
    const asked = await this.withSkill(text, work.cwd);
    // Noted before the turn starts: Codex may report its end before the answer to turn/start is read.
    this.turnRequests.set(threadId, turnKey);
    const response = await rpc
      .request<TurnStartResponse>("turn/start", {
        threadId,
        input: [...codexInput(session.plan ? `${PLAN_FIRST}\n\n${asked.text}` : asked.text, files), ...(asked.skill ? [asked.skill] : [])],
        ...(model ? { model } : {}),
        ...(effort ? { effort: effort as ReasoningEffort } : {}),
        ...(changed ? { approvalPolicy: policy.approvalPolicy, sandboxPolicy: sandboxPolicy(policy.sandbox, roots, guard.excludeTmp) } : {}),
      })
      .catch((error: unknown) => {
        this.turnRequests.delete(threadId);
        throw error;
      });
    this.activeTurns.set(threadId, response.turn.id);
    // Codex 0.160 sends no settings notification for per-turn overrides; read what the thread now uses.
    const sessionId = session.id;
    void rpc
      .request<ThreadReadResponse>("thread/read", { threadId })
      .then(({ thread }) => this.sink.updateSession(sessionId, { engineModel: thread.model, engineEffort: thread.reasoningEffort }))
      .catch(() => undefined);
  }

  /** "이 요청 전으로": Codex's own fork of the thread through the turn before that request. */
  async forkNative(session: Session & { access: AccessMode }, work: Work, keep: { turns: number; requests: number }) {
    await this.ensureRunning();
    const { thread } = await this.rpc!.request<ThreadReadResponse>("thread/read", { threadId: session.nativeSessionId!, includeTurns: true });
    // Counted by requests, not turns: a compaction is a turn of its own with none.
    let seen = 0;
    let last: string | null = null;
    for (const turn of thread.turns) {
      seen += turn.items.filter((item) => item.type === "userMessage").length;
      if (seen > keep.requests) break;
      last = turn.id;
    }
    if (!last) throw new Error("Codex 스레드에서 이 지점의 턴을 찾지 못했습니다.");
    const forked = await this.rpc!.request<ThreadForkResponse>("thread/fork", { threadId: session.nativeSessionId!, lastTurnId: last, cwd: work.cwd, ...this.policyFor(session.access) });
    return forked.thread.id;
  }

  /** "가져오기": Codex threads on this computer (terminal, IDE and app ones), newest first. */
  async listNative(query: string): Promise<NativeConversation[]> {
    await this.ensureRunning();
    const result = await this.rpc!.request<ThreadListResponse>("thread/list", {
      limit: 100,
      sortKey: "updated_at",
      archived: false,
      sourceKinds: ["cli", "vscode", "exec", "appServer"],
      ...(query.trim() ? { searchTerm: query.trim() } : {}),
    });
    return result.data.map((thread) => ({ nativeSessionId: thread.id, title: threadTitle(thread), cwd: String(thread.cwd), updatedAt: thread.updatedAt * 1000 }));
  }

  async nativeHistory(nativeSessionId: string) {
    await this.ensureRunning();
    const { thread } = await this.rpc!.request<ThreadReadResponse>("thread/read", { threadId: nativeSessionId, includeTurns: true });
    return { nativeSessionId, title: threadTitle(thread), cwd: String(thread.cwd), updatedAt: thread.updatedAt * 1000, items: codexHistory(thread.turns as unknown as CodexTurn[]) };
  }

  /** "/" in the input: the skills Codex finds for the work folder (enabled ones), and compact. */
  async commands(_session: Session, work: Work): Promise<EngineCommand[]> {
    const skills = await this.skillsFor(work.cwd, true);
    return [
      { name: "compact", description: "대화를 압축합니다", hint: null, kind: "command" },
      ...[...skills.values()].map((skill): EngineCommand => ({ name: skill.name, description: skill.description, hint: null, kind: "skill" })),
    ];
  }

  /** Skills by name for a folder (`skills/list`), remembered for turning "/name" into a skill input. */
  private async skillsFor(cwd: string, fresh = false) {
    const known = this.skills.get(cwd);
    if (known && !fresh) return known;
    await this.ensureRunning();
    const result = await this.rpc!.request<SkillsListResponse>("skills/list", { cwds: [cwd] });
    const skills = new Map<string, { name: string; description: string; path: string }>();
    for (const skill of result.data.flatMap((entry) => entry.skills)) {
      if (skill.enabled) skills.set(skill.name, { name: skill.name, description: skill.interface?.shortDescription ?? skill.shortDescription ?? skill.description, path: String(skill.path) });
    }
    this.skills.set(cwd, skills);
    return skills;
  }

  /** A request starting with "/name" of a skill: Codex's own form (`$name` and a skill input). */
  private async withSkill(text: string, cwd: string): Promise<{ text: string; skill: UserInput | null }> {
    const match = /^\/([^\s/]+)(?=\s|$)/.exec(text);
    if (!match) return { text, skill: null };
    const skill = (await this.skillsFor(cwd).catch(() => new Map<string, { name: string; path: string }>())).get(match[1]!);
    if (!skill) return { text, skill: null };
    return { text: `$${skill.name}${text.slice(match[0].length)}`, skill: { type: "skill", name: skill.name, path: skill.path } };
  }

  /**
   * Refresh actual guidance, not only the enabled flag: upgrades and binding a shared tab
   * change the tools while browsing stays enabled. Inject once before the next turn, including
   * resumed threads whose persisted boolean cannot identify which guidance they received.
   */
  private async tellBrowser(session: Session, threadId: string) {
    if (!this.browser) return;
    const extra = this.browser.extraInstructions?.(session);
    if (extra && this.extraToolInstructions.get(threadId) !== extra) {
      await this.rpc!.request("thread/inject_items", { threadId, items: [{ type: "message", role: "developer", content: [{ type: "input_text", text: extra }] }] });
      this.extraToolInstructions.set(threadId, extra);
    }
    // 0.6.2 B1 (contracts `browserOn`): on unless the person switched it off for this conversation.
    const want = session.browser !== false;
    const text = want ? this.browser.instructions(session) : this.browser.offNote(session);
    if (!text) return;
    if (this.browserInstructions.get(threadId) === text) return;
    if (!want && !this.browserInstructions.has(threadId) && !this.browser.told(session.id)) return;
    await this.rpc!.request("thread/inject_items", { threadId, items: [{ type: "message", role: "developer", content: [{ type: "input_text", text }] }] });
    this.browserInstructions.set(threadId, text);
    this.browser.setTold(session.id, want);
  }

  /** Put a request into the running turn (`turn/steer`); false when that turn is already over. */
  async steer(session: Session, _work: Work, text: string, turnKey: string, files: AttachedFile[] = []): Promise<boolean | "starting"> {
    const threadId = session.nativeSessionId;
    const turnId = threadId ? this.activeTurns.get(threadId) : undefined;
    if (!this.rpc || (threadId && this.interrupting.has(threadId))) return false;
    // 0.6.4 K1: the turn is asked for but Codex has not answered `turn/start` yet (or the thread is still being made).
    if (!threadId || !turnId) return "starting";
    // Noted before sending: Codex may record the message before its answer to the request arrives.
    this.steers.set(threadId, [...(this.steers.get(threadId) ?? []), turnKey]);
    try {
      await this.rpc.request("turn/steer", {
        threadId,
        expectedTurnId: turnId,
        input: codexInput(text, files),
        clientUserMessageId: turnKey,
      });
      return true;
    } catch {
      // The turn ended between the check and the request (expectedTurnId no longer matches).
      this.steers.set(threadId, (this.steers.get(threadId) ?? []).filter((key) => key !== turnKey));
      return false;
    }
  }

  async interrupt(session: Session) {
    const threadId = session.nativeSessionId;
    const turnId = threadId ? this.activeTurns.get(threadId) : undefined;
    if (!threadId || !turnId || !this.rpc) {
      this.sink.updateSession(session.id, { status: "idle", activity: null });
      return;
    }
    this.interrupting.add(threadId);
    this.sink.updateSession(session.id, { status: "interrupting", activity: "중단하는 중" });
    for (const [itemId, pending] of this.approvals) {
      if (pending.sessionId === session.id && (pending.params as { threadId?: string }).threadId === threadId) {
        await this.answerApproval(session, itemId, "decline");
      }
    }
    await this.rpc.request("turn/interrupt", { threadId, turnId });
  }

  /** Answer Codex; `shown`: the card is on screen and records the answer. */
  private respond(itemId: string, pending: PendingApproval, decision: ApprovalDecision, shown = true) {
    this.approvals.delete(itemId);
    if (pending.method === "item/permissions/requestApproval") {
      const params = pending.params as PermissionsRequestApprovalParams;
      const granted = decision === "accept" ? { ...(params.permissions.network ? { network: params.permissions.network } : {}), ...(params.permissions.fileSystem ? { fileSystem: params.permissions.fileSystem } : {}) } : {};
      this.rpc?.respond(pending.rpcId, { permissions: granted, scope: "turn" });
    } else if (pending.method === "mcpServer/elicitation/request") {
      this.rpc?.respond(pending.rpcId, decision === "accept" ? { action: "accept", content: {}, _meta: null } : { action: "decline", content: null, _meta: null });
    } else {
      this.rpc?.respond(pending.rpcId, { decision });
    }
    const item = { ...this.approvalItem(itemId, pending), decision };
    const threadId = (pending.params as { threadId?: string }).threadId;
    if (threadId) this.children.approval(threadId, item, false);
    if (shown) this.sink.upsertItem(pending.sessionId, item);
  }

  async recheckTeamApprovals(session: Session) {
    if (!this.rpc) return;
    for (const [id, pending] of this.approvals) {
      if (pending.sessionId !== session.id) continue;
      const thread = (pending.params as { threadId?: string }).threadId;
      const owner = session.nativeSessionId ?? thread;
      if (!thread || !owner || this.interrupting.has(thread) || this.interrupting.has(owner) || this.threadAccess.get(owner) === "plan") continue;
      if (pending.recheck?.()) await this.answerApproval(session, id, "accept");
    }
  }

  async answerApproval(session: Session, itemId: string, decision: ApprovalDecision) {
    const pending = this.approvals.get(itemId);
    if (!pending || pending.sessionId !== session.id || !this.rpc) {
      return false;
    }
    this.respond(itemId, pending, decision);
    const child = (pending.params as { threadId?: string }).threadId;
    const stillWaiting = [...this.approvals.values()].some((other) => other.sessionId === session.id && !this.children.owner((other.params as { threadId?: string }).threadId ?? ""));
    if (!child || !this.children.owner(child)) this.sink.updateSession(session.id, stillWaiting ? {} : { status: "running", activity: "응답 준비 중" });
    return true;
  }

  nativeTasks(session: Session) { return this.children.list(session.id); }
  async refreshNativeTasks(session: Session, work: Work) {
    if (!session.nativeSessionId) return [];
    await this.ensureRunning();
    // Register the existing parent for read-only child discovery; do not start a model turn.
    this.threads.set(session.nativeSessionId, session.id);
    try { return await this.children.refresh(session, work); }
    finally { if (!this.children.hasActive() && this.activeTurns.size === 0) this.scheduleIdle(); }
  }
  async controlNativeTask(session: Session & { access: AccessMode }, work: Work, target: NativeTaskIdentity, command: NativeTaskControl) {
    this.sessionAccess.set(session.id, session.access);
    await this.children.control(session, work, target, command, cwd => {
      const guard = this.guardOf(session, { ...work, cwd });
      const policy = this.policyFor(guard.access, guard.readOnly);
      return { ...policy, sandboxPolicy: sandboxPolicy(policy.sandbox, [], guard.excludeTmp) };
    });
  }
  async nativeTaskHistory(session: Session, work: Work, target: NativeTaskIdentity) {
    return this.children.history(session, work, target);
  }

  async shutdown() {
    this.closing = true;
    this.cancelIdleStop();
    if (this.pendingLogin) clearTimeout(this.pendingLogin.timer);
    this.pendingLogin = null;
    for (const timer of this.mcpLogins.values()) clearTimeout(timer);
    this.mcpLogins.clear();
    this.rpc?.stop();
  }

  private approvalItem(itemId: string, pending: PendingApproval) {
    const at = Date.now();
    if (pending.method === "item/commandExecution/requestApproval") {
      const params = pending.params as CommandExecutionRequestApprovalParams;
      return {
        kind: "approval" as const,
        id: itemId,
        title: "이 명령을 실행할까요?",
        detail: params.command ?? null,
        reason: params.reason ?? null,
        decision: null,
        at,
      };
    }
    if (pending.method === "item/fileChange/requestApproval") {
      const params = pending.params as FileChangeRequestApprovalParams;
      return {
        kind: "approval" as const,
        id: itemId,
        title: "파일을 변경할까요?",
        detail: params.grantRoot ?? null,
        reason: params.reason ?? null,
        decision: null,
        at,
      };
    }
    if (pending.method === "mcpServer/elicitation/request") {
      const params = pending.params as McpServerElicitationRequestParams;
      return {
        kind: "approval" as const,
        id: itemId,
        title: `${params.serverName} MCP 도구를 쓸까요?`,
        detail: params.message || null,
        reason: null,
        decision: null,
        at,
      };
    }
    const params = pending.params as PermissionsRequestApprovalParams;
    return {
      kind: "approval" as const,
      id: itemId,
      title: "추가 권한을 허용할까요?",
      detail: JSON.stringify(params.permissions),
      reason: params.reason,
      decision: null,
      at,
    };
  }

  /**
   * Codex recorded a user message in the running turn. A steered request carries the id it was
   * sent with; when Codex leaves that out, every message after the turn's own request is the
   * oldest steered one.
   */
  private tookSteer(threadId: string, clientId: string | null) {
    const seen = (this.userMessages.get(threadId) ?? 0) + 1;
    this.userMessages.set(threadId, seen);
    const pending = this.steers.get(threadId);
    if (!pending?.length) return;
    const index = clientId ? pending.indexOf(clientId) : seen > 1 ? 0 : -1;
    if (index >= 0) pending.splice(index, 1);
  }

  private onServerRequest(request: RpcServerRequest) {
    const params = (request.params ?? {}) as { threadId?: string };
    const sessionId = params.threadId ? this.threads.get(params.threadId) ?? this.children.owner(params.threadId) : undefined;
    const supported = [
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
      "item/permissions/requestApproval",
      "mcpServer/elicitation/request",
    ];
    if (!sessionId || !supported.includes(request.method)) {
      this.rpc?.respondError(request.id, `Achmage Workbench does not handle ${request.method}`);
      return;
    }
    // 0.5.7 B2: the broker answers first when it has something to say (a grant, or nobody there to ask). A form an MCP
    // server asks to be filled is not a permission: it is declined below as before.
    let recheck: (() => boolean) | undefined;
    const governed = this.policy?.governed(sessionId) ?? false;
    if (this.policy && (request.method !== "mcpServer/elicitation/request" || isToolApproval(request.params as McpServerElicitationRequestParams)) && this.policy.concerns(sessionId)) {
      const asked = codexRequest(request.method, request.params, this.sessionCwd.get(sessionId) ?? "/", {
        fileChanges: (itemId) => this.fileChanges.get(itemId) ?? null,
        mcpTool: (threadId, server) => { const calls = [...(this.mcpCalls.get(threadId)?.values() ?? [])].filter((call) => call.server === server); return calls.length === 1 ? calls[0]!.tool : null; },
        askedBefore: (key) => this.askedApprovals.has(key),
      });
      if (request.method === "item/commandExecution/requestApproval") {
        this.askedApprovals.add(codexApprovalKey(request.params));
        if (this.askedApprovals.size > 2000) this.askedApprovals.delete(this.askedApprovals.values().next().value!);
      }
      const decision = this.policy.decide(sessionId, asked);
      if (decision.decision !== "ask") {
        const itemId = `approval:${String(request.id)}`;
        const pending = { rpcId: request.id, method: request.method, params: request.params, sessionId };
        this.approvals.set(itemId, pending);
        // Not shown as a card: allowed by the grant runs as its own step; a refusal is the broker's one line.
        this.respond(itemId, pending, decision.decision === "allow" ? "accept" : "decline", false);
        return;
      }
      recheck = this.policy.pendingTeamApproval?.(sessionId, asked);
    }
    // A bare playwright-cli command: the agent browser asks by the session's access itself.
    if (!governed && request.method === "item/commandExecution/requestApproval") {
      const command = (request.params as CommandExecutionRequestApprovalParams).command;
      if (command && this.browser?.allowsCommand(sessionId, command)) {
        this.rpc?.respond(request.id, { decision: "accept" });
        return;
      }
    }
    // An MCP server may ask for a tool approval (an empty form Codex marks as such) or for real
    // input: a form with fields or a link to open. Only approvals can be answered here so far;
    // the rest is declined with a word on why, instead of failing silently.
    if (request.method === "mcpServer/elicitation/request" && !isToolApproval(request.params as McpServerElicitationRequestParams)) {
      const params = request.params as McpServerElicitationRequestParams;
      this.rpc?.respond(request.id, { action: "decline", content: null, _meta: null });
      this.sink.upsertItem(sessionId, {
        kind: "notice",
        id: `elicitation:${String(request.id)}`,
        level: "info",
        text: `${params.serverName} MCP 서버가 입력${params.mode === "url" ? "(링크 열기)" : ""}을 요청했지만 Workbench에서는 아직 받을 수 없어 거절했습니다: ${params.message}`,
        at: Date.now(),
      });
      return;
    }
    const itemId = `approval:${String(request.id)}`;
    const pending = { rpcId: request.id, method: request.method, params: request.params, sessionId, recheck };
    this.approvals.set(itemId, pending);
    // Switched to full access while this turn ran: the turn keeps its policy, so its remaining
    // approvals are answered here.
    if (this.sessionAccess.get(sessionId) === "full") {
      this.respond(itemId, pending, "accept", false);
      return;
    }
    const item = this.approvalItem(itemId, pending);
    const isChild = params.threadId ? this.children.approval(params.threadId, item, true) : false;
    this.sink.upsertItem(sessionId, item);
    if (!isChild) this.sink.updateSession(sessionId, { status: "awaitingApproval", activity: "승인 필요" });
  }

  /** What the broker needs to know of an item before its approval arrives: a patch's paths, a running MCP call's tool. */
  private noteForPolicy(threadId: string, item: { type: string; id: string }, started: boolean) {
    if (item.type === "fileChange") {
      if (started) {
        this.fileChanges.set(item.id, codexChangePaths(item));
        if (this.fileChanges.size > 500) this.fileChanges.delete(this.fileChanges.keys().next().value!);
      } else this.fileChanges.delete(item.id);
    } else if (item.type === "mcpToolCall") {
      const calls = this.mcpCalls.get(threadId) ?? new Map<string, { server: string; tool: string }>();
      const call = item as unknown as { server?: unknown; tool?: unknown };
      if (started && typeof call.server === "string" && typeof call.tool === "string") calls.set(item.id, { server: call.server, tool: call.tool });
      else calls.delete(item.id);
      if (calls.size > 50) calls.delete(calls.keys().next().value!);
      if (this.mcpCalls.size > 200 && !this.mcpCalls.has(threadId)) this.mcpCalls.delete(this.mcpCalls.keys().next().value!);
      if (calls.size) this.mcpCalls.set(threadId, calls); else this.mcpCalls.delete(threadId);
    }
  }

  /** Full access answers what was waiting; the next turns run with the new policy (see send). */
  async setAccess(session: Session & { access: AccessMode }) {
    this.sessionAccess.set(session.id, session.access);
    if (session.access !== "full") return;
    for (const [itemId, pending] of this.approvals) {
      if (pending.sessionId === session.id) this.respond(itemId, pending, "accept");
    }
    const stillWaiting = [...this.approvals.values()].some((other) => other.sessionId === session.id);
    if (!stillWaiting && session.status === "awaitingApproval") this.sink.updateSession(session.id, { status: "running", activity: "응답 준비 중" });
  }

  /** Compact the thread now (`thread/compact/start`); Codex also does so on its own when full. */
  async compact(session: Session & { access: AccessMode }, work: Work) {
    if (!session.nativeSessionId) return false;
    await this.ensureRunning();
    const threadId = await this.threadFor(session, work);
    this.compacting.add(threadId);
    this.sink.updateSession(session.id, { status: "running", activity: "대화를 압축하는 중", lastError: null });
    try {
      await this.rpc!.request("thread/compact/start", { threadId });
      return true;
    } catch (error) {
      this.compacting.delete(threadId);
      this.sink.updateSession(session.id, { status: "idle", activity: null });
      throw error;
    }
  }

  private onNotification({ method, params }: RpcNotification) {
    this.children.observe({ method, params });
    const threadId = (params as { threadId?: string } | undefined)?.threadId;
    const sessionId = threadId ? this.threads.get(threadId) : undefined;
    switch (method) {
      case "account/rateLimits/updated": {
        const usage = usageFromSnapshot((params as { rateLimits: RateLimitSnapshot }).rateLimits);
        if (usage.length) {
          this.publish({ usage, usageObservedAt: Date.now() });
        }
        return;
      }
      case "account/login/completed":
        this.loginCompleted(params as AccountLoginCompletedNotification);
        return;
      case "mcpServer/oauthLogin/completed":
        this.mcpLoginCompleted(params as { name?: string; success?: boolean; error?: string });
        return;
      case "mcpServer/startupStatus/updated": {
        // 0.6.2 E1: a server Codex could not start because its sign-in ran out; a failed call to it gets the card.
        const update = params as { name?: string; status?: string; failureReason?: string | null };
        if (typeof update.name !== "string") return;
        if (update.failureReason === "reauthenticationRequired") this.reauth.add(update.name);
        else if (update.status === "ready") this.reauth.delete(update.name);
        return;
      }
      case "account/updated":
        void this.refreshStatus();
        return;
    }
    if (threadId && this.children.owner(threadId)) {
      if (method === "turn/completed") {
        for (const [id, pending] of this.approvals) if ((pending.params as { threadId?: string }).threadId === threadId) {
          this.approvals.delete(id);
          this.sink.upsertItem(pending.sessionId, { ...this.approvalItem(id, pending), decision: "expired" });
        }
        if (!this.children.hasActive() && this.activeTurns.size === 0) this.scheduleIdle();
      }
      return;
    }
    if (!sessionId || !threadId) {
      return;
    }
    switch (method) {
      case "thread/settings/updated": {
        // Reported after a turn applies the picked model / effort.
        const { threadSettings } = params as ThreadSettingsUpdatedNotification;
        this.sink.updateSession(sessionId, { engineModel: threadSettings.model, engineEffort: threadSettings.effort });
        break;
      }
      case "turn/started": {
        const { turn } = params as TurnStartedNotification;
        this.activeTurns.set(threadId, turn.id);
        this.userMessages.set(threadId, 0);
        this.sink.updateSession(sessionId, { status: "running", activity: this.compacting.has(threadId) ? "대화를 압축하는 중" : "응답 준비 중", lastError: null });
        break;
      }
      case "thread/tokenUsage/updated": {
        // `last` is the latest request to the model: what the conversation takes up now.
        const { tokenUsage } = params as ThreadTokenUsageUpdatedNotification;
        this.sink.updateSession(sessionId, {
          context: { used: tokenUsage.last.totalTokens, window: tokenUsage.modelContextWindow, compactAt: this.compactLimit, at: Date.now() },
        });
        break;
      }
      case "item/started": {
        const { item } = params as ItemStartedNotification;
        if (this.policy) this.noteForPolicy(threadId, item, true);
        if (item.type === "userMessage") this.tookSteer(threadId, item.clientId);
        const mapped = mapThreadItem(item, Date.now(), true);
        if (mapped) {
          this.sink.upsertItem(sessionId, mapped);
        }
        if (ACTIVITY[item.type]) {
          this.sink.updateSession(sessionId, { activity: ACTIVITY[item.type] });
        }
        break;
      }
      case "item/completed": {
        const { item } = params as ItemCompletedNotification;
        if (this.policy) this.noteForPolicy(threadId, item, false);
        // A picture from the image tool: the gateway saves it into the work folder (imagegen.ts).
        if (item.type === "imageGeneration") {
          this.sink.image?.(sessionId, { id: item.id, status: item.status, result: item.result || null, savedPath: item.savedPath ?? null, revisedPrompt: item.revisedPrompt, failure: item.failure });
        }
        const mapped = mapThreadItem(item, Date.now(), false);
        if (mapped) {
          this.sink.upsertItem(sessionId, mapped);
        }
        // Pictures the step looked at or returned are shown under it in the conversation.
        if (item.type === "imageView") this.sink.toolImages(sessionId, item.id, [{ path: String(item.path) }]);
        if (item.type === "mcpToolCall" && item.result) this.sink.toolImages(sessionId, item.id, mcpImages(item.result.content));
        if (item.type === "mcpToolCall") this.watchSignIn(sessionId, threadId, item);
        break;
      }
      case "item/agentMessage/delta": {
        const delta = params as AgentMessageDeltaNotification;
        this.sink.delta(sessionId, delta.itemId, delta.delta);
        break;
      }
      case "item/reasoning/summaryTextDelta": {
        const delta = params as ReasoningSummaryTextDeltaNotification;
        this.sink.delta(sessionId, delta.itemId, delta.delta);
        break;
      }
      case "turn/plan/updated": {
        const plan = params as TurnPlanUpdatedNotification;
        this.sink.upsertItem(sessionId, {
          kind: "plan",
          id: `plan:${plan.turnId}`,
          steps: mapPlanSteps(plan.plan),
          at: Date.now(),
        });
        break;
      }
      case "error": {
        const notification = params as ErrorNotification;
        if (!notification.willRetry) {
          this.sink.upsertItem(sessionId, {
            kind: "notice",
            id: `error:${notification.turnId}`,
            level: "error",
            text: notification.error.message,
            at: Date.now(),
          });
        }
        break;
      }
      case "turn/completed": {
        const { turn } = params as TurnCompletedNotification;
        this.activeTurns.delete(threadId);
        const interrupted = this.interrupting.delete(threadId) || turn.status === "interrupted";
        // Steered requests Codex never took into the conversation were dropped with the turn.
        const dropped = this.steers.get(threadId) ?? [];
        this.steers.delete(threadId);
        this.userMessages.delete(threadId);
        // 0.6.4 K1: nobody stopped it — the turn simply ended first: they go as the next turn (not 「전해지지 않음」).
        if (dropped.length) this.sink.steerDropped(sessionId, dropped, false, !interrupted && turn.status === "completed");
        const status = interrupted ? "interrupted" : turn.status === "failed" ? "failed" : "completed";
        for (const [itemId, pending] of this.approvals) {
          if (pending.sessionId === sessionId && (pending.params as { threadId?: string }).threadId === threadId) {
            this.approvals.delete(itemId);
            this.sink.upsertItem(sessionId, { ...this.approvalItem(itemId, pending), decision: "expired" });
          }
        }
        // A compaction asked for by the user is not a reply: no end line under the last request.
        const requestId = this.turnRequests.get(threadId) ?? null;
        this.turnRequests.delete(threadId);
        if (!this.compacting.delete(threadId)) {
          this.sink.upsertItem(sessionId, {
            kind: "turnEnd",
            id: `end:${turn.id}`,
            status,
            ...(interrupted ? { cause: "stop" as const } : {}),
            durationMs: turn.durationMs,
            at: Date.now(),
            requestId,
          });
        }
        this.sink.updateSession(sessionId, {
          status: "idle",
          activity: null,
          lastError: status === "failed" ? turn.error?.message ?? "실패" : null,
        });
        void this.refreshStatus();
        if (this.activeTurns.size === 0) this.scheduleIdle();
        break;
      }
    }
  }
}

/** What a "계획 먼저" turn asks of Codex (the gateway then asks the user for the go-ahead). */
const PLAN_FIRST =
  "[계획 먼저] 이번 차례에는 파일을 바꾸거나 무엇을 실행해 고치지 마세요. 필요한 만큼 살펴본 뒤, 할 일을 단계별 계획으로 제시하고 멈추세요. 사용자가 계획을 확인하면 다음 요청에서 진행합니다.";

/** A request with its files: pictures as local images Codex reads itself, anything else named by path. */
export function codexInput(text: string, files: AttachedFile[]): UserInput[] {
  const images = files.filter((file) => isImage(file.mime));
  const others = files.filter((file) => !isImage(file.mime));
  return [{ type: "text", text: mentionFiles(text, others), text_elements: [] }, ...images.map((file): UserInput => ({ type: "localImage", path: file.path }))];
}

/** Image content an MCP tool returned (`{ type: "image", data, mimeType }`), as base64 data. */
export function mcpImages(content: unknown[]): ToolImage[] {
  return content.flatMap((part) => {
    const block = (part ?? {}) as Record<string, unknown>;
    return block.type === "image" && typeof block.data === "string" ? [{ data: block.data }] : [];
  });
}

/** What a thread is called: its name, else the start of its first request. */
function threadTitle(thread: { name: string | null; preview: string }) {
  return (thread.name ?? thread.preview ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || "제목 없음";
}

/** 0.6.2 D: one MCP server as Codex reports it without a thread (no tools, no config — only what the screen says). */
export type CodexMcpRow = {
  name: string;
  runtime: "notStarted" | "starting" | "connected" | "authenticationRequired" | "failed" | "cancelled" | "disabled" | null;
  auth: "unknown" | "unsupported" | "notLoggedIn" | "bearerToken" | "oAuth";
  tools: number;
  toolsError: string | null;
  remote: boolean;
};

function codexMcpRow(entry: import("@workbench/provider-codex/src/generated/v2/McpServerStatus.ts").McpServerStatus): CodexMcpRow {
  return {
    name: entry.name,
    runtime: entry.runtimeStatus,
    auth: entry.authStatus,
    tools: Object.keys(entry.tools ?? {}).length,
    toolsError: entry.toolsError ? String(entry.toolsError).split("\n")[0]!.slice(0, 300) : null,
    remote: Boolean(entry.httpOrigin),
  };
}
