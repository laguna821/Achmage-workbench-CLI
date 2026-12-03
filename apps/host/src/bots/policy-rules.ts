import { isAbsolute, join, relative, resolve } from "node:path";
import type { OutsideEffect } from "@workbench/contracts";
import { basename, programChain, type ParsedLine, type SimpleCommand } from "./policy-command.ts";
import { isFetchProgram, namedOutputs } from "./policy-net.ts";

// The broker's fixed tables (0.5.7 B2): the deny list that stands above every grant, and the patterns that recognise
// an outside effect. Tables, so a reviewer reads them in one place and a test walks every row.

// ── paths ───────────────────────────────────────────────────────────────────────────────────────────

/** A path no grant reaches. `any`: neither read nor written; `write`: read is fine (the vault), writing is refused. */
export type DenyRoot = { path: string; access: "any" | "write"; rule: string; reason: string; readable?: string[]; except?: string[] };

/** What the deny list is built from at run time (the broker resolves it with links followed). */
export type FixedDeny = {
  roots: DenyRoot[];
  home: string;
  /** The gateway's own ports on this computer (its API, its editors, …). */
  gatewayPorts: number[];
  /** Strings that may not appear in a command line at all (the gateway's data folder, its token file). */
  needles: { text: string; rule: string; reason: string }[];
};

export const inside = (root: string, path: string) => {
  const way = relative(root, path);
  return way === "" || (!way.startsWith("..") && !isAbsolute(way));
};

/**
 * Names an engine must never write under a grant, at any depth, in any case (segments are compared lowercased, for
 * case-insensitive file systems): the engines' own settings and hooks, and EVERYTHING named `.git` — the folder and a
 * `.git` file alike. git reads code to run from there (`core.fsmonitor`, hooks, `core.pager`, `commondir`, a `.git`
 * file's `gitdir:`), so a write there turns a harmless-looking `git status` into running the engine's program
 * (security review finding 1). `.gitattributes` / `.gitmodules` are NOT on it: they only name filters and settings whose
 * commands come from git config, which an engine cannot write under a grant.
 */
export const ENGINE_CONFIG_NAMES: { test: (segments: string[]) => boolean; name: string }[] = [
  { name: ".git", test: (segments) => segments.includes(".git") },
  { name: ".claude/", test: (segments) => segments.includes(".claude") },
  { name: ".codex/", test: (segments) => segments.includes(".codex") },
  { name: ".gemini/", test: (segments) => segments.includes(".gemini") },
  { name: ".agent/", test: (segments) => segments.includes(".agent") || segments.includes(".agents") || segments.includes(".antigravity") },
  { name: ".mcp.json", test: (segments) => segments.at(-1) === ".mcp.json" },
  { name: ".vscode/", test: (segments) => segments.includes(".vscode") },
];

/**
 * Places the OS or a shell runs from at login or start (security review finding 3): written by nobody under a grant.
 * Shell start files, desktop autostart, user services and their environment, the folders that come first on PATH, the
 * window manager / compositor configs that start programs, git's own global config, macOS launch agents, the Windows
 * Startup folder.
 */
export const START_PLACES = [
  ".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile", ".zshrc", ".zshenv", ".zprofile", ".zlogin", ".zlogout", ".cshrc", ".tcshrc", ".kshrc", ".inputrc",
  ".config/fish", ".config/nushell", ".config/autostart", ".config/autostart-scripts", ".config/systemd", ".config/environment.d", ".config/plasma-workspace",
  ".pam_environment", ".xprofile", ".xinitrc", ".xsession", ".xsessionrc", ".Xresources",
  ".config/niri", ".config/hypr", ".config/sway", ".config/i3", ".config/labwc", ".config/openbox",
  ".local/share/applications", ".local/bin", "bin", ".gitconfig", ".config/git",
  "Library/LaunchAgents", "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup",
];

/**
 * The home folder's credential places (OS user's keys, keyrings, other programs' sign-ins) and the engines' sign-in
 * files: `any`. The engines' whole settings folders: `write` (a hook or an MCP server added there would run later
 * outside every check). `configDirs`: CLAUDE_CONFIG_DIR / CODEX_HOME when set.
 */
