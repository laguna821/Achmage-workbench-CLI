// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppearancePanel } from "./components/AppearanceSheet.tsx";
import { DEFAULT_APPEARANCE, lookStyle, patchLook, readAppearance, withDensity, AppearanceContext, type AppearanceApi } from "./appearance.ts";
import { readChatWidth, readDensity, setRootChatWidth, setRootDensity } from "./theme.ts";

afterEach(() => { cleanup(); setRootChatWidth("normal"); delete document.documentElement.dataset.density; });

// 0.5.7 (qol-tabs): a conversation read at 720px whatever the window; on a 1920 window two thirds of the pane stood empty.
describe("대화 폭", () => {
  it("reads 화면에 맞춤 when nothing was chosen (0.6.4 W3); a stored 보통 / 넓게 / 아주 넓게 is kept and marks the document root", () => {
    expect([readChatWidth(undefined), readChatWidth("x"), readChatWidth("normal"), readChatWidth("wide"), readChatWidth("wider"), readChatWidth("fit")]).toEqual(["fit", "fit", "normal", "wide", "wider", "fit"]);
    setRootChatWidth("fit");
    expect(document.documentElement.dataset.chatWidth).toBe("fit");
    setRootChatWidth("wide");
    expect(document.documentElement.dataset.chatWidth).toBe("wide");
    setRootChatWidth("normal");
    expect(document.documentElement.dataset.chatWidth).toBeUndefined();
  });

  it("설정 › 화면 › 대화 글자 offers 화면에 맞춤 / 보통 / 넓게 / 아주 넓게 and stores the choice", () => {
    const onChatWidth = vi.fn();
    const api = { appearance: readAppearance({ ...DEFAULT_APPEARANCE, v: 8 }), appTheme: "light", updateLook: vi.fn(), setMode: vi.fn(), resetLook: vi.fn(), lookOf: () => DEFAULT_APPEARANCE.claude.light } as unknown as AppearanceApi;
    render(<AppearanceContext.Provider value={api}><AppearancePanel target={{ provider: "claude", theme: "light" }} onTarget={() => {}} themePref="system" onThemePref={() => {}} chatWidth="normal" onChatWidth={onChatWidth} /></AppearanceContext.Provider>);
    const cells = within(screen.getByRole("radiogroup", { name: "대화 폭" })).getAllByRole("radio");
    expect(cells.map((cell) => [cell.textContent, cell.getAttribute("aria-checked")])).toEqual([["화면에 맞춤", "false"], ["보통", "true"], ["넓게", "false"], ["아주 넓게", "false"]]);
    fireEvent.click(cells[3]!);
    expect(onChatWidth).toHaveBeenCalledWith("wider");
  });
});

// 0.6.4 W3: 화면 밀도 — 촘촘하게 (default) / 여유 있게 (the 0.6.3 measures), drawn as :root[data-density].
describe("화면 밀도", () => {
  it("reads 촘촘하게 when nothing was chosen, keeps 여유 있게, and marks the document root", () => {
    expect([readDensity(undefined), readDensity("x"), readDensity("comfortable"), readDensity("compact")]).toEqual(["compact", "compact", "comfortable", "compact"]);
    setRootDensity("comfortable");
    expect(document.documentElement.dataset.density).toBe("comfortable");
    setRootDensity("compact");
    expect(document.documentElement.dataset.density).toBe("compact");
  });

  // Owner (2026-12-16, after seeing 14 px): denser still, as the reference app — its chat text is about 13.5 px at this
  // display's scale with lines 1.5 apart. 촘촘하게 is 13 px / 1.5 (about 10 pt).
  it("the chat text follows the density unless the person set it: an untouched 17 px becomes 13, a hand-set one stays", () => {
    // Stored under v8 (0.6.3): the claude look untouched (17 / 1.75), the codex look's size chosen (15), its line height untouched.
    const stored = readAppearance({ v: 8, claude: { light: { ...DEFAULT_APPEARANCE.claude.light } }, codex: { light: { ...DEFAULT_APPEARANCE.codex.light, fontSize: 15 } } });
    const compact = withDensity(stored, "compact");
    expect([compact.claude.light.fontSize, compact.claude.light.lineHeight]).toEqual([13, 1.5]);
    expect([compact.codex.light.fontSize, compact.codex.light.lineHeight]).toEqual([15, 1.5]);
    const comfortable = withDensity(stored, "comfortable");
    expect([comfortable.claude.light.fontSize, comfortable.claude.light.lineHeight]).toEqual([17, 1.75]);
    // An untouched size reads the density's token; a chosen one is the person's.
    expect(lookStyle(compact.claude.light)["--e-size" as never]).toBe("var(--chat-size)");
    expect(lookStyle(compact.claude.light)["--e-line" as never]).toBe("var(--chat-line)");
    expect(lookStyle(compact.codex.light)["--e-size" as never]).toBe(`${15 / 16}rem`);
  });

  it("a 17 px set by hand (after 0.6.4) is kept, at both densities; the stored record reads back the same", () => {
    const chosen = patchLook(withDensity(readAppearance(undefined), "compact").claude.light, { fontSize: 17 });
    expect(chosen.sizeOwn).toBe(true);
    expect(chosen.lineOwn).toBe(false);
    const record = readAppearance({ ...DEFAULT_APPEARANCE, claude: { ...DEFAULT_APPEARANCE.claude, light: chosen } });
    expect(withDensity(record, "compact").claude.light.fontSize).toBe(17);
    expect(readAppearance(record)).toEqual(record);
  });

  it("설정 › 화면 has the row 「화면 밀도」 (촘촘하게 / 여유 있게) above 대화 폭", () => {
    const onDensity = vi.fn();
    const api = { appearance: readAppearance(undefined), appTheme: "light", updateLook: vi.fn(), setMode: vi.fn(), resetLook: vi.fn(), lookOf: () => DEFAULT_APPEARANCE.claude.light } as unknown as AppearanceApi;
    render(<AppearanceContext.Provider value={api}><AppearancePanel target={{ provider: "claude", theme: "light" }} onTarget={() => {}} themePref="system" onThemePref={() => {}} density="compact" onDensity={onDensity} chatWidth="fit" onChatWidth={() => {}} /></AppearanceContext.Provider>);
    const group = screen.getByRole("radiogroup", { name: "화면 밀도" });
    const cells = within(group).getAllByRole("radio");
    expect(cells.map((cell) => [cell.textContent, cell.getAttribute("aria-checked")])).toEqual([["촘촘하게", "true"], ["여유 있게", "false"]]);
    fireEvent.click(cells[1]!);
    expect(onDensity).toHaveBeenCalledWith("comfortable");
    const width = screen.getByRole("radiogroup", { name: "대화 폭" });
    expect(group.compareDocumentPosition(width) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
