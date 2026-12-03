// Three pages made BY RULE from records that exist (0.5.8 unit 55c; plan § 5 B6 · E4 · D7 with its two additions; rules
// 12, 13, 14; HC-13, HC-08). The gateway never calls a model for them: every line of a page comes from a record (the run,
// its steps and journal, the approved plan, the cards, the ledger, the results, the talks), and the page carries a side
// map that names, for each of its lines, the records it came from. Where the record says nothing the page says
// 「기록에 없음」. Each page is a Markdown file a person can read without Workbench (rule 13): conclusion first, plain
// Korean, no ids, hashes or English jargon (rule 12).
//
//   넘겨주는 글 (B6)    — for a run or a project: 끝난 것 / 정한 것 / 아직 안 정한 것, then 「이어서 하려면」.
//   보여 줄 한 장 (E4)  — for one run or one repeated plan: 전에 내가 하던 단계 / 지금 내가 하는 단계 / 내가 여전히
//                         판단하는 곳 / 남은 문제. Numbers only from the person's ledger (no percentage, no "saved").
//   주간 돌아보기 (D7)  — off by default; once a week (the person's day) one page offered as ONE invitation (kind
//                         `weekly_page`, under the attention number, gone when not opened); work records followed by optional
//                         reflections written by the person; kept in the vault's inbox only when the person presses 남기기.

export type SheetKind = "handover" | "showcase" | "weekly";
export const SHEET_KINDS: readonly SheetKind[] = ["handover", "showcase", "weekly"];
export const SHEET_KIND_LABEL: Record<SheetKind, string> = { handover: "넘겨주는 글", showcase: "보여 줄 한 장", weekly: "주간 돌아보기" };
/** The one key on the run card / the project page. */
export const SHEET_KEY_LABEL: Record<Exclude<SheetKind, "weekly">, string> = { handover: "넘겨주는 글 만들기", showcase: "보여 줄 한 장" };

/** The words of a part the record says nothing about. */
export const NO_RECORD = "기록에 없음";
/** ③ of the weekly page when nothing was taken off the person this week (a valid answer, not an empty record). */
export const NOTHING_LESS = "없음";

/** What a line came from (a record a person can open). */
export type SheetSourceKind =
  | "run" | "step" | "journal" | "plan" | "question" | "card" | "ledger" | "result" | "document" | "basis" | "talk" | "proposal" | "said_first" | "hand" | "reflection";
export const SHEET_SOURCE_LABEL: Record<SheetSourceKind, string> = {
  run: "일감", step: "단계", journal: "업무일지", plan: "작전지도", question: "정할 것", card: "카드", ledger: "사람의 장부", result: "결과",
  document: "문서", basis: "근거", talk: "커피챗", proposal: "작전지도", said_first: "먼저 꺼낸 말", hand: "손댄 기록", reflection: "내가 쓴 응답",
};

/** Where a source opens on the screen (the web decides how). */
export type SheetOpen =
  | { kind: "run"; workId: string; runId: string; stepId?: string | null }
  | { kind: "document"; workId: string; artifactId: string | null; path: string }
  | { kind: "card"; cardId: string }
  | { kind: "work"; workId: string }
  | { kind: "talk"; sessionId: string }
  | null;

/** One record a line came from: its kind, its id in the gateway's records (never printed on the page), a plain label. */
export type SheetSource = { kind: SheetSourceKind; id: string; label: string; open: SheetOpen };

/** One line of the page (1-based, in the Markdown) and the records it came from. Fixed lines carry `fixed: true` and no source. */
export type SheetLine = { line: number; text: string; sources: SheetSource[]; fixed?: boolean; author?: "person" };

/** What a page is about. */
export type SheetScope =
  | { kind: "run"; workId: string; runId: string }
  | { kind: "work"; workId: string }
  | { kind: "plan"; workId: string; planKey: string; runIds: string[] }
  | { kind: "week"; from: number; until: number };

