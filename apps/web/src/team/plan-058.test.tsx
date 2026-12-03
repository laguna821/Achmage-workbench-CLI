// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MORE_STEPS_QUESTION, STOP_KINDS, type PersonCard, type ProposalRevision, type ProposalView, type RunView, type Session, type StopKind, type Team } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { PlanPanel, REENTRY_APPLIES } from "./PlanPanel.tsx";
import { ProjectTeam } from "./ProjectTeam.tsx";
import { CardView } from "../cards/PersonCard.tsx";
import { REFRAME_EFFECT, REFRAME_LABEL } from "../cards/card-words.ts";
import { forgetCardReads } from "../cards/use-cards.ts";
import { forgetTeamReads } from "./use-team.ts";

// 0.5.8 unit 51f — the plan panel's new affordances (the gateway side is unit 51d's): 「이대로 받기」 for a no-team answer
// instead of the team-making key; 「기록에서 확인」 and 「전에 이렇게 답하셨습니다: …」 (one press to confirm); a readiness
// item of kind `ask` shown as a question, not as 됨; 「질문을 바꾼다」 on the repeat-guard card and on a step failed three
// times; 「남은 계획 고치기」 on a running team, whose plan says plainly it is not yet applied to the run. And the card's
// order: the choices before the four lines and the basis; the request said once.

type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    isRemote: false, calls,
    request: vi.fn(async (method: string, path: string, body?: unknown) => {
      const call = { method, path, body };
      calls.push(call);
      const answer = route(call);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  } as unknown as Api & { calls: Call[] };
}

const AT = Date.UTC(2026, 11, 2, 6, 10);
const HASH = "a".repeat(64);
const session = (id: string, extra: Partial<Session> = {}) => ({ id, workId: "w1", provider: "claude", purpose: id, status: "idle", ...extra }) as Session;
const stateWith = (bots = 0): State => ({ ...initialState, ready: true, pkm: { ...initialState.pkm, bots }, sessions: {} });
const CREATOR = session("s-creator", { purpose: "팀 꾸리기" });

function revision(extra: Partial<ProposalRevision> = {}): ProposalRevision {
  return { hash: HASH, at: AT, by: { kind: "person" }, kind: "team_in_project", targetWorkId: "w1", title: "수정 요청서 다시 내기", why: "", goal: "요청서를 다시 낸다", doneCriteria: ["근거가 있다"], properties: {}, understanding: [],
    roles: [{ name: "자료 점검", provider: "claude", duty: "대조", reads: "노트", skills: [], leaves: "대조표", when: "처음", humanDecides: "없음", linksTo: "없음" }],
    steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [] }],
    grant: { files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: [], effects: { send_message: "ask", send_email: "ask", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 6, maxSteps: 10, expiresAt: null } },
    readiness: [], openQuestions: [], ...extra } as unknown as ProposalRevision;
}
const viewOf = (rev: ProposalRevision, extra: Record<string, unknown> = {}, readiness: ProposalView["readiness"] = []): ProposalView => ({
  proposal: { id: "p1", caseId: null, creatorSessionId: "s-c", state: "interviewing", revisions: [rev], approvedHash: null, approvedAt: null, provisionId: null, createdAt: 1, updatedAt: 2, workId: "w1", entrance: "team", ...extra },
  plan: "## 작전지도", readiness,
}) as ProposalView;
const noCards = { cards: [], passages: [], at: AT, decided: [] };
const panel = (api: Api) => render(<PlanPanel api={api} state={stateWith(1)} proposalId="p1" onOpenSession={vi.fn()} onOpenDocument={vi.fn()} />);

