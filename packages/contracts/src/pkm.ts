// Notion-like organisation with an Obsidian vault mirror (design 워크스테이션-다음설계 §4).
// The vault is read only for Workbench: it is scanned and drawn, never written.

import type { DocFormat, Provider, SessionStatus } from "./index.ts";

/** A colour per app theme, as the vault's Notebook Navigator and the user's border add-on give it. */
export type ThemedColor = { light: string | null; dark: string | null };

/** A gradient border (border add-on): start → end, with dark-theme colours when set. */
export type BorderStyle = { start: ThemedColor; end: ThemedColor; radius: number | null };

/** One folder of the vault mirror; `path` is relative to the vault ("" is the vault itself). */
export type VaultFolder = {
  path: string;
  name: string;
  /** Notes directly inside. */
  own: number;
  /** Notes in the folders below (not counting `own`). */
  below: number;
  color: ThemedColor;
  background: ThemedColor;
  /** An icon name the UI knows (mapped from Notebook Navigator's icon ids), or null. */
  icon: string | null;
  /** Pinned notes (Notebook Navigator) inside this folder. */
  pinned: number;
  children: VaultFolder[];
};

/** Group and folder borders as the border add-on draws them, already resolved per theme. */
export type VaultBorders = {
  groups: { id: string; name: string; folders: string[]; style: BorderStyle }[];
  folders: Record<string, BorderStyle>;
  showGroups: boolean;
  showFolders: boolean;
  suppressNested: boolean;
};

/**
 * What engines may write in the attached vault (0.6.4, the owner 2026-12-16): nothing; new files and folders only
 * (the default — a note asked for can be put there, a note that is there is never changed, moved or removed); or anything.
 */
export type VaultWrite = "none" | "add" | "all";
export const VAULT_WRITES: VaultWrite[] = ["none", "add", "all"];
export const VAULT_WRITE_LABEL: Record<VaultWrite, string> = { none: "읽기만", add: "새 파일만", all: "모두" };
export const VAULT_WRITE_HINT: Record<VaultWrite, string> = {
  none: "AI는 볼트를 읽기만 합니다. 볼트에 넣어 달라는 요청은 거절됩니다.",
  add: "AI가 볼트에 새 파일과 폴더를 넣을 수 있습니다. 이미 있는 노트는 고치거나 옮기거나 지우지 못합니다.",
  all: "AI가 볼트의 노트를 고치고 지울 수도 있습니다. Workbench는 볼트를 지키지 않습니다.",
};
export const DEFAULT_VAULT_WRITE: VaultWrite = "add";
/**
 * Said with a refusal, so that being stopped is never a dead end (owner, 2026-12-16: "급할때 쓰기가 안되니까 … 보호
 * 해제도 할수있게"): where the person lifts the protection. The engine passes it on; only the person can change it.
 */
export const VAULT_UNLOCK: Record<Exclude<VaultWrite, "all">, string> = {
  none: "넣게 하려면 사람이 볼트 창의 「AI가 볼트에 쓰기」를 「새 파일만」이나 「모두」로 바꾸면 됩니다.",
  add: "있는 노트까지 고치게 하려면 사람이 볼트 창의 「AI가 볼트에 쓰기」를 「모두」로 바꾸면 됩니다.",
};
export const isVaultWrite = (value: unknown): value is VaultWrite => value === "none" || value === "add" || value === "all";

export type VaultStatus = {
  /** The attached vault folder, or null. */
  path: string | null;
  /** What engines may write there (absent from a gateway before 0.6.4, which let them write nothing). */
  write?: VaultWrite;
  name: string | null;
  /** Why the vault cannot be shown (missing folder…), or null. */
  problem: string | null;
  /** A vault folder found on this computer, offered when none is attached. */
  suggested: string | null;
  notes: number;
  folders: number;
  /** Notebook Navigator settings were read (colours, icons, pins, hidden folders). */
  navigator: boolean;
  /** The border add-on's settings were read. */
  borders: boolean;
  /** Bumped on every change seen in the vault. */
  version: number;
  scannedAt: number | null;
};

export type VaultTree = {
  status: VaultStatus;
  root: VaultFolder | null;
  borders: VaultBorders | null;
  /** Notes pinned in Notebook Navigator (vault-relative paths), and its shortcuts. */
  pinned: { path: string; title: string }[];
  shortcuts: { path: string; title: string; kind: "note" | "folder" }[];
  /** Tag colours from Notebook Navigator (lower-case tag → colour). */
  tagColors: Record<string, string>;
};