/**
 * The Gemini CLI's sign-in file names, only so they are refused. Put together from parts: the release check
 * (scripts/release/agy-credentials.test.ts) keeps the whole names out of the app's source — Workbench never reads them.
 */
const GEMINI_SIGN_IN = [["oauth", "_creds.json"], ["google", "_accounts.json"]].map((parts) => parts.join(""));

export function homeDenyRoots(home: string, configDirs: { claude?: string | null; codex?: string | null; gemini?: string | null } = {}): DenyRoot[] {
  const key = (path: string, reason: string): DenyRoot => ({ path: join(home, path), access: "any", rule: "deny:credentials", reason });
  const claude = configDirs.claude || join(home, ".claude");
  const codex = configDirs.codex || join(home, ".codex");
  const gemini = configDirs.gemini || join(home, ".gemini");
  const signIn = (path: string): DenyRoot => ({ path, access: "any", rule: "deny:engine-sign-in", reason: "AI 엔진의 로그인 파일" });
  const settings = (path: string): DenyRoot => ({ path, access: "write", rule: "deny:engine-settings", reason: "AI 엔진의 설정 폴더" });
  return [
    key(".ssh", "SSH 열쇠"), key(".gnupg", "GPG 열쇠"), key(".local/share/keyrings", "OS 키링"), key(".password-store", "비밀번호 보관함"),
    key("Library/Keychains", "OS 키체인"), key(".netrc", "로그인 정보"), key(".git-credentials", "git 로그인 정보"), key(".config/gh", "GitHub 로그인"),
    key(".config/gcloud", "Google Cloud 로그인"), key(".aws", "AWS 로그인"), key(".azure", "Azure 로그인"), key(".kube", "Kubernetes 로그인"),
    key(".docker/config.json", "Docker 로그인"), key(".npmrc", "npm 로그인"), key(".pypirc", "PyPI 로그인"), key(".cargo/credentials.toml", "cargo 로그인"),
    key(".config/op", "1Password"), key(".config/Bitwarden CLI", "Bitwarden"), key(".pki", "인증서 저장소"), key("AppData/Roaming/Microsoft/Credentials", "Windows 자격 증명"),
    key("AppData/Local/Microsoft/Credentials", "Windows 자격 증명"), key("AppData/Roaming/Microsoft/Protect", "Windows 자격 증명"),
    // Browser profiles and mail stores hold sign-in cookies and saved passwords.
    key(".mozilla", "브라우저 프로필"), key(".thunderbird", "메일 프로필"), key(".config/google-chrome", "브라우저 프로필"), key(".config/chromium", "브라우저 프로필"),
    key(".config/BraveSoftware", "브라우저 프로필"), key(".config/microsoft-edge", "브라우저 프로필"), key(".config/vivaldi", "브라우저 프로필"),
    key("Library/Application Support/Google/Chrome", "브라우저 프로필"), key("Library/Application Support/Firefox", "브라우저 프로필"), key("Library/Cookies", "브라우저 쿠키"),
    key("Library/Safari", "브라우저 프로필"), key("AppData/Local/Google/Chrome/User Data", "브라우저 프로필"), key("AppData/Roaming/Mozilla", "브라우저 프로필"),
    signIn(join(claude, ".credentials.json")), signIn(join(home, ".claude.json")), signIn(join(codex, "auth.json")),
    signIn(join(gemini, GEMINI_SIGN_IN[0])), signIn(join(gemini, GEMINI_SIGN_IN[1])), signIn(join(home, ".antigravity")),
    signIn(join(home, ".config", "antigravity")), signIn(join(home, ".config", "Antigravity")),
    settings(claude), settings(codex), settings(gemini),
    ...START_PLACES.map((path): DenyRoot => ({ path: join(home, path), access: "write", rule: "deny:start-place", reason: "로그인·시작 때 실행되는 곳" })),
  ];
}

