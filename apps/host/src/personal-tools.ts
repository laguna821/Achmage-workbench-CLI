import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { PersonalEngineChoice } from "@workbench/contracts";
import type { EngineCli } from "./providers/types.ts";

// 0.6.2 C: how the person's choice about their own tools (engine-prefs.ts) becomes what each engine is started with.
// EVERY path that lets a Workbench conversation load the person's own MCP servers, account connectors or hooks goes
// through `toolPlan` here, and only these three functions turn a plan into engine options:
//   Claude  `claudeToolOptions`    → query() options (claude.ts startRuntime; the status probe through `claudeProbeOptions`)
//   Codex   `codexThreadOverrides` → thread/start · resume · fork `config` (codex.ts threadConfig)
//   Gemini  `geminiServers`        → ACP session/new · load · resume `mcpServers` (gemini.ts runtimeFor)
// The rules that do not change (0.5.7 security review, fourth look F3; 0.5.8 local team members):
//   - a conversation under a grant or a request nobody watches (`concerned`) never loads them — except
//   - a team member on this PC under an active grant (`local`) loads the servers (never hooks), as in 0.5.8;
//   - the person's off list and "only these" list apply everywhere (they only ever remove).
// An engine whose choice keeps a list (`only`: turned on through one server, an added server, hooks alone, or 고르기)
// is fail-closed: a name not on it does not load — Codex turns it off, Gemini never passes it, Claude starts strict with
// exactly the kept servers (or, when a claude.ai connector is kept, denies every other name it can know of).
// The plan of a conversation is checked again before an engine is reused (planKey): a plan that loads less (`narrows`: a
// grant, a request nobody watches, a narrowed choice) replaces the process, thread or agy session before the request
// runs, or the request is refused while the engine is busy (0.6.2 security review H1, L6); one that only adds replaces it
// once it is idle.

/** What one conversation's engine starts with, of the person's own tools. `only`: fail-closed, exactly these names. */
export type ToolPlan = { personal: boolean; hooks: boolean; denied: string[]; only: string[] | null };

const names = (value: unknown) => Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];

/** A 0.5.3-style boolean (tests, older callers) or the engine's choice. */
export function engineChoice(value: boolean | PersonalEngineChoice | null | undefined): PersonalEngineChoice {
  if (value === true) return { on: true, hooks: true, off: [], only: null };
  if (!value) return { on: false, hooks: false, off: [], only: null };
  return { on: value.on === true, hooks: value.hooks === true, off: names(value.off), only: Array.isArray(value.only) ? names(value.only) : null };
}

/**
 * The plan for one conversation. `local`: a team member on this PC under an active grant (grant-broker `localTools`).
 * `concerned`: the broker has a say in its running turn — a grant, or a request nobody watches.
 */
export function toolPlan(value: boolean | PersonalEngineChoice | null | undefined, context: { local: boolean; concerned: boolean }): ToolPlan {
  const choice = engineChoice(value);
  const personal = context.local || (choice.on && !context.concerned);
  return {
    personal,
    hooks: personal && !context.concerned && choice.hooks,
    denied: personal ? [...new Set(choice.off)].sort() : [],
    only: personal && choice.only ? [...new Set(choice.only)].sort() : null,
  };
}

/** A plan as one string: an engine process, thread or session started with another one is replaced before reuse. */
export const planKey = (plan: ToolPlan) => JSON.stringify([plan.personal, plan.hooks, plan.denied, plan.only]);

/**
 * Whether `now` loads less than `before` in any way: not the person's tools at all any more (a grant, a request nobody
 * watches), hooks off, a name switched off, or a kept list without a name it had. Such a change is never deferred: an
 * engine still running with `before` is replaced before it serves the request, or the request is refused while the
 * engine is busy (security review H1, L6). A change that only adds may wait until the engine is idle.
 */
export function narrows(before: ToolPlan, now: ToolPlan): boolean {
  if (!before.personal) return false;
  if (!now.personal || (before.hooks && !now.hooks)) return true;
  if (now.denied.some((name) => !before.denied.includes(name))) return true;
  return now.only !== null && (before.only === null || before.only.some((name) => !now.only!.includes(name)));
}