/** One card of a card list (Notebook Navigator style): a vault note, a page, a session or a work. */
export type PkmCard = {
  kind: "note" | "page" | "session" | "work";
  /** Note: vault-relative path; page: artifact id; session / work: their id. */
  id: string;
  title: string;
  /** The first lines after the front matter (notes, pages) or the latest reply (sessions, works). */
  excerpt: string;
  tags: string[];
  date: number | null;
  /** created: the note's "date created"; modified: the file's time; activity: the last reply or change. */
  dateKind: "created" | "modified" | "activity";
  /** The first picture: a vault image (vault-relative path), an image next to a page, or a web address. */
  thumb: { vault: string } | { page: string; src: string } | { project: string; src: string } | { url: string } | null;
  /** Pinned in Notebook Navigator (notes) or in the sidebar (works, sessions). */
  pinned: boolean;
  /** The DIKM stage written in the note (`DIKM_단계:`), when there is one. */
  stage: string | null;
  provider?: Provider;
  status?: SessionStatus;
  format?: DocFormat;
  workId?: string;
  /** Sessions given this note (notes, "붙인 세션"); sessions of the work (works). */
  sessions?: number;
  /** Sessions whose engine read this note by itself (notes, "엔진이 읽음"). */
  engineReads?: number;
  /** Where it is, for the line under the title (a note's folder, a session's work). */
  where?: string;
};

export type CardList = {
  title: string;
  crumbs: string[];
  cards: PkmCard[];
  /** Cards that matched before the list was cut short. */
  total: number;
  /** Vault folders: notes of subfolders are included. */
  descendants?: boolean;
  /** A saved view grouped by something other than the date: its groups in order ("값 없음" last). */
  groups?: { label: string; ids: string[] }[];
  /** A saved view's query that could not be read. */
  problems?: string[];
};

// ── saved views (virtual folders) ───────────────────────────────────────────────────────────

/** A saved query shown as a virtual folder under "보기". No model is ever asked. */
export type PkmView = {
  id: string;
  name: string;
  /** e.g. `#AI_교육 ."DIKM_단계:"="🔵 I" @last7d`, `engine:codex status:running`. */
  query: string;
  /** "date" (default), "engine", "status", "kind", or a front matter key such as `DIKM_단계:`. */
  groupBy: string | null;
};

export type ViewTerm = { not: boolean } & (
  | { kind: "tag"; tag: string }
  /** value null: the key has a value; "": it has none ("값 없음"). */
  | { kind: "prop"; key: string; value: string | null }
  | { kind: "date"; spec: "today" | "yesterday" | "thisweek" | "thismonth" | `last${number}d` }
  | { kind: "engine"; engine: import("./index.ts").Provider }
  | { kind: "status"; status: "running" | "idle" | "error" | "approval" | "unseen" }
  | { kind: "type"; type: PkmCard["kind"] }
  | { kind: "text"; text: string }
);

const STATUS_WORDS: Record<string, Extract<ViewTerm, { kind: "status" }>["status"]> = {
  running: "running", active: "running", 진행: "running", idle: "idle", 대기: "idle", error: "error", 오류: "error",
  approval: "approval", attention: "approval", 확인: "approval", unseen: "unseen", new: "unseen", 새답: "unseen",
};
const TYPE_WORDS: Record<string, PkmCard["kind"]> = { note: "note", 노트: "note", page: "page", 페이지: "page", session: "session", 세션: "session", work: "work", 작업: "work" };

/** Words of a query: spaces split, double quotes keep spaces (also inside `."key"="value"`). */
function words(query: string) {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (const character of query) {
    if (character === '"') quoted = !quoted;
    if (!quoted && /\s/.test(character)) {
      if (current) out.push(current);
      current = "";
    } else current += character;
  }
  if (current) out.push(current);
  return out;
}

const unquoteWord = (text: string) => (text.length >= 2 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1).replace(/\\"/g, '"') : text);

/**
 * Read a view query (Notebook Navigator's syntax plus `engine:` and `status:`): `#tag`,
 * `."key"="value"` (or `."key"` = has a value, `."key"=""` = has none), `@today` `@yesterday`
 * `@thisweek` `@thismonth` `@last7d`, `engine:codex`, `status:running|idle|error|approval|unseen`,
 * `kind:note|page|session|work`; other words match titles. `-` in front negates.
 */
export function parseViewQuery(query: string): { terms: ViewTerm[]; problems: string[] } {
  const terms: ViewTerm[] = [];
  const problems: string[] = [];
  for (const raw of words(query)) {
    const not = raw.length > 1 && raw.startsWith("-");
    const word = not ? raw.slice(1) : raw;
    if (word.startsWith("#") && word.length > 1) terms.push({ not, kind: "tag", tag: word.slice(1) });
    else if (word.startsWith(".") && word.length > 1) {
      const match = /^\.("(?:[^"\\]|\\.)*"|[^=]+)(?:=("(?:[^"\\]|\\.)*"|.*))?$/.exec(word);
      if (!match) problems.push(word);
      else terms.push({ not, kind: "prop", key: unquoteWord(match[1]!), value: match[2] === undefined ? null : unquoteWord(match[2]) });
    } else if (word.startsWith("@")) {
      const spec = word.slice(1).toLowerCase();
      if (spec === "today" || spec === "yesterday" || spec === "thisweek" || spec === "thismonth" || /^last\d{1,4}d$/.test(spec)) terms.push({ not, kind: "date", spec: spec as Extract<ViewTerm, { kind: "date" }>["spec"] });
      else problems.push(word);
    } else if (/^engine:/i.test(word)) {
      const engine = word.slice(7).toLowerCase();
      if (engine === "claude" || engine === "codex" || engine === "gemini") terms.push({ not, kind: "engine", engine });
      else problems.push(word);
    } else if (/^status:/i.test(word)) {
      const status = STATUS_WORDS[word.slice(7).toLowerCase()];
      if (status) terms.push({ not, kind: "status", status });
      else problems.push(word);
    } else if (/^kind:/i.test(word)) {
      const type = TYPE_WORDS[word.slice(5).toLowerCase()];
      if (type) terms.push({ not, kind: "type", type });
      else problems.push(word);
    } else terms.push({ not, kind: "text", text: unquoteWord(word) });
  }
  return { terms, problems };
}

