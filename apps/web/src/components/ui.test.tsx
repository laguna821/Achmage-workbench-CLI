// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STEER_REFUSAL_LINE, type Session, type TranscriptItem } from "@workbench/contracts";
import { Composer } from "./Composer.tsx";
import { QueuedList } from "./WorkView.tsx";
import { toBlocks } from "./Transcript.tsx";

// These scenarios exercise desktop keyboard behavior; JSDOM has no media-query API.
beforeEach(() => { vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })); });
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("Composer", () => {
  it("sends on Enter but not while a Korean syllable is being composed", async () => {
    const onSend = vi.fn(async () => true);
    render(<Composer draftKey="t" placeholder="입력" busy={false} onSend={onSend} />);
    const input = screen.getByPlaceholderText("입력");
    fireEvent.change(input, { target: { value: "안녕" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledWith("안녕", "auto"));
  });

  it("keeps taking requests while the engine works: Enter steers, Alt+Enter waits for the end", async () => {
    const onSend = vi.fn(async () => true);
    const { rerender } = render(<Composer draftKey="busy" placeholder="입력" busy steerable onSend={onSend} onStop={() => undefined} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "방향 바꿔" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("방향 바꿔", "auto"));
    fireEvent.change(input, { target: { value: "다음에 이것도" } });
    fireEvent.keyDown(input, { key: "Enter", altKey: true });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("다음에 이것도", "queue"));
    // An engine that cannot take a request mid-turn keeps it for the end.
    rerender(<Composer draftKey="busy" placeholder="입력" busy steerable={false} onSend={onSend} onStop={() => undefined} />);
    fireEvent.change(input, { target: { value: "끝나면" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("끝나면", "queue"));
    expect(screen.getByRole("button", { name: "중단" })).toBeTruthy();
  });

  it("Ctrl/Cmd+Enter cuts in while a turn runs (it waited before); Alt+Enter always waits for the end (0.6.4 K2)", async () => {
    const onSend = vi.fn(async () => true);
    render(<Composer draftKey="busy-mod" placeholder="입력" busy steerable onSend={onSend} onStop={() => undefined} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "지금 바로" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("지금 바로", "auto"));
    fireEvent.change(input, { target: { value: "맥에서도" } });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("맥에서도", "auto"));
    fireEvent.change(input, { target: { value: "끝나고" } });
    fireEvent.keyDown(input, { key: "Enter", altKey: true, ctrlKey: true });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("끝나고", "queue"));
  });

  it("follows 작업 중 Enter: 멈추고 바로 보내기 or 끝나면 보내기 on Enter, with its key and status line (0.6.4 K3)", async () => {
    const onSend = vi.fn(async () => true);
    const { rerender } = render(<Composer draftKey="busy-enter" placeholder="입력" busy steerable enterWhileBusy="interrupt" onSend={onSend} onStop={() => undefined} />);
    const input = screen.getByRole("textbox");
    expect(document.querySelector(".composer-status")!.textContent).toContain("Enter 멈추고 바로 보내기");
    fireEvent.change(input, { target: { value: "이것부터" } });
    expect(screen.getByRole("button", { name: "멈추고 바로 보내기" })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("이것부터", "interrupt"));
    fireEvent.change(input, { target: { value: "끼워 넣기" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("끼워 넣기", "auto"));
    rerender(<Composer draftKey="busy-enter" placeholder="입력" busy steerable enterWhileBusy="queue" onSend={onSend} onStop={() => undefined} />);
    expect(document.querySelector(".composer-status")!.textContent).toContain("Enter 끝나면 보내기");
    fireEvent.change(input, { target: { value: "나중에" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("나중에", "queue"));
    fireEvent.change(input, { target: { value: "지금" } });
    fireEvent.click(screen.getByRole("button", { name: "끼어들기" }));
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("지금", "auto"));
    // Idle, Enter simply sends.
    rerender(<Composer draftKey="busy-enter" placeholder="입력" busy={false} enterWhileBusy="interrupt" onSend={onSend} />);
    fireEvent.change(input, { target: { value: "한가할 때" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(onSend).toHaveBeenLastCalledWith("한가할 때", "auto"));
  });

  it("keeps the draft per key", () => {
    const { unmount } = render(<Composer draftKey="w1" placeholder="입력" busy={false} onSend={async () => true} />);
    fireEvent.change(screen.getByPlaceholderText("입력"), { target: { value: "초안" } });
    unmount();
    render(<Composer draftKey="w1" placeholder="입력" busy={false} onSend={async () => true} />);
    expect((screen.getByPlaceholderText("입력") as HTMLTextAreaElement).value).toBe("초안");
  });

  it("keeps another tab's draft and focus when an earlier send finishes", async () => {
    let finish!: (ok: boolean) => void;
    const onSend = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
    localStorage.setItem("workbench.draft.second", "다른 초안");
    const view = render(<><button>탭 이동</button><Composer draftKey="first" placeholder="입력" busy={false} onSend={onSend} /></>);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "먼저 보낸 요청" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    view.rerender(<><button>탭 이동</button><Composer draftKey="second" placeholder="입력" busy={false} onSend={onSend} /></>);
    const other = screen.getByRole("button", { name: "탭 이동" }); other.focus();
    await act(async () => finish(true));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("다른 초안");
    expect(document.activeElement).toBe(other);
    expect(localStorage.getItem("workbench.draft.first")).toBeNull();
    expect(localStorage.getItem("workbench.draft.second")).toBe("다른 초안");
  });

  it("preserves text typed while waiting for a send receipt and does not submit during composition", async () => {
    let finish!: (ok: boolean) => void;
    const onSend = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
    render(<Composer draftKey="draft" placeholder="입력" busy={false} onSend={onSend} />);
    const input = screen.getByRole("textbox");
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "한글 조합" } });
    fireEvent.keyDown(input, { key: "Enter" }); expect(onSend).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "그동안 적은 다음 요청" } });
    await act(async () => finish(true));
    expect((input as HTMLTextAreaElement).value).toBe("그동안 적은 다음 요청");
  });
});