/** Claude names a claude.ai connector `claude.ai <Name>` and a plugin's server `plugin:<plugin>:<server>`. */
export const isClaudeConnector = (name: string) => name.startsWith("claude.ai ");
const isClaudePlugin = (name: string) => name.startsWith("plugin:");

/**
 * Whether Claude starts strict with exactly the kept servers: a list is kept, and nothing on it is a connector or a
 * plugin's server (those cannot be handed over by their config; their engine then denies every other name instead).
 */
export const claudeStrictKept = (plan: ToolPlan) => plan.personal && plan.only !== null && !plan.only.some((name) => isClaudeConnector(name) || isClaudePlugin(name));

/**
 * Claude (Agent SDK query options). Without the person's tools: `strictMcpConfig` (no user, project, plugin or
 * claude.ai servers — Workbench passes none of its own here) and every settings hook off; the user settings themselves
 * still load (permissions, model, env, CLAUDE.md, skills). A kept list without connectors: strict too, with exactly the
 * kept servers from `keptFile` (a 0600 file Claude Code reads with --mcp-config, so no value is on a command line). A kept
 * list with a connector: Claude Code's own loading minus every other name known (`deniedMcpServers`: the off list and
 * `alsoDeny`, the locally configured names). Everything (예): minus the off list. Hooks off unless the plan keeps them.
 * Workbench's own hooks are SDK callbacks and are not affected.
 */
export function claudeToolOptions(plan: ToolPlan, extra: { keptFile?: string | null; alsoDeny?: string[] } = {}): {
  strictMcpConfig?: true; extraArgs?: Record<string, string>; settings?: { disableAllHooks?: true; deniedMcpServers?: { serverName: string }[] };
} {
  if (!plan.personal) return { strictMcpConfig: true, settings: { disableAllHooks: true } };
  const hooks = plan.hooks ? {} : { disableAllHooks: true as const };
  if (claudeStrictKept(plan)) {
    return { strictMcpConfig: true, ...(extra.keptFile ? { extraArgs: { "mcp-config": extra.keptFile } } : {}), ...(Object.keys(hooks).length ? { settings: hooks } : {}) };
  }
  const keep = new Set(plan.only ?? []);
  const denied = [...new Set([...plan.denied, ...(plan.only ? (extra.alsoDeny ?? []) : [])])].filter((name) => !keep.has(name)).sort();
  const settings = { ...hooks, ...(denied.length ? { deniedMcpServers: denied.map((serverName) => ({ serverName })) } : {}) };
  return Object.keys(settings).length ? { settings } : {};
}

/** A name Codex takes in a dotted config key (`mcp_servers.<name>.enabled`); other names are left as configured. */
const CODEX_KEY = /^[A-Za-z0-9_-]+$/;

/**
 * Codex (`config` of thread/start, resume and fork). `configured`: the effective config's `mcp_servers` (config/read).
 * Without the person's tools every configured server is off for the thread, hooks are off (as 0.5.3), and so are Codex's
 * account connectors and plugins (`features.apps`, `features.plugins`: both on by default in Codex 0.153 and able to bring
 * their own tools; checked with `codex features list`). A kept list (고르기, one switch) turns them off too — the person
 * chose servers, not them (0.6.2 re-check R1/R2). A local team
 * member: every server as the person configured it, minus the off list and outside a kept list; hooks off (0.5.8).
 * Otherwise only what the choice removes (outside a kept list, or off), and hooks unless kept; null when nothing.
 */
export function codexThreadOverrides(plan: ToolPlan, local: boolean, configured: Record<string, unknown> | null | undefined): Record<string, boolean> | null {
  const servers = configured && typeof configured === "object" ? configured as Record<string, { enabled?: unknown } | null> : {};
  const listed = Object.keys(servers).filter((name) => CODEX_KEY.test(name));
  const denied = new Set(plan.denied);
  const kept = (name: string) => (plan.only ? plan.only.includes(name) : true) && !denied.has(name);
  const key = (name: string) => `mcp_servers.${name}.enabled`;
  const extras = { "features.apps": false, "features.plugins": false };
  if (!plan.personal) return { ...Object.fromEntries(listed.map((name) => [key(name), false])), "features.codex_hooks": false, ...extras };
  if (local) return { ...Object.fromEntries(listed.map((name) => [key(name), kept(name) && servers[name]?.enabled !== false])), "features.codex_hooks": false, ...(plan.only ? extras : {}) };
  const out: Record<string, boolean> = { ...Object.fromEntries(listed.filter((name) => !kept(name)).map((name) => [key(name), false])), ...(plan.hooks ? {} : { "features.codex_hooks": false }), ...(plan.only ? extras : {}) };
  return Object.keys(out).length ? out : null;
}

