import type {
  AccessMode,
  ApprovalDecision,
  EngineCommand,
  Provider,
  ProviderStatus,
  Session,
  TranscriptItem,
  Work,
  NativeTaskIdentity, NativeTaskSnapshot, NativeTaskControl,
} from "@workbench/contracts";

/** An attachment as the engine gets it: the stored file and what it is. */
export type AttachedFile = { path: string; name: string; mime: string };

/**
 * A picture an engine drew (Codex's image tool): where the engine saved it and/or the image data
 * (base64), the prompt as the image model rewrote it, and why it failed when it did.
 */
export type EngineImage = {
  id: string;
  status: string;
  result: string | null;
  savedPath: string | null;
  revisedPrompt: string | null;
  failure: { type: string; resetsAt?: number | null } | null;
  /** (0.6.4 G3) What the person asked for, where the engine gives no prompt of its own: the card's name instead of a fixed label. */
  brief?: string | null;
};

/** Callbacks an adapter uses to report what its engine is doing. */
export type AdapterSink = {
  /** Separate child track; never inserts child replies into its parent's response. */
  nativeTasks?(sessionId: string, tasks: NativeTaskSnapshot[], source?: "live" | "refresh"): void;
  upsertItem(sessionId: string, item: TranscriptItem): void;
  delta(sessionId: string, itemId: string, text: string): void;
  updateSession(sessionId: string, patch: Partial<Session>): void;
  providerStatus(status: ProviderStatus): void;
  /**
   * Requests steered into a turn (by their turn keys) that the engine dropped when the turn stopped.
   * `unsure`: the engine died, so it cannot say which it had taken (they wait again, unmarked).
   * `ended` (0.6.4 K1): nobody stopped anything — the turn ended by itself first, or the engine turned the request
   * away while it worked: they go as the next turn at once.
   */
  steerDropped(sessionId: string, turnKeys: string[], unsure?: boolean, ended?: boolean): void;
  /** Pictures a step produced or looked at (a file, or image data the engine returned), shown under it. */
  toolImages(sessionId: string, itemId: string, images: ToolImage[]): void;

  /** The engine finished drawing a picture (or failed to). */
  image?(sessionId: string, image: EngineImage): void;
  /** (0.6.3) The engine started drawing on its own (agy's image subagent): a card says so at once. `key`: the step's id. */
  drawing?(sessionId: string, drawing: { key: string; brief: string | null }): void;
  /** (0.6.3) Those drawings (by their keys) that still have no picture now that the turn ended, and why. */
  drawingsEnded?(sessionId: string, keys: string[], reason: string): void;
};

/** A conversation an engine keeps on this computer (its id, title, folder and last change). */
export type NativeConversation = { nativeSessionId: string; title: string; cwd: string | null; updatedAt: number };

/** A picture from a step: a file the engine names, or base64 data a tool returned. */
export type ToolImage = { path: string } | { data: string; name?: string };

export type LoginStart = { url: string | null; message: string };

/** How to start an engine's own commands (`mcp add`, …) the way the adapter starts the engine. */
export type EngineCli = { command: string; args: string[]; env: NodeJS.ProcessEnv };

/**
 * What a new engine process is told and kept from (pkm.ts): the context card, and for Claude the
 * hooks that deny writes into the vault; for Codex whether its sandbox must be read-only (its work
 * folder overlaps the vault) and leave out the temporary folders (the vault is in one).
 */
export type ClaudeLaunch = (session: Session & { access: AccessMode }, work: Work) => { append: string | null; hooks: import("@anthropic-ai/claude-agent-sdk").Options["hooks"] | null };
/**
 * The approval broker as an adapter sees it (0.5.7 B2, bots/grant-broker.ts). `concerns` false: the adapter does exactly
 * what 0.5.6 did. `governed`: the conversation works under a grant, so the engine runs where every action reaches the
 * gateway (Claude: a PreToolUse check of every tool use; Codex: `untrusted` instead of `on-request`; agy: `default`).
 * `decide`: the broker's answer for one request (recorded, the conversation told, holds folded); `ask` = the card as before.
 */
export type PolicyHook = {
  pendingTeamApproval?(sessionId: string, request: import("@workbench/contracts").PermissionRequest): (() => boolean) | undefined;
  localTools?(sessionId: string): boolean;
  governed(sessionId: string): boolean;
  concerns(sessionId: string): boolean;
  decide(sessionId: string, request: import("@workbench/contracts").PermissionRequest): import("@workbench/contracts").PolicyDecision;
};
export type CodexLaunch = (session: Session & { access: AccessMode }, work: Work) => { instructions: string | null; readOnly: boolean; excludeTmp: boolean };

/**
 * One adapter per engine. Sessions are started lazily on the first message so that
 * archived or idle sessions do not keep engine processes alive.
 */
export type EngineProcess = { provider: Provider; sessionIds: string[]; pid: number | null; marker: string | null; idle: boolean };

