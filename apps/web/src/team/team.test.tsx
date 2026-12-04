// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposalRevision, ProposalView, RunView, Session, Team, WorkflowRun, WorkflowStep, Work } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { leadState, stepRowState } from "../row-state.ts";
import { Beside } from "../components/companion/Beside.tsx";
import { PlanPanel } from "./PlanPanel.tsx";
import { TeamSection } from "./TeamSection.tsx";
import { forgetTeamReads } from "./use-team.ts";

// The project team's screens over the routes: one state word per step, the approve key bound to the revision on
// screen (its hash; a 409 re-reads and says so), unanswered questions → 그대로 진행, the narrow switch and the list
// column's 팀. (0.5.8 51b: the held request's, the budget's and 지금's cards are the person's card now —
// cards/cards.test.tsx tests them over the contract's registry.)

type Call = { method: string; path: string; body: unknown };
type Route = (call: Call) => unknown;
function fakeApi(route: Route): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    isRemote: false,
    calls,
    request: vi.fn(async (method: string, path: string, body?: unknown) => {
      const call = { method, path, body };
      calls.push(call);
      const answer = path.includes("/review-options?") ? { hostId: "test", defaults: {}, engines: [] } : route(call);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  } as unknown as Api & { calls: Call[] };
}
const refuse = (status: number, code: string, message: string) => new ApiRequestError(status, { code, message });

const HASH_1 = "a".repeat(64), HASH_2 = "b".repeat(64);
const revision = (hash: string, extra: Partial<ProposalRevision> = {}): ProposalRevision => ({
  hash, at: Date.UTC(2026, 11, 1, 5, 20), by: { kind: "person" } as ProposalRevision["by"], kind: "team_in_project", targetWorkId: "w1", title: "수정 요청서 다시 내기",
  why: "", goal: "업체의 수정 완료를 확인하고 수정 요청서를 다시 낸다.", doneCriteria: ["요청표 7개 항목마다 근거가 있다"], properties: {},
  understanding: [
    { text: "목표는 수정 요청서를 다시 내는 것입니다.", basis: "record", evidence: [{ kind: "item", sessionId: "s-old", itemId: "i1" }] },
    { text: "첨부 PDF는 아직 읽지 못했습니다.", basis: "unknown", evidence: [] },
  ],
  roles: [
    { name: "자료 점검", provider: "claude", duty: "결정과 회신을 대조한다", reads: "프로젝트 노트", skills: [], leaves: "대조표", when: "회신이 오면", humanDecides: "확인 못 한 항목", linksTo: "요청안 작성에 넘김" },
    { name: "요청안 작성", provider: "codex", duty: "요청표 3판을 쓴다", reads: "인계 문서", skills: [{ name: "hwpx-report", state: "visible", note: null }], leaves: "요청표 3판", when: "자료 점검 뒤", humanDecides: "업체에 보낼지", linksTo: "결과 검토에 넘김" },
  ],
  steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "회신을 항목별로 대조", handsOver: ["대조표"] }],
  grant: { files: { write: "project", read: "project" }, commands: { allow: ["pandoc"] }, network: { fetch: "read" }, tools: [], effects: { send_message: "ask", send_email: "ask", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude", "codex"], budget: { maxConcurrent: 2, maxRunsPerDay: 6, maxSteps: 10, expiresAt: null } },
  readiness: [], openQuestions: [], ...extra,
});
const proposalView = (revisions: ProposalRevision[], state: ProposalView["proposal"]["state"] = "interviewing"): ProposalView => ({
  proposal: { id: "p1", caseId: null, creatorSessionId: "s-creator", state, revisions, approvedHash: null, approvedAt: null, provisionId: null, createdAt: 1, updatedAt: 2, workId: "w1", entrance: "team" },
  plan: "## 작전지도", readiness: [{ id: "r1", label: "Codex 로그인", ok: true, detail: null, fix: null }, { id: "r2", label: "hwpx-report 준비", ok: false, detail: "Codex에서 보이지만 준비되지 않았습니다.", fix: "스킬 설정에서 켜기" }],
});
const session = (id: string, extra: Partial<Session> = {}) => ({ id, workId: "w1", provider: "claude", purpose: id, status: "idle", ...extra }) as Session;
const stateWith = (extra: Partial<State> = {}): State => ({ ...initialState, ready: true, sessions: { "s-old": session("s-old", { purpose: "지난 신청 정리" }) }, ...extra });