/** A stdio server as ACP takes it (env as name/value pairs). */
export type AcpServer = { name: string; command: string; args: string[]; env: { name: string; value: string }[] };
/** A stdio server of the person's, from Claude's user config or Codex's config, with its environment resolved. */
export type PersonalStdio = { name: string; command: string; args: string[]; env: Record<string, string>; from: "claude" | "codex" };

/**
 * Gemini (ACP `mcpServers`): Workbench's own servers first, then the person's stdio servers the plan allows — Claude's
 * user servers, then Codex's — each name once (Workbench's own win); with a kept list, only those. agy has no hooks to
 * pass and no way to take a connector or a remote server; those are never offered. (agy's OWN config and plugins are
 * agy's: it loads them in every session whatever Workbench passes — said on 설정 › 연결.)
 */
export function geminiServers(own: AcpServer[], plan: ToolPlan, personal: PersonalStdio[]): AcpServer[] {
  if (!plan.personal) return own;
  const taken = new Set(own.map((server) => server.name));
  const denied = new Set(plan.denied);
  const out = [...own];
  for (const server of personal) {
    if (taken.has(server.name) || denied.has(server.name) || (plan.only && !plan.only.includes(server.name)) || !server.command) continue;
    taken.add(server.name);
    out.push({ name: server.name, command: server.command, args: [...server.args], env: Object.entries(server.env).map(([name, value]) => ({ name, value })) });
  }
  return out;
}

// ── What is on this computer (read only; the files are the engines' own) ───────────────────────────────

/** Claude Code's own places: the global config (`.claude.json`) and the user settings, as Claude Code finds them. */
export function claudeFiles(env: NodeJS.ProcessEnv = process.env) {
  const dir = env.CLAUDE_CONFIG_DIR || "";
  return { global: join(dir || homedir(), ".claude.json"), settings: join(dir || join(homedir(), ".claude"), "settings.json") };
}

const readJson = (file: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return value && typeof value === "object" ? value as Record<string, unknown> : null;
  } catch { return null; }
};

/** `${VAR}` and `${VAR:-default}` as Claude Code expands them in a server's command, arguments and environment. */
export function expandVars(text: string, env: NodeJS.ProcessEnv = process.env): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_whole, name: string, fallback: string | undefined) => env[name] ?? fallback ?? "");
}

export type ClaudeServer = { name: string; transport: "stdio" | "http" | "sse" | string; stdio: PersonalStdio | null };

/** Claude's user-scope servers (`mcpServers` of the global config). Project and plugin servers show up in the status probe. */
export function claudeUserServers(env: NodeJS.ProcessEnv = process.env): ClaudeServer[] {
  const config = readJson(claudeFiles(env).global);
  const servers = config?.mcpServers && typeof config.mcpServers === "object" ? config.mcpServers as Record<string, Record<string, unknown> | null> : {};
  return Object.entries(servers).filter(([, entry]) => entry && typeof entry === "object").map(([name, entry]) => {
    const transport = typeof entry!.type === "string" ? entry!.type : typeof entry!.url === "string" ? "http" : "stdio";
    const command = typeof entry!.command === "string" ? expandVars(entry!.command, env) : "";
    const stdio = transport === "stdio" && command ? {
      name, command, from: "claude" as const,
      args: Array.isArray(entry!.args) ? entry!.args.map((arg) => expandVars(String(arg), env)) : [],
      env: entry!.env && typeof entry!.env === "object" ? Object.fromEntries(Object.entries(entry!.env as Record<string, unknown>).map(([key, value]) => [key, expandVars(String(value), env)])) : {},
    } : null;
    return { name, transport, stdio };
  });
}

