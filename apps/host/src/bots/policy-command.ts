// A command line as the approval broker reads it (0.5.7 B2). Conservative on purpose: what this parser does not
// understand can never be allowed by a grant's command prefix. It is not a shell; it tells
//   - the simple commands of a line (split at `;`, `&&`, `||`, `|`, `|&`, `&`, newlines), each as its words with quotes
//     taken off (`'a b'` is one word, `"a"b` joins);
//   - everything a prefix cannot vouch for: command substitution (`$(…)`, backticks, `<(…)`, `>(…)`), parameter
//     expansion (`$X`, `${X}` outside single quotes), subshells / groups (`(`, `)`), here-documents, comments;
//   - redirections and their targets (`>`, `>>`, `&>`, `2>`, `<`, `>|`) — a write the broker checks against the grant.
// A `bash -c '<script>'` (also sh / zsh / dash, `-lc`) is read as its script, the way Codex shows commands.

export type SimpleCommand = {
  /** Words with quotes removed. Assignments (`X=1`) stay words: a prefix does not skip them. */
  words: string[];
  /** Redirection targets of this command (written or read files). */
  redirects: { op: string; target: string }[];
};

export type ParsedLine =
  | {
      ok: true;
      commands: SimpleCommand[];
      /** The operators between the commands, in order. */
      operators: string[];
      /** Something only a shell can know: substitution, expansion, subshell, here-document, comment. */
      opaque: string[];
    }
  | { ok: false; reason: string };

/** Longest command line the broker reads (longer is never allowed by a grant). */
export const COMMAND_LIMIT = 8000;

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);

