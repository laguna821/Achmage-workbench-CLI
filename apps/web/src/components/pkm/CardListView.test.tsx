// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CardList, Folder } from "@workbench/contracts";
import { CardListView } from "./CardListView.tsx";
import { PkmContext, type PkmApi } from "./PkmContext.tsx";
import { DocContext, type DocActions } from "../DocCards.tsx";
import { initialState, type State } from "../../state.ts";
import type { MenuRequest } from "../ContextMenu.tsx";

// The input under the cards and the engine choice are not part of this question.
vi.mock("./CardComposer.tsx", () => ({ CardComposer: () => null }));
vi.mock("../StartView.tsx", () => ({ useEngineChoice: () => ["claude", () => {}] }));
afterEach(() => cleanup());

// 0.6.2 A2: a folder's cards ("카드로 보기") offer a new project in that folder, as the folder's own menu does.
it("a right-click beside a folder's cards offers 이 폴더에 새 프로젝트; a card keeps its own menu", async () => {
  const folder = { id: "f1", parentId: null, name: "강의", sort: 0, archivedAt: null } as Folder;
  const state = { ...initialState, folders: { f1: folder } } as State;
  const list: CardList = { title: "강의", crumbs: ["강의"], total: 1, cards: [{ kind: "work", id: "w1", title: "1주차", date: 1, excerpt: null, tags: [], thumb: null } as never] } as CardList;
  const openMenu = vi.fn<(request: MenuRequest) => void>();
  const newProject = vi.fn();
  const pkm = { state, client: { cards: vi.fn(async () => list) }, tree: null, pkmState: null, openMenu, newProject, onToast: vi.fn() } as unknown as PkmApi;
  const screen = render(
    <DocContext.Provider value={{ state, actions: { openArtifact: vi.fn(), openSession: vi.fn() } as unknown as DocActions }}>
      <PkmContext.Provider value={pkm}><CardListView target={{ kind: "folder", id: "f1" }} /></PkmContext.Provider>
    </DocContext.Provider>,
  );
  await act(async () => { await Promise.resolve(); });
  fireEvent.contextMenu(screen.container.querySelector(".pkm-scroll")!, { clientX: 300, clientY: 400 });
  expect(openMenu).toHaveBeenCalledTimes(1);
  const request = openMenu.mock.calls[0]![0];
  expect(request).toMatchObject({ x: 300, y: 400, title: "강의" });
  const item = request.items[0]!;
  expect(item).toMatchObject({ kind: "item", label: "이 폴더에 새 프로젝트" });
  if (item.kind === "item") item.onSelect();
  expect(newProject).toHaveBeenCalledWith("f1");
  // On a card: the card's menu (열기 …), not this one.
  fireEvent.contextMenu(screen.getByText("1주차"));
  expect(openMenu).toHaveBeenCalledTimes(2);
  expect(openMenu.mock.calls[1]![0].items.map((entry) => (entry.kind === "item" ? entry.label : entry.kind))).not.toContain("이 폴더에 새 프로젝트");
});
