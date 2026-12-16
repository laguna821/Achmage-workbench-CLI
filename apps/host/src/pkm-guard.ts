import { VAULT_UNLOCK } from "@workbench/contracts";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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
const WRITES_ALL = new Set(["rm", "rmdir", "mkdir", "touch", "truncate", "chmod", "chown", "chgrp", "chattr", "setfacl", "ln", "mv", "unlink", "shred", "mkfifo"]);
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
const MAKES = new Set(["mkdir", "touch", "ln", "mkfifo"]);
/** Copy-like commands whose destination may be a folder the sources' names land in. */
const INTO_FOLDER = new Set(["cp", "install", "mv"]);

/**
 * One thing a shell command writes: `create` makes the path (replacing what is there); `change` alters or removes
 * something that is there. `sources`: for cp / mv / install, what is copied or moved to the path. `dir`: the folder the
 * line changed into before (`cd`, `pushd`), as written — a relative path is read from there. `exact`: the destination is
 * the path itself even where a folder of that name is there (`cp -T`). `expanded`: the path came out of a variable
 * (`$HOME`, `V=…` earlier on the line) — the reader resolved it, the text did not say it.
 */
export type ShellWrite = { target: string; kind: "create" | "change"; program: string; sources?: string[]; dir?: string; exact?: boolean; expanded?: boolean };

// ── Reading a command line (0.6.4, second security review) ─────────────────────────────────────────────────────────
// One reader for the vault guard and for 자동 (auto-access.ts). It is not a shell, but it takes a line apart the way a
// shell does before anything runs:
//   - quotes ('…', "…", $'…' with its escapes, $"…"), backslashes, comments, line continuations;
//   - the operators (;, &&, ||, |, |&, &, new lines, brackets) and redirections (>, >>, >|, &>, &>>, >&file, <>, N>, {fd}>);
//   - here-documents: their bodies are text, not commands; an unquoted one's substitutions run, and a shell that reads
//     one (`bash <<EOF`) runs all of it;
//   - substitutions $(…), `…`, <(…), >(…): what they run is read as commands of its own;
//   - per command: the variables the line itself decides (`~`, `$HOME`, `${HOME}`, `V=…;`, `V=… &&`, `export V=…`, a
//     `for` over one word), shell keywords (if, then, do, while, !, {, time …), wrappers (env, nice, timeout, nohup,
//     command, builtin, exec, stdbuf, ionice, sudo, xargs …), scripts handed to a shell (sh|bash|zsh|dash -c, eval, su -c,
//     env -S, a script piped into a shell), `find … -delete | -exec …`, and the folder `cd`/`pushd`/`popd` lead to.
// What only the shell can decide (a variable set elsewhere, a substitution's output, `cd -` with no earlier `cd`, the
// items `xargs` reads) stays in the word as written (`$X`, `$(…)`): a write to such a word is undecidable, and each
// caller says what that means for it (guardDecision, auto-access.ts `commandReach`).
// Out of reach by design: what an interpreter or a script file does (python -c, node -e, perl -e, ./build.sh, source).

type Part = { kind: "lit"; text: string; quoted: boolean } | { kind: "var"; name: string; raw: string; quoted: boolean } | { kind: "sub"; body: string; raw: string };
type Redirect = { kind: "redir"; op: string; target: Part[] | null; body?: string; quoted?: boolean };
type Token = { kind: "word"; parts: Part[] } | { kind: "op"; op: string } | Redirect;

const ANSI_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };

/** The text of a `$'…'` quote whose body starts at `start`, and the index of its closing quote. */
function ansiQuoted(text: string, start: number): [string, number] {
  let out = "";
  let at = start;
  for (; at < text.length && text[at] !== "'"; at += 1) {
    if (text[at] !== "\\" || at + 1 >= text.length) { out += text[at]; continue; }
    const rest = text.slice(at + 1);
    const code = /^x([0-9a-fA-F]{1,2})|^u([0-9a-fA-F]{1,4})|^U([0-9a-fA-F]{1,8})|^([0-7]{1,3})/.exec(rest);
    if (code) {
      const value = code[4] !== undefined ? parseInt(code[4], 8) : parseInt((code[1] ?? code[2] ?? code[3])!, 16);
      out += value <= 0x10ffff ? String.fromCodePoint(value) : "";
      at += code[0].length;
    } else if (rest[0] === "c" && rest.length > 1) {
      out += String.fromCharCode(rest.charCodeAt(1) & 31);
      at += 2;
    } else {
      out += ANSI_ESCAPES[rest[0]!] ?? `\\${rest[0]}`;
      at += 1;
    }
  }
  return [out, at];
}

/** The index of the `)` closing the `(` at `open` (or of the backquote closing the one at `open`); the end of the text when it never closes. */
function closingAt(text: string, open: number): number {
  const tick = text[open] === "`";
  let level = 0;
  for (let at = open + 1; at < text.length; at += 1) {
    const character = text[at]!;
    if (character === "\\") { at += 1; continue; }
    if (tick) { if (character === "`") return at; continue; }
    if (character === "'") { const close = text.indexOf("'", at + 1); if (close < 0) return text.length; at = close; continue; }
    if (character === '"') {
      let close = at + 1;
      while (close < text.length && text[close] !== '"') close += text[close] === "\\" ? 2 : 1;
      at = close;
      continue;
    }
    if (character === "(") level += 1;
    else if (character === ")") { if (level === 0) return at; level -= 1; }
  }
  return text.length;
}

/** What the substitutions in a text run (a here-document's body, a `${X:-…}` default). */
function substitutionsIn(text: string): string[] {
  const out: string[] = [];
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === "\\") { at += 1; continue; }
    if (text[at] !== "`" && !(text[at] === "$" && text[at + 1] === "(")) continue;
    const open = text[at] === "`" ? at : at + 1;
    const end = closingAt(text, open);
    out.push(text.slice(open + 1, end));
    at = end;
  }
  return out;
}

