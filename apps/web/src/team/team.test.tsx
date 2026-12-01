// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposalRevision, ProposalView, RunView, RunWaitingList, Session, Team, WorkflowRun, WorkflowStep, Work } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { leadState, stepRowState } from "../row-state.ts";
import { Beside } from "../components/companion/Beside.tsx";
import { PlanPanel } from "./PlanPanel.tsx";
import { BudgetCard, HeldCard } from "./StepCards.tsx";
import { TeamSection } from "./TeamSection.tsx";
import { NowTeam } from "./NowTeam.tsx";
import { forgetTeamReads } from "./use-team.ts";

// The project team's screens over the routes: one state word per step, the approve key bound to the revision on
// screen (its hash; a 409 re-reads and says so), unanswered questions → 그대로 진행, the narrow switch, the held
// request's three answers, the list column's 팀, and 지금 folding once seen.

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
      const answer = route(call);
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

  it("sends the hash of the revision on screen", async () => {
    const api = fakeApi((call) => (call.method === "GET" ? proposalView([revision(HASH_1)]) : { proposalId: "p1", hash: HASH_1, provisionId: "op1", approvedAt: 3, state: "approved", provision: null, provisionProblem: null }));
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "이 판(1판)으로 팀 만들기" }));
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/proposals/p1/approve")).toBe(true));
    expect(api.calls.find((call) => call.path.endsWith("/approve"))?.body).toEqual({ hash: HASH_1 });
  });

  it("a 409 '제안이 바뀌었습니다' reads the plan again, says so in place, and the key then carries the new revision", async () => {
    let revisions = [revision(HASH_1)];
    const api = fakeApi((call) => {
      if (call.method === "GET") return proposalView(revisions);
      revisions = [revision(HASH_1), revision(HASH_2, { goal: "요청서 준비까지만 한다." })];
      return refuse(409, "proposal_changed", "제안이 바뀌었습니다. 다시 확인해 주세요.");
    });
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "이 판(1판)으로 팀 만들기" }));
    await screen.findByText("제안이 바뀌었습니다. 새 판을 읽은 뒤 다시 눌러 주세요.");
    const key = await screen.findByRole("button", { name: "이 판(2판)으로 팀 만들기" });
    expect(key.getAttribute("data-hash")).toBe(HASH_2);
    expect(screen.getByText("요청서 준비까지만 한다.")).toBeTruthy();
  });

  it("unanswered questions offer 그대로 진행, which approves with proceed", async () => {
    const asked = revision(HASH_1, { openQuestions: [{ id: "q1", text: "요청서 준비까지인가요, 수정 완료 확인까지인가요?", choices: ["요청서 준비까지", "수정 완료 확인까지"], recommended: "수정 완료 확인까지" }] });
    const api = fakeApi((call) => (call.method === "GET" ? proposalView([asked]) : { proposalId: "p1", hash: HASH_1, provisionId: "op1", approvedAt: 3, state: "approved", provision: null, provisionProblem: null }));
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "이 판(1판)으로 팀 만들기" }));
    expect(api.calls.some((call) => call.path.endsWith("/approve"))).toBe(false);
    expect(screen.getByText(/답하지 않은 질문이 1개 있습니다/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "그대로 진행" }));
    await waitFor(() => expect(api.calls.find((call) => call.path.endsWith("/approve"))?.body).toEqual({ hash: HASH_1, proceed: true }));
  });

  it("a question answered from the plan's side posts its answer with the shown hash", async () => {
    const asked = revision(HASH_1, { openQuestions: [{ id: "q1", text: "어디까지인가요?", choices: ["요청서 준비까지", "수정 완료 확인까지"], recommended: "수정 완료 확인까지" }] });
    const api = fakeApi((call) => (call.method === "GET" ? proposalView([asked]) : { proposal: {}, hash: HASH_2 }));
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "이렇게 답하기" }));
    await waitFor(() => expect(api.calls.find((call) => call.path.endsWith("/answers"))?.body).toEqual({ questionId: "q1", answer: "수정 완료 확인까지", hash: HASH_1 }));
  });

  it("another team in the project: the line naming it, nothing else", async () => {
    const api = fakeApi((call) => (call.method === "GET" ? proposalView([revision(HASH_1)]) : refuse(409, "team_exists", "이 프로젝트에는 이미 팀이 있습니다: 「수정 요청서 다시 내기」.")));
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "이 판(1판)으로 팀 만들기" }));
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

