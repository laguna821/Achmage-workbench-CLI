// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Folder, Work } from "@workbench/contracts";
import { folderAtPoint } from "./folder-at.ts";

// 0.6.2 A2: a right-click on the empty space of the list of projects makes the new project in the folder the pointer
// is in. The list is flat: the nearest row at or above the pointer tells.
const folder = (id: string, parentId: string | null = null) => ({ id, parentId, name: id, sort: 0, archivedAt: null }) as Folder;
const work = (id: string, folderId: string | null) => ({ id, title: id, folderId }) as Work;
const folders = { 강의: folder("강의"), "2026-2": folder("2026-2", "강의"), 빈: folder("빈"), 접힌: folder("접힌", "강의") };
const works = { "1주차": work("1주차", "강의"), 채점: work("채점", "2026-2"), 메모: work("메모", null) };

/** The column as level 1 draws it, each row 32px tall from y=100; a section after it from `after`. */
function column(rows: { id: string; folder?: boolean; open?: boolean }[], after?: number) {
  const box = (top: number, bottom: number) => () => ({ top, bottom, left: 0, right: 280, width: 280, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  const scroll = document.createElement("div");
  scroll.className = "nav-scroll";
  const section = document.createElement("section");
  section.className = "nav-projects";
  section.getBoundingClientRect = box(60, 100 + rows.length * 32);
  const tree = document.createElement("div");
  tree.className = "side-tree nav-tree";
  rows.forEach((row, index) => {
    const element = document.createElement("div");
    element.dataset.rowId = row.id;
    element.className = `side-row ${row.folder ? `nav-folder${row.open ? " open" : ""}` : "nav-project"}`;
    element.getBoundingClientRect = box(100 + index * 32, 128 + index * 32);
    tree.append(element);
  });
  section.append(tree);
  scroll.append(section);
  if (after !== undefined) {
    const views = document.createElement("section");
    views.getBoundingClientRect = box(after, after + 80);
    scroll.append(views);
  }
  return scroll;
}
const LIST = [{ id: "빈", folder: true, open: true }, { id: "강의", folder: true, open: true }, { id: "1주차" }, { id: "2026-2", folder: true, open: true }, { id: "채점" }, { id: "접힌", folder: true, open: false }, { id: "메모" }];
/** The gap just under the row at `index` (rows are 28px with 4px between). */
const under = (index: number) => 100 + index * 32 + 30;

describe("folderAtPoint", () => {
  it("under an open folder's row (an empty one too) or a project in it: that folder", () => {
    const scroll = column(LIST);
    expect(folderAtPoint(scroll, under(0), folders, works)).toBe("빈");
    expect(folderAtPoint(scroll, under(1), folders, works)).toBe("강의");
    expect(folderAtPoint(scroll, under(2), folders, works)).toBe("강의");
    expect(folderAtPoint(scroll, under(4), folders, works)).toBe("2026-2");
  });

  it("under a folded folder: the folder holding it; under a project outside folders: the top level", () => {
    const scroll = column(LIST);
    expect(folderAtPoint(scroll, under(5), folders, works)).toBe("강의");
    expect(folderAtPoint(scroll, under(6), folders, works)).toBeNull();
  });

  it("off the folders' list: above it, or below it past another section", () => {
    expect(folderAtPoint(column(LIST), 80, folders, works)).toBeUndefined();
    expect(folderAtPoint(column(LIST, 400), 420, folders, works)).toBeUndefined();
    // Below the section with nothing between: the last row still says.
    expect(folderAtPoint(column(LIST), 600, folders, works)).toBeNull();
    expect(folderAtPoint(column(LIST.slice(0, 3)), 600, folders, works)).toBe("강의");
  });
});
