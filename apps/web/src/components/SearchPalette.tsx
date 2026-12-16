import { docsSplit } from "../shelf.ts";
import { searchNeedle, SEARCH_STYLE_LABEL, withParticle } from "@workbench/contracts";
import { useSearchStyle } from "../search-style.ts";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ItemIcon, itemKindOf } from "./ItemIcon.tsx";
import {
  FORMAT_LABEL,
  PROVIDER_LABEL,
  SCOPE_LABEL,
  SEARCH_KIND_LABEL,
  SEARCH_SCOPES,
  type Artifact,
  type FoundGroup,
  type FoundHit,
  type PkmView,
  type Provider,
  type SearchPage,
  type SearchScope,
  type SearchPreview,
  type SearchRelated,
  type Session,
  type Work,
} from "@workbench/contracts";
import { displayHeading, keyLabel } from "../../../../third_party/fast-find/adapter/ui.ts";
import { FastFindPreview } from "./FastFindPreview.tsx";
import { captureSurfaceFocus } from "./controls/focus-scope.ts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import type { PaneItem } from "../panes.ts";
import { ago } from "../format.ts";
import { sessionHidden } from "../tree.ts";
import { EngineMark } from "./EngineMark.tsx";
import { Icon, type IconName } from "./Icon.tsx";
import { Select } from "./ui/Select.tsx";
import { layerOwns } from "./ui/layers.ts";
import { lookStyle, NEUTRAL_LOOK, useAppearance } from "../appearance.ts";
import "../styles/search.css";

// Ctrl+K: one place to find anything ("찾는 길") — works, sessions, requests, replies, plans,
// documents and vault notes from the gateway's index (no model is asked), grouped by work with
// totals, and commands. Tab switches the scope chips, ↑↓ choose, Enter opens (a message hit opens
// its conversation at that message), Shift+Enter opens a work's project page when the app offers
// one, Esc closes. Ctrl+Shift+F opens the same box for contents only.

/** `aliases`: other words that find the command (a former name, e.g. "홈" for 지금). */
export type PaletteCommand = { id: string; label: string; aliases?: string[]; icon: IconName; hint?: string; run: () => void };

const commandMatches = (command: PaletteCommand, needle: string) => includes(command.label, needle) || (command.aliases ?? []).some((alias) => includes(alias, needle));

/** Ctrl+K (titles, contents and commands) or Ctrl+Shift+F (contents only). */
export type PaletteMode = "palette" | "content";

type Entry =
  | { key: string; kind: "hit"; hit: FoundHit }
  | { key: string; kind: "group-more"; group: FoundGroup }
  | { key: string; kind: "more"; label: string }
  | { key: string; kind: "back"; title: string }
  | { key: string; kind: "session"; session: Session }
  | { key: string; kind: "command"; command: PaletteCommand };

type Section = { key: string; label: ReactNode; count?: number; entries: Entry[]; sourceSection?: FoundGroup["section"]; startSection?: boolean };
const SECTION_LABEL = { conversation: "대화 내용", other: "문서·프로젝트·노트" };

