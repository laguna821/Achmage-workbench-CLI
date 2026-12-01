import { basename } from "./policy-command.ts";

// Network for the broker (0.5.7 B2, after the security review): hosts compared in one normal form, and the fetching
// programs (curl, wget, httpie / xh, aria2c) read by ALLOW-LIST. A fetching command is covered by a grant's network rule
// only when every word is a plain http(s) address or an option on the list below; anything else — an unknown option, a
// short-option cluster with an unknown letter, a body, an upload, a config file, a proxy, a socket, `@file` — is not
// covered (held, or the outside-effect rule where it sends). The table tests are generated from FETCH_OPTIONS.

/**
 * A host in one form: lowercase, no brackets, no trailing dot, IPv4 in dotted decimal (WHATWG URL parsing turns
 * `127.1`, `2130706433`, `0x7f000001`, `0177.0.0.1` into `127.0.0.1`), IPv4-mapped IPv6 (`::ffff:a.b.c.d` /
 * `::ffff:7f00:1`) as the IPv4 address. Null when it is not a host at all.
 */
export function normalHost(host: string): string | null {
  let parsed: URL;
  try { parsed = new URL(`http://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}/`); } catch { return null; }
  let name = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (name.startsWith("[") && name.endsWith("]")) name = name.slice(1, -1);
  // URL parsing compresses every spelling of a mapped address to `::ffff:hhhh:hhhh`.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(name);
  if (mapped) {
    const high = parseInt(mapped[1]!, 16), low = parseInt(mapped[2]!, 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(name);
  return dotted ? dotted[1]! : name;
}

/** `host[:port]` of a target as the adapters write it, normalised; the port null when the address names none. */
export function splitTarget(target: string): { host: string; port: number | null } {
  try {
    const parsed = new URL(`http://${target}/`);
    return { host: normalHost(parsed.host.replace(/:\d+$/, "")) ?? target.toLowerCase(), port: parsed.port ? Number(parsed.port) : null };
  } catch {
    return { host: target.toLowerCase(), port: null };
  }
}

/** Loopback, private, link-local, carrier-grade NAT (tailnets), unspecified and cloud-metadata hosts: never "the web at large". */
export function privateHost(host: string): boolean {
  const name = normalHost(host) ?? host.toLowerCase();
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa|metadata\.google\.internal|metadata)$/.test(name)) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(name);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  // `::` / `::1`, and the deprecated IPv4-compatible form `::a.b.c.d` (`::7f00:1`).
  if (name.includes(":")) return /^::([0-9a-f]{1,4}(:[0-9a-f]{1,4})?)?$/.test(name) || /^f[cd]/.test(name) || /^fe[89ab]/.test(name) || /^::ffff:/.test(name) || /^64:ff9b:/.test(name);
  return false;
}

/**
 * The port an address names, read NUMERICALLY from the text as written (the URL parser would forgive `:045555`):
 * `null` when it names none, `"bad"` for leading zeros, a sign, an empty port or one past 65535.
 */
export function writtenPort(url: string): number | null | "bad" {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url)?.[1] ?? "";
  const hostPart = authority.slice(authority.lastIndexOf("@") + 1);
  const match = /^(\[[^\]]*\]|[^:]*)(?::(.*))?$/.exec(hostPart);
  if (!match || match[2] === undefined) return null;
  const port = match[2];
  if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) return "bad";
  return Number(port);
}

/** An address on its scheme's own port (none written, `:80` for http, `:443` for https). */
export type PlainAddress = { host: string; port: number; standard: boolean };