/** Parse one command line (see the file head). */
export function parseCommandLine(line: string, depth = 0): ParsedLine {
  if (line.length > COMMAND_LIMIT) return { ok: false, reason: "too_long" };
  const commands: SimpleCommand[] = [];
  const operators: string[] = [];
  const opaque = new Set<string>();
  let words: string[] = [];
  let redirects: { op: string; target: string }[] = [];
  let current = "";
  let started = false;
  let pendingRedirect: string | null = null;
  // What runs inside `$(…)`, backticks and `<(…)`: read as commands of their own (the deny list and the effects see them).
  const inner: SimpleCommand[] = [];
  const substitute = (start: number, open: number): number | null => {
    const end = closing(line, open);
    if (end === null) return null;
    const body = line.slice(open + 1, end);
    const parsed = depth < 3 ? parseCommandLine(body, depth + 1) : null;
    if (!parsed || !parsed.ok) return null;
    inner.push(...parsed.commands);
    for (const entry of parsed.opaque) opaque.add(entry);
    opaque.add("substitution");
    current += line.slice(start, end + 1);
    started = true;
    return end;
  };
  const endWord = () => {
    if (!started) return;
    if (pendingRedirect) {
      redirects.push({ op: pendingRedirect, target: current });
      pendingRedirect = null;
    } else words.push(current);
    current = "";
    started = false;
  };
  const endCommand = (operator: string | null) => {
    endWord();
    if (pendingRedirect) return false;
    if (words.length || redirects.length) commands.push({ words, redirects });
    else if (operator !== null && operator !== "\n") return false; // `; ;`, `&& ||`, a leading `|`
    words = [];
    redirects = [];
    if (operator !== null && operator !== "\n") operators.push(operator);
    return true;
  };
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!;
    const next = line[index + 1];
    if (character === "'") {
      const close = line.indexOf("'", index + 1);
      if (close < 0) return { ok: false, reason: "unclosed_quote" };
      current += line.slice(index + 1, close);
      started = true;
      index = close;
      continue;
    }
    if (character === '"') {
      let at = index + 1;
      let closed = false;
      for (; at < line.length; at += 1) {
        const inner = line[at]!;
        if (inner === "\\" && at + 1 < line.length && '"\\$`\n'.includes(line[at + 1]!)) { current += line[at + 1]; at += 1; continue; }
        if (inner === '"') { closed = true; break; }
        if (inner === "`" || (inner === "$" && line[at + 1] === "(")) {
          const end = substitute(at, inner === "`" ? at : at + 1);
          if (end === null) return { ok: false, reason: "unclosed_substitution" };
          at = end;
          continue;
        }
        if (inner === "$" && at + 1 < line.length && /[{A-Za-z0-9_@*#?$!-]/.test(line[at + 1]!)) opaque.add("expansion");
        current += inner;
      }
      if (!closed) return { ok: false, reason: "unclosed_quote" };
      started = true;
      index = at;
      continue;
    }
    if (character === "\\") {
      if (index + 1 >= line.length) return { ok: false, reason: "trailing_escape" };
      if (next === "\n") { index += 1; continue; } // line continuation
      current += next;
      started = true;
      index += 1;
      continue;
    }
    if (character === "`" || (character === "$" && next === "(")) {
      const end = substitute(index, character === "`" ? index : index + 1);
      if (end === null) return { ok: false, reason: "unclosed_substitution" };
      index = end;
      continue;
    }
    if (character === "$") {
      if (next !== undefined && /[{A-Za-z0-9_@*#?$!-]/.test(next)) opaque.add("expansion");
      else if (next === "'" || next === '"') opaque.add("expansion"); // $'…' / $"…"
      current += character;
      started = true;
      continue;
    }
    if (character === "#" && !started) {
      opaque.add("comment");
      break;
    }
    if ((character === "<" || character === ">") && next === "(") {
      endWord();
      const end = substitute(index, index + 1);
      if (end === null) return { ok: false, reason: "unclosed_substitution" };
      index = end;
      continue;
    }
    if (character === "(" || character === ")") {
      opaque.add("subshell");
      endWord();
      continue;
    }
    if (character === " " || character === "\t") { endWord(); continue; }
    if (character === "\n" || character === "\r") {
      if (!endCommand("\n")) return { ok: false, reason: "dangling_operator" };
      continue;
    }
    if (character === ";") {
      if (next === ";") return { ok: false, reason: "case_syntax" };
      if (!endCommand(";")) return { ok: false, reason: "dangling_operator" };
      continue;
    }
    if (character === "&") {
      if (next === "&") { if (!endCommand("&&")) return { ok: false, reason: "dangling_operator" }; index += 1; continue; }
      if (next === ">") {
        // `&>file` / `&>>file`: both streams to a file.
        endWord();
        const append = line[index + 2] === ">";
        pendingRedirect = append ? "&>>" : "&>";
        index += append ? 2 : 1;
        continue;
      }
      if (!endCommand("&")) return { ok: false, reason: "dangling_operator" };
      continue;
    }
    if (character === "|") {
      if (next === "|") { if (!endCommand("||")) return { ok: false, reason: "dangling_operator" }; index += 1; continue; }
      if (next === "&") { if (!endCommand("|&")) return { ok: false, reason: "dangling_operator" }; index += 1; continue; }
      if (!endCommand("|")) return { ok: false, reason: "dangling_operator" };
      continue;
    }
    if (character === ">" || character === "<") {
      // A file descriptor written right before (`2>`, `1>>`) belongs to the operator, not to the words.
      const fd = started && /^[0-9]+$/.test(current) ? current : "";
      if (fd) { current = ""; started = false; } else endWord();
      if (pendingRedirect) return { ok: false, reason: "redirect_without_target" };
      let op = character;
      if (character === "<" && next === "<") {
        opaque.add("heredoc");
        op = line[index + 2] === "<" ? "<<<" : "<<";
        index += op.length - 1;
      } else if (character === ">" && (next === ">" || next === "|")) {
        op = `>${next}`;
        index += 1;
      } else if (next === "&") {
        // `2>&1`, `>&2`: a descriptor, not a file.
        let at = index + 2;
        let target = "";
        while (at < line.length && /[0-9-]/.test(line[at]!)) target += line[at++];
        if (target) { index = at - 1; continue; }
        op = `${character}&`;
        index += 1;
      }
      pendingRedirect = `${fd}${op}`;
      continue;
    }
    current += character;
    started = true;
  }
  if (!endCommand(null)) return { ok: false, reason: "dangling_operator" };
  commands.push(...inner);
  if (pendingRedirect) return { ok: false, reason: "redirect_without_target" };
  if (operators.length && operators.length >= commands.length && operators.at(-1) !== "&") return { ok: false, reason: "dangling_operator" };
  // `bash -c '<script>'`: the script is what runs (Codex shows commands so; a model writes them so).
  if (commands.length === 1 && depth < 3) {
    const inner = shellScript(commands[0]!);
    if (inner !== null) {
      const parsed = parseCommandLine(inner, depth + 1);
      if (!parsed.ok) return parsed;
      return { ok: true, commands: parsed.commands, operators: parsed.operators, opaque: [...new Set([...opaque, ...parsed.opaque])] };
    }
  }
  return { ok: true, commands, operators, opaque: [...opaque] };
}

/** The index of the `)` (or backtick) closing the one at `open`, quotes respected; null when it never closes. */
function closing(line: string, open: number): number | null {
  const tick = line[open] === "`";
  let level = 0;
  for (let at = open + 1; at < line.length; at += 1) {
    const character = line[at]!;
    if (character === "\\") { at += 1; continue; }
    if (tick) { if (character === "`") return at; continue; }
    if (character === "'") { const close = line.indexOf("'", at + 1); if (close < 0) return null; at = close; continue; }
    if (character === '"') {
      let close = at + 1;
      while (close < line.length && line[close] !== '"') close += line[close] === "\\" ? 2 : 1;
      if (close >= line.length) return null;
      at = close;
      continue;
    }
    if (character === "(") level += 1;
    if (character === ")") { if (level === 0) return at; level -= 1; }
  }
  return null;
}

/** The script of `bash -c '<script>'` / `sh -lc …` (one command, no redirections), else null. */
function shellScript(command: SimpleCommand): string | null {
  const [program, flag, script, ...rest] = command.words;
  if (!program || !SHELLS.has(basename(program)) || command.redirects.length || rest.length) return null;
  if (!flag || !/^-[a-z]*c[a-z]*$/.test(flag) || script === undefined) return null;
  return script;
}

export const basename = (word: string) => word.split("/").pop() ?? word;

/** Words that run the next words as their own command (stripped to find the program a deny rule looks at). */
const WRAPPERS = new Set(["{", "}", "!", "if", "then", "else", "elif", "do", "while", "until", "fi", "done", "sudo","doas", "env", "command", "builtin", "exec", "nohup", "nice", "ionice", "time", "timeout", "stdbuf", "xargs", "setsid", "chrt", "taskset", "unbuffer", "caffeinate", "systemd-run", "run0", "pkexec", "flock", "watch", "strace", "ltrace"]);

/**
 * The programs a simple command runs, wrappers included: `sudo env X=1 rm -rf /` → [sudo, env, rm] with the words of
 * the innermost. Used by the deny list and the effect table, never to widen what a prefix allows.
 */
export function programChain(command: SimpleCommand): { programs: string[]; words: string[] } {
  const programs: string[] = [];
  let words = command.words;
  for (let guard = 0; guard < 8; guard += 1) {
    let at = 0;
    while (at < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at]!)) at += 1;
    const program = words[at];
    if (program === undefined) return { programs, words: [] };
    const name = basename(program);
    programs.push(name);
    words = words.slice(at);
    if (!WRAPPERS.has(name)) return { programs, words };
    // Skip the wrapper's own options and their values as far as they can be told (`timeout 5`, `nice -n 5`, `sudo -u x`).
    let rest = words.slice(1);
    while (rest.length && (rest[0]!.startsWith("-") || /^[0-9.]+[smhd]?$/.test(rest[0]!))) {
      const option = rest[0]!;
      rest = rest.slice(1);
      if (/^-(u|g|n|c|C|p|s|k|o|i|E|w|I|L|d|t)$/.test(option) && rest.length && !rest[0]!.startsWith("-") && name !== "env") rest = rest.slice(1);
    }
    if (name === "env") while (rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]!)) rest = rest.slice(1);
    words = rest;
  }
  return { programs, words };
}

/**
 * Whether a grant's command entry allows this line. A prefix (`npm test`) allows a line only when the line has no
 * opaque part and EVERY simple command in it starts with the words of some prefix entry (word for word: `npm test`
 * allows `npm test -- -u`, not `npm testx`, not `/usr/bin/npm test`, not `X=1 npm test`, not `sudo npm test`) and has
 * no redirection (a redirection is a write the prefix did not name). `re:<pattern>` must match the WHOLE line
 * (anchored); it is the only way a person allows operators, substitutions or redirections.
 * Returns the entry that allowed it, or null.
 */
export function commandCovered(line: string, parsed: ParsedLine, entries: string[]): string | null {
  if (!parsed.ok || !parsed.commands.length || !plainLine(line)) return null;
  const trimmed = line.trim();
  for (const entry of entries) {
    if (!entry.startsWith("re:")) continue;
    let pattern: RegExp;
    try { pattern = new RegExp(`^(?:${entry.slice(3)})$`); } catch { continue; }
    if (pattern.test(trimmed)) return entry;
  }
  if (parsed.opaque.length) return null;
  const prefixes = entries.filter((entry) => !entry.startsWith("re:")).map((entry) => ({ entry, parsed: parseCommandLine(entry) }))
    .filter((item): item is { entry: string; parsed: Extract<ParsedLine, { ok: true }> } => item.parsed.ok && item.parsed.commands.length === 1 && !item.parsed.opaque.length && !item.parsed.commands[0]!.redirects.length && item.parsed.commands[0]!.words.length > 0);
  let first: string | null = null;
  for (const command of parsed.commands) {
    if (command.redirects.length) return null;
    const match = prefixes.find((item) => {
      const want = item.parsed.commands[0]!.words;
      return want.length <= command.words.length && want.every((word, index) => command.words[index] === word);
    });
    if (!match) return null;
    first ??= match.entry;
  }
  return first;
}

// ── plain words (second security review, the coordinator's ruling) ──────────────────────────────────────────────────

/** A character a plain word may hold: Unicode letters, marks and digits, and `_ - . / : = , + @ %`. */
const PLAIN_CHARACTER = /^[\p{L}\p{M}\p{N}_\-./:=,+@%]$/u;
/** Characters a whole-word quote may hold besides the plain ones and spaces. */
const QUOTED_EXTRA = new Set(["(", ")", "?", "&", "#"]);

/**
 * Whether a command line is made of PLAIN WORDS — the only lines any grant entry (a command prefix, a `re:` pattern, a
 * Workbench tool, a fetch program) may cover. Read character by character:
 *   - outside quotes: plain characters; spaces and tabs between words; `~` only as a whole word or as the start of a word
 *     followed by `/`; the separators `&&`, `;` and a single `|` between commands (each part is then read the same way);
 *   - a quoted word ('…' or "…") is a whole word: plain characters and spaces inside, the quote opening at the start of a
 *     word and closing at its end (a quote inside a word is not plain);
 *   - ANYTHING else — `{ } * ? [ ] $ \ \` ( ) < > ! # ^ ' "` elsewhere, `||`, `|&`, a single `&`, a `~` before a name, a
 *     newline, NUL, control, format or bidirectional characters, other symbols and punctuation — is not plain.
 * The shell's own expansions (braces, globs, `~name`, variables, substitutions, history) therefore never reach a line a
 * grant allows: such a line is held (or asked) like an unknown option. The fixed deny list still reads every line.
 */
export function plainLine(line: string, quotes: QuoteRule = "plain"): boolean {
  const characters = [...line.trim()];
  if (!characters.length) return false;
  let atWordStart = true;
  let separatorLast = true;
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index]!;
    const next = characters[index + 1];
    if (character === " " || character === "\t") { atWordStart = true; continue; }
    if (character === ";" || character === "|" || character === "&") {
      if (separatorLast) return false;
      if (character === "&") { if (next !== "&") return false; index += 1; }
      else if (character === "|" && (next === "|" || next === "&")) return false;
      separatorLast = true;
      atWordStart = true;
      continue;
    }
    if (character === "'" || character === '"') {
      if (!atWordStart) return false;
      const close = characters.indexOf(character, index + 1);
      if (close < 0) return false;
      // What a whole-word quote may hold: `quotedTextOk` (the plain rule, the tool line's literal rule, or Windows').
      if (!quotedTextOk(characters.slice(index + 1, close).join(""), character as "'" | '"', quotes)) return false;
      const after = characters[close + 1];
      if (after !== undefined && after !== " " && after !== "\t" && after !== ";" && after !== "|" && after !== "&") return false;
      index = close;
      atWordStart = false;
      separatorLast = false;
      continue;
    }
    if (character === "~") {
      if (!atWordStart || (next !== undefined && next !== "/" && next !== " " && next !== "\t")) return false;
      atWordStart = false;
      separatorLast = false;
      continue;
    }
    if (!PLAIN_CHARACTER.test(character)) return false;
    // zsh expands a word that starts with `=` to a program's path (EQUALS, third review T2): never at a word's start.
    if (character === "=" && atWordStart) return false;
    atWordStart = false;
    separatorLast = false;
  }
  return !separatorLast;
}

