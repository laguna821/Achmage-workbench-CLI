import { createHash } from "node:crypto";
import type { Case, CaseFiling, CaseImpact, CaseSource } from "@workbench/contracts";
import { cleanText } from "./draft.ts";
import { hasLineBreaker } from "./text-guard.ts";

// 사안 (0.5.7 D1, plan § 3.4): the rules, without a model and without the database. Several findings about one real
// matter are kept as one case BY RULE only:
//   identity = sha256(primary source kind, normalised primary ref, normalised matter key)
//   - the same identity → the same case; the same primary source → the same case even when the key differs;
//   - everything else is at most a merge candidate (the same normalised title, or a shared source that is not both
//     cases' primary) and only a person merges. A similar title alone never merges (AC-05).
// Whether the person is told is a rule too (`noticeDecision`): impact, snooze, the versions last shown.

export const CASE_LIMITS = {
  matterKey: 120, title: 120, summary: 1_000, sources: 10, ref: 1_000, messageRef: 300,
  /** Sources kept on one case (merges included) and discoveries kept (the newest). */
  sourcesKept: 30, discoveriesKept: 50,
  /** Filings one run (one request) may make; `case file` attempts (refused ones counted) and `remember` calls per run. */
  perRun: 20, attemptsPerRun: 40, remembersPerRun: 10, rememberSources: 5,
  /** Bytes hashed for one tool call, and for one run (security round, finding 2). */
  bytesPerCall: 128 * 1024 * 1024, bytesPerRun: 512 * 1024 * 1024,
  /** Open cases one expert opened (not merged); `open` below stays the last safeguard for all experts together. */
  openPerExpert: 100,
  /** New notices per expert per hour; the rest wait in the list and are offered as the hour frees up. */
  noticesPerHour: 5,
  /** How long a closed case keeps its tombstone. */
  tombstoneMs: 30 * 24 * 60 * 60 * 1000,
  /** Snooze: default one day, at most 90 days. */
  snoozeDefaultMs: 24 * 60 * 60 * 1000, snoozeMaxMs: 90 * 24 * 60 * 60 * 1000,
  /** Open cases (not closed, not merged) kept at once. */
  open: 500,
  /** The JSON of one filing. */
  filingBytes: 32 * 1024,
  /** Errors listed in one answer. */
  errorsShown: 12,
} as const;

export const IMPACTS: CaseImpact[] = ["low", "medium", "high"];
export const IMPACT_RANK: Record<CaseImpact, number> = { low: 0, medium: 1, high: 2 };
export const IMPACT_WORD: Record<CaseImpact, string> = { low: "작음", medium: "중간", high: "큼" };
export const SOURCE_KINDS: CaseSource["kind"][] = ["file", "document", "url", "message", "event"];

/** States in which a case is open (listed, takes notices or discoveries without a tombstone). */
export const OPEN_STATES = new Set<Case["state"]>(["open", "offered", "snoozed", "accepted"]);
export const CLOSED_STATES = new Set<Case["state"]>(["dismissed", "resolved"]);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A matter key as compared: NFKC, lower case, spaces / `_` / `-` / `·` runs as one space, trimmed. */
export function normaliseKey(key: string): string {
  return key.normalize("NFKC").toLowerCase().replace(/[\s_\-·.]+/gu, " ").trim();
}

/** A title as compared for a merge candidate only: NFKC, lower case, letters and digits only. */
export function normaliseTitle(title: string): string {
  return title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * A ref as kept and compared (after the gateway resolved it): files are the real path in NFC; URLs the WHATWG form
 * without the fragment; messages and events the given id, NFC, spaces folded; documents the artifact id.
 */
export function normaliseRef(kind: CaseSource["kind"], ref: string): string {
  if (kind === "file") return ref.normalize("NFC");
  if (kind === "url") { const url = new URL(ref); url.hash = ""; return url.href; }
  return ref.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** The key of one source (kind and normalised ref): the same key is the same source. */
export const sourceKey = (source: { kind: CaseSource["kind"]; ref: string }) => sha(JSON.stringify([source.kind, source.ref]));

/** sha256(primary kind, normalised primary ref, normalised matter key). */
export function identityOf(primary: { kind: CaseSource["kind"]; ref: string }, matterKey: string): string {
  return sha(JSON.stringify([primary.kind, primary.ref, normaliseKey(matterKey)]));
}

/** A version that is only the time something was read (a page without a precheck mark): never a "change". */
export const isReadStamp = (version: string) => version.startsWith("read:");

/** The versions as `offeredVersions` keeps them: one entry per source. */
export const versionEntry = (source: CaseSource) => `${sourceKey(source)}:${source.version}`;

/** The sources whose version differs from what `before` holds for the same source (read stamps never count). */
export function changedSources(sources: readonly CaseSource[], before: readonly string[]): CaseSource[] {
  const known = new Map<string, string>();
  for (const entry of before) {
    const at = entry.indexOf(":");
    if (at > 0) known.set(entry.slice(0, at), entry.slice(at + 1));
  }
  return sources.filter((source) => {
    const was = known.get(sourceKey(source));
    return was !== undefined && was !== source.version && !isReadStamp(source.version) && !isReadStamp(was);
  });
}

/** The sources of `next` whose version moved from the same source in `current` (read stamps never count). */
export function movedVersions(current: readonly CaseSource[], next: readonly CaseSource[]): CaseSource[] {
  return changedSources(next, current.map(versionEntry));
}

export type NoticeDecision = { offer: true } | { offer: false; why: "state" | "snoozed" | "impact" | "no_source" | "shown" };

/**
 * Whether a case is put in front of the person now (the hourly cap is applied by the caller): open or offered, not
 * snoozed, impact at or above `minImpact`, a source to point at, and never shown or a source's version changed since.
 */
export function noticeDecision(c: Pick<Case, "state" | "snoozedUntil" | "impact" | "sources" | "offeredVersions">, minImpact: "medium" | "high", now: number): NoticeDecision {
  if (c.state === "snoozed") return { offer: false, why: "snoozed" };
  if (c.state !== "open" && c.state !== "offered") return { offer: false, why: "state" };
  if (c.snoozedUntil !== null && c.snoozedUntil > now) return { offer: false, why: "snoozed" };
  if (IMPACT_RANK[c.impact] < IMPACT_RANK[minImpact]) return { offer: false, why: "impact" };
  if (!c.sources.length) return { offer: false, why: "no_source" };
  if (c.offeredVersions.length && !changedSources(c.sources, c.offeredVersions).length) return { offer: false, why: "shown" };
  return { offer: true };
}

// ── a filing as an engine hands it in ──────────────────────────────────────────────────────────────

export type FilingResult = { ok: true; filing: CaseFiling } | { ok: false; errors: string[] };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A deadline: a time in ms, or `YYYY-MM-DD` (the end of that day, UTC+9 as the person reads it). */
export function deadlineOf(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value !== "string") return undefined;
  const match = DATE.exec(value.trim());
  if (!match) return undefined;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59) - 9 * 60 * 60 * 1000;
  const back = new Date(at + 9 * 60 * 60 * 1000);
  return back.getUTCDate() === Number(match[3]) && back.getUTCMonth() === Number(match[2]) - 1 ? at : undefined;
}