/** A word as an address a fetching program may take: plain http(s), no globbing, nothing odd in the host, a port read as a number. */
export function plainUrl(word: string): PlainAddress | null {
  if (!/^https?:\/\//i.test(word)) return null;
  // curl globbing (`{a,b}`, `[1-9]`) and brackets outside an IPv6 host literal.
  const authorityEnd = word.indexOf("/", word.indexOf("//") + 2);
  const authority = word.slice(word.indexOf("//") + 2, authorityEnd < 0 ? undefined : authorityEnd);
  const rest = authorityEnd < 0 ? "" : word.slice(authorityEnd);
  if (/[{}[\]]/.test(rest) || /[{}%@\\]/.test(authority) || /[[\]]/.test(authority.replace(/^\[[0-9a-f:.]+\](:\d+)?$/i, ""))) return null;
  const written = writtenPort(word);
  if (written === "bad") return null;
  try {
    const parsed = new URL(word);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = normalHost(parsed.hostname);
    if (!host) return null;
    const own = parsed.protocol === "https:" ? 443 : 80;
    const port = written ?? own;
    return { host, port, standard: port === own };
  } catch {
    return null;
  }
}

/** How an option is taken: alone, with a value (next word, `--x=v`, or attached to a short letter), or as the file it writes. */
type OptionKind = "flag" | "value" | "output-file" | "method" | "proto";

/**
 * The ONLY options a fetching program may carry under a grant (second review: downloads write only to files NAMED in the
 * command). Nothing here reads a local file, sends a body or picks a file name from the address or the server:
 * `output-file` must resolve inside the grant's write scope (or be `-`, standard output). Without an output file curl
 * and httpie print to standard output; wget is covered only with `-O <file>` / `-O -`. aria2c is not a covered program.
 */
export const FETCH_OPTIONS: Record<"curl" | "wget" | "httpie", Record<string, OptionKind>> = {
  curl: {
    "-s": "flag", "--silent": "flag", "-S": "flag", "--show-error": "flag", "-L": "flag", "--location": "flag", "-f": "flag", "--fail": "flag",
    "--fail-with-body": "flag", "-I": "flag", "--head": "flag", "-i": "flag", "--include": "flag", "--compressed": "flag", "--no-progress-meter": "flag",
    "-m": "value", "--max-time": "value", "--connect-timeout": "value", "--retry": "value", "--retry-delay": "value", "--max-redirs": "value",
    "-A": "value", "--user-agent": "value", "-e": "value", "--referer": "value", "--proto": "proto", "--proto-redir": "proto",
    "-X": "method", "--request": "method",
    "-o": "output-file", "--output": "output-file",
  },
  wget: {
    "-q": "flag", "--quiet": "flag", "-nv": "flag", "--no-verbose": "flag", "-S": "flag", "--server-response": "flag", "--spider": "flag",
    "-T": "value", "--timeout": "value", "-t": "value", "--tries": "value", "--max-redirect": "value", "-U": "value", "--user-agent": "value",
    "-O": "output-file", "--output-document": "output-file",
  },
  httpie: {
    "-b": "flag", "--body": "flag", "-h": "flag", "--headers": "flag", "--check-status": "flag", "-F": "flag", "--follow": "flag",
    "--timeout": "value", "-o": "output-file", "--output": "output-file",
  },
};

const FAMILY: Record<string, keyof typeof FETCH_OPTIONS> = { curl: "curl", wget: "wget", http: "httpie", https: "httpie", httpie: "httpie", xh: "httpie", xhs: "httpie" };

/** Programs that fetch by address. Covered (by allow-list) only curl, wget and httpie / xh; the others never. */
const FETCHERS = new Set([...Object.keys(FAMILY), "aria2c", "axel", "lynx", "links", "w3m", "elinks", "fetch", "ftp", "lftp", "rclone", "yt-dlp", "youtube-dl", "gallery-dl"]);
export const isFetchProgram = (program: string) => FETCHERS.has(basename(program));
export const isCoveredFetchProgram = (program: string) => basename(program) in FAMILY;

/** What a covered fetching command does: the addresses it reaches and the files it writes (as written; `-` is not one). */
export type FetchReading = { urls: PlainAddress[]; writes: string[] };

/**
 * Every output file a fetch command names, in all its spellings: a separate word (`-o f`, `--output f`), attached to a
 * short option (`-of`, `-sof`), `--output=f`. Used by the deny list for ANY fetch program's words (also not covered
 * ones) so a refusal never depends on the command being covered. aria2c's `-o`/`--out` and `-d`/`--dir`, and wget's
 * `-P`/`--directory-prefix` are included here (refusing their targets), though those programs or options are never covered.
 */
export function namedOutputs(words: string[]): string[] {
  const program = basename(words[0] ?? "");
  const short = program === "wget" ? ["O", "P"] : program === "aria2c" ? ["o", "d"] : ["o"];
  const long = program === "wget" ? ["--output-document", "--directory-prefix"] : program === "aria2c" ? ["--out", "--dir"] : ["--output", "--output-dir"];
  const found: string[] = [];
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index]!;
    const eq = word.indexOf("=");
    if (word.startsWith("--")) {
      const name = eq < 0 ? word : word.slice(0, eq);
      if (long.includes(name)) { const value = eq < 0 ? words[index + 1] : word.slice(eq + 1); if (value !== undefined) found.push(value); }
      continue;
    }
    if (word.startsWith("-") && word.length > 1) {
      const letters = word.slice(1);
      for (let at = 0; at < letters.length; at += 1) {
        if (!short.includes(letters[at]!)) continue;
        const attached = letters.slice(at + 1);
        const value = attached || words[index + 1];
        if (value !== undefined) found.push(value);
        break;
      }
    }
  }
  return found.filter((value) => value !== "-");
}