describe("the held request's card", () => {
  it.each([["이번만 허용", "이번만 허용을 골랐습니다."], ["거절", "거절을 골랐습니다. 그 요청은 실행되지 않았습니다."]])("「%s」 sends that choice", async (choice, said) => {
    const api = fakeApi(() => ({ run: run([held]), journal: [], members: [], current: null, actions: [] }));
    render(<HeldCard api={api} run={run([held])} step={held} onActed={vi.fn()} />);
    expect(screen.getByText("실행하지 않았습니다. 정해 주실 때까지 이 단계만 멈춰 있고, 다른 팀원은 계속 일합니다.")).toBeTruthy();
    expect(screen.getByText("/home/me/지난 신청서.pdf")).toBeTruthy();
    expect(screen.getByText("허락 범위: 이 프로젝트 폴더 안에서만 읽기")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: choice }));
    expect(await screen.findByText(said)).toBeTruthy();
    expect(api.calls[0]).toEqual({ method: "POST", path: "/api/bots/runs/r1/steps/st1/answer", body: { choice } });
  });

  it("「범위에 추가」 shows what was added and what could not be, when the answer carries both", async () => {
    const api = fakeApi(() => ({ run: run([held]), journal: [], members: [], current: null, actions: [], hold: { added: [{ kind: "read", targets: ["/home/me/지난 신청서.pdf"], title: "", detail: null }], notAdded: [{ request: { kind: "command", targets: ["ssh host"], title: "", detail: null }, why: "원격 접속 프로그램은 넣지 않습니다." }] } }));
    render(<HeldCard api={api} run={run([held])} step={held} onActed={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "범위에 추가" }));
    expect(await screen.findByText("범위에 더한 것: /home/me/지난 신청서.pdf")).toBeTruthy();
    expect(screen.getByText("더하지 못한 것: ssh host (원격 접속 프로그램은 넣지 않습니다.)")).toBeTruthy();
  });

  it("「범위에 추가」 without that in the answer reads the grant's new revision and names what it added", async () => {
    const draft = revision(HASH_1).grant;
    const api = fakeApi((call) => call.path === "/api/grants/g1"
      ? { grant: {}, revisions: [{ revision: 1, draft, at: 1, by: "approval" }, { revision: 2, draft: { ...draft, commands: { allow: [...draft.commands.allow, "make release"] } }, at: 10, by: "person" }] }
      : { run: run([held]), journal: [], members: [], current: null, actions: [] });
    render(<HeldCard api={api} run={run([held])} step={held} onActed={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "범위에 추가" }));
    expect(await screen.findByText("묻지 않고 쓰는 명령: make release")).toBeTruthy();
    expect(screen.getByText("허락 범위 2판에 더했습니다.")).toBeTruthy();
  });

  it("「범위에 추가」 when the grant got no new revision says nothing was added", async () => {
    const draft = revision(HASH_1).grant;
    const api = fakeApi((call) => call.path === "/api/grants/g1" ? { grant: {}, revisions: [{ revision: 1, draft, at: 1, by: "approval" }] } : { run: run([held]), journal: [], members: [], current: null, actions: [] });
    render(<HeldCard api={api} run={run([held])} step={held} onActed={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "범위에 추가" }));
    expect(await screen.findByText(/범위에 더한 것이 없습니다/)).toBeTruthy();
  });
});

