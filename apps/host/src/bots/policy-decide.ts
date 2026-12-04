import { projectHtmlPath } from "../project-html-preview.ts";
import { lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { browserSessionName, isPersonActor, type ApprovalGrant, type OutsideEffect, type PermissionRequest, type PolicyDecision, type Provider, type RequestActor } from "@workbench/contracts";
import { shellWrites } from "../pkm-guard.ts";
import { walkPath } from "./policy-request.ts";
import { isCoveredFetchProgram, isFetchProgram, privateHost, readFetch, splitTarget } from "./policy-net.ts";
import { basename, commandCovered, parseCommandLine, plainLine, programChain, quoteRule, type ParsedLine } from "./policy-command.ts";
import { deniedCommand, deniedPath, effectOfCommand, effectOfTool, inside, REMOTE_PROGRAMS, urlHosts, type FixedDeny } from "./policy-rules.ts";
import { projectPreviewControl } from "../browse-policy.ts";

// The approval broker's one decision (0.5.7 B2, plan § 3.6): a rule function, no model, no input but what it is
// handed. The adapters ask it BEFORE they make an approval card. The order (each step ends the decision):
//
//   0. No grant concerns this conversation → `ask` (0.5.6 exactly); when nobody is there to ask (the caller marked the
//      run unattended) → `deny` ("unattended").
//   1. The fixed deny list (policy-rules.ts) → `deny`, above every grant.
//   2. An outside effect (send_message, send_email, publish, delete_outside, purchase) → the grant's word for it:
//      `deny`, or `ask` (`deny` when unattended). Never `allow` in 0.5.7.
//   3. The grant not in force (paused / revoked / expired / exhausted, or past `expiresAt`), the engine not listed, the
//      budget used up → not allowed (step 6).
//   4. A one-time allowance the person gave for exactly this request (이번만 허용) → `allow`.
//   5. Inside the grant (files, commands, network, tools) → `allow` with the grant id, revision and the rule.
//   6. Otherwise: a person sent the running request (and it is not marked unattended) → `ask`; else `hold` — not run,
//      the conversation gets one line, the caller is told once per turn.

export type PolicyContext = {
  /** The grant this conversation is bound to (any state), or null: no grant concerns it. */
  grant: ApprovalGrant | null;
  provider: Provider;
  /** The conversation's work folder (real path): the grant's "project". */
  project: string;
  /** Nobody is there to answer a card (the caller said so). */
  unattended: boolean;
  now: number;
  fixed: FixedDeny;
  /** MCP servers the gateway itself handed this conversation's engine (by its own registration); others are not Workbench's. */
  gatewayServers?: string[];
  /** Owner selected local work for this team's member and this turn. */
  localTeam?: boolean;
  memberScope?: Pick<import("@workbench/contracts").MemberStartSettings, "writePaths" | "projectReadsOnly" | "excludedMcp"> | null;
  projectPreview?: boolean;
  sessionId?: string;
  /** For the deny list: the best place a word reaches, also through a broken link (default `denyResolve`). */
  denyResolve?: (path: string, cwd: string) => string | null;
  /** For coverage: a word or path as a real path, links followed (null: only the shell knows it, or a broken link). */
  resolve?: (path: string, cwd: string) => string | null;
  /** Folders always readable besides the project (the conversation's attachments). */
  readable?: string[];
  /** The person allowed exactly this request once (이번만 허용). */
  once?: (request: PermissionRequest) => boolean;
  /** Runs counted by the caller (the team unit); absent: not checked here. */
  usage?: { runsToday: number; concurrent: number; steps?: number } | null;
  /** (0.5.8 51g fix round) The platform whose shells read the line (default `process.platform`; tests inject it). */
  platform?: NodeJS.Platform;
};

/**
 * A word as a path for COVERAGE: `~` / `$HOME` expanded, walked as the OS walks it (links, then `..`); null when only
 * the shell knows it or when it goes through a link that cannot be resolved (dangling, loop, too deep).
 */
export const plainResolve = (path: string, cwd: string): string | null => {
  if (/[$`]/.test(path.replace(/^\$HOME(?=\/|$)|^\$\{HOME\}(?=\/|$)/, ""))) return null;
  const expanded = path.replace(/^~(?=\/|$)|^\$HOME(?=\/|$)|^\$\{HOME\}(?=\/|$)/, homedir());
  const walked = walkPath(isAbsolute(expanded) ? expanded : `${cwd}/${expanded}`, cwd);
  return walked.broken ? null : walked.path;
};

/** The same for the DENY list: the best place the walk reached, also through a broken link (it may only add denials). */
export const denyResolve = (path: string, cwd: string): string | null => {
  if (/[$`]/.test(path.replace(/^\$HOME(?=\/|$)|^\$\{HOME\}(?=\/|$)/, ""))) return null;
  const expanded = path.replace(/^~(?=\/|$)|^\$HOME(?=\/|$)|^\$\{HOME\}(?=\/|$)/, homedir());
  return walkPath(isAbsolute(expanded) ? expanded : `${cwd}/${expanded}`, cwd).path;
};

const splitHost = splitTarget;

/** A listed host allows itself and, written `*.example.com`, its subdomains. Ports must match when listed. */
function hostListed(target: string, listed: string[]): boolean {
  const { host, port } = splitHost(target);
  return listed.some((entry) => {
    const want = splitHost(entry.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""));
    // A port must be named exactly: a listed host without a port allows only its default port.
    if (want.port !== port) return false;
    if (want.host.startsWith("*.")) return host.endsWith(want.host.slice(1));
    return host === want.host;
  });
}