export type Sheet = {
  kind: SheetKind;
  scope: SheetScope;
  title: string;
  /** When it was made (the gateway's clock). */
  madeAt: number;
  /** The Markdown file as written (LF, ends with a newline). */
  markdown: string;
  /** The side map: every non-blank line of `markdown`, with its sources (or `fixed`). */
  lines: SheetLine[];
  /** Plain lines about the page itself (a broken template fell back to the default, …). */
  notes: string[];
  /** Present on new weekly sheets. Older saved Markdown is read verbatim. All line numbers refer to this sheet. */
  reflection?: {
    format: WeeklyFormat;
    questions: { question: string; headingLine: number }[];
    answers: WeeklyAnswer[];
  };
};

/** A page saved as a document of the project (a new revision each time; a file someone changed is never written over). */
export type SheetDocument = { path: string; name: string; artifactId: string | null; revision: number | null };
export type SheetMade = { sheet: Sheet; document: SheetDocument | null; problem: string | null };

// ── 주간 돌아보기 ───────────────────────────────────────────────────────────────────────────────────

/** The person's switch and day. Off by default; default day Friday (5), 15 시 — the PC's local time. */
export type WeeklySettings = { on: boolean; day: number; hour: number; /** When it was last turned on (no page for a week before it). */ since: number | null };
export const WEEKLY_DEFAULT: WeeklySettings = { on: false, day: 5, hour: 15, since: null };
export const WEEKDAY_LABEL = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"] as const;
/** An unopened page goes away after this long (as an unanswered 이야깃거리 does). */
export const WEEKLY_LAPSE_DAYS = 3;

export type WeeklyState = "offered" | "opened" | "kept" | "lapsed";
export type WeeklyPage = {
  id: string;
  /** The week's key: the local date (YYYY-MM-DD) of the moment it was made for. One page per week, ever. */
  week: string;
  from: number;
  until: number;
  state: WeeklyState;
  madeAt: number;
  lapseAt: number;
  openedAt: number | null;
  /** Where 남기기 wrote it (vault inbox, else Workbench's own folder), or null. */
  kept: { path: string; where: "vault" | "workbench" } | null;
  /** The attention number let it go to the messengers too (else: on the PC home only). */
  messenger: boolean;
  sheet: Sheet;
};

export type WeeklyFormat = "legacy" | "dikm";
export type WeeklyAnswer = { prompt: number; text: string; evidenceLine?: number };
export const WEEKLY_ANSWER_LIMIT = 4_000;
/** The previous filename and default remain available to existing installations. */
export const WEEKLY_TEMPLATE_FILE = "주간-돌아보기-양식.md";
export const WEEKLY_DIKM_TEMPLATE_FILE = "주간-돌아보기-양식-0.5.9.md";
export const WEEKLY_QUESTIONS_DEFAULT = ["이번 주에 끝난 것", "써 본 것", "이번 주에 내가 덜 하게 된 것", "다음 주로 넘어가는 것"] as const;
export const WEEKLY_INNER_LEGACY = [
  "X · 이번 주가 내 사고에 어떤 점을 던져 주었는가?",
  "Y · 지금의 나와 어떻게 연결되는가?",
  "Z · 앞으로 어떤 실천 · 의미로 확장될 수 있을까?",
] as const;
export const WEEKLY_TEMPLATE_LEGACY = [
  "# 주간 돌아보기 양식",
  "",
  "이 파일의 질문 문구로 주간 돌아보기 한 장을 만듭니다. 문구는 고쳐도 됩니다 — 기본 문구는 Workbench가 임시로 적은 것입니다.",
  "「네 질문」은 번호 1. 2. 3. 4. 네 줄 그대로 두고 글만 고치세요(채우는 규칙은 번호를 따릅니다). 「내면 질문」은 - 로 시작하는 줄 1–5개이며, 비워 두는 칸의 제목이 됩니다.",
  "",
  "## 네 질문",
  ...WEEKLY_QUESTIONS_DEFAULT.map((text, index) => `${index + 1}. ${text}`),
  "",
  "## 내면 질문",
  ...WEEKLY_INNER_LEGACY.map((text) => `- ${text}`),
  "",
].join("\n");
export const WEEKLY_INNER_DEFAULT = [
  "D · 이번 주 가장 많이 기록한 감각은?",
  "I · 가장 자주 등장한 개념/패턴은?",
  "K · 이번 주 “나답게” 해석한 통찰은?",
  "M · 어떤 행동/기획/조언으로 실천했는가?",
] as const;
export const WEEKLY_SOURCE = "안창현, 「DIKM Obsidian 지식관리 매뉴얼」 v1.3 · 주간 질문";
export const WEEKLY_TEMPLATE_DEFAULT = [
  "# 주간 돌아보기 양식 · Workbench 0.5.9",
  "",
  `질문 출처 · ${WEEKLY_SOURCE}`,
  "업무 기록의 네 제목은 번호 순서대로 기록과 연결됩니다. 나의 돌아보기는 네 질문 중 원하는 것만 직접 씁니다.",
  "",
  "## 이번 주 업무 기록",
  ...WEEKLY_QUESTIONS_DEFAULT.map((text, index) => `${index + 1}. ${text}`),
  "",
  "## 나의 돌아보기",
  ...WEEKLY_INNER_DEFAULT.map((text) => `- ${text}`),
  "",
].join("\n");
export type WeeklyTemplate = { format: WeeklyFormat; text: string; path: string; own: boolean; questions: string[]; inner: string[]; /** Why the default was used (a broken template), or null. */ problem: string | null };

