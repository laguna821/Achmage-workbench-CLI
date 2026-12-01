// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GrantDraft, ProposalRevision, ProposalSummary, ProposalView, Session, Work } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { forgetTeamReads } from "../team/use-team.ts";
import { grantLines, outsideWarning } from "../team/team-words.ts";
import { AuditSheet, decisionWords, ruleWords, whoWords } from "./AuditSheet.tsx";
import { LentExpert } from "./LentExpert.tsx";
import { OfferCard, caseProposals, offerWords } from "./OfferCard.tsx";
import { OffersSwitch } from "./OffersSwitch.tsx";

// The follow-up surfaces (0.5.7 C4 + D2 + F2): the 제안 card (never less than the messenger), the switch, a lent expert's
// badge, and 기록.

type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return { isRemote: false, calls, request: vi.fn(async (method: string, path: string, body?: unknown) => { const call = { method, path, body }; calls.push(call); const answer = route(call); if (answer instanceof Error) throw answer; return answer; }) } as unknown as Api & { calls: Call[] };
}
const expertHome = { id: "w-e", title: "학술지 운영 담당", expertHome: { expertId: "e1" } } as unknown as Work;
const stateWith = (extra: Partial<State> = {}): State => ({ ...initialState, ready: true, works: { "w-e": expertHome }, sessions: { "s-c": { id: "s-c", workId: "w-e", purpose: "계획", status: "idle", creator: { proposalId: "p1" } } as Session }, ...extra });
const wide: GrantDraft = { files: { write: "project", read: "project" }, commands: { allow: ["pandoc"] }, network: { fetch: "read" }, tools: ["workbench-peers", "credential:업체 메일", "mcp:drive/upload"],
  effects: { send_message: "deny", send_email: "ask", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 10, maxSteps: 5, expiresAt: null } };
const revision: ProposalRevision = { hash: "d".repeat(64), at: 1, by: { kind: "relay", fromSessionId: "s-c" }, kind: "new_project", targetWorkId: null, title: "HNMR 수정 요청 건 대응", why: "업체가 회신했습니다.", understanding: [], goal: "요청서를 다시 낸다.", doneCriteria: [], properties: {},
  roles: [{ name: "자료 점검", provider: "claude", expertId: "e1", duty: "d", reads: "", skills: [], leaves: "l", when: "", humanDecides: "", linksTo: "" }], steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "i", handsOver: [] }],
  grant: wide, readiness: [], openQuestions: [{ id: "q", text: "어디까지인가요?", recommended: "요청서까지" }] };
const summary: ProposalSummary = { id: "p1", workId: null, entrance: null, state: "interviewing", title: revision.title, creatorSessionId: "s-c", revisions: 1, hash: revision.hash, openQuestions: 1, snoozedUntil: null, approvedHash: null, updatedAt: 5, caseId: "k1", offer: { state: "none", hash: null, at: null, where: [] } };
const view: ProposalView = { proposal: { id: "p1", caseId: "k1", creatorSessionId: "s-c", state: "interviewing", revisions: [revision], approvedHash: null, approvedAt: null, provisionId: null, createdAt: 1, updatedAt: 5 }, plan: "", readiness: [{ id: "r", label: "Claude 로그인", ok: false, detail: null, fix: "설정에서 로그인" }], offer: { state: "none", hash: null, at: null, where: [] } };

beforeEach(() => { forgetTeamReads(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the grant in words: never less than the messenger's line", () => {
  it("names read tools, stored credentials and outside tools by class, and warns", () => {
    const lines = grantLines(wide);
    expect(lines).toContain("읽기 도구: 이 프로젝트의 다른 대화 읽기");
    expect(lines).toContain("비밀 보관함 항목 1개: 업체 메일");
    expect(lines).toContain("바깥에 쓸 수 있는 도구 1개: 연결 도구 drive/upload");
    expect(outsideWarning(wide)).toBe("주의: 이 허락 범위로는 프로젝트 밖에 쓰거나 보낼 수 있는 도구 · 항목 2개를 묻지 않고 씁니다.");
    expect(outsideWarning({ ...wide, tools: ["workbench-peers"] })).toBeNull();
  });
});

describe("the 제안 card", () => {
  it("says what the message says: why, goal, roles with the lent expert, the whole grant and its warning, readiness, the question, where it went", async () => {
    const api = fakeApi((call) => (call.method === "GET" ? view : call.path === "/api/bots/offers/send" ? [] : {}));
    const onOpenSession = vi.fn();
    render(<OfferCard api={api} state={stateWith()} summary={summary} finder="학술지 운영 담당" onOpenSession={onOpenSession} onChanged={vi.fn()} />);
    const card = await screen.findByRole("article", { name: "제안: HNMR 수정 요청 건 대응" });
    await within(card).findByText("업체가 회신했습니다.");
    expect(within(card).getByText("자료 점검(Claude · 전문가 「학술지 운영 담당」)")).toBeTruthy();
    expect(card.querySelector("[data-grant-warning]")!.textContent).toContain("2개를 묻지 않고 씁니다");
    expect(within(card).getByText(/Claude 로그인 — 설정에서 로그인/)).toBeTruthy();
    expect(within(card).getByText(/어디까지인가요\? \(권장: 요청서까지\)/)).toBeTruthy();
    expect(within(card).getByText("아직 메신저로 보내지 않음")).toBeTruthy();
    // No approve key on the card: approving is the plan panel's, bound to the revision on screen there.
    expect(within(card).queryByRole("button", { name: /승인|만들기$/ })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "계획 보기" }));
    expect(onOpenSession).toHaveBeenCalledWith(stateWith().sessions["s-c"]);
    fireEvent.click(within(card).getByRole("button", { name: "그대로 진행 → 메신저로 보내기" }));
    await waitFor(() => expect(api.calls.find((call) => call.path === "/api/bots/offers/send")?.body).toEqual({ proposalId: "p1", hash: revision.hash }));
    fireEvent.click(within(card).getByRole("button", { name: "보류" }));
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/proposals/p1/snooze")).toBe(true));
  });
  it("lists only open proposals from a case, not snoozed; words for each message state", () => {
    expect(caseProposals([summary, { ...summary, id: "p2", caseId: null }, { ...summary, id: "p3", state: "approved" }, { ...summary, id: "p4", snoozedUntil: Date.now() + 1000 }]).map((entry) => entry.id)).toEqual(["p1"]);
    expect(offerWords({ state: "held", hash: null, at: null, where: [] })).toBe("메신저가 잠겨 있어 보류됨(열리면 보냄)");
    expect(offerWords({ state: "off", hash: null, at: null, where: [] })).toBe("메신저로 받기가 꺼져 있음");
  });
});