const isPerson = (actor: RequestActor | null | undefined) => isPersonActor(actor);

/** Only the single command of a Codex approval, never extra rights or a lasting policy amendment. */
export function executionOf(request: PermissionRequest): PermissionRequest {
  return request.kind === "other" && request.tool === "item/commandExecution/requestApproval" && request.cwd && request.targets.length === 1
    ? { ...request, kind: "command" } : request;
}

/** The one decision (see the file head). Pure: everything it reads is in its arguments. */
export function decide(context: PolicyContext, actor: RequestActor | null | undefined, request: PermissionRequest): PolicyDecision {
  const { grant } = context;
  if (!grant) return context.unattended ? { decision: "deny", rule: "unattended", message: UNATTENDED_LINE } : { decision: "ask" };
  const resolveWord = context.resolve ?? plainResolve;
  const denyWord = context.denyResolve ?? context.resolve ?? denyResolve;

  // 1. the fixed deny list
  const specific = executionOf(request);
  const fixed = denied(context, specific, denyWord);
  if (fixed) return { decision: "deny", rule: fixed.rule, message: `${DENY_LINE} (${fixed.reason})` };

  // 2. outside effects: never allowed in 0.5.7
  const effect = specific.effect ?? effectOf(specific);
  if (effect) {
    const word = grant.effects[effect] ?? "deny";
    if (word === "ask" && !context.unattended) return { decision: "ask" };
    return { decision: "deny", rule: `effect:${effect}${word === "ask" ? ":unattended" : ""}`, message: effectLine(effect, word === "ask") };
  }

  // 3–5. inside the grant
  const inForce = grant.state === "active" && (grant.budget.expiresAt === null || grant.budget.expiresAt > context.now);
  const usage = context.usage;
  const blocked = !inForce ? `grant:${grant.state === "active" ? "expired" : grant.state}`
    : !context.localTeam && !grant.engines.includes(context.provider) ? "engine"
    : usage && (usage.runsToday > grant.budget.maxRunsPerDay || usage.concurrent > grant.budget.maxConcurrent || (usage.steps ?? 0) > grant.budget.maxSteps) ? "budget"
    : null;
  if (!blocked) {
    if (context.once?.(request)) return { decision: "allow", grantId: grant.id, grantRevision: grant.revision, rule: "once" };
    const rule = insideGrant(context, context.localTeam ? specific : request, resolveWord);
    if (rule) return { decision: "allow", grantId: grant.id, grantRevision: grant.revision, rule };
    if (context.localTeam && inlinePythonFileEdit(specific)) {
      return { decision: "deny", rule: "team:use-file-editor", message: "이 셸 요청은 실행하지 않았습니다. 팀원은 같은 단계에서 수정할 파일 경로를 지정해 엔진의 파일 편집 도구로 이어갈 수 있습니다." };
    }
  }

  // 6. outside it
  if (isPerson(actor) && !context.unattended) return { decision: "ask" };
  const why = blocked ?? `outside:${request.kind}`;
  return { decision: "hold", grantId: grant.id, rule: why, message: holdLine(why, request) };
}

/** A fallback for an unapproved Python here-document used to edit files. Only declines the shell
 * form. The native file edit is a separate request with its own target and permission check. */
