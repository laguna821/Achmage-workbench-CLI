// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HAND_LABEL, HANDOVER_BAR, WHY_PLACEHOLDER, type HandAction, type HandoverDoc, type RunView, type StepHands, type WorkflowStep } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { HandoverBar, RunHands } from "./StepHands.tsx";

// 0.5.8 unit 53a — the person's hands on the PC: quiet keys (never a card), what each key sends, the panel of a step the
// person is doing (from the draft or from nothing), the again panel with its one sentence and the optional why, the B2
// choice, and the hand-over bar in a document's tab (bound to the revision on screen).

type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown = () => ({})): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return { isRemote: false, calls, request: vi.fn(async (method: string, path: string, body?: unknown) => { const call = { method, path, body }; calls.push(call); const answer = route(call); if (answer instanceof Error) throw answer; return answer; }) } as unknown as Api & { calls: Call[] };
}
const state: State = { ...initialState, ready: true, sessions: {} };
const step = (seq: number, extra: Partial<WorkflowStep> = {}): WorkflowStep => ({ id: `s${seq}`, runId: "r1", seq, memberId: `m${seq}`, kind: "work", instruction: "대조", handsOver: ["대조표"], state: "running", attempt: 1, commandId: null, sessionId: `c${seq}`,
  waiting: null, outputs: [], summary: null, verdict: null, startedAt: 1, endedAt: null, role: seq === 1 ? "자료 점검" : "초안", ...extra }) as WorkflowStep;
const hands = (stepId: string, actions: HandAction[], extra: Partial<StepHands> = {}): StepHands => ({ stepId, actions, handover: null, attempts: [], stale: null, by: "member", ...extra });
const view = (steps: WorkflowStep[], list: StepHands[]): RunView => ({ run: { id: "r1", workId: "w1", teamId: "t1", proposalId: null, title: "요청서", goal: "", doneCriteria: [], state: "running", steps, createdAt: 1, updatedAt: 1, endedAt: null }, journal: [], members: [], current: null, actions: [], hands: list }) as RunView;

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("RunHands (quiet keys, not cards)", () => {
  it("offers only what the gateway lists, as plain keys with what they do in their title; 이 단계는 내가 sends the take-over", async () => {
    const api = fakeApi();
    const acted = vi.fn();
    render(<RunHands api={api} view={view([step(1), step(2, { state: "pending", startedAt: null })], [hands("s1", ["take_over", "again"]), hands("s2", [])])} onOpenDocument={vi.fn()} onActed={acted} />);
    expect(document.querySelectorAll(".person-card, [data-card]")).toHaveLength(0);
    expect(screen.getByText("1단계 「자료 점검」")).toBeTruthy();
    expect(screen.queryByText("2단계 「초안」")).toBeNull();
    const take = screen.getByRole("button", { name: HAND_LABEL.take_over });
    expect(take.getAttribute("title")).toContain("팀원의 턴을 멈추고");
    fireEvent.click(take);
    await waitFor(() => expect(acted).toHaveBeenCalled());
    expect(api.calls).toEqual([{ method: "POST", path: "/api/bots/runs/r1/steps/s1/take-over", body: {} }]);
  });

  it("a step the person is doing: starts from the member's draft (opens it in its tab), puts the result in with the optional why, or gives it back", async () => {
    const api = fakeApi();
    const open = vi.fn();
    const taken = step(1, { state: "taken_over", attempt: 2, takenOver: { at: 1, place: "pc", why: null, from: "running", draft: [{ path: "인계/1-자료 점검.md", artifactId: "doc-1", sha256: "a".repeat(64), handover: true, revision: 1 }] } });
    render(<RunHands api={api} view={view([taken], [hands("s1", ["hand_in", "give_back"], { attempts: [{ attempt: 1, by: "member", ended: "interrupted", state: "running", outputs: [], summary: null, note: null, why: null, at: 1 }] })])} onOpenDocument={open} onActed={vi.fn()} />);
    expect(screen.getByText(/팀원의 초안에서 시작합니다/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "인계/1-자료 점검.md" }));
    expect(open).toHaveBeenCalledWith("doc-1");
    // With the draft corrected in its tab, nothing needs typing: 결과 넣기 is pressable as is.
    const handIn = screen.getByRole("button", { name: HAND_LABEL.hand_in }) as HTMLButtonElement;
    expect(handIn.disabled).toBe(false);
    fireEvent.change(screen.getByPlaceholderText(WHY_PLACEHOLDER), { target: { value: "업체 사정을 내가 안다" } });
    fireEvent.click(handIn);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]).toEqual({ method: "POST", path: "/api/bots/runs/r1/steps/s1/hand-in", body: { why: "업체 사정을 내가 안다" } });
    fireEvent.click(screen.getByRole("button", { name: HAND_LABEL.give_back }));
    await waitFor(() => expect(api.calls).toHaveLength(2));
    expect(api.calls[1]!.path).toBe("/api/bots/runs/r1/steps/s1/give-back");
    expect(screen.getByText("이전 시도: 시도 1(팀원)")).toBeTruthy();
  });

  it("from nothing: 결과 넣기 waits for the person's text; the text is sent as the result", async () => {
    const api = fakeApi();
    const taken = step(1, { state: "taken_over", attempt: 2, takenOver: { at: 1, place: "pc", why: null, from: "failed", draft: [] } });
    render(<RunHands api={api} view={view([taken], [hands("s1", ["hand_in", "give_back"])])} onOpenDocument={vi.fn()} onActed={vi.fn()} />);
    expect(screen.getByText(/빈 데서 시작합니다/)).toBeTruthy();
    const handIn = screen.getByRole("button", { name: HAND_LABEL.hand_in }) as HTMLButtonElement;
    expect(handIn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("내 결과"), { target: { value: "대조표\n- 1항 맞음" } });
    fireEvent.click(handIn);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]!.body).toEqual({ text: "대조표\n- 1항 맞음" });
  });

  it("이 단계 다시: one sentence (required) and the why (not required); sends again", async () => {
    const api = fakeApi();
    render(<RunHands api={api} view={view([step(1, { state: "verified" })], [hands("s1", ["again"])])} onOpenDocument={vi.fn()} onActed={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: HAND_LABEL.again }));
    const send = document.querySelector("[data-hand='again-send']") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("이 단계에 붙일 한 문장"), { target: { value: "표 대신 목록으로" } });
    fireEvent.click(send);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]).toEqual({ method: "POST", path: "/api/bots/runs/r1/steps/s1/again", body: { note: "표 대신 목록으로" } });
  });

  it("the B2 choice when the next step already started with the earlier revision: two keys, nothing chosen for the person", async () => {
    const api = fakeApi();
    render(<RunHands api={api} view={view([step(1, { state: "verified" }), step(2)], [hands("s1", []), hands("s2", ["handover_again", "handover_keep"], { stale: { fromStepId: "s1", fromSeq: 1, path: "인계/1-자료 점검.md", from: 1, to: 2, at: 1 } })])} onOpenDocument={vi.fn()} onActed={vi.fn()} />);
    expect(screen.getByText(/앞 판\(1판\)의 인계 문서로 이미 시작했습니다\. 인계 문서는 2판으로 고쳤습니다\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: HAND_LABEL.handover_keep }));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]).toEqual({ method: "POST", path: "/api/bots/runs/r1/steps/s2/handover-choice", body: { choice: "keep" } });
  });

  it("인계 문서 고치기 opens the hand-over (made a document by the gateway) in its tab", async () => {
    const doc = { runId: "r1", stepId: "s1", seq: 1, role: "자료 점검", path: "인계/1-자료 점검.md", artifactId: "doc-9", revision: 1, current: 1, sha256: null, by: "member", next: { stepId: "s2", seq: 2, role: "초안", started: false } } as HandoverDoc;
    const api = fakeApi(() => doc);
    const open = vi.fn();
    render(<RunHands api={api} view={view([step(1, { state: "turn_done" })], [hands("s1", ["edit_handover"])])} onOpenDocument={open} onActed={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: HAND_LABEL.edit_handover }));
    await waitFor(() => expect(open).toHaveBeenCalledWith("doc-9"));
    expect(api.calls[0]).toEqual({ method: "GET", path: "/api/bots/runs/r1/steps/s1/handover", body: undefined });
    expect(screen.getByText(/고친 판을 넘기기/)).toBeTruthy();
  });
});

