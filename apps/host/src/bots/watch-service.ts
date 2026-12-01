import { lstatSync, readdirSync, realpathSync, statSync, watch as fsWatch, type FSWatcher } from "node:fs";
import { basename, join, relative, sep, isAbsolute } from "node:path";
import type { FolderWatchState } from "@workbench/contracts";
import { byteBudget, hashOpened, MAX_FILE_BYTES, type ByteBudget } from "./file-hash.ts";
import type { LimitStore } from "./limit-store.ts";

// 폴더 지켜보기 (0.5.7 F3, plan § 5 F3): a new or changed regular file in a watched folder wakes the standing mission ONCE
// per (real path, content hash); a team step waiting on a folder of its project (`workbench-team wait --folder`) is told
// the file appeared (`runs.fileAppeared`). The gateway decides everything here by rule; no model is called.
//
// Mechanism: the vault mirror's (vault.ts `syncWatchers`): one `fs.watch` per folder (Linux has no cheap recursive watch),
// not persistent, an event only schedules a look at THAT folder (debounced); the look decides. Bounded: the folder and
// its subfolders down to WATCH_DEPTH, at most MAX_WATCHES watches in all; a rescan every RESCAN_MS catches what an event
// missed and brings back a folder that came back.
//
// A file counts when: a regular file (links are not followed), not a temporary / hidden name (`.~lock…`, `~$…`, `.swp`,
// dotfiles, `.part`, `.crdownload`, `~` backups), its size and time unchanged for SETTLE_MS (still being written → later),
// its real path inside the watched folder's real path, not on the deny list (the same place rule as the missions' folders
// and the cases' sources), hashed off the main loop within the byte budgets (file-hash.ts). Then (mission, real path,
// hash) is looked up in `watch_seen`: seen → nothing (a restart, a rename back, a touch without change); new → remembered
// and collected. Files that come together are ONE wake naming them (bounded), after BURST_MS of quiet; the wake goes
// through the mission's limits (missions.ts `folderWake`). The first look at a folder for a mission is its baseline:
// what is already there is remembered without waking.

export const WATCH_DEPTH = 2;
export const MAX_WATCHES = 256;
export const SETTLE_MS = 3_000;
export const BURST_MS = 2_000;
export const RESCAN_MS = 60_000;
/** Bytes hashed per look at one folder, and per file. */
export const LOOK_BYTES = 512 * 1024 * 1024;
const ENTRIES_PER_FOLDER = 5_000;
const BASELINE = "folder-baseline";

/** Names that are an editor's or a download's temporary file, or hidden. */
export function temporaryName(name: string): boolean {
  return name.startsWith(".") || name.startsWith("~$") || name.startsWith("#") || name.endsWith("~") || /\.(swp|swx|swo|tmp|temp|part|crdownload|download|partial|lock)$/i.test(name);
}

const within = (root: string, path: string) => { const rel = relative(root, path); return rel === "" || (!!rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)); };

export type WatchDeps = {
  store: LimitStore;
  /** The active missions that wake on a folder, with their folders. */
  missions: () => { missionId: string; folders: string[] }[];
  /** ONE wake of the mission naming these files (missions.ts `folderWake`). */
  wake: (missionId: string, files: string[]) => Promise<unknown>;
  /** A line in the mission's conversation (the folder went away / came back), updated not repeated. */
  notice?: (missionId: string, id: string, text: string) => void;
  /** Folders (absolute) team steps wait on, and the hook told a file appeared there (run-service.ts `fileAppeared`). */
  teamFolders?: () => string[];
  fileAppeared?: (absPath: string) => Promise<unknown>;
  /** Why a path may not be watched (the deny list), or null. */
  placeProblem?: (path: string) => string | null;
  now?: () => number;
  settleMs?: number;
  burstMs?: number;
  /** 0: no rescan timer (tests call `sync()` / `look()`). */
  rescanMs?: number;
  watch?: typeof fsWatch;
};