beforeEach(() => { forgetTeamReads(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("one state word per step (row-state.ts)", () => {
  it("names each step in the plan's words; delivered is not done", () => {
    expect(stepRowState("dispatched")?.word).toBe("전달됨");
    expect(stepRowState("dispatched")?.id).not.toBe("done");
    expect(stepRowState("turn_done")?.glyph).toBe("clock");
    expect(stepRowState("turn_done")?.word).toContain("검토 대기");
    expect(stepRowState("verified")?.word).toBe("확인됨");
    expect(stepRowState("waiting_person")?.word).toBe("사람 기다림");
    expect(stepRowState("waiting_external")?.word).toBe("회신 기다림");
    expect(stepRowState("needs_check")?.word).toBe("결과 확인 필요");
    expect(stepRowState(null)).toBeNull();
  });
  it("what waits for the person wins over work going on and quiet waits", () => {
    const lead = leadState(["waiting_external", "running", "waiting_person", "verified"] as const, (state) => stepRowState(state));
    expect(lead?.state.word).toBe("사람 기다림");
  });
});

describe("the live 작전지도 beside the creator", () => {
  const panel = (api: Api) => render(<PlanPanel api={api} state={stateWith()} proposalId="p1" onOpenSession={vi.fn()} onOpenDocument={vi.fn()} />);

  it("shows what was understood with its basis, the roles turned into columns, and readiness with its fix", async () => {
    const api = fakeApi(() => proposalView([revision(HASH_1)]));
    panel(api);
    await screen.findByText("목표는 수정 요청서를 다시 내는 것입니다.");
    expect(screen.getByText("기록에서 확인")).toBeTruthy();
    expect(screen.getByText("아직 모름")).toBeTruthy();
    expect(screen.getByRole("button", { name: /지난 신청 정리/ })).toBeTruthy();
    const heads = [...document.querySelectorAll(".team-role-table thead th")].map((cell) => cell.textContent?.trim());
    expect(heads.slice(1)).toEqual(["자료 점검", "요청안 작성"]);
    expect([...document.querySelectorAll(".team-role-table tbody th")].map((cell) => cell.textContent)).toContain("사람이 판단할 부분");
    expect(screen.getByText(/고치는 길: 스킬 설정에서 켜기/)).toBeTruthy();
    expect(screen.getByText("웹은 읽기만 합니다.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/[a-f0-9]{64}|\{"/);
  });

  it("opens the review without a submission, preserves the draft and sends the reviewed hash on the final click", async () => {
    const api = fakeApi(call => call.method === "GET" ? proposalView([revision(HASH_1)]) : { proposalId: "p1", provisionId: "op1" });
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "팀 구성 검토" }));
    const common = await screen.findByLabelText("팀 공통으로 남길 마지막 지시");
    fireEvent.change(common, { target: { value: "미확인 근거 표시" } });
    fireEvent.click(screen.getByRole("button", { name: "작전지도로 돌아가기" }));
    expect(api.calls.filter(c => c.method === "POST")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "팀 구성 검토" }));
    expect((await screen.findByLabelText("팀 공통으로 남길 마지막 지시") as HTMLTextAreaElement).value).toBe("미확인 근거 표시");
    fireEvent.click(screen.getByRole("button", { name: "이 구성으로 시작" }));
    await waitFor(() => expect(api.calls.find(c => c.path.endsWith("/start-review"))?.body).toMatchObject({ hash: HASH_1, review: { localAccess: true, instructions: "미확인 근거 표시" } }));
  });

  it("keeps the person's edits when a stale approval reloads the new revision", async () => {
    let revisions = [revision(HASH_1)];
    const api = fakeApi(call => {
      if (call.method === "GET") return proposalView(revisions);
      revisions = [...revisions, revision(HASH_2, { goal: "요청서 준비까지만 한다." })];
      return refuse(409, "proposal_changed", "새 판이 있습니다.");
    });
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "팀 구성 검토" }));
    fireEvent.change(await screen.findByLabelText("팀 공통으로 남길 마지막 지시"), { target: { value: "보존할 문장" } });
    fireEvent.click(screen.getByRole("button", { name: "이 구성으로 시작" }));
    await screen.findByText("요청서 준비까지만 한다.");
    expect((screen.getByLabelText("팀 공통으로 남길 마지막 지시") as HTMLTextAreaElement).value).toBe("보존할 문장");
  });

  it("shows unanswered questions and includes the choice to proceed with the final approval", async () => {
    const asked = revision(HASH_1, { openQuestions: [{ id: "q1", text: "범위는?", recommended: "수정 완료 확인까지" }] });
    const api = fakeApi(call => call.method === "GET" ? proposalView([asked]) : { proposalId: "p1", provisionId: "op1" });
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "팀 구성 검토" }));
    await screen.findByText("답하지 않은 질문 1개 · 추천안 적용");
    fireEvent.click(screen.getByRole("button", { name: "이 구성으로 시작" }));
    await waitFor(() => expect(api.calls.find(c => c.path.endsWith("/start-review"))?.body).toMatchObject({ hash: HASH_1, proceed: true }));
  });

  it("a question answered from the plan's side posts its answer with the shown hash", async () => {
    const asked = revision(HASH_1, { openQuestions: [{ id: "q1", text: "어디까지인가요?", choices: ["요청서 준비까지", "수정 완료 확인까지"], recommended: "수정 완료 확인까지" }] });
    const api = fakeApi((call) => (call.method === "GET" ? proposalView([asked]) : { proposal: {}, hash: HASH_2 }));
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "이렇게 답하기" }));
    await waitFor(() => expect(api.calls.find((call) => call.path.endsWith("/answers"))?.body).toEqual({ questionId: "q1", answer: "수정 완료 확인까지", hash: HASH_1 }));
  });

  it("keeps two drafts across a sibling answer, then sends only the two prepared answers against the new revision", async () => {
    const questions = [{ id: "a", text: "첫 질문" }, { id: "b", text: "둘째 질문" }, { id: "c", text: "셋째 질문", choices: ["봄", "가을"] }];
    let revisions = [revision(HASH_1, { openQuestions: questions })];
    const api = fakeApi((call) => {
      if (call.method === "GET") return proposalView(revisions);
      revisions = [...revisions, revision(HASH_2, { openQuestions: [{ ...questions[0]!, answer: "첫 답", answeredBy: "person" }, ...questions.slice(1)] })];
      return { proposal: proposalView(revisions).proposal, hash: HASH_2 };
    });
    panel(api);
    fireEvent.change(await screen.findByRole("textbox", { name: "첫 질문 답" }), { target: { value: "첫 답" } });
    fireEvent.change(screen.getByRole("textbox", { name: "둘째 질문 답" }), { target: { value: "남겨 둔 초안" } });
    fireEvent.click(screen.getByRole("radio", { name: "가을" }));
    fireEvent.click(within(screen.getByRole("form", { name: "첫 질문" })).getByRole("button", { name: "이렇게 답하기" }));
    await screen.findByText("첫 답", { selector: "strong" });
    expect((screen.getByRole("textbox", { name: "둘째 질문 답" }) as HTMLTextAreaElement).value).toBe("남겨 둔 초안");
    expect((screen.getByRole("radio", { name: "가을" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "일괄 답변 (2개)" }));
    await waitFor(() => expect(api.calls.filter((call) => call.path.endsWith("/answers")).map((call) => call.body)).toEqual([
      { questionId: "a", answer: "첫 답", hash: HASH_1 },
      { answers: [{ questionId: "b", answer: "남겨 둔 초안" }, { questionId: "c", answer: "가을" }], hash: HASH_2 },
    ]));
  });

  it("restores a draft on reopen and requires review when the question wording changed", async () => {
    let shown = revision(HASH_1, { openQuestions: [{ id: "remount", text: "어디?" }] });
    const api = fakeApi(() => proposalView([shown]));
    const first = panel(api);
    fireEvent.change(await screen.findByRole("textbox", { name: "어디? 답" }), { target: { value: "서울" } });
    first.unmount();
    forgetTeamReads(); // A reopened browser gets a fresh proposal from the host.
    shown = revision(HASH_2, { openQuestions: [{ id: "remount", text: "어디에서 출발?" }] });
    panel(api);
    expect((await screen.findByRole("textbox", { name: "어디에서 출발? 답" }) as HTMLTextAreaElement).value).toBe("서울");
    expect((screen.getByRole("button", { name: "이렇게 답하기" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "작성한 답 사용" }));
    expect(api.calls.filter(call => call.method === "POST")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "이렇게 답하기" }));
    await waitFor(() => expect(api.calls.find(call => call.path.endsWith("/answers"))?.body).toEqual({ questionId: "remount", answer: "서울", hash: HASH_2 }));
  });

  it("another team in the project: the line naming it, nothing else", async () => {
    const api = fakeApi((call) => (call.method === "GET" ? proposalView([revision(HASH_1)]) : refuse(409, "team_exists", "이 프로젝트에는 이미 팀이 있습니다: 「수정 요청서 다시 내기」.")));
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "팀 구성 검토" }));
    await screen.findByLabelText("팀 공통으로 남길 마지막 지시");
    fireEvent.click(screen.getByRole("button", { name: "이 구성으로 시작" }));
    expect(await screen.findByText("이 프로젝트에는 이미 팀이 있습니다: 「수정 요청서 다시 내기」.")).toBeTruthy();
  });

  it("after approval: the making of the team, step by step, with 다시 시도 when it stops for the person", async () => {
    const view = { ...proposalView([revision(HASH_1)], "provisioning"), proposal: { ...proposalView([revision(HASH_1)]).proposal, state: "provisioning" as const, provisionId: "op1" } };
    const operation = { id: "op1", proposalId: "p1", revisionHash: HASH_1, state: "needs_person", workId: "w1", teamId: null, grantId: null, runId: null, problem: "노트에 사람이 쓴 「## 작전지도」가 있습니다.", createdAt: 1, updatedAt: 2,
      steps: [{ name: "work", state: "done", made: {}, detail: null, at: 1 }, { name: "note", state: "doing", made: {}, detail: "노트를 고치는 중이라 기다립니다", at: 2 }, { name: "team", state: "pending", made: {}, detail: null, at: null }] };
    const api = fakeApi((call) => (call.path.startsWith("/api/bots/provisions/op1") ? operation : view));
    panel(api);
    expect(await screen.findByText("노트를 고치는 중이라 기다립니다")).toBeTruthy();
    expect(screen.getByText("팀 만들기가 멈췄습니다")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /팀 만들기$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(api.calls.some((call) => call.method === "POST" && call.path === "/api/bots/provisions/op1/retry")).toBe(true));
  });
});

