// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { CARD_WIDTH, plainView, type HomeView } from "@workbench/contracts";
import { KEY_STEP, SizeMenu, cardGridStyle, useColumnSizer } from "./sizes.tsx";
import { ViewTools } from "./ViewHead.tsx";

afterEach(cleanup);
beforeAll(() => {
  // jsdom has no PointerEvent: a MouseEvent carries what the drag reads (clientX, button).
  const scope = window as unknown as Record<string, unknown>;
  if (!scope.PointerEvent) scope.PointerEvent = scope.MouseEvent;
});

const cards = (patch: Partial<HomeView> = {}) => plainView("v", "카드", "cards", patch);

it("크기: 작게 · 크게 · 아주 크게 set the card width from the grid's steps; 보통 is no width at all", () => {
  const onView = vi.fn();
  const { rerender } = render(<SizeMenu view={cards()} onView={onView} cards={CARD_WIDTH.projects} />);
  expect(screen.getByRole("radio", { name: "보통", checked: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "크게" }));
  expect(onView).toHaveBeenLastCalledWith(expect.objectContaining({ cardWidth: CARD_WIDTH.projects[2] }));
  fireEvent.click(screen.getByRole("radio", { name: "아주 크게" }));
  expect(onView.mock.lastCall![0].cardWidth).toBe(CARD_WIDTH.projects[3]);
  rerender(<SizeMenu view={cards({ cardWidth: 300 })} onView={onView} cards={CARD_WIDTH.projects} />);
  fireEvent.click(screen.getByRole("radio", { name: "보통" }));
  expect(Object.hasOwn(onView.mock.lastCall![0], "cardWidth")).toBe(false);
  // The slider gives the steps between.
  fireEvent.change(screen.getByRole("slider", { name: "카드 폭 (픽셀)" }), { target: { value: "260" } });
  expect(onView.mock.lastCall![0].cardWidth).toBe(260);
});

it("크기: the picture's height (글만 · 낮게 · 높게) and the board's column width; 기본 크기로 clears every size", () => {
  const onView = vi.fn();
  const { rerender } = render(<SizeMenu view={plainView("b", "보드", "board")} onView={onView} picture="picture" board />);
  expect(screen.queryByText("기본 크기로")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "글만" }));
  expect(onView.mock.lastCall![0].pictureHeight).toBe("none");
  fireEvent.click(screen.getByRole("radio", { name: "넓게" }));
  expect(onView.mock.lastCall![0].boardWidth).toBe("wide");
  rerender(<SizeMenu view={plainView("b", "보드", "board", { boardWidth: "wide", pictureHeight: "high", columnWidths: { title: 300 } })} onView={onView} picture="picture" board />);
  fireEvent.click(screen.getByText("기본 크기로"));
  const reset = onView.mock.lastCall![0] as HomeView;
  expect([reset.boardWidth, reset.pictureHeight, reset.columnWidths, reset.cardWidth]).toEqual([undefined, undefined, undefined, undefined]);
  expect(reset).toMatchObject({ id: "b", layout: "board" });
});

it("the grid's style carries the variables (no variable at the layout's own size)", () => {
  expect(cardGridStyle(cards(), "projects")).toEqual({});
  expect(cardGridStyle(cards({ cardWidth: 400, pictureHeight: "high" }), "projects")).toEqual({ "--card-w": "400px", "--pic-h": "200px" });
  expect(cardGridStyle(cards({ cardWidth: 132, pictureHeight: "low" }), "docs")).toEqual({ "--card-w": "132px", "--page-shape": "4 / 3" });
});

