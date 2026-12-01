// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TERMINAL_FONT, keepTerminalFontSize, readTerminalFontSize, stepTerminalFontSize, useTerminalFontSize } from "./terminal-font.ts";

afterEach(() => { cleanup(); localStorage.clear(); });

function Shown() { return <span data-testid="size">{useTerminalFontSize()}</span>; }

describe("the terminals' text size (0.5.7)", () => {
  it("starts at 14, steps by one within 10–24, and 0 goes back to 14", () => {
    expect(readTerminalFontSize()).toBe(14);
    expect(stepTerminalFontSize(14, 1)).toBe(15);
    expect(stepTerminalFontSize(10, -1)).toBe(TERMINAL_FONT.min);
    expect(stepTerminalFontSize(24, 1)).toBe(TERMINAL_FONT.max);
    expect(stepTerminalFontSize(20, 0)).toBe(14);
  });

  it("is kept on this device and every open terminal follows a change", () => {
    const a = render(<Shown />), b = render(<Shown />);
    act(() => keepTerminalFontSize(17));
    expect(a.getAllByTestId("size")[0]!.textContent).toBe("17");
    expect(b.getAllByTestId("size")[1]!.textContent).toBe("17");
    expect(localStorage.getItem("workbench.terminalFontSize")).toBe("17");
    act(() => keepTerminalFontSize(99));
    expect(readTerminalFontSize()).toBe(24);
    act(() => keepTerminalFontSize(14));
    expect(localStorage.getItem("workbench.terminalFontSize")).toBeNull();
    localStorage.setItem("workbench.terminalFontSize", "abc");
    expect(readTerminalFontSize()).toBe(14);
  });
});