beforeEach(() => { forgetCardReads(true); forgetTeamReads(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the plan panel's new affordances", () => {
  const NO_TEAM = revision({ roles: [], steps: [], way: { rung: "tool", why: "변환 한 번이면 된다", notCheaper: "없앨 수는 없다", instead: "회신을 받으면 변환기로 대조표를 만든다" } } as Partial<ProposalRevision>);

  it("a no-team answer: 「이대로 받기」 (never the team-making key); one press takes it bound to the hash and says where the line went", async () => {
    let view = viewOf(NO_TEAM);
    const api = fakeApi((call) => call.path === "/api/bots/cards" ? noCards
      : call.path.endsWith("/accept") ? (view = viewOf(NO_TEAM, { state: "approved", approvedHash: HASH }), { proposalId: "p1", hash: HASH, state: "approved", line: "이 일은 팀 없이: 회신을 받으면 변환기로 대조표를 만든다", written: true, problem: null })
      : view);
    panel(api);
    const key = await screen.findByRole("button", { name: "이대로 받기" });
    expect(screen.queryByRole("button", { name: /팀 만들기/ })).toBeNull();
    // what is taken is shown — the way and why — not an empty team (no roles / steps / grant sections)
    expect(document.querySelector("[data-plan-way]")!.textContent).toContain("도구 하나 — 회신을 받으면 변환기로 대조표를 만든다");
    expect(document.querySelector(".team-role-table")).toBeNull();
    expect(screen.queryByText("허락 범위")).toBeNull();
    expect(screen.getByText(/고르면: 팀을 만들지 않고, 프로젝트 노트에 「이 일은 팀 없이: 회신을 받으면 변환기로 대조표를 만든다」 한 줄을 남깁니다/)).toBeTruthy();
    fireEvent.click(key);
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/proposals/p1/accept")).toBe(true));
    expect(api.calls.find((call) => call.path.endsWith("/accept"))!.body).toEqual({ hash: HASH });
    expect(api.calls.some((call) => call.path.endsWith("/approve") || call.path.endsWith("/decide"))).toBe(false);
    expect(await screen.findByText(/받았습니다\. 프로젝트 노트에 남겼습니다: 이 일은 팀 없이/)).toBeTruthy();
  });

  it("a no-team answer with an open 정할 것: one press 「이대로 받기(정할 것 1개는 추천대로)」 sends proceed", async () => {
    const rev = { ...NO_TEAM, openQuestions: [{ id: "q", text: "어디에 둘까요?", recommended: "노트" }] } as ProposalRevision;
    const api = fakeApi((call) => call.path === "/api/bots/cards" ? noCards : call.path.endsWith("/accept") ? { proposalId: "p1", hash: HASH, state: "approved", line: "이 일은 팀 없이: …", written: true, problem: null } : viewOf(rev));
    panel(api);
    fireEvent.click(await screen.findByRole("button", { name: "이대로 받기(정할 것 1개는 추천대로)" }));
    await waitFor(() => expect(api.calls.find((call) => call.path.endsWith("/accept"))?.body).toEqual({ hash: HASH, proceed: true }));
  });

  it("an answer filled from the record reads 「기록에서 확인」; one with an earlier answer offers it, confirmed in one press", async () => {
    const rev = revision({ openQuestions: [
      { id: "a", text: "어디까지 할까요?", answer: "요청서까지", answeredBy: "record" },
      { id: "b", text: "업체에는 누가 보내나요?", earlierAnswer: "내가 직접 보낸다" },
    ] } as Partial<ProposalRevision>);
    const api = fakeApi((call) => call.path === "/api/bots/cards" ? noCards : call.path.endsWith("/answers") ? { proposal: viewOf(rev).proposal, hash: HASH } : viewOf(rev));
    panel(api);
    expect(await screen.findByText("(기록에서 확인)")).toBeTruthy();
    expect(screen.queryByText("(대화에서 정함)")).toBeNull();
    const earlier = document.querySelector("[data-earlier-answer]") as HTMLElement;
    expect(earlier.textContent).toContain("전에 이렇게 답하셨습니다: 내가 직접 보낸다");
    fireEvent.click(within(earlier).getByRole("button", { name: "이 답 그대로" }));
    await waitFor(() => expect(api.calls.find((call) => call.path.endsWith("/answers"))?.body).toEqual({ questionId: "b", answer: "내가 직접 보낸다", hash: HASH }));
  });

  it("a readiness item of kind `ask` is shown as a question, never as 됨", async () => {
    const api = fakeApi((call) => call.path === "/api/bots/cards" ? noCards
      : viewOf(revision(), {}, [{ id: "ledger", label: "내가 하는 단계", ok: true, detail: "(지금 1가지 → 팀이 돌면 2가지)", fix: null, ask: MORE_STEPS_QUESTION }, { id: "engine", label: "엔진 로그인", ok: true, detail: null, fix: null }]));
    panel(api);
    const ask = await waitFor(() => { const found = document.querySelector("[data-ask]") as HTMLElement | null; expect(found).toBeTruthy(); return found!; });
    expect(ask.textContent).toContain("물어볼 것");
    expect(ask.textContent).toContain(MORE_STEPS_QUESTION);
    expect(ask.textContent).toContain("지금 1가지 → 팀이 돌면 2가지");
    expect(ask.textContent).not.toMatch(/됨/);
    expect((document.querySelector("[data-ok=\"true\"]:not([data-ask])") as HTMLElement).textContent).toContain("됨");
  });

  it("a re-entry's plan (남은 계획 고치기) shows what changes and the grant's lines apart; approving (no card) sends the hash AND the grant revision shown, once", async () => {
    // 0.5.8 55a: B3 applies an approved re-entry to the running team (51f said it did not yet).
    let view = viewOf(revision(), { entrance: "amend", reentry: { runId: "r1", stepId: null, teamId: "t1", proposalId: "p0" } });
    const preview = { proposalId: view.proposal.id, entrance: "amend", hash: HASH, runId: "r1", teamId: "t1", grantRevision: 3, inFlight: [], membersAdded: [], membersRemoved: [], state: "open", line: "승인하면 일감 「회신 대조」의 남은 단계가 이 판으로 바뀝니다.",
      changes: [{ kind: "finished", seq: 1, newSeq: 1, role: "자료 점검", old: "대조", new: "대조", line: "1단계 「자료 점검」: 그대로(끝난 단계는 다시 돌지 않습니다)" }, { kind: "added", seq: null, newSeq: 3, role: "검토", old: null, new: "확인", line: "단계 추가: 3단계 「검토」 — 확인" }],
      plan: [], grant: { widening: ["묻지 않는 명령: pandoc"], narrowing: [] } };
    const api = fakeApi((call) => call.path === "/api/bots/cards" ? noCards
      : call.path.startsWith("/api/bots/amend/proposals/") ? { ...preview, state: view.proposal.state === "approved" ? "applied" : "open" }
      : call.path.endsWith("/approve") ? (view = viewOf(revision(), { entrance: "amend", state: "approved", approvedHash: HASH }), { proposal: view.proposal, provision: null, provisionProblem: "남은 단계를 이 판으로 바꾸었습니다. 끝난 단계는 그대로입니다." })
      : view);
    panel(api);
    expect(await screen.findByText(/단계 추가: 3단계 「검토」 — 확인/)).toBeTruthy();
    expect(screen.getByText(/그대로\(끝난 단계는 다시 돌지 않습니다\)/)).toBeTruthy();
    expect(document.querySelector("[data-amend-widens]")!.textContent).toContain("+ 묻지 않는 명령: pandoc");
    expect(screen.getByText(new RegExp(REENTRY_APPLIES.slice(0, 20)))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "이 판(1판)으로 바꾸기" }));
    await waitFor(() => expect(api.calls.filter((call) => call.path.endsWith("/approve"))).toHaveLength(1));
    expect(api.calls.find((call) => call.path.endsWith("/approve"))!.body).toEqual({ hash: HASH, grantRevision: 3 });
    expect(await screen.findByText(/남은 단계를 이 판으로 바꾸었습니다/)).toBeTruthy();
  });
});