type Seen = { size: number; mtimeMs: number; since: number };
type Folder = { path: string; real: string | null; watchers: Map<string, FSWatcher>; state: FolderWatchState["state"]; line: string | null; since: number | null;
  /** Files as last looked at (path → size, time, since when unchanged). */ files: Map<string, Seen>; owners: Set<string>; team: boolean };

export class FolderWatcher {
  private readonly deps: WatchDeps;
  private readonly folders = new Map<string, Folder>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly bursts = new Map<string, { files: Set<string>; timer: ReturnType<typeof setTimeout> | null }>();
  private readonly ticker: ReturnType<typeof setInterval> | null;
  private watches = 0;
  private closed = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(deps: WatchDeps) {
    this.deps = deps;
    const every = deps.rescanMs ?? RESCAN_MS;
    this.ticker = every > 0 ? setInterval(() => { void this.sync(); }, every) : null;
    this.ticker?.unref?.();
  }

  private now() { return this.deps.now?.() ?? Date.now(); }
  private settle() { return this.deps.settleMs ?? SETTLE_MS; }

  /** The watch state of each folder of a mission (read field). */
  states(missionId: string): FolderWatchState[] {
    const out: FolderWatchState[] = [];
    for (const entry of this.deps.missions().filter((item) => item.missionId === missionId)) for (const path of entry.folders) {
      const folder = this.folders.get(path);
      out.push({ path, state: folder?.state ?? "off", line: folder?.line ?? null, since: folder?.since ?? null, seen: folder?.real ? Math.max(0, this.deps.store.seenCount(missionId, folder.real) - 1) : 0 });
    }
    return out;
  }

  /** Watch what the missions and the waiting team steps name now; stop what they no longer name; look at every folder. */
  sync(): Promise<void> {
    if (this.closed) return Promise.resolve();
    const run = this.chain.then(async () => {
      const wanted = new Map<string, { owners: Set<string>; team: boolean }>();
      for (const entry of this.deps.missions()) for (const path of entry.folders) {
        const slot = wanted.get(path) ?? { owners: new Set<string>(), team: false };
        slot.owners.add(entry.missionId);
        wanted.set(path, slot);
      }
      for (const path of this.deps.teamFolders?.() ?? []) {
        const slot = wanted.get(path) ?? { owners: new Set<string>(), team: false };
        slot.team = true;
        wanted.set(path, slot);
      }
      for (const [path, folder] of this.folders) {
        // No team step waits on it any more: its team baseline is forgotten (a later wait starts from what is there then).
        if (folder.team && !wanted.get(path)?.team) this.deps.store.forget(`team:${path}`);
        if (!wanted.has(path)) { this.unwatch(folder); this.folders.delete(path); }
      }
      for (const [path, slot] of wanted) {
        let folder = this.folders.get(path);
        if (!folder) { folder = { path, real: null, watchers: new Map(), state: "off", line: null, since: null, files: new Map(), owners: slot.owners, team: slot.team }; this.folders.set(path, folder); }
        folder.owners = slot.owners;
        folder.team = slot.team;
        this.arm(folder);
        await this.look(folder);
      }
    }).catch(() => undefined);
    this.chain = run;
    return run;
  }

  private unwatch(folder: Folder) {
    for (const watcher of folder.watchers.values()) { try { watcher.close(); } catch { /* gone */ } this.watches -= 1; }
    folder.watchers.clear();
  }

  private setState(folder: Folder, state: FolderWatchState["state"], line: string | null) {
    if (folder.state === state && folder.line === line) return;
    const was = folder.state;
    folder.state = state; folder.line = line; folder.since = this.now();
    if (state === "paused" || (state === "watching" && was === "paused")) for (const missionId of folder.owners) this.deps.notice?.(missionId, `watch:${folder.path}`, state === "paused" ? line ?? "" : `지켜보는 폴더가 다시 보여 지켜보기를 이어 갑니다: ${folder.path}`);
  }

