// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEDGER_UNITS, LEDGER_VERSION, OUTSIDE_QUESTION,
  type CardsList, type LedgerOutsideState, type PersonLedger, type WorkLedger,
} from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { NowCards } from "../cards/NowCards.tsx";
import { forgetCardReads } from "../cards/use-cards.ts";
import { forgetTeamReads } from "../team/use-team.ts";
import { RunLedger, WorkLedgerTable } from "./Ledger.tsx";
import { COLUMNS, LIVE, outsideCell, outsideWords, sentence } from "./ledger-words.ts";

// The person's ledger on screen (0.5.8 unit 51h): a record, not a score. The line is the gateway's sentence verbatim; the
// list is one sentence per fact; the outside row is a quiet passage (never a card, never counted, gone once answered);
// the project's runs sit side by side in the same units. GENERATED: every outside state × ended / running × baseline
// shape renders without a percentage, a chart, a bar, a badge or a tone, and 「모름」 is never 0.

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

const AT = Date.UTC(2026, 11, 2, 8, 34);
const LINE = "지금 내가 하던 것 5가지 → 계획은 1가지 → 이번에 실제로 한 것 4가지(정한 카드 2, 답한 질문 2) · 밖에서 한 일은 모름 · 나를 기다린 시간 3분 · 묻지 않고 지나간 것 8";
function ledgerOf(extra: Partial<PersonLedger> = {}, outside: LedgerOutsideState = "open"): PersonLedger {
  return {
    version: LEDGER_VERSION, runId: "r1", workId: "w1", title: "HNMR 요청서 팀", state: "done", ended: true, endedAt: AT,
    counts: { answered_question: 2, decided_card: 2, edited: 0, took_over: 0, chose: 0, passed: 8, system_first: 0 },
    steps: 4, stepsAtLeast: outside === "some", outsideUnknown: !["none", "some"].includes(outside), waitedMs: 180_000,
    outside: { state: outside, line: outside === "some" ? "표 서식을 한글에서 고침" : null, at: outside === "open" ? null : AT + 60_000, place: outside === "open" ? null : "pc" },
    baseline: { today: 5, plan: 1, unmarked: 0, noTeam: false },
    items: [
      { unit: "answered_question", kind: "plan", label: "작전지도의 정할 것에 답함: 「어느 회신을 볼까요?」 → 최신 것 하나", at: AT - 900_000, place: "pc", stepSeq: null, waitedMs: null },
      { unit: "answered_question", kind: "today", label: "「지금은 이 일을 어떻게 하시나요」에 답함: 메일에서 회신을 찾는다", at: AT - 890_000, place: null, stepSeq: null, waitedMs: null },
      { unit: "decided_card", kind: "plan_approval", label: "작전지도 승인", at: AT - 800_000, place: "pc", stepSeq: null, waitedMs: 120_000 },
      { unit: "decided_card", kind: "hold", label: "3단계 허락 범위 밖 요청 「make deploy」 → 이번만 허용", at: AT - 300_000, place: "telegram", stepSeq: 3, waitedMs: 60_000 },
      { unit: "passed", kind: "usage_wait", label: "2단계 사용 한도가 풀려 저절로 이어 감", at: AT - 500_000, place: null, stepSeq: 2, waitedMs: null },
      { unit: "passed", kind: "answered_again", label: "2단계 앞서 한 답으로 이어 감: 「어느 회신을 볼까요?」", at: AT - 400_000, place: null, stepSeq: 2, waitedMs: null },
      { unit: "passed", kind: "allowed_in_scope", label: "허락 범위 안이라 묻지 않음 6", at: AT, place: null, stepSeq: null, waitedMs: null },
    ],
    line: LINE, unknown: [], ...extra,
  };
}
const workOf = (runs: PersonLedger[]): WorkLedger => ({ version: LEDGER_VERSION, workId: "w1", runs, plans: [] });
const stateWith = (bots = 0): State => ({ ...initialState, ready: true, pkm: { ...initialState.pkm, bots } });

