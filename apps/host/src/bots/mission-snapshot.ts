import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

// The folder half of a mission's precheck (0.5.7 C3): has anything in the watched folders changed since the last run?
// No model is called. A snapshot is names, sizes and modification times, and for small files a hash of the content
// (a file touched but not changed is not a change). Bounded: hidden names (".git", ".obsidian", "~$" lock files) and
// links are not followed, at most FOLDER_DEPTH levels, FOLDER_VISITS directory entries looked at, FOLDER_FILES files
// kept, files up to HASH_FILE_BYTES hashed and HASH_TOTAL_BYTES hashed per snapshot. Past a bound the snapshot says so
// (`truncated`) and the run's request says the folder was too large to look at whole.

export const FOLDER_FILES = 2_000;
export const FOLDER_VISITS = 20_000;
export const FOLDER_DEPTH = 8;
export const HASH_FILE_BYTES = 262_144;
export const HASH_TOTAL_BYTES = 33_554_432;
/** Names the run's request lists at most (the rest are counted). */
export const CHANGES_LISTED = 20;

/** One file: size, modification time (ms) and, for a small file, its content hash. */
type Entry = [size: number, mtime: number, sha256: string | null];
export type FolderMark = { root: string; files: Record<string, Entry>; truncated: boolean; missing?: boolean };

const skipped = (name: string) => name.startsWith(".") || name.startsWith("~$") || name === "node_modules" || name === "__pycache__";

function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path, { end: HASH_FILE_BYTES - 1 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

/** The snapshot of one watched folder (sorted walk: the same folder always gives the same snapshot). Never throws. */
export async function snapFolder(root: string, budget = { hashed: 0 }): Promise<FolderMark> {
  const mark: FolderMark = { root, files: {}, truncated: false };
  try {
    if (!(await lstat(root)).isDirectory()) return { ...mark, missing: true };
  } catch {
    return { ...mark, missing: true };
  }
  let visits = 0, count = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (mark.truncated) return;
    let names: string[];
    try { names = (await readdir(dir)).sort(); } catch { return; }
    for (const name of names) {
      if (mark.truncated) return;
      if (skipped(name)) continue;
      if ((visits += 1) > FOLDER_VISITS) { mark.truncated = true; return; }
      const path = join(dir, name);
      let stat;
      try { stat = await lstat(path); } catch { continue; }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (depth >= FOLDER_DEPTH) { mark.truncated = true; continue; }
        await walk(path, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;
      if ((count += 1) > FOLDER_FILES) { mark.truncated = true; return; }
      let sha: string | null = null;
      if (stat.size <= HASH_FILE_BYTES && budget.hashed + stat.size <= HASH_TOTAL_BYTES) {
        try { sha = await hashFile(path); budget.hashed += stat.size; } catch { sha = null; }
      }
      mark.files[relative(root, path).split(sep).join("/")] = [stat.size, Math.round(stat.mtimeMs), sha];
    }
  };
  await walk(root, 1);
  return mark;
}

export type FolderChange = { added: string[]; changed: string[]; removed: string[] };

const same = (a: Entry, b: Entry) => (a[2] && b[2] ? a[0] === b[0] && a[2] === b[2] : a[0] === b[0] && a[1] === b[1]);

/** What changed between two snapshots of the same folder (names relative to it, sorted). */
export function diffFolder(before: FolderMark | null, after: FolderMark): FolderChange {
  const old = before?.files ?? {};
  const added: string[] = [], changed: string[] = [], removed: string[] = [];
  for (const [name, entry] of Object.entries(after.files)) {
    const was = old[name];
    if (!was) added.push(name);
    else if (!same(was, entry)) changed.push(name);
  }
  for (const name of Object.keys(old)) if (!after.files[name]) removed.push(name);
  return { added: added.sort(), changed: changed.sort(), removed: removed.sort() };
}

export const changeCount = (change: FolderChange) => change.added.length + change.changed.length + change.removed.length;