describe("the budget card", () => {
  const budgeted = step({ state: "waiting_person", waiting: { kind: "person", question: "허락 범위의 한도: 오늘 팀원에게 보낼 수 있는 요청 수(2번)를 다 썼습니다.", choices: ["이어서 하기", "여기까지"], askedAt: 5, budget: { line: "오늘 팀원에게 보낼 수 있는 요청 수(2번)를 다 썼습니다.", why: "rework", from: "rework", text: null, checking: null } } });
  it("names the limit in the gateway's words; 이어서 하기 refused shows the gateway's line; 여기까지 sends its choice", async () => {
    const api = fakeApi((call) => ((call.body as { choice?: string }).choice === "이어서 하기" ? refuse(409, "budget", "아직 허락 범위의 한도에 걸려 보내지 않았습니다: 오늘 팀원에게 보낼 수 있는 요청 수(2번)를 다 썼습니다. 한도가 풀린 뒤에 다시 눌러 주세요.") : { run: run([budgeted]), journal: [], members: [], current: null, actions: [] }));
    render(<BudgetCard api={api} run={run([budgeted])} step={budgeted} onActed={vi.fn()} />);
    expect(screen.getByText("오늘 팀원에게 보낼 수 있는 요청 수(2번)를 다 썼습니다.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "이어서 하기" }));
    expect(await screen.findByText(/아직 허락 범위의 한도에 걸려 보내지 않았습니다/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "여기까지" }));
    await waitFor(() => expect(api.calls.at(-1)?.body).toEqual({ choice: "여기까지" }));
  });
});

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

describe("지금: what the teams wait for", () => {
  const waiting: RunWaitingList = {
    person: [{ runId: "r1", stepId: "st1", workId: "w1", title: "수정 요청서 다시 내기", member: "결과 검토", kind: "person", line: "허락 범위 밖 요청: 지난 신청서 읽기", choices: ["이번만 허용", "범위에 추가", "거절"], since: 5 }],
    external: [{ runId: "r1", stepId: "st2", workId: "w1", title: "수정 요청서 다시 내기", member: "요청안 작성", kind: "external", line: "M2PI의 PDF 회신", since: 6 }],
    check: [],
  };
  it("shows 사람 and 회신 the first time, answers a held request in place, and folds to one band once seen", async () => {
    const api = fakeApi((call) => (call.method === "GET" ? waiting : { run: run([]), journal: [], members: [], current: null, actions: [] }));
    const state = stateWith({ works: { w1: work } });
    const first = render(<NowTeam api={api} state={state} onOpenSession={vi.fn()} />);
    expect(await screen.findByText("허락 범위 밖 요청: 지난 신청서 읽기")).toBeTruthy();
    expect(screen.getByText("M2PI의 PDF 회신")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "이번만 허용" }));
    await waitFor(() => expect(api.calls.some((call) => call.method === "POST" && call.path === "/api/bots/runs/r1/steps/st1/answer")).toBe(true));
    first.unmount();
    forgetTeamReads();
    render(<NowTeam api={api} state={state} onOpenSession={vi.fn()} />);
    const band = await screen.findByRole("button", { name: /프로젝트 팀이 기다리는 것: 사람 1, 회신 1/ });
    expect(screen.queryByText("M2PI의 PDF 회신")).toBeNull();
    act(() => { fireEvent.click(band); });
    expect(screen.getByText("M2PI의 PDF 회신")).toBeTruthy();
  });
});

describe("the held card's rule line", () => {
  it("shows the plain rule when the gateway hands over only the engine's prompt", () => {
    const request = { kind: "command" as const, targets: ["make deploy"], title: "이 명령을 실행할까요?", detail: "make deploy" };
    const prompt = step({ state: "waiting_person", waiting: { kind: "person", question: "허락 범위 밖 요청: 이 명령을 실행할까요?", choices: ["이번만 허용", "범위에 추가", "거절"], askedAt: 5, hold: { id: "s|r", grantId: "g1", rule: "outside", message: "이 명령을 실행할까요?", request } } });
    render(<HeldCard api={fakeApi(() => null)} run={run([prompt])} step={prompt} onActed={vi.fn()} />);
    expect(screen.getByText("이 허락 범위에 없는 명령 실행입니다.")).toBeTruthy();
    expect(screen.getByText("명령 실행")).toBeTruthy();
    expect(screen.queryByText("왜")).toBeNull();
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