function inlinePythonFileEdit(request: PermissionRequest): boolean {
  if (request.kind !== "command" || request.targets.length !== 1) return false;
  const line = request.targets[0]!;
  if (!line.includes("<<") || !line.includes("\n") || !/\.(?:write_text|write_bytes|write)\s*\(/.test(line)) return false;
  const parsed = parseCommandLine(line);
  if (!parsed.ok) return false;
  const first = parsed.commands[0];
  return Boolean(first && /^python(?:3(?:\.\d+)?)?$/.test(basename(first.words[0] ?? ""))
    && first.words.includes("-") && first.redirects.some(redirect => redirect.op === "<<"));
}

/** The lines the conversation shows. */
export const UNATTENDED_LINE = "지켜보는 사람이 없는 실행이라 묻지 않고 거절했습니다.";
export const DENY_LINE = "Workbench가 언제나 막는 일이라 실행하지 않았습니다";
const EFFECT_WORDS: Record<OutsideEffect, string> = { send_message: "메시지 보내기", send_email: "메일 보내기", publish: "바깥에 올리기·게시", delete_outside: "바깥의 것 지우기", purchase: "결제·구매" };
const effectLine = (effect: OutsideEffect, unattended: boolean) => unattended
  ? `${EFFECT_WORDS[effect]}는 사람이 확인해야 하는데 지켜보는 사람이 없어 실행하지 않았습니다.`
  : `${EFFECT_WORDS[effect]}는 허락 범위에서 하지 않기로 해 실행하지 않았습니다.`;
const KIND_WORDS: Record<PermissionRequest["kind"], string> = { command: "명령", edit: "파일 변경", read: "파일 읽기", fetch: "웹 접근", mcp: "도구", other: "알 수 없는 동작" };
function holdLine(rule: string, request: PermissionRequest): string {
  if (rule.startsWith("grant:")) return "허락 범위가 지금 쓰이지 않는 상태(멈춤·끝남)라 실행하지 않았습니다. 사람이 확인하면 이어집니다.";
  if (rule === "engine") return "허락 범위에 없는 AI 엔진이라 실행하지 않았습니다.";
  if (rule === "budget") return "허락 범위의 한도를 다 써서 실행하지 않았습니다.";
  // 이라 / 라 by the last syllable (명령이라, 파일 변경이라, 도구라).
  const word = KIND_WORDS[request.kind];
  const last = word.charCodeAt(word.length - 1);
  const final = last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 !== 0;
  return `허락 범위 밖의 ${word}${final ? "이라" : "라"} 실행하지 않았습니다. 사람이 확인하면 이어집니다.`;
}

/** The effect a request has by the tables (a command's programs, a tool's name), or null. */
export function effectOf(request: PermissionRequest): OutsideEffect | null {
  if (request.kind === "command") return request.targets[0] ? effectOfCommand(parseCommandLine(request.targets[0])) : null;
  if (request.kind === "mcp") return request.targets.map(effectOfTool).find(Boolean) ?? null;
  return null;
}

function denied(context: PolicyContext, request: PermissionRequest, resolveWord: (path: string, cwd: string) => string | null): { rule: string; reason: string } | null {
  const { fixed, project } = context;
  switch (request.kind) {
    case "edit": case "read":
      for (const target of request.targets) {
        const hit = deniedPath(target, request.kind === "edit" ? "write" : "read", fixed, project);
        if (hit) return hit;
      }
      return null;
    case "command": {
      const line = request.targets[0] ?? "";
      const cwd = request.cwd ?? project;
      const cwdHit = deniedPath(cwd, "read", fixed, project);
      if (cwdHit) return cwdHit;
      const parsed = parseCommandLine(line);
      const hit = deniedCommand(line, parsed, { fixed, project, cwd, resolveWord });
      if (hit) return hit;
      // What the command writes, as far as its text tells (pkm-guard.ts `shellWrites`: the vault check's own reading).
      for (const target of shellWrites(line)) {
        const real = resolveWord(target, cwd);
        if (real === null) continue;
        const writeHit = deniedPath(real, "write", fixed, project);
        if (writeHit) return writeHit;
      }
      return null;
    }
    case "fetch":
      // ANY host on one of the gateway's own ports (finding 4: names are not resolved, mapped / numeric forms normalised).
      for (const target of request.targets) {
        const { port } = splitHost(target);
        if (port !== null && fixed.gatewayPorts.includes(port)) return { rule: "deny:gateway", reason: "Workbench 게이트웨이의 포트" };
      }
      return null;
    default:
      return null;
  }
}

/**
 * One entry of `files.write` / `files.readPaths` and whether it holds a path (third review, T4): `exact:<path>` that
 * path only (what "범위에 추가" adds); `tree:<path>` the folder and everything under it (only for a held request that
 * was explicitly a folder); a plain entry (written in an approved proposal) the folder and everything under it.
 */
export function placeEntryHolds(entry: string, path: string, project: string, resolveWord: (path: string, cwd: string) => string | null): boolean {
  const exact = entry.startsWith("exact:");
  const body = exact ? entry.slice(6) : entry.startsWith("tree:") ? entry.slice(5) : entry;
  const root = resolveWord(body, project);
  if (root === null) return false;
  return exact ? root === path : inside(root, path);
}

/** An exact command entry (`exact:[<folder relative to the project>] <line>`): that line only, run from that folder. */
export const EXACT_COMMAND = /^exact:\[([^\]]*)\] (.+)$/;

