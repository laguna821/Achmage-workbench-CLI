// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CARD_CHANGED, PASSAGE_KINDS, STOP_KINDS, STOP_KIND_LIST,
  type CardDecision, type CardPassage, type CardsList, type PassageKind, type PersonCard, type ProposalRevision, type ProposalView, type Session, type StopKind,
} from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { CardView, PassageRow } from "./PersonCard.tsx";
import { NowCards } from "./NowCards.tsx";
import { RunCards } from "../team/StepCards.tsx";
import { PlanPanel } from "../team/PlanPanel.tsx";
import { forgetCardReads } from "./use-cards.ts";
import { forgetTeamReads } from "../team/use-team.ts";
import { clock12, LONG_BASIS, NOTHING_UNTIL_PRESSED, PASSAGE_TITLE, PAUSED_REASON, PRIMARY, WIDENS } from "./card-words.ts";

// The person's card (0.5.8 unit 51b; HC-01, HC-06, HC-15): GENERATED over the contract's registry — a card of every stop
// kind renders its four lines and every choice with its effect (a kind added to STOP_KINDS fails here until this
// component renders it); every passage kind is a quiet row. Then: a stale card reloads and says so; a card decided
// elsewhere settles here on `bots.changed`; one id in 지금 and in the member's conversation; the one-press approval.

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
const refuse = (status: number, code: string, message: string) => new ApiRequestError(status, { code, message });

const AT = Date.UTC(2026, 11, 2, 6, 10);
const REV = "f".repeat(32);
/** A card of a kind, as the gateway's builder makes it (every registry choice with an effect; a question adds a pick). */
function cardOf(kind: StopKind, extra: Partial<PersonCard> = {}): PersonCard {
  const def = STOP_KINDS[kind];
  const choices = def.choices.map((choice) => ({ id: choice.id, label: choice.label, effect: `${choice.label}: 고르면 이 일이 일어납니다(${kind}).`, widens: choice.widens, outward: choice.outward, ...(choice.text ? { text: true } : {}) }));
  if (kind === "question") choices.push({ id: "pick:0", label: "요청서까지", effect: "「요청서까지」를 답으로 보냅니다.", widens: false, outward: false });
  return {
    id: `${kind}:st1:card-item-1`, kind, headline: `${def.title} — 「자료 점검」가 기다립니다 (${kind})`,
    subject: { workId: "w1", work: "HNMR 재도전 준비", runId: "r1", run: "수정 요청서 다시 내기", stepId: "st1", step: "1단계 「자료 점검」", member: "자료 점검" },
    revision: REV, judgement: def.judgement, prevents: def.prevents,
    done: `끝난 것: 단계 3개 중 1개 끝남 (${kind})`, stopped: `멈춘 것: 1단계가 기다립니다 (${kind})`, kept: `지켜지는 것: 끝난 단계의 결과는 그대로입니다 (${kind})`,
    basis: { request: kind === "hold" ? { kind: "command", text: "make deploy", cwd: null, tool: null } : null, places: [], rule: kind === "hold" ? "허락 범위 밖 (outside)" : null,
      documents: [{ name: "인계/1-자료 점검.md", revision: 2 }, { name: "대조표.md", revision: "0123456789ab" }], counts: [{ label: "끝난 단계", value: 1 }], lines: [`근거 줄 (${kind})`] },
    choices, systemInitiated: def.systemInitiated, createdAt: AT, decided: null, ...extra,
  };
}
const passageOf = (kind: PassageKind, extra: Partial<CardPassage> = {}): CardPassage => ({
  id: `${kind}:st2`, kind, subject: { workId: "w1", work: "HNMR 재도전 준비", runId: "r1", run: "수정 요청서 다시 내기", stepId: "st2", step: "2단계 「검토」", member: "검토" },
  revision: "e".repeat(32), line: `${kind}의 한 줄`, since: AT,
  actions: PASSAGE_KINDS[kind].actions.map((action) => ({ id: action.id, label: action.label, effect: `${action.label}의 효과`, widens: false, outward: false })), ...extra,
});
const listOf = (cards: PersonCard[], passages: CardPassage[] = [], decided: CardDecision[] = []): CardsList => ({ cards, passages, at: AT, decided });
const session = (id: string, extra: Partial<Session> = {}) => ({ id, workId: "w1", provider: "claude", purpose: id, status: "idle", ...extra }) as Session;
const stateWith = (bots = 0, extra: Partial<State> = {}): State => ({ ...initialState, ready: true, pkm: { ...initialState.pkm, bots },
  sessions: { "s-m1": session("s-m1", { purpose: "자료 점검", teamMember: { teamId: "t1", memberId: "m1" } }) }, ...extra });