describe("narrow: a 대화 | 작전지도 switch instead of the plan over the conversation", () => {
  it("shows one at a time with the two keys", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains("beside") ? 560 : 0;
      return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON() {} } as DOMRect;
    });
    render(<Beside chat={<p>대화 내용</p>} content={<p>계획 내용</p>} over="chat" ratio={0.45} onRatio={() => undefined} chatLabel="대화" contentLabel="작전지도" switchName="대화" contentIcon="list" />);
    const root = document.querySelector<HTMLElement>(".beside")!;
    expect(root.dataset.narrow).toBe("one");
    expect(root.dataset.front).toBe("chat");
    fireEvent.click(screen.getByRole("button", { name: "작전지도" }));
    expect(root.dataset.front).toBe("content");
    expect(screen.getByRole("button", { name: "대화" })).toBeTruthy();
  });
});

const step = (extra: Partial<WorkflowStep>): WorkflowStep => ({ id: "st1", runId: "r1", seq: 1, memberId: "m1", kind: "work", instruction: "회신 대조", handsOver: [], state: "running", attempt: 1, commandId: null, sessionId: "s-m1", waiting: null, outputs: [], summary: null, verdict: null, startedAt: 1, endedAt: null, role: "결과 검토", ...extra });
const run = (steps: WorkflowStep[], extra: Partial<WorkflowRun> = {}): WorkflowRun => ({ id: "r1", workId: "w1", teamId: "t1", proposalId: "p1", title: "수정 요청서 다시 내기", goal: "", doneCriteria: [], state: "running", steps, createdAt: 1, updatedAt: 2, endedAt: null, ...extra });
const held = step({ state: "waiting_person", waiting: { kind: "person", question: "허락 범위 밖 요청: 지난 신청서 읽기", choices: ["이번만 허용", "범위에 추가", "거절"], askedAt: 5, hold: { id: "h1", grantId: "g1", rule: "read:outside", message: "허락 범위: 이 프로젝트 폴더 안에서만 읽기", request: { kind: "read", targets: ["/home/me/지난 신청서.pdf"], title: "프로젝트 폴더 밖 파일 읽기", detail: "요청표 3판과 비교하려고 합니다." } } } });