beforeEach(() => { forgetCardReads(true); forgetTeamReads(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** Nothing that reads as a score: no percentage, chart, bar, meter, badge or tone, no ranking / streak / saving words. */
function expectRecordNotScore(container: HTMLElement) {
  // The lead says what it is NOT (「점수가 아니어서」); that negation is the only place the word may stand.
  const text = (container.textContent ?? "").replaceAll("점수가 아니어서", "");
  expect(text).not.toMatch(/%|퍼센트|점수|순위|연속|절약|아낀|아꼈|줄었|늘었|더 나|더 좋|나빠|최고|최저|평균|합계|총 /);
  expect(container.querySelectorAll("svg, canvas, progress, meter, img, [role=progressbar], [role=meter], [style*=width]").length).toBe(0);
  expect(container.querySelectorAll("[class*=badge], [class*=chart], [class*=bar], [class*=tone], [class*=attention], [class*=success], [class*=warn], [data-tone]").length).toBe(0);
}

describe("the run card's line", () => {
  it("is the gateway's own sentence verbatim (the note's line), opening to one plain sentence per fact with where it was decided", async () => {
    const api = fakeApi(() => ledgerOf());
    const { container } = render(<RunLedger api={api} state={stateWith()} runId="r1" />);
    const line = await screen.findByText(LINE);
    expect(line.textContent).toBe(LINE);
    expect(container.querySelector("[data-ledger-live]")).toBeNull();
    const list = container.querySelector("[data-ledger-list]")!;
    expect(within(list as HTMLElement).getByText("작전지도 승인 · PC에서 정함 · 2분 기다림")).toBeTruthy();
    expect(within(list as HTMLElement).getByText("3단계 허락 범위 밖 요청 「make deploy」 → 이번만 허용 · 텔레그램에서 정함 · 1분 기다림")).toBeTruthy();
    expect(within(list as HTMLElement).getByText("2단계 사용 한도가 풀려 저절로 이어 감")).toBeTruthy();
    const titles = [...list.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(titles).toEqual(["내가 답한 질문 2", "내가 정한 카드 2", "나를 기다린 시간", "묻지 않고 지나간 것 8", "시스템이 먼저 꺼낸 말 0", "밖에서 손으로 한 일", "권한 요청 기록"]);
    expect(screen.getByText("같은 명령에 연결된 권한 기록이 없어 측정할 수 없습니다.")).toBeTruthy();
    expect(api.calls.map((call) => call.path)).toEqual(["/api/bots/runs/r1/ledger"]);
  });

  it("while the run goes: the same line so far, marked 진행 중, and no outside row", async () => {
    const running = ledgerOf({ state: "running", ended: false, endedAt: null, line: "지금 내가 하던 것 5가지 → 계획은 1가지 → 지금까지 한 것 1가지(정한 카드 1) · 나를 기다린 시간 2분 · 묻지 않고 지나간 것 0" }, "not_asked");
    const { container } = render(<RunLedger api={fakeApi(() => running)} state={stateWith()} runId="r1" />);
    await screen.findByText(running.line);
    expect(container.querySelector("[data-ledger-live]")!.textContent).toBe(LIVE);
    expect(container.querySelector("[data-ledger-outside]")).toBeNull();
    expect(screen.queryByText(OUTSIDE_QUESTION)).toBeNull();
  });

  it("reads again when bots.changed moves the counter (a run ended → its line changes)", async () => {
    let current = ledgerOf({ state: "running", ended: false, endedAt: null, line: "지금까지 한 줄" }, "not_asked");
    const api = fakeApi(() => current);
    const { rerender } = render(<RunLedger api={api} state={stateWith(1)} runId="r1" />);
    await screen.findByText("지금까지 한 줄");
    current = ledgerOf();
    rerender(<RunLedger api={api} state={stateWith(2)} runId="r1" />);
    await screen.findByText(LINE);
  });

  it("an older gateway without the route or a paired phone shows nothing", async () => {
    const { container } = render(<RunLedger api={fakeApi(() => new ApiRequestError(404, { code: "not_found", message: "없음" }))} state={stateWith()} runId="r1" />);
    await new Promise((done) => setTimeout(done, 10));
    expect(container.innerHTML).toBe("");
    const remote = { ...fakeApi(() => ledgerOf()), isRemote: true } as Api & { calls: Call[] };
    const phone = render(<RunLedger api={remote} state={stateWith()} runId="r1" />);
    await new Promise((done) => setTimeout(done, 10));
    expect(phone.container.innerHTML).toBe("");
    expect(remote.calls).toEqual([]);
  });
});

describe("the outside row", () => {
  const answering = (after: (input: { answer: string; line?: string }) => PersonLedger) => fakeApi((call) => (call.method === "POST" ? after(call.body as { answer: string; line?: string }) : ledgerOf()));

  it("없음 → posted once; the row goes and the line becomes the gateway's new line", async () => {
    const api = answering(() => ledgerOf({ line: `${LINE} (없음)` }, "none"));
    const { container } = render(<RunLedger api={api} state={stateWith()} runId="r1" />);
    await screen.findByText(OUTSIDE_QUESTION);
    fireEvent.click(container.querySelector("[data-outside=none]")!);
    await screen.findByText(`${LINE} (없음)`);
    expect(container.querySelector("[data-ledger-outside]")).toBeNull();
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([{ method: "POST", path: "/api/bots/runs/r1/ledger/outside", body: { answer: "none" } }]);
  });

  it("있음 opens one line (optional) and sends it", async () => {
    const api = answering(() => ledgerOf({}, "some"));
    const { container } = render(<RunLedger api={api} state={stateWith()} runId="r1" />);
    await screen.findByText(OUTSIDE_QUESTION);
    fireEvent.click(container.querySelector("[data-outside=open-some]")!);
    fireEvent.change(container.querySelector(".ledger-outside-field")!, { target: { value: "  표 서식을 한글에서 고침 " } });
    fireEvent.click(container.querySelector("[data-outside=some]")!);
    await waitFor(() => expect(container.querySelector("[data-ledger-outside]")).toBeNull());
    expect(api.calls.find((call) => call.method === "POST")!.body).toEqual({ answer: "some", line: "표 서식을 한글에서 고침" });
    expect(container.textContent).toContain("있음 — 「표 서식을 한글에서 고침」");
  });

  it("건너뛰기 is sent as skip and shows as 모름 (never 없음, never 0)", async () => {
    const api = answering(() => ledgerOf({}, "skipped"));
    const { container } = render(<RunLedger api={api} state={stateWith()} runId="r1" />);
    await screen.findByText(OUTSIDE_QUESTION);
    fireEvent.click(container.querySelector("[data-outside=skip]")!);
    await waitFor(() => expect(container.querySelector("[data-ledger-outside]")).toBeNull());
    expect(api.calls.find((call) => call.method === "POST")!.body).toEqual({ answer: "skip" });
    expect(container.textContent).toContain("모름(건너뜀)");
    expect(outsideCell(ledgerOf({}, "skipped"))).toBe("모름");
  });

  it("refused (answered elsewhere, or its days passed): says the gateway's line and reads again", async () => {
    let answered = false;
    const api = fakeApi((call) => {
      if (call.method === "POST") { answered = true; return new ApiRequestError(409, { code: "outside_answered", message: "이미 답한 일감입니다. 다시 묻지 않습니다." }); }
      return answered ? ledgerOf({}, "none") : ledgerOf();
    });
    const { container } = render(<RunLedger api={api} state={stateWith()} runId="r1" />);
    await screen.findByText(OUTSIDE_QUESTION);
    fireEvent.click(container.querySelector("[data-outside=none]")!);
    await waitFor(() => expect(container.querySelector("[data-ledger-outside]")).toBeNull());
    expect(api.calls.filter((call) => call.method === "GET").length).toBe(2);
  });

  it("says why it asks and that it goes away; it is offered only while open on an ended run", async () => {
    for (const state of ["not_asked", "none", "some", "skipped", "expired"] as const) {
      const { container, unmount } = render(<RunLedger api={fakeApi(() => ledgerOf({}, state))} state={stateWith()} runId="r1" />);
      await screen.findByText(LINE);
      expect(container.querySelector("[data-ledger-outside]")).toBeNull();
      unmount();
    }
    render(<RunLedger api={fakeApi(() => ledgerOf())} state={stateWith()} runId="r1" />);
    expect((await screen.findByText(/기록에 남지 않아 한 번만 묻습니다/)).textContent).toContain("「모름」으로 남습니다");
  });

  it("never raises a count: it is not a card, 지금 has no 「정할 것」 for it, and nothing here reads or writes the cards", async () => {
    const empty: CardsList = { cards: [], passages: [], at: AT, decided: [] };
    const api = fakeApi((call) => (call.path === "/api/bots/cards" ? empty : call.path.endsWith("/ledger") ? ledgerOf() : workOf([ledgerOf()])));
    const { container } = render(<><NowCards api={api} state={stateWith()} onOpenSession={() => undefined} /><RunLedger api={api} state={stateWith()} runId="r1" /><WorkLedgerTable api={api} state={stateWith()} workId="w1" /></>);
    await screen.findByText(OUTSIDE_QUESTION);
    expect(container.textContent).not.toMatch(/정할 것 \d|기다리는 것/);
    expect(container.querySelector("[data-now-cards]")).toBeNull();
    const ledgerCalls = api.calls.filter((call) => call.path !== "/api/bots/cards");
    expect(ledgerCalls.every((call) => call.path.startsWith("/api/bots/runs/r1/ledger") || call.path === "/api/bots/works/w1/ledger")).toBe(true);
    // The steps of the run are the same whether the row is open or answered 「없음」 (only 「있음」 makes it 「…이상」).
    expect(COLUMNS.find((column) => column.id === "steps")!.cell(ledgerOf())).toBe(COLUMNS.find((column) => column.id === "steps")!.cell(ledgerOf({}, "none")));
  });
});

describe("the project's runs side by side", () => {
  const older = ledgerOf({ runId: "r0", title: "HNMR 요청서 팀 (지난번)", endedAt: AT - 86_400_000 * 3, counts: { answered_question: 3, decided_card: 3, edited: 0, took_over: 0, chose: 1, passed: 2, system_first: 1 }, steps: 6, baseline: { today: null, plan: null, unmarked: 4, noTeam: false }, waitedMs: 0 }, "expired");
  const running = ledgerOf({ runId: "r2", state: "running", ended: false, endedAt: null }, "not_asked");

  it("one row per ENDED run, newest first, the same units in the same columns, the plan beside what happened", async () => {
    const { container } = render(<WorkLedgerTable api={fakeApi(() => workOf([older, running, ledgerOf()]))} state={stateWith()} workId="w1" />);
    await screen.findByText("HNMR 요청서 팀");
    const rows = [...container.querySelectorAll("tbody tr[data-ledger-row]")].map((row) => row.getAttribute("data-ledger-row"));
    expect(rows).toEqual(["r1", "r0"]);
    const heads = [...container.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(heads).toEqual(["일감 · 끝난 때", "지금 하던 것", "계획", "실제로 한 것", "답한 질문", "정한 카드", "고친 것", "넘겨받은 것", "기다린 시간", "묻지 않고 지나감", "먼저 꺼낸 말", "밖에서 한 일"]);
    // Each short head carries the unit's own label (the pinned list), so the units stay the same words.
    const titled = [...container.querySelectorAll("thead th[data-ledger-col]")].map((th) => th.getAttribute("title") ?? th.textContent);
    expect(titled).toEqual(["지금 내가 하던 것", "계획", "이번에 실제로 한 것", ...["answered_question", "decided_card", "edited", "took_over", "waited_on_me", "passed", "system_first", "outside"].map((id) => LEDGER_UNITS.find((unit) => unit.id === id)!.label)]);
    const cells = (runId: string) => [...container.querySelectorAll(`tr[data-ledger-row="${runId}"] td[data-ledger-col]`)].map((td) => td.textContent);
    expect(cells("r1")).toEqual(["5가지", "1가지", "4가지", "2", "2", "—", "—", "3분", "8", "0", "아직 답 없음"]);
    expect(cells("r0")).toEqual(["모름", "적힌 것 없음", "6가지", "3", "3", "—", "—", "없음", "2", "1", "모름"]);
  });

  it("a run's title opens its line and list in place", async () => {
    const { container } = render(<WorkLedgerTable api={fakeApi(() => workOf([ledgerOf(), older]))} state={stateWith()} workId="w1" />);
    fireEvent.click(await screen.findByRole("button", { name: "HNMR 요청서 팀" }));
    const opened = container.querySelector("[data-ledger-open=r1]")!;
    expect(opened.querySelector("[data-ledger-line]")!.textContent).toBe(LINE);
    expect(opened.querySelector("details")!.hasAttribute("open")).toBe(true);
    expect(container.querySelector("[data-ledger-outside]")).toBeNull();
  });

  it("no ended run → nothing on the page", async () => {
    const { container } = render(<WorkLedgerTable api={fakeApi(() => workOf([running]))} state={stateWith()} workId="w1" />);
    await new Promise((done) => setTimeout(done, 10));
    expect(container.innerHTML).toBe("");
  });
});

describe("GENERATED: a record, not a score; 모름 ≠ 0", () => {
  const states: LedgerOutsideState[] = ["not_asked", "open", "none", "some", "skipped", "expired"];
  const baselines: PersonLedger["baseline"][] = [
    { today: 5, plan: 1, unmarked: 0, noTeam: false }, { today: null, plan: 2, unmarked: 1, noTeam: false },
    { today: undefined, plan: null, unmarked: 3, noTeam: false }, { today: 0, plan: 0, unmarked: 0, noTeam: true },
  ];
  const cases = states.flatMap((outside) => baselines.flatMap((baseline) => [true, false].map((ended) => ({ outside, baseline, ended }))));

  it.each(cases)("outside $outside, today $baseline.today, plan $baseline.plan, ended $ended", async ({ outside, baseline, ended }) => {
    const ledger = ledgerOf({ baseline, ended, state: ended ? "done" : "running", endedAt: ended ? AT : null, counts: { answered_question: 0, decided_card: 1, edited: 0, took_over: 0, chose: 2, passed: 0, system_first: 3 } }, ended ? outside : "not_asked");
    const api = fakeApi((call) => (call.path.startsWith("/api/bots/works") ? workOf([ledger]) : ledger));
    const { container } = render(<><RunLedger api={api} state={stateWith()} runId="r1" /><WorkLedgerTable api={api} state={stateWith()} workId="w1" /></>);
    await screen.findAllByText(LINE);
    for (const details of container.querySelectorAll("details")) details.setAttribute("open", "");
    if (ended) fireEvent.click(screen.getByRole("button", { name: ledger.title }));
    expectRecordNotScore(container);
    // 모름 (unknown) is never written as 0 or 없음.
    const row = container.querySelector("tr[data-ledger-row]");
    if (row) {
      const cell = (id: string) => row.querySelector(`td[data-ledger-col=${id}]`)!.textContent;
      if (baseline.today === null) expect(cell("today")).toBe("모름");
      if (baseline.today === undefined) expect(cell("today")).toBe("적힌 것 없음");
      if (baseline.plan === null) expect(cell("plan")).toBe("적힌 것 없음");
      if (outside === "skipped" || outside === "expired" || outside === "not_asked") expect(cell("outside")).toBe("모름");
      expect(cell("edited")).toBe("—");
    }
    if (ended && (outside === "skipped" || outside === "expired")) expect(outsideWords(ledger)).toMatch(/^모름/);
  });

  it("every item sentence carries no id-shaped text", () => {
    for (const item of ledgerOf().items) expect(sentence(item)).not.toMatch(/[0-9a-f]{12,}|runId|stepId/);
  });
});