/** How many hook commands Claude's user settings name (plugins' hooks are not counted). */
export function claudeHookCount(env: NodeJS.ProcessEnv = process.env): number {
  const settings = readJson(claudeFiles(env).settings);
  const hooks = settings?.hooks && typeof settings.hooks === "object" ? settings.hooks as Record<string, unknown> : {};
  let count = 0;
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) count += Array.isArray((group as { hooks?: unknown })?.hooks) ? ((group as { hooks: unknown[] }).hooks.length) : 0;
  }
  return count;
}

/**
 * Every MCP server name Claude Code would find configured on this computer for a folder: user scope (the global config),
 * local scope (the global config's entry for that folder) and the folder's `.mcp.json`. Plugin servers and claude.ai
 * connectors are not in files (the probe names them).
 */
export function claudeLocalNames(cwd: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const global = readJson(claudeFiles(env).global);
  const scope = (value: unknown) => value && typeof value === "object" ? Object.keys(value as Record<string, unknown>) : [];
  const projects = global?.projects && typeof global.projects === "object" ? global.projects as Record<string, { mcpServers?: unknown } | null> : {};
  const project = readJson(join(cwd, ".mcp.json"));
  return [...new Set([...scope(global?.mcpServers), ...scope(projects[cwd]?.mcpServers), ...scope(project?.mcpServers)])].sort();
}

/**
 * The kept servers' own entries as the person configured them (local scope for that folder first, then user scope —
 * Claude Code's own precedence), for a strict start with exactly these. A project's `.mcp.json` is never copied: its
 * servers may come with someone else's repository and Claude Code asks before it runs them.
 */
export function claudeKeptServers(only: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const global = readJson(claudeFiles(env).global);
  const projects = global?.projects && typeof global.projects === "object" ? global.projects as Record<string, { mcpServers?: Record<string, unknown> } | null> : {};
  const local = projects[cwd]?.mcpServers ?? {};
  const user = global?.mcpServers && typeof global.mcpServers === "object" ? global.mcpServers as Record<string, unknown> : {};
  const out: Record<string, unknown> = {};
  for (const name of only) {
    const entry = local[name] ?? user[name];
    if (entry && typeof entry === "object") out[name] = entry;
  }
  return out;
}

