import type { Provider } from "./index.ts";

// 0.5.8 unit 54b (plan § 5 A3 · A4 · D6, rules 2 · 10 · 12 · 13 · 14; HC-08).
//
//   이 일에 대해 묻기 (Ask) — a read-only conversation about ONE thing (a run · 일감, a case · 사안, an expert · 전문가) whose
//                              material is that thing's record, assembled by the gateway by rule and given framed. The
//                              engine answers from the record and names the place (「업무일지 12-03 14:10 · 2단계」); the
//                              gateway turns each named place into something the screen opens and marks a named place it
//                              cannot find as 「기록에서 찾지 못한 근거」 — by rule. Asking changes nothing in the run: it is
//                              a passage, never a stop, never a step of the person's ledger.
//   되살리기 (Revive)          — an `old_note` topic (talk.ts) made BY RULE from the connected vault, read-only: a note
//                              whose title / aliases / tags / links / headings meet the words of what the person works on
//                              now. It goes through the talk unit's invitation rules exactly (frequency, one open
//                              invitation, lapse, the attention number).

// ── 이 일에 대해 묻기 ──────────────────────────────────────────────────────────────────────────────

/** What an ask is about. */
export type AskAbout = { kind: "run"; runId: string } | { kind: "case"; caseId: string } | { kind: "expert"; expertId: string };
export type AskAboutKind = AskAbout["kind"];
export const ASK_ABOUT_LABEL: Record<AskAboutKind, string> = { run: "일감", case: "사안", expert: "전문가" };

/**
 * Which engine answers, and why (said on the screen): the run's creator conversation's engine when it exists; the
 * expert's own engine for a case or an expert; else the person's default engine.
 */
export type AskEngineWhy = "creator" | "expert" | "default";
export const ASK_ENGINE_WHY_LABEL: Record<AskEngineWhy, string> = {
  creator: "이 일감의 계획을 쓴 크리에이터와 같은 엔진",
  expert: "이 전문가의 엔진",
  default: "기본 엔진",
};

export type Ask = {
  id: string;
  about: AskAbout;
  /** What it is about, one line (「HNMR 요청서」). */
  title: string;
  /** The conversation (kept with the thing: the run's project, or the expert's place). */
  sessionId: string;
  workId: string;
  provider: Provider;
  engineWhy: AskEngineWhy;
  /** Where it was opened (this PC, or a paired messenger chat in the run's place). */
  openedVia: "pc" | "messenger";
  bindingId: string | null;
  /** Notes kept from this ask (absolute paths). */
  kept: string[];
  createdAt: number;
  updatedAt: number;
};

/** The kinds of place the material names (and the gateway can find again). */
export type AskPlaceKind =
  | "run" | "plan" | "step" | "handover" | "journal" | "ledger" | "card" | "reason" | "result"
  | "case" | "case_source" | "case_found"
  | "role_note" | "thread" | "mission" | "mission_run";

/** What the screen does when a named place is pressed. */
export type AskOpen =
  | { kind: "path"; path: string }
  | { kind: "artifact"; artifactId: string }
  | { kind: "run"; runId: string; stepId: string | null }
  | { kind: "case"; caseId: string }
  | { kind: "expert"; expertId: string };

/** One place of the record, as the material names it. `preview`: the record's own words there (bounded), shown on press. */
export type AskPlace = { label: string; kind: AskPlaceKind; preview: string; open: AskOpen | null };

/** A place an answer named: found in the record (with what it opens), or not (「기록에서 찾지 못한 근거」). */
export type AskCited = { label: string; found: boolean; place: AskPlace | null };

/** The three kinds of sentence an answer keeps apart, and what has no mark (a plain line). */
export type AskSentenceKind = "record" | "inferred" | "absent" | "plain";
export const ASK_SENTENCE_KINDS: AskSentenceKind[] = ["record", "inferred", "absent", "plain"];
/** The marks the engine is asked to put first on a sentence (ask-text.ts), and the labels the screen shows. */
export const ASK_SENTENCE_MARK: Record<Exclude<AskSentenceKind, "plain">, string> = { record: "기록", inferred: "추론", absent: "기록에 없음" };
export const ASK_SENTENCE_LABEL: Record<AskSentenceKind, string> = { record: "기록에 있는 것", inferred: "추론한 것", absent: "기록에 없는 것", plain: "" };
export const ASK_NOT_FOUND = "기록에서 찾지 못한 근거";

