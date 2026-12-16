// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptItem } from "@workbench/contracts";
import { Transcript } from "./Transcript.tsx";
import { DocContext, type DocActions } from "./DocCards.tsx";
import { initialState, type State } from "../state.ts";
import { forgetStaticMarkup, lightView } from "../conversation/static-turns.ts";

// 0.6.4 W4: the person's request, the AI's answer and the run log are blocks the design can address
// (data-role user / assistant / log); run lines with nothing between them sit in one .run-group. No words change.

beforeEach(() => {
  localStorage.clear();
  forgetStaticMarkup();
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); lightView.on = true; });

const items = (): TranscriptItem[] => [
  { kind: "user", id: "u1", text: "표를 정리해 줘", at: 1 },
  { kind: "tool", id: "t1", tool: "command", title: "ls", detail: "/w", output: "", status: "completed", exitCode: 0, at: 2 },
  { kind: "approval", id: "p1", title: "명령 실행 허용", detail: "rm 임시.txt", reason: null, decision: "accept", at: 3 } as unknown as TranscriptItem,
  { kind: "tool", id: "t2", tool: "command", title: "cat 표.md", detail: "/w", output: "", status: "completed", exitCode: 0, at: 4 },
  { kind: "assistant", id: "a1", text: "정리했습니다.", streaming: false, at: 5 },
  { kind: "tool", id: "t3", tool: "fileChange", title: "표.md", detail: "/w", output: "", status: "completed", at: 6 } as unknown as TranscriptItem,
  { kind: "assistant", id: "a2", text: "고쳤습니다.", streaming: false, at: 7 },
  { kind: "turnEnd", id: "e1", status: "completed", durationMs: 2_000, at: 8 },
];
const view = (list: TranscriptItem[]) => (
  <DocContext.Provider value={{ state: { ...initialState } as State, actions: { openArtifact: vi.fn(), openSession: vi.fn() } as unknown as DocActions }}>
    <section className="pane">
      <Transcript sessionId="s1" items={list} provider="codex" running={false} loading={false} onAnswer={() => {}} />
    </section>
  </DocContext.Provider>
);

describe("W4: who said what, as blocks", () => {
  it.each([true, false])("the request is user, answers are assistant, run lines are log; adjacent run lines form one group (light view %s)", (light) => {
    lightView.on = light;
    const { container } = render(view(items()));
    const request = container.querySelector<HTMLElement>(".turn-request")!;
    expect(request.dataset.role).toBe("user");
    expect(request.querySelector(".turn-no")?.textContent).toBe("1");
    expect([...container.querySelectorAll<HTMLElement>('[data-role="assistant"]')].map((element) => element.textContent?.includes("정리했습니다") ? "a1" : element.textContent?.includes("고쳤습니다") ? "a2" : "?")).toEqual(["a1", "a2"]);
    const logs = [...container.querySelectorAll<HTMLElement>('[data-role="log"]')];
    // ls, the decided approval (정함 1건), cat; then 표.md alone after the first answer.
    expect(logs).toHaveLength(4);
    const groups = [...container.querySelectorAll<HTMLElement>(".run-group")];
    expect(groups.map((group) => group.querySelectorAll('[data-role="log"]').length)).toEqual([3, 1]);
    // No words change: the folded line still reads 실행 상세.
    expect(groups[0]!.querySelector(".work-summary-label")?.textContent).toBe("실행 상세");
    expect(groups[0]!.querySelector(".decision-history summary")?.textContent).toBe("정함 1건");
  });
});

describe("W5: drawn pictures in a row", () => {
  it("two image cards that follow each other sit in one strip; a lone one is not wrapped with others", () => {
    const drawing = (id: string) => ({ kind: "image", id, at: 3, image: { id, workId: "w", originSessionId: "s1", drawSessionId: "s1", status: "drawing", brief: `그림 ${id}`, template: null, templateId: null, aspect: "auto", transparent: false, prompt: "", revisedPrompt: null } }) as unknown as TranscriptItem;
    const { container } = render(view([
      { kind: "user", id: "u1", text: "그려 줘", at: 1 },
      drawing("i1"), drawing("i2"),
      { kind: "assistant", id: "a1", text: "두 장 그렸습니다.", streaming: false, at: 5 },
      drawing("i3"),
    ]));
    const strips = [...container.querySelectorAll<HTMLElement>(".picture-cards")];
    expect(strips.map((strip) => strip.querySelectorAll(".image-card").length)).toEqual([2, 1]);
  });
});
