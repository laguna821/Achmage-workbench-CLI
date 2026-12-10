// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptItem } from "@workbench/contracts";
import { Transcript } from "./Transcript.tsx";
import { RawNote } from "./note/RawNote.tsx";
import { DocContext, type DocActions } from "./DocCards.tsx";
import { initialState, type State } from "../state.ts";
import { forgetStaticMarkup, lightView } from "../conversation/static-turns.ts";

// 0.6.2: what the conversation draws for failed steps (A4) and its focus ring (A1).
// Vitest empties CSS imports, so the sheets are read from disk.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
beforeEach(() => {
  localStorage.clear();
  forgetStaticMarkup();
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); lightView.on = true; });

const WAITING = "workbench-team: 이 단계는 지금 기다리는 중입니다. 답이나 회신이 오면 Workbench가 요청을 보냅니다.\n";
/** One turn with the three cases: a search that found nothing, a team step that waits, a real error. */
const turn = (): TranscriptItem[] => [
  { kind: "user", id: "u0", text: "근거를 찾아 정리해 줘", at: 1 },
  { kind: "tool", id: "t1", tool: "command", title: "/bin/bash -lc \"rg -n '없는 말' notes\"", detail: "/w", output: "", status: "failed", exitCode: 1, at: 2 },
  { kind: "tool", id: "t2", tool: "command", title: "/bin/bash -lc 'workbench-team done --note 초안'", detail: "/w", output: WAITING, status: "failed", exitCode: 1, at: 3 },
  { kind: "tool", id: "t3", tool: "command", title: "rg -n '(' notes", detail: "/w", output: "rg: regex parse error:\n    (\n    ^\nerror: unclosed group\n", status: "failed", exitCode: 2, at: 4 },
  { kind: "assistant", id: "a0", text: "찾은 것이 없어 기다립니다.", streaming: false, at: 5 },
  { kind: "turnEnd", id: "e0", status: "completed", durationMs: 4_000, at: 6 },
];
const view = (items: TranscriptItem[]) => (
  <DocContext.Provider value={{ state: { ...initialState } as State, actions: { openArtifact: vi.fn(), openSession: vi.fn() } as unknown as DocActions }}>
    <section className="pane">
      <Transcript sessionId="s1" items={items} provider="codex" running={false} loading={false} onAnswer={() => {}} />
    </section>
  </DocContext.Provider>
);

describe("honest failure marks (A4)", () => {
  it.each([true, false])("no results and a waiting step are quiet words, a real error is a failure with its exit code (light view %s)", (light) => {
    lightView.on = light;
    const screen = render(view(turn()));
    // Folded, only the real error is listed as a problem.
    expect([...screen.container.querySelectorAll(".work-problems button")].map((button) => button.textContent)).toEqual(["실패: rg -n '(' notes"]);
    fireEvent.click(screen.container.querySelector<HTMLButtonElement>(".work-summary")!);
    const row = (id: string) => screen.container.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!;
    const said = (id: string) => ({ status: row(id).className, word: row(id).querySelector(".tool-status")!.textContent, label: row(id).querySelector(".tool-row-head")!.getAttribute("aria-label") });
    expect(said("t1")).toEqual({ status: "tool-row status-empty", word: "결과 없음", label: "/bin/bash -lc \"rg -n '없는 말' notes\" · 결과 없음" });
    expect(said("t2")).toEqual({ status: "tool-row status-waiting", word: "기다리는 중", label: "/bin/bash -lc 'workbench-team done --note 초안' · 기다리는 중" });
    expect(said("t3")).toEqual({ status: "tool-row status-failed", word: "실패 · 종료 코드 2", label: "rg -n '(' notes · 실패 · 종료 코드 2" });
  });

  it("the style sheets paint only a real failure in the danger colour", () => {
    const chat = read("../styles/hig-chat.css");
    const classic = read("../styles.css");
    expect(chat).toMatch(/\.transcript \.tool-status \{[^}]*color: var\(--muted\)/);
    expect(chat).not.toMatch(/status-(empty|waiting)[^{]*\{[^}]*--danger/);
    expect(classic).toMatch(/\.status-empty \.tool-status,\s*\.status-waiting \.tool-status \{\s*color: var\(--muted\);/);
  });
});

describe("the conversation's focus ring is the keyboard's (A1)", () => {
  const keyDown = (name: string) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  it("a click in the conversation focuses it without the ring; Tab brings it; the same for 원문", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const screen = render(view(turn()));
    const scroller = screen.container.querySelector<HTMLElement>(".transcript")!;
    expect(scroller.tabIndex).toBe(0);
    fireEvent.pointerDown(screen.getByText("찾은 것이 없어 기다립니다."));
    act(() => scroller.focus());
    expect(scroller.hasAttribute("data-pointer-focus")).toBe(true);
    keyDown("PageDown");
    expect(scroller.hasAttribute("data-pointer-focus")).toBe(true);
    act(() => scroller.blur());
    keyDown("Tab");
    act(() => scroller.focus());
    expect(scroller.hasAttribute("data-pointer-focus")).toBe(false);
    cleanup();

    const note = render(<RawNote api={{ exportMarkdown: async () => ({ markdown: "# 대화\n\n본문" }) } as never} sessionId="s1" pulse="1" />);
    const raw = note.container.querySelector<HTMLElement>(".transcript.raw-note")!;
    await act(async () => { await Promise.resolve(); });
    fireEvent.pointerDown(raw);
    act(() => raw.focus());
    expect(raw.hasAttribute("data-pointer-focus")).toBe(true);
  });

  it("the style sheet draws the ring for keyboard focus only", () => {
    const chat = read("../styles/hig-chat.css");
    expect(chat).toContain(".transcript:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }");
    expect(chat).toContain(".transcript[data-pointer-focus]:focus-visible { outline: none; }");
  });
});