it("the view's tools offer 크기 where the layout has something to size, and the choice changes the view", () => {
  const onView = vi.fn();
  render(<ViewTools mode="projects" view={cards()} onView={onView} groupKeys={[]} sortKeys={[]} size={{ cards: CARD_WIDTH.projects, picture: "picture" }} />);
  fireEvent.click(screen.getByRole("button", { name: "보기 설정" }));
  fireEvent.click(screen.getByRole("button", { name: /크기/ }));
  fireEvent.click(screen.getByRole("radio", { name: "작게" }));
  expect(onView.mock.lastCall![0].cardWidth).toBe(CARD_WIDTH.projects[0]);
  cleanup();
  render(<ViewTools mode="projects" view={plainView("g", "그래프", "graph")} onView={onView} groupKeys={[]} sortKeys={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "보기 설정" }));
  expect(screen.queryByRole("button", { name: /^크기/ })).toBeNull();
});

function Table({ saved, onSave }: { saved?: Record<string, number>; onSave: (widths: Record<string, number>) => void }) {
  const table = useRef<HTMLTableElement>(null);
  const sizer = useColumnSizer({ table, ids: ["title", "stage"], saved, onSave });
  return (
    <table ref={table} className={sizer.sized ? "sized" : ""} style={sizer.tableStyle}>
      <thead>
        <tr>
          {["title", "stage"].map((id) => (
            <th key={id} data-col={id} style={sizer.headStyle(id)} onKeyDown={(event) => sizer.headKeys(event, id)}>
              <button type="button">{id}</button>
              {sizer.grip(id, id)}
            </th>
          ))}
        </tr>
      </thead>
    </table>
  );
}

it("dragging the line after a head widens its column live and saves ONCE, on release", () => {
  const onSave = vi.fn();
  const { container } = render(<Table saved={{ title: 300, stage: 100 }} onSave={onSave} />);
  const grip = screen.getByRole("separator", { name: "stage 열 너비" });
  fireEvent.pointerDown(grip, { clientX: 500, button: 0 });
  for (const x of [520, 540, 560, 580]) fireEvent.pointerMove(window, { clientX: x });
  expect(onSave).not.toHaveBeenCalled();
  expect((container.querySelector('th[data-col="stage"]') as HTMLElement).style.width).toBe("180px");
  fireEvent.pointerUp(window, { clientX: 580 });
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onSave).toHaveBeenCalledWith({ title: 300, stage: 180 });
  // Moves after the release do nothing.
  fireEvent.pointerMove(window, { clientX: 700 });
  expect(onSave).toHaveBeenCalledTimes(1);
});

it("the first column never goes under its least; Alt+←/→ on a head steps its width", () => {
  const onSave = vi.fn();
  render(<Table saved={{ title: 300, stage: 100 }} onSave={onSave} />);
  const grip = screen.getByRole("separator", { name: "title 열 너비" });
  fireEvent.pointerDown(grip, { clientX: 500, button: 0 });
  fireEvent.pointerMove(window, { clientX: 0 });
  fireEvent.pointerUp(window, { clientX: 0 });
  expect(onSave.mock.lastCall![0].title).toBe(120);
  // The head's own button holds the focus: Alt+→ there.
  fireEvent.keyDown(screen.getByRole("button", { name: "stage" }), { key: "ArrowRight", altKey: true });
  expect(onSave.mock.lastCall![0].stage).toBe(100 + KEY_STEP);
  fireEvent.keyDown(screen.getByRole("separator", { name: "stage 열 너비" }), { key: "ArrowLeft", altKey: true });
  expect(onSave.mock.lastCall![0].stage).toBe(100 - KEY_STEP);
  // Without Alt the arrows are left alone.
  const calls = onSave.mock.calls.length;
  fireEvent.keyDown(screen.getByRole("button", { name: "stage" }), { key: "ArrowRight" });
  expect(onSave.mock.calls.length).toBe(calls);
});

it("without saved widths the table lays itself out as before (no fixed width, no class)", () => {
  const { container } = render(<Table onSave={vi.fn()} />);
  const table = container.querySelector("table")!;
  expect(table.className).toBe("");
  expect(table.style.width).toBe("");
  expect((container.querySelector("th") as HTMLElement).style.width).toBe("");
});
