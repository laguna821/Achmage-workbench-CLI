import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { REVIVE_LIMITS } from "@workbench/contracts";

// The connected vault, READ ONLY and bounded (0.5.8 54b, D6). Nothing here opens a file for writing, makes a folder,
// changes a time or writes an index: files are opened O_RDONLY | O_NOFOLLOW, only their head is read, and a look stops
// at REVIVE_LIMITS (entries walked, notes read, bytes per note, bytes in all, depth). The guard decides first: what it
// hides (dot folders, the person's hidden folders and file names — VaultMirror.isHidden) is never opened, nor is a link
// (no symlink is followed, and a file whose real path leaves the vault is skipped).

export type VaultReader = {
  root: () => string | null;
  /** The vault guard: true for a vault-relative path the person's vault settings hide (folder or file). */
  hidden: (relativePath: string, isFolder: boolean) => boolean;
};

export type ReadNote = { path: string; name: string; text: string; mtime: number };
export type VaultLook = { notes: ReadNote[]; walked: number; bytes: number; capped: boolean };

const inside = (path: string, root: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };

export function readVault(reader: VaultReader, limits: { [K in keyof typeof REVIVE_LIMITS]: number } = REVIVE_LIMITS): VaultLook {
  const root = reader.root();
  const look: VaultLook = { notes: [], walked: 0, bytes: 0, capped: false };
  if (!root) return look;
  let realRoot: string;
  try { realRoot = realpathSync(root); } catch { return look; }
  const walk = (dir: string, rel: string, depth: number) => {
    if (depth > limits.depth || look.capped) return;
    let entries: import("node:fs").Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (look.capped) return;
      if (++look.walked > limits.entries) { look.capped = true; return; }
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (reader.hidden(path, true)) continue;
        walk(join(dir, entry.name), path, depth + 1);
        continue;
      }
      if (!entry.isFile() || !/\.md$/i.test(entry.name) || reader.hidden(path, false)) continue;
      if (look.notes.length >= limits.notes || look.bytes >= limits.totalBytes) { look.capped = true; return; }
      const note = readHead(join(dir, entry.name), realRoot, Math.min(limits.noteBytes, limits.totalBytes - look.bytes));
      if (!note) continue;
      look.bytes += Buffer.byteLength(note.text);
      look.notes.push({ path: path.normalize("NFC"), name: entry.name.replace(/\.md$/i, "").normalize("NFC"), text: note.text, mtime: note.mtime });
    }
  };
  walk(realRoot, "", 0);
  return look;
}

/** The head of one note: read-only, no link followed, the real path inside the vault. */
function readHead(path: string, realRoot: string, max: number): { text: string; mtime: number } | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    try { if (!inside(realpathSync(path), realRoot)) return null; } catch { return null; }
    const buffer = Buffer.alloc(Math.max(0, Math.min(max, stat.size)));
    const read = buffer.length ? readSync(fd, buffer, 0, buffer.length, 0) : 0;
    // A cut in the middle of a character loses only that character.
    return { text: buffer.subarray(0, read).toString("utf8").replace(/\ufffd$/, ""), mtime: stat.mtimeMs };
  } finally { closeSync(fd); }
}