describe("toBlocks", () => {
  it("folds consecutive tool calls into one block between answers", () => {
    const items: TranscriptItem[] = [
      { kind: "user", id: "u", text: "q", at: 1 },
      { kind: "assistant", id: "a1", text: "먼저 볼게요", streaming: false, at: 2 },
      { kind: "tool", id: "t1", tool: "command", title: "ls", detail: null, output: null, status: "completed", at: 3 },
      { kind: "tool", id: "t2", tool: "search", title: "읽기", detail: null, output: null, status: "completed", at: 4 },
      { kind: "reasoning", id: "r", text: "", at: 5 },
      { kind: "assistant", id: "a2", text: "끝", streaming: false, at: 6 },
    ];
    const blocks = toBlocks(items);
    expect(blocks.map((block) => block.type)).toEqual(["user", "assistant", "work", "assistant"]);
  });
});

// 0.6.4 K2: the waiting list says why a cut-in waits, and offers to stop and send first.
describe("the waiting list while the engine works", () => {
  const session = { id: "s", archivedAt: null, status: "running", queued: [
    { id: "q1", text: "카드 뒤에 보낼 말", refs: [], create: null, at: 1, after: "approval" },
    { id: "q2", text: "끝나면 보낼 말", refs: [], create: null, at: 2 },
  ] } as unknown as Session;

  it("names the reason under the row, and offers 지금 끼어들기 and 멈추고 바로 보내기", () => {
    const actions = { send: vi.fn(), interrupt: vi.fn(), cancel: vi.fn(), edit: vi.fn() };
    render(<QueuedList session={session} busy actions={actions as never} />);
    const [first, second] = screen.getAllByRole("listitem");
    expect(first!.textContent).toContain(STEER_REFUSAL_LINE.approval);
    expect(second!.textContent).not.toContain("끼어들 수 없습니다");
    fireEvent.click(screen.getAllByRole("button", { name: "지금 끼어들기" })[1]!);
    expect(actions.send).toHaveBeenCalledWith(session, "q2");
    fireEvent.click(screen.getAllByRole("button", { name: "멈추고 바로 보내기" })[1]!);
    expect(actions.interrupt).toHaveBeenCalledWith(session, "q2");
  });

  it("offers no stop while nothing runs", () => {
    render(<QueuedList session={{ ...session, status: "idle" } as Session} busy={false} actions={{ send: vi.fn(), interrupt: vi.fn(), cancel: vi.fn(), edit: vi.fn() } as never} />);
    expect(screen.queryByRole("button", { name: "멈추고 바로 보내기" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "지금 보내기" })).toHaveLength(2);
  });
});
