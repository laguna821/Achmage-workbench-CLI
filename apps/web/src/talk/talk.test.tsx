// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Expert, ExpertTalkView, ProposalRevision, SaidFirstToday, Session, Talk, TalkThread, TalkTopic, Work } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { ExpertPlanSections } from "../experts/ExpertPlan.tsx";
import { NowTalk } from "./NowTalk.tsx";
import { ExpertTalk } from "./ExpertTalk.tsx";
import { SaidFirstSetting } from "./SaidFirst.tsx";
import { TalkHeader } from "./TalkHeader.tsx";
import { invitationLine, splitThread } from "./talk-words.ts";

// 0.5.8 52b: the talk screens. An invitation is a quiet row: it never raises a count or a badge, it is not one of
// 「정할 것」, and a lapsed or set-aside one is simply gone. The frequency is saved at once; the 줄거리 says when it changed
// meanwhile and keeps the person's words; the number of things said first is one setting with today's count.

type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown, remote = false): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return { isRemote: remote, calls, request: vi.fn(async (method: string, path: string, body?: unknown) => { const call = { method, path, body }; calls.push(call); const answer = route(call); if (answer instanceof Error) throw answer; return answer; }) } as unknown as Api & { calls: Call[] };
}
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const expertHome = { id: "w-e", title: "연구 전문가", expertHome: { expertId: "e1" } } as unknown as Work;
const talkSession = { id: "s-t", workId: "w-e", purpose: "커피챗 · MFT는 정말 짧아야 할까", status: "idle", provider: "claude", expert: { expertId: "e1", talkId: "t1" } } as unknown as Session;
const stateWith = (extra: Partial<State> = {}): State => ({ ...initialState, ready: true, works: { "w-e": expertHome }, sessions: { "s-t": talkSession }, ...extra });
const topic = (over: Partial<TalkTopic> = {}): TalkTopic => ({
  id: "k1", expertId: "e1", kind: "counter", title: "MFT는 정말 짧아야 할까", body: "지난 학기 사례에서 긴 개입이 더 나았던 때가 있었습니다.", evidence: [{ name: "강의 계획서", ref: null }],
  state: "invited", origin: "engine", sessionId: "s-d", runId: null, invitedAt: NOW - 1000, messenger: false, lapseAt: NOW + 3 * DAY, takenAt: null, talkId: null, closedAt: null, createdAt: NOW - 2000, updatedAt: NOW - 1000, ...over,
});
const talk: Talk = { id: "t1", expertId: "e1", topicId: "k1", subject: "MFT는 정말 짧아야 할까", sessionId: "s-t", provider: "claude", state: "open", openedVia: "pc", bindingId: null, threadFile: "MFT.md", summary: null, kept: [], proposalId: null, createdAt: NOW - 500, updatedAt: NOW - 500 };
const today: SaidFirstToday = { daily: 3, said: 2, day: "2027-01-15", byKind: { talk_invitation: 1, case_notice: 1 }, heldBack: 0, line: "오늘 먼저 꺼낸 말 2 / 3" };
const expert = { id: "e1", name: "연구 전문가", state: "active", homeWorkId: "w-e", revision: 1 } as unknown as Expert;

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("지금: the invitation row", () => {
  it("is a quiet row with the exact words, 이야기하기 / 다음에 and the line that it goes away by itself — no badge, no count", async () => {
    const api = fakeApi(() => ({ topics: [topic()] }));
    const { container } = render(<NowTalk api={api} state={stateWith()} onOpenSession={vi.fn()} now={() => NOW} />);
    const row = await screen.findByText("「연구 전문가」가 이야깃거리를 가져왔습니다 · 반례: MFT는 정말 짧아야 할까");
    const item = row.closest("li")!;
    expect(within(item).getByRole("button", { name: "이야기하기" })).toBeTruthy();
    expect(within(item).getByRole("button", { name: "다음에" })).toBeTruthy();
    expect(within(item).getByText(/답하지 않아도 됩니다\. 그대로 두면 .+에 저절로 사라집니다\./)).toBeTruthy();
    expect(within(item).getByText("근거: 「강의 계획서」")).toBeTruthy();
    // Never counted, never a card, never an attention mark.
    expect(container.querySelector(".nav-count, .now-count, .ui-badge, [data-tone=attention], .person-card")).toBeNull();
    expect(container.textContent).not.toMatch(/정할 것|기다리는 것|\d+개/);
    expect(api.calls.every((call) => call.method === "GET" && call.path === "/api/experts/talk/topics?states=invited")).toBe(true);
  });

  it("a lapsed topic is gone (past its time, or lapsed / set aside by the gateway)", async () => {
    const api = fakeApi(() => ({ topics: [topic({ id: "past", lapseAt: NOW - 1 }), topic({ id: "lapsed", state: "lapsed" }), topic({ id: "aside", state: "set_aside" })] }));
    const { container } = render(<NowTalk api={api} state={stateWith()} onOpenSession={vi.fn()} now={() => NOW} />);
    await waitFor(() => expect(api.calls.length).toBe(1));
    await new Promise((done) => setTimeout(done, 0));
    expect(container.querySelector("[data-now-talk]")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("이야기하기 opens the talk's conversation; 다음에 folds it and it is gone", async () => {
    let listed = [topic()];
    const api = fakeApi((call) => {
      if (call.path.endsWith("/take")) return { topic: topic({ state: "taken", talkId: "t1" }), talk, opened: true };
      if (call.path.endsWith("/set-aside")) { listed = []; return topic({ state: "set_aside" }); }
      return { topics: listed };
    });
    const onOpenSession = vi.fn();
    const { container } = render(<NowTalk api={api} state={stateWith()} onOpenSession={onOpenSession} now={() => NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "이야기하기" }));
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith(talkSession));
    fireEvent.click(screen.getByRole("button", { name: "다음에" }));
    await waitFor(() => expect(container.querySelector("[data-now-talk]")).toBeNull());
    expect(api.calls.some((call) => call.method === "POST" && call.path === "/api/experts/talk/topics/k1/set-aside")).toBe(true);
  });

  it("the words: the brief's line", () => {
    expect(invitationLine("연구 전문가", { kind: "counter", title: "제목" })).toBe("「연구 전문가」가 이야깃거리를 가져왔습니다 · 반례: 제목");
  });
});

describe("the expert page: 이야깃거리", () => {
  const view = (frequency: ExpertTalkView["settings"]["frequency"] = "on_call"): ExpertTalkView => ({ settings: { expertId: "e1", frequency, lastLookAt: null }, topics: [topic(), topic({ id: "gone", state: "lapsed" })], talks: [{ ...talk, kept: ["/vault/01. Inbox/MFT 커피챗.md"] }] });
  it("shows the waiting topic, 커피챗 시작, 지금 이야깃거리 하나, past talks and the kept note; the frequency is saved at once", async () => {
    let current = view();
    const api = fakeApi((call) => {
      if (call.method === "PUT" && call.path.endsWith("/talk/frequency")) { current = view((call.body as { frequency: ExpertTalkView["settings"]["frequency"] }).frequency); return current.settings; }
      if (call.path === "/api/experts/talk/attention") return today;
      return current;
    });
    const onOpenNote = vi.fn(async () => "a-note");
    render(<ExpertTalk api={api} state={stateWith()} expert={expert} phone={false} onOpenSession={vi.fn()} onOpenNote={onOpenNote} onOpenDocument={vi.fn()} now={() => NOW} />);
    const section = await screen.findByRole("region", { name: "이야깃거리" });
    await within(section).findByText("「연구 전문가」가 이야깃거리를 가져왔습니다 · 반례: MFT는 정말 짧아야 할까");
    expect(within(section).getAllByText(/이야깃거리를 가져왔습니다/)).toHaveLength(1);
    expect(within(section).getByRole("button", { name: /커피챗 시작/ })).toBeTruthy();
    expect(within(section).getByRole("button", { name: "지금 이야깃거리 하나" })).toBeTruthy();
    expect(within(section).getByRole("button", { name: /MFT는 정말 짧아야 할까/ })).toBeTruthy();
    await within(section).findByText("오늘 먼저 꺼낸 말 2 / 3 · 하루 3개까지 메신저로 — 설정 › 메신저에서 바꿉니다");
    fireEvent.click(within(section).getByRole("button", { name: /MFT 커피챗\.md/ }));
    expect(onOpenNote).toHaveBeenCalledWith("/vault/01. Inbox/MFT 커피챗.md");
    const choices = within(section).getByRole("radiogroup", { name: "얼마나 자주 먼저 말을 거는지" });
    expect(within(choices).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["부를 때만", "주 1회", "주 3회", "매일 짧게"]);
    expect(within(choices).getByRole("radio", { name: "부를 때만" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(choices).getByRole("radio", { name: "주 3회" }));
    await within(section).findByText("저장했습니다 — 주 3회.");
    expect(api.calls.filter((call) => call.method === "PUT")).toEqual([{ method: "PUT", path: "/api/experts/e1/talk/frequency", body: { frequency: "thrice_weekly" } }]);
    await waitFor(() => expect(within(choices).getByRole("radio", { name: "주 3회" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("0.6.4 E3: a paired phone holding every project at the level 전부 starts and takes a coffee chat; otherwise the section stays away", async () => {
    const phone = Object.assign(fakeApi((call) => (call.path === "/api/experts/talk/attention" ? today : view())), { isRemote: true, devicePermissions: async () => ["read", "send", "approve"] }) as unknown as Api & { calls: Call[] };
    const { unmount } = render(<ExpertTalk api={phone} state={stateWith()} expert={expert} phone deviceTalks onOpenSession={vi.fn()} onOpenNote={vi.fn()} onOpenDocument={vi.fn()} now={() => NOW} />);
    const section = await screen.findByRole("region", { name: "이야깃거리" });
    expect(await within(section).findByRole("button", { name: /커피챗 시작/ })).toBeTruthy();
    expect(within(section).getByRole("button", { name: /이야기하기/ })).toBeTruthy();
    expect(within(section).queryByRole("button", { name: "지금 이야깃거리 하나" })).toBeNull();
    expect(phone.calls.some((call) => call.path === "/api/experts/talk/attention")).toBe(false);
    unmount();
    const other = Object.assign(fakeApi(() => view()), { isRemote: true, devicePermissions: async () => ["read", "send", "approve"] }) as unknown as Api & { calls: Call[] };
    render(<ExpertTalk api={other} state={stateWith()} expert={expert} phone deviceTalks={false} onOpenSession={vi.fn()} onOpenNote={vi.fn()} onOpenDocument={vi.fn()} now={() => NOW} />);
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.queryByRole("region", { name: "이야깃거리" })).toBeNull();
    expect(other.calls).toEqual([]);
  });

  it("nothing on the page counts the topics (the section label has no number)", async () => {
    const api = fakeApi((call) => (call.path === "/api/experts/talk/attention" ? today : view()));
    render(<ExpertTalk api={api} state={stateWith()} expert={expert} phone={false} onOpenSession={vi.fn()} onOpenNote={vi.fn()} onOpenDocument={vi.fn()} now={() => NOW} />);
    const section = await screen.findByRole("region", { name: "이야깃거리" });
    await within(section).findByText(/이야깃거리를 가져왔습니다/);
    expect(section.querySelector(".ui-section-count, .nav-count, [data-tone=attention]")).toBeNull();
  });
});

describe("the talk header", () => {
  const thread = (revision: number, ai = "- 1월 15일 · 짧은 개입의 기준은 사례마다 달랐다"): TalkThread => ({ revision, path: "/data/experts/e1/이야기/MFT.md", text: `# MFT — 우리가 어디까지 이야기했나\n\n## 내가 적은 줄\n\n- 3주차 사례\n\n## AI가 적은 줄\n\n<!-- 주석 -->\n\n${ai}\n` });
  const routes = (extra: (call: Call) => unknown = () => undefined) => (call: Call) => {
    const answer = extra(call);
    if (answer !== undefined) return answer;
    if (call.path === "/api/experts/talk/talks/t1") return talk;
    if (call.path === "/api/experts/e1/talk") return { settings: { expertId: "e1", frequency: "weekly", lastLookAt: null }, topics: [topic({ state: "taken", talkId: "t1" })], talks: [talk] };
    if (call.path.endsWith("/thread") && call.method === "GET") return thread(4);
    return {};
  };
  it("shows topic and kind, the evidence, 줄거리 / 내 말 남기기 / 해 보자 — 프로젝트로, and that it only reads", async () => {
    const api = fakeApi(routes());
    render(<TalkHeader api={api} state={stateWith()} session={talkSession} onOpenSession={vi.fn()} onOpenPath={vi.fn()} onOpenArtifact={vi.fn()} />);
    await screen.findByText("반례");
    expect(screen.getByText("MFT는 정말 짧아야 할까")).toBeTruthy();
    expect(screen.getByText(/근거:/).textContent).toContain("「강의 계획서」");
    expect(screen.getByRole("button", { name: /줄거리/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /내 말 남기기/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /해 보자 — 프로젝트로/ })).toBeTruthy();
    expect(screen.getByText(/계획을 먼저 보여 드립니다\. 아직 아무것도 만들지 않습니다\./)).toBeTruthy();
    expect(screen.getByText(/이 대화는 읽기만 합니다 — 파일을 고치거나 명령을 실행하지 않습니다\./)).toBeTruthy();
  });

  it("내 말 남기기 says where the note went and opens it; 해 보자 opens the creator and says nothing is made yet", async () => {
    const creator = { id: "s-c", workId: "w-e", purpose: "해 보자 · MFT", status: "idle", provider: "claude", creator: { proposalId: "p1" } } as unknown as Session;
    const api = fakeApi(routes((call) => (call.path.endsWith("/keep") ? { path: "/vault/01. Inbox/MFT는 정말 짧아야 할까 커피챗.md", where: "vault", mine: 3, summary: true }
      : call.path.endsWith("/project") ? { proposalId: "p1", sessionId: "s-c", sent: true, problem: null, again: false } : undefined)));
    const onOpenPath = vi.fn(async () => "a-note");
    const onOpenSession = vi.fn();
    render(<TalkHeader api={api} state={stateWith({ sessions: { "s-t": talkSession, "s-c": creator } })} session={talkSession} onOpenSession={onOpenSession} onOpenPath={onOpenPath} onOpenArtifact={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /내 말 남기기/ }));
    await screen.findByText(/노트를 남겼습니다 — 볼트의 받은편지함: MFT는 정말 짧아야 할까 커피챗\.md/);
    fireEvent.click(screen.getByRole("button", { name: "열기" }));
    expect(onOpenPath).toHaveBeenCalledWith("/vault/01. Inbox/MFT는 정말 짧아야 할까 커피챗.md");
    fireEvent.click(screen.getByRole("button", { name: /해 보자 — 프로젝트로/ }));
    await screen.findByText(/아직 아무것도 만들지 않았습니다/);
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith(creator));
    expect(api.calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual(["/api/experts/talk/talks/t1/keep", "/api/experts/talk/talks/t1/project"]);
  });

  it("selects original person-authored transcript ids and keeps just those utterances", async () => {
    const api = fakeApi(routes((call) => call.path.endsWith("/mine")
      ? [{ id: "user:a", text: "첫 논문에 관해 물었다." }, { id: "user:b", text: "반례를 다음 강의에서 검토한다." }]
      : call.path.endsWith("/keep") ? { path: "/work/선택.md", where: "expert", mine: 1, summary: false } : undefined));
    render(<TalkHeader api={api} state={stateWith()} session={talkSession} onOpenSession={vi.fn()} onOpenPath={vi.fn()} onOpenArtifact={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "남길 말 고르기" }));
    const choice = await screen.findByRole("checkbox", { name: "반례를 다음 강의에서 검토한다." });
    expect((screen.getByRole("button", { name: "고른 말 남기기" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(choice);
    fireEvent.click(screen.getByRole("button", { name: "고른 말 남기기" }));
    await screen.findByText(/선택.md/);
    expect(api.calls.find((call) => call.path.endsWith("/keep"))?.body).toEqual({ itemIds: ["user:b"] });
  });

  it("줄거리: the AI's lines are marked apart; an edit is saved with the revision read; a change meanwhile says so and keeps the person's words", async () => {
    let revision = 4;
    const puts: unknown[] = [];
    const api = fakeApi(routes((call) => {
      if (call.method === "GET" && call.path.endsWith("/thread")) return thread(revision, revision > 4 ? "- 새로 붙은 줄" : undefined);
      if (call.method === "PUT") {
        puts.push(call.body);
        const body = call.body as { expectedRevision: number };
        if (body.expectedRevision !== revision) return new ApiRequestError(409, { code: "thread_changed", message: "줄거리가 그사이 바뀌었습니다. 다시 열어 고쳐 주세요." });
        revision += 1;
        return thread(revision);
      }
      return undefined;
    }));
    render(<TalkHeader api={api} state={stateWith()} session={talkSession} onOpenSession={vi.fn()} onOpenPath={vi.fn()} onOpenArtifact={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /줄거리/ }));
    const ai = await screen.findByLabelText("AI가 적은 줄");
    expect(ai.textContent).toContain("AI가 적은 줄 — 전문가가 제안한 것을 Workbench가 붙였습니다");
    expect(ai.textContent).toContain("짧은 개입의 기준은 사례마다 달랐다");
    expect(ai.textContent).not.toContain("주석");
    expect(document.querySelector("[data-thread-part=mine]")!.textContent).toContain("3주차 사례");
    expect(document.querySelector("[data-thread-part=mine]")!.textContent).not.toContain("짧은 개입의 기준");
    fireEvent.click(screen.getByRole("button", { name: "고치기" }));
    // Meanwhile the AI added a line (a new revision).
    revision = 5;
    const box = screen.getByRole("textbox", { name: "줄거리 고치기" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: `${box.value}- 내가 더한 줄\n` } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(/줄거리가 그사이 바뀌었습니다\. 다시 열어 고쳐 주세요\. 아래에 지금 판을 보여 드립니다\. 내가 쓰던 글은 그대로 두었습니다/);
    expect((screen.getByRole("textbox", { name: "줄거리 고치기" }) as HTMLTextAreaElement).value).toContain("- 내가 더한 줄");
    expect(await screen.findByText("- 새로 붙은 줄")).toBeTruthy();
    // Saving again writes over the version now shown, knowingly.
    await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText("저장했습니다.");
    expect(puts.map((body) => (body as { expectedRevision: number }).expectedRevision)).toEqual([4, 5]);
  });

  it("is not there for an ordinary conversation", () => {
    const api = fakeApi(routes());
    const plain = { ...talkSession, expert: { expertId: "e1" } } as Session;
    const { container } = render(<TalkHeader api={api} state={stateWith()} session={plain} onOpenSession={vi.fn()} onOpenPath={vi.fn()} onOpenArtifact={vi.fn()} />);
    expect(container.textContent).toBe("");
    expect(api.calls).toHaveLength(0);
  });

  it("splitThread keeps the AI's part apart", () => {
    expect(splitThread("# t\n\n## 내가 적은 줄\n- a\n\n## AI가 적은 줄\n\n<!-- c -->\n- b\n")).toEqual({ mine: "# t\n\n## 내가 적은 줄\n- a", ai: "- b" });
    expect(splitThread("# t\n- a")).toEqual({ mine: "# t\n- a", ai: null });
  });
});

describe("the number of things said first (settings › 메신저)", () => {
  it("shows the number, today's count and what happens over it; a change is saved at once", async () => {
    let daily = 3;
    const api = fakeApi((call) => {
      if (call.method === "PUT") { daily = (call.body as { daily: number }).daily; }
      return { ...today, daily, line: `오늘 먼저 꺼낸 말 2 / ${daily}` };
    });
    render(<SaidFirstSetting api={api} />);
    await screen.findByText("오늘 먼저 꺼낸 말 2 / 3");
    expect(screen.getByText("하루에 먼저 꺼내는 말")).toBeTruthy();
    expect(screen.getByText("이 수를 넘는 말은 PC에만 남고 메신저로는 보내지 않습니다. 팀이 내 결정을 기다린다는 알림은 여기에 들지 않습니다.")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "하루에 먼저 꺼내는 말의 수" }), { target: { value: "5" } });
    await screen.findByText("오늘 먼저 꺼낸 말 2 / 5");
    await screen.findByText("저장했습니다.");
    expect(api.calls.filter((call) => call.method === "PUT")).toEqual([{ method: "PUT", path: "/api/experts/talk/attention", body: { daily: 5 } }]);
  });

  it("stays away on a gateway without the route, and on the phone", async () => {
    const old = fakeApi(() => new ApiRequestError(404, { code: "not_found", message: "없음" }));
    const { container } = render(<SaidFirstSetting api={old} />);
    await waitFor(() => expect(container.textContent).toBe(""));
    cleanup();
    const phone = fakeApi(() => today, true);
    const second = render(<SaidFirstSetting api={phone} />);
    expect(second.container.textContent).toBe("");
  });
});

describe("the expert plan: how often it speaks first", () => {
  it("renders the creator's answer like the others", () => {
    const revision = { expert: { name: "연구 전문가", keeps: "문헌", role: "# 연구", provider: null, model: null, effort: null, skills: [], missions: [], starter: null, talkFrequency: "weekly" } } as unknown as ProposalRevision;
    render(<ExpertPlanSections revision={revision} state={stateWith()} />);
    expect(screen.getByText("먼저 말 거는 빈도")).toBeTruthy();
    expect(document.querySelector("[data-plan-talk-frequency]")!.textContent).toBe("주 1회 · 답하지 않은 이야깃거리는 사흘 뒤 사라집니다");
  });
});