/**
 * Whether a covered line NAMES A PLACE outside the write scope (third review T1): with a running folder that starts at
 * the request's folder and follows each `cd`, every word that is not the program name is read — a positional word as a
 * whole and, if it holds `=`, also what follows the first `=`; a long option's value after `=`; a short option's attached
 * remainder (`-ovalue` → `value`) and, when the word holds `/`, `~` or `..`, the word without its leading dashes. A word
 * names a place when it holds `/`, starts with `~`, is `.` / `..` or has a `..` segment, or is the name of an entry in
 * the running folder. Each such word must walk (links followed, `..` from the real folder, nothing broken) to a path
 * inside the write scope. A `scheme://` word is a place outside, except an http(s) address given to a covered fetch
 * program (its own rule). `cd` with no argument, `cd -`, `pushd`, `popd`: not covered. Returns the offending word, or null.
 */
export function placeOutside(parsed: Extract<ParsedLine, { ok: true }>, cwd: string, writable: (path: string) => boolean, addresses = true): string | null {
  let at = cwd;
  if (!writable(at)) return ".";
  const namesPlace = (word: string, folder: string) => {
    if (word === "" || word === "-") return false;
    if (word.includes("/") || word.startsWith("~") || word === "." || word === ".." || word.split(/[\\/]+/).includes("..")) return true;
    try { lstatSync(join(folder, word)); return true; } catch { return false; }
  };
  const resolveIn = (word: string, folder: string): string | null => {
    const expanded = word.replace(/^~(?=\/|$)/, homedir());
    if (word.startsWith("~") && expanded === word) return null; // ~name: never plain, refused anyway
    const walked = walkPath(isAbsolute(expanded) ? expanded : `${folder}/${expanded}`, folder);
    return walked.broken ? null : walked.path;
  };
  for (const [index, command] of parsed.commands.entries()) {
    const [program, ...args] = command.words;
    if (program === undefined) continue;
    const name = basename(program);
    if (name === "pushd" || name === "popd") return name;
    if (name === "cd") {
      // Fourth look F2: a line may not leave the shell somewhere else — a `cd` is covered only when another command
      // follows it in the same line (`cd 자료 && ls`), never as the line's last command.
      if (index === parsed.commands.length - 1) return "cd";
      const target = args[0];
      if (target === undefined || target === "-" || args.length > 1) return "cd";
      const real = resolveIn(target, at);
      if (real === null || !writable(real)) return target;
      at = real;
      continue;
    }
    const fetcher = isCoveredFetchProgram(name);
    // Options that make a program take its places from the data it reads (an archive's absolute names): not covered.
    if (name === "tar" && args.some((word, position) => word === "--absolute-names" || word === "--absolute-paths" || (/^-?[A-Za-z]*P[A-Za-z]*$/.test(word) && (word.startsWith("-") || position === 0)))) return "tar -P";
    if (name === "unzip" && args.some((word) => /^-[A-Za-z]*:/.test(word))) return "unzip -:";
    for (const [position, word] of args.entries()) {
      // A jq object projection is data syntax. Still check every input pathname and every option.
      if (name === "jq" && position === 0 && word.startsWith("{") && word.endsWith("}")
        && word.slice(1, -1).split(",").every(field => /^\s*\w+(?:\s*:\s*\(\.\w+\s*\|\s*keys\))?\s*$/.test(field))) continue;
      const candidates: string[] = [];
      if (word.startsWith("--")) {
        const eq = word.indexOf("=");
        if (eq >= 0) candidates.push(word.slice(eq + 1));
      } else if (word.startsWith("-") && word.length > 1) {
        if (word.length > 2) candidates.push(word.slice(2));
        if (/[/~:]|\.\./.test(word)) candidates.push(word.replace(/^-+/, ""));
      } else {
        candidates.push(word);
        const eq = word.indexOf("=");
        if (eq > 0) candidates.push(word.slice(eq + 1));
      }
      // An http(s) address given to a covered fetch program follows the fetch rule (policy-net.ts), not this one.
      const exempt = (candidate: string) => fetcher && /^https?:\/\//i.test(candidate);
      for (let index = candidates.length - 1; index >= 0; index -= 1) if (exempt(candidates[index]!)) candidates.splice(index, 1);
      for (const candidate of [...candidates]) {
        // Fourth look F1: the parts after `,` and `:` and the rest after a leading `@` are read as places too.
        if (candidate.startsWith("@")) candidates.push(candidate.slice(1));
        for (const part of candidate.split(/[,:]/).slice(1)) candidates.push(part);
        if (candidate.includes(",")) candidates.push(candidate.split(",")[0]!);
      }
      for (const candidate of candidates) {
        // An ADDRESS (fourth look F1): a `:` before the first `/`, or a `:` and no `/` at all (`host:path`, `evil:repo`,
        // `scheme://…`). Not covered — except an http(s) URL given to a covered fetch program (its own rule). A colon
        // in a script name (`npm run test:unit`) is held too: the rule does not tell a name from a remote place.
        // (Not for a Workbench tool's own line — `addresses` false: its words are text for the gateway, e.g. a member's
        // `workbench-team done --summary '확인: 끝'`; nothing in such a line reaches a remote place.)
        if (addresses && /^[^/]*:/.test(candidate)) return word;
        if (!namesPlace(candidate, at)) continue;
        const real = resolveIn(candidate, at);
        if (real === null || !writable(real)) return word;
      }
    }
  }
  return null;
}