beforeEach(() => { forgetCardReads(true); forgetTeamReads(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("generated over the registry: every stop kind tells its four lines and every choice's effect", () => {
  it("the registry and this component cover the same kinds (a new kind fails until it renders)", () => {
    expect(STOP_KIND_LIST.length).toBeGreaterThanOrEqual(12);
    for (const kind of STOP_KIND_LIST) expect(STOP_KINDS[kind].choices.map((choice) => choice.id).concat(kind === "question" ? ["pick:0"] : [])).toContain(PRIMARY[kind]);
  });
  it.each(STOP_KIND_LIST)("%s", (kind) => {
    const card = cardOf(kind);
    render(<CardView api={fakeApi(() => null)} card={card} onReload={vi.fn()} />);
    const article = screen.getByRole("article", { name: new RegExp(STOP_KINDS[kind].title) });
    expect(article.getAttribute("data-card-kind")).toBe(kind);
    const text = article.textContent ?? "";
    // The four lines, by their names.
    for (const [label, line] of [["끝난 것", card.done], ["지금 멈춘 것", card.stopped], ["그만두면 지켜지는 것", card.kept]] as const) {
      expect(within(article).getByText(label)).toBeTruthy();
      expect(within(article).getByText(line)).toBeTruthy();
    }
    // 고르면 일어날 일: each choice a key with its effect beside it; a widening choice says so plainly.
    for (const choice of card.choices) {
      const key = within(article).getByRole("button", { name: choice.label });
      expect(key.tagName).toBe("BUTTON");
      const row = key.closest("[data-choice]")!;
      expect(row.textContent).toContain(choice.effect);
      expect(row.textContent?.includes(WIDENS)).toBe(choice.widens);
    }
    // What is judged here and what the stop prevents (rule 9), the basis in full.
    expect(text).toContain(card.judgement);
    expect(text).toContain(card.prevents);
    expect(text).toContain(`근거 줄 (${kind})`);
    // A suggestion by the record says nothing changes until pressed.
    expect(text.includes(NOTHING_UNTIL_PRESSED)).toBe(card.systemInitiated);
    // No ids or hashes on screen: a document revision that is a hash is left out, a number reads 「N판」.
    expect(text).not.toContain(card.id);
    expect(text).not.toContain(card.revision);
    expect(text).not.toContain("0123456789ab");
    expect(text).toContain("인계/1-자료 점검.md · 2판");
  });
  it.each(Object.keys(PASSAGE_KINDS) as PassageKind[])("passage %s is a quiet row with its actions (never required)", (kind) => {
    const passage = passageOf(kind);
    render(<ul><PassageRow api={fakeApi(() => null)} passage={passage} onReload={vi.fn()} onOpen={vi.fn()} /></ul>);
    const row = document.querySelector(`[data-passage="${kind}"]`)!;
    expect(row.textContent).toContain(PASSAGE_TITLE[kind]);
    expect(row.textContent).toContain(passage.line);
    for (const action of passage.actions) expect(within(row as HTMLElement).getByRole("button", { name: action.label })).toBeTruthy();
    expect(Boolean(within(row as HTMLElement).queryByRole("button", { name: "다시 답하기" }))).toBe(kind === "answered_again");
    expect(row.textContent).not.toContain(passage.revision);
  });
});

describe("the card's behaviour", () => {
  it("sends the choice bound to the revision shown, then folds to 「정함: … · PC에서 · 오후 3:10」", async () => {
    const card = cardOf("hold");
    const decision: CardDecision = { cardId: card.id, revision: REV, choiceId: "once", place: "pc", at: AT + 60_000, again: false, line: "PC에서 「이번만 허용」을 골랐습니다." };
    const api = fakeApi(() => decision);
    render(<CardView api={api} card={card} onReload={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "이번만 허용" }));
    expect(await screen.findByText(`정함: 이번만 허용 · PC에서 · ${clock12(AT + 60_000)}`)).toBeTruthy();
    expect(api.calls[0]).toEqual({ method: "POST", path: `/api/bots/cards/${encodeURIComponent(card.id)}/decide`, body: { choiceId: "once", revision: REV } });
  });
  it("a stale card (409) reloads and says 「바뀌었습니다. 다시 확인해 주세요.」", async () => {
    const onReload = vi.fn();
    render(<CardView api={fakeApi(() => refuse(409, "card_changed", CARD_CHANGED))} card={cardOf("needs_check")} onReload={onReload} />);
    fireEvent.click(screen.getByRole("button", { name: "원본 확인 턴" }));
    expect(await screen.findByText(CARD_CHANGED)).toBeTruthy();
    expect(onReload).toHaveBeenCalledTimes(1);
  });
  it("a long basis folds and is never cut: every line is in the card behind 「근거」", () => {
    const lines = Array.from({ length: LONG_BASIS + 20 }, (_, index) => `작전지도 ${index + 1}번째 줄 — ${"긴 글 ".repeat(40)}`);
    const card = cardOf("plan_approval", { basis: { ...cardOf("plan_approval").basis, lines } });
    render(<CardView api={fakeApi(() => null)} card={card} onReload={vi.fn()} />);
    const details = document.querySelector("details.person-card-basis") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    for (const line of lines) expect(details.textContent).toContain(line);
  });
  it("the question's answer is the person's own words; nothing is sent empty", async () => {
    const api = fakeApi(() => ({ cardId: "x", revision: REV, choiceId: "answer", place: "pc", at: AT, again: false, line: "PC에서 답했습니다." }));
    render(<CardView api={api} card={cardOf("question")} onReload={vi.fn()} />);
    expect((screen.getByRole("button", { name: "답하기" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "답하기" }), { target: { value: "요청서까지만" } });
    fireEvent.click(screen.getByRole("button", { name: "답하기" }));
    await waitFor(() => expect(api.calls[0]?.body).toEqual({ choiceId: "answer", revision: REV, text: "요청서까지만" }));
  });
  it("paused: the choices that would send are disabled with the gateway's reason", () => {
    render(<CardView api={fakeApi(() => null)} card={cardOf("needs_check")} onReload={vi.fn()} paused />);
    const check = screen.getByRole("button", { name: "원본 확인 턴" }) as HTMLButtonElement;
    expect(check.disabled).toBe(true);
    expect(check.title).toBe(PAUSED_REASON);
    expect((screen.getByRole("button", { name: "건너뛰기" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("「범위에 추가」 names what the grant's new revision added (0.5.7 kept)", async () => {
    const draft = { files: { write: "project", read: "project" }, commands: { allow: ["pandoc"] }, network: { fetch: "read" }, tools: [], effects: {}, engines: ["claude"], budget: { maxConcurrent: 2, maxRunsPerDay: 6, maxSteps: 10, expiresAt: null } };
    const api = fakeApi((call) => call.path.endsWith("/decide") ? { cardId: "hold:st1:card-item-1", revision: REV, choiceId: "add", place: "pc", at: AT + 5, again: false, line: "PC에서 「범위에 추가」을 골랐습니다." }
      : call.path.startsWith("/api/grants?") ? { grants: [{ id: "g1", updatedAt: AT + 5 }] }
      : { grant: {}, revisions: [{ revision: 1, draft, at: 1, by: "approval" }, { revision: 2, draft: { ...draft, commands: { allow: ["pandoc", "exact:[.] make deploy"] } }, at: AT + 5, by: "person" }] });
    render(<CardView api={api} card={cardOf("hold")} onReload={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "범위에 추가" }));
    expect(await screen.findByText("허락 범위 2판에 더했습니다.")).toBeTruthy();
    expect(screen.getByText(/make deploy/)).toBeTruthy();
  });
});

describe("one id everywhere: 지금, the member's conversation, the messenger", () => {
  const hold = cardOf("hold");
  it("decided elsewhere (Telegram) → on bots.changed it settles here, saying where", async () => {
    let list = listOf([hold], [passageOf("usage_wait")]);
    const api = fakeApi(() => list);
    const view = render(<NowCards api={api} state={stateWith(1)} onOpenSession={vi.fn()} />);
    expect(await screen.findByRole("article", { name: new RegExp(hold.headline.slice(0, 10)) })).toBeTruthy();
    expect(screen.getByText(PASSAGE_TITLE.usage_wait)).toBeTruthy();
    list = listOf([], [passageOf("usage_wait")], [{ cardId: hold.id, revision: REV, choiceId: "deny", place: "telegram", at: AT + 120_000, again: false, line: "텔레그램에서 「거절」을 골랐습니다." }]);
    view.rerender(<NowCards api={api} state={stateWith(2)} onOpenSession={vi.fn()} />);
    expect(await screen.findByText(`정함: 거절 · 텔레그램에서 · ${clock12(AT + 120_000)}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "이번만 허용" })).toBeNull();
  });
  it("keeps four settled team decisions under one disclosure while a fifth question stays actionable", async () => {
    const resolved = Array.from({ length: 4 }, (_, i) => cardOf("hold", { id: `hold:st1:${i}` }));
    let list = listOf(resolved);
    const api = fakeApi(() => list);
    const draw = (n: number) => <RunCards api={api} state={stateWith(n)} runId="r1" steps={new Set(["st1"])} keep />;
    const view = render(draw(1));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(4));
    list = listOf([cardOf("question")], [], resolved.map((card, i) => ({ cardId: card.id, revision: REV, choiceId: "once", place: "pc", at: AT + i, again: false, line: `선택 ${i}` })));
    view.rerender(draw(2));
    const summary = await screen.findByText("정함 4건");
    const history = summary.closest("details")!;
    expect(history.open).toBe(false);
    expect(history.querySelectorAll('[data-state="settled"]')).toHaveLength(4);
    expect(screen.getByRole("button", { name: "요청서까지" }).closest("details")).toBeNull();
    fireEvent.click(summary);
    expect(history.open).toBe(true);
    expect(within(history).getByText("선택 3")).toBeTruthy();
  });
  it("deciding in 지금 settles the same card in the member's conversation (one list entry)", async () => {
    let list = listOf([hold]);
    const api = fakeApi((call) => (call.method === "POST" ? (list = listOf([]), { cardId: hold.id, revision: REV, choiceId: "once", place: "pc", at: AT + 1_000, again: false, line: "PC에서 「이번만 허용」을 골랐습니다." }) : list));
    render(<><NowCards api={api} state={stateWith(1)} onOpenSession={vi.fn()} /><div data-testid="member"><RunCards api={api} state={stateWith(1)} runId="r1" steps={new Set(["st1"])} keep /></div></>);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "이번만 허용" })).toHaveLength(2));
    fireEvent.click(screen.getAllByRole("button", { name: "이번만 허용" })[0]!);
    const member = screen.getByTestId("member");
    await waitFor(() => expect(within(member).getByText(/정함: 이번만 허용 · PC에서/)).toBeTruthy());
    expect(within(member).queryByRole("button", { name: "이번만 허용" })).toBeNull();
  });
  it("지금: cards first, then passages; folds to one band once seen (seenAtOpen read once)", async () => {
    const api = fakeApi(() => listOf([hold, cardOf("widen_suggestion", { id: "widen:g1:k", createdAt: AT + 1 })], [passageOf("waiting_external"), passageOf("paused", { id: "paused:r9" })]));
    const first = render(<NowCards api={api} state={stateWith(1)} onOpenSession={vi.fn()} />);
    await screen.findAllByRole("article");
    const order = [...document.querySelectorAll(".person-card, .passage-row")].map((element) => element.classList.contains("passage-row") ? "passage" : "card");
    expect(order).toEqual(["card", "card", "passage", "passage"]);
    expect(screen.getByText(NOTHING_UNTIL_PRESSED)).toBeTruthy();
    expect(screen.getByRole("button", { name: "회신 옴" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "이어 가기" })).toBeTruthy();
    first.unmount();
    forgetCardReads();
    render(<NowCards api={api} state={stateWith(1)} onOpenSession={vi.fn()} />);
    const band = await screen.findByRole("button", { name: /기다리는 것: 정할 것 2, 저절로 가는 것 2/ });
    expect(screen.queryByRole("article")).toBeNull();
    act(() => { fireEvent.click(band); });
    expect(screen.getAllByRole("article").length).toBe(2);
  });
});

describe("the plan's approval through its card: one press with open 정할 것", () => {
  const HASH = "a".repeat(64);
  const revision = { hash: HASH, at: AT, by: { kind: "person" }, kind: "team_in_project", targetWorkId: "w1", title: "수정 요청서 다시 내기", why: "", goal: "요청서를 다시 낸다", doneCriteria: ["근거가 있다"], properties: {}, understanding: [],
    roles: [{ name: "자료 점검", provider: "claude", duty: "대조", reads: "노트", skills: [], leaves: "대조표", when: "처음", humanDecides: "없음", linksTo: "없음" }],
    steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [] }],
    grant: { files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: [], effects: { send_message: "ask", send_email: "ask", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 6, maxSteps: 10, expiresAt: null } },
    readiness: [], openQuestions: [{ id: "end", text: "어디까지 할까요?", recommended: "요청서까지", choices: ["요청서까지", "수정 완료 확인까지"], answer: null }] } as unknown as ProposalRevision;
  const proposal: ProposalView = { proposal: { id: "p1", caseId: null, creatorSessionId: "s-c", state: "interviewing", revisions: [revision], approvedHash: null, approvedAt: null, provisionId: null, createdAt: 1, updatedAt: 2, workId: "w1", entrance: "team" }, plan: "## 작전지도", readiness: [] } as ProposalView;
  const plan = cardOf("plan_approval", { id: "plan:p1", subject: { workId: "w1", work: "HNMR 재도전 준비", proposalId: "p1", proposal: "수정 요청서 다시 내기" },
    basis: { request: null, places: [], rule: null, documents: [{ name: "작전지도", revision: 1 }], counts: [], lines: ["## 작전지도"] },
    choices: [{ id: "approve", label: "그대로 승인(정할 것 1개는 추천대로)", effect: "정할 것 1개는 추천대로 두고 이 판(1판)으로 팀원 1명, 단계 1개, 허락 범위를 만들고 일을 시작합니다.", widens: true, outward: false },
      { id: "snooze", label: "나중에", effect: "내일까지 내립니다.", widens: false, outward: false }, { id: "decline", label: "하지 않기", effect: "닫습니다.", widens: false, outward: false }] });
  it("「그대로 승인(정할 것 1개는 추천대로)」: ONE press, the card's decision (bound to its revision), never the two-step 0.5.7 path", async () => {
    const api = fakeApi((call) => call.path === "/api/bots/cards" ? listOf([plan]) : call.path.endsWith("/decide") ? { cardId: "plan:p1", revision: REV, choiceId: "approve", place: "pc", at: AT, again: false, line: "PC에서 승인했습니다. 만드는 중입니다." } : proposal);
    render(<PlanPanel api={api} state={stateWith(1)} proposalId="p1" onOpenSession={vi.fn()} onOpenDocument={vi.fn()} />);
    const key = await screen.findByRole("button", { name: "그대로 승인(정할 것 1개는 추천대로)" });
    expect(screen.getByText(/고르면: 정할 것 1개는 추천대로 두고/)).toBeTruthy();
    fireEvent.click(key);
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/cards/plan%3Ap1/decide")).toBe(true));
    expect(api.calls.find((call) => call.path.endsWith("/decide"))!.body).toEqual({ choiceId: "approve", revision: REV, localAccess: true });
    expect(api.calls.some((call) => call.path.endsWith("/approve"))).toBe(false);
    expect(screen.queryByRole("button", { name: "그대로 진행" })).toBeNull();
  });
});