/** A command line as words (still to be expanded), operators and redirections. */
function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let parts: Part[] = [];
  let lit = "";
  let litQuoted = false;
  let started = false;
  let pending: Redirect | null = null;
  const heredocs: Redirect[] = [];
  const flush = () => { if (lit) parts.push({ kind: "lit", text: lit, quoted: litQuoted }); lit = ""; };
  const add = (value: string, quoted: boolean) => { if (lit && litQuoted !== quoted) flush(); litQuoted = quoted; lit += value; started = true; };
  const piece = (part: Part) => { flush(); parts.push(part); started = true; };
  const endWord = () => {
    flush();
    if (started) {
      if (pending) {
        pending.target = parts;
        if (pending.op === "<<" || pending.op === "<<-") heredocs.push(pending);
        pending = null;
      } else tokens.push({ kind: "word", parts });
    }
    parts = [];
    started = false;
  };
  const operator = (op: string) => { endWord(); pending = null; tokens.push({ kind: "op", op }); };
  const redirect = (op: string) => { const token: Redirect = { kind: "redir", op, target: null }; tokens.push(token); pending = token; };
  // `$…` at `at`: a variable, a substitution or a plain `$`. Returns the index of its last character.
  const dollar = (at: number, quoted: boolean): number => {
    const next = text[at + 1];
    if (next === "(") {
      const end = closingAt(text, at + 1);
      piece({ kind: "sub", body: text.slice(at + 2, end), raw: text.slice(at, end + 1) });
      return end;
    }
    if (next === "{") {
      const close = text.indexOf("}", at + 2);
      const end = close < 0 ? text.length : close;
      const inner = text.slice(at + 2, end);
      piece({ kind: "var", name: /^[A-Za-z_][A-Za-z0-9_]*$/.test(inner) ? inner : "", raw: text.slice(at, end + 1), quoted });
      // `${X:-$(…)}`: what a default runs, runs.
      for (const body of substitutionsIn(inner)) piece({ kind: "sub", body, raw: "" });
      return end;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(at + 1))?.[0];
    if (name) { piece({ kind: "var", name, raw: `$${name}`, quoted }); return at + name.length; }
    if (next !== undefined && /[0-9@*#?$!-]/.test(next)) { piece({ kind: "var", name: "", raw: `$${next}`, quoted }); return at + 1; }
    add("$", quoted);
    return at;
  };
  const backquote = (at: number): number => {
    const end = closingAt(text, at);
    piece({ kind: "sub", body: text.slice(at + 1, end).replace(/\\([`\\$])/g, "$1"), raw: text.slice(at, end + 1) });
    return end;
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    const next = text[index + 1];
    if (character === "'") {
      const close = text.indexOf("'", index + 1);
      const end = close < 0 ? text.length : close;
      add(text.slice(index + 1, end), true);
      index = end;
      continue;
    }
    if (character === "$" && next === "'") {
      const [value, end] = ansiQuoted(text, index + 2);
      add(value, true);
      index = end;
      continue;
    }
    if (character === '"' || (character === "$" && next === '"')) {
      let at = index + (character === "$" ? 2 : 1);
      add("", true);
      for (; at < text.length && text[at] !== '"'; at += 1) {
        const inner = text[at]!;
        if (inner === "\\" && at + 1 < text.length && '$`"\\\n'.includes(text[at + 1]!)) {
          if (text[at + 1] !== "\n") add(text[at + 1]!, true);
          at += 1;
        } else if (inner === "$") at = dollar(at, true);
        else if (inner === "`") at = backquote(at);
        else add(inner, true);
      }
      index = at;
      continue;
    }
    if (character === "\\") {
      if (next !== undefined && next !== "\n") add(next, true);
      index += 1;
      continue;
    }
    if (character === "$") { index = dollar(index, false); continue; }
    if (character === "`") { index = backquote(index); continue; }
    if (character === "#" && !started) {
      while (index + 1 < text.length && text[index + 1] !== "\n") index += 1;
      continue;
    }
    if ((character === "<" || character === ">") && next === "(") {
      // Process substitution: the command inside runs; the word is a descriptor path.
      const end = closingAt(text, index + 1);
      piece({ kind: "sub", body: text.slice(index + 2, end), raw: "/dev/fd/63" });
      index = end;
      continue;
    }
    if (character === " " || character === "\t" || character === "\r") { endWord(); continue; }
    if (character === "\n") {
      operator("\n");
      // Here-documents start on the next line; their bodies are text, read here and never as commands.
      let at = index + 1;
      for (const doc of heredocs.splice(0)) {
        const delimiter = (doc.target ?? []).map((part) => (part.kind === "lit" ? part.text : part.raw)).join("");
        let body = "";
        while (at < text.length) {
          const newline = text.indexOf("\n", at);
          const end = newline < 0 ? text.length : newline;
          const line = text.slice(at, end);
          at = end + 1;
          if ((doc.op === "<<-" ? line.replace(/^\t+/, "") : line) === delimiter) break;
          body += `${line}\n`;
        }
        doc.body = body;
        doc.quoted = (doc.target ?? []).some((part) => part.kind === "lit" && part.quoted);
      }
      index = at - 1;
      continue;
    }
    if (character === ";") { if (next === ";" || next === "&") index += 1; operator(";"); continue; }
    if (character === "&") {
      if (next === "&") { operator("&&"); index += 1; continue; }
      if (next === ">") {
        endWord();
        const append = text[index + 2] === ">";
        redirect(append ? "&>>" : "&>");
        index += append ? 2 : 1;
        continue;
      }
      operator("&");
      continue;
    }
    if (character === "|") {
      if (next === "|") { operator("||"); index += 1; continue; }
      if (next === "&") index += 1;
      operator("|");
      continue;
    }
    if (character === "(" || character === ")") { operator(character); continue; }
    if (character === ">" || character === "<") {
      // A descriptor written right before belongs to the operator (`2>`, `{fd}>`), not to the words.
      if (started && !parts.length && !litQuoted && /^([0-9]+|\{[A-Za-z_][A-Za-z0-9_]*\})$/.test(lit)) { lit = ""; started = false; }
      else endWord();
      let op: string;
      if (character === ">") op = next === ">" ? ">>" : next === "|" ? ">|" : next === "&" ? ">&" : ">";
      else op = next === "<" ? (text[index + 2] === "<" ? "<<<" : text[index + 2] === "-" ? "<<-" : "<<") : next === ">" ? "<>" : next === "&" ? "<&" : "<";
      index += op.length - 1;
      if (op === ">&" || op === "<&") {
        // `2>&1`, `>&-`: a descriptor, not a file.
        const descriptor = /^[0-9]*-?(?=$|[\s;&|()<>])/.exec(text.slice(index + 1))?.[0];
        if (descriptor) { index += descriptor.length; continue; }
      }
      redirect(op);
      continue;
    }
    add(character, false);
  }
  endWord();
  return tokens;
}

type Dir = string | undefined;
type Word = { text: string; expanded: boolean };
type ShellState = { vars: Map<string, string | null>; dirs: Dir[]; chain: Dir[]; previous: Dir[] | null; stack: Dir[][] };
/** One command a line runs: its program past keywords, assignments and wrappers, its arguments, and the wrappers it went through. */
export type ShellCommand = { name: string; args: string[]; wrappers: string[] };
/** What a line runs and writes, and every word it says (with the folders it may be said in). */
export type ShellWalk = { ops: ShellWrite[]; commands: ShellCommand[]; words: { text: string; dirs: Dir[] }[] };

/** A write whose place comes from outside the text: the items `xargs` reads, a script fed to a shell, a line too deep to read. */
const UNREAD = "$(stdin)";
const DEPTH = 4;
const atHome = (path: string) => path.replace(/^~(?=\/|$)/, homedir());
/** The shell still has to work this out: a variable, a substitution, another user's home. */
const unresolved = (word: string) => /[$`]/.test(word) || /^~[^/]/.test(word);
const copyState = (state: ShellState): ShellState => ({ vars: new Map(state.vars), dirs: [...state.dirs], chain: [...state.chain], previous: state.previous, stack: [...state.stack] });
const someDirs = (dirs: Dir[]): Dir[] => {
  const out = [...new Set(dirs)];
  return out.length > 16 ? [...out.slice(0, 15), "$DIRSTACK"] : out;
};
/** The folder `cd <to>` leads to from `dir` (as written; undecidable stays so — `..` never cancels a variable). */
function intoDir(dir: Dir, to: string): string {
  if (dir === undefined || isAbsolute(to) || to.startsWith("~")) return to;
  if (unresolved(dir) || unresolved(to)) return `${dir}/${to}`;
  return join(atHome(dir), to);
}

function record(out: ShellWalk, dirs: Dir[], op: ShellWrite, expanded: boolean) {
  for (const dir of dirs) out.ops.push({ ...op, ...(dir === undefined ? {} : { dir }), ...(expanded ? { expanded: true } : {}) });
}

function assign(state: ShellState, word: string) {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=([\s\S]*)$/.exec(word);
  if (!match) return;
  const [, name, append, raw] = match;
  const value = raw!.replace(/^~(?=\/|$)/, homedir());
  // A variable given two different values on one line may hold either: the shell decides.
  state.vars.set(name!, append || (state.vars.has(name!) && state.vars.get(name!) !== value) ? null : value);
}

/** A word's text with what the line decides put in (`$HOME`, a variable set before); split where an unquoted value has spaces. */
function expandWord(parts: Part[], state: ShellState, run: (body: string) => void): Word[] {
  if (!parts.length) return [{ text: "", expanded: false }];
  // `~+` is the folder the command runs in, `~-` the one before it.
  const head = parts[0]!;
  if (head.kind === "lit" && !head.quoted && /^~[+-](?=\/|$)/.test(head.text)) parts = [{ ...head, text: (head.text[1] === "+" ? "." : "$OLDPWD") + head.text.slice(2) }, ...parts.slice(1)];
  const words: Word[] = [];
  let text = "";
  let any = false;
  let expanded = false;
  for (const part of parts) {
    if (part.kind === "lit") { text += part.text; any = true; continue; }
    if (part.kind === "sub") { run(part.body); text += part.raw; any = true; continue; }
    const value = part.name === "HOME" && !state.vars.has("HOME") ? homedir() : part.name ? state.vars.get(part.name) : undefined;
    if (typeof value !== "string") { text += part.raw; any = true; continue; }
    expanded = true;
    if (part.quoted) { text += value; any = true; continue; }
    value.split(/[ \t\n]+/).forEach((piece, index) => {
      if (index > 0 && any) { words.push({ text, expanded }); text = ""; any = false; }
      if (piece) { text += piece; any = true; }
    });
  }
  if (any) words.push({ text, expanded });
  return words;
}

function runScript(text: string, state: ShellState, out: ShellWalk, depth: number) {
  // Deeper than this is not read: a write somewhere nobody can tell.
  if (depth > DEPTH) { record(out, state.dirs, { target: UNREAD, kind: "change", program: "sh" }, false); return; }
  const saved: ShellState[] = [];
  let words: Part[][] = [];
  let redirects: Redirect[] = [];
  const finish = (op: string | null) => {
    if (words.length || redirects.length) simpleCommand(words, redirects, state, out, depth);
    words = [];
    redirects = [];
    // A subshell's `cd` and variables end with it.
    if (op === "(") saved.push(copyState(state));
    else if (op === ")") { const back = saved.pop(); if (back) Object.assign(state, back); }
    // Past `&&` the folder a `cd` led to holds; after any other operator the line may be in any folder it has been in
    // (a `cd` that failed leaves it where it was).
    else if (op !== null && op !== "&&") state.dirs = [...state.chain];
  };
  for (const token of tokenize(text)) {
    if (token.kind === "word") words.push(token.parts);
    else if (token.kind === "redir") redirects.push(token);
    else finish(token.op);
  }
  finish(null);
}

function simpleCommand(parts: Part[][], redirects: Redirect[], state: ShellState, out: ShellWalk, depth: number) {
  const run = (body: string) => runScript(body, copyState(state), out, depth + 1);
  const words = parts.flatMap((word) => expandWord(word, state, run));
  const stdin: string[] = [];
  for (const redirect of redirects) {
    if (redirect.body !== undefined) {
      if (!redirect.quoted) for (const body of substitutionsIn(redirect.body)) run(body);
      stdin.push(redirect.body);
      continue;
    }
    const targets = redirect.target ? expandWord(redirect.target, state, run) : [];
    out.words.push(...targets.map((word) => ({ text: word.text, dirs: state.dirs })));
    if (redirect.op === "<<<") stdin.push(targets.map((word) => word.text).join(" "));
    else if (/^(>|>>|>\||&>|&>>|>&|<>)$/.test(redirect.op)) {
      for (const word of targets) record(out, state.dirs, { target: word.text, kind: redirect.op === "<>" ? "change" : "create", program: ">" }, word.expanded);
    }
  }
  out.words.push(...words.map((word) => ({ text: word.text, dirs: state.dirs })));
  commandWords(words, state.dirs, state, out, depth, stdin, [], true);
}

const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}", "time", "coproc", "esac"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "fish"]);
/** Programs that run the rest of their words as a command: the flags that take a value, and the words before the command. */
const WRAPPERS: Record<string, { valued: string[]; positional?: number }> = {
  env: { valued: ["-u", "-C", "-S", "--unset", "--chdir", "--split-string"] },
  sudo: { valued: ["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T", "-R", "--user", "--group", "--chdir", "--host", "--prompt", "--role", "--type", "--other-user", "--command-timeout", "--chroot", "--close-from"] },
  doas: { valued: ["-u", "-C"] },
  pkexec: { valued: ["--user"] },
  run0: { valued: ["-u", "--user", "-g", "--group", "-D", "--chdir", "--unit", "-p", "--property", "--description", "--slice", "--setenv", "--nice", "--machine"] },
  su: { valued: ["-c", "--command", "-s", "--shell", "-g", "--group", "-G", "--supp-group", "-w", "--whitelist-environment"] },
  nice: { valued: ["-n", "--adjustment"] },
  ionice: { valued: ["-c", "-n", "--class", "--classdata"] },
  timeout: { valued: ["-s", "--signal", "-k", "--kill-after"], positional: 1 },
  stdbuf: { valued: ["-i", "-o", "-e", "--input", "--output", "--error"] },
  nohup: { valued: [] },
  command: { valued: [] },
  builtin: { valued: [] },
  exec: { valued: ["-a"] },
  setsid: { valued: [] },
  unbuffer: { valued: [] },
  busybox: { valued: [] },
  chrt: { valued: [], positional: 1 },
  taskset: { valued: [], positional: 1 },
  flock: { valued: ["-w", "--timeout", "-E", "--conflict-exit-code"], positional: 1 },
  xargs: { valued: ["-a", "--arg-file", "-d", "--delimiter", "-E", "-I", "-L", "--max-lines", "-n", "--max-args", "-P", "--max-procs", "-s", "--max-chars", "--process-slot-var"] },
  strace: { valued: ["-o", "-e", "-p", "-s", "-u", "-E", "-P", "-a", "-b", "-I", "-O", "-S", "-X"] },
  ltrace: { valued: ["-o", "-e", "-p", "-s", "-u", "-a", "-n"] },
  watch: { valued: ["-n", "--interval"] },
  "systemd-run": { valued: ["-p", "--property", "-u", "--unit", "-E", "--setenv", "--description", "--slice", "-M", "--machine", "--working-directory", "--uid", "--gid", "--nice", "-H", "--host"] },
};
const quoteWord = (word: string) => `'${word.replace(/'/g, "'\\''")}'`;
const basenameOf = (word: string) => word.split("/").pop() ?? word;

/** A wrapper's flags from `from`: where its command starts, and the flags seen (with their values). */
function wrapperOptions(words: Word[], from: number, valued: string[]) {
  const seen: [string, string | undefined][] = [];
  let index = from;
  while (index < words.length) {
    const word = words[index]!.text;
    if (word === "--") { index += 1; break; }
    if (!word.startsWith("-") || word === "-") break;
    const equals = word.indexOf("=");
    if (word.startsWith("--") && equals > 0) { seen.push([word.slice(0, equals), word.slice(equals + 1)]); index += 1; continue; }
    if (valued.includes(word)) { seen.push([word, words[index + 1]?.text]); index += 2; continue; }
    seen.push([word, undefined]);
    index += 1;
    if (word.startsWith("--") || word.length <= 2) continue;
    // A cluster of short flags (`-iu me`, `-0n1`, `-oL`): the first that takes a value takes the rest of the cluster, or
    // the next word when it is the cluster's last letter.
    const letters = word.slice(1);
    for (let letter = 0; letter < letters.length; letter += 1) {
      const flag = `-${letters[letter]}`;
      if (!valued.includes(flag)) { seen.push([flag, undefined]); continue; }
      if (letter === letters.length - 1) { seen.push([flag, words[index]?.text]); index += 1; }
      else seen.push([flag, letters.slice(letter + 1)]);
      break;
    }
  }
  return { index, seen };
}

/** One simple command's words, past assignments, keywords and wrappers, to what it runs and writes. */
function commandWords(words: Word[], here: Dir[], state: ShellState, out: ShellWalk, depth: number, stdin: string[], wrappers: string[], top: boolean) {
  const nested = (script: string, dirs: Dir[] = here) => runScript(script, { ...copyState(state), dirs: [...dirs], chain: [...dirs] }, out, depth + 1);
  let at = 0;
  for (;;) {
    const start = at;
    while (at < words.length && ASSIGNMENT.test(words[at]!.text)) at += 1;
    if (at >= words.length) {
      // Assignments alone set the line's variables (`V=…;`, `V=… &&`); in front of a command they are only its environment.
      if (top && !wrappers.length) for (const word of words.slice(start)) assign(state, word.text);
      if (wrappers.length) out.commands.push({ name: "", args: [], wrappers });
      return;
    }
    const word = words[at]!.text;
    if (KEYWORDS.has(word)) {
      at += 1;
      if (word === "time") while (words[at]?.text.startsWith("-")) at += 1;
      continue;
    }
    if (word === "function") { at += 2; continue; }
    const name = basenameOf(word);
    const spec = WRAPPERS[name];
    if (!spec) break;
    wrappers = [...wrappers, name];
    const options = wrapperOptions(words, at + 1, spec.valued);
    at = options.index;
    const value = (...flags: string[]) => options.seen.find(([flag]) => flags.includes(flag))?.[1];
    const has = (...flags: string[]) => options.seen.some(([flag]) => flags.includes(flag));
    if (name === "env") {
      const chdir = value("-C", "--chdir");
      if (chdir !== undefined) here = here.map((dir) => intoDir(dir, chdir));
      while (at < words.length && ASSIGNMENT.test(words[at]!.text)) at += 1;
      const split = value("-S", "--split-string");
      if (split !== undefined) { nested([split, ...words.slice(at).map((entry) => quoteWord(entry.text))].join(" "), here); return; }
      continue;
    }
    if (name === "su") {
      const script = value("-c", "--command");
      out.commands.push({ name: "", args: [], wrappers });
      if (script !== undefined) nested(script);
      return;
    }
    if (name === "command" && has("-v", "-V")) return;
    if (name === "watch") { nested(words.slice(at).map((entry) => entry.text).join(" ")); return; }
    if (name === "flock") {
      at += 1;
      if (words[at]?.text === "-c" || words[at]?.text === "--command") { if (words[at + 1]) nested(words[at + 1]!.text); return; }
      continue;
    }
    if (name === "xargs") {
      // The items xargs reads become words of the command: where they lead is not in the text.
      const legacy = options.seen.find(([flag]) => /^-i/.test(flag));
      const replace = value("-I") ?? (has("--replace") ? value("--replace") ?? "{}" : legacy ? legacy[0].slice(2) || "{}" : undefined);
      const inner = words.slice(at);
      if (!inner.length) return;
      const items = replace !== undefined ? inner.map((entry) => (entry.text.includes(replace) ? { ...entry, text: entry.text.split(replace).join(UNREAD) } : entry)) : [...inner, { text: UNREAD, expanded: false }];
      commandWords(items, here, state, out, depth + 1, [], wrappers, false);
      return;
    }
    at += spec.positional ?? 0;
  }
  const program = words[at]!.text;
  const name = basenameOf(program);
  const args = words.slice(at + 1);
  const texts = args.map((entry) => entry.text);
  out.commands.push({ name, args: texts, wrappers });
  if (program !== "[" && program !== "[[" && (unresolved(program) || GLOB.test(program))) {
    // The shell decides what runs (`$(echo rm) x`, `"$TOOL" x`, `/bin/r? x`): it may write anything it is given, and
    // anywhere (`eval "$(…)"`).
    record(out, here, { target: UNREAD, kind: "change", program: name }, false);
    for (const entry of args) if (!entry.text.startsWith("-")) record(out, here, { target: entry.text, kind: "change", program: name }, entry.expanded);
    return;
  }
  if (name === "source" || name === ".") {
    // A script file run by name is out of reach; one whose text comes from a pipe or a substitution is a write nobody can place.
    if (texts.some((entry) => unresolved(entry) || entry.startsWith("/dev/") || entry === "-")) record(out, here, { target: UNREAD, kind: "change", program: name }, false);
    return;
  }
  if (SHELLS.has(name)) {
    // `bash -lc '<script>'` runs the script; a shell with no script and no file reads one from its input.
    let command = false;
    let fromInput = false;
    let script: string | undefined;
    let file = false;
    for (let index = 0; index < texts.length; index += 1) {
      const entry = texts[index]!;
      if (entry === "--version" || entry === "--help") return;
      if (/^[-+]o$/.test(entry) || entry === "--rcfile" || entry === "--init-file") { index += 1; continue; }
      if (entry === "--") { if (command) script = texts[index + 1]; else file = index + 1 < texts.length; break; }
      if (/^[-+][A-Za-z]+$/.test(entry)) {
        if (entry[0] === "-" && entry.includes("c")) command = true;
        if (entry[0] === "-" && entry.includes("s")) fromInput = true;
        continue;
      }
      if (entry.startsWith("--")) continue;
      if (command) script = entry;
      else file = true;
      break;
    }
    if (command) { if (script !== undefined) nested(script); }
    else if (!file || fromInput) {
      if (stdin.length) for (const body of stdin) nested(body);
      else record(out, here, { target: UNREAD, kind: "change", program: name }, false);
    }
    return;
  }
  if (name === "eval") { runScript(texts.join(" "), state, out, depth + 1); return; }
  if (name === "cd" || name === "pushd" || name === "popd") {
    if (!top) return;
    const to = texts.filter((entry) => entry !== "--").find((entry) => entry === "-" || !entry.startsWith("-") || /^-[0-9]+$/.test(entry));
    let next: Dir[];
    if (name === "popd") next = state.stack.pop() ?? ["$DIRSTACK"];
    else if (to === undefined) next = name === "pushd" ? ["$DIRSTACK"] : ["~"];
    else if (to === "-") next = state.previous ?? ["$OLDPWD"];
    else if (/^[+-][0-9]+$/.test(to)) next = ["$DIRSTACK"];
    else next = here.map((dir) => intoDir(dir, to));
    if (name === "pushd") state.stack.push(state.dirs);
    state.previous = state.dirs;
    state.dirs = someDirs(next);
    state.chain = someDirs([...state.chain, ...next]);
    return;
  }
  if (["export", "declare", "typeset", "local", "readonly"].includes(name)) {
    if (top) for (const entry of texts) if (ASSIGNMENT.test(entry)) assign(state, entry);
    return;
  }
  if (name === "read" || name === "unset") {
    if (top) for (const entry of texts) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry)) state.vars.set(entry, null);
    return;
  }
  if (name === "for" || name === "select") {
    // `for f in a`: the loop's variable is its one word; over several (or the arguments) the shell decides.
    const variable = texts[0];
    const items = texts[1] === "in" ? texts.slice(2) : [];
    if (top && variable && /^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) {
      if (items.length === 1) assign(state, `${variable}=${items[0]}`);
      else state.vars.set(variable, null);
    }
    return;
  }
  if (name === "find") {
    let index = 0;
    let follow = texts.includes("-follow");
    while (index < texts.length && /^-(H|L|P|O[0-9]*|D)$/.test(texts[index]!)) {
      if (texts[index] === "-L") follow = true;
      index += texts[index] === "-D" ? 2 : 1;
    }
    const roots: Word[] = [];
    for (; index < texts.length && !/^[-(!),]/.test(texts[index]!); index += 1) roots.push(args[index]!);
    if (!roots.length) roots.push({ text: ".", expanded: false });
    // What find removes or runs a writing program on is what is under its roots.
    // Following links (`-L`), that includes what a link under a root leads to.
    const under = () => {
      for (const root of roots) {
        record(out, here, { target: root.text, kind: "change", program: "find" }, root.expanded);
        if (follow) record(out, here, { target: `${root.text.replace(/\/$/, "")}/**`, kind: "change", program: "find" }, root.expanded);
      }
    };
    for (; index < texts.length; index += 1) {
      const entry = texts[index]!;
      if (entry === "-delete") under();
      else if (/^-(fprint0?|fls|fprintf)$/.test(entry) && args[index + 1]) {
        record(out, here, { target: texts[index + 1]!, kind: "create", program: "find" }, args[index + 1]!.expanded);
        index += entry === "-fprintf" ? 2 : 1;
      } else if (/^-(exec|execdir|ok|okdir)$/.test(entry)) {
        let end = index + 1;
        while (end < texts.length && texts[end] !== ";" && texts[end] !== "+") end += 1;
        const inner: ShellWalk = { ops: [], commands: out.commands, words: out.words };
        commandWords(args.slice(index + 1, end), here, state, inner, depth + 1, [], wrappers, false);
        for (const op of inner.ops) {
          if (op.target.includes("{}")) under();
          else out.ops.push(op);
        }
        index = end;
      }
    }
    return;
  }
  programWrites(name, args, here, out);
}