export type WeeklyView = { settings: WeeklySettings; pages: WeeklyPage[]; archive?: { id: string; week: string }[]; template: WeeklyTemplate; next: number | null };

/**
 * Routes (the place of an action is the ROUTE's; nothing here sends a request to an engine).
 *   POST /api/bots/runs/:id/sheets/handover   → SheetMade (a new revision of the project's document)
 *   POST /api/bots/works/:id/sheets/handover  → SheetMade
 *   POST /api/bots/runs/:id/sheets/showcase   → SheetMade
 *   POST /api/bots/works/:id/sheets/showcase?plan=<key> → SheetMade (one repeated plan of the project; default: its latest)
 *   GET  /api/bots/sheets/weekly               → WeeklyView
 *   GET  /api/bots/sheets/weekly/live          → WeeklyPage[] (the invitations still offered: the PC home's rows)
 *   PUT  /api/bots/sheets/weekly/settings      { on?, day?, hour? } → WeeklyView
 *   GET  /api/bots/sheets/weekly/template      → WeeklyTemplate;  PUT { text } or { format } → WeeklyTemplate
 *   POST /api/bots/sheets/weekly/:id/open      → WeeklyPage (opened: it stays until kept or lapsed)
 *   POST /api/bots/sheets/weekly/:id/keep      { answers?: WeeklyAnswer[] } → WeeklyPage (남기기)
 * Event: `bots.changed` with `sheets: true`.
 */
export const SHEET_ROUTES = {
  runHandover: "/api/bots/runs/:id/sheets/handover",
  workHandover: "/api/bots/works/:id/sheets/handover",
  runShowcase: "/api/bots/runs/:id/sheets/showcase",
  workShowcase: "/api/bots/works/:id/sheets/showcase",
  weekly: "/api/bots/sheets/weekly",
  weeklyLive: "/api/bots/sheets/weekly/live",
  weeklySettings: "/api/bots/sheets/weekly/settings",
  weeklyTemplate: "/api/bots/sheets/weekly/template",
  weeklyOpen: "/api/bots/sheets/weekly/:id/open",
  weeklyKeep: "/api/bots/sheets/weekly/:id/keep",
} as const;

/** The messenger word typed in a run's 줄기. */
export const HANDOVER_WORD = "넘겨주는 글";
