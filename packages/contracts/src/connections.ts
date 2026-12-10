// 0.6.2 C·D·E1: the person's own tools (MCP servers, account connectors, hooks) in Workbench's conversations.
//
// C   One question at first run (or the first start after updating): 예 / 고르기 / 나중에. The answer and the
//     per-server choices live in the gateway's engine-prefs.json; the public build loads nothing until then.
// D   설정 › 연결 and the key button: live status per server × engine, one connect action per row.
// E1  A sign-in card in the conversation when a tool call fails because its server needs a sign-in.

import type { Provider } from "./index.ts";

/** The one-time question (C). null: never answered. */
export type PersonalAnswer = "yes" | "pick" | "later";

/**
 * What one engine loads of the person's own tools in Workbench's ordinary conversations. Conversations under a
 * grant or sent with nobody watching never load them, whatever this says (0.5.7 security review).
 */
export type PersonalEngineChoice = {
  /** Loads the person's own MCP servers (and, for Claude, the account connectors) at all. */
  on: boolean;
  /** Loads the person's own hooks too (Claude settings hooks, Codex hooks). Gemini has none. */
  hooks: boolean;
  /** Servers and connectors switched off by their exact names (with `only` null: a server added later is on until switched off). */
  off: string[];
  /**
   * Fail-closed: when set, ONLY these names load for the engine — turned on through one server, an added server, hooks
   * alone (an empty list) or 고르기. null: everything but `off` (예, or 0.5.3's switch). Absent in older files: null.
   */
  only?: string[] | null;
};

export type PersonalChoice = {
  answer: PersonalAnswer | null;
  answeredAt: number | null;
  engines: Record<Provider, PersonalEngineChoice>;
  /** Names the person has seen in a choice (the 고르기 list, a switch): a name not among them is new. */
  known: string[];
};

/**
 * agy's own servers and plugins (its mcp_config.json, `agy plugin install`, `agy mcp add`): agy starts them in every
 * session it opens, whatever Workbench passes, and documents no switch to leave them out (antigravity.google/docs/cli,
 * checked 2026-12-10; security review M2). Said on 설정 › 연결 and wherever Workbench offers to put something there.
 */
export const AGY_OWN_TOOLS = "agy에 넣은 서버와 플러그인은 팀·전문가·예약 실행을 포함한 모든 Gemini 대화에서 쓰입니다. Workbench가 고를 수 없습니다.";

/** One state per server and engine; the screen says 연결됨 / 로그인 필요 / 연결 실패 / 꺼짐 / 확인 중 / 전달함 / 확인 못 함. */
export type ConnectionState = "connected" | "needsAuth" | "failed" | "off" | "checking" | "supplied" | "unknown";

export type ConnectionCell = {
  state: ConnectionState;
  /** One line from the engine (a failure), or why Workbench cannot say more. Clipped; never a value from the config. */
  reason: string | null;
  /** Switched on for this engine in Workbench. */
  on: boolean;
  /** Where the engine has it from: user, project, local, plugin, claudeai, config, app … (null when unknown). */
  source: string | null;
  /** When the state was read (null: not read yet). */
  at: number | null;
};

export type ConnectionRow = {
  name: string;
  /** A server the person configured, or an account connector (claude.ai, Codex apps). */
  kind: "server" | "connector";
  /** stdio / http / sse / connector, when known. Gemini takes only stdio servers. */
  transport: string | null;
  claude: ConnectionCell | null;
  codex: ConnectionCell | null;
  gemini: ConnectionCell | null;
  /**
   * Found after the person chose (고르기): off until switched on (a kept list is fail-closed) — except in Claude while it
   * keeps a claude.ai connector or a plugin's server, where a new name loads until the next check records it as off.
   */
  fresh: boolean;
};

export type ConnectionEngine = {
  installed: boolean;
  loggedIn: boolean | null;
  /** The engine's personal hooks found in its own settings. */
  hooks: number;
  /** Reading this engine's state right now. */
  checking: boolean;
  checkedAt: number | null;
  /** Why the state could not be read (engine missing, signed out, a failed check) — one line. */
  note: string | null;
};

export type ConnectionsView = {
  choice: PersonalChoice;
  /** Ask the one-time question now: something was found and the person has never answered (nor switched it on before). */
  ask: boolean;
  /** What the question names. */
  found: { servers: string[]; connectors: number; hooks: number };
  engines: Record<Provider, ConnectionEngine>;
  rows: ConnectionRow[];
  /** Codex's account connectors (`app/list`, experimental): null when they are off in Codex's config or unreadable. */
  codexApps: { id: string; name: string; enabled: boolean; accessible: boolean; installUrl: string | null }[] | null;
  /** One line about Codex's account connectors when there is no list. */
  codexAppsNote: string | null;
};

/** 고르기: what stays checked, per engine. Anything not named is switched off. */
export type PersonalPicks = Partial<Record<Provider, { servers: string[]; hooks?: boolean }>>;

/** What a connect key does (D): open an address on the person's click, show a terminal tab, or nothing left to do. */
export type ConnectStart =
  | { kind: "url"; url: string; message: string }
  | { kind: "terminal"; terminalId: string; label: string; message: string }
  | { kind: "done"; message: string };

/** E1: the card a notice carries when a tool call failed because its server needs a sign-in. */
export type SignInNeed = { provider: Provider; server: string; connector: boolean };

// ── F: 새로 연결 — common services through each engine's official route, and a remote MCP server by its address ──

/** One engine's way to a service: what its one key does, or why there is none (said plainly, never hidden). */
export type CatalogRoute = {
  provider: Provider;
  /** claude.ai's connector page · an agy plugin in a terminal tab · a Codex account connector's page; null: no way here. */
  action: "claudePage" | "geminiPlugin" | "codexApp" | null;
  /** The key's words (null when there is no key). */
  label: string | null;
  /** The command a terminal tab runs (agy), shown before it runs. */
  command: string | null;
  /** One line under the key, or the reason there is no key. */
  note: string | null;
  /** Already connected for this engine (a `claude.ai <Name>` connector, a Codex app that is on). */
  connected: boolean;
};

export type CatalogService = { id: "gmail" | "gcalendar" | "gdrive" | "dropbox" | "notion" | "slack" | "github"; name: string; routes: CatalogRoute[] };

/** 「MCP 주소로 추가」: the commands each chosen engine's own CLI runs, shown before anything runs. */
export type AddCommand = { provider: Provider; command: string; /** Runs in a terminal tab the person sees (Codex signs in right there). */ visible: boolean };

export type AddResult = {
  provider: Provider;
  ok: boolean;
  /** One line: what happened, or the engine's own reason (clipped, secrets blanked). */
  message: string;
  /** Codex's add runs in a terminal tab (it may sign in at once). */
  terminal: { terminalId: string; label: string } | null;
  /** A sign-in can be started from here when the server asks for one (the row's 로그인 key). */
  canSignIn: boolean;
};
