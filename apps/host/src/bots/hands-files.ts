import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { writeAtomic } from "../atomic-write.ts";

// 0.5.8 unit 53a: files of the person's hands. An attempt set aside keeps its files by HASH in the gateway's own folder
// (`<dataDir>/runs/kept/<sha256>`, read-only, content-addressed) — so an earlier attempt is never overwritten by a later
// one writing to the same path, and 「이전 결과로 되돌리기」 can put the bytes back. The person's text result (and a file
// from the messenger) is written INTO the project at a path the gateway chose, never one a body named outside it.

const outside = (rel: string) => !rel || rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../") || isAbsolute(rel);
const HASH = /^[0-9a-f]{64}$/;

export class KeptFiles {
  private readonly dir: string;
  constructor(dir: string) { this.dir = dir; }

  private at(sha256: string) { return join(this.dir, sha256.slice(0, 2), sha256); }

  /** Keeps the file at `abs` under its hash (once; read-only). False when it could not be kept (gone, changed meanwhile). */
  put(abs: string, sha256: string): boolean {
    if (!HASH.test(sha256)) return false;
    const target = this.at(sha256);
    if (existsSync(target)) return true;
    try {
      mkdirSync(dirname(target), { recursive: true });
      const temp = `${target}.part-${process.pid}-${Date.now()}`;
      copyFileSync(abs, temp);
      if (createHash("sha256").update(readFileSync(temp)).digest("hex") !== sha256) return false;
      chmodSync(temp, 0o444);
      renameSync(temp, target);
      return true;
    } catch { return false; }
  }

  has(sha256: string) { return HASH.test(sha256) && existsSync(this.at(sha256)); }

  get(sha256: string): Buffer | null {
    if (!HASH.test(sha256)) return null;
    try { return readFileSync(this.at(sha256)); } catch { return null; }
  }
}

/** Kept files in memory (a gateway without a data folder: tests that do not need them across a restart). */
export class MemoryKept {
  private readonly files = new Map<string, Buffer>();
  put(abs: string, sha256: string): boolean {
    try { const data = readFileSync(abs); if (createHash("sha256").update(data).digest("hex") !== sha256) return false; this.files.set(sha256, data); return true; } catch { return false; }
  }
  has(sha256: string) { return this.files.has(sha256); }
  get(sha256: string) { return this.files.get(sha256) ?? null; }
}

export type Kept = Pick<KeptFiles, "put" | "has" | "get">;

export const sha256Of = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/**
 * Writes `data` at `rel` inside the project folder `root` (the folders made as needed). Refused (null + a line) when the
 * path or a folder on its way leads outside the project (a link).
 */
export function writeInProject(root: string, rel: string, data: Buffer | string): { ok: true; abs: string } | { ok: false; line: string } {
  const base = resolve(root);
  const abs = resolve(base, rel);
  if (outside(relative(base, abs))) return { ok: false, line: "프로젝트 폴더 밖에는 쓰지 않습니다." };
  try {
    mkdirSync(dirname(abs), { recursive: true });
    const realRoot = realpathSync(base);
    const realDir = realpathSync(dirname(abs));
    const at = relative(realRoot, realDir);
    if (at && outside(at)) return { ok: false, line: "프로젝트 폴더 밖을 가리키는 폴더에는 쓰지 않습니다." };
    writeAtomic(abs, data);
    return { ok: true, abs };
  } catch (error) {
    return { ok: false, line: `파일을 쓰지 못했습니다: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** A name a person's file may have inside the project (no folders, no control characters), bounded. */
export function safeName(name: string): string {
  const cleaned = name.normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  return (cleaned || "파일").slice(0, 80);
}
