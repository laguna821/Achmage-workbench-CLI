import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import type { CaseSource } from "@workbench/contracts";
import { CASE_LIMITS, normaliseRef } from "./case-rules.ts";
import { hashOpened, MAX_FILE_BYTES, type ByteBudget } from "./file-hash.ts";
import { hasLineBreaker, shownLine } from "./text-guard.ts";

// What a case's source points at, resolved by the GATEWAY at filing (0.5.7 D1, plan § 3.4: "자료를 가리킬 수 없는 발견은
// 받지 않는다"). Nothing the engine says about a source's version is taken:
//   file      a path the mission may read: resolved (relative to the conversation's folder; NFC or NFD spelling of
//             Korean names), followed to the real file (a link leading out of every allowed folder is refused), a
//             regular file of at most 64 MB, outside the deny list; hashed here → version `sha256:<hex>`; ref the real
//             path in NFC.
//   document  a project document the mission may read (its project) → version `rev:<n>`; ref its id.
//   url       http(s), no user or password; version the mission precheck's mark for that address when it has one,
//             else `read:<time>` (a reading time, never counted as a change).
//   message / event  an id the engine's own tool gave, kept as text (one line, ≤ 300) → version the id itself.
//
// Security round (review findings 1, 2, 6, 7): resolving is two steps. `locateSource` is cheap and synchronous (no file
// is read): the allowed roots are checked on the path as given FIRST (so the answer never says whether a path outside
// them exists — one line for "outside", "missing" and "a link that leads nowhere"), then the real path (refused when it
// holds a control character or a line separator), then the deny list. `finishSource` hashes a located file off the main
// loop within the caller's byte budgets and checks the OPENED file's real path against the roots and the deny list again.
// Every ref is shown through `shownLine` (frame markers broken, one line).

export const FILE_BYTES = MAX_FILE_BYTES;

export type SourceScope = {
  /** Folders a file source may be inside (absolute). */
  roots: string[];
  /** The base of a relative path (the conversation's folder). */
  cwd: string;
  /** Projects a document source may belong to. */
  works: ReadonlySet<string>;
  /** Why a path may not be read (the engines' deny list), or null. */
  placeProblem: (path: string) => string | null;
  document: (artifactId: string) => { workId: string; revision: number; name: string } | null;
  /** The mission precheck's mark of this address (already a version string), or null. */
  urlMark: (url: string) => string | null;
  now: number;
};

export type Resolved = { ok: true; source: CaseSource; shown: string } | { ok: false; line: string };
/** A located source: final (no file to read) or a file still to hash. */
export type Located = { ok: true; source: CaseSource; shown: string; file?: { real: string; dev: number; ino: number } } | { ok: false; line: string };

const outside = (rel: string) => rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
const within = (root: string, path: string) => { const rel = relative(root, path); return rel === "" || !outside(rel); };
const exists = (path: string) => { try { lstatSync(path); return true; } catch { return false; } };
/** Entries of one folder looked at when a name is spelt in the other Unicode form. */
const SPELLING_SCAN = 10_000;
const short = (text: string, size = 120) => { const shown = shownLine(text); return shown.length > size ? `${shown.slice(0, size - 1)}…` : shown; };

/** The one answer for a path outside every allowed folder, missing, or behind a link that leads nowhere (finding 7). */
export const NOT_FOUND_HERE = (given: string) => `이 임무가 읽을 수 있는 곳 안에서 찾지 못한 파일입니다: ${short(given)}`;
export const NAME_REFUSED = "이름에 줄바꿈이나 제어 문자가 든 파일은 근거로 쓸 수 없습니다.";
export const CHANGED_WHILE_READING = "확인하는 동안 파일의 위치가 바뀌어 읽지 않았습니다.";

/**
 * The path as it is on disk when each name may be spelt composed (NFC) or decomposed (NFD): name by name, the given
 * spelling, its NFC, its NFD, or the one entry of that folder that is the same name in NFC. Null when a name is not there.
 */