export type AskSegment = { kind: AskSentenceKind; text: string; cited: AskCited[] };

/** One answer of the ask conversation, read by rule (the engine's words untouched; split and linked). */
export type AskAnswer = {
  /** The assistant item. */
  itemId: string;
  at: number;
  /** The person's question it answers (verbatim), or null. */
  question: string | null;
  /** The first line (the conclusion). */
  conclusion: AskSegment | null;
  segments: AskSegment[];
  /** Places named but not found in the record (once each, in order). */
  notFound: string[];
};

/** `GET /api/bots/asks/:id` */
export type AskView = { ask: Ask; answers: AskAnswer[]; places: number; readOnly: string; engine: string };

/** `GET /api/bots/asks?run=…|case=…|expert=…` — the earlier asks on one thing, newest first. */
export type AskList = { asks: Ask[] };

/** 내 말 남기기 of an ask (the person's questions only in 「내 말」; the AI's answers apart). */
export type AskKeptNote = { path: string; where: "vault" | "expert" | "data"; mine: number };

/** The line the screen shows under the ask conversation's title. */
export const ASK_READ_ONLY = "이 대화는 기록을 읽기만 합니다 — 일감을 바꾸거나, 카드를 만들거나, 파일을 고치거나, 바깥으로 보내지 않습니다.";
export const ASK_KEY_LABEL = "이 일에 대해 묻기";

export const ASK_ROUTES = {
  list: "GET /api/bots/asks?run=<id>|case=<id>|expert=<id>",
  open: "POST /api/bots/asks { about }",
  view: "GET /api/bots/asks/:id",
  keep: "POST /api/bots/asks/:id/keep",
} as const;

// ── 되살리기 ─────────────────────────────────────────────────────────────────────────────────────────

/** Where a matched word of the person's work now came from. */
export type ReviveSourceKind = "run" | "thread" | "talk";
/** Which part of a note it met. */
export type ReviveField = "title" | "alias" | "tag" | "link" | "heading";
export const REVIVE_FIELD_LABEL: Record<ReviveField, string> = { title: "제목", alias: "별칭", tag: "태그", link: "링크", heading: "소제목" };

/** The note an `old_note` topic made by rule carries (TalkTopic.note): the person's old words, quoted, never paraphrased. */
export type RevivedNote = {
  /** Vault-relative path (NFC). */
  path: string;
  /** The note's name (file name without `.md`). */
  name: string;
  /** YYYY-MM-DD (front matter `created` / `date`, else the file's time). */
  date: string;
  /** At most REVIVE_LIMITS.quoteLines lines, verbatim (a line longer than the limit is cut with 「…」). */
  lines: string[];
  /** Why this note now, one sentence built by rule. */
  why: string;
  /** The word and where it met (for the record). */
  term: string;
  field: ReviveField;
  source: ReviveSourceKind;
};

export const REVIVE_LIMITS = {
  /** Entries the walk looks at per look (files and folders). */
  entries: 4_000,
  /** Markdown files read per look. */
  notes: 600,
  /** Bytes read of one note (its head). */
  noteBytes: 64 * 1024,
  /** Bytes read per look in total. */
  totalBytes: 8 * 1024 * 1024,
  /** Folder depth. */
  depth: 12,
  /** A note is "old" when written at least this many days before now. */
  oldDays: 30,
  /** Words taken from the person's work now. */
  terms: 300,
  /** Lines quoted from the note, and the length of one. */
  quoteLines: 4,
  quoteChars: 200,
  /** How often the gateway looks for an expert by itself (when an invitation could go). */
  lookEveryHours: 24,
  /** Runs ended this many days ago or less still count as "now". */
  recentDays: 7,
} as const;

/** `GET /api/experts/revive/never` */
export type ReviveNever = { path: string; name: string; at: number };