/** The time range of a date term (`[from, to)`, local days; weeks start on Monday). */
export function dateRange(spec: Extract<ViewTerm, { kind: "date" }>["spec"], now = Date.now()): [number, number] {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const today = day.getTime();
  if (spec === "today") return [today, Infinity];
  if (spec === "yesterday") return [today - 86_400_000, today];
  if (spec === "thisweek") return [today - ((day.getDay() + 6) % 7) * 86_400_000, Infinity];
  if (spec === "thismonth") return [new Date(day.getFullYear(), day.getMonth(), 1).getTime(), Infinity];
  return [now - Number(spec.slice(4, -1)) * 86_400_000, Infinity];
}

// ── rules (조건 → 배치) ─────────────────────────────────────────────────────────────────────

/**
 * One ordered rule for new works; the first that matches places the work. Conditions left empty
 * match anything. `then.folder` is an app folder path ("강의/2026"); `{disk}` means the name of the
 * folder the work's folder sits in ("디스크 위치대로"). `then.stage` fills a project's stage while it
 * has none (never replaces one the person chose).
 */
export type PkmRule = {
  id: string;
  name: string;
  enabled: boolean;
  when: { cwdPrefix: string | null; engine: "claude" | "codex" | null; format: DocFormat | null };
  then: { folder: string | null; tag: string | null; pin: boolean; stage?: string | null };
};

export const DISK_FOLDER = "{disk}";

/** Where a rule put a work (shown on its row: "이 규칙으로 여기 있음"). */
export type RulePlacement = { ruleId: string; ruleName: string; at: number };

/** One line of "미리보기": what a rule would do to a work. */
export type RuleChange = {
  workId: string;
  title: string;
  ruleId: string;
  ruleName: string;
  /** Folder paths, null = "분류 없음". */
  from: string | null;
  to: string | null;
  tag: string | null;
  pin: boolean;
  /** The stage the rule fills (the project has none yet). */
  stage?: string | null;
  /** Ticked at first: works not filed yet. */
  suggested: boolean;
};

/** A vault note opened read-only. */
export type VaultNote = {
  path: string;
  absolutePath: string;
  title: string;
  /** The text after the front matter. */
  body: string;
  /** Front matter keys exactly as spelled, with their values. */
  properties: [string, string[] | null][];
  tags: string[];
  date: number | null;
  /** `[[link]]` targets → vault paths (null when no such note). */
  links: Record<string, string | null>;
  /** `![[embed]]` and `![](path)` images → vault-relative image paths (null when missing). */
  embeds: Record<string, string | null>;
  /** Sessions this note was given to ("붙인 세션"). */
  sessions: number;
  /** Sessions whose engine read this note by itself ("엔진이 읽음"). */
  engineReads?: number;
};

/** A vault note the engines of a project read by themselves (project page, "엔진이 읽은 노트"). */
export type EngineReadNote = { path: string; title: string; sessions: number };

/**
 * A page template: app-wide (gateway data folder), of one work (`.workbench/templates/`) or of the
 * vault (`90. Settings/91. Templates/`, read only). Copied into the work folder as a new page.
 */
export type PageTemplate = {
  /** `<source>:<file name>` */
  id: string;
  source: "global" | "work" | "vault";
  name: string;
  /** Keys followed by a list of options (and `DIKM_단계:`): asked in the picker, empty by default. */
  choices: { key: string; options: string[] }[];
  /** Templater commands (`<% %>`) in it: kept as text, never run. */
  templater: boolean;
};

/** What the UI shows of the PKM layer; fetched again when a `pkm.changed` event arrives. */
export type PkmState = {
  vault: VaultStatus;
  views: (PkmView & { count: number })[];
  rules: PkmRule[];
  placements: Record<string, RulePlacement>;
  /** Vault notes pinned to each work (vault-relative paths): in its sessions' context card. */
  pins: Record<string, string[]>;
};

/** Gateway scopes a `pkm.changed` event names. */
export type PkmScope = "vault" | "views" | "rules" | "pins";
