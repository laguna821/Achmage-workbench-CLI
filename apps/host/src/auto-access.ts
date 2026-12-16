import { homedir, tmpdir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { REMOTE_PROGRAMS } from "./bots/policy-rules.ts";
import { realish, shellDecides, shellWords, shellWriteOps } from "./pkm-guard.ts";

// 자동 (0.6.4): which commands the gateway lets run by itself when it answers an engine's permission requests in
// the person's place (Gemini, whose requests come here when agy is not in its own auto mode — a vault attached, or
// an agy without that mode). The rule in one sentence: inside the project folder it runs; a command that goes out
// over the network, writes outside the folder, takes more rights or cannot be undone is asked about.
// It reads the command's text only (best effort, as pkm-guard.ts `shellWriteOps` does): a script or an interpreter
// can always do more than its command line says. That is what 자동 has always meant; 묻기 asks about every command.

/** What one command line reaches, as far as its text tells. */
export type CommandReach = {
  /** Paths it writes outside the project folder (temporary folders do not count). */
  writesOutside: string[];
  /** It talks to another machine or fetches something (curl, ssh, git push, npm install …). */
  network: boolean;
  /** It runs something with more rights (sudo …). */
  elevated: boolean;
  /** It removes a tree, throws work away, stops processes or changes the system. */
  destructive: boolean;
};

const ELEVATED = new Set(["sudo", "doas", "pkexec", "su", "run0"]);
const WRAPPERS = new Set(["env", "command", "nohup", "time", "nice", "ionice", "stdbuf", "setsid", "exec"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
/** Programs whose point is another machine or a download (besides policy-rules.ts `REMOTE_PROGRAMS`). */
const NETWORK = new Set(["curl", "wget", "aria2c", "scp", "gh", "glab", "aws", "gcloud", "az", "kubectl", "helm", "docker", "podman", "npx", "pnpx", "bunx", "uvx", "pipx", "yt-dlp"]);
/** System package managers: they fetch, and they change the computer. */
const SYSTEM_PACKAGES = new Set(["apt", "apt-get", "pacman", "yay", "paru", "dnf", "yum", "zypper", "apk", "brew", "flatpak", "snap", "nix", "nix-env"]);
/** Subcommands that fetch or publish, per program. */
const NETWORK_SUBCOMMANDS: Record<string, Set<string>> = {
  git: new Set(["push", "pull", "fetch", "clone", "ls-remote", "submodule", "remote"]),
  npm: new Set(["install", "i", "add", "ci", "update", "upgrade", "up", "publish", "login", "create", "exec", "link", "audit", "outdated"]),
  pnpm: new Set(["install", "i", "add", "update", "upgrade", "up", "publish", "login", "create", "dlx", "link", "audit", "outdated"]),
  yarn: new Set(["install", "add", "up", "upgrade", "publish", "login", "create", "dlx", "link"]),
  bun: new Set(["install", "i", "add", "update", "upgrade", "publish", "create", "x"]),
  pip: new Set(["install", "download", "index", "search"]),
  pip3: new Set(["install", "download", "index", "search"]),
  uv: new Set(["add", "sync", "lock", "pip", "tool", "self"]),
  poetry: new Set(["install", "add", "update", "lock", "publish"]),
  conda: new Set(["install", "update", "create", "env"]),
  cargo: new Set(["install", "add", "update", "publish", "login", "search", "fetch"]),
  go: new Set(["get", "install", "mod"]),
  gem: new Set(["install", "update", "push"]),
};
const DESTRUCTIVE = new Set(["dd", "shred", "kill", "pkill", "killall", "shutdown", "reboot", "poweroff", "halt", "systemctl", "service", "crontab", "fdisk", "parted", "wipefs"]);

const expand = (path: string) => path.replace(/^~(?=\/|$)/, homedir());
const within = (root: string, path: string) => {
  const way = relative(root, path);
  return way === "" || (!way.startsWith("..") && !isAbsolute(way));
};

/**
 * The simple commands of a line, split where the shell would start another one: `;`, `&&`, `||`, `|`, `&`, a new line,
 * a subshell's brackets, and a command substitution (`$(…)`, backquotes — also inside double quotes). Quoted text is
 * left whole, so `rg 'ssh|curl'` and `git commit -m 'a; b'` stay one command.
 */
export function commandSegments(command: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  const cut = () => { if (current.trim()) out.push(current); current = ""; };
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]!;
    if (quote === "'") { current += character; if (character === "'") quote = null; continue; }
    if (character === "\\" && index + 1 < command.length) { current += character + command[++index]!; continue; }
    if (character === "$" && command[index + 1] === "(") { cut(); index += 1; continue; }
    if (character === "`") { cut(); continue; }
    if (quote === '"') { current += character; if (character === '"') quote = null; continue; }
    if (character === '"' || character === "'") { quote = character; current += character; continue; }
    if (character === ";" || character === "\n" || character === "|" || character === "&" || character === "(" || character === ")") { cut(); continue; }
    current += character;
  }
  cut();
  return out;
}

/** The program a simple command runs and its arguments, past assignments and wrappers; `elevated` when one of them takes more rights. */
function programOf(segment: string): { name: string; args: string[]; elevated: boolean } | null {
  const words = shellWords(segment.replace(/(^|[^<0-9&])[0-9&]?>{1,2}\s*((?:"[^"]*"|'[^']*'|[^\s;&|"'])+)/g, "$1 "));
  let at = 0;
  let elevated = false;
  for (; at < words.length; at += 1) {
    const word = words[at]!;
    const base = word.split("/").pop() ?? "";
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    if (ELEVATED.has(base)) { elevated = true; continue; }
    if (WRAPPERS.has(base)) continue;
    if (base === "timeout") { while (words[at + 1]?.startsWith("-")) at += 1; at += 1; continue; }
    if (base === "xargs") { while (words[at + 1]?.startsWith("-")) at += 1; continue; }
    // A wrapper's own flags (env -i, nice -n 5 …).
    if (word.startsWith("-") && at > 0) continue;
    break;
  }
  const name = (words[at] ?? "").split("/").pop() ?? "";
  return name ? { name, args: words.slice(at + 1), elevated } : elevated ? { name: "", args: [], elevated } : null;
}

/** The subcommand of a tool like git or npm: its first word that is not a flag or a flag's value. */
function subcommand(name: string, args: string[]): string {
  const valued = name === "git" ? new Set(["-C", "-c", "--git-dir", "--work-tree"]) : new Set(["--prefix", "-C", "--cwd", "--dir"]);
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at]!;
    if (valued.has(word)) { at += 1; continue; }
    if (word.startsWith("-")) continue;
    return word;
  }
  return "";
}

export function commandReach(command: string, cwd: string, depth = 0): CommandReach {
  // Where relative paths start: the folder this line runs in (for a script handed to a shell, where its caller was).
  const base = realish(resolve(cwd));
  const reach: CommandReach = { writesOutside: [], network: false, elevated: false, destructive: false };
  // Links are followed (the nearest folder that is there): a link in the project that leads out of it is outside.
  const project = realish(resolve(cwd));
  // Temporary folders are scratch space for a project that lives elsewhere; a project that itself sits in one has no
  // such neighbour — what is beside it there is somebody else's.
  const temporary = [tmpdir(), "/tmp", "/var/tmp", process.env.TMPDIR].filter((dir): dir is string => Boolean(dir)).map((dir) => realish(resolve(dir))).filter((dir) => !within(dir, project));
  let here = project;
  for (const segment of commandSegments(command)) {
    const program = programOf(segment);
    if (program?.elevated) reach.elevated = true;
    const name = program?.name ?? "";
    const args = program?.args ?? [];
    if (name === "cd" || name === "pushd") {
      const to = args.find((word) => !word.startsWith("-"));
      here = to ? resolve(here, expand(to)) : resolve(homedir());
      continue;
    }
    // A script handed to a shell is read as a line of its own (`bash -lc '…'`, the way Codex shows commands).
    if (SHELLS.has(name) && depth < 2) {
      const flag = args.findIndex((word) => /^-[a-zA-Z]*c$/.test(word));
      const script = flag >= 0 ? args[flag + 1] : undefined;
      if (script) {
        const inner = commandReach(script, here, depth + 1);
        reach.writesOutside.push(...inner.writesOutside);
        reach.network ||= inner.network;
        reach.elevated ||= inner.elevated;
        reach.destructive ||= inner.destructive;
        continue;
      }
    }
    const sub = subcommand(name, args);
    if (NETWORK.has(name) || REMOTE_PROGRAMS.has(name) || SYSTEM_PACKAGES.has(name) || NETWORK_SUBCOMMANDS[name]?.has(sub)) reach.network = true;
    if (name === "yarn" && !sub) reach.network = true;
    if ((name === "python" || name === "python3") && args[0] === "-m" && args[1] === "pip" && NETWORK_SUBCOMMANDS.pip!.has(args[2] ?? "")) reach.network = true;
    if (SYSTEM_PACKAGES.has(name) || DESTRUCTIVE.has(name) || name.startsWith("mkfs")) reach.destructive = true;
    if (name === "rm" && args.some((word) => /^-[a-zA-Z]*[rR]/.test(word) || word === "--recursive")) reach.destructive = true;
    if (name === "git" && ((sub === "reset" && args.includes("--hard")) || sub === "clean")) reach.destructive = true;
    if (name === "find" && (args.includes("-delete") || args.some((word, index) => word === "-exec" && (args[index + 1] ?? "").split("/").pop() === "rm"))) reach.destructive = true;
  }
  // What the line writes is read from the whole line: `shellWriteOps` follows its `cd`s itself, and a target is not
  // cut where a substitution begins (`> \`pwd\`/../a.txt`).
  for (const op of shellWriteOps(command)) {
    // A pattern cannot climb out of the folder it is written under: that folder is what is judged. Anything else the
    // shell still has to work out (a variable, a substitution, another user's home) is not known to stay inside.
    const pattern = /[*?[{]/.exec(op.target);
    const fixed = pattern ? op.target.slice(0, pattern.index).replace(/[^/]*$/, "") || "." : op.target;
    // A variable or a substitution anywhere in the word decides the place; so does another user's home.
    if (/[$`]/.test(op.target) || /^~[^/]/.test(op.target) || shellDecides(fixed) || (op.dir !== undefined && shellDecides(op.dir))) { reach.writesOutside.push(op.target); continue; }
    const target = realish(resolve(base, op.dir === undefined ? "." : expand(op.dir), expand(fixed)));
    if (within(project, target) || temporary.some((dir) => within(dir, target))) continue;
    reach.writesOutside.push(op.target);
  }
  return reach;
}

/** 자동's answer for a command: `run` inside the project, `ask` for what leaves it or cannot be undone — and for a line that cannot be read. */
export function autoCommand(command: string, cwd: string): "run" | "ask" {
  if (!command.trim()) return "ask";
  const reach = commandReach(command, cwd);
  return reach.network || reach.elevated || reach.destructive || reach.writesOutside.length ? "ask" : "run";
}