export function onDisk(abs: string): string | null {
  if (exists(abs)) return abs;
  const { root } = parse(abs);
  let current = root;
  for (const name of abs.slice(root.length).split(sep).filter(Boolean)) {
    const tried = [name, name.normalize("NFC"), name.normalize("NFD")].find((spelt) => exists(join(current, spelt)));
    if (tried !== undefined) { current = join(current, tried); continue; }
    let entries: string[];
    try { entries = readdirSync(current).slice(0, SPELLING_SCAN); } catch { return null; }
    const same = entries.find((entry) => entry.normalize("NFC") === name.normalize("NFC"));
    if (same === undefined) return null;
    current = join(current, same);
  }
  return current;
}

/** The roots as given and as they really are (a missing one is left out of the real list). */
function rootsOf(roots: readonly string[]): { given: string[]; real: string[] } {
  const given = roots.map((root) => resolve(root));
  const real: string[] = [];
  for (const root of given) { try { real.push(realpathSync(root)); } catch { /* not there */ } }
  return { given, real };
}

/** A file source located (cheap; nothing read): roots on the given path first, then the real path, then the deny list. */
export function locateFile(given: string, scope: SourceScope): Located {
  const ref = given.trim();
  if (!ref || ref.length > CASE_LIMITS.ref || hasLineBreaker(ref)) return { ok: false, line: "파일 경로를 읽지 못했습니다(한 줄로, 1,000자 안에)." };
  if (ref.startsWith("~")) return { ok: false, line: "파일은 전체 경로나 이 대화 폴더 기준의 경로로 주세요(~ 는 쓰지 않습니다)." };
  const abs = isAbsolute(ref) ? resolve(ref) : resolve(scope.cwd, ref);
  const roots = rootsOf(scope.roots);
  // Inside an allowed folder as written (or as the allowed folder really is), before anything on the disk is looked at.
  const inRoots = (path: string) => [...roots.given, ...roots.real].some((root) => within(root, path) || within(root, path.normalize("NFC")) || within(root.normalize("NFC"), path.normalize("NFC")));
  if (!inRoots(abs)) return { ok: false, line: NOT_FOUND_HERE(ref) };
  const found = onDisk(abs);
  if (!found) return { ok: false, line: NOT_FOUND_HERE(ref) };
  let real: string;
  try { real = realpathSync(found); } catch { return { ok: false, line: NOT_FOUND_HERE(ref) }; }
  if (!roots.real.some((root) => within(root, real))) return { ok: false, line: NOT_FOUND_HERE(ref) };
  if (hasLineBreaker(real)) return { ok: false, line: NAME_REFUSED };
  const problem = scope.placeProblem(real);
  if (problem) return { ok: false, line: `${problem}: ${short(ref)}` };
  let stat;
  try { stat = statSync(real); } catch { return { ok: false, line: NOT_FOUND_HERE(ref) }; }
  if (!stat.isFile()) return { ok: false, line: `보통 파일이 아닙니다(폴더나 장치는 근거가 될 수 없습니다): ${short(ref)}` };
  if (stat.size > FILE_BYTES) return { ok: false, line: `파일이 너무 큽니다(${FILE_BYTES / 1024 / 1024} MB까지): ${short(ref)}` };
  const path = normaliseRef("file", real);
  return { ok: true, source: { kind: "file", ref: path, version: "", readAt: scope.now }, shown: `파일 ${short(path, 160)}`, file: { real, dev: stat.dev, ino: stat.ino } };
}

export function resolveUrl(given: string, scope: SourceScope): Resolved {
  let url: URL;
  if (hasLineBreaker(given)) return { ok: false, line: "웹 주소를 읽지 못했습니다(한 줄로 주세요)." };
  try { url = new URL(given.trim()); } catch { return { ok: false, line: `웹 주소를 읽지 못했습니다: ${short(given)}` }; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, line: "웹 주소는 http 또는 https 만 받습니다." };
  if (url.username || url.password) return { ok: false, line: "사용자 이름이나 비밀번호가 든 주소는 받지 않습니다." };
  const ref = normaliseRef("url", url.href);
  if (ref.length > CASE_LIMITS.ref) return { ok: false, line: "웹 주소가 너무 깁니다." };
  const mark = scope.urlMark(ref);
  return { ok: true, source: { kind: "url", ref, version: mark ?? `read:${scope.now}`, readAt: scope.now }, shown: `웹 페이지 ${short(ref, 160)}` };
}

