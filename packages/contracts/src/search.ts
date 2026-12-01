// "찾는 길": one index for people (Ctrl+K) and engines (`workbench-find`). The gateway answers
// from its own records only; no model is asked.

import type { Provider, SearchResult } from "./index.ts";

/** What a search covers: everything, or one kind of record (the chips in Ctrl+K, switched with Tab). */
export type SearchScope = "all" | "project" | "session" | "document" | "decision" | "vault";

export const SEARCH_SCOPES: SearchScope[] = ["all", "project", "session", "document", "decision", "vault"];

export const SCOPE_LABEL: Record<SearchScope, string> = {
  all: "전체",
  project: "프로젝트",
  session: "대화",
  document: "문서",
  decision: "결정",
  vault: "볼트",
};

/** A scope from a query string or a command line (English or Korean names); "all" otherwise. */
export function parseSearchScope(value: string | null | undefined): SearchScope {
  const text = (value ?? "").trim().toLowerCase();
  const found = SEARCH_SCOPES.find((scope) => scope === text || SCOPE_LABEL[scope] === text);
  if (found) return found;
  if (text === "work" || text === "works" || text === "작업") return "project";
  if (text === "sessions" || text === "세션") return "session";
  if (text === "documents" || text === "doc" || text === "docs") return "document";
  if (text === "decisions" || text === "질문") return "decision";
  if (text === "note" || text === "notes" || text === "노트") return "vault";
  return "all";
}

/**
 * What one index entry is. Work titles, session titles, requests, replies, plans, attachment
 * names, documents and vault notes come from the gateway today; decisions, open questions and
 * events are for the project layer to add through the same index (see search-index.ts `put`).
 */
export type SearchKind = "work" | "session" | "user" | "assistant" | "plan" | "attachment" | "document" | "note" | "decision" | "question" | "event";

export const SEARCH_KIND_LABEL: Record<SearchKind, string> = {
  work: "프로젝트",
  session: "대화",
  user: "요청",
  assistant: "답",
  plan: "계획",
  attachment: "첨부",
  document: "문서",
  note: "노트",
  decision: "결정",
  question: "열린 질문",
  event: "기록",
};

/** One found record, with where it is and a stretch of its text around the match. */
export type FoundHit = {
  /** The index entry's key (`item:<session>:<item>`, `doc:<artifact>`, `work:<id>`, `note:<path>`…). */
  key: string;
  kind: SearchKind;
  scope: Exclude<SearchScope, "all">;
  workId: string | null;
  sessionId: string | null;
  itemId: string | null;
  artifactId: string | null;
  /** A vault note's vault-relative path, or a document's file. */
  path: string | null;
  /** What the row is called: work title, session name, document or note title. */
  title: string;
  /** Matched character ranges within `title`. */
  titleRanges: [number, number][];
  at: number | null;
  /** The engine of the session it belongs to (for a document: of the session that made its latest revision). */
  provider: Provider | null;
  /** The session it belongs to, by name (a document: the session that made its latest revision). */
  sessionTitle: string | null;
  /** Document revision shown (the latest). */
  revision: number | null;
  snippet: string;
  /** Matched character ranges within `snippet`. */
  ranges: [number, number][];
  score: number;
  /** Fast Find's original rank tier (4 means partial terms) and matched field. */
  tier?: number;
  badge?: string;
  heading?: { text: string; line: number; level: number } | null;
  line?: number | null;
  /** UTF-16 offset of the matching chunk in a long original message. */
  chunkOffset?: number;
  /**
   * A document whose latest revision an engine made: the reply of that turn. A matching reply
   * also keeps its standalone conversation result and original message location.
   */
  answer: { sessionId: string; itemId: string; at: number; snippet: string; ranges: [number, number][]; matched: boolean } | null;
  /** A plan's decision, a note's folder… shown after the kind. */
  detail: string | null;
  /** 0.5.7, relevance style: further places in the same source (at most two), as `snippet`/`ranges`. */
  excerpts?: { snippet: string; ranges: [number, number][] }[];
};

/** Hits of one work/section (or the vault); `total` counts every hit in this group. */
export type FoundGroup = {
  /** Opaque paging identity. Default search prefixes the work id with its section. */
  key: string;
  /** Default search separates original conversation text from other records before paging. */
  section?: "conversation" | "other";
  workId: string | null;
  title: string;
  /** App folders above the work, top first. */
  trail: string[];
  total: number;
  hits: FoundHit[];
  /** The score of its best hit; section and native tier also determine group order. */
  best: number;
};

