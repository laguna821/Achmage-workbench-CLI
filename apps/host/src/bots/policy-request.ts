import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { PermissionRequest } from "@workbench/contracts";
import { realTarget, type AcpToolCall } from "../providers/gemini-map.ts";
import { writtenPort } from "./policy-net.ts";
import { effectOfTool } from "./policy-rules.ts";

// What each engine hands the gateway when it asks, as one structured request (0.5.7 B2). Built by the adapters
// BEFORE an approval card is made. Paths are absolute with links followed the way the vault check follows them
// (`realTarget`: a file that does not exist yet resolves through its nearest existing folder). Where a target cannot
// be read from what the engine sent, the request is `other` — and no grant ever allows `other`.
// The table of what each engine gives and what it does not is in ux/reports/grants-057-report.md.

export type Resolve = (path: string, cwd: string) => string;

/** Links followed in one walk before the path counts as unresolvable (a loop, or a chain too deep to trust). */
export const LINK_HOPS = 32;

/**
 * A path the way the OS walks it (security review findings 5 and N5): part by part with `lstat`; a link is read with
 * `readlink` and its target walked in its place; `..` is taken from the REAL folder reached so far (so `link/../x` is
 * where the link points, not the project). `broken`: a link whose target does not exist (dangling), a loop or more than
 * LINK_HOPS links, a link target that cannot be read, or a file used as a folder. `path` is then still the best place
 * the walk reached (the deny list checks it); a broken path is never inside a grant.
 */
export function walkPath(path: string, cwd: string): { path: string; broken: boolean } {
  const parts = path.split(/[\\/]+/);
  let at = isAbsolute(path) ? "/" : realTarget(cwd, "/");
  let hops = 0;
  let missing = false;
  let broken = false;
  while (parts.length) {
    const part = parts.shift()!;
    if (!part || part === ".") continue;
    if (part === "..") { at = dirname(at); continue; }
    const next = join(at, part);
    if (missing) { at = next; continue; }
    let stats: ReturnType<typeof lstatSync> | null = null;
    try { stats = lstatSync(next); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOTDIR") broken = true;
      missing = true;
      at = next;
      continue;
    }
    if (stats.isSymbolicLink()) {
      hops += 1;
      let target: string;
      try { target = readlinkSync(next); } catch { return { path: next, broken: true }; }
      if (hops > LINK_HOPS) return { path: next, broken: true };
      // The link's target must exist (followed all the way): a dangling link is unresolved.
      try { realpathSync.native(next); } catch { broken = true; }
      parts.unshift(...target.split(/[\\/]+/));
      if (isAbsolute(target)) at = "/";
      continue;
    }
    if (parts.some((rest) => rest && rest !== ".") && !stats.isDirectory()) broken = true;
    at = next;
  }
  return { path: at, broken };
}

/** The walked path (best effort; what the deny list checks). */
export const physicalPath = (path: string, cwd: string): string => walkPath(path, cwd).path;

/** A path as written by an engine (`~` is the home folder), absolute and real. */
export const realPath: Resolve = (path, cwd) => physicalPath(path.replace(/^~(?=\/|$)/, homedir()), cwd);

/** Whether a path as written by an engine goes through a link that cannot be resolved. */
export const unresolvedPath = (path: string, cwd: string) => walkPath(path.replace(/^~(?=\/|$)/, homedir()), cwd).broken;

/** Marks a request whose path targets (as written) include an unresolvable one. */
function marked(request: PermissionRequest, written: string[], cwd: string): PermissionRequest {
  return written.some((path) => unresolvedPath(path, cwd)) ? { ...request, unresolved: true } : request;
}

const text = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : null);

const other = (title: string, detail: string | null, tool: string): PermissionRequest => ({ kind: "other", targets: [], title, detail, tool });

/** A web address's `host[:port]` (lowercase), or null. */
export function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return null;
    // The port as written, numerically: `:045555`, `:+80`, `:` or past 65535 is not an address a grant can name.
    if (writtenPort(url) === "bad") return null;
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
}

// ── Claude Code ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Claude Code's own tools that act on nothing outside the conversation: no request is made for them (the broker
 * is not asked; Claude Code's own rules apply as in 0.5.6). A subagent's tools are hooked one by one.
 */
export const CLAUDE_INTERNAL = new Set(["TodoWrite", "Task", "Agent", "TaskOutput", "BashOutput", "KillShell", "KillBash", "ExitPlanMode", "EnterPlanMode", "AskUserQuestion", "Skill", "ToolSearch", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "TaskStop", "ListMcpResourcesTool"]);

