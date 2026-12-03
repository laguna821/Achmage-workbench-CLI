// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STOP_KINDS, type CardsList, type PersonCard, type ProposalOffer, type ProposalRevision, type ProposalView } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { NowCards } from "./NowCards.tsx";
import { PLAN_SEND_LABEL } from "./PlanSend.tsx";
import { forgetCardReads } from "./use-cards.ts";
import { forgetTeamReads } from "../team/use-team.ts";

// 0.5.8 51g item 5: 「메신저로 보내기」 is back for a proposal 지금 shows as a plan card (51b removed the 0.5.7 offer card and
// this key with it) — a quiet action beside the card, not one of its choices; only for a messenger proposal not sent yet
// and only for the 판 the card shows. Pressed: POST /api/bots/offers/send with that 판's hash (offer-service `offerNow`).

type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return { isRemote: false, calls, request: vi.fn(async (method: string, path: string, body?: unknown) => { const call = { method, path, body }; calls.push(call); const answer = route(call); if (answer instanceof Error) throw answer; return answer; }) } as unknown as Api & { calls: Call[] };
}
const AT = Date.UTC(2026, 11, 2, 6, 10);
const HASH = "c".repeat(64);
const revision = (over: Partial<ProposalRevision> = {}): ProposalRevision => ({
  hash: HASH, at: AT, by: { kind: "person" }, kind: "new_project", targetWorkId: null, title: "학회 마감 대응", why: "마감이 바뀜", understanding: [], goal: "새 마감에 맞춘다", doneCriteria: [], properties: {},
  roles: [{ name: "정리", provider: "claude", duty: "", reads: "", skills: [], leaves: "", when: "", humanDecides: "", linksTo: "" }], steps: [{ seq: 1, role: "정리", kind: "work", instruction: "정리", handsOver: [] }],
  grant: { files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } },
  readiness: [], openQuestions: [{ id: "q", text: "범위?" }], ...over,
});
const view = (offer: ProposalOffer | null | undefined, revisions = [revision()]): ProposalView => ({
  proposal: { id: "p1", caseId: offer === null ? null : "k1", creatorSessionId: null, state: "interviewing", revisions } as unknown as ProposalView["proposal"], plan: "# 작전지도", readiness: [], ...(offer === undefined ? {} : { offer }),
});
const planCard = (number = 1): PersonCard => {
  const def = STOP_KINDS.plan_approval;
  return { id: "plan:p1", kind: "plan_approval", headline: "작전지도 「학회 마감 대응」(판 1)이 승인을 기다립니다.", subject: { workId: null, work: null, proposalId: "p1", proposal: "학회 마감 대응" },
    revision: "f".repeat(32), judgement: def.judgement, prevents: def.prevents, done: "크리에이터가 작전지도 1판을 썼습니다.", stopped: "아직 아무것도 만들지 않았습니다.", kept: "승인하지 않으면 아무것도 만들어지지 않습니다.",
    basis: { request: null, places: [], rule: null, documents: [{ name: "작전지도", revision: number }], counts: [], lines: ["# 작전지도"] },
    choices: [{ id: "approve", label: "그대로 승인(정할 것 1개는 추천대로)", effect: "이 판으로 만들고 일을 시작합니다.", widens: true, outward: false }, { id: "snooze", label: "나중에", effect: "내일까지 내립니다.", widens: false, outward: false }, { id: "decline", label: "하지 않기", effect: "이 제안을 닫습니다.", widens: false, outward: false }],
    systemInitiated: false, createdAt: AT, decided: null };
};
const state = (): State => ({ ...initialState, ready: true, pkm: { ...initialState.pkm, bots: 1 } });
const offer = (state: ProposalOffer["state"]): ProposalOffer => ({ state, hash: null, at: null, where: [] });

beforeEach(() => { forgetCardReads(true); forgetTeamReads(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function mount(proposal: ProposalView, card = planCard()) {
  const api = fakeApi((call) => {
    if (call.path === "/api/bots/cards") return { cards: [card], passages: [], at: AT, decided: [] } satisfies CardsList;
    if (call.path === "/api/bots/proposals/p1") return proposal;
    if (call.path === "/api/bots/offers/send") return [];
    return new Error(`unexpected ${call.method} ${call.path}`);
  });
  render(<NowCards api={api} state={state()} onOpenSession={() => undefined} />);
  return api;
}

describe("item 5: 「메신저로 보내기」 on a plan card", () => {
  it.each([["none"], ["waiting"]] as const)("a messenger proposal not sent yet (%s): a quiet key that sends THIS 판", async (where) => {
    const api = mount(view(offer(where)));
    const key = await screen.findByRole("button", { name: PLAN_SEND_LABEL });
    // Quiet: not among the card's choices (it decides nothing).
    expect(key.closest("[role=group]")).toBeNull();
    expect(key.className).toContain("text-button");
    fireEvent.click(key);
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/offers/send")).toBe(true));
    expect(api.calls.find((call) => call.path === "/api/bots/offers/send")!.body).toEqual({ proposalId: "p1", hash: HASH });
    expect(await screen.findByText("메신저로 보냈습니다.")).toBeTruthy();
  });

  it.each<[string, ProposalOffer | null | undefined]>([
    ["already sent", offer("sent")], ["messenger off", offer("off")], ["held", offer("held")], ["snoozed", offer("snoozed")],
    ["not a messenger proposal", null], ["no messenger part in this gateway", undefined],
  ])("not offered when %s", async (_label, where) => {
    const api = mount(view(where));
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/proposals/p1")).toBe(true));
    await screen.findByText(/승인을 기다립니다/);
    expect(screen.queryByRole("button", { name: PLAN_SEND_LABEL })).toBeNull();
  });

  it("not offered for a card of an older 판 (the plan moved on)", async () => {
    const api = mount(view(offer("none"), [revision({ hash: "a".repeat(64) }), revision()]), planCard(1));
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/proposals/p1")).toBe(true));
    await screen.findByText(/승인을 기다립니다/);
    expect(screen.queryByRole("button", { name: PLAN_SEND_LABEL })).toBeNull();
  });
});
