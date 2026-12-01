// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { composerCap } from "./components/Composer.tsx";

// 0.5.7 (qol-tabs): the request input grew to 280px and then scrolled, on any window.
describe("how tall the request input grows", () => {
  const inPane = (height: number) => {
    const pane = document.createElement("section");
    pane.className = "pane";
    Object.defineProperty(pane, "clientHeight", { value: height });
    const input = document.createElement("textarea");
    pane.append(input);
    return input;
  };
  it("280px in an ordinary pane, two fifths of a tall pane, never less than 280px", () => {
    expect(composerCap(inPane(620))).toBe(280);
    expect(composerCap(inPane(980))).toBe(392);
    expect(composerCap(inPane(1400))).toBe(560);
    expect(composerCap(inPane(300))).toBe(280);
  });
});