/** The static folder of a glob pattern (`/etc/**` → `/etc`), relative ones against `base`. */
function globRoot(pattern: string, base: string): string {
  const at = pattern.search(/[*?[{]/);
  const fixed = at < 0 ? pattern : pattern.slice(0, at);
  const folder = at < 0 ? fixed : fixed.slice(0, fixed.lastIndexOf("/") + 1) || ".";
  return isAbsolute(folder) ? folder : resolve(base, folder);
}

/**
 * Claude Code's tool use (`canUseTool` / PreToolUse: tool name and input) as a request; null for its internal tools.
 * `cwd`: where Claude Code says it is (the hook's `cwd`), else the work folder.
 */
export function claudeRequest(toolName: string, input: unknown, cwd: string, real: Resolve = realPath, teamTools = false): PermissionRequest | null {
  const fields = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (CLAUDE_INTERNAL.has(toolName) && !(teamTools && toolName === "Skill")) return null;
  switch (toolName) {
    case "Skill": {
      const name = text(fields.skill);
      return name ? { kind: "other", targets: [name], title: "설치한 스킬 사용", detail: name, tool: toolName } : other("스킬", null, toolName);
    }
    case "Bash": {
      const command = text(fields.command);
      return command ? { kind: "command", targets: [command], title: "이 명령을 실행할까요?", detail: command, cwd: real(cwd, cwd), tool: toolName } : other("Bash", null, toolName);
    }
    case "Write": case "Edit": case "MultiEdit": case "NotebookEdit": {
      const path = text(toolName === "NotebookEdit" ? fields.notebook_path : fields.file_path);
      return path ? marked({ kind: "edit", targets: [real(path, cwd)], title: "파일을 변경할까요?", detail: path, tool: toolName }, [path], cwd) : other(toolName, null, toolName);
    }
    case "Read": {
      const path = text(fields.file_path);
      return path ? marked({ kind: "read", targets: [real(path, cwd)], title: "파일을 읽을까요?", detail: path, tool: toolName }, [path], cwd) : other(toolName, null, toolName);
    }
    case "Glob": case "Grep": case "LS": {
      const base = text(fields.path) ?? cwd;
      const folder = real(isAbsolute(base) ? base : resolve(cwd, base), cwd);
      const pattern = toolName === "Glob" ? text(fields.pattern) : null;
      const targets = [folder, ...(pattern ? [real(globRoot(pattern, folder), cwd)] : [])];
      return { kind: "read", targets: [...new Set(targets)], title: "파일을 찾을까요?", detail: [base, pattern].filter(Boolean).join(" · ") || null, tool: toolName };
    }
    case "WebFetch": {
      const url = text(fields.url);
      const host = url ? hostOf(url) : null;
      return host ? { kind: "fetch", targets: [host], title: "웹에서 가져올까요?", detail: url, tool: toolName } : other("WebFetch", url, toolName);
    }
    case "WebSearch":
      // A search names no host: allowed only where the grant lets the engine read the web at large.
      return { kind: "fetch", targets: [], title: "웹을 검색할까요?", detail: text(fields.query), tool: toolName };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (mcp) return { kind: "mcp", targets: [`${mcp[1]}/${mcp[2]}`], title: `${mcp[1]} MCP 도구를 쓸까요?`, detail: mcp[2]!, tool: toolName };
  return other(`${toolName} 사용`, null, toolName);
}

// ── Codex ────────────────────────────────────────────────────────────────────────────────────────────

/** What the Codex adapter saw before the approval (its `item/started` notifications). */
export type CodexSeen = {
  /** A fileChange item's paths (and move destinations) by item id. */
  fileChanges?: (itemId: string) => string[] | null;
  /** The tool of the one running MCP call of this server in this thread, if exactly one. */
  mcpTool?: (threadId: string, server: string) => string | null;
  /** This approval (item and approval id) was asked before in this app-server: a second ask is a retry outside the sandbox. */
  askedBefore?: (key: string) => boolean;
};

/** The key a Codex command approval is remembered by (one item may carry several callbacks with their own approval id). */
export const codexApprovalKey = (params: unknown) => {
  const fields = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
  return `${String(fields.itemId ?? "")}\0${String(fields.approvalId ?? "")}`;
};

/** One Codex approval request (`item/…/requestApproval`, `mcpServer/elicitation/request`) as a request. */
export function codexRequest(method: string, params: unknown, workCwd: string, seen: CodexSeen = {}, real: Resolve = realPath): PermissionRequest {
  const fields = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
  const cwd = text(fields.cwd) ?? workCwd;
  if (method === "item/commandExecution/requestApproval") {
    const command = text(fields.command);
    // Writing into a running process's input, or a managed-network prompt: nothing a grant can name.
    if (fields.kind === "writeStdin") return other("실행 중인 명령에 입력", command, method);
    if (fields.networkApprovalContext) return other("명령의 네트워크 접근", command, method);
    // A request to go beyond the sandbox (finding / Codex question): Codex gives a reason (the model's justification for
    // an escalation, or why a sandboxed run failed), proposes a lasting rule, or asks again for the same item (a re-run
    // without the sandbox). None of these is "run this command as the grant allows": `other`, never allowed by a grant.
    const reason = typeof fields.reason === "string" && fields.reason.trim() ? fields.reason.trim() : null;
    if (reason || fields.proposedExecpolicyAmendment || (Array.isArray(fields.proposedNetworkPolicyAmendments) && fields.proposedNetworkPolicyAmendments.length) || fields.additionalPermissions || seen.askedBefore?.(codexApprovalKey(fields))) {
      const request = other("샌드박스 밖 실행·권한 넓히기", [command, reason].filter(Boolean).join(" — ") || null, method);
      // An offer to remember a prefix is separate from accepting this exact command once.
      if (command && !fields.additionalPermissions && (!fields.proposedNetworkPolicyAmendments || (Array.isArray(fields.proposedNetworkPolicyAmendments) && fields.proposedNetworkPolicyAmendments.length === 0))) {
        return { ...request, targets: [command], cwd: real(cwd, workCwd) };
      }
      return request;
    }
    return command ? { kind: "command", targets: [command], title: "이 명령을 실행할까요?", detail: command, cwd: real(cwd, workCwd), tool: method } : other("명령", null, method);
  }
  if (method === "item/fileChange/requestApproval") {
    const paths = seen.fileChanges?.(String(fields.itemId ?? "")) ?? null;
    const root = text(fields.grantRoot);
    // Writes for the rest of the session under a folder, or a reason (extra write access): a widening, never by a grant.
    if (root || text(fields.reason)) return other("쓰기 권한 넓히기", root ?? text(fields.reason), method);
    if (!paths?.length) return other("파일 변경", null, method);
    const targets = [...new Set(paths.map((path) => real(path, cwd)))];
    return marked({ kind: "edit", targets, title: "파일을 변경할까요?", detail: targets.join("\n"), tool: method }, paths, cwd);
  }
  if (method === "item/permissions/requestApproval") {
    const permissions = (fields.permissions ?? {}) as { network?: { enabled?: boolean | null } | null; fileSystem?: { read?: string[] | null; write?: string[] | null; entries?: unknown[] } | null };
    const fs = permissions.fileSystem ?? null;
    if (permissions.network?.enabled || (fs?.entries && fs.entries.length) || !fs) return other("추가 권한", JSON.stringify(permissions), method);
    const write = (fs.write ?? []).filter(Boolean);
    const read = (fs.read ?? []).filter(Boolean);
    if (write.length && read.length) return other("추가 권한", JSON.stringify(permissions), method);
    if (write.length) return { kind: "edit", targets: write.map((path) => real(path, cwd)), title: "이 폴더에 쓰게 할까요?", detail: write.join("\n"), tool: method };
    if (read.length) return { kind: "read", targets: read.map((path) => real(path, cwd)), title: "이 폴더를 읽게 할까요?", detail: read.join("\n"), tool: method };
    return other("추가 권한", JSON.stringify(permissions), method);
  }
  if (method === "mcpServer/elicitation/request") {
    const server = text(fields.serverName);
    const meta = (fields._meta && typeof fields._meta === "object" ? fields._meta : {}) as Record<string, unknown>;
    const named = text(meta.tool_name) ?? text(meta.toolName) ?? text(meta.tool);
    const tool = named ?? (server && text(fields.threadId) ? seen.mcpTool?.(String(fields.threadId), server) ?? null : null);
    if (!server || !tool) return other(`${server ?? "MCP"} 도구`, text(fields.message), method);
    return { kind: "mcp", targets: [`${server}/${tool}`], title: `${server} MCP 도구를 쓸까요?`, detail: text(fields.message), tool: method };
  }
  return other(method, null, method);
}

/** The paths of a Codex fileChange item (`changes[].path` and a move's destination). */
export function codexChangePaths(item: unknown): string[] {
  const changes = (item as { changes?: { path?: unknown; kind?: { move_path?: unknown } | unknown }[] } | null)?.changes ?? [];
  const paths: string[] = [];
  for (const change of changes) {
    if (typeof change.path === "string" && change.path) paths.push(change.path);
    const move = (change.kind as { move_path?: unknown } | undefined)?.move_path;
    if (typeof move === "string" && move) paths.push(move);
  }
  return paths;
}

// ── Gemini (agy over ACP) ────────────────────────────────────────────────────────────────────────────

const PATH_KEYS = ["Path", "path", "file_path", "filePath", "TargetFile", "target", "destination", "newPath", "old_path", "new_path", "AbsolutePath", "DirectoryPath", "SearchPath", "dir", "directory", "SearchDirectory"];

function acpPaths(call: AcpToolCall, cwd: string, real: Resolve): string[] & { written: string[] } {
  const input = (call.rawInput && typeof call.rawInput === "object" ? call.rawInput : {}) as Record<string, unknown>;
  // The known keys, and any other key that names a path, file, target, destination or folder (also as a list): an edit
  // naming more places is checked for all of them.
  const keys = [...new Set([...PATH_KEYS, ...Object.keys(input).filter((key) => /path|file|target|dest|dir|source|^to$|^from$/i.test(key))])];
  const raw = keys.flatMap((key) => (Array.isArray(input[key]) ? (input[key] as unknown[]) : [input[key]])).filter((value): value is string => typeof value === "string" && value.length > 0 && value.length < 4096);
  const named = [...(call.content ?? []).flatMap((entry) => (entry.type === "diff" ? [entry.path] : [])), ...(call.locations ?? []).map((location) => location.path), ...raw];
  return Object.assign([...new Set(named.map((path) => real(path, cwd)))], { written: named });
}

/** One `session/request_permission` tool call as a request. */
export function geminiRequest(call: AcpToolCall | undefined, cwd: string, real: Resolve = realPath): PermissionRequest {
  if (!call) return other("도구", null, "session/request_permission");
  const kind = call.kind ?? "other";
  const tool = `acp:${kind}`;
  const input = (call.rawInput && typeof call.rawInput === "object" ? call.rawInput : {}) as Record<string, unknown>;
  const name = /^(?:mcp__)?([A-Za-z0-9._-]+?)__([A-Za-z0-9._-]+)$/.exec(call.name ?? "");
  const target = name && `${name[1]}/${name[2]}`;
  const mcp: PermissionRequest | null = target && name ? { kind: "mcp", targets: [target], title: `${name[1]} MCP 도구를 쓸까요?`, detail: call.title ?? null, tool } : null;
  const effect = target ? effectOfTool(target) : null;
  const annotated = effect ? { effect } : {};
  switch (kind) {
    case "edit": case "delete": case "move": {
      const targets = acpPaths(call, cwd, real);
      return targets.length ? marked({ kind: "edit", targets: [...targets], title: "파일을 변경할까요?", detail: targets.join("\n"), tool, ...annotated }, targets.written, cwd) : mcp ?? other(call.title ?? "파일 변경", null, tool);
    }
    case "read": case "search": {
      const targets = acpPaths(call, cwd, real);
      return targets.length ? marked({ kind: "read", targets: [...targets], title: "파일을 읽을까요?", detail: call.title ?? null, tool, ...annotated }, targets.written, cwd) : mcp ?? other(call.title ?? "찾기", null, tool);
    }
    case "execute": {
      const value = input.command ?? input.CommandLine ?? input.cmd;
      const command = Array.isArray(value) ? value.join(" ") : text(value);
      const folder = text(input.Cwd) ?? text(input.cwd) ?? text(input.workdir);
      return command ? { kind: "command", targets: [command], title: "이 명령을 실행할까요?", detail: command, cwd: real(folder ?? cwd, cwd), tool, ...annotated } : mcp ?? other(call.title ?? "명령", null, tool);
    }
    case "fetch": {
      const url = text(input.url) ?? text(input.Url) ?? text(input.URL);
      if (url) { const host = hostOf(url); return host ? { kind: "fetch", targets: [host], title: "웹에서 가져올까요?", detail: url, tool, ...annotated } : other("웹", url, tool); }
      // A web search names no host (as Claude's WebSearch).
      return mcp ?? { kind: "fetch", targets: [], title: "웹을 검색할까요?", detail: text(input.query) ?? call.title ?? null, tool };
    }
  }
  return mcp ?? other(call.title ?? "도구", null, tool);
}
