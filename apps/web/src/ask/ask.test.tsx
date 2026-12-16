// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Ask, AskView, Session, TalkTopic, Work } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { TopicRow } from "../talk/TopicRow.tsx";
import { NowTalk } from "../talk/NowTalk.tsx";
import { AskBlock, AskHeader } from "./Ask.tsx";
import { ReviveLook } from "./Revive.tsx";

// 0.5.8 54b: the ask screens. 「이 일에 대해 묻기」 is one quiet key (no count, no card, nothing waits for it); the ask
// conversation's header shows the answers read by rule — the conclusion first, the three kinds of sentence each with its
// own label and mark, named places as links that show the record's words (「열기」 for a file), a place not found marked.
// An old_note topic made by rule shows the note's name, date and quoted lines and 「이 노트는 꺼내지 않기」.

type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown, remote = false): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return { isRemote: remote, calls, request: vi.fn(async (method: string, path: string, body?: unknown) => { const call = { method, path, body }; calls.push(call); const answer = route(call); if (answer instanceof Error) throw answer; return answer; }) } as unknown as Api & { calls: Call[] };
}
const NOW = 1_800_000_000_000;
const work = { id: "w1", title: "HNMR" } as unknown as Work;
const ask: Ask = { id: "a1", about: { kind: "run", runId: "r1" }, title: "HNMR 재도전", sessionId: "s-a", workId: "w1", provider: "claude", engineWhy: "creator", openedVia: "pc", bindingId: null, kept: [], createdAt: NOW, updatedAt: NOW };
const askSession = { id: "s-a", workId: "w1", purpose: "묻기 · HNMR 재도전", status: "idle", provider: "claude", ask: { askId: "a1" } } as unknown as Session;
const stateWith = (extra: Partial<State> = {}): State => ({ ...initialState, ready: true, works: { w1: work }, sessions: { "s-a": askSession }, ...extra });
const place = { label: "인계/1-자료 점검.md 2판", kind: "handover" as const, preview: "# 인계\n아직 모름: 시료 수", open: { kind: "path" as const, path: "/p/HNMR/인계/1-자료 점검.md" } };
const journal = { label: "업무일지 12-03 14:10 · 2단계", kind: "journal" as const, preview: "사람의 결정: 이번만 허용 · 텔레그램에서 정함", open: { kind: "run" as const, runId: "r1", stepId: "s2" } };
const view: AskView = {
  ask, places: 12, readOnly: "이 대화는 기록을 읽기만 합니다 — 일감을 바꾸거나, 카드를 만들거나, 파일을 고치거나, 바깥으로 보내지 않습니다.", engine: "이 일감의 계획을 쓴 크리에이터와 같은 엔진",
  answers: [{ itemId: "i1", at: NOW, question: "왜 2단계를 다시 했나요?", notFound: ["작전지도 9판"],
    conclusion: { kind: "plain", text: "사람이 인계 문서를 고쳐서 다시 했습니다.", cited: [] },
    segments: [
      { kind: "record", text: `사람이 고친 판은 「${place.label}」입니다. 「${journal.label}」`, cited: [{ label: place.label, found: true, place }, { label: journal.label, found: true, place: journal }] },
      { kind: "inferred", text: "단위 때문이었을 것입니다 「작전지도 9판」.", cited: [{ label: "작전지도 9판", found: false, place: null }] },
      { kind: "absent", text: "누가 처음 정했는지는 기록에 없습니다.", cited: [] },
    ] }],
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("「이 일에 대해 묻기」 on a run, a case, an expert", () => {
  it("is one quiet key: no count, no badge, no card; pressing opens a new ask conversation (once the window knows it)", async () => {
    const api = fakeApi((call) => (call.method === "POST" ? ask : { asks: [] }));
    const onOpenSession = vi.fn();
    const { container } = render(<AskBlock api={api} state={stateWith()} about={{ kind: "run", runId: "r1" }} onOpenSession={onOpenSession} />);
    const key = await screen.findByRole("button", { name: /이 일에 대해 묻기/ });
    expect(container.querySelector(".ui-badge, [data-tone=attention], .person-card")).toBeNull();
    expect(container.textContent).not.toMatch(/정할 것|\d+개/);
    fireEvent.click(key);
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith(askSession));
    expect(api.calls.find((call) => call.method === "POST")).toEqual({ method: "POST", path: "/api/bots/asks", body: { about: { kind: "run", runId: "r1" } } });
  });

  it("lists the earlier asks on the thing; each opens its conversation", async () => {
    const api = fakeApi(() => ({ asks: [{ ...ask, openedVia: "messenger", kept: ["/v/1.md"] }] }));
    const onOpenSession = vi.fn();
    render(<AskBlock api={api} state={stateWith()} about={{ kind: "case", caseId: "k1" }} onOpenSession={onOpenSession} />);
    const row = await screen.findByText(/「HNMR 재도전」에 대해 물음/);
    expect(api.calls[0]!.path).toBe("/api/bots/asks?case=k1");
    expect(row.closest("li")!.textContent).toContain("메신저에서");
    fireEvent.click(row);
    expect(onOpenSession).toHaveBeenCalledWith(askSession);
  });

  it("an older gateway (no route) and a paired phone: nothing drawn", async () => {
    const api = fakeApi(() => new ApiRequestError(404, { code: "not_found", message: "없는 경로" }));
    const { container } = render(<AskBlock api={api} state={stateWith()} about={{ kind: "expert", expertId: "e1" }} onOpenSession={vi.fn()} />);
    await waitFor(() => expect(api.calls.length).toBe(1));
    await new Promise((done) => setTimeout(done, 0));
    expect(container.textContent).toBe("");
    const phone = render(<AskBlock api={fakeApi(() => ({ asks: [] }), true)} state={stateWith()} about={{ kind: "expert", expertId: "e1" }} phone onOpenSession={vi.fn()} />);
    expect(phone.container.textContent).toBe("");
  });
});