const GIT_WRITES = /^(checkout|commit|apply|reset|restore|mv|rm|stash|pull|merge|clean|switch|add|init|clone|rebase|cherry-pick|revert|am|worktree|submodule)$/;
const COMPRESSORS = new Set(["gzip", "gunzip", "bzip2", "bunzip2", "xz", "unxz", "lzma", "unlzma"]);

/** What a program writes, from its arguments. */
function programWrites(name: string, args: Word[], here: Dir[], out: ShellWalk) {
  const rest = args.map((word) => word.text);
  const expandedWords = new Set(args.filter((word) => word.expanded).map((word) => word.text));
  const push = (op: ShellWrite) => record(out, here, op, expandedWords.has(op.target));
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
  const paths = plain;
  const flagValue = (short: RegExp, long: string) => {
    for (let index = 0; index < rest.length; index += 1) {
      const word = rest[index]!;
      if (short.test(word)) return rest[index + 1];
      if (word.startsWith(`${long}=`)) return word.slice(long.length + 1);
      if (word === long) return rest[index + 1];
    }
    return undefined;
  };
  if (targetDir !== undefined && targetDir !== "") {
    if (name === "mv") for (const target of paths) push({ target, kind: "change", program: name });
    push({ target: targetDir, kind: "create", program: name, sources: paths });
  } else if (name === "tee" || name === "sponge") for (const target of paths) push({ target, kind: "create", program: name });
  else if (name === "mv" && paths.length >= 2) {
    for (const target of paths.slice(0, -1)) push({ target, kind: "change", program: name });
    push({ target: paths.at(-1)!, kind: "create", program: name, sources: paths.slice(0, -1), ...(exact ? { exact } : {}) });
  } else if (name === "install" && rest.some((word) => word === "--directory" || /^-[a-zA-Z]*d[a-zA-Z]*$/.test(word))) for (const target of paths) push({ target, kind: "create", program: name });
  else if (WRITES_ALL.has(name)) for (const target of paths) push({ target, kind: MAKES.has(name) ? "create" : "change", program: name });
  else if (name === "rsync" && rest.includes("--remove-source-files") && paths.length >= 2) {
    for (const target of paths.slice(0, -1)) push({ target, kind: "change", program: name });
    push({ target: paths.at(-1)!, kind: "create", program: name });
  }
  else if (WRITES_LAST.has(name) && paths.length >= 2) push({ target: paths.at(-1)!, kind: "create", program: name, ...(INTO_FOLDER.has(name) ? { sources: paths.slice(0, -1) } : {}), ...(exact ? { exact } : {}) });
  else if (name === "dd") for (const word of rest.filter((entry) => entry.startsWith("of="))) push({ target: word.slice(3), kind: "create", program: name });
  else if ((name === "sed" || name === "perl") && rest.some((word) => /^-[a-zA-Z]*i/.test(word) || word.startsWith("--in-place"))) for (const target of paths.slice(1)) push({ target, kind: "change", program: name });
  else if ((name === "awk" || name === "gawk") && rest.some((word, index) => word === "-iinplace" || (word === "-i" && rest[index + 1] === "inplace"))) for (const target of paths.filter((word) => word !== "inplace").slice(1)) push({ target, kind: "change", program: name });
  else if (name === "git") {
    // `-C`, `--work-tree` and `--git-dir` say where git writes; without them it is the folder it runs in.
    let dir: string | undefined;
    const elsewhere: string[] = [];
    let sub = "";
    let from = rest.length;
    for (let index = 0; index < rest.length; index += 1) {
      const word = rest[index]!;
      if (word === "-C") {
        const next = rest[++index];
        if (next !== undefined) dir = dir === undefined || isAbsolute(next) || /^[~$]/.test(next) ? next : `${dir}/${next}`;
        continue;
      }
      const long = /^--(git-dir|work-tree)(?:=(.*))?$/.exec(word);
      if (long) { const where = long[2] ?? rest[++index]; if (where) elsewhere.push(where); continue; }
      if (word === "-c" || word === "--namespace" || word === "--config-env") { index += 1; continue; }
      if (word.startsWith("-")) continue;
      sub = word;
      from = index + 1;
      break;
    }
    if (GIT_WRITES.test(sub)) {
      push({ target: dir ?? ".", kind: "change", program: name });
      for (const where of elsewhere) push({ target: where, kind: "change", program: name });
      if (/^(rm|mv|restore|checkout)$/.test(sub)) {
        for (const word of rest.slice(from)) if (!word.startsWith("-")) push({ target: dir === undefined || isAbsolute(word) ? word : `${dir}/${word}`, kind: "change", program: name });
      }
    }
  } else if (name === "unzip" || name === "tar") {
    const into = name === "tar" ? flagValue(/^-C$/, "--directory") : flagValue(/^-d$/, "--exdir");
    if (into) push({ target: into, kind: "change", program: name });
    else if (name === "unzip" ? !rest.some((word) => /^-[a-zA-Z]*[lptvZ]/.test(word)) : rest.some((word, index) => word === "--extract" || word === "--get" || /^-[a-zA-Z]*x/.test(word) || (index === 0 && /^[a-zA-Z]*x[a-zA-Z]*$/.test(word)))) push({ target: ".", kind: "change", program: name });
  } else if (COMPRESSORS.has(name)) {
    // In place unless told to write elsewhere or only to look.
    if (!rest.some((word) => /^-[a-zA-Z]*[clt]/.test(word) || ["--stdout", "--to-stdout", "--list", "--test"].includes(word))) for (const target of paths) push({ target, kind: "change", program: name });
  } else if (name === "sort") {
    const output = flagValue(/^-o$/, "--output") ?? rest.find((word) => /^-o./.test(word))?.slice(2);
    if (output) push({ target: output, kind: "create", program: name });
  } else if (name === "curl") {
    const output = flagValue(/^-[a-zA-Z]*o$/, "--output");
    if (output) push({ target: output, kind: "create", program: name });
  } else if (name === "wget") {
    const output = flagValue(/^-[a-zA-Z]*O$/, "--output-document");
    const prefix = flagValue(/^-[a-zA-Z]*P$/, "--directory-prefix");
    if (output) push({ target: output, kind: "create", program: name });
    if (prefix) push({ target: prefix, kind: "create", program: name });
  } else if (name === "patch") {
    push({ target: flagValue(/^-d$/, "--directory") ?? ".", kind: "change", program: name });
  }
}