describe("the switch 「전문가의 제안을 메신저로 받기」", () => {
  it("reads and writes the setting; absent route hides it", async () => {
    let on = true;
    const api = fakeApi((call) => { if (call.method === "POST") on = (call.body as { messenger: boolean }).messenger; return { messenger: on }; });
    render(<OffersSwitch api={api} />);
    const box = await screen.findByRole("switch", { name: "전문가의 제안을 메신저로 받기" }) as HTMLInputElement;
    await waitFor(() => expect(box.checked).toBe(true));
    fireEvent.click(box);
    await waitFor(() => expect(box.checked).toBe(false));
    expect(api.calls.at(-1)).toMatchObject({ method: "POST", path: "/api/bots/offers/settings", body: { messenger: false } });
    cleanup();
    render(<OffersSwitch api={fakeApi(() => new ApiRequestError(404, { code: "not_found", message: "x" }))} />);
    await waitFor(() => expect(screen.queryByRole("switch")).toBeNull());
  });
});

describe("a lent expert and 기록", () => {
  it("the badge names the expert and opens its page", () => {
    const onOpenWork = vi.fn();
    render(<LentExpert state={stateWith()} expertId="e1" onOpenWork={onOpenWork} />);
    fireEvent.click(screen.getByRole("button", { name: "전문가 「학술지 운영 담당」" }));
    expect(onOpenWork).toHaveBeenCalledWith(expertHome);
  });
  it("기록: who, what, decision, rule, when — filtered by decision, newest first, no ids", async () => {
    const state = stateWith({ sessions: { m: { id: "m", workId: "w1", purpose: "자료 점검", status: "idle", teamMember: { teamId: "t", memberId: "x" } } as Session } });
    const rows = [
      { id: 2, at: 2000, sessionId: "m", actor: { kind: "team", runId: "r", stepId: "s" }, request: { kind: "command", targets: ["curl example.com"], title: "curl 실행" }, decision: "hold", rule: "outside:command", grantId: "g1" },
      { id: 1, at: 1000, sessionId: "m", actor: { kind: "team", runId: "r", stepId: "s" }, request: { kind: "edit", targets: ["/p/대조표.md"], title: "파일 고치기" }, decision: "allow", rule: "project", grantId: "g1" },
      { id: 3, at: 3000, sessionId: "m", actor: { kind: "person" }, request: { kind: "other", targets: [], title: "대기 요청에 대한 사람의 답: 이번만 허용" }, decision: "ask", rule: "person:once", grantId: "g1" },
    ];
    const api = fakeApi(() => ({ rows }));
    render(<AuditSheet api={api} state={state} title="프로젝트 팀의 허락 범위" grantIds={["g1"]} onClose={vi.fn()} />);
    const table = await screen.findByRole("table");
    const lines = within(table).getAllByRole("row").slice(1).map((row) => row.getAttribute("data-audit-decision"));
    expect(lines).toEqual(["person", "hold", "allow"]);
    expect(within(table).getByText("사람이 이번만 허용")).toBeTruthy();
    expect(within(table).getAllByText("팀원 「자료 점검」").length).toBe(2);
    expect(within(table).getByText("파일 고치기 — p/대조표.md")).toBeTruthy();
    expect(within(table).getByText("허락 범위의 파일")).toBeTruthy();
    expect(table.textContent).not.toMatch(/g1|grant:|outside:/);
    fireEvent.change(screen.getByRole("combobox", { name: "결정으로 거르기" }), { target: { value: "hold" } });
    expect(within(screen.getByRole("table")).getAllByRole("row").length).toBe(2);
    expect(api.calls[0]!.path).toBe("/api/policy/audit?grantId=g1&limit=50");
    expect(decisionWords({ decision: "deny", rule: "deny:vault" }).word).toBe("거절");
    expect(ruleWords("deny:vault")).toBe("고정 금지 목록(볼트)");
    expect(whoWords({ actor: { kind: "expert", expertId: "e1", missionId: "m1" }, sessionId: "zz" }, stateWith())).toBe("임무 · 전문가 「학술지 운영 담당」");
  });
});