const CARD_AT = AT;
function cardOf(kind: StopKind, extra: Partial<PersonCard> = {}): PersonCard {
  const def = STOP_KINDS[kind];
  return {
    id: `${kind}:st1:1`, kind, headline: `3단계 「자료 점검」가 허락 범위 밖의 명령 실행을 하려다 멈췄습니다: make deploy`,
    subject: { workId: "w1", work: "HNMR", runId: "r1", run: "회신 대조", stepId: "st1", step: "3단계 「자료 점검」", member: "자료 점검" },
    revision: "f".repeat(32), judgement: def.judgement, prevents: def.prevents, done: "단계 7개 중 2개 끝남.", stopped: "3단계와 그 뒤 단계가 멈춰 있습니다.", kept: "일감은 그대로 남습니다.",
    basis: { request: kind === "hold" ? { kind: "command", text: "make deploy", cwd: null, tool: null } : null, places: ["프로젝트 폴더"], rule: "허락 범위 밖 — 승인한 허락 범위에 이 명령 줄이 없습니다.", documents: [{ name: "대조표.md", revision: 2 }], counts: [], lines: [] },
    choices: def.choices.map((choice) => ({ id: choice.id, label: choice.label, effect: `${choice.label}의 효과`, widens: choice.widens, outward: choice.outward })), systemInitiated: def.systemInitiated, createdAt: CARD_AT, decided: null, ...extra,
  };
}

