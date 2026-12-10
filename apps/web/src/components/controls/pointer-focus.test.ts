// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { quietPointerFocus } from "./pointer-focus.ts";

// 0.6.2 A1: the conversation's focus ring is the keyboard's. A click focuses the region without one, and the mark
// that says so outlives a key pressed afterwards and a trip to another window; Tab brings the ring.
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); document.body.replaceChildren(); vi.restoreAllMocks(); });

function region() {
  const element = document.createElement("div");
  element.tabIndex = 0;
  const text = document.createElement("p");
  text.textContent = "답의 한 문단";
  const button = document.createElement("button");
  button.textContent = "펼치기";
  element.append(text, button);
  const outside = document.createElement("button");
  outside.textContent = "메뉴 항목";
  document.body.append(element, outside);
  cleanups.push(quietPointerFocus(element));
  return { element, text, button, outside };
}
const press = (target: Element) => target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
const key = (name: string) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
const marked = (element: HTMLElement) => element.hasAttribute("data-pointer-focus");

describe("quietPointerFocus", () => {
  it("a click inside focuses it without a ring; a key pressed afterwards does not bring one", () => {
    const { element, text } = region();
    press(text);
    element.focus();
    expect(document.activeElement).toBe(element);
    expect(marked(element)).toBe(true);
    key("PageDown");
    key("ArrowDown");
    expect(marked(element)).toBe(true);
  });

  it("reached with Tab: the ring (no mark); a click inside then takes it away", () => {
    const { element, text } = region();
    key("Tab");
    element.focus();
    expect(marked(element)).toBe(false);
    press(text);
    expect(marked(element)).toBe(true);
  });

  it("another window and back: the mark stays (the Alt of Alt+Tab is no key of the page)", () => {
    const { element, text } = region();
    press(text);
    element.focus();
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    key("Alt");
    element.blur();
    focused.mockReturnValue(true);
    element.focus();
    expect(marked(element)).toBe(true);
  });

  it("the focus given back after a menu: none after the pointer chose, the ring after the keyboard closed it", () => {
    const { element, text, outside } = region();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    press(text);
    element.focus();
    // The menu takes the focus (a real blur: the page keeps the focus), an item is clicked, the focus comes back.
    press(outside);
    outside.focus();
    expect(marked(element)).toBe(false);
    element.focus();
    expect(marked(element)).toBe(true);
    // Opened again and closed with Esc: the focus comes back by the keyboard.
    outside.focus();
    key("Escape");
    element.focus();
    expect(marked(element)).toBe(false);
  });

  it("a click on a control inside moves the focus there; the region's mark goes with its focus", () => {
    const { element, text, button } = region();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    press(text);
    element.focus();
    press(button);
    button.focus();
    expect(marked(element)).toBe(false);
  });
});
