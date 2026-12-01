import { createHash } from "node:crypto";
import { constants, existsSync, promises as fs, realpathSync } from "node:fs";

// Hashing a file an engine named (0.5.7 security round, review findings 2 and 6), shared by the cases' sources
// (case-sources.ts) and the team tool's outputs / evidence (run-files.ts):
//  - off the gateway's main loop: the file is read in 1 MiB pieces through `fs.promises` (libuv's thread pool) and the
//    loop turns between pieces, so messenger presses, approvals and the screen keep going during a 64 MB hash;
//  - within a byte budget: each budget (per tool call, per run) is charged the file's size BEFORE it is read; a file that
//    does not fit is refused unread;
//  - on the OPENED file: the path is opened without following a last link, then the real path of the open descriptor
//    (`/proc/self/fd/<n>`) is checked again by the caller's rule (allowed roots, deny list). A folder swapped for a link
//    between the caller's realpath and the open is caught here. Where /proc is absent the device and inode of the open
//    file must equal those of the path checked before (`expect`).

export const MAX_FILE_BYTES = 64 * 1024 * 1024;
const PIECE = 1024 * 1024;
const PROC = existsSync("/proc/self/fd");

/** Bytes a holder may still hash (`left`, charged before reading) of `size`; `label` names the holder in the refusal. */
export type ByteBudget = { left: number; size: number; label: string };

export const byteBudget = (bytes: number, label: string): ByteBudget => ({ left: bytes, size: bytes, label });
export const budgetLine = (budget: ByteBudget) => `${budget.label}에 확인할 수 있는 파일 크기(${Math.round(budget.size / 1024 / 1024)} MB)를 넘어 더 읽지 않았습니다.`;

export type Hashed = { ok: true; sha256: string; size: number; real: string } | { ok: false; line: string };

/**
 * sha256 of the regular file at `path` (≤ `maxBytes`), charged to every budget in `budgets`; `check(real)` judges the
 * real path of the OPENED file (null: fine; a line: refused). Never throws.
 */
export async function hashOpened(path: string, options: { budgets?: ByteBudget[]; check?: (real: string) => string | null; expect?: { dev: number; ino: number } | null; maxBytes?: number } = {}): Promise<Hashed> {
  const maxBytes = options.maxBytes ?? MAX_FILE_BYTES;
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) return { ok: false, line: "보통 파일이 아닙니다(폴더나 장치는 쓸 수 없습니다)." };
    let real: string;
    if (PROC) {
      try { real = realpathSync(`/proc/self/fd/${handle.fd}`); } catch { return { ok: false, line: "파일을 읽지 못했습니다." }; }
    } else {
      if (options.expect && (options.expect.dev !== stat.dev || options.expect.ino !== stat.ino)) return { ok: false, line: "확인하는 동안 파일이 바뀌어 읽지 않았습니다." };
      real = path;
    }
    const refused = options.check?.(real) ?? null;
    if (refused) return { ok: false, line: refused };
    if (stat.size > maxBytes) return { ok: false, line: `파일이 너무 큽니다(${Math.round(maxBytes / 1024 / 1024)} MB까지).` };
    for (const budget of options.budgets ?? []) if (stat.size > budget.left) return { ok: false, line: budgetLine(budget) };
    for (const budget of options.budgets ?? []) budget.left -= stat.size;
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(PIECE);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, PIECE, null);
      if (bytesRead <= 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return { ok: true, sha256: hash.digest("hex"), size: stat.size, real };
  } catch {
    return { ok: false, line: "파일을 읽지 못했습니다." };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