/** What a shell command runs and writes, as far as its text tells (see the reader's notes above). */
export function shellWalk(command: string): ShellWalk {
  const out: ShellWalk = { ops: [], commands: [], words: [] };
  runScript(command, { vars: new Map(), dirs: [undefined], chain: [undefined], previous: null, stack: [] }, out, 0);
  out.ops = out.ops.filter((op) => op.target && op.target !== "/dev/null" && !op.target.startsWith("/dev/fd/") && !op.target.startsWith("&"));
  return out;
}

/**
 * What a shell command writes, as far as can be told from its text (best effort: a script or an interpreter can always
 * write more): redirections, `tee`, `dd of=`, `sed -i`, the arguments of rm/mv/mkdir/touch…, the destination of
 * cp/rsync (also given by `-t`), what `git` changes (`-C`, `--work-tree`, `--git-dir`), what `find` deletes or runs a
 * writer on — through keywords, wrappers, nested scripts and substitutions, from the folder a `cd` led to.
 */
export function shellWriteOps(command: string): ShellWrite[] {
  return shellWalk(command).ops;
}

/**
 * The paths a shell command writes (`shellWriteOps`, the paths only) — and, for the approval broker's deny list
 * (bots/policy-decide.ts), also what looks like a redirection inside quoted text, as the reader before 0.6.4's second
 * review took it: that list refuses such a line, and the new reader must not let it through.
 */