/** A snippet with its matches marked. */
export function Marked({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [from, to] of ranges) {
    if (from < at) continue;
    if (from > at) parts.push(text.slice(at, from));
    parts.push(<mark key={from}>{text.slice(from, to)}</mark>);
    at = to;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

const includes = (text: string | null | undefined, needle: string) => Boolean(text && text.toLowerCase().includes(needle));
const MESSAGE = new Set<FoundHit["kind"]>(["user", "assistant", "plan", "attachment"]);
const ICON: Partial<Record<FoundHit["kind"], IconName>> = { work: "project", document: "file", note: "book", decision: "bulb", question: "help", event: "clock" };
const GROUPS_PER_PAGE = 8;
const HITS_PER_GROUP = 3;
/** One opened group ("모두 보기") loads all its hits, this many per request. */
const HITS_PER_PAGE = 100;
/** "더 보기" at the bottom loads all remaining groups, this many per request. */
const GROUPS_PER_MORE = 40;

/** The saved-view query a search becomes ("보기로 저장"): its scope as `kind:`, then its words. Null: no view kind (결정). */
export function viewQueryFor(query: string, scope: SearchScope): string | null {
  const kind: Record<SearchScope, string | null> = { all: "", project: "kind:work", session: "kind:session", document: "kind:page", vault: "kind:note", decision: null };
  const prefix = kind[scope];
  if (prefix === null || !query.trim()) return null;
  return [prefix, query.trim()].filter(Boolean).join(" ");
}

/** The entries row class: message hits keep `kind-hit` (checks and older styles rely on it). */
function rowKind(entry: Entry) {
  if (entry.kind !== "hit") return entry.kind === "group-more" || entry.kind === "back" ? "more" : entry.kind;
  const kind = entry.hit.kind;
  return MESSAGE.has(kind) ? "hit" : kind === "document" ? "doc" : kind === "session" || kind === "work" || kind === "note" ? kind : "record";
}

/** 0.6.4 W6: who said a hit inside a conversation (data-role), and the mark in words beside the conversation's name. */
export type HitRole = "user" | "assistant" | "log";
export function hitRole(hit: Pick<FoundHit, "kind">): HitRole | null {
  if (hit.kind === "user") return "user";
  if (hit.kind === "assistant") return "assistant";
  if (hit.kind === "plan" || hit.kind === "event") return "log";
  return null;
}
export const ROLE_MARK: Record<HitRole, string> = { user: "내 요청", assistant: "AI 답", log: "실행 기록" };
/** The row of filters over what is already found: 전체 · 내 요청 · AI 답 · 문서. */
type WhoFilter = "all" | "user" | "assistant" | "document";
const WHO_FILTERS: { value: WhoFilter; label: string }[] = [{ value: "all", label: "전체" }, { value: "user", label: "내 요청" }, { value: "assistant", label: "AI 답" }, { value: "document", label: "문서" }];
const passes = (hit: FoundHit, filter: WhoFilter) => filter === "all" || (filter === "document" ? hit.kind === "document" : hitRole(hit) === filter);

function who(hit: FoundHit) {
  if (hit.kind === "user") return "내 요청";
  if (hit.kind === "assistant") return hit.provider ? PROVIDER_LABEL[hit.provider] : "답";
  if (hit.kind === "plan") return hit.detail ? `계획 · ${hit.detail}` : "계획";
  if (hit.kind === "attachment") return "첨부";
  return null;
}

export function SearchPalette({
  api,
  state,
  commands,
  mode = "palette",
  onOpenSession,
  onOpenHit,
  onOpenWork,
  onOpenDoc,
  onOpenNote,
  onOpenView,
  onOpenProject,
  onOpenRight,
  onClose,
  initialQuery = "",
}: {
  api: Api;
  state: State;
  commands: PaletteCommand[];
  mode?: PaletteMode;
  onOpenSession: (session: Session) => void;
  onOpenHit: (session: Session, itemId: string) => void;
  onOpenWork: (work: Work) => void;
  onOpenDoc: (artifact: Artifact) => void;
  /** A vault note found (read-only view). */
  onOpenNote?: (path: string, location?: { line: number; heading?: string }) => void;
  /** A view just saved from this search ("보기로 저장"). */
  onOpenView?: (viewId: string) => void;
  /** Shift+Enter on a work: its project page (absent: the work opens as with Enter). */
  onOpenProject?: (work: Work) => void;
  /** Alt+Enter: the hit opens in the right pane (two panes; absent in a session window). */
  onOpenRight?: (item: PaneItem) => void;
  onClose: () => void;
  /** What was typed in the top bar's search field before the palette opened (release unit A). */
  initialQuery?: string;
}) {
  const { appTheme } = useAppearance();
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<SearchScope>("all");
  const [whoFilter, setWhoFilter] = useState<WhoFilter>("all");
  const [provider, setProvider] = useState<Provider | null>(null);
  const [archived, setArchived] = useState(false);
  const [filesOnly, setFilesOnly] = useState(false);
  const [workId, setWorkId] = useState<string | null>(null);
  const [propertyKey, setPropertyKey] = useState("");
  const [propertyValue, setPropertyValue] = useState("");
  const [propertyFilter, setPropertyFilter] = useState<{ key: string; value?: string } | null>(null);
  const [composing, setComposing] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [sourcePreview, setSourcePreview] = useState<SearchPreview | null>(null);
  const [related, setRelated] = useState<SearchRelated[]>([]);
  const [pages, setPages] = useState<SearchPage[]>([]);
  const [group, setGroup] = useState<{ key: string; title: string; section?: FoundGroup["section"] } | null>(null);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [focus, setFocus] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const [restoreFocus] = useState(() => captureSurfaceFocus());
  const cancelled = useRef(true);
  const closeForOpen = () => { cancelled.current = false; onClose(); };
  useEffect(() => () => { if (cancelled.current) restoreFocus(); }, [restoreFocus]);
  const list = useRef<HTMLDivElement>(null);
  const content = mode === "content";
  const commandMode = !content && query.startsWith(">");
  // Search as you type (0.5.7): the field's text as shown, also while a Korean syllable is still
  // being composed; a consonant or vowel alone at the end is left out, and the last word still
  // being typed matches as a beginning (contracts searchNeedle).
  const typed = commandMode ? { query: query.slice(1).trim(), typing: false } : searchNeedle(query);
  const needle = typed.query;
  const typing = typed.typing;
  const [style, setStyle] = useSearchStyle();
  const lowerNeedle = needle.toLowerCase();
  const first = pages[0] ?? null;
  const searchRun = useRef(0), rankController = useRef<AbortController | null>(null);
  const canRank = (page: SearchPage) => page.groups.flatMap(value => value.hits).filter(hit => hit.kind === "document" || hit.kind === "note").length > 1;

  useEffect(() => {
    const field = input.current;
    field?.focus();
    // Typing goes on after what the top bar's field passed on.
    if (field && initialQuery) field.setSelectionRange(field.value.length, field.value.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Another query, scope or filter leaves an opened group and an old notice behind.
  useEffect(() => {
    setGroup(null);
    setNotice(null);
  }, [needle, scope, provider, archived, workId, filesOnly, propertyFilter]);

  const searchOptions = { scope, provider, archived, workId, mode: filesOnly ? "filesOnly" as const : "all" as const,
    properties: propertyFilter ? [propertyFilter] : [], partial: true, typing, style };
  const request = (offset: number, rerank = false, signal?: AbortSignal, groups = GROUPS_PER_PAGE) =>
    api.search(needle, { ...searchOptions, legacy: false, offset, rerank, ...(group ? { group: group.key, limit: HITS_PER_PAGE } : { limit: groups, per: HITS_PER_GROUP }) }, signal);
  // The same search answered again (indexing, a changed source): the selected row stays selected.
  const view = JSON.stringify([needle, typing, style, scope, provider, archived, workId, filesOnly, propertyFilter, group?.key ?? null]);
  const shownView = useRef(""), keepSelection = useRef(false), selectedKey = useRef<string | null>(null);

  // No artificial typing delay. IME composition, stale replies and cancellation are local to
  // this palette; background AI and other windows keep their independent worker requests.
  const sourceVersion = `${state.pkm.vault ?? 0}|${Object.values(state.artifacts).map(a => `${a.id}:${a.revision}`).join(",")}|${Object.values(state.sessions).map(v => `${v.id}:${v.status}:${v.previewAt}`).join(",")}`;
  useEffect(() => {
    ++searchRun.current;
    // No gate while a Korean syllable is composed: every change of the field is searched (the
    // previous list stays until the new answer arrives; stale answers are dropped below).
    if (commandMode || !needle) { setPages([]); setSearching(false); shownView.current = ""; return; }
    setSearching(true); setLoadingMore(false);
    let cancelled = false, timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController(); rankController.current = controller;
    const run = async () => {
      try {
        const page = await request(0, false, controller.signal);
        if (cancelled) return;
        keepSelection.current = shownView.current === view; shownView.current = view;
        setPages([page]);
        // One group opened ("모두 보기"): all its hits follow at once, page after page.
        const total = group ? page.groups[0]?.total ?? 0 : 0;
        for (let have = page.groups[0]?.hits.length ?? 0, shown = [page]; group && have < total && have < 5000;) {
          const next = await request(have, false, controller.signal);
          if (cancelled) return;
          const count = next.groups[0]?.hits.length ?? 0;
          if (!count) break;
          have += count; shown = [...shown, next]; keepSelection.current = true; setPages(shown);
        }
        if (page.progress?.phase === "indexing") timer = setTimeout(() => void run(), 250);
      } catch (error) {
        if (!cancelled) { setPages([]); setNotice(error instanceof Error ? error.message : "검색을 불러오지 못했습니다."); }
      } finally { if (!cancelled) setSearching(false); }
    };
    void run();
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [api, needle, typing, style, scope, provider, archived, workId, filesOnly, propertyFilter, group, commandMode, sourceVersion]);

  const groupHits = group ? pages.flatMap((page) => page.groups[0]?.hits ?? []) : [];
  const shownGroups = group ? 0 : pages.reduce((count, page) => count + page.groups.length, 0);

  /** "더 보기": all the remaining groups (or the open group's remaining hits), added below. */
  const more = () => {
    if (!first || loadingMore) return;
    const run = searchRun.current, signal = rankController.current?.signal;
    const wanted = group ? (first.groups[0]?.total ?? 0) : first.groupsTotal;
    setLoadingMore(true);
    void (async () => {
      for (let have = group ? groupHits.length : shownGroups; have < wanted;) {
        const page = await request(have, false, signal, GROUPS_PER_MORE);
        if (searchRun.current !== run) return;
        const count = group ? page.groups[0]?.hits.length ?? 0 : page.groups.length;
        if (!count) return;
        have += count; keepSelection.current = true;
        setPages(current => [...current, page]);
      }
    })().catch(() => undefined).finally(() => setLoadingMore(false));
  };

  const sections = useMemo((): Section[] => {
    if (commandMode) {
      return [{ key: "commands", label: "명령", entries: commands.filter((command) => commandMatches(command, lowerNeedle) || !lowerNeedle).map((command) => ({ key: `c:${command.id}`, kind: "command" as const, command })) }];
    }
    if (!needle) {
      if (content) return [];
      // Before typing: recent conversations, then the commands.
      const recent = Object.values(state.sessions)
        .filter((session) => !sessionHidden(state, session) && (!provider || session.provider === provider))
        .sort((a, b) => (b.previewAt ?? b.updatedAt) - (a.previewAt ?? a.updatedAt))
        .slice(0, 8);
      return [
        { key: "recent", label: "최근 대화", entries: recent.map((session) => ({ key: `s:${session.id}`, kind: "session" as const, session })) },
        { key: "commands", label: "명령", entries: commands.slice(0, 6).map((command) => ({ key: `c:${command.id}`, kind: "command" as const, command })) },
      ].filter((section) => section.entries.length);
    }
    const out: Section[] = [];
    if (group) {
      const total = first?.groups[0]?.total ?? 0;
      // The line above already names the work and its total.
      out.push({
        key: "group",
        label: null,
        sourceSection: group.section,
        startSection: true,
        entries: [
          { key: "back", kind: "back", title: group.title },
          ...groupHits.map((hit) => ({ key: `h:${hit.key}`, kind: "hit" as const, hit })),
          ...(first && groupHits.length < total ? [{ key: "more", kind: "more" as const, label: `더 보기 · ${total - groupHits.length}건 더` }] : []),
        ],
      });
      return out;
    }
    let previousSection: FoundGroup["section"];
    for (const found of pages.flatMap((page) => page.groups)) {
      out.push({
        key: `g:${found.key}`,
        sourceSection: found.section,
        startSection: found.section !== previousSection,
        label: found.trail.length ? (
          <>
            <span className="search-trail">{found.trail.join(" › ")} › </span>
            {found.title}
          </>
        ) : (
          found.title
        ),
        count: found.total,
        entries: [
          ...found.hits.map((hit) => ({ key: `h:${hit.key}`, kind: "hit" as const, hit })),
          ...(found.total > found.hits.length ? [{ key: `gm:${found.key}`, kind: "group-more" as const, group: found }] : []),
        ],
      });
      previousSection = found.section;
    }
    if (first && shownGroups < first.groupsTotal) {
      out.push({ key: "more", label: null, entries: [{ key: "more", kind: "more", label: `더 보기 · ${first.groupsTotal - shownGroups}${first.groups.some(group => group.section) ? "개 구역" : "곳"} 더` }] });
    }
    if (!content) {
      const matching = commands.filter((command) => commandMatches(command, lowerNeedle)).slice(0, 4);
      if (matching.length) out.push({ key: "commands", label: "명령", entries: matching.map((command) => ({ key: `c:${command.id}`, kind: "command" as const, command })) });
    }
    return out;
  }, [state, commands, needle, lowerNeedle, commandMode, content, pages, group, groupHits, shownGroups, first, provider]);

  // 0.6.4 W6: 내 요청 · AI 답 · 문서 narrow what is already found (no new search); a group left with no hit goes.
  const shownSections = useMemo(() => whoFilter === "all" || !needle || commandMode ? sections : sections.flatMap((section) => {
    const hasHits = section.entries.some((entry) => entry.kind === "hit");
    if (!hasHits) return section.key === "more" ? [section] : [];
    const entries = section.entries.filter((entry) => entry.kind !== "hit" || passes(entry.hit, whoFilter));
    return entries.some((entry) => entry.kind === "hit") ? [{ ...section, entries }] : [];
  }), [sections, whoFilter, needle, commandMode]);
  const flat = shownSections.flatMap((section) => section.entries);
  useEffect(() => setFocus(0), [needle, scope, provider, archived, workId, filesOnly, propertyFilter, group, style, whoFilter]);
  // A refreshed answer to the same search keeps the selected row (it does not jump on each refresh).
  useEffect(() => {
    if (!keepSelection.current) return;
    keepSelection.current = false;
    const at = selectedKey.current ? flat.findIndex((entry) => entry.key === selectedKey.current) : -1;
    if (at >= 0 && at !== focus) setFocus(at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages]);
  useEffect(() => { selectedKey.current = flat[Math.min(focus, flat.length - 1)]?.key ?? null; });
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(".palette-entry.focused")?.scrollIntoView({ block: "nearest" });
  }, [focus]);
  const current = flat[Math.min(focus, flat.length - 1)];
  const selectedHit = current?.kind === "hit" ? current.hit : null;
  useEffect(() => {
    setSourcePreview(null); setRelated([]);
    if (!selectedHit) return;
    let cancelled = false; const controller = new AbortController();
    void api.searchDetail<SearchPreview>("preview", selectedHit, searchOptions, controller.signal).then(value => {
      if (!cancelled) setSourcePreview(value);
    }).catch(() => {});
    void api.searchDetail<SearchRelated[]>("related", selectedHit, searchOptions, controller.signal).then(value => {
      if (!cancelled) setRelated(value);
    }).catch(() => {});
    return () => { cancelled = true; controller.abort(); };
  }, [api, selectedHit?.key, selectedHit?.line, selectedHit?.chunkOffset, scope, provider, archived, workId, propertyFilter, sourceVersion, first?.progress?.phase]);

  const openHit = (hit: FoundHit, shift: boolean) => {
    void api.searchOpen(hit.key, needle, searchOptions).catch(() => {});
    const work = hit.workId ? state.works[hit.workId] : undefined;
    const session = hit.sessionId ? state.sessions[hit.sessionId] : undefined;
    if (hit.kind === "work") {
      if (!work) return;
      closeForOpen();
      if (shift && onOpenProject) onOpenProject(work);
      else onOpenWork(work);
      return;
    }
    if (hit.kind === "document") {
      const artifact = hit.artifactId ? state.artifacts[hit.artifactId] : undefined;
      if (!artifact) return;
      closeForOpen();
      onOpenDoc(artifact);
      return;
    }
    if (hit.kind === "note") {
      if (!hit.path || !onOpenNote) return;
      closeForOpen();
      onOpenNote(hit.path, { line: sourcePreview?.key === hit.key ? sourcePreview.targetLine ?? 0 : hit.line ?? 0, heading: hit.heading?.text });
      return;
    }
    if (hit.kind === "session" && session) {
      closeForOpen();
      onOpenSession(session);
      return;
    }
    if (session && hit.itemId) {
      closeForOpen();
      onOpenHit(session, hit.itemId);
      return;
    }
    if (work) {
      closeForOpen();
      if (onOpenProject) onOpenProject(work);
      else onOpenWork(work);
    }
  };

  /** What a hit is as something a pane shows: its session, document, note, work or project. */
  const paneItemOf = (hit: FoundHit): PaneItem | null => {
    if (hit.kind === "document" && hit.artifactId) return { kind: "doc", id: hit.artifactId };
    if (hit.kind === "note" && hit.path) return { kind: "note", path: hit.path, location: { line: sourcePreview?.key === hit.key ? sourcePreview.targetLine ?? 0 : hit.line ?? 0, heading: hit.heading?.text } };
    if (hit.kind === "work" && hit.workId) return { kind: "work", id: hit.workId };
    if (hit.sessionId && state.sessions[hit.sessionId]) return { kind: "session", id: hit.sessionId };
    if (hit.workId) return { kind: "project", id: hit.workId };
    return null;
  };

  const openRight = (entry: Entry | undefined) => {
    const item = entry?.kind === "hit" ? paneItemOf(entry.hit) : null;
    if (!item || !onOpenRight) return open(entry);
    if (entry?.kind === "hit") void api.searchOpen(entry.hit.key, needle, searchOptions).catch(() => {});
    closeForOpen();
    onOpenRight(item);
  };

  const open = (entry: Entry | undefined, shift = false) => {
    if (!entry) return;
    // Actions inside the box keep the typing (and Esc, Tab, arrows) in its input.
    input.current?.focus();
    switch (entry.kind) {
      case "hit":
        return openHit(entry.hit, shift);
      case "group-more":
        setGroup({ key: entry.group.key, title: entry.group.title, section: entry.group.section });
        return;
      case "more":
        return more();
      case "back":
        setGroup(null);
        return;
      case "session":
        closeForOpen();
        return onOpenSession(entry.session);
      case "command":
        closeForOpen();
        return entry.command.run();
    }
  };

  const viewQuery = viewQueryFor(needle, scope);
  const saveView = () => {
    if (!viewQuery) return;
    api
      .request<PkmView>("PUT", "/api/pkm/views", { name: needle.slice(0, 60), query: viewQuery, groupBy: null })
      .then((view) => {
        if (onOpenView) {
          closeForOpen();
          onOpenView(view.id);
        } else setNotice(`보기 ${withParticle(`「${view.name}」`, "으로/로")} 저장했습니다.`);
      })
      .catch((error: unknown) => setNotice(`보기로 저장하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`));
  };

  const switchScope = (step: number) => {
    const index = SEARCH_SCOPES.indexOf(scope);
    setScope(SEARCH_SCOPES[(index + step + SEARCH_SCOPES.length) % SEARCH_SCOPES.length]!);
  };

  const placeOf = (workId: string | null) => (workId ? (state.works[workId]?.title ?? "") : "");

  const hitIcon = (hit: FoundHit) =>
    hit.provider && (MESSAGE.has(hit.kind) || hit.kind === "session") ? (
      <EngineMark provider={hit.provider} size={15} className="palette-icon" />
    ) : (() => {
      // Items (projects, documents, conversations, web pages) wear the item icons; other hits keep their line icon.
      const name = ICON[hit.kind] ?? (hit.kind === "session" ? "chat" : "file");
      const kind = itemKindOf(name);
      return kind ? <ItemIcon kind={kind} size={16} className="palette-icon" /> : <Icon name={name} size={16} className="palette-icon" />;
    })();

  const hitMeta = (hit: FoundHit) => {
    const when = hit.at ? ago(hit.at) : "";
    if (hit.kind === "document") return [`${SEARCH_KIND_LABEL.document} r${hit.revision ?? "?"}`, hit.provider ? `${PROVIDER_LABEL[hit.provider]}가 만듦` : null, when].filter(Boolean).join(" · ");
    if (hit.kind === "note") return [SEARCH_KIND_LABEL.note, hit.detail].filter(Boolean).join(" · ");
    if (hit.kind === "work") return SEARCH_KIND_LABEL.work;
    return [SEARCH_KIND_LABEL[hit.kind], when].filter(Boolean).join(" · ");
  };

  const line = (entry: Entry) => {
    switch (entry.kind) {
      case "hit": {
        const hit = entry.hit;
        const role = hitRole(hit);
        const speaker = role ? null : who(hit);
        return (
          <>
            {hitIcon(hit)}
            <span className="palette-title">
              <Marked text={hit.title} ranges={hit.titleRanges} />
            </span>
            {role ? <span className="palette-role" data-role={role}>{ROLE_MARK[role]}</span> : null}
            <span className="palette-meta">{hitMeta(hit)}{hit.badge ? ` · ${{ Title: "제목", Alias: "별칭", H1: "제목줄", H2: "제목줄", H3: "제목줄", Body: "본문", Property: "속성", Tag: "태그", Path: "경로", Link: "링크" }[hit.badge] ?? hit.badge}` : ""}{hit.tier === 4 ? " · 부분 일치" : ""}</span>
            {hit.heading && <span className="search-heading">{displayHeading(hit.heading.text)}</span>}
            {hit.snippet && hit.snippet !== hit.title ? (
              <span className="palette-snippet">
                {speaker ? <span className="palette-who">{speaker}</span> : null}
                <Marked text={hit.snippet} ranges={hit.ranges} />
              </span>
            ) : null}
            {hit.excerpts?.map((excerpt, at) => <span key={at} className="palette-snippet search-more-excerpt"><Marked text={excerpt.snippet} ranges={excerpt.ranges} /></span>)}
          </>
        );
      }
      case "group-more":
        return (
          <>
            <Icon name="list" size={15} className="palette-icon" />
            <span className="palette-title search-more-label">{entry.group.section === "conversation" ? "이 작업의 대화" : entry.group.section ? "이 구역에서" : "이 작업에서"} {entry.group.total - entry.group.hits.length}건 더 · 모두 보기</span>
          </>
        );
      case "more":
        return (
          <>
            <Icon name="chevronDown" size={15} className="palette-icon" />
            <span className="palette-title search-more-label">{loadingMore ? "불러오는 중…" : entry.label}</span>
          </>
        );
      case "back":
        return (
          <>
            <Icon name="arrowLeft" size={15} className="palette-icon" />
            <span className="palette-title search-more-label">모든 결과로</span>
          </>
        );
      case "session":
        return (
          <>
            <EngineMark provider={entry.session.provider} size={15} className="palette-icon" />
            <span className="palette-title">{entry.session.purpose}</span>
            <span className="palette-meta">
              {placeOf(entry.session.workId)} · {ago(entry.session.previewAt ?? entry.session.updatedAt)}
            </span>
          </>
        );
      case "command":
        return (
          <>
            <Icon name={entry.command.icon} size={16} className="palette-icon" />
            <span className="palette-title">{entry.command.label}</span>
            {entry.command.hint ? <span className="palette-meta">{entry.command.hint}</span> : null}
          </>
        );
    }
  };

  const preview = () => {
    if (!current) {
      if (needle && searching) return <div className="palette-preview-empty">찾는 중…</div>;
      if (needle) return <div className="palette-preview-empty">찾은 것이 없습니다.</div>;
      return (
        <div className="palette-preview-empty">
          {content ? "대화·답·계획·문서·볼트 노트의 내용을 찾습니다. Tab으로 범위를 바꿉니다." : "작업·대화 이름과 내용·문서·볼트 노트를 찾습니다. Tab으로 범위를 바꾸고, > 로 시작하면 명령입니다."}
        </div>
      );
    }
    if (current.kind === "hit") {
      const hit = current.hit;
      const session = hit.sessionId ? state.sessions[hit.sessionId] : undefined;
      const artifact = hit.artifactId ? state.artifacts[hit.artifactId] : undefined;
      const work = hit.workId ? state.works[hit.workId] : undefined;
      const foot =
        hit.kind === "work"
          ? onOpenProject
            ? "Enter 작업 열기 · Shift+Enter 프로젝트"
            : "Enter 작업 열기"
          : hit.kind === "document"
            ? "Enter 문서 열기"
            : hit.kind === "note"
              ? "Enter 노트 열기(읽기 전용)"
              : hit.kind === "session"
                ? "Enter 대화 열기"
                : hit.itemId
                  ? "Enter 이 메시지로 이동"
                  : "Enter 열기";
      return (
        <>
          <div className="palette-preview-head">
            {hitIcon(hit)} {hit.title}
            <span className="muted">
              {" "}
              · {hit.kind === "document" && artifact ? `${FORMAT_LABEL[artifact.format]} r${hit.revision ?? artifact.revision}` : SEARCH_KIND_LABEL[hit.kind]}
              {/* 0.6.3 D: found in both; an AI work file says so. */}
              {hit.kind === "document" && artifact?.shelf?.place === "work" && docsSplit() ? <span className="search-work-file"> · AI 작업 산출물</span> : null}
            </span>
          </div>
          {hit.snippet ? (
            <div className="palette-preview-hit current">
              {who(hit) ? (
                <div className="palette-preview-who">
                  {who(hit)}
                  {hit.at ? ` · ${ago(hit.at)}` : ""}
                </div>
              ) : null}
              <Marked text={hit.snippet} ranges={hit.ranges} />
              {hit.excerpts?.map((excerpt, at) => <div key={at} className="search-more-excerpt"><Marked text={excerpt.snippet} ranges={excerpt.ranges} /></div>)}
            </div>
          ) : session?.preview && hit.kind === "session" ? (
            <div className="palette-preview-hit">{session.preview}</div>
          ) : null}
          {hit.answer ? (
            <div className="palette-preview-hit search-answer">
              <div className="palette-preview-who">
                이 문서를 만든 답 · {hit.provider ? PROVIDER_LABEL[hit.provider] : ""} · {hit.sessionTitle ?? ""}
              </div>
              {hit.answer.snippet ? <Marked text={hit.answer.snippet} ranges={hit.answer.ranges} /> : null}
            </div>
          ) : null}
          {hit.kind === "document" && artifact ? <div className="palette-preview-path mono">{artifact.path}</div> : null}
          {hit.kind === "note" && hit.path ? <div className="palette-preview-path mono">볼트 › {hit.path}</div> : null}
          {hit.kind === "work" && work ? <div className="palette-preview-path mono">{work.cwd}</div> : null}
          {MESSAGE.has(hit.kind) && work ? <div className="palette-preview-path">{work.title}</div> : null}
          {sourcePreview?.key === hit.key ? <FastFindPreview value={sourcePreview} query={needle} /> : <div className="muted">본문 불러오는 중…</div>}
          {related.length > 0 && <div className="search-related" aria-label="관련 항목">
            <div className="palette-preview-who">제목이 비슷한 항목</div>
            {related.map(value => <button key={value.hit.key} type="button" onClick={() => openHit(value.hit, false)}>
              <span>{value.hit.title}</span><small>{value.hit.path ?? value.hit.sessionTitle ?? SEARCH_KIND_LABEL[value.hit.kind]} · {{ sameWordsReordered: "단어 순서 차이", copySuffix: "사본·표기 차이", sameTitleDifferentFolder: "다른 폴더의 같은 제목", similarTitle: "유사 제목" }[value.reason] ?? "유사 제목"}</small>
            </button>)}
          </div>}
          <div className="palette-preview-foot">{foot}</div>
        </>
      );
    }
    if (current.kind === "group-more") {
      return (
        <>
          <div className="palette-preview-head">
            <ItemIcon kind="project" size={15} /> {current.group.title}
          </div>
          <div className="palette-preview-hit">이 작업에서 찾은 {current.group.section ? `${SECTION_LABEL[current.group.section]} ` : ""}{current.group.total}건을 모두 봅니다.</div>
          <div className="palette-preview-foot">Enter 모두 보기 · Esc 돌아가기</div>
        </>
      );
    }
    if (current.kind === "more" || current.kind === "back") {
      return <div className="palette-preview-empty">{current.kind === "back" ? "모든 작업의 결과로 돌아갑니다." : "남은 것을 모두 아래에 불러옵니다. 잘라 낸 것은 없습니다."}</div>;
    }
    if (current.kind === "session") {
      return (
        <>
          <div className="palette-preview-head">
            <EngineMark provider={current.session.provider} size={15} /> {current.session.purpose}
            <span className="muted"> · {placeOf(current.session.workId)}</span>
          </div>
          {current.session.preview ? <div className="palette-preview-hit">{current.session.preview}</div> : null}
          <div className="palette-preview-foot">Enter 대화 열기</div>
        </>
      );
    }
    return (
      <>
        <div className="palette-preview-head">
          <Icon name={current.command.icon} size={15} /> {current.command.label}
        </div>
        <div className="palette-preview-foot">Enter 실행</div>
      </>
    );
  };

  const scopeWorks = Object.values(state.works).filter(work => archived || !work.archivedAt);
  const vaultShown = Boolean(first && (scope === "all" || scope === "vault") && first.counts.vault > 0);
  const places = first ? first.worksTotal ?? first.groupsTotal - (vaultShown ? 1 : 0) : 0;

  return (
    <div className="palette-backdrop" onPointerDown={(event) => event.target === event.currentTarget && !layerOwns(event.nativeEvent) && onClose()}>
      <div
        className={`palette look-scope fast-find${showPreview ? " show-search-preview" : ""}${content ? " search-content" : ""}`}
        data-theme={appTheme}
        style={lookStyle(NEUTRAL_LOOK[appTheme])}
        role="dialog"
        aria-label={content ? "내용 찾기" : "찾기"}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || composing || event.nativeEvent.keyCode === 229 || layerOwns(event.nativeEvent)) return;
          const target = event.target as HTMLElement;
          if (target !== input.current && target.matches("input, select, button") && event.key !== "Escape") return;
          if (event.key === "Escape") {
            if (group) setGroup(null);
            else onClose();
          } else if (event.key === "Tab" && !commandMode && !event.nativeEvent.isComposing) switchScope(event.shiftKey ? -1 : 1);
          else if (event.key === "ArrowDown") setFocus((value) => Math.min(value + 1, flat.length - 1));
          else if (event.key === "ArrowUp") setFocus((value) => Math.max(value - 1, 0));
          else if (event.key === "Enter" && !event.nativeEvent.isComposing && event.altKey) openRight(current);
          else if (event.key === "Enter" && !event.nativeEvent.isComposing) open(current, event.shiftKey);
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <label className="palette-input">
          <Icon name="search" size={18} />
          {content ? <span className="search-mode">내용</span> : null}
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            placeholder={content ? "대화·문서·노트 내용 찾기" : "작업, 대화와 그 내용, 문서, 노트 찾기 · > 명령"}
            aria-label="찾을 말"
            aria-controls="palette-results"
          />
          {searching ? <span className="spinner small" /> : first && !commandMode ? <span className="palette-took">로컬 검색 {first.tookMs}ms</span> : null}
        </label>
        {!commandMode ? (
          <div className="palette-filters search-filters">
            <div className="search-scopes" role="tablist" aria-label="범위 (Tab)">
              {SEARCH_SCOPES.map((value) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  tabIndex={-1}
                  aria-selected={scope === value}
                  className={`search-scope${scope === value ? " on" : ""}${first && !first.counts[value] ? " empty" : ""}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setScope(value);
                    input.current?.focus();
                  }}
                >
                  {SCOPE_LABEL[value]}
                  {first ? <span className="search-scope-count">{first.counts[value]}</span> : null}
                </button>
              ))}
            </div>
            <div className="search-who" role="radiogroup" aria-label="누가 말했는지">
              {WHO_FILTERS.map(({ value, label }) => (
                <button key={value} type="button" role="radio" tabIndex={-1} aria-checked={whoFilter === value} className={`filter-chip${whoFilter === value ? " on" : ""}`}
                  onMouseDown={(event) => event.preventDefault()} onClick={() => { setWhoFilter(value); input.current?.focus(); }}>{label}</button>
              ))}
            </div>
            <span className="search-filters-gap" />
            {([null, "claude", "codex"] as const).map((value) => (
              <button key={value ?? "all"} type="button" tabIndex={-1} className={`filter-chip${provider === value ? " on" : ""}`} onMouseDown={(event) => event.preventDefault()} onClick={() => setProvider(value)}>
                {value ? PROVIDER_LABEL[value] : "모든 엔진"}
              </button>
            ))}
            <label className="filter-check">
              <input
                type="checkbox"
                tabIndex={-1}
                checked={archived}
                onChange={(event) => {
                  setArchived(event.target.checked);
                  input.current?.focus();
                }}
              />{" "}
              보관 포함
            </label>
          </div>
        ) : null}
        {!commandMode && <div className="search-tools">
          <Select label="프로젝트 범위" value={workId ?? ""} onChange={value => setWorkId(value || null)} searchable={scopeWorks.length > 8} searchPlaceholder="프로젝트 찾기"
            options={[{ value: "", label: "모든 프로젝트" }, ...scopeWorks.map(work => ({ value: work.id, label: work.title, hint: work.archivedAt ? "보관됨" : undefined }))]} />
          <label><input type="checkbox" checked={filesOnly} onChange={event => setFilesOnly(event.target.checked)} /> 제목·별칭만</label>
          <details className="search-property-filter"><summary>{propertyFilter ? `${propertyFilter.key}${propertyFilter.value === undefined ? " 있음" : ` = ${propertyFilter.value}`}` : "속성 조건"}</summary>
            <div><input aria-label="정확한 속성 키" placeholder="속성 키 (콜론 포함 그대로)" value={propertyKey} onChange={event => setPropertyKey(event.target.value)} />
            <input aria-label="속성 값" placeholder="값 · 비우면 키 존재 여부" value={propertyValue} onChange={event => setPropertyValue(event.target.value)} />
            <button type="button" disabled={!propertyKey} onClick={() => setPropertyFilter({ key: propertyKey, ...(propertyValue ? { value: propertyValue } : {}) })}>적용</button>
            <button type="button" onClick={() => setPropertyFilter(null)}>해제</button></div>
          </details>
          <div className="search-style" role="radiogroup" aria-label="찾는 방식">
            {(["fast", "relevance"] as const).map(value => <button key={value} type="button" role="radio" aria-checked={style === value} tabIndex={-1} title={SEARCH_STYLE_LABEL[value]}
              className={`filter-chip${style === value ? " on" : ""}`} onMouseDown={(event) => event.preventDefault()} onClick={() => { setStyle(value); input.current?.focus(); }}>
              {value === "fast" ? "빠르게 찾기" : "꼼꼼히 찾기"}</button>)}
          </div>
          <button type="button" className="search-preview-toggle" onClick={() => setShowPreview(value => !value)}>{showPreview ? "결과 목록" : "본문 미리보기"}</button>
        </div>}
        {first?.progress?.phase === "indexing" && <div className="search-indexing" role="status">색인 중 … 지금까지 {first.total.toLocaleString()}건 · 아직 다 찾은 것이 아닙니다. 색인이 끝나면 목록을 다시 채웁니다.</div>}
        {first?.styleUnavailable && style === "relevance" && !commandMode ? <div className="search-notice" role="status">이 검색 방식(꼼꼼히 찾기)은 업데이트 뒤에 쓸 수 있습니다. 지금은 빠르게 찾은 결과입니다.</div> : null}
        <div className="palette-body">
          <div className="palette-list" id="palette-results" role="listbox" aria-busy={searching} ref={list}>
            {needle && first && !commandMode ? (
              <div className="search-summary" data-search-query={first.query}>
                <span className="search-total">
                  {group
                    ? `${group.title}${group.section ? ` · ${SECTION_LABEL[group.section]}` : ""} · ${first.groups[0]?.total ?? 0}건`
                    : `${scope === "all" ? "총" : SCOPE_LABEL[scope]} ${first.total}건${places ? ` · 작업 ${places}곳` : ""}${vaultShown ? " · 볼트" : ""}`}
                </span>
                {first.style === "relevance" ? <span className="muted search-style-note">관련도순</span> : null}
                {pages.some(page => page.reranked) ? <span className="muted">문서 결과 AI 재정렬</span> : first && canRank(first) && <button type="button" className="search-save" onClick={() => {
                  const run = searchRun.current;
                  setNotice("문서 결과를 AI로 재정렬합니다…");
                  void request(0, true, rankController.current?.signal).then(page => {
                    if (searchRun.current === run) { setPages([page]); setNotice(page.reranked ? null : "AI 재정렬을 사용할 수 없어 로컬 순서를 유지했습니다."); }
                  }).catch(() => { if (searchRun.current === run) setNotice("AI 재정렬을 완료하지 못했습니다."); });
                }}>AI 재정렬</button>}
                <span className="search-filters-gap" />
                <button
                  type="button"
                  tabIndex={-1}
                  className="search-save"
                  onMouseDown={(event) => event.preventDefault()}
                  disabled={!viewQuery}
                  title={viewQuery ? `보기 조건: ${viewQuery}` : "결정 범위는 보기로 저장할 수 없습니다"}
                  onClick={saveView}
                >
                  <Icon name="grid" size={13} /> 보기로 저장
                </button>
              </div>
            ) : null}
            {notice ? <div className="search-notice">{notice}</div> : null}
            {needle && first?.vaultCapped && !commandMode ? <div className="search-notice" role="note">볼트가 커서 처음 {first.vaultCapped.toLocaleString()}개 항목(파일·폴더)까지만 찾습니다. 그 뒤에 있는 노트는 찾지 못합니다.</div> : null}
            {needle && first?.leftOut && !commandMode && !group ? <div className="search-left-out" role="note">
              {first.leftOut.archived ? <button type="button" tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => setArchived(true)}>보관한 것에 {first.leftOut.archived}건 더 · 보관 포함하여 찾기</button> : null}
              {first.leftOut.otherProjects ? <button type="button" tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => setWorkId(null)}>다른 프로젝트에 {first.leftOut.otherProjects}건 더 · 모든 프로젝트에서 찾기</button> : null}
            </div> : null}
            {shownSections.map((section) => (
              <div key={section.key} data-search-section={section.sourceSection} className={`palette-group${section.key.startsWith("g:") || section.key === "group" ? " search-group" : ""}`}>
                {section.sourceSection && section.startSection ? <div className="search-section-label" role="heading" aria-level={3}>
                  {SECTION_LABEL[section.sourceSection]}
                  {section.sourceSection === "conversation" ? <span>원문 요청 · AI 답변 · 계획</span> : null}
                </div> : null}
                {section.label ? (
                  <div className="palette-group-label">
                    <span className="search-group-title">{section.label}</span>
                    {section.count !== undefined ? <span className="search-group-count">{section.count}건</span> : null}
                  </div>
                ) : null}
                {section.entries.map((entry) => {
                  const index = flat.indexOf(entry);
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={index === focus}
                      className={`palette-entry kind-${rowKind(entry)}${index === focus ? " focused" : ""}`}
                      data-role={entry.kind === "hit" ? hitRole(entry.hit) ?? undefined : undefined}
                      onPointerMove={() => setFocus(index)}
                      // The input keeps the focus (a row that goes away would leave the keys nowhere).
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => open(entry, event.shiftKey)}
                    >
                      {line(entry)}
                    </button>
                  );
                })}
              </div>
            ))}
            {needle && first && !first.total && !searching && first.progress?.phase !== "indexing" && !commandMode ? (
              <div className="palette-empty">
                {withParticle(`"${needle}"`, "을/를")} {scope === "all" ? "" : `${SCOPE_LABEL[scope]}에서 `}찾지 못했습니다.
                {scope !== "all" && first.counts.all ? ` 다른 범위에 ${first.counts.all}건이 있습니다(Tab).` : ""}
              </div>
            ) : null}
          </div>
          <div className="palette-preview">{preview()}</div>
        </div>
        <div className="palette-foot">
          <span>↑↓ 고르기</span>
          <span>{keyLabel("Enter", /Mac/.test(navigator.platform))} 열기</span>
          {onOpenRight && <span>{keyLabel("Alt+Enter", /Mac/.test(navigator.platform))} 분할 열기</span>}
          {current?.kind === "hit" && current.hit.kind === "work" && onOpenProject ? <span>Shift+Enter 프로젝트</span> : null}
          <span>Tab 범위</span>
          <span>Esc {group ? "돌아가기" : "닫기"}</span>
          {!content ? <span>&gt; 명령</span> : null}
        </div>
      </div>
    </div>
  );
}