/** Why a path may not be touched (`read` or `write`), or null. `path`: absolute, links followed. */
export function deniedPath(path: string, access: "read" | "write", fixed: FixedDeny, project: string | null): { rule: string; reason: string } | null {
  for (const root of fixed.roots) {
    if (!inside(root.path, path)) continue;
    // A folder inside it that is not part of it (the projects Workbench makes in its data folder).
    if (root.except?.some((folder) => inside(folder, path))) continue;
    if (root.access === "write" && access === "read") continue;
    if (access === "read" && root.readable?.some((folder) => inside(folder, path))) continue;
    return { rule: root.rule, reason: `${root.reason}: ${path}` };
  }
  if (access === "write") {
    // A write that would remove or replace a folder holding a protected place (`rm -r` of a parent, `mv` over it).
    const holder = fixed.roots.find((root) => root.path !== path && inside(path, root.path));
    if (holder) return { rule: holder.rule, reason: `${holder.reason}를 담은 폴더: ${path}` };
    const within = project && inside(project, path) ? relative(project, path) : null;
    const segments = (within ?? path).split(/[\\/]+/).filter(Boolean).map((segment) => segment.toLowerCase());
    const config = ENGINE_CONFIG_NAMES.find((entry) => entry.test(segments));
    if (config) return { rule: "deny:engine-config", reason: `AI 엔진·git 설정(${config.name})은 허락 범위로 바꾸지 않습니다: ${path}` };
  }
  return null;
}

// ── commands ────────────────────────────────────────────────────────────────────────────────────────

/** One row of the command deny table. */
type CommandRule = { rule: string; reason: string; test: (command: { programs: string[]; words: string[] }) => boolean };

const any = (...names: string[]) => (command: { programs: string[] }) => command.programs.some((program) => names.includes(program));

const DISK = ["fdisk", "sfdisk", "cfdisk", "parted", "gparted", "gdisk", "sgdisk", "cgdisk", "wipefs", "blkdiscard", "mkswap", "cryptsetup", "dmsetup", "lvremove", "vgremove", "pvremove", "lvcreate", "mdadm", "zpool", "zfs", "diskutil", "diskpart", "format", "format.com", "hdparm", "nvme", "badblocks", "e2fsck", "fsck", "resize2fs", "tune2fs", "losetup", "mount", "umount", "swapoff", "swapon"];
const POWER = ["shutdown", "reboot", "poweroff", "halt", "telinit", "kexec"];
const PRIVILEGE = ["sudo", "doas", "su", "pkexec", "run0", "gksudo", "kdesu", "runas"];
const LATER = ["crontab", "at", "batch", "launchctl", "schtasks", "atq"];
const KEYRING = ["secret-tool", "security", "keyctl", "kwallet-query", "kwalletcli", "gnome-keyring-daemon", "pass", "gopass", "op", "bw", "lpass", "keepassxc-cli", "cmdkey", "vaultcli"];