describe("the ask conversation's header", () => {
  it("says what it is about, which engine answers and why, that it only reads; the conclusion first; the three kinds apart; places as links; a place not found marked", async () => {
    const api = fakeApi(() => view);
    const { container } = render(<AskHeader api={api} state={stateWith()} session={askSession} onOpenPath={vi.fn()} onOpenArtifact={vi.fn()} />);
    await screen.findByText("「HNMR 재도전」에 대해 묻기");
    expect(container.querySelector("[data-ask-engine]")!.textContent).toContain("이 일감의 계획을 쓴 크리에이터와 같은 엔진");
    expect(container.querySelector("[data-ask-readonly]")!.textContent).toContain("기록을 읽기만 합니다");
    const answer = container.querySelector("[data-answer=i1]")!;
    const sentences = [...answer.querySelectorAll("[data-sentence]")];
    expect(sentences.map((entry) => entry.getAttribute("data-sentence"))).toEqual(["plain", "record", "inferred", "absent"]);
    expect(sentences[0]!.classList.contains("ask-conclusion")).toBe(true);
    // Each kind carries its own words (never colour alone).
    expect(sentences.slice(1).map((entry) => entry.querySelector(".ask-kind")!.textContent)).toEqual(["기록에 있는 것", "추론한 것", "기록에 없는 것"]);
    expect(within(answer as HTMLElement).getByRole("button", { name: `「${place.label}」` })).toBeTruthy();
    const missing = answer.querySelector("[data-not-found='작전지도 9판']")!;
    expect(missing.textContent).toBe("「작전지도 9판」기록에서 찾지 못한 근거");
    expect(missing.closest("button")).toBeNull();
    expect(answer.querySelector("[data-not-found-line]")!.textContent).toContain("기록에서 찾지 못한 근거: 「작전지도 9판」");
  });

  it("a place pressed shows the record's own words there; a file has 「열기」 (its path opens as a document); a journal entry only shows", async () => {
    const api = fakeApi(() => view);
    const onOpenPath = vi.fn(async () => "doc-9");
    const onOpenArtifact = vi.fn();
    const { container } = render(<AskHeader api={api} state={stateWith({ artifacts: { "doc-9": { id: "doc-9" } } as never })} session={askSession} onOpenPath={onOpenPath} onOpenArtifact={onOpenArtifact} />);
    fireEvent.click(await screen.findByRole("button", { name: `「${journal.label}」` }));
    expect(container.querySelector("[data-preview]")!.textContent).toContain("텔레그램에서 정함");
    expect(container.querySelector("[data-place-open]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `「${place.label}」` }));
    expect(container.querySelector("[data-preview]")!.textContent).toContain("아직 모름: 시료 수");
    fireEvent.click(container.querySelector("[data-place-open]")!);
    await waitFor(() => expect(onOpenPath).toHaveBeenCalledWith("/p/HNMR/인계/1-자료 점검.md"));
    await waitFor(() => expect(onOpenArtifact).toHaveBeenCalledWith("doc-9"));
  });

  it("내 말 남기기: one press, says where the note went; nothing for a conversation that is not an ask", async () => {
    const api = fakeApi((call) => (call.path.endsWith("/keep") ? { path: "/v/01. Inbox/HNMR 재도전 묻기.md", where: "vault", mine: 1 } : view));
    render(<AskHeader api={api} state={stateWith()} session={askSession} onOpenPath={vi.fn()} onOpenArtifact={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /내 말 남기기/ }));
    expect((await screen.findByRole("status")).textContent).toContain("볼트의 받은편지함: HNMR 재도전 묻기.md");
    const plain = render(<AskHeader api={fakeApi(() => view)} state={stateWith()} session={{ ...askSession, ask: undefined } as Session} onOpenPath={vi.fn()} onOpenArtifact={vi.fn()} />);
    expect(plain.container.textContent).toBe("");
  });
});

describe("되살리기 on screen", () => {
  const oldNote = (over: Partial<TalkTopic> = {}): TalkTopic => ({
    id: "k9", expertId: "e1", kind: "old_note", title: "「수율 계산 메모」 (2024-05-12)", body: "지난 일감 「HNMR 재도전」의 '수율'이 2024-05의 이 노트 제목과 같습니다. 2024-05-12에 쓴 이 노트에서 몇 줄을 그대로 옮겨 둡니다.",
    evidence: [{ name: "노트 「수율 계산 메모」 (2024-05-12)", ref: "/v/20. Information/수율 계산 메모.md" }], state: "invited", origin: "rule", sessionId: null, runId: null, invitedAt: NOW, messenger: false, lapseAt: NOW + 3 * 86_400_000, takenAt: null, talkId: null, closedAt: null, createdAt: NOW, updatedAt: NOW,
    note: { path: "20. Information/수율 계산 메모.md", name: "수율 계산 메모", date: "2024-05-12", lines: ["첫 시도의 수율은 42%였다.", "시료를 더 말렸어야 했다."], why: "지난 일감 「HNMR 재도전」의 '수율'이 2024-05의 이 노트 제목과 같습니다.", term: "수율", field: "title", source: "run" }, ...over,
  });

  it("the home list's row adds the note's name, date and the quoted lines (the person's old words) and 「이 노트는 꺼내지 않기」", async () => {
    const api = fakeApi(() => ({ path: "20. Information/수율 계산 메모.md", name: "수율 계산 메모", at: NOW }));
    const onChanged = vi.fn();
    const { container } = render(<ul><TopicRow api={api} topic={oldNote()} name="화학 전문가" onTaken={vi.fn()} onChanged={onChanged} /></ul>);
    const note = container.querySelector("[data-revive-note]")!;
    expect(note.textContent).toContain("내 옛 노트 「수율 계산 메모」 · 2024-05-12에 씀 — 그때 쓴 그대로 옮긴 줄");
    expect([...note.querySelectorAll("blockquote p")].map((line) => line.textContent)).toEqual(["첫 시도의 수율은 42%였다.", "시료를 더 말렸어야 했다."]);
    expect(within(container.querySelector("li")!).getByRole("button", { name: "이야기하기" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "이 노트는 꺼내지 않기" }));
    await screen.findByText("이 노트는 다시 꺼내지 않습니다.");
    expect(api.calls).toEqual([{ method: "POST", path: "/api/experts/revive/topics/k9/never", body: {} }]);
    expect(onChanged).toHaveBeenCalled();
  });

  it("0.6.4 E5: on 지금 the row stays with 「이 노트는 다시 꺼내지 않습니다.」 for 4 s after the list no longer has it, then leaves", async () => {
    let gone = false;
    const api = fakeApi((call) => {
      if (call.method === "POST") { gone = true; return { path: "20. Information/수율 계산 메모.md", name: "수율 계산 메모", at: NOW }; }
      return { topics: gone ? [] : [oldNote()] };
    });
    const state = { ...initialState, ready: true, works: {}, sessions: {} } as State;
    const { container } = render(<NowTalk api={api} state={state} onOpenSession={vi.fn()} now={() => NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "이 노트는 꺼내지 않기" }));
    await screen.findByText("이 노트는 다시 꺼내지 않습니다.");
    // The list was read again (the topic is set aside there): the row is still here with its line.
    await waitFor(() => expect(api.calls.filter((call) => call.method === "GET").length).toBeGreaterThan(1));
    expect(screen.getByText("이 노트는 다시 꺼내지 않습니다.")).toBeTruthy();
    expect(container.querySelector("[data-topic=k9]")).toBeTruthy();
    await waitFor(() => expect(container.querySelector("[data-topic=k9]")).toBeNull(), { timeout: 6_000 });
  }, 10_000);

  it("a topic that is not a revived note shows nothing more; 「옛 노트 하나 꺼내 보기」 says what it found", async () => {
    const { container } = render(<ul><TopicRow api={fakeApi(() => null)} topic={oldNote({ kind: "counter", note: null })} name="화학 전문가" onTaken={vi.fn()} /></ul>);
    expect(container.querySelector("[data-revive-note]")).toBeNull();
    const api = fakeApi(() => ({ topic: oldNote(), line: "옛 노트 「수율 계산 메모」를 이야깃거리로 꺼냈습니다." }));
    render(<ReviveLook api={api} expertId="e1" />);
    fireEvent.click(screen.getByRole("button", { name: "옛 노트 하나 꺼내 보기" }));
    expect((await screen.findByText(/이야깃거리로 꺼냈습니다/)).textContent).toContain("수율 계산 메모");
    expect(api.calls[0]!.path).toBe("/api/experts/revive/experts/e1/look");
  });
});
