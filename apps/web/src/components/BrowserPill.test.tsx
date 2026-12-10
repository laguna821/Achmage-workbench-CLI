// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentBrowserStatus, Session } from "@workbench/contracts";
import { BrowserPill, type BrowserActions } from "./BrowserPill.tsx";

// 0.6.2 B1: the browser is on in every conversation; the pill is off only where the person switched it off.

afterEach(cleanup);
const status: AgentBrowserStatus = { engine: "lightpanda", install: { state: "ready", stage: null, message: null, percent: null, cliVersion: null, browserVersion: null }, window: { kind: "closed" }, paused: [], signedIn: [] };
const actions = (): BrowserActions => ({ setOn: vi.fn(), install: vi.fn(), login: vi.fn(), closeLogin: vi.fn(), focus: vi.fn(), pause: vi.fn() });
const pill = (session: Session | null, draft = true, act = actions(), onDraft = vi.fn()) =>
  render(<BrowserPill session={session} status={status} access="auto" actions={act} draft={draft} onDraft={onDraft} ownerLabel={null} />).container.querySelector(".browser-pill")!;

it("is on in a conversation with no browser value, and off only where it was switched off", () => {
  for (const [session, on] of [[{ id: "s" }, true], [{ id: "s", browser: true }, true], [{ id: "s", browser: false }, false]] as const) {
    expect(pill(session as unknown as Session).classList.contains("on"), JSON.stringify(session)).toBe(on);
    cleanup();
  }
  expect(pill(null, true).classList.contains("on")).toBe(true);
  cleanup();
  expect(pill(null, false).classList.contains("on")).toBe(false);
});

it("its switch turns this conversation's browser off (and the next one's before its first message)", () => {
  const act = actions();
  const session = { id: "s" } as unknown as Session;
  fireEvent.click(pill(session, true, act));
  fireEvent.click(screen.getByRole("switch", { name: "이 대화에서 브라우저 쓰기" }));
  expect(act.setOn).toHaveBeenCalledWith(session, false);
  cleanup();
  const onDraft = vi.fn();
  fireEvent.click(pill(null, true, actions(), onDraft));
  fireEvent.click(screen.getByRole("switch", { name: "이 대화에서 브라우저 쓰기" }));
  expect(onDraft).toHaveBeenCalledWith(false);
});