  /** The folder and its subfolders (to WATCH_DEPTH) each get a watcher, within MAX_WATCHES; a missing folder pauses. */
  private arm(folder: Folder) {
    let real: string | null = null;
    try { real = statSync(folder.path).isDirectory() ? realpathSync(folder.path) : null; } catch { real = null; }
    if (!real) { this.unwatch(folder); this.setState(folder, "paused", `지켜보는 폴더를 찾지 못해 지켜보기를 멈췄습니다: ${folder.path} (다시 생기면 이어 갑니다)`); return; }
    const problem = this.deps.placeProblem?.(real) ?? null;
    if (problem) { this.unwatch(folder); this.setState(folder, "refused", problem); return; }
    folder.real = real;
    const dirs: string[] = [];
    const walk = (dir: string, depth: number) => {
      dirs.push(dir);
      if (depth >= WATCH_DEPTH) return;
      let names: string[] = [];
      try { names = readdirSync(dir).slice(0, ENTRIES_PER_FOLDER); } catch { return; }
      for (const name of names) {
        if (temporaryName(name) || name === "node_modules" || name === "__pycache__") continue;
        try { if (lstatSync(join(dir, name)).isDirectory()) walk(join(dir, name), depth + 1); } catch { /* gone */ }
      }
    };
    walk(real, 0);
    for (const [dir, watcher] of folder.watchers) if (!dirs.includes(dir)) { try { watcher.close(); } catch { /* gone */ } folder.watchers.delete(dir); this.watches -= 1; }
    let full = false;
    for (const dir of dirs) {
      if (folder.watchers.has(dir)) continue;
      if (this.watches >= MAX_WATCHES) { full = true; break; }
      try {
        const watcher = (this.deps.watch ?? fsWatch)(dir, { persistent: false }, () => this.soon(folder.path));
        watcher.on("error", () => { try { watcher.close(); } catch { /* gone */ } if (folder.watchers.delete(dir)) this.watches -= 1; this.soon(folder.path, 0); });
        folder.watchers.set(dir, watcher);
        this.watches += 1;
      } catch { /* vanished meanwhile: the next look settles it */ }
    }
    this.setState(folder, "watching", full ? `지켜볼 수 있는 폴더 수(${MAX_WATCHES}개)를 넘어 아래 폴더 일부는 1분마다 살핍니다.` : null);
  }

  /** An event in a folder: look at it after a short quiet (several events → one look). */
  private soon(path: string, delay = 500) {
    if (this.closed) return;
    const timer = this.timers.get(path);
    if (timer) clearTimeout(timer);
    this.timers.set(path, setTimeout(() => {
      this.timers.delete(path);
      const folder = this.folders.get(path);
      if (!folder) return;
      this.chain = this.chain.then(async () => { this.arm(folder); await this.look(folder); }).catch(() => undefined);
    }, delay));
    this.timers.get(path)!.unref?.();
  }

  /** The regular files of the folder (to WATCH_DEPTH), not temporary, not links. */
  private list(real: string): { path: string; size: number; mtimeMs: number }[] {
    const out: { path: string; size: number; mtimeMs: number }[] = [];
    const walk = (dir: string, depth: number) => {
      let names: string[] = [];
      try { names = readdirSync(dir).slice(0, ENTRIES_PER_FOLDER); } catch { return; }
      for (const name of names) {
        if (temporaryName(name)) continue;
        const path = join(dir, name);
        let stat;
        try { stat = lstatSync(path); } catch { continue; }
        if (stat.isDirectory()) { if (depth < WATCH_DEPTH && name !== "node_modules" && name !== "__pycache__") walk(path, depth + 1); }
        else if (stat.isFile()) out.push({ path, size: stat.size, mtimeMs: stat.mtimeMs });
      }
    };
    walk(real, 0);
    return out;
  }