describe("the card: the order a person reads it in, the request once, 「질문을 바꾼다」", () => {
  it("headline → judgement → choices → four lines → basis; the request block is left out when the headline holds it whole", () => {
    render(<CardView api={fakeApi(() => null)} card={cardOf("hold")} onReload={vi.fn()} />);
    const parts = [".person-card-headline", ".person-card-judgement", ".person-card-choices", ".person-card-lines", ".person-card-basis"].map((selector) => document.querySelector(selector)!);
    for (let index = 1; index < parts.length; index += 1) expect(parts[index - 1]!.compareDocumentPosition(parts[index]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector(".person-card-request")).toBeNull();
    expect(document.querySelector(".person-card-basis")!.textContent).toContain("하는 곳 프로젝트 폴더");
    expect((document.querySelector("details.person-card-basis") as HTMLDetailsElement).open).toBe(true);
  });
  it("a request the headline shortened is shown in full in the basis", () => {
    const long = `make deploy ${"--flag ".repeat(30)}`.trim();
    render(<CardView api={fakeApi(() => null)} card={cardOf("hold", { headline: `…하려다 멈췄습니다: ${long.slice(0, 100)}…`, basis: { ...cardOf("hold").basis, request: { kind: "command", text: long, cwd: null, tool: null } } })} onReload={vi.fn()} />);
    expect(document.querySelector(".person-card-request pre")!.textContent).toBe(long);
  });
  it.each([
    ["limit_repeat", "limit_repeat:st1:1", true],
    ["step_failed", "failed:st1:3", true],
    ["step_failed", "failed:st1:2", false],
    ["hold", "hold:st1:1", false],
  ] as const)("「질문을 바꾼다」 on %s (%s): %s", (kind, id, offered) => {
    render(<CardView api={fakeApi(() => null)} card={cardOf(kind, { id })} onReload={vi.fn()} />);
    expect(Boolean(screen.queryByRole("button", { name: REFRAME_LABEL }))).toBe(offered);
    if (offered) expect(document.querySelector("[data-reframe]")!.textContent).toContain(REFRAME_EFFECT);
  });
  it("「질문을 바꾼다」 calls the creator back for that step and opens its conversation; the card keeps waiting", async () => {
    const api = fakeApi(() => ({ proposal: { id: "p2" }, session: CREATOR, sent: true, problem: null }));
    const onCreator = vi.fn();
    render(<CardView api={api} card={cardOf("limit_repeat", { id: "limit_repeat:st1:1" })} onReload={vi.fn()} onCreator={onCreator} />);
    fireEvent.click(screen.getByRole("button", { name: REFRAME_LABEL }));
    await waitFor(() => expect(onCreator).toHaveBeenCalledWith(CREATOR));
    expect(api.calls[0]).toEqual({ method: "POST", path: "/api/bots/creators", body: { entrance: "reframe", runId: "r1", stepId: "st1", activate: true } });
    expect(screen.getByText("크리에이터 대화를 열었습니다. 이 카드는 그대로 기다립니다.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "이어서 하기" })).toBeTruthy();
  });
});

describe("「남은 계획 고치기」 on a running team", () => {
  it("calls the creator back for the run (entrance amend) and opens its conversation", async () => {
    const team = { id: "t1", workId: "w1", proposalId: "p0", state: "active", grantId: null, members: [{ id: "m1", name: "자료 점검", provider: "claude", sessionId: "s-m1", state: "active" }], createdAt: 1, updatedAt: 1 } as unknown as Team;
    const run = { run: { id: "r1", workId: "w1", teamId: "t1", proposalId: "p0", title: "회신 대조", goal: "", state: "running", doneCriteria: [], steps: [{ id: "st1", runId: "r1", seq: 1, memberId: "m1", kind: "work", instruction: "대조", handsOver: [], state: "running", attempt: 1, commandId: null, sessionId: "s-m1", waiting: null, outputs: [], summary: null, verdict: null, startedAt: 1, endedAt: null, role: "자료 점검", requestId: null, sent: 1 }], createdAt: 1, updatedAt: 1, endedAt: null },
      current: null, actions: ["end"], members: [] } as unknown as RunView;
    const api = fakeApi((call) => call.path.startsWith("/api/bots/teams") ? [team] : call.path.startsWith("/api/bots/proposals") ? [] : call.path.startsWith("/api/grants") ? { grants: [] }
      : call.path.startsWith("/api/bots/runs?") ? [run.run] : call.path === "/api/bots/runs/r1" ? run : call.path === "/api/bots/cards" ? noCards
      : call.path === "/api/bots/creators" ? { proposal: { id: "p3" }, session: CREATOR, sent: true, problem: null } : null);
    const onOpenSession = vi.fn();
    render(<ProjectTeam api={api} state={stateWith(1)} workId="w1" onOpenSession={onOpenSession} onOpenDocument={vi.fn()} />);
    const key = await screen.findByRole("button", { name: "남은 계획 고치기" });
    expect(key.getAttribute("title")).toContain("끝난 단계는 그대로");
    fireEvent.click(key);
    await waitFor(() => expect(api.calls.find((call) => call.path === "/api/bots/creators")?.body).toEqual({ entrance: "amend", runId: "r1", activate: true }));
    await waitFor(() => expect(onOpenSession).toHaveBeenCalled(), { timeout: 7_000 });
    expect(onOpenSession.mock.calls[0]![0]).toMatchObject({ id: "s-creator" });
  }, 10_000);
});