const FIELDS = new Set(["matterKey", "title", "summary", "impact", "deadline", "sources"]);

/** A filing checked field by field; every problem names its field. Texts are scrubbed and made one line. */
export function readFiling(input: unknown, scrub: (text: string) => string): FilingResult {
  const errors: string[] = [];
  const fail = (path: string, message: string) => { errors.push(`${path}: ${message}`); };
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: ["사안: JSON 객체 하나로 주세요(matterKey, title, summary, impact, sources)."] };
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!FIELDS.has(key)) fail(key.slice(0, 40), "모르는 칸입니다.");
  const text = (key: "matterKey" | "title" | "summary", max: number, what: string) => {
    const value = raw[key];
    if (typeof value !== "string") { fail(key, `${what}을(를) 글로 적어 주세요.`); return ""; }
    const kept = cleanText(value, scrub);
    if (!kept) fail(key, `${what}이(가) 비어 있습니다.`);
    else if (kept.length > max) fail(key, `${what}은(는) ${max.toLocaleString("ko-KR")}자까지입니다.`);
    return kept;
  };
  const matterKey = text("matterKey", CASE_LIMITS.matterKey, "사안 열쇠");
  const title = text("title", CASE_LIMITS.title, "제목");
  const summary = text("summary", CASE_LIMITS.summary, "요약");
  const impact = raw.impact as CaseImpact;
  if (!IMPACTS.includes(impact)) fail("impact", "영향은 low, medium, high 중 하나입니다.");
  const deadline = deadlineOf(raw.deadline);
  if (deadline === undefined) fail("deadline", "마감은 YYYY-MM-DD 로 적거나 비워 두세요.");
  const sources: CaseFiling["sources"] = [];
  if (!Array.isArray(raw.sources) || !raw.sources.length) fail("sources", "근거 자료를 하나 이상 주세요(첫째가 주 자료).");
  else if (raw.sources.length > CASE_LIMITS.sources) fail("sources", `근거 자료는 ${CASE_LIMITS.sources}개까지입니다.`);
  else raw.sources.forEach((entry: unknown, index: number) => {
    const source = (entry ?? {}) as Record<string, unknown>;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) { fail(`sources[${index}]`, "{ kind, ref } 객체로 주세요."); return; }
    for (const key of Object.keys(source)) if (key !== "kind" && key !== "ref") fail(`sources[${index}].${key.slice(0, 40)}`, "모르는 칸입니다(판은 Workbench가 정합니다).");
    const kind = source.kind as CaseSource["kind"];
    if (!SOURCE_KINDS.includes(kind)) { fail(`sources[${index}].kind`, "종류는 file, document, url, message, event 중 하나입니다."); return; }
    const ref = typeof source.ref === "string" ? source.ref.trim() : "";
    if (!ref || ref.length > CASE_LIMITS.ref || hasLineBreaker(ref)) { fail(`sources[${index}].ref`, `가리킬 곳을 한 줄로 ${CASE_LIMITS.ref.toLocaleString("ko-KR")}자 안에 적어 주세요.`); return; }
    sources.push({ kind, ref });
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, filing: { matterKey, title, summary, impact, deadline: deadline ?? null, sources } };
}

/**
 * `--source <종류>:<가리킬 곳>` as a source (`file:/a/b.pdf`, `url:https://…`, `document:<id>`, `message:<id>`,
 * `event:<id>`); a bare http(s) address is a url, a bare path (`/…`, `./…`, `~/…` is not taken) a file.
 */
export function sourceArg(value: string): { kind: CaseSource["kind"]; ref: string } | null {
  if (/^https?:\/\//i.test(value)) return { kind: "url", ref: value };
  if (value.startsWith("/") || value.startsWith("./") || value.startsWith("../")) return { kind: "file", ref: value };
  const at = value.indexOf(":");
  if (at <= 0) return null;
  const kind = value.slice(0, at) as CaseSource["kind"];
  return SOURCE_KINDS.includes(kind) ? { kind, ref: value.slice(at + 1) } : null;
}
