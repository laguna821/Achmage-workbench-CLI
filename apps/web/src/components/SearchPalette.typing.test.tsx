// @vitest-environment jsdom
// Search as you type with a Korean IME (0.5.7): requests go out while a syllable is composed; a lone
// consonant is left out; the selection survives the commit; Enter that only ends the composition
// (Chromium: keydown with isComposing; WebKit: compositionend first, then keydown keyCode 229) does not open.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FoundHit, SearchPage } from "@workbench/contracts";
import { AppearanceContext, NEUTRAL_LOOK, type AppearanceApi } from "../appearance.ts";
import { initialState } from "../state.ts";
import type { Api } from "../api.ts";
import { SearchPalette } from "./SearchPalette.tsx";

const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
beforeEach(() => { Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() }); });
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); localStorage.clear();
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScroll); else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

const hit = (title: string): FoundHit => ({ key: `note:${title}.md`, kind: "note", scope: "vault", workId: null, sessionId: null, itemId: null, artifactId: null,
  path: `${title}.md`, title, titleRanges: [], at: null, provider: null, sessionTitle: null, revision: null, snippet: title, ranges: [], score: 1, tier: 1, answer: null, detail: null });
const page = (query: string, titles: string[]): SearchPage => ({ query, sessions: [], documents: [], tookMs: 1, scope: "all", total: titles.length, groupsTotal: 1, worksTotal: 0,
  counts: { all: titles.length, project: 0, session: 0, document: 0, decision: 0, vault: titles.length }, offset: 0, limit: 8, group: null, terms: [query],
  groups: [{ key: "vault", workId: null, title: "볼트", trail: [], total: titles.length, best: 1, hits: titles.map(hit) }], progress: { phase: "ready", indexed: 1, total: 1, error: null } });

function setup() {
  const calls: { query: string; typing?: boolean; style?: string }[] = [];
  const api = {
    search: vi.fn(async (query: string, options: { typing?: boolean; style?: string }) => {
      calls.push({ query, typing: options.typing, style: options.style });
      return page(query, query.startsWith("검") ? ["검색 기록", "검토 회의"] : ["다른 것"]);
    }),
    searchDetail: vi.fn(async () => new Promise(() => {})),
    searchOpen: vi.fn(async () => ({})),
  } as unknown as Api;
  const onOpenNote = vi.fn();
  render(<AppearanceContext.Provider value={{ appTheme: "light", lookOf: () => NEUTRAL_LOOK.light } as unknown as AppearanceApi}>
    <SearchPalette api={api} state={initialState} commands={[]} onClose={vi.fn()} onOpenSession={vi.fn()} onOpenHit={vi.fn()} onOpenWork={vi.fn()} onOpenDoc={vi.fn()} onOpenNote={onOpenNote} />
  </AppearanceContext.Provider>);
  return { calls, onOpenNote, input: screen.getByRole("textbox", { name: "찾을 말" }) as HTMLInputElement };
}
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const focused = () => document.querySelector(".palette-entry.focused .palette-title")?.textContent;

it("searches while a syllable is composed, without a lone consonant, and keeps the selection through the commit", async () => {
  const f = setup();
  fireEvent.compositionStart(f.input);
  fireEvent.change(f.input, { target: { value: "ㄱ" } }); await flush();
  expect(f.calls).toEqual([]);
  fireEvent.change(f.input, { target: { value: "거" } }); await flush();
  fireEvent.change(f.input, { target: { value: "검" } }); await flush();
  expect(f.calls.map((call) => call.query)).toEqual(["거", "검"]);
  expect(f.calls.at(-1)!.typing).toBe(true);
  expect(focused()).toBe("검색 기록");
  // ArrowDown while composing is the IME's; after it the person chooses the second row.
  fireEvent.compositionEnd(f.input); await flush();
  fireEvent.compositionStart(f.input);
  fireEvent.change(f.input, { target: { value: "검ㅅ" } }); await flush();
  expect(f.calls.at(-1)!.query).toBe("검"); // the lone ㅅ is left out: the same search, not sent again
  expect(f.calls.filter((call) => call.query === "검").length).toBe(1);
  // Chromium: Enter that commits arrives as keydown with isComposing — it only commits.
  fireEvent.keyDown(f.input, { key: "Enter", isComposing: true, keyCode: 229 });
  expect(f.onOpenNote).not.toHaveBeenCalled();
  fireEvent.compositionEnd(f.input); await flush();
  expect(focused()).toBe("검색 기록");
  fireEvent.keyDown(f.input, { key: "Enter" });
  expect(f.onOpenNote).toHaveBeenCalledWith("검색 기록.md", expect.anything());
});

it("WebKit's order (compositionend, then keydown 229) does not open on the committing Enter", async () => {
  const f = setup();
  fireEvent.compositionStart(f.input);
  fireEvent.change(f.input, { target: { value: "검색" } }); await flush();
  fireEvent.compositionEnd(f.input);
  fireEvent.keyDown(f.input, { key: "Enter", keyCode: 229 });
  expect(f.onOpenNote).not.toHaveBeenCalled();
  await flush();
  fireEvent.keyDown(f.input, { key: "Enter" });
  expect(f.onOpenNote).toHaveBeenCalledOnce();
});

it("the style switch is sent with the search and kept on this device", async () => {
  const f = setup();
  fireEvent.change(f.input, { target: { value: "검토 " } }); await flush();
  expect(f.calls.at(-1)).toEqual({ query: "검토", typing: false, style: "fast" });
  fireEvent.click(screen.getByRole("radio", { name: "꼼꼼히 찾기" })); await flush();
  expect(f.calls.at(-1)!.style).toBe("relevance");
  expect(localStorage.getItem("workbench.searchStyle")).toBe("relevance");
});