/**
 * A page of a search: default all-content search groups conversation text before other records,
 * then by work within each section. Explicit scopes/filesOnly group only by work.
 * Grouped (`group` null): `offset`/`limit` count groups, each with its best `per` hits. One group
 * (`group` set): `offset`/`limit` count that group's hits. The fields of `SearchResult` stay for
 * older callers.
 */
export type SearchPage = SearchResult & {
  engine?: "fast-find";
  progress?: { phase: "idle" | "indexing" | "ready" | "error"; indexed: number; total: number; error: string | null };
  /** Optional decision-model ordering of the visible file hits inside their project groups. */
  reranked?: boolean;
  scope: SearchScope;
  /** Distinct source rows in this scope, including a document's matching conversation reply. */
  total: number;
  /** Groups in this scope. */
  groupsTotal: number;
  /** Distinct projects in this scope, regardless of how many sections contain them. */
  worksTotal?: number;
  /** Hits per scope, for the chips. */
  counts: Record<SearchScope, number>;
  offset: number;
  limit: number;
  group: string | null;
  groups: FoundGroup[];
  /** The words searched for after Korean particles were taken off (shown when they differ). */
  terms: string[];
  /** 0.5.7: the style that produced this page ("fast" when absent). */
  style?: SearchStyle;
  /** 0.5.7: the relevance style was asked for but the installed search worker does not have it yet. */
  styleUnavailable?: boolean;
  /**
   * 0.5.7: what a rule of this search left out that would match (counted only when few were found):
   * archived conversations/works (보관 포함 off) and other projects (a project scope set).
   */
  leftOut?: { archived: number; otherProjects: number } | null;
  /** 0.5.7: the vault is larger than the walk's bound: only its first N entries (files and folders) are found. */
  vaultCapped?: number;
};

/** 0.5.7: "fast" — Fast Find tiers (title, headings, body); "relevance" — one relevance over all fields (꼼꼼히 찾기). */
export type SearchStyle = "fast" | "relevance";
export const SEARCH_STYLE_LABEL: Record<SearchStyle, string> = { fast: "빠르게 찾기 (제목 우선)", relevance: "꼼꼼히 찾기 (본문까지 관련도순)" };

const LONE_JAMO = /[\u1100-\u11ff\u3131-\u318e\ua960-\ua97f\ud7b0-\ud7ff]+$/u;

/**
 * 0.5.7, search as you type: what a search field's text is searched as. A Korean consonant or vowel
 * still alone at the end (검ㅅ, ㄱ) is left out; `typing`: the last word is still being typed (no
 * space after it, not a "quoted phrase" or a filter) — it then matches as a beginning, and a last
 * Hangul syllable also as what it may still become (검새 → 검색).
 */
export function searchNeedle(text: string): { query: string; typing: boolean } {
  // Composed first: a decomposed (NFD) syllable is not a lone consonant or vowel.
  const typed = text.normalize("NFC").replace(LONE_JAMO, "");
  const query = typed.trim();
  const ended = !query || /\s$/u.test(typed) || /"$/u.test(query);
  const last = query.split(/\s+/u).at(-1) ?? "";
  const filter = /^[-#[]|^[\p{L}]+:/u.test(last);
  return { query, typing: !ended && !filter };
}

export type SearchRequest = {
  q: string;
  scope?: SearchScope;
  offset?: number;
  limit?: number;
  per?: number;
  group?: string | null;
  archived?: boolean;
  provider?: Provider | null;
  folderId?: string | null;
  workId?: string | null;
  mode?: "all" | "filesOnly";
  properties?: { key: string; value?: string | null }[];
  partial?: boolean;
  /** 0.5.7: the last word is still being typed (see `searchNeedle`). */
  typing?: boolean;
  /** 0.5.7: the search style (default "fast"). */
  style?: SearchStyle;
};

export type SearchPreview = {
  key: string;
  found: boolean;
  text?: string;
  startLine?: number;
  targetLine?: number;
  totalLines?: number;
  truncated?: boolean;
};

export type SearchRelated = { hit: FoundHit; reason: string };