/** The grant's rule that allows the request, or null. */
function insideGrant(context: PolicyContext, request: PermissionRequest, resolveWord: (path: string, cwd: string) => string | null): string | null {
  const grant = context.grant!;
  const project = context.project;
  const writable = (path: string) => (context.memberScope?.writePaths == null || (inside(project, path) && context.memberScope.writePaths.some(entry => placeEntryHolds(entry, path, project, resolveWord))))
    && (context.localTeam === true || (grant.files.write === "project" ? inside(project, path) : grant.files.write.some((entry) => placeEntryHolds(entry, path, project, resolveWord))));
  const readable = (path: string) => context.memberScope?.projectReadsOnly ? inside(project, path) : grant.files.read === "anywhere" || inside(project, path) || writable(path) || (context.readable ?? []).some((root) => inside(root, path))
    || (grant.files.readPaths ?? []).some((entry) => placeEntryHolds(entry, path, project, resolveWord));
  if (request.unresolved) return null;
  switch (request.kind) {
    case "read":
      return request.targets.length && request.targets.every(readable) ? (context.localTeam ? "team:local-read" : `files.read:${grant.files.read}`) : null;
    case "edit":
      return request.targets.length && request.targets.every(writable) ? (context.localTeam ? "team:local-write" : `files.write:${grant.files.write === "project" ? "project" : "paths"}`) : null;
    case "fetch":
      if (grant.network.fetch === "none") return null;
      // "read": public hosts on their scheme's own port only (a target names a port only when it is not the default).
      if (grant.network.fetch === "read") return request.targets.every((target) => !privateHost(splitHost(target).host) && splitHost(target).port === null) ? "network.read" : null;
      return request.targets.length && request.targets.every((target) => hostListed(target, grant.network.fetch as string[])) ? "network.hosts" : null;
    case "mcp": {
      const [target] = request.targets;
      if (!target || request.targets.length !== 1) return null;
      const server = target.slice(0, target.indexOf("/"));
      // Fourth look F3: Workbench's own servers count only when the gateway itself handed this conversation a server of
      // that name (`gatewayServers`), never by the name alone (a project `.mcp.json` could define one).
      const registered = (context.gatewayServers ?? []).includes(server);
      if (GATEWAY_TOOLS.has(server) && registered) return `tools:${server}`;
      if (context.memberScope?.excludedMcp?.includes(`mcp:${target}`)) return null;
      const entry = grant.tools.find((tool) => tool === `mcp:${target}` || (tool.startsWith("workbench-") && tool === server && registered));
      return entry ? `tools:${entry}` : context.localTeam && !server.startsWith("workbench-") ? "team:local-tool" : null;
    }
    case "command":
      return commandInside(context, request, resolveWord, writable, readable);
    case "other":
      return context.localTeam && request.tool === "Skill" && request.targets.length === 1 && /^[\p{L}\p{N}._:-]+$/u.test(request.targets[0]!) ? "team:local-skill" : null;
  }
}

