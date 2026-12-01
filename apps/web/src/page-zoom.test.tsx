// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PAGE_ZOOMS, keepPageZoom, pageZoomKey, readPageZoom, stepPageZoom } from "./page-zoom.ts";
import { PageZoomControl } from "./components/docs/PageZoom.tsx";

afterEach(() => { cleanup(); localStorage.clear(); });

describe("the size of pages shown as pictures (0.5.7)", () => {
  it("steps through the sizes and stops at both ends; a size between steps goes to the next one", () => {
    expect(stepPageZoom(1, 1)).toBe(1.25);
    expect(stepPageZoom(1, -1)).toBe(0.75);
    expect(stepPageZoom(3, 1)).toBe(3);
    expect(stepPageZoom(0.5, -1)).toBe(0.5);
    expect(stepPageZoom(1.1, 1)).toBe(1.25);
    expect(stepPageZoom(1.1, -1)).toBe(1);
    let zoom = 1;
    for (let i = 0; i < 10; i++) zoom = stepPageZoom(zoom, 1);
    expect(zoom).toBe(PAGE_ZOOMS[PAGE_ZOOMS.length - 1]);
  });

  it("reads Ctrl (or ⌘) with + / = / − / 0 and nothing else", () => {
    const key = (key: string, extra: Partial<KeyboardEvent> = {}) => pageZoomKey({ ctrlKey: true, metaKey: false, altKey: false, key, code: "", ...extra });
    expect(key("=")).toBe(1);
    expect(key("+")).toBe(1);
    expect(key("-")).toBe(-1);
    expect(key("0")).toBe(0);
    expect(key("0", { ctrlKey: false, metaKey: true })).toBe(0);
    expect(key("=", { ctrlKey: false })).toBeNull();
    expect(key("=", { altKey: true })).toBeNull();
    expect(key("k")).toBeNull();
  });

  it("is kept per document; 맞춤 forgets it; an unknown stored value reads as 맞춤", () => {
    expect(readPageZoom("doc-a")).toBe(1);
    keepPageZoom("doc-a", 1.5);
    keepPageZoom("doc-b", 0.75);
    expect(readPageZoom("doc-a")).toBe(1.5);
    expect(readPageZoom("doc-b")).toBe(0.75);
    keepPageZoom("doc-a", 1);
    expect(readPageZoom("doc-a")).toBe(1);
    expect(JSON.parse(localStorage.getItem("workbench.pageZoom.v1")!)).not.toHaveProperty("doc-a");
    localStorage.setItem("workbench.pageZoom.v1", JSON.stringify({ "doc-c": { zoom: 7, at: 1 } }));
    expect(readPageZoom("doc-c")).toBe(1);
    localStorage.setItem("workbench.pageZoom.v1", "not json");
    expect(readPageZoom("doc-c")).toBe(1);
  });

  it("remembers the 200 documents zoomed last", () => {
    for (let i = 0; i < 205; i++) keepPageZoom(`doc-${i}`, 2);
    expect(Object.keys(JSON.parse(localStorage.getItem("workbench.pageZoom.v1")!))).toHaveLength(200);
    expect(readPageZoom("doc-204")).toBe(2);
  });

  it("the control: − / 맞춤 / + with the size shown, disabled at the ends", () => {
    const seen: number[] = [];
    const view = render(<PageZoomControl zoom={1} onZoom={(next) => seen.push(next)} />);
    expect(screen.getByRole("group", { name: "쪽 크기" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "맞춤" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "확대" }));
    fireEvent.click(screen.getByRole("button", { name: "축소" }));
    expect(seen).toEqual([1.25, 0.75]);
    view.rerender(<PageZoomControl zoom={3} onZoom={(next) => seen.push(next)} />);
    expect(screen.getByRole("button", { name: "300%" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "확대" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "300%" }));
    expect(seen.at(-1)).toBe(1);
  });
});