/** Step 1 (cheap, synchronous): every kind; a file is located but not read. */
export function locateSource(source: { kind: CaseSource["kind"]; ref: string }, scope: SourceScope): Located {
  switch (source.kind) {
    case "file": return locateFile(source.ref, scope);
    case "url": return resolveUrl(source.ref, scope);
    case "document": {
      const id = source.ref.trim();
      const found = id && !hasLineBreaker(id) ? scope.document(id) : null;
      if (!found) return { ok: false, line: `그 문서를 찾지 못했습니다: ${short(id)}` };
      if (!scope.works.has(found.workId)) return { ok: false, line: `이 임무가 읽을 수 있는 프로젝트의 문서가 아닙니다: ${short(found.name)}` };
      return { ok: true, source: { kind: "document", ref: id, version: `rev:${found.revision}`, readAt: scope.now }, shown: `문서 「${short(found.name, 60)}」 ${found.revision}판` };
    }
    case "message": case "event": {
      if (hasLineBreaker(source.ref)) return { ok: false, line: `${source.kind === "message" ? "메시지" : "사건"} id는 한 줄로 주세요.` };
      const ref = normaliseRef(source.kind, source.ref);
      if (!ref || ref.length > CASE_LIMITS.messageRef) return { ok: false, line: `${source.kind === "message" ? "메시지" : "사건"} id는 한 줄로 ${CASE_LIMITS.messageRef}자까지입니다.` };
      return { ok: true, source: { kind: source.kind, ref, version: ref, readAt: scope.now }, shown: `${source.kind === "message" ? "메시지" : "사건"} ${short(ref, 60)}` };
    }
    default: return { ok: false, line: "근거 자료의 종류를 알 수 없습니다." };
  }
}

/** Step 2: a located file hashed off the main loop within `budgets`; the opened file is checked again (finding 6). */
export async function finishSource(located: Extract<Located, { ok: true }>, scope: SourceScope, budgets: ByteBudget[]): Promise<Resolved> {
  if (!located.file) return { ok: true, source: located.source, shown: located.shown };
  const roots = rootsOf(scope.roots).real;
  const hashed = await hashOpened(located.file.real, {
    budgets, expect: { dev: located.file.dev, ino: located.file.ino },
    check: (real) => (!roots.some((root) => within(root, real)) || hasLineBreaker(real) ? CHANGED_WHILE_READING : scope.placeProblem(real) ? CHANGED_WHILE_READING : null),
  });
  if (!hashed.ok) return { ok: false, line: `${hashed.line} ${located.shown}` };
  return { ok: true, source: { ...located.source, version: `sha256:${hashed.sha256}` }, shown: located.shown };
}

/** Both steps (tests and single sources): locate, then hash within `budgets`. */
export async function resolveSource(source: { kind: CaseSource["kind"]; ref: string }, scope: SourceScope, budgets: ByteBudget[] = []): Promise<Resolved> {
  const located = locateSource(source, scope);
  return located.ok ? finishSource(located, scope, budgets) : located;
}

/** How a source is named to a person or handed on (one line, frame markers broken, bounded). */
export function sourceWords(source: CaseSource, documentName?: (id: string) => string | null): string {
  switch (source.kind) {
    case "file": return `파일 ${short(source.ref, 160)}`;
    case "url": return `웹 페이지 ${short(source.ref, 160)}`;
    case "document": { const name = documentName?.(source.ref); return name ? `문서 「${short(name, 60)}」` : "문서"; }
    case "message": return `메시지 ${short(source.ref, 60)}`;
    case "event": return `사건 ${short(source.ref, 60)}`;
  }
}

/** A version as shown (a message's version is its id: the same rule). */
export const versionWords = (version: string) => short(version, 80);