  /**
   * Look at a folder now: files unchanged for SETTLE_MS are judged (a file still changing is looked at again later);
   * for each mission that watches it, a new (real path, hash) is remembered and collected for that mission's wake.
   */
  async look(folder: Folder): Promise<void> {
    if (this.closed || folder.state !== "watching" || !folder.real) return;
    const now = this.now();
    const listed = this.list(folder.real);
    const present = new Set(listed.map((entry) => entry.path));
    for (const path of [...folder.files.keys()]) if (!present.has(path)) folder.files.delete(path);
    const ready: string[] = [];
    let later = false;
    for (const entry of listed) {
      const before = folder.files.get(entry.path);
      if (!before || before.size !== entry.size || before.mtimeMs !== entry.mtimeMs) { folder.files.set(entry.path, { size: entry.size, mtimeMs: entry.mtimeMs, since: now }); later = true; continue; }
      if (now - before.since < this.settle()) { later = true; continue; }
      ready.push(entry.path);
    }
    if (later) this.soon(folder.path, this.settle());
    const budget: ByteBudget = byteBudget(LOOK_BYTES, "폴더 한 번 살피기");
    const owners = [...folder.owners];
    // The first look for a mission (or a team wait) is its baseline: every file already there is remembered — settled or
    // not — and wakes nothing.
    const fresh = owners.filter((missionId) => !this.deps.store.seen(missionId, folder.real!, BASELINE));
    const teamKey = `team:${folder.path}`;
    const teamFirst = folder.team && !this.deps.store.seen(teamKey, folder.real, BASELINE);
    const settled = new Set(ready);
    const judged = fresh.length || teamFirst ? listed.map((entry) => entry.path) : ready;
    for (const path of judged) {
      const hashed = await hashOpened(path, { budgets: [budget], maxBytes: MAX_FILE_BYTES,
        check: (real) => (within(folder.real!, real) ? this.deps.placeProblem?.(real) ?? null : "지켜보는 폴더 밖의 파일입니다.") });
      if (!hashed.ok) continue;
      for (const missionId of owners) {
        if (fresh.includes(missionId)) { this.deps.store.remember(missionId, hashed.real, hashed.sha256, now); continue; }
        if (!settled.has(path)) continue;
        if (this.deps.store.remember(missionId, hashed.real, hashed.sha256, now)) this.collect(missionId, hashed.real);
      }
      if (!folder.team) continue;
      if (teamFirst) this.deps.store.remember(teamKey, hashed.real, hashed.sha256, now);
      else if (settled.has(path) && this.deps.store.remember(teamKey, hashed.real, hashed.sha256, now)) await this.deps.fileAppeared?.(hashed.real).catch(() => undefined);
    }
    for (const missionId of fresh) this.deps.store.remember(missionId, folder.real, BASELINE, now);
    this.armBursts();
    if (teamFirst) this.deps.store.remember(teamKey, folder.real, BASELINE, now);
  }

  /** A file for the mission's next wake; the wake goes BURST_MS after the look that found the last one (see `look`). */
  private collect(missionId: string, path: string) {
    const burst = this.bursts.get(missionId) ?? { files: new Set<string>(), timer: null };
    burst.files.add(path);
    if (burst.timer) { clearTimeout(burst.timer); burst.timer = null; }
    this.bursts.set(missionId, burst);
  }

  private armBursts() {
    for (const [missionId, burst] of this.bursts) {
      if (burst.timer || !burst.files.size) continue;
      burst.timer = setTimeout(() => { void this.flush(missionId); }, this.deps.burstMs ?? BURST_MS);
      burst.timer.unref?.();
    }
  }

  /** The files collected for a mission go as ONE wake (now, without waiting for the quiet). */
  async flush(missionId?: string): Promise<void> {
    for (const id of missionId ? [missionId] : [...this.bursts.keys()]) {
      const burst = this.bursts.get(id);
      if (!burst) continue;
      this.bursts.delete(id);
      if (burst.timer) clearTimeout(burst.timer);
      if (burst.files.size) await this.deps.wake(id, [...burst.files].sort()).catch(() => undefined);
    }
  }

  /** Waits for every look scheduled so far (tests). */
  async idle(): Promise<void> { await this.chain; }

  close() {
    this.closed = true;
    if (this.ticker) clearInterval(this.ticker);
    for (const timer of this.timers.values()) clearTimeout(timer);
    for (const burst of this.bursts.values()) if (burst.timer) clearTimeout(burst.timer);
    for (const folder of this.folders.values()) this.unwatch(folder);
    this.folders.clear();
  }
}

/** The name a person reads for a file (for logs and notes). */
export const fileName = (path: string) => basename(path);