export interface ProviderAdapter {
  readonly provider: Provider;
  init(): Promise<void>;
  status(): ProviderStatus;
  /** Only the inventory of this live session. Incidental config, credentials and tool arguments stay in the provider. */
  memberMcp?(session: Session): import("@workbench/contracts").TeamMcpServer[] | null | Promise<import("@workbench/contracts").TeamMcpServer[] | null>;
  refreshStatus(forceCatalog?: boolean): Promise<ProviderStatus>;
  login(): Promise<LoginStart>;
  /** The code the engine's login page shows, when the page cannot hand it back by itself (Claude Code). */
  loginCode?(code: string): Promise<void>;
  /** Stop a login that is waiting for the browser. */
  cancelLogin?(): Promise<void>;
  /**
   * Sign the engine out through its own logout (Claude Code: `claude auth logout`; Codex: the
   * app-server's `account/logout`). Conversations already running are not stopped.
   */
  logout?(): Promise<void>;
  /** Look for the engine again (after an install, or a "다시 확인" after the user installed it). */
  locate?(): Promise<void>;
  /** The engine's command line as found (null when none). */
  cli?(): EngineCli | null;
  /**
   * `session.access` is resolved: the access this turn runs with. `session.plan`: "계획 먼저", the
   * engine only plans (reads, no changes) and the plan waits for the go-ahead. `files`: attachments.
   */
  send(session: Session & { access: AccessMode; plan?: boolean }, work: Work, text: string, turnKey: string, files?: AttachedFile[]): Promise<void>;
  /**
   * Put a request into the turn that is running (the engine reads it at its next step). False when
   * no turn is running any more, so the caller can start one instead. "starting" (0.6.4 K1): the turn
   * runs but the engine has not registered it yet (the caller asks again shortly).
   */
  steer?(session: Session, work: Work, text: string, turnKey: string, files?: AttachedFile[]): Promise<boolean | "starting">;
  interrupt(session: Session): Promise<void>;
  /**
   * The session's access changed (`session.access` is the new one): apply it to a running engine
   * and settle the approvals the new access no longer asks for.
   */
  setAccess?(session: Session & { access: AccessMode }): Promise<void>;
  recheckTeamApprovals?(session: Session): Promise<void>;
  /** Ask the engine to compact the conversation now (it also does so on its own when full). */
  compact?(session: Session, work: Work): Promise<boolean>;
  /**
   * "이 요청 전으로": a new engine conversation holding this one's first `keep.turns` turns, that is
   * its first `keep.requests` requests (Codex counts turns, Claude Code requests). Its id.
   */
  forkNative?(session: Session & { access: AccessMode }, work: Work, keep: { turns: number; requests: number }): Promise<string>;
  /** "가져오기": conversations the engine keeps on this computer (a terminal's, another app's), newest first. */
  listNative?(query: string): Promise<NativeConversation[]>;
  /** One such conversation: where it ran, its title, and its record as transcript items. */
  nativeHistory?(nativeSessionId: string): Promise<NativeConversation & { items: TranscriptItem[] }>;
  nativeTasks?(session: Session): NativeTaskSnapshot[];
  refreshNativeTasks?(session: Session, work: Work): Promise<NativeTaskSnapshot[]>;
  controlNativeTask?(session: Session & { access: AccessMode }, work: Work, target: NativeTaskIdentity, command: NativeTaskControl): Promise<void>;
  nativeTaskHistory?(session: Session, work: Work, target: NativeTaskIdentity): Promise<{ items: TranscriptItem[]; detail: string | null }>;
  /** What a request can start with ("/"): the engine's commands and the skills it finds for the work. */
  commands?(session: Session & { access: AccessMode }, work: Work): Promise<EngineCommand[]>;
  answerApproval(session: Session, itemId: string, decision: ApprovalDecision): Promise<boolean>;
  /**
   * The engine processes alive now (B1): for each, the conversations it serves, its process id when
   * known, or the WORKBENCH_SESSION value it was started with (`marker`), and whether it is idle.
   */
  engineProcesses?(): EngineProcess[];
  /** "내 MCP 서버와 훅 불러오기" changed for this engine: say so in the status; idle engines close so the next message uses it. */
  personalToolsChanged?(): void;
  /** Close every idle engine now (a running turn, a waiting approval or a running child is never touched); how many. */
  closeIdleEngines?(): number;
  /** The conversations some window shows now (A11): an idle engine of one that is not on screen is closed sooner. */
  shownChanged?(shown: ReadonlySet<string>): void;
  shutdown(): Promise<void>;
}

export function emptyStatus(provider: Provider): ProviderStatus {
  return {
    provider,
    installed: false,
    binary: null,
    binarySource: null,
    version: null,
    loggedIn: null,
    loginMethod: null,
    billingVars: [],
    account: null,
    plan: null,
    usage: [],
    usageObservedAt: null,
    models: [],
    configuredAccess: null,
    error: null,
  };
}
