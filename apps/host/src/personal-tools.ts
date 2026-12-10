import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PersonalEngineChoice } from "@workbench/contracts";
import type { EngineCli } from "./providers/types.ts";

// 0.6.2 C: how the person's choice about their own tools (engine-prefs.ts) becomes what each engine is started with.
// EVERY path that lets a Workbench conversation load the person's own MCP servers, account connectors or hooks goes
// through `toolPlan` here, and only these three functions turn a plan into engine options:
//   Claude  `claudeToolOptions`    → query() options (claude.ts startRuntime)
//   Codex   `codexThreadOverrides` → thread/start · resume · fork `config` (codex.ts threadConfig)
//   Gemini  `geminiServers`        → ACP session/new · load · resume `mcpServers` (gemini.ts runtimeFor)
// The rules that do not change (0.5.7 security review, fourth look F3; 0.5.8 local team members):
//   - a conversation under a grant or a request nobody watches (`concerned`) never loads them — except
//   - a team member on this PC under an active grant (`local`) loads the servers (never hooks), as in 0.5.8;
//   - the person's off list applies everywhere (it only ever removes).

/** What one conversation's engine starts with, of the person's own tools. */
export type ToolPlan = { personal: boolean; hooks: boolean; denied: string[] };

/** A 0.5.3-style boolean (tests, older callers) or the engine's choice. */
export function engineChoice(value: boolean | PersonalEngineChoice | null | undefined): PersonalEngineChoice {
  if (value === true) return { on: true, hooks: true, off: [] };
  if (!value) return { on: false, hooks: false, off: [] };
  return { on: value.on === true, hooks: value.hooks === true, off: Array.isArray(value.off) ? value.off.filter((name) => typeof name === "string") : [] };
}

/**
 * The plan for one conversation. `local`: a team member on this PC under an active grant (grant-broker `localTools`).
 * `concerned`: the broker has a say in its running turn — a grant, or a request nobody watches.
 */
export function toolPlan(value: boolean | PersonalEngineChoice | null | undefined, context: { local: boolean; concerned: boolean }): ToolPlan {
  const choice = engineChoice(value);
  const personal = context.local || (choice.on && !context.concerned);
  return { personal, hooks: personal && !context.concerned && choice.hooks, denied: personal ? [...new Set(choice.off)].sort() : [] };
}

/** A plan as one string: an engine process started with another one is replaced when it is next idle. */
export const planKey = (plan: ToolPlan) => JSON.stringify([plan.personal, plan.hooks, plan.denied]);

/**
 * Claude (Agent SDK query options). Without the person's tools: `strictMcpConfig` (no user, project, plugin or
 * claude.ai servers — Workbench passes none of its own here) and every settings hook off; the user settings themselves
 * still load (permissions, model, env, CLAUDE.md, skills). With them: Claude Code's own loading, minus the switched-off
 * names (`deniedMcpServers` in the flag settings: user, project, plugin servers and claude.ai connectors alike), and
 * hooks off unless the plan keeps them. Workbench's own hooks are SDK callbacks and are not affected.
 */
export function claudeToolOptions(plan: ToolPlan): { strictMcpConfig?: true; settings?: { disableAllHooks?: true; deniedMcpServers?: { serverName: string }[] } } {
  if (!plan.personal) return { strictMcpConfig: true, settings: { disableAllHooks: true } };
  const settings = {
    ...(plan.hooks ? {} : { disableAllHooks: true as const }),
    ...(plan.denied.length ? { deniedMcpServers: plan.denied.map((serverName) => ({ serverName })) } : {}),
  };
  return Object.keys(settings).length ? { settings } : {};
}

/** A name Codex takes in a dotted config key (`mcp_servers.<name>.enabled`); other names are left as configured. */
const CODEX_KEY = /^[A-Za-z0-9_-]+$/;

/**
 * Codex (`config` of thread/start, resume and fork). `configured`: the effective config's `mcp_servers` (config/read).
 * Without the person's tools every configured server is off for the thread, and hooks are off (as 0.5.3). A local team
 * member: every server as the person configured it (on unless disabled there), minus the off list; hooks off (0.5.8).
 * Otherwise only the switched-off names are turned off, and hooks unless kept; null when there is nothing to pass.
 */
export function codexThreadOverrides(plan: ToolPlan, local: boolean, configured: Record<string, unknown> | null | undefined): Record<string, boolean> | null {
  const servers = configured && typeof configured === "object" ? configured as Record<string, { enabled?: unknown } | null> : {};
  const names = Object.keys(servers).filter((name) => CODEX_KEY.test(name));
  const denied = new Set(plan.denied);
  const key = (name: string) => `mcp_servers.${name}.enabled`;
  if (!plan.personal) return { ...Object.fromEntries(names.map((name) => [key(name), false])), "features.codex_hooks": false };
  if (local) return { ...Object.fromEntries(names.map((name) => [key(name), !denied.has(name) && servers[name]?.enabled !== false])), "features.codex_hooks": false };
  const out: Record<string, boolean> = { ...Object.fromEntries(names.filter((name) => denied.has(name)).map((name) => [key(name), false])), ...(plan.hooks ? {} : { "features.codex_hooks": false }) };
  return Object.keys(out).length ? out : null;
}

/** A stdio server as ACP takes it (env as name/value pairs). */
export type AcpServer = { name: string; command: string; args: string[]; env: { name: string; value: string }[] };
/** A stdio server of the person's, from Claude's user config or Codex's config, with its environment resolved. */
export type PersonalStdio = { name: string; command: string; args: string[]; env: Record<string, string>; from: "claude" | "codex" };

/**
 * Gemini (ACP `mcpServers`): Workbench's own servers first, then the person's stdio servers the plan allows — Claude's
 * user servers, then Codex's — each name once (Workbench's own win). agy has no hooks to pass and no way to take a
 * connector or a remote server; those are never offered.
 */
export function geminiServers(own: AcpServer[], plan: ToolPlan, personal: PersonalStdio[]): AcpServer[] {
  if (!plan.personal) return own;
  const names = new Set(own.map((server) => server.name));
  const denied = new Set(plan.denied);
  const out = [...own];
  for (const server of personal) {
    if (names.has(server.name) || denied.has(server.name) || !server.command) continue;
    names.add(server.name);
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
