// @vitest-environment jsdom
// 0.6.4 W6: Ctrl+K 찾기 tells who said it — a hit inside a conversation carries data-role and a mark in words
// (내 요청 / AI 답 / 실행 기록) beside the conversation's name; 전체 · 내 요청 · AI 답 · 문서 narrow the list without a new search.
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

const base = { workId: "w", sessionId: null, itemId: null, artifactId: null, path: null, titleRanges: [], at: 1, provider: null, sessionTitle: null, revision: null, ranges: [], score: 1, tier: 1, answer: null, detail: null } as const;
const hits: FoundHit[] = [
  { ...base, key: "item:s1:u1", kind: "user", scope: "session", sessionId: "s1", itemId: "u1", title: "발표 준비", snippet: "목차를 바꿔 줘" },
  { ...base, key: "item:s1:a1", kind: "assistant", scope: "session", sessionId: "s1", itemId: "a1", provider: "codex", title: "발표 준비", snippet: "목차를 바꿨습니다" },
  { ...base, key: "doc:d1", kind: "document", scope: "document", artifactId: "d1", title: "목차 초안.md", snippet: "목차" },
] as unknown as FoundHit[];
const page = (query: string): SearchPage => ({ query, sessions: [], documents: [], tookMs: 1, scope: "all", total: hits.length, groupsTotal: 1, worksTotal: 1,
  counts: { all: 3, project: 0, session: 2, document: 1, decision: 0, vault: 0 }, offset: 0, limit: 8, group: null, terms: [query],
  groups: [{ key: "w", workId: "w", title: "가상 프로젝트", trail: [], total: hits.length, best: 1, hits }], progress: { phase: "ready", indexed: 1, total: 1, error: null } });

function setup() {
  const api = {
    search: vi.fn(async (query: string) => page(query)),
    searchDetail: vi.fn(async () => new Promise(() => {})),
    searchOpen: vi.fn(async () => ({})),
  } as unknown as Api;
  render(<AppearanceContext.Provider value={{ appTheme: "light", lookOf: () => NEUTRAL_LOOK.light } as unknown as AppearanceApi}>
    <SearchPalette api={api} state={initialState} commands={[]} onClose={vi.fn()} onOpenSession={vi.fn()} onOpenHit={vi.fn()} onOpenWork={vi.fn()} onOpenDoc={vi.fn()} />
  </AppearanceContext.Provider>);
  return { api, input: screen.getByRole("textbox", { name: "찾을 말" }) as HTMLInputElement };
}
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const rows = () => [...document.querySelectorAll<HTMLElement>(".palette-entry")].map((row) => [row.dataset.role ?? null, row.querySelector(".palette-role")?.textContent ?? null]);

it("a query that matches a request and an answer shows both marks; 내 요청 leaves one, 문서 the document, without a new search", async () => {
  const f = setup();
  fireEvent.change(f.input, { target: { value: "목차" } }); await flush();
  expect(rows()).toEqual([["user", "내 요청"], ["assistant", "AI 답"], [null, null]]);
  const calls = (f.api.search as ReturnType<typeof vi.fn>).mock.calls.length;
  const filters = screen.getByRole("radiogroup", { name: "누가 말했는지" });
  const chip = (name: string) => [...filters.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === name)!;
  expect([...filters.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["전체", "내 요청", "AI 답", "문서"]);
  fireEvent.click(chip("내 요청"));
  expect(rows()).toEqual([["user", "내 요청"]]);
  fireEvent.click(chip("AI 답"));
  expect(rows()).toEqual([["assistant", "AI 답"]]);
  fireEvent.click(chip("문서"));
  expect(rows().length).toBe(1);
  expect(document.querySelector(".palette-entry .palette-title")?.textContent).toBe("목차 초안.md");
  fireEvent.click(chip("전체"));
  expect(rows().length).toBe(3);
  expect((f.api.search as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls);
});