/** Only the session's own gateway wrapper can hand a browser action on to the native tab. */
export function ownBrowserArgs(args: string[], sessionId?: string): string[] | null {
  const selectors = args.filter(arg => /^(?:-s|--session)(?:=|$)/.test(arg));
  if (!selectors.length) return args;
  if (!sessionId || selectors.length !== 1 || selectors[0] !== args[0]) return null;
  const expected = browserSessionName(sessionId);
  if (args[0] === "-s" || args[0] === "--session") return args[1] === expected ? args.slice(2) : null;
  return args[0] === `-s=${expected}` || args[0] === `--session=${expected}` ? args.slice(1) : null;
}

/** Public web, or a development server explicitly addressed on this PC. Gateway ports are checked separately. */
function teamBrowserUrl(url: URL): boolean {
  if (!url.port && !privateHost(url.hostname)) return true;
  return Number(url.port) >= 1024 && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
}

/** A command inside the grant: every part covered, its folder and every file it writes inside the write scope, its network inside the network rule. */
function commandInside(context: PolicyContext, request: PermissionRequest, resolveWord: (path: string, cwd: string) => string | null, writable: (path: string) => boolean, readable: (path: string) => boolean): string | null {
  const grant = context.grant!;
  const line = request.targets[0];
  if (!line || request.targets.length !== 1) return null;
  const cwd = request.cwd ?? context.project;
  const parsed = parseCommandLine(line);
  if (!parsed.ok) return null;
  // Only plain words (policy-command.ts `plainLine`): no shell expansion ever reaches a line a grant allows. The one
  // narrowing (0.5.8 51g): on the gateway's own report tool line, a whole-word quote may hold every character the shell
  // takes literally there (free text for the gateway: an offer, a summary, a question) — see `gatewayToolText`.
  // Fix round: the literal rule holds for sh, dash, bash, zsh and ksh — not for PowerShell, cmd.exe or fish — so on Windows
  // there is no literal mode and every line's quote holds plain characters only (`quoteRule`); fish is met by excluding
  // `\` and the PowerShell quote characters everywhere (`literalInQuote`).
  const quotes = quoteRule(gatewayToolText(line, parsed) !== null, context.platform ?? process.platform);
  const toolText = quotes === "literal" ? gatewayToolText(line, parsed) : null;
  // A wrapped tool line (`bash -lc '<script>'`, the way Codex shows commands): its outer form is fixed by the pattern
  // (one single-quoted word with no `'` or `\`), and the script is what the literal rule reads.
  const literal = toolText !== null ? plainLine(toolText, "literal") : plainLine(line, quotes === "literal" ? "plain" : quotes);
  if (!literal && !(context.localTeam && (context.platform ?? process.platform) !== "win32" && parsed.opaque.length === 0)) return null;
  const toolLine = toolText !== null;
  const [single] = parsed.commands;
  if (!parsed.opaque.length && parsed.commands.length === 1 && single && !single.redirects.length) {
    const [program, ...args] = single.words;
    const browser = program === "playwright-cli" || program === "workbench-browser";
    const words = browser ? ownBrowserArgs(args, context.sessionId) : args;
    if (!words) return null;
    if (browser && context.projectPreview && inside(context.project, cwd)) {
      if (context.localTeam && projectPreviewControl(words)) return "team:project-preview";
      const [action, ...args] = words;
      if ((action === "screenshot" && (args.length === 0 || (args.length === 2 && args.every(n => /^\d{2,4}$/.test(n)))))
        || (action === "snapshot" && args.length === 0) || (action === "press" && args.length === 1 && ["ArrowRight", "ArrowLeft", "PageUp", "PageDown"].includes(args[0]!))) return "team:project-preview";
    }
    if (browser && words[0] === "project-preview") {
      if (words.length !== 2 || !projectHtmlPath(words[1]!) || !inside(context.project, cwd)) return null;
      const file = resolveWord(words[1]!, context.project);
      return file && inside(context.project, file) && readable(file) ? "team:project-preview" : null;
    }
    if (browser && ["tab-use", "tab-open", "tab-new", "goto", "open"].includes(words[0]!) && words.length > 1) {
      if (words.length !== 2 || !/^https?:\/\//i.test(words[1]!)) return null;
      let url: URL;
      try { url = new URL(words[1]!); } catch { return null; }
      if (url.username || url.password || context.fixed.gatewayPorts.includes(Number(url.port || (url.protocol === "https:" ? 443 : 80)))) return null;
      const listed = toolCommand(grant.tools, parsed);
      if (!writable(cwd) && !inside(context.project, cwd)) return null;
      if (listed) return listed;
      if (context.localTeam && teamBrowserUrl(url)) return "team:browser";
      return null;
    }
  }
  // The line names no place outside the write scope, from a folder inside it, following each `cd` (third review T1).
  // One narrow exception: a line that is only a Workbench tool the grant lists (`workbench-peers …`) may also run from and
  // name places in the project when the grant writes nowhere there (the read-only grant), and any place the grant may
  // READ (a mission's `workbench-bot case file --source <a file of its watched folder>`): those tools write nothing a
  // line names — what they are handed is checked again by the gateway (case-sources.ts, team-tool.ts).
  const workbenchTool = toolCommand(grant.tools, parsed)?.startsWith("tools:workbench-") ?? false;
  const scope = workbenchTool ? (path: string) => writable(path) || inside(context.project, path) || readable(path) : writable;
  if (placeOutside(parsed, cwd, scope, !workbenchTool) !== null) return null;
  const programs = parsed.commands.map((command) => programChain(command));
  if (programs.some((chain) => chain.programs.some((program) => REMOTE_PROGRAMS.has(program)))) return null;
  // Exact entries ("범위에 추가"): that line only, from that folder (T3).
  const exact = grant.commands.allow.map((entry) => EXACT_COMMAND.exec(entry)).find((match) => match && match[2] === line.trim() && resolveWord(match[1] || ".", context.project) === cwd);
  const prefixes = grant.commands.allow.filter((entry) => !entry.startsWith("exact:"));
  const local = context.localTeam && parsed.opaque.length === 0 && !programs.some((chain) => chain.programs.includes("workbench-credential"));
  const rule = (exact ? `commands:${exact[0]}` : null) ?? toolCommand(grant.tools, parsed) ?? (() => { const entry = commandCovered(line, parsed, prefixes); return entry ? `commands:${entry}` : null; })() ?? (local ? "team:local-command" : null);
  if (!rule) return null;
  // Every file the line writes (redirections, rm/mv/cp…, sed -i, tee, dd of=) inside the write scope.
  // (On the gateway's tool line the text reader `shellWrites`, which does not know quotes, would take a `>` or `;` of the
  // free text for a redirection or a new command; that line has no redirection by the quote-exact parse (toolCommand)
  // and its program writes nothing a line names, so only the parsed redirections count there — none.)
  const writes = [...(toolLine ? [] : shellWrites(line)), ...parsed.commands.flatMap((command) => command.redirects.filter((entry) => entry.op.includes(">")).map((entry) => entry.target))];
  for (const target of writes) {
    if (target === "/dev/null" || target.startsWith("&")) continue;
    const real = resolveWord(target, cwd);
    if (real === null || !writable(real)) return null;
  }
  // Fetching programs (curl, wget, httpie / xh, aria2c) by ALLOW-LIST (policy-net.ts, findings 2–3): every word a plain
  // http(s) address or a listed option, every file or folder it may write inside the write scope, every address inside
  // the network rule. Anything else is not covered. A fetching program anywhere in the chain (`xargs curl`) counts.
  for (const chain of programs) {
    if (!chain.programs.some(isFetchProgram)) continue;
    if (!isCoveredFetchProgram(chain.programs.at(-1) ?? "") || chain.programs.slice(0, -1).some(isFetchProgram)) return null;
    const reading = readFetch(chain.words);
    if (!reading || grant.network.fetch === "none") return null;
    for (const target of reading.writes) {
      const real = resolveWord(target, cwd);
      if (real === null || !writable(real)) return null;
    }
    // Ports by allow-list: the scheme's own port, or `host:port` named exactly in the grant's list.
    for (const url of reading.urls) {
      if (url.port !== null && context.fixed.gatewayPorts.includes(url.port)) return null;
      const host = url.host.includes(":") ? `[${url.host}]` : url.host;
      const target = url.standard ? host : `${host}:${url.port}`;
      if (grant.network.fetch === "read" && (privateHost(url.host) || !url.standard)) return null;
      if (Array.isArray(grant.network.fetch) && !hostListed(target, grant.network.fetch as string[])) return null;
    }
  }
  return rule;
}

/**
 * Tools that only talk to the gateway, which checks the conversation and its key itself and validates every path they
 * name: `workbench-team` (0.5.7 B5: how a member reports its step — done / ask / wait / verdict …) and `workbench-bot`
 * (how a creator hands in a plan and an expert files a case or offers a memory line). No grant has to list them — a
 * team's or a read-only mission's conversation could otherwise never report — and they reach nothing but the gateway.
 * As plain single commands only: with a redirection or a second command the line is not covered.
 */
const GATEWAY_TOOLS = new Set(["workbench-team", "workbench-bot"]);

/**
 * (0.5.8 51g) The text of a line that IS the gateway's own report tool and nothing else, or null: one simple command, no
 * redirection, no substitution / expansion / subshell / comment (toolCommand), whose program is `workbench-team` or
 * `workbench-bot` (no `/`, no assignment) AND is the first word exactly as written of the line — or of the script of
 * the narrow `bash -lc '<script>'` form below — so not quoted, not behind `env` / `PATH=…`, not a path to a look-alike.
 * That name resolves to the gateway's spool wrapper as far as the process environment goes: the gateway puts its tool
 * folders (`<data>/bot-tool/bin`, `<data>/team-tool/bin`) FIRST on every engine's PATH (engine-env.ts `engineEnv`
 * front), the data folder is on the fixed deny list, `~/.local/bin` and `~/bin` are write-denied, and a covered line can
 * neither set PATH nor name a program by path. A login shell's rc files (`bash -lc`, Claude Code's shell snapshot) may
 * put a folder of the person's own before it — only a `workbench-bot` already there would win (a 0.5.7 limit).
 */
function gatewayToolText(line: string, parsed: ParsedLine): string | null {
  const rule = toolCommand([], parsed);
  if (!rule || !GATEWAY_TOOLS.has(rule.slice("tools:".length))) return null;
  const name = rule.slice("tools:".length);
  const trimmed = line.trim();
  if (trimmed.split(/[ \t]/)[0] === name) return trimmed;
  // (fix round) 0.5.7 already reads `sh -c '<script>'` as its script for EVERY entry (policy-command.ts `shellScript`:
  // `bash -lc 'npm test'` is covered by the prefix `npm test`), so the tool line goes through the same unwrap — in its
  // narrowest form only: a POSIX shell by name, `-c` or `-lc`, one single-quoted word holding neither `'` nor `\`
  // (exact in every shell that might read the outer line, fish included), whose script starts with the tool's name.
  const wrapped = /^(?:\/(?:usr\/)?bin\/)?(?:bash|sh|zsh|dash|ksh) -l?c '([^'\\]*)'$/.exec(trimmed);
  const script = wrapped ? wrapped[1]!.trim() : null;
  return script !== null && script.split(/[ \t]/)[0] === name ? script : null;
}

