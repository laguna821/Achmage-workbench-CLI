import { homedir, tmpdir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { REMOTE_PROGRAMS } from "./bots/policy-rules.ts";
import { globFolder, realish, shellWalk, writeUndecided } from "./pkm-guard.ts";

// 자동 (0.6.4): which commands the gateway lets run by itself when it answers an engine's permission requests in
// the person's place (Gemini, whose requests come here when agy is not in its own auto mode — a vault attached, or
// an agy without that mode). The rule in one sentence: inside the project folder it runs; a command that goes out
// over the network, writes outside the folder, takes more rights or cannot be undone is asked about.
// It reads the command's text only, with the vault guard's reader (pkm-guard.ts `shellWalk`: keywords, wrappers, nested
// scripts, substitutions, `find -exec`, `cd`), best effort: a script or an interpreter can always do more than its
// command line says. That is what 자동 has always meant; 묻기 asks about every command.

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

export function commandReach(command: string, cwd: string): CommandReach {
  const reach: CommandReach = { writesOutside: [], network: false, elevated: false, destructive: false };
  // Links are followed (the nearest folder that is there): a link in the project that leads out of it is outside.
  const project = realish(resolve(cwd));
  // Temporary folders are scratch space for a project that lives elsewhere; a project that itself sits in one has no
  // such neighbour — what is beside it there is somebody else's.
  const temporary = [tmpdir(), "/tmp", "/var/tmp", process.env.TMPDIR].filter((dir): dir is string => Boolean(dir)).map((dir) => realish(resolve(dir))).filter((dir) => !within(dir, project));
  // The reader sees through keywords (if, do, !), wrappers (env, timeout, xargs …), scripts handed to a shell or to
  // eval, and substitutions: every command it finds is judged here.
  const walk = shellWalk(command);
  for (const { name, args, wrappers } of walk.commands) {
    if (ELEVATED.has(name) || wrappers.some((wrapper) => ELEVATED.has(wrapper))) reach.elevated = true;
    const sub = subcommand(name, args);
    if (NETWORK.has(name) || REMOTE_PROGRAMS.has(name) || SYSTEM_PACKAGES.has(name) || NETWORK_SUBCOMMANDS[name]?.has(sub)) reach.network = true;
    if (name === "yarn" && !sub) reach.network = true;
    if ((name === "python" || name === "python3") && args[0] === "-m" && args[1] === "pip" && NETWORK_SUBCOMMANDS.pip!.has(args[2] ?? "")) reach.network = true;
    if (SYSTEM_PACKAGES.has(name) || DESTRUCTIVE.has(name) || name.startsWith("mkfs")) reach.destructive = true;
    if (name === "rm" && args.some((word) => /^-[a-zA-Z]*[rR]/.test(word) || word === "--recursive")) reach.destructive = true;
    if (name === "git" && ((sub === "reset" && args.includes("--hard")) || sub === "clean")) reach.destructive = true;
    if (name === "find" && (args.includes("-delete") || args.some((word, index) => word === "-exec" && (args[index + 1] ?? "").split("/").pop() === "rm"))) reach.destructive = true;
  }
  for (const op of walk.ops) {
    // A place the shell decides (a variable, a substitution, another user's home, `cd -`, what xargs reads) is not known
    // to stay inside; nor is one the reader worked out from a variable (`$HOME`, `V=…` earlier) — 자동 asks about those
    // as it did before the reader could resolve them.
    if (op.expanded || writeUndecided(op)) { reach.writesOutside.push(op.target); continue; }
    // A pattern cannot climb out of the folder it is written under: that folder is what is judged.
    const target = realish(globFolder(op.target, resolve(project, op.dir === undefined ? "." : expand(op.dir))).folder);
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