/** A fetching command's words (`words[0]` the program) read by the allow-list, or null when anything in it is not on the list. */
export function readFetch(words: string[]): FetchReading | null {
  const family = FAMILY[basename(words[0] ?? "")];
  if (!family) return null;
  const table = FETCH_OPTIONS[family];
  const urls: FetchReading["urls"] = [];
  const writes: string[] = [];
  let namedFile = false;
  const args = words.slice(1);
  if (family === "httpie" && /^(GET|HEAD)$/.test(args[0] ?? "")) args.shift();
  const take = (kind: OptionKind, value: string | undefined): boolean => {
    if (kind === "flag") return value === undefined;
    if (value === undefined || value === "" || value.includes("@")) return false;
    if (kind === "value") return true;
    if (kind === "method") return /^(GET|HEAD)$/i.test(value);
    if (kind === "proto") return /^=?(\+?https?)(,\+?https?)*$/i.test(value);
    if (kind === "output-file") { namedFile = true; if (value !== "-") writes.push(value); return true; }
    return false;
  };
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]!;
    if (word.includes("@") && !/^https?:\/\//i.test(word)) return null;
    if (word === "--") return null;
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      const name = eq < 0 ? word : word.slice(0, eq);
      const kind = table[name];
      if (!kind) return null;
      if (kind === "flag") { if (eq >= 0) return null; continue; }
      if (!take(kind, eq >= 0 ? word.slice(eq + 1) : args[++index])) return null;
      continue;
    }
    if (word.startsWith("-") && word.length > 1) {
      // A whole short option first (`-nv` in wget), then a cluster of single letters (`-sSL`, `-m5`, `-ofile`).
      if (table[word] === "flag") continue;
      if (table[word]) { if (!take(table[word]!, args[++index])) return null; continue; }
      const letters = word.slice(1);
      for (let at = 0; at < letters.length; at += 1) {
        const kind = table[`-${letters[at]}`];
        if (!kind) return null;
        if (kind === "flag") continue;
        const attached = letters.slice(at + 1);
        if (!take(kind, attached ? attached : args[++index])) return null;
        break;
      }
      continue;
    }
    const url = plainUrl(word);
    if (url) { urls.push(url); continue; }
    // httpie: only query items (`key==value`) besides the address; any other item sends a header or a body.
    if (family === "httpie" && /^[^=:@]+==[^@]*$/.test(word)) continue;
    return null;
  }
  if (!urls.length) return null;
  // wget without `-O` names the file after the address (or the server): not covered.
  if (family === "wget" && !namedFile) return null;
  return { urls, writes };
}