/**
 * A line that is one of Workbench's own tools as a plain command (`workbench-peers read …`), allowed by the grant's
 * `tools` list: `workbench-<name>`; `workbench-credential` needs `credential:<item>` for the item it names;
 * `playwright-cli` needs `browser:<domain>` for every address it opens (and some `browser:` entry at all).
 */
function toolCommand(tools: string[], parsed: Extract<ParsedLine, { ok: true }> | ParsedLine): string | null {
  if (!parsed.ok || parsed.opaque.length || parsed.commands.length !== 1) return null;
  const command = parsed.commands[0]!;
  if (command.redirects.length) return null;
  const [program, ...args] = command.words;
  if (!program || program.includes("/") || /=/.test(program)) return null;
  const name = basename(program);
  if (name === "workbench-credential") {
    const at = args.indexOf("--name");
    const item = at >= 0 ? args[at + 1] : args.find((word, index) => index > 0 && !word.startsWith("-"));
    return item && tools.includes(`credential:${item}`) ? `tools:credential:${item}` : null;
  }
  if (name === "playwright-cli" || name === "workbench-browser") {
    const domains = tools.filter((tool) => tool.startsWith("browser:")).map((tool) => tool.slice(8));
    if (!domains.length) return null;
    const hosts = urlHosts(args);
    if (hosts.includes("?") || !hosts.every((host) => hostListed(host, domains.map((domain) => (domain.startsWith("*.") ? domain : domain))))) return null;
    return `tools:browser:${hosts[0] ? domains.find((domain) => hostListed(hosts[0]!, [domain])) : domains[0]}`;
  }
  // The gateway's own report tools: a grant never has to list them (see GATEWAY_TOOLS).
  if (GATEWAY_TOOLS.has(name)) return `tools:${name}`;
  if (name.startsWith("workbench-") && tools.includes(name)) return `tools:${name}`;
  return null;
}
