import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { HookCallbackMatcher, HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { AccessMode } from "@workbench/contracts";

// What a new engine session is told about its work and the vault, and what keeps it from writing
// into the vault. The instruction ("찾아서 읽어도 된다, 쓰지 마라") goes into the context card; the
// rule itself is enforced, not asked for: Claude through a PreToolUse hook that denies writes under
// the vault, Codex by keeping the vault outside its writable roots. With full access Codex has no
// sandbox, and a shell command can always reach further than a tool check sees: the screen says so.

/** The context card's size limit (UTF-8 bytes). */
export const CARD_LIMIT = 2048;

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

/** The project part of a context card (project.ts `cardInfo`). */
export type CardProject = { note: string; exists: boolean; stage: string | null; tags: string[]; decisions: string[]; questions: string[] };

/** A line cut to at most this many UTF-8 bytes (on a character boundary). */
function clip(text: string, limit: number) {
  let out = text.replace(/\s+/g, " ").trim();
  if (bytes(out) <= limit) return out;
  while (bytes(`${out}…`) > limit) out = out.slice(0, -1);
  return `${out}…`;
}

/**
 * A new session's context card, in at most 2 KB: the work, its project note (stage, tags, recent
 * decisions, open questions), where the vault is and which of its folders the user hid, and the
 * notes pinned to the work. The general context (decisions, research) already comes from the
 * Achmage hooks.
 */
export function contextCard(input: { title: string; folders: string[]; cwd: string; vault: string | null; pinned: string[]; project?: CardProject | null; hidden?: string[]; find?: string | null; vaultWrite?: VaultWritePolicy }) {
  const head = [
    "[Achmage Workbench 맥락 카드]",
    `작업: ${input.title}${input.folders.length ? ` · 분류: ${input.folders.join(" / ")}` : ""}`,
    `작업 폴더: ${input.cwd}`,
  ];
  const project = input.project ?? null;
  if (project) {
    head.push(`프로젝트 노트: ${project.note}${project.exists ? "" : " (아직 없음)"} — 사람이 단계·태그·결정·열린 질문을 정리하는 곳입니다. 고쳐 달라는 요청이 있을 때만 고치세요.`);
    const facts = [project.stage ? `단계: ${project.stage}` : null, project.tags.length ? `태그: ${project.tags.map((tag) => `#${tag}`).join(" ")}` : null].filter(Boolean);
    if (facts.length) head.push(clip(facts.join(" · "), 240));
  }
  if (input.vault) {
    head.push(...vaultLines(input.vault, input.vaultWrite ?? "none"));
    // The user hid these in Notebook Navigator: hidden from engines too (decision 2026-10-29).
    if (input.hidden?.length) head.push(clip(`- 사용자가 숨긴 폴더·파일(읽지도 찾지도 마세요): ${input.hidden.join(", ")}`, 360));
  }
  if (input.find) head.push(clip(input.find, 240));
  const lines = [...head];
  const fits = (more: string[]) => bytes([...lines, ...more].join("\n")) <= CARD_LIMIT;
  if (project?.decisions.length) {
    const block = ["최근 결정(사람이 고른 것, 오래된 것부터):", ...project.decisions.map((entry) => `- ${clip(entry, 160)}`)];
    while (block.length > 1 && !fits(block)) block.splice(1, 1);
    if (block.length > 1) lines.push(...block);
  }
  if (project?.questions.length) {
    const block = ["열린 질문:", ...project.questions.map((entry) => `- ${clip(entry, 160)}`)];
    while (block.length > 1 && !fits(block)) block.splice(1, 1);
    if (block.length > 1) lines.push(...block);
  }
  if (input.pinned.length) {
    lines.push("이 작업에 고정한 노트(먼저 읽을 것):");
    for (const [index, path] of input.pinned.entries()) {
      const rest = input.pinned.length - index - 1;
      const next = `- ${path}`;
      const tail = rest ? `… 외 ${rest}개` : "";
      if (bytes([...lines, next, tail].join("\n")) > CARD_LIMIT) {
        lines.push(`… 외 ${input.pinned.length - index}개`);
        break;
      }
      lines.push(next);
    }
  }
  let card = lines.join("\n");
  // A very long work name or path: cut at the limit (on a character boundary).
  while (bytes(card) > CARD_LIMIT) card = card.slice(0, -16);
  return card;
}

/**
 * What engines may write in the vault (0.6.4, the owner 2026-12-16: "급할 때 쓰기가 안 되니까"): `none` — nothing, as
 * before; `add` — new files and folders only (the default: a note asked for can be put there, a note that is there is
 * never changed, moved or removed); `all` — the vault is not guarded.
 */
export type VaultWritePolicy = "none" | "add" | "all";

/** The card's two lines about the vault, in the words of what Workbench enforces. */
export function vaultLines(vault: string, policy: VaultWritePolicy): string[] {
  if (policy === "add") return [
    `옵시디언 볼트(사람 원본): ${vault}`,
    "- 관련 노트는 볼트에서 찾아 읽어도 됩니다. 사람이 시키면 볼트에 새 파일을 넣을 수 있습니다. 이미 있는 노트는 고치거나 지우거나 옮기지 마세요(Workbench가 막습니다).",
  ];
  if (policy === "all") return [
    `옵시디언 볼트(사람 원본): ${vault}`,
    "- 관련 노트는 볼트에서 찾아 읽어도 됩니다. 볼트에 쓰는 일은 사람이 시켰을 때만 하고, 이미 있는 노트를 고치거나 지우기 전에는 무엇을 바꾸는지 먼저 말하세요.",
  ];
  return [
    `옵시디언 볼트(사람 원본, 읽기 전용): ${vault}`,
    "- 관련 노트는 볼트에서 찾아 읽어도 됩니다. 볼트 안에는 파일을 만들거나 고치거나 지우지 마세요(Workbench가 막습니다).",
  ];
}

/** The real path of a file or of its nearest existing folder (a link cannot hide the vault). */
export function realish(path: string) {
  let at = path;
  const rest: string[] = [];
  while (!existsSync(at) && dirname(at) !== at) {
    rest.unshift(basename(at));
    at = dirname(at);
  }
  try {
    return resolve(realpathSync(at), ...rest);
  } catch {
    return path;
  }
}

export const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const FILE_TOOLS: Record<string, string[]> = { Write: ["file_path"], Edit: ["file_path"], MultiEdit: ["file_path"], NotebookEdit: ["notebook_path"] };

/** Commands whose path arguments are all written (or removed); `mv` also removes its sources. */
const WRITES_ALL = new Set(["rm", "rmdir", "mkdir", "touch", "truncate", "chmod", "chown", "ln", "mv", "unlink", "shred"]);
/** Commands that write only their last path (the destination); their sources are only read. */
const WRITES_LAST = new Set(["cp", "rsync", "install", "scp"]);

/** Shell words of one simple command: quotes keep spaces, adjacent pieces join (`"a b"/c`). */
export function shellWords(segment: string) {
  const words: string[] = [];
  let current = "";
  let quote: string | null = null;
  let started = false;
  for (let index = 0; index < segment.length; index += 1) {
    const character = segment[index]!;
    if (quote) {
      if (character === quote) quote = null;
      else if (character === "\\" && quote === '"' && index + 1 < segment.length) current += segment[++index];
      else current += character;
    } else if (character === '"' || character === "'") {
      quote = character;
      started = true;
    } else if (/\s/.test(character)) {
      if (started) words.push(current);
      current = "";
      started = false;
    } else {
      current += character === "\\" && index + 1 < segment.length ? segment[++index] : character;
      started = true;
    }
  }
  if (started) words.push(current);
  return words;
}

/** Commands that make their path arguments when they are not there (and leave what is there, or touch it). */
const MAKES = new Set(["mkdir", "touch", "ln"]);
/** Copy-like commands whose destination may be a folder the sources' names land in. */
const INTO_FOLDER = new Set(["cp", "install", "mv"]);

/**
 * One thing a shell command writes: `create` makes the path (replacing what is there); `change` alters or removes
 * something that is there. `sources`: for cp / mv / install, what is copied or moved to the path. `dir`: the folder the
 * line changed into before (`cd`, `pushd`), as written — a relative path is read from there. `exact`: the destination is
 * the path itself even where a folder of that name is there (`cp -T`).
 */
export type ShellWrite = { target: string; kind: "create" | "change"; program: string; sources?: string[]; dir?: string; exact?: boolean };

/**
 * The simple commands of a line: split at `&&`, `||`, `;`, `|` and new lines that are not inside quotes (a path or a
 * `$(… | …)` inside quotes stays with its command).
 */
function shellSegments(command: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]!;
    if (quote) { current += character; if (character === quote) quote = null; else if (character === "\\" && quote === '"' && index + 1 < command.length) current += command[++index]!; continue; }
    if (character === "\\" && index + 1 < command.length) { current += character + command[++index]!; continue; }
    if (character === '"' || character === "'") { quote = character; current += character; continue; }
    if (character === ";" || character === "\n" || character === "|" || (character === "&" && command[index + 1] === "&")) {
      if (character === "&" || (character === "|" && command[index + 1] === "|")) index += 1;
      out.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  out.push(current);
  return out;
}

/**
 * What a shell command writes, as far as can be told from its text (best effort: a script
 * or an interpreter can always write more): redirections, `tee`, `dd of=`, `sed -i`, the
 * arguments of rm/mv/mkdir/touch…, the destination of cp/rsync (also given by `-t`), the targets of `git -C`.
 * A `cd` or `pushd` earlier in the line is followed (0.6.4): what comes after is read from that folder.
 */
export function shellWriteOps(command: string): ShellWrite[] {
  const ops: ShellWrite[] = [];
  let here: string | undefined;
  const push = (op: ShellWrite) => ops.push(here === undefined ? op : { ...op, dir: here });
  for (const whole of shellSegments(command)) {
    // A subshell or a group opens with a bracket: the command is what follows it.
    const segment = whole.replace(/^[\s({]+/, "");
    const redirect = /(^|[^<0-9&])[0-9&]?>{1,2}\s*((?:"[^"]*"|'[^']*'|\\.|[^\s;&|"'()])+)/g;
    for (const match of segment.matchAll(redirect)) push({ target: shellWords(match[2]!)[0] ?? "", kind: "create", program: ">" });
    const words = shellWords(segment.replace(redirect, "$1 ")).filter((word) => !/^[A-Z_][A-Z0-9_]*=/.test(word));
    let at = 0;
    while (words[at] === "sudo" || words[at] === "env" || words[at] === "command" || words[at] === "nohup") at += 1;
    const name = (words[at] ?? "").split("/").pop() ?? "";
    const rest = words.slice(at + 1);
    if (name === "cd" || name === "pushd") {
      const to = rest.find((word) => !word.startsWith("-"));
      // Where it goes from here; `cd` alone is the home folder, an absolute or home path starts over.
      here = to === undefined ? "~" : isAbsolute(to) || to.startsWith("~") || here === undefined ? to : join(here, to);
      continue;
    }
    // A destination named by a flag (`cp -t DIR a b`, `--target-directory=DIR`): the other paths are its sources.
    let targetDir: string | undefined;
    const exact = INTO_FOLDER.has(name) && rest.some((word) => word === "--no-target-directory" || /^-[a-zA-Z]*T[a-zA-Z]*$/.test(word));
    const plain: string[] = [];
    for (let index = 0; index < rest.length; index += 1) {
      const word = rest[index]!;
      if (INTO_FOLDER.has(name) || name === "ln") {
        const long = /^--target-directory(?:=(.*))?$/.exec(word);
        if (long) { targetDir = long[1] ?? rest[++index]; continue; }
        if (/^-[a-zA-Z]*t$/.test(word)) { targetDir = rest[++index]; continue; }
      }
      if (word && !word.startsWith("-")) plain.push(word);
    }
    const args = plain;
    if (targetDir !== undefined && targetDir !== "") {
      if (name === "mv") for (const target of args) push({ target, kind: "change", program: name });
      push({ target: targetDir, kind: "create", program: name, sources: args });
    }
    else if (name === "tee") for (const target of args) push({ target, kind: "create", program: name });
    else if (name === "mv" && args.length >= 2) { for (const target of args.slice(0, -1)) push({ target, kind: "change", program: name }); push({ target: args.at(-1)!, kind: "create", program: name, sources: args.slice(0, -1), ...(exact ? { exact } : {}) }); }
    else if (WRITES_ALL.has(name)) for (const target of args) push({ target, kind: MAKES.has(name) ? "create" : "change", program: name });
    else if (WRITES_LAST.has(name) && args.length >= 2) push({ target: args.at(-1)!, kind: "create", program: name, ...(INTO_FOLDER.has(name) ? { sources: args.slice(0, -1) } : {}), ...(exact ? { exact } : {}) });
    else if (name === "dd") for (const word of words.filter((entry) => entry.startsWith("of="))) push({ target: word.slice(3), kind: "create", program: name });
    else if ((name === "sed" || name === "perl") && words.some((word) => /^-[a-zA-Z]*i/.test(word))) for (const target of args.slice(1)) push({ target, kind: "change", program: name });
    else if (name === "git") {
      const dir = words[words.indexOf("-C") + 1];
      if (words.includes("-C") && dir && /^(checkout|commit|apply|reset|restore|mv|rm|stash|pull|merge|clean|switch|add|init|clone)$/.test(args.find((word) => word !== dir) ?? "")) push({ target: dir, kind: "change", program: name });
    } else if (name === "unzip" || name === "tar") {
      const flag = words.findIndex((word) => word === "-d" || word === "-C");
      if (flag >= 0 && words[flag + 1]) push({ target: words[flag + 1]!, kind: "change", program: name });
    }
  }
  return ops.filter((op) => op.target && op.target !== "/dev/null" && !op.target.startsWith("/dev/fd/") && !op.target.startsWith("&"));
}

/** The paths a shell command writes (`shellWriteOps`, the paths only). */
export function shellWrites(command: string): string[] {
  return shellWriteOps(command).map((op) => op.target);
}

/**
 * A protected path with its own refusal line (0.5.7: an expert's role note and memory, bots/experts.ts). Unlike
 * a plain root (the vault), a write that would remove or replace a folder holding it is refused too.
 */
export type GuardRoot = { path: string; reason: string };
export type ProtectedRoot = string | GuardRoot;
const rootPath = (root: ProtectedRoot) => (typeof root === "string" ? root : root.path);

/**
 * The refusal line of the first labelled root a written path falls under or holds, or null. `paths` are taken
 * against `cwd` (`~` is the home folder), links followed.
 */
export function labelledHit(paths: string[], cwd: string, roots: GuardRoot[]): { reason: string; path: string } | null {
  if (!roots.length) return null;
  const real = roots.map((root) => ({ reason: root.reason, path: realish(resolve(root.path)) }));
  for (const path of paths) {
    const target = realish(resolve(cwd, path.replace(/^~(?=\/|$)/, homedir())));
    const root = real.find((entry) => inside(entry.path, target) || inside(target, entry.path));
    if (root) return { reason: root.reason, path };
  }
  return null;
}

/** The refusal lines for a write into the vault (the first is what 0.6.3 said). */
const READ_ONLY_FILE = (target: string) => `볼트(사람 원본)는 읽기 전용입니다. Workbench가 이 쓰기를 막았습니다: ${target}`;
const READ_ONLY_SHELL = (target: string) => `볼트(사람 원본)는 읽기 전용입니다. 볼트에 쓰는 명령은 Workbench가 막습니다(읽기는 됩니다): ${target}`;
export const VAULT_ADD_ONLY = "볼트에 이미 있는 노트는 고치거나 지우지 않습니다. 새 파일로는 넣을 수 있습니다";

/**
 * 새 파일만 (`add`): the command only makes something that is not there yet. Into a folder that is there, the names of
 * what is copied or moved in must be new; `mkdir` of a folder that is there changes nothing and goes.
 */
function addsOnly(op: ShellWrite, at: (path: string, dir?: string) => string): boolean {
  if (op.kind !== "create") return false;
  // A destination the shell still has to work out (a pattern, a variable, a substitution, another user's home) may
  // name a note that is there: it is not known to be new (0.6.4 security review).
  if (shellDecides(op.target)) return false;
  const target = at(op.target, op.dir);
  if (!existsSync(target)) return true;
  if (op.exact) return false;
  let folder = false;
  try { folder = statSync(target).isDirectory(); } catch { return false; }
  if (!folder) return false;
  if (op.program === "mkdir") return true;
  return Boolean(op.sources?.length) && op.sources!.every((source) => !shellDecides(source) && !existsSync(join(target, basename(source))));
}

/** The shell expands this word before the command sees it: what it names cannot be told from the text. */
export const shellDecides = (word: string) => /[*?[\]{}$`]/.test(word) || /^~[^/]/.test(word);

/**
 * Why a tool use must not run (it writes under a protected root), or null. File tools are checked
 * by their target path; a shell command when it names a protected root and looks like a write.
 * `policy` (0.6.4) is for the plain roots (the vault): `add` lets a new file or folder be made there, `all` does not
 * guard them. A labelled root (an expert's own files) is refused whatever the policy.
 */
export function guardDecision(toolName: string, toolInput: unknown, cwd: string, roots: ProtectedRoot[], policy: VaultWritePolicy = "none"): string | null {
  if (!roots.length) return null;
  const input = (toolInput && typeof toolInput === "object" ? toolInput : {}) as Record<string, unknown>;
  const labelled = roots.filter((root): root is GuardRoot => typeof root !== "string");
  const real = policy === "all" ? [] : roots.filter((root): root is string => typeof root === "string").map((root) => realish(resolve(root)));
  const home = (path: string) => path.replace(/^~(?=\/|$)/, homedir());
  // A relative path is read from where the line changed into (`cd`), else from the conversation's folder.
  const at = (path: string, dir?: string) => realish(resolve(cwd, dir === undefined ? "." : home(dir), home(path)));
  const hit = (path: string, dir?: string) => real.find((root) => inside(root, at(path, dir)));
  const files = (FILE_TOOLS[toolName] ?? []).map((key) => input[key]).filter((target): target is string => typeof target === "string" && Boolean(target));
  const shell = toolName === "Bash" && typeof input.command === "string" ? shellWriteOps(input.command) : [];
  const own = labelledHit([...files, ...shell.map((op) => (op.dir === undefined ? op.target : resolve(cwd, home(op.dir), home(op.target))))], cwd, labelled);
  if (own) return `${own.reason}: ${own.path}`;
  for (const target of files) {
    if (!hit(target)) continue;
    // A new file made with the Write tool is the one thing 새 파일만 lets a file tool do there.
    if (policy === "add" && toolName === "Write" && !existsSync(at(target))) continue;
    return policy === "add" ? `${VAULT_ADD_ONLY}: ${target}` : READ_ONLY_FILE(target);
  }
  for (const op of shell) {
    if (!hit(op.target, op.dir)) continue;
    if (policy === "add" && addsOnly(op, at)) continue;
    return policy === "add" ? `${VAULT_ADD_ONLY}: ${op.target}` : READ_ONLY_SHELL(op.target);
  }
  return null;
}

/** The PreToolUse hook Claude sessions get: writes under the vault are denied before they run (any access). */
export function claudeWriteGuard(roots: ProtectedRoot[], policy: () => VaultWritePolicy = () => "none"): HookCallbackMatcher {
  return {
    matcher: "Write|Edit|MultiEdit|NotebookEdit|Bash",
    hooks: [
      async (input: HookInput) => {
        if (input.hook_event_name !== "PreToolUse") return {};
        const reason = guardDecision(input.tool_name, input.tool_input, input.cwd, roots, policy());
        return reason ? { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } } : {};
      },
    ],
  };
}

/**
 * Codex's sandbox for a session: the vault must stay outside the writable roots. Its work folder is
 * writable in "workspace-write"; a work folder inside the vault (or holding it) makes the sandbox
 * read-only; a vault in the temporary folders takes those out of the writable roots. Full access has
 * no sandbox at all (`protected: false`).
 */
export function codexSandbox(access: AccessMode, cwd: string, roots: ProtectedRoot[]) {
  if (access === "full" || !roots.length) return { mode: null, excludeTmp: false, protected: !roots.length ? true : access !== "full" };
  const work = realish(resolve(cwd));
  const real = roots.map((root) => realish(resolve(rootPath(root))));
  const overlaps = real.some((root) => inside(root, work) || inside(work, root));
  const temporary = [tmpdir(), "/tmp", process.env.TMPDIR].filter((dir): dir is string => Boolean(dir)).map((dir) => realish(resolve(dir)));
  const excludeTmp = real.some((root) => temporary.some((dir) => inside(dir, root)));
  return { mode: overlaps ? ("read-only" as const) : null, excludeTmp, protected: true };
}
