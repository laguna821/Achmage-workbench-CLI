// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppearanceContext, type AppearanceApi } from "../appearance.ts";
import { ContextMenu, type MenuEntry } from "./ContextMenu.tsx";
import { RowMenu } from "./nav/RowMenu.tsx";

afterEach(cleanup);

// 0.6.3 (the owner): 새 프로젝트 만들기 leads the project list's menus, filled in the skin's key colour.
const items: MenuEntry[] = [
  { kind: "item", label: "새 프로젝트 만들기", icon: "project", accent: true, hint: "이 폴더에", onSelect: vi.fn() },
  { kind: "separator" },
  { kind: "item", label: "이름 바꾸기", icon: "edit", onSelect: vi.fn() },
];

describe("a menu's leading item (0.6.3)", () => {
  it("is drawn in the key colour in the right-click menu, first", () => {
    render(
      <AppearanceContext.Provider value={{ appTheme: "light" } as AppearanceApi}>
        <ContextMenu request={{ x: 10, y: 10, items }} onClose={() => undefined} />
      </AppearanceContext.Provider>,
    );
    const all = screen.getAllByRole("menuitem");
    expect(all[0]!.textContent).toContain("새 프로젝트 만들기");
    expect(all[0]!.className).toContain("accent");
    expect(all[1]!.className).not.toContain("accent");
  });

  it("is drawn in the key colour in a row's menu, first", () => {
    const anchor = document.createElement("div");
    document.body.append(anchor);
    render(<RowMenu request={{ x: 10, y: 10, title: "폴더", items }} anchor={{ x: 10, y: 10 }} onClose={() => undefined} />);
    const all = screen.getAllByRole("menuitem");
    expect(all[0]!.textContent).toContain("새 프로젝트 만들기");
    expect(all[0]!.className).toContain("accent");
  });
});
