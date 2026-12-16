import { expect, it } from "vitest";
import type { Session } from "@workbench/contracts";
import { cappedHere, shownAccess } from "./session-cap.ts";

const session = (id: string, patch: Partial<Session> = {}) => ({ id, workId: "w", provider: "claude", access: null, ...patch }) as Session;

it("a document's or a page's AI is capped when the conversation it was opened from is an expert's or an ask's", () => {
  const main = session("main"), expert = session("desk", { expert: { expertId: "e1" } }), ask = session("ask", { ask: { askId: "a1" } });
  const onMain = session("d1", { documentAgent: { artifactId: "doc", parentSessionId: "main" } });
  const onExpert = session("d2", { documentAgent: { artifactId: "doc", parentSessionId: "desk" } });
  const pageOnAsk = session("p1", { pageAgent: { pageId: "page", parentSessionId: "ask" } });
  const orphan = session("d3", { documentAgent: { artifactId: "doc", parentSessionId: "gone" } });
  const all = Object.fromEntries([main, expert, ask, onMain, onExpert, pageOnAsk, orphan].map((entry) => [entry.id, entry]));
  expect(cappedHere(all, main)).toBe(false);
  expect(cappedHere(all, onMain)).toBe(false);
  expect(cappedHere(all, expert)).toBe(true);
  expect(cappedHere(all, onExpert)).toBe(true);
  expect(cappedHere(all, pageOnAsk)).toBe(true);
  expect(cappedHere(all, orphan)).toBe(false);
  // A line that points back at itself ends.
  const loop = session("l1", { documentAgent: { artifactId: "doc", parentSessionId: "l1" } });
  expect(cappedHere({ l1: loop }, loop)).toBe(false);
});

it("a capped conversation is shown at 자동, never at a 전체 접근 it does not run with", () => {
  expect(shownAccess("full", true)).toBe("auto");
  expect(shownAccess("full", false)).toBe("full");
  expect(shownAccess("ask", true)).toBe("ask");
});