/** The plugins Claude Code's settings enable for a folder (user settings, then the folder's project and local settings). */
export function claudeEnabledPlugins(cwd: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const enabled = new Set<string>();
  for (const file of [claudeFiles(env).settings, join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")]) {
    const plugins = readJson(file)?.enabledPlugins;
    if (!plugins || typeof plugins !== "object") continue;
    for (const [id, value] of Object.entries(plugins as Record<string, unknown>)) {
      if (value === false || value === null || (Array.isArray(value) && !value.length)) enabled.delete(id);
      else enabled.add(id);
    }
  }
  return [...enabled].sort();
}

/** The kept servers for `--mcp-config`: written 0600 in a 0700 folder, never on a command line. */
export function writeKeptConfig(file: string, servers: Record<string, unknown>) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

/**
 * The status probe's options (security review M3). claude.ai connectors are always listed — remote, no process on this
 * computer, and the page must show them to be switched on — while on this computer it starts only what the person's
 * choice loads in a conversation. Claude off (never answered, 나중에, switched off): nothing — every locally configured
 * name is denied, with the plugin servers a probe named before (`known`), and every enabled plugin is turned off in the
 * flag settings (which take precedence over the person's own). A kept list: only the kept names (plugins stay on only
 * when a plugin's server is kept). Everything (예): all but the off list. Hooks always off.
 */
export function claudeProbeOptions(choice: PersonalEngineChoice, context: { cwd: string; known: string[]; env?: NodeJS.ProcessEnv }) {
  const env = context.env ?? process.env;
  const plan = toolPlan(choice, { local: false, concerned: false });
  const loads = (name: string) => plan.personal && !plan.denied.includes(name) && (plan.only ? plan.only.includes(name) : true);
  const named = plan.personal && !plan.only ? plan.denied : [...claudeLocalNames(context.cwd, env), ...context.known, ...plan.denied];
  const deny = [...new Set(named)].filter((name) => !isClaudeConnector(name) && !loads(name)).sort();
  const plugins = plan.personal && (!plan.only || plan.only.some(isClaudePlugin)) ? [] : claudeEnabledPlugins(context.cwd, env);
  return { settings: {
    disableAllHooks: true as const,
    ...(deny.length ? { deniedMcpServers: deny.map((serverName) => ({ serverName })) } : {}),
    ...(plugins.length ? { enabledPlugins: Object.fromEntries(plugins.map((id) => [id, false])) } : {}),
  } };
}

/** Codex's servers from its effective config (`config/read` → `mcp_servers`): each with its transport and, for stdio, how to start it. */
export function codexServers(mcpServers: unknown, env: NodeJS.ProcessEnv = process.env): { name: string; transport: string; enabled: boolean; stdio: PersonalStdio | null }[] {
  const servers = mcpServers && typeof mcpServers === "object" ? mcpServers as Record<string, Record<string, unknown> | null> : {};
  return Object.entries(servers).filter(([, entry]) => entry && typeof entry === "object").map(([name, entry]) => {
    const command = typeof entry!.command === "string" ? entry!.command : "";
    const transport = command ? "stdio" : typeof entry!.url === "string" ? "http" : "unknown";
    const own = entry!.env && typeof entry!.env === "object" ? Object.fromEntries(Object.entries(entry!.env as Record<string, unknown>).map(([key, value]) => [key, String(value)])) : {};
    // `env_vars`: names Codex copies from its own environment into the server's.
    const passed = Array.isArray(entry!.env_vars) ? Object.fromEntries(entry!.env_vars.filter((key): key is string => typeof key === "string" && env[key] !== undefined).map((key) => [key, env[key]!])) : {};
    const stdio = command ? { name, command, from: "codex" as const, args: Array.isArray(entry!.args) ? entry!.args.map(String) : [], env: { ...passed, ...own } } : null;
    return { name, transport, enabled: entry!.enabled !== false, stdio };
  });
}

const run = promisify(execFile);
/** The last `codex mcp list --json`, kept while Codex's config file is unchanged (its time and size). */
let codexListCache: { key: string; servers: Record<string, unknown> } | null = null;

/**
 * Codex's configured servers through its own `codex mcp list --json` (it lists the config; it starts no server), in
 * the shape of `config/read`'s `mcp_servers`. Empty when Codex is not there or says nothing readable.
 */
export async function codexListed(cli: EngineCli | null, env: NodeJS.ProcessEnv = process.env): Promise<Record<string, unknown>> {
  if (!cli) return {};
  const home = env.CODEX_HOME || join(homedir(), ".codex");
  let key = JSON.stringify([cli.command, cli.args, home]);
  try { const file = statSync(join(home, "config.toml")); key += `|${file.mtimeMs}|${file.size}`; } catch { key += "|none"; }
  if (codexListCache?.key === key) return codexListCache.servers;
  try {
    const { stdout } = await run(cli.command, [...cli.args, "mcp", "list", "--json"], { timeout: 20_000, maxBuffer: 8 * 1024 * 1024, env: cli.env, windowsHide: true });
    const list = JSON.parse(stdout) as { name?: unknown; enabled?: unknown; transport?: Record<string, unknown> | null }[];
    const servers: Record<string, unknown> = {};
    for (const entry of Array.isArray(list) ? list : []) {
      if (typeof entry?.name !== "string") continue;
      const transport = entry.transport ?? {};
      servers[entry.name] = { enabled: entry.enabled !== false, command: transport.type === "stdio" ? transport.command : undefined, args: transport.args, env: transport.env, env_vars: transport.env_vars, url: transport.type !== "stdio" ? transport.url : undefined };
    }
    codexListCache = { key, servers };
    return servers;
  } catch { return {}; }
}

/** The person's stdio servers an engine without its own MCP config (Gemini) may be given: Claude's user servers, then Codex's. */
export async function personalStdio(codexCli: EngineCli | null, env: NodeJS.ProcessEnv = process.env): Promise<PersonalStdio[]> {
  const claude = claudeUserServers(env).flatMap((server) => server.stdio ? [server.stdio] : []);
  const codex = codexServers(await codexListed(codexCli, env), env).filter((server) => server.enabled).flatMap((server) => server.stdio ? [server.stdio] : []);
  return [...claude, ...codex];
}