describe("HandoverBar (B2 in the document's tab)", () => {
  const doc = (revision: number, started = false) => ({ runId: "r1", stepId: "s1", seq: 1, role: "자료 점검", path: "인계/1-자료 점검.md", artifactId: "doc-1", revision, current: revision, sha256: null, by: "member", next: { stepId: "s2", seq: 2, role: "초안", started } }) as HandoverDoc;

  it("not a hand-over: nothing; a hand-over not yet corrected: one quiet line", async () => {
    const none = fakeApi(() => []);
    const { container, unmount } = render(<HandoverBar api={none} state={state} artifactId="doc-x" revision={3} />);
    await waitFor(() => expect(none.calls).toHaveLength(1));
    expect(container.textContent).toBe("");
    unmount();
    const api = fakeApi(() => [doc(1)]);
    render(<HandoverBar api={api} state={state} artifactId="doc-1" revision={1} />);
    expect(await screen.findByText("이 문서는 2단계 「초안」가 받을 인계 문서입니다(1판). 고쳐 저장하면 여기서 넘깁니다.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: HANDOVER_BAR })).toBeNull();
  });

  it("saved past it: 고친 판을 넘기기 sends the revision on screen (and the why); says when the next step already started", async () => {
    const api = fakeApi((call) => (call.method === "GET" ? [doc(1, true)] : {}));
    render(<HandoverBar api={api} state={state} artifactId="doc-1" revision={2} />);
    const key = await screen.findByRole("button", { name: HANDOVER_BAR });
    expect(screen.getByText(/1판 → 2판/)).toBeTruthy();
    expect(screen.getByText(/앞 판으로 이미 시작해서/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(WHY_PLACEHOLDER), { target: { value: "단위가 틀렸다" } });
    fireEvent.click(key);
    await waitFor(() => expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(1));
    expect(api.calls.find((call) => call.method === "POST")).toEqual({ method: "POST", path: "/api/bots/runs/r1/steps/s1/handover", body: { revision: 2, why: "단위가 틀렸다" } });
    expect(await screen.findByText(/넘겼습니다: 2단계 「초안」가 2판을 받습니다/)).toBeTruthy();
  });
});
