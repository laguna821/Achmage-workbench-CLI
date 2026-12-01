import { lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { hashOpened, type ByteBudget } from "./file-hash.ts";
import { hasLineBreaker, shownLine } from "./text-guard.ts";

// What a member declares as a step's output or a verdict's evidence (0.5.7 B5): a path the GATEWAY resolves inside the
// project folder, follows to the real file (a link that leads out is refused), checks is a regular file, and hashes
// itself. Nothing the engine says about a file is taken as is.

export const OUTPUT_LIMITS = { bytes: 64 * 1024 * 1024, path: 400 } as const;

export type CheckedFile = { ok: true; path: string; abs: string; sha256: string } | { ok: false; path: string; line: string };

const outside = (rel: string) => rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../") || isAbsolute(rel);

/**
 * `given` (relative to the project folder, or absolute) checked and hashed; the path is kept relative to the project.
 * Security round (findings 2, 6): hashed off the main loop within `budgets` (file-hash.ts), and the OPENED file's real path
 * must still be inside the project (a folder swapped for a link after the realpath is caught).
 */
export async function checkFile(root: string, given: string, budgets: ByteBudget[] = []): Promise<CheckedFile> {
  const shown = given.trim();
  if (!shown || shown.length > OUTPUT_LIMITS.path || hasLineBreaker(shown)) return { ok: false, path: shownLine(shown).slice(0, 80), line: "경로를 읽지 못했습니다." };
  const base = resolve(root);
  const abs = isAbsolute(shown) ? resolve(shown) : resolve(base, shown);
  const rel = relative(base, abs);
  if (!rel || outside(rel)) return { ok: false, path: shown, line: "프로젝트 폴더 밖입니다." };
  const path = rel.split(sep).join("/");
  try { lstatSync(abs); } catch { return { ok: false, path, line: "파일이 없습니다." }; }
  let real: string, realRoot: string;
  try { real = realpathSync(abs); realRoot = realpathSync(base); } catch { return { ok: false, path, line: "링크가 가리키는 파일이 없습니다." }; }
  const realRel = relative(realRoot, real);
  if (!realRel || outside(realRel)) return { ok: false, path, line: "링크가 프로젝트 폴더 밖을 가리킵니다." };
  let stat;
  try { stat = statSync(real); } catch { return { ok: false, path, line: "파일을 읽지 못했습니다." }; }
  if (!stat.isFile()) return { ok: false, path, line: "보통 파일이 아닙니다(폴더나 장치는 결과물이 될 수 없습니다)." };
  const hashed = await hashOpened(real, {
    budgets, maxBytes: OUTPUT_LIMITS.bytes, expect: { dev: stat.dev, ino: stat.ino },
    check: (opened) => { const at = relative(realRoot, opened); return !at || outside(at) ? "확인하는 동안 파일의 위치가 바뀌어 읽지 않았습니다." : null; },
  });
  return hashed.ok ? { ok: true, path, abs: real, sha256: hashed.sha256 } : { ok: false, path, line: hashed.line };
}

/** Whether `child` (absolute) is inside the folder `folder` of the project at `root` (relative or absolute). */
export function insideFolder(root: string, folder: string, child: string): boolean {
  const dir = isAbsolute(folder) ? resolve(folder) : resolve(root, folder);
  const rel = relative(dir, resolve(child));
  return Boolean(rel) && !outside(rel);
}