/**
 * Characters never allowed in a tool line's quote (the literal rule), on every platform:
 *   - Unicode "other" (control, format — the bidirectional marks and embeddings among them —, surrogate, private use,
 *     unassigned) and the line and paragraph separators;
 *   - (fix round, finding 1) the typographic and full-width quotes U+2018–U+201F, U+FF02, U+FF07, which END a string in
 *     PowerShell, and the backtick's look-alikes U+FF40, U+02CB, U+2035 (PowerShell's escape is the backtick);
 *   - (fix round, the review's note) characters that pass as letters or marks but draw nothing: the Hangul fillers U+3164,
 *     U+115F, U+1160, U+FFA0 and the variation selectors U+FE00–U+FE0F, U+E0100–U+E01EF.
 */
const NEVER_QUOTED = /[\p{C}\p{Zl}\p{Zp}\u2018-\u201F\uFF02\uFF07\uFF40\u02CB\u2035\u3164\u115F\u1160\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
/** What sh, bash and zsh do NOT take literally inside double quotes (besides the quote itself): `$`, backtick, `\`, and
 * `!` (history in an interactive bash / zsh). */
const DOUBLE_QUOTE_ACTIVE = new Set(["\"", "$", "`", "\\", "!"]);

/**
 * (0.5.8 51g) Whether a character is literal in sh, bash and zsh inside a whole-word quote of this kind: in '…'
 * everything but `'`; in "…" everything but `"`, `$`, backtick, `\` and `!`; never a newline, NUL, control, format or
 * bidirectional character (NEVER_QUOTED). Used by `plainLine(line, "literal")`, which policy-decide.ts asks for ONLY on
 * a line that is the gateway's own report tool (`workbench-bot` / `workbench-team` as the line's first word, one
 * command, nothing else): its quoted words are free text for the gateway.
 */
export function literalInQuote(character: string, quote: "'" | '"'): boolean {
  if (NEVER_QUOTED.test(character)) return false;
  // (fix round, finding 2) `\` is an escape inside '…' in fish: never in either quote.
  if (character === "\\") return false;
  return quote === "'" ? character !== "'" : !DOUBLE_QUOTE_ACTIVE.has(character);
}

/**
 * How a whole-word quote is read:
 *   - "plain" — the review's ruling (0.5.7, unchanged on POSIX): plain characters, spaces and `( ) ? & #`;
 *   - "literal" — the gateway's own tool line on POSIX (`literalInQuote`);
 *   - "windows" — every line on Windows (fix round, finding 1): plain characters and spaces only, never the never set. cmd.exe has no '…'
 *     quoting and splits at `&`, `|`, `<`, `>`, `^`; PowerShell reads quotes the POSIX shells do not — so a quote there
 *     protects nothing, and only what is harmless unquoted may stand in it (this also closes 0.5.7's `cat '가 & calc'`).
 */
export type QuoteRule = "plain" | "literal" | "windows";

/** The quote rule of a line on a platform: Windows has no literal mode (fix round, finding 1b / 1c). */
export const quoteRule = (toolLine: boolean, platform: NodeJS.Platform = process.platform): QuoteRule =>
  platform === "win32" ? "windows" : toolLine ? "literal" : "plain";

/** Whether the text between a whole-word quote's two quote characters may stand there under a rule (ONE function: the
 * grant path's `plainLine` and the ungoverned auto-allow readers `isPlainBotCommand` / `isPlainTeamCommand` call it). */
export function quotedTextOk(inner: string, quote: "'" | '"', rule: QuoteRule): boolean {
  for (const character of inner) {
    if (rule === "literal") { if (!literalInQuote(character, quote)) return false; continue; }
    // Windows: the never set too (on every platform none of it stands in a tool line's quote; fillers are letters).
    if (rule === "windows" && NEVER_QUOTED.test(character)) return false;
    if (character === " " || PLAIN_CHARACTER.test(character)) continue;
    if (rule === "plain" && QUOTED_EXTRA.has(character)) continue;
    return false;
  }
  return true;
}

/** A word outside quotes, as the auto-allow readers take it: plain characters only (no `~`), not starting with `=`. */
export function plainWordOk(word: string): boolean {
  return Boolean(word) && !word.startsWith("=") && [...word].every((character) => PLAIN_CHARACTER.test(character));
}

/**
 * The ungoverned auto-allow reading of a Workbench tool line (`isPlainBotCommand`, `isPlainTeamCommand`), with the
 * grant path's character rule: the words of the line (or of its `sh|bash|zsh -c|-lc '<script>'` wrapper's script),
 * each a plain word or a whole-word quote whose text passes `quotedTextOk` under `quoteRule(true, platform)`; null when
 * the line is not made of such words. (fix round, finding 3: the old token took any character but the quote in '…'.)
 */
export function toolLineWords(line: string, platform: NodeJS.Platform = process.platform): string[] | null {
  const rule = quoteRule(true, platform);
  let text = line.trim();
  const wrapped = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])(.*)\1$/s.exec(text);
  if (wrapped) {
    const quote = wrapped[1] as "'" | '"';
    if (wrapped[2]!.includes(quote) || !quotedTextOk(wrapped[2]!, quote, rule)) return null;
    text = wrapped[2]!.trim();
  }
  const words: string[] = [];
  for (let at = 0; at < text.length;) {
    while (text[at] === " " || text[at] === "\t") at += 1;
    if (at >= text.length) break;
    const quote = text[at];
    if (quote === "'" || quote === '"') {
      const close = text.indexOf(quote, at + 1);
      if (close < 0 || !quotedTextOk(text.slice(at + 1, close), quote, rule)) return null;
      const after = text[close + 1];
      if (after !== undefined && after !== " " && after !== "\t") return null;
      words.push(text.slice(at + 1, close));
      at = close + 1;
      continue;
    }
    let end = at;
    while (end < text.length && text[end] !== " " && text[end] !== "\t") end += 1;
    const word = text.slice(at, end);
    if (!plainWordOk(word)) return null;
    words.push(word);
    at = end;
  }
  return words;
}