export function shellWrites(command: string): string[] {
  const out = shellWriteOps(command).map((op) => op.target);
  for (const segment of quoteBlindSegments(command)) {
    for (const match of segment.replace(/^[\s({]+/, "").matchAll(/(^|[^<0-9&])[0-9&]?>{1,2}\s*((?:"[^"]*"|'[^']*'|\\.|[^\s;&|"'()])+)/g)) {
      const target = shellWords(match[2]!)[0] ?? "";
      if (target && target !== "/dev/null" && !target.startsWith("/dev/fd/") && !target.startsWith("&") && !out.includes(target)) out.push(target);
    }
  }
  return out;
}

/** The line split at `&&`, `||`, `;`, `|` and new lines outside quotes (the pre-0.6.4 reading `shellWrites` keeps). */
function quoteBlindSegments(command: string): string[] {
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

const GLOB = /[*?[\]{}]/;

/** The shell decides where this write lands: a variable, a substitution, another user's home, a brace that holds a `/`, a folder of that kind. */
export const writeUndecided = (op: ShellWrite) => unresolved(op.target) || /\{[^}]*\/[^}]*\}/.test(op.target) || (op.dir !== undefined && (unresolved(op.dir) || GLOB.test(op.dir)));

/**
 * Where a pattern's matches lie, from `base`: the path itself when no pattern part is left, else the folder before the
 * first pattern part (a `..` after a pattern part steps back over it). `levels`: how many parts deeper than that folder
 * the matches are (Infinity for `**`). A pattern cannot climb out of that folder.
 */
export function globFolder(target: string, base: string): { folder: string; levels: number } {
  const mark = "\u0001";
  const parts = target.split("/").map((part) => (GLOB.test(part) ? (part.includes("**") ? `${mark}${mark}` : mark) : part));
  const full = resolve(base, atHome(parts.join("/")));
  const segments = full.split(sep);
  const first = segments.findIndex((segment) => segment.startsWith(mark));
  if (first < 0) return { folder: full, levels: 0 };
  const rest = segments.slice(first);
  return { folder: segments.slice(0, first).join(sep) || sep, levels: rest.includes(`${mark}${mark}`) ? Infinity : rest.length };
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
const READ_ONLY_FILE = (target: string) => `볼트(사람 원본)는 읽기 전용입니다. Workbench가 이 쓰기를 막았습니다: ${target}. ${VAULT_UNLOCK.none}`;
const READ_ONLY_SHELL = (target: string) => `볼트(사람 원본)는 읽기 전용입니다. 볼트에 쓰는 명령은 Workbench가 막습니다(읽기는 됩니다): ${target}. ${VAULT_UNLOCK.none}`;
export const VAULT_ADD_ONLY = "볼트에 이미 있는 노트는 고치거나 지우지 않습니다. 새 파일로는 넣을 수 있습니다";

/**
 * 새 파일만 (`add`): the command only makes something that is not there yet. Into a folder that is there, the names of
 * what is copied or moved in must be new; `mkdir` of a folder that is there changes nothing and goes.
 */
function addsOnly(op: ShellWrite, at: (path: string, dir?: string) => string): boolean {
  if (op.kind !== "create") return false;
  // A destination the shell still has to work out (a pattern, a variable, a substitution, another user's home) may
  // name a note that is there: it is not known to be new (0.6.4 security review).
  if (shellDecides(op.target) || writeUndecided(op)) return false;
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
 * Whether a command gives any sign of reaching a protected root: the root's path (as given or as its real path) is in
 * its text or in a word after expansion, a word of it names something under the root (through a link, `..`, from a
 * folder a `cd` led to — what is written before a variable or a pattern counts), or it runs in a folder under the root.
 */
function signOf(walk: ShellWalk, command: string, cwd: string, root: string): boolean {
  const real = realish(resolve(root));
  if (inside(real, realish(resolve(cwd)))) return true;
  const names = [...new Set([root, resolve(root), real])].filter((name) => name.length > 1);
  if (names.some((name) => command.includes(name))) return true;
  for (const { text, dirs } of walk.words) {
    if (names.some((name) => text.includes(name))) return true;
    // `of=v/x`, `--target-directory=v`: what follows the `=` is a path too.
    for (const word of text.includes("=") ? [text, text.slice(text.indexOf("=") + 1)] : [text]) {
      const fixed = word.split(/[$`*?[{]/)[0]!;
      if (!fixed || /^~[^/]/.test(fixed)) continue;
      for (const dir of dirs) {
        if (dir !== undefined && unresolved(dir)) continue;
        if (inside(real, realish(resolve(cwd, dir === undefined ? "." : atHome(dir), atHome(fixed))))) return true;
      }
    }
  }
  return false;
}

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
  const plain = policy === "all" ? [] : roots.filter((root): root is string => typeof root === "string");
  const real = plain.map((root) => realish(resolve(root)));
  // A relative path is read from where the line changed into (`cd`), else from the conversation's folder.
  const at = (path: string, dir?: string) => realish(resolve(cwd, dir === undefined ? "." : atHome(dir), atHome(path)));
  const hit = (path: string, dir?: string) => real.some((root) => inside(root, at(path, dir)));
  const files = (FILE_TOOLS[toolName] ?? []).map((key) => input[key]).filter((target): target is string => typeof target === "string" && Boolean(target));
  const command = toolName === "Bash" && typeof input.command === "string" ? input.command : null;
  const walk = command === null ? null : shellWalk(command);
  const shell = walk?.ops ?? [];
  const own = labelledHit([...files, ...shell.map((op) => (op.dir === undefined ? op.target : resolve(cwd, atHome(op.dir), atHome(op.target))))], cwd, labelled);
  if (own) return `${own.reason}: ${own.path}`;
  // An undecidable write (its place is a variable set elsewhere, a substitution's output, `cd -` with no `cd` before it,
  // the items xargs reads, a script piped into a shell) is refused when the command gives any sign of the protected
  // root (`signOf`): then it may well be aimed there. Without such a sign it is not this guard's to refuse — that would
  // stop ordinary work (`rm "$BUILD_DIR/x.o"`) in every project that merely has a vault attached. The limit: a root
  // reached only through a variable defined outside the command (`rm "$NOTES/x.md"` with NOTES set in the engine's
  // environment) is not seen. Out of scope altogether: what an interpreter or a script file writes (python -c, node -e,
  // perl -e, ./script.sh) — its text is not shell.
  const unknown = shell.filter(writeUndecided);
  if (walk && unknown.length) for (const root of labelled) if (signOf(walk, command!, cwd, root.path)) return `${root.reason}: ${unknown[0]!.target}`;
  for (const target of files) {
    if (!hit(target)) continue;
    // A new file made with the Write tool is the one thing 새 파일만 lets a file tool do there.
    if (policy === "add" && toolName === "Write" && !existsSync(at(target))) continue;
    return policy === "add" ? `${VAULT_ADD_ONLY}: ${target}. ${VAULT_UNLOCK.add}` : READ_ONLY_FILE(target);
  }
  let signed: boolean | undefined;
  const sign = () => (signed ??= Boolean(walk) && plain.some((root) => signOf(walk!, command!, cwd, root)));
  // A pattern lands in the folder before its first pattern part; one that goes on below its matches follows a link
  // there (`sed -i … */*.md` beside a link to the vault).
  const patternHit = (op: ShellWrite) => {
    const { folder, levels } = globFolder(op.target, resolve(cwd, op.dir === undefined ? "." : atHome(op.dir)));
    const place = realish(folder);
    if (real.some((root) => inside(root, place))) return true;
    if (levels < 2) return false;
    try {
      return readdirSync(place, { withFileTypes: true }).some((entry) => entry.isSymbolicLink() && real.some((root) => inside(root, realish(join(place, entry.name)))));
    } catch {
      return false;
    }
  };
  for (const op of shell) {
    const reaches = writeUndecided(op) ? hit(op.target, op.dir) || sign() : hit(op.target, op.dir) || (GLOB.test(op.target) && patternHit(op));
    if (!reaches) continue;
    if (policy === "add" && addsOnly(op, at)) continue;
    return policy === "add" ? `${VAULT_ADD_ONLY}: ${op.target}. ${VAULT_UNLOCK.add}` : READ_ONLY_SHELL(op.target);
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