const work = { id: "w1", title: "HNMR 재도전 준비" } as Work;
const team = (state: Team["state"] = "active"): Team => ({ id: "t1", workId: "w1", revision: 1, state, members: [
  { id: "m1", name: "자료 점검", profileId: null, expertId: null, provider: "claude", sessionId: "s-m1", state: "active" },
  { id: "m2", name: "결과 검토", profileId: null, expertId: null, provider: "codex", sessionId: "s-m2", state: "active" },
], grantId: null, proposalId: "p1", createdAt: 1, updatedAt: 1, disbandedAt: null });

describe("팀 in the project's list column", () => {
  const section = (api: Api, onStart = vi.fn()) => render(<TeamSection api={api} state={stateWith({ sessions: { "s-m1": session("s-m1", { purpose: "자료 점검" }), "s-m2": session("s-m2", { purpose: "결과 검토" }) } })} work={work}
    folded={false} onFold={vi.fn()} visibleSessionId={null} onOpenSession={vi.fn()} onStart={onStart} onKey={vi.fn()} />);

  it("members with one state word, a second line only for the step that waits for the person, and the run line", async () => {
    const steps = [step({ id: "st0", memberId: "m1", state: "verified", sessionId: "s-m1", role: "자료 점검" }), { ...held, memberId: "m2", sessionId: "s-m2" }];
    const view: RunView = { run: run(steps), journal: [], members: [{ memberId: "m1", name: "자료 점검", sessionId: "s-m1", stepId: "st0", state: "verified" }, { memberId: "m2", name: "결과 검토", sessionId: "s-m2", stepId: "st1", state: "waiting_person" }], current: null, actions: [] };
    const api = fakeApi((call) => (call.path.startsWith("/api/bots/teams") ? [team()] : call.path.startsWith("/api/bots/runs/r1") ? view : call.path.startsWith("/api/bots/runs") ? [run(steps)] : call.path.startsWith("/api/grants") ? { grants: [] } : []));
    section(api);
    expect(await screen.findByText("일감 2단계 중 1단계 끝남")).toBeTruthy();
    const rows = [...document.querySelectorAll(".team-row")];
    expect(rows.map((row) => row.querySelector(".row-state")?.textContent)).toEqual(["확인됨", "사람 기다림"]);
    expect(rows[0]!.querySelector(".team-row-line")).toBeNull();
    expect(rows[1]!.querySelector(".team-row-line")?.textContent).toBe("허락 범위 밖 요청: 지난 신청서 읽기");
  });

  it("no team yet: one quiet row 「팀 꾸리기」 that starts the creator", async () => {
    const onStart = vi.fn();
    const api = fakeApi((call) => (call.path.startsWith("/api/grants") ? { grants: [] } : []));
    section(api, onStart);
    fireEvent.click(await screen.findByText("팀 꾸리기"));
    expect(onStart).toHaveBeenCalledWith(work);
  });
});

describe("grant entries in words", () => {
  it("범위에 추가's exact entries read as the line, a folder only when not the project's", async () => {
    const { commandWord, placeWord } = await import("./team-words.ts");
    expect(commandWord("exact:[.] make release")).toBe("make release");
    expect(commandWord("exact:[scripts] make release")).toBe("make release (폴더 scripts)");
    expect(placeWord("tree:/home/me/자료")).toBe("/home/me/자료 폴더");
    expect(placeWord("exact:/home/me/a.pdf")).toBe("/home/me/a.pdf");
  });
});