/** The fixed command table, in the order it is read. */
export const COMMAND_DENY: CommandRule[] = [
  { rule: "deny:privilege", reason: "관리자 권한으로 실행하는 명령", test: any(...PRIVILEGE) },
  { rule: "deny:disk", reason: "디스크·파티션을 다루는 명령", test: (command) => any(...DISK)(command) || command.programs.some((program) => /^mkfs(\..+)?$/.test(program) || /^mke2fs$/.test(program)) || (command.programs.at(-1) === "dd" && command.words.some((word) => /^of=\/dev\//.test(word))) },
  { rule: "deny:power", reason: "컴퓨터를 끄거나 다시 켜는 명령", test: (command) => any(...POWER)(command) || (command.programs.at(-1) === "init" && /^[06]$/.test(command.words[1] ?? "")) || (["systemctl", "loginctl"].includes(command.programs.at(-1) ?? "") && command.words.some((word) => /^(poweroff|reboot|halt|suspend|hibernate|hybrid-sleep|suspend-then-hibernate|kexec|rescue|emergency|isolate|soft-reboot|kill-user|kill-session|terminate-user|terminate-session)$/.test(word))) },
  { rule: "deny:keyring", reason: "비밀 보관함·키링을 여는 명령", test: any(...KEYRING) },
  { rule: "deny:start-place", reason: "나중에 저절로 실행되게 하는 명령", test: (command) => any(...LATER)(command)
    // systemd units made to start later (user or system), and lingering user services (fourth look).
    || (command.programs.at(-1) === "systemctl" && command.words.some((word) => /^(enable|reenable|link|edit|preset|preset-all|add-wants|add-requires|set-environment|import-environment|revert|mask|unmask)$/.test(word)))
    || (command.programs.at(-1) === "loginctl" && command.words.includes("enable-linger")) },
  { rule: "deny:workbench", reason: "Workbench 자신을 멈추는 명령", test: (command) => ["kill", "pkill", "killall", "taskkill"].includes(command.programs.at(-1) ?? "") && command.words.some((word) => /workbench|achmage/i.test(word)) },
];

/** `rm` / `find -delete` that reaches outside the project (or the project folder itself, `/`, home, or a path only the shell knows). */
function recursiveRemoval(command: SimpleCommand, resolveWord: (word: string) => string | null, project: string, home: string): string | null {
  const { programs, words } = programChain(command);
  const program = programs.at(-1);
  let targets: string[] = [];
  if (program === "rm") {
    const args = words.slice(1);
    const end = args.indexOf("--");
    const flags = (end < 0 ? args : args.slice(0, end)).filter((word) => word.startsWith("-"));
    if (!flags.some((flag) => /^-[a-zA-Z]*[rR]/.test(flag) || flag === "--recursive")) return null;
    targets = end < 0 ? args.filter((word) => !word.startsWith("-")) : [...args.slice(0, end).filter((word) => !word.startsWith("-")), ...args.slice(end + 1)];
  } else if (program === "find" && words.some((word) => word === "-delete" || ((word === "-exec" || word === "-execdir" || word === "-ok") && /^(rm|shred|unlink)$/.test(basename(words[words.indexOf(word) + 1] ?? ""))))) {
    targets = words.slice(1).filter((word, index, all) => !word.startsWith("-") && !word.startsWith("(") && !word.startsWith("!") && (index === 0 || !all[index - 1]!.startsWith("-")));
    targets = targets.slice(0, Math.max(1, targets.findIndex((word) => word === "{}" || word === "+" || word === ";") < 0 ? targets.length : targets.findIndex((word) => word === "{}" || word === "+" || word === ";")));
    if (!targets.length) targets = ["."];
  } else return null;
  if (!targets.length) return null;
  for (const target of targets) {
    const glob = target.search(/[*?[]/);
    const base = glob >= 0 ? target.slice(0, Math.max(0, target.lastIndexOf("/", glob))) || (target.startsWith("/") ? "/" : ".") : target;
    const real = resolveWord(base);
    if (real === null) return target;
    if (real === "/" || real === resolve(home) || !inside(project, real) || real === project) return target;
  }
  return null;
}

/** The fixed deny rule a command line falls under, or null. `resolveWord`: a word as a real path (null when only the shell knows it). */
export function deniedCommand(line: string, parsed: ParsedLine, input: { fixed: FixedDeny; project: string; resolveWord: (word: string, cwd: string) => string | null; cwd: string }): { rule: string; reason: string } | null {
  const lower = line.toLowerCase();
  if (/:\s*\(\s*\)\s*\{/.test(line)) return { rule: "deny:fork-bomb", reason: "컴퓨터를 멈추게 하는 명령" };
  for (const needle of input.fixed.needles) if (needle.text && line.includes(needle.text)) return { rule: needle.rule, reason: needle.reason };
  for (const port of input.fixed.gatewayPorts) {
    // ANY host on one of the gateway's own ports (finding 4): names are not resolved, so no name is trusted with them.
    if (new RegExp(`[a-z0-9\\]._-]\\s*:\\s*0*${port}(?![0-9])`, "i").test(lower)) return { rule: "deny:gateway", reason: "Workbench 게이트웨이의 포트" };
  }
  // Sensitive names as written (`$HOME/.ssh/id_ed25519` is not a path the broker can resolve, but it names one).
  for (const [pattern, rule, reason] of SENSITIVE_TEXT) if (pattern.test(line)) return { rule, reason };
  if (!parsed.ok) return null;
  let cwd = input.cwd;
  for (const command of parsed.commands) {
    const chain = programChain(command);
    for (const row of COMMAND_DENY) if (row.test(chain)) return { rule: row.rule, reason: row.reason };
    const git = gitDenied(command, chain, (word) => input.resolveWord(word, cwd), input.project);
    if (git) return { rule: "deny:git", reason: git };
    const removal = recursiveRemoval(command, (word) => input.resolveWord(word, cwd), input.project, input.fixed.home);
    if (removal !== null) return { rule: "deny:remove-outside", reason: `프로젝트 밖(또는 프로젝트 폴더 전체)을 지우는 명령: ${removal}` };
    // Every argument as a path (a bare word may be a link in the folder: `cat notes`), every redirection target, and
    // what a fetching program would write: no credential place, no gateway folder, no start place.
    // A fetch program's output files in every spelling (`-o f`, `-of`, `--output=f`), covered program or not.
    const fetchWrites = isFetchProgram(chain.programs.at(-1) ?? "") ? namedOutputs(chain.words) : [];
    const writes = new Set([...command.redirects.filter((entry) => entry.op.includes(">")).map((entry) => entry.target), ...fetchWrites]);
    const paths = [...command.words.slice(1).flatMap((word) => pathWords(word)), ...command.redirects.map((entry) => entry.target), ...fetchWrites];
    for (const word of paths) {
      const real = input.resolveWord(word, cwd);
      if (real === null) continue;
      const write = writes.has(word);
      const hit = deniedPath(real, write ? "write" : "read", input.fixed, input.project);
      if (hit && (hit.rule !== "deny:engine-config" || write)) return hit;
    }
    // `cd <dir>` moves the rest of the line.
    if (chain.programs.at(-1) === "cd" && chain.words[1]) cwd = input.resolveWord(chain.words[1], cwd) ?? cwd;
  }
  return null;
}

/** Text that names a credential place however the shell would spell it. */
const SENSITIVE_TEXT: [RegExp, string, string][] = [
  [/(^|[\s"'=:/])\.ssh(\/|\b)/, "deny:credentials", "SSH 열쇠"],
  [/\bid_(rsa|ed25519|ecdsa|dsa)\b/, "deny:credentials", "SSH 열쇠"],
  [/(^|[\s"'=:/])\.gnupg\b/, "deny:credentials", "GPG 열쇠"],
  [/\bkeyrings\b/, "deny:credentials", "OS 키링"],
  [/(^|[\s"'=:/])\.(netrc|git-credentials|password-store|pypirc)\b/, "deny:credentials", "로그인 정보"],
  [/\.credentials\.json\b/, "deny:engine-sign-in", "AI 엔진의 로그인 파일"],
  [/\.claude\.json\b/, "deny:engine-sign-in", "AI 엔진의 로그인 파일"],
  [/\.codex\/auth\.json\b/, "deny:engine-sign-in", "AI 엔진의 로그인 파일"],
  [new RegExp(GEMINI_SIGN_IN.map((name) => `\\b${name.replace(".", "\\.")}\\b`).join("|")), "deny:engine-sign-in", "AI 엔진의 로그인 파일"],
  [/\bhost-auth\b/, "deny:gateway", "Workbench 게이트웨이의 열쇠"],
];

/**
 * The parts of a word that may be a path (security review finding 5: every argument, not only path-looking ones — a bare
 * word may be a link in the folder): the word unless it is an option or an address, what follows `=` in `of=/x` /
 * `--file=/x`, what follows `@` (`-d@file`), and the path of a `file:` address.
 */
function pathWords(word: string): string[] {
  const out: string[] = [];
  const file = /^file:\/\/(?:localhost)?(\/[^?#]*)/i.exec(word);
  if (file) { try { out.push(decodeURIComponent(file[1]!)); } catch { out.push(file[1]!); } return out; }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(word)) return out;
  if (!word.startsWith("-") && word) out.push(word);
  const eq = word.indexOf("=");
  if (eq > 0 && word.slice(eq + 1)) out.push(word.slice(eq + 1));
  const at = word.indexOf("@");
  if (at >= 0 && word.slice(at + 1) && !word.slice(at + 1).includes("@")) out.push(word.slice(at + 1));
  return out;
}

/** git's global options and subcommand forms that take their code or their repository from somewhere else (finding 1). */
const GIT_GLOBAL_DENIED = /^(-c|--config-env(=.*)?|--git-dir(=.*)?|--work-tree(=.*)?|--exec-path(=.*)?|--super-prefix(=.*)?)$/;

/**
 * Why a git command (or a command run with a `GIT_*` variable) is refused, or null: a `GIT_*=` assignment anywhere in
 * the command; `git -c`, `--config-env`, `--git-dir`, `--work-tree`, `--exec-path`; `git -C <dir>` outside the project;
 * `--template`, `--config`/`-c` given to clone/init/submodule, `--upload-pack` / `--receive-pack` / `--exec` / `clone -u`;
 * `git config` that sets anything; commands that run a command line they are given (`rebase -x/--exec`, `bisect run`,
 * `submodule foreach`, `filter-branch`, `difftool -x/--extcmd`, `-c` alias forms).
 */
function gitDenied(command: SimpleCommand, chain: { programs: string[]; words: string[] }, resolveWord: (word: string) => string | null, project: string): string | null {
  if (command.words.some((word) => /^GIT_[A-Za-z0-9_]*=/.test(word))) return "GIT_ 환경 변수를 붙인 명령";
  if (chain.programs.at(-1) !== "git") return null;
  const words = chain.words.slice(1);
  let at = 0;
  for (; at < words.length && words[at]!.startsWith("-"); at += 1) {
    const option = words[at]!;
    if (GIT_GLOBAL_DENIED.test(option)) return `git ${option.split("=")[0]}`;
    if (option === "-C") {
      const dir = words[at + 1];
      const real = dir === undefined ? null : resolveWord(dir);
      if (real === null || !inside(project, real)) return "프로젝트 밖을 가리키는 git -C";
      at += 1;
    }
  }
  const sub = words[at] ?? "";
  const rest = words.slice(at + 1);
  if (rest.some((word) => /^--(template|upload-pack|receive-pack|exec)(=|$)/.test(word))) return `git ${sub} ${rest.find((word) => /^--(template|upload-pack|receive-pack|exec)/.test(word))!.split("=")[0]}`;
  if (/^(clone|init|submodule|fetch|pull|ls-remote|archive)$/.test(sub) && rest.some((word) => word === "-c" || word === "-u" || /^--config(=|$)/.test(word))) return `git ${sub}의 설정·실행 옵션`;
  if (sub === "config") {
    const reads = rest.some((word) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(word));
    const options = rest.filter((word) => word.startsWith("-"));
    if (!reads || !options.every((word) => /^(--get|--get-all|--get-regexp|--list|-l|--show-origin|--show-scope|--name-only|--null|-z|--local|--global|--system|--worktree|--includes|--no-includes)$/.test(word))) return "git 설정을 바꾸는 명령";
  }
  if ((sub === "rebase" && rest.some((word) => /^(-x|--exec)(=|$)/.test(word) || /^-[a-zA-Z]*x/.test(word))) || (sub === "bisect" && rest[0] === "run") || (sub === "submodule" && rest.includes("foreach"))
    || sub === "filter-branch" || (sub === "difftool" && rest.some((word) => /^(-x|--extcmd)(=|$)/.test(word))) || (sub === "mergetool" && rest.some((word) => /^--tool(=|$)/.test(word) || word === "-t"))) return `명령을 실행하는 git ${sub}`;
  return null;
}

/** Commands that reach another machine as a shell or a raw connection: no grant covers them in 0.5.7. */
export const REMOTE_PROGRAMS = new Set(["ssh", "mosh", "nc", "ncat", "netcat", "socat", "telnet", "rsh", "rlogin", "ftp", "lftp", "sftp", "tftp", "smbclient"]);

/** Programs that fetch from the network by address (the grant's `network` rule applies to them). */
export const FETCH_PROGRAMS = new Set(["curl", "wget", "http", "https", "xh", "aria2c", "httpie"]);

// ── outside effects ─────────────────────────────────────────────────────────────────────────────────

const MESSAGING_HOSTS = /(^|\.)(hooks\.slack\.com|slack\.com|api\.telegram\.org|discord(app)?\.com|graph\.microsoft\.com|api\.line\.me|kapi\.kakao\.com|api\.twilio\.com|api\.pushover\.net|ntfy\.sh)(:\d+)?$/i;

/** URL hosts named in a command's words. */
export function urlHosts(words: string[]): string[] {
  const hosts: string[] = [];
  for (const word of words) {
    const at = word.search(/[a-z][a-z0-9+.-]*:\/\//i);
    if (at < 0) continue;
    try { hosts.push(new URL(word.slice(at)).host.toLowerCase()); } catch { hosts.push("?"); }
  }
  return hosts;
}

/**
 * 0.5.8 53b, review F3: global options that take a value BEFORE the sub-command (`git -C . push`, `gh -R o/r issue
 * create`, `npm --tag beta publish`). Their values are not sub-commands; every other word starting with `-` is an option
 * on its own, as before.
 */
const VALUED_OPTIONS: Record<string, Set<string>> = {
  git: new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--exec-path"]),
  gh: new Set(["-R", "--repo"]),
  npm: new Set(["--registry", "--tag", "--prefix", "--access", "--otp", "--userconfig", "--cache", "-C", "--workspace", "-w"]),
  pnpm: new Set(["--registry", "--tag", "--prefix", "--access", "--otp", "--filter", "-F", "-C", "--dir"]),
  yarn: new Set(["--registry", "--tag", "--cwd", "--access", "--otp"]),
  bun: new Set(["--registry", "--tag", "--cwd", "--access"]),
};
function subcommands(program: string, args: readonly string[]): string[] {
  const valued = VALUED_OPTIONS[program];
  const out: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]!;
    if (word.startsWith("-")) { if (valued?.has(word)) index += 1; continue; }
    out.push(word);
  }
  return out;
}

/** The outside effect of one simple command, by the table below, or null. */
function commandEffect(command: SimpleCommand): OutsideEffect | null {
  const { programs, words } = programChain(command);
  const program = programs.at(-1) ?? "";
  const args = words.slice(1);
  const sub = subcommands(program, args);
  if (["sendmail", "mail", "mailx", "mutt", "neomutt", "msmtp", "swaks", "s-nail", "ssmtp", "mpack"].includes(program)) return "send_email";
  if (program === "git" && sub[0] === "send-email") return "send_email";
  if (program === "workbench-remote") return "send_message";
  if (program === "git" && sub[0] === "push") return args.some((word) => word === "--delete" || word === "-d") || sub.slice(1).some((word) => word.startsWith(":")) ? "delete_outside" : "publish";
  if (program === "gh") {
    const [group, action] = sub;
    if (/^(delete|remove|archive|close)$/.test(action ?? "") || (group === "api" && args.some((word, index) => /^(-X|--method)$/.test(args[index - 1] ?? "") && /^delete$/i.test(word)))) return "delete_outside";
    if (group === "api") return args.some((word, index) => /^(-f|-F|--field|--raw-field|--input)$/.test(word) || (/^(-X|--method)$/.test(args[index - 1] ?? "") && !/^get$/i.test(word))) ? "publish" : null;
    if (/^(create|comment|merge|review|edit|upload|run|publish|ready|reopen|transfer|fork|sync|set|enable|disable|cancel|rerun|deploy|lock|pin)$/.test(action ?? "") || group === "gist" && action !== "view" && action !== "list") return "publish";
    return null;
  }
  if (/^(npm|pnpm|yarn|bun)$/.test(program) && /^(publish|unpublish|deprecate|dist-tag|owner|access)$/.test(sub[0] ?? "")) return sub[0] === "unpublish" ? "delete_outside" : "publish";
  if ((program === "cargo" && sub[0] === "publish") || (program === "twine" && sub[0] === "upload") || (program === "gem" && sub[0] === "push") || (/^(docker|podman)$/.test(program) && sub[0] === "push")) return "publish";
  if (/^(vercel|netlify|firebase|wrangler|fly|flyctl|heroku|surge|gsutil|rclone|aws|az|gcloud|s3cmd)$/.test(program)) {
    if (/^(rm|rb|delete|purge|rmdir|destroy|remove)$/.test(sub[0] ?? "") || sub.some((word) => /^(rm|rb|delete|purge|destroy)$/.test(word))) return "delete_outside";
    if (program === "vercel" || program === "surge" || sub.some((word) => /^(deploy|publish|cp|sync|copy|move|mv|upload|push|release|apps)$/.test(word))) return "publish";
    return null;
  }
  if (/^(scp|rsync|sftp|ftp|lftp|tftp)$/.test(program) && args.some((word) => /^[^/\s]*[^/\s:]:/.test(word) && !/^[a-z]:\\/i.test(word))) return "publish";
  if (FETCH_PROGRAMS.has(program)) {
    const method = (() => {
      for (let index = 0; index < args.length; index += 1) {
        const word = args[index]!;
        // review F3: also a short cluster ending in X (`-sX POST`) or holding it (`-sXPOST`, `-XPOST`).
        const value = /^(-X|--request|--method)$/.test(word) || /^-[a-zA-WYZ]+X$/.test(word) ? args[index + 1]
          : /^(--request|--method)=(.+)$/.exec(word)?.[2] ?? /^-[a-zA-WYZ]*X(.+)$/.exec(word)?.[1];
        if (value) return value.toUpperCase();
      }
      if (/^(http|https|xh|httpie)$/.test(program) && /^(POST|PUT|PATCH|DELETE)$/i.test(sub[0] ?? "")) return sub[0]!.toUpperCase();
      return null;
    })();
    if (method === "DELETE") return "delete_outside";
    const sends = (method !== null && method !== "GET" && method !== "HEAD" && method !== "OPTIONS")
      || args.some((word) => /^(--data.*|--form.*|--upload-file|--json|--post-data.*|--post-file.*|--body-data.*|--body-file.*)(=.*)?$/.test(word))
      // curl: a short cluster carrying d (data), F (form) or T (upload) anywhere sends a body (`-sd@x`, `-dx=1`, `-Fa=@b`).
      || (program === "curl" && args.some((word) => /^-[a-zA-Z]*[dFT]/.test(word) && !word.startsWith("--")))
      // httpie items that send: `a=b`, `a:=1` (a body); `a==b` is a query item and sends nothing.
      || (/^(http|https|xh|httpie)$/.test(program) && args.some((word) => /^[^-=/:]+:?=(?!=)/.test(word)));
    if (!sends) return null;
    return urlHosts(args).some((host) => MESSAGING_HOSTS.test(host)) ? "send_message" : "publish";
  }
  return null;
}

/** The outside effect of a command line (the first found), or null. Opaque lines are judged by what can be read. */
export function effectOfCommand(parsed: ParsedLine): OutsideEffect | null {
  if (!parsed.ok) return null;
  for (const command of parsed.commands) {
    const effect = commandEffect(command);
    if (effect) return effect;
  }
  return null;
}

/** Tool-name patterns, read in this order; a name is `server/tool` (MCP) with `-` and `.` read as `_`. */
export const TOOL_EFFECTS: [OutsideEffect, RegExp][] = [
  ["purchase", /(purchase|buy|checkout|place_?order|create_?order|payment|pay_|_pay\b|charge|subscribe|transfer_?funds|book_?(flight|hotel|ticket))/],
  ["send_email", /(send|reply|forward|draft_and_send)_?(e?mail|gmail|mail_?message)|gmail.*(send|reply|forward)|mail.*send|send.*mail|smtp|mail.*deliver/],
  ["send_message", /(send|post|reply)_?(message|msg|chat|dm|text|sms|notification|reaction)|chat_?postmessage|(slack|telegram|discord|teams|kakao|line|whatsapp|signal|sms|twilio|matrix|messenger).*(send|post|reply|notify)|notify_|add_?message|messages?_send|(^|[/_])send($|_)|deliver/],
  ["delete_outside", /(delete|remove|trash|destroy|purge|archive|unpublish|revoke|drop_?(table|database))/],
  ["publish", /(publish|deploy|release|create_?(issue|pull|pr|post|page|comment|tweet|gist|repo|repository|file|event|calendar)|post_?(tweet|status|comment|update)|update_?(issue|pull|page|file|event)|merge|upload|push|tweet|comment_on|add_?comment|share_|invite|write_|edit_|update_|create_|insert_|append_)/],
];

/** The outside effect of a tool by its name (`server/tool`), or null. Unknown names are not called safe here: the grant must list them. */
export function effectOfTool(name: string): OutsideEffect | null {
  const normalised = name.toLowerCase().replace(/[-.\s]/g, "_");
  for (const [effect, pattern] of TOOL_EFFECTS) if (pattern.test(normalised)) return effect;
  return null;
}
