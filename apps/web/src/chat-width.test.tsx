// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppearancePanel } from "./components/AppearanceSheet.tsx";
import { DEFAULT_APPEARANCE, readAppearance, AppearanceContext, type AppearanceApi } from "./appearance.ts";
import { readChatWidth, setRootChatWidth } from "./theme.ts";

afterEach(() => { cleanup(); setRootChatWidth("normal"); });

// 0.5.7 (qol-tabs): a conversation read at 720px whatever the window; on a 1920 window two thirds of the pane stood empty.
describe("대화 폭", () => {
  it("reads 보통 for old records and anything unknown; 넓게 / 아주 넓게 mark the document root", () => {
    expect([readChatWidth(undefined), readChatWidth("x"), readChatWidth("wide"), readChatWidth("wider")]).toEqual(["normal", "normal", "wide", "wider"]);
    setRootChatWidth("wide");
    expect(document.documentElement.dataset.chatWidth).toBe("wide");
    setRootChatWidth("normal");
    expect(document.documentElement.dataset.chatWidth).toBeUndefined();
  });

  it("설정 › 화면 › 대화 글자 offers 보통 / 넓게 / 아주 넓게 and stores the choice", () => {
    const onChatWidth = vi.fn();
    const api = { appearance: readAppearance({ ...DEFAULT_APPEARANCE, v: 8 }), appTheme: "light", updateLook: vi.fn(), setMode: vi.fn(), resetLook: vi.fn(), lookOf: () => DEFAULT_APPEARANCE.claude.light } as unknown as AppearanceApi;
    render(<AppearanceContext.Provider value={api}><AppearancePanel target={{ provider: "claude", theme: "light" }} onTarget={() => {}} themePref="system" onThemePref={() => {}} chatWidth="normal" onChatWidth={onChatWidth} /></AppearanceContext.Provider>);
    const cells = within(screen.getByRole("radiogroup", { name: "대화 폭" })).getAllByRole("radio");
    expect(cells.map((cell) => [cell.textContent, cell.getAttribute("aria-checked")])).toEqual([["보통", "true"], ["넓게", "false"], ["아주 넓게", "false"]]);
    fireEvent.click(cells[2]!);
    expect(onChatWidth).toHaveBeenCalledWith("wider");
  });
});
