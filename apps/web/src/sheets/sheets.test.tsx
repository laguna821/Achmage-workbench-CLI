// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WEEKLY_DEFAULT, WEEKLY_INNER_DEFAULT, WEEKLY_QUESTIONS_DEFAULT, WEEKLY_TEMPLATE_DEFAULT, type Sheet, type SheetMade, type WeeklyPage, type WeeklyView, type WorkLedger } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { initialState } from "../state.ts";
import { NowWeekly, RunSheetKeys, SheetView, WeeklySetting, WorkSheetKeys } from "./Sheets.tsx";

// 0.5.8 55c on screen: the two keys make a page through the gateway (no other call), the page shows as the Markdown it is
// with each line's records as links, the weekly page is ONE quiet row (no card, no count) that goes by itself, and the
// switch (off by default), day, hour and template are in one place.

afterEach(cleanup);

type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return { isRemote: false, calls, request: vi.fn(async (method: string, path: string, body?: unknown) => { const call = { method, path, body }; calls.push(call); const answer = route(call); if (answer instanceof Error) throw answer; return answer; }) } as unknown as Api & { calls: Call[] };
}

const AT = new Date(2030, 0, 11, 15, 0).getTime();
const SHEET: Sheet = {
  kind: "handover", scope: { kind: "run", workId: "w1", runId: "r1" }, title: "넘겨주는 글 — 일감 「요청서」", madeAt: AT, notes: [],
  markdown: "# 넘겨주는 글 — 일감 「요청서」\n\n일감 「요청서」은 작업 중입니다.\n\n## 끝난 것\n- 1단계 「작성」 끝남 · 01-11 14:00\n- 결과 「요청서.md」 1판 (프로젝트 폴더) — 내가 열어 봄: 아직\n",
  lines: [
    { line: 1, text: "# 넘겨주는 글 — 일감 「요청서」", sources: [], fixed: true },
    { line: 3, text: "일감 「요청서」은 작업 중입니다.", sources: [{ kind: "run", id: "r1", label: "일감 「요청서」", open: { kind: "run", workId: "w1", runId: "r1" } }] },
    { line: 5, text: "## 끝난 것", sources: [], fixed: true },
    { line: 6, text: "- 1단계 「작성」 끝남 · 01-11 14:00", sources: [{ kind: "journal", id: "j1", label: "업무일지 01-11 14:00 · 1단계 · 확인됨", open: { kind: "run", workId: "w1", runId: "r1" } }] },
    { line: 7, text: "- 결과 「요청서.md」 1판 (프로젝트 폴더) — 내가 열어 봄: 아직", sources: [{ kind: "result", id: "x", label: "결과 「요청서.md」 1판", open: { kind: "document", workId: "w1", artifactId: "a1", path: "요청서.md" } }] },
  ],
};
const MADE: SheetMade = { sheet: SHEET, document: { path: "/p/넘겨주는 글/요청서.md", name: "요청서.md", artifactId: "doc-1", revision: 2 }, problem: null };

describe("a page as the Markdown it is, each line with its records", () => {
  it("renders lines with source links; the document and the raw Markdown are one press away", () => {
    const opened: string[] = [];
    render(<SheetView sheet={SHEET} made={MADE} open={{ onOpenDocument: (id) => opened.push(`doc:${id}`), onOpenWork: (id) => opened.push(`work:${id}`) }} />);
    expect(screen.getByRole("heading", { name: "넘겨주는 글 — 일감 「요청서」" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "업무일지 01-11 14:00 · 1단계 · 확인됨" }));
    fireEvent.click(screen.getByRole("button", { name: "결과 「요청서.md」 1판" }));
    fireEvent.click(screen.getByRole("button", { name: /문서 「요청서.md」 2판 열기/ }));
    expect(opened).toEqual(["work:w1", "doc:a1", "doc:doc-1"]);
    fireEvent.click(screen.getByRole("button", { name: "Markdown 그대로" }));
    expect(document.querySelector("[data-sheet-markdown]")!.textContent).toBe(SHEET.markdown);
  });

  it("every non-fixed line shows at least one source", () => {
    render(<SheetView sheet={SHEET} />);
    for (const line of SHEET.lines.filter((entry) => !entry.fixed)) {
      const row = document.querySelector(`[data-sheet-line="${line.line}"]`)!;
      expect(row.querySelectorAll("[data-sheet-source]").length).toBeGreaterThan(0);
    }
  });
});

describe("the keys", () => {
  it("run card: 「넘겨주는 글 만들기」 and 「보여 줄 한 장」 call only the sheet routes and show the page", async () => {
    const api = fakeApi((call) => (call.path.endsWith("/sheets/handover") ? MADE : { ...MADE, sheet: { ...SHEET, kind: "showcase", title: "보여 줄 한 장 — 일감 「요청서」" } }));
    render(<RunSheetKeys api={api} runId="r1" />);
    fireEvent.click(screen.getByRole("button", { name: "넘겨주는 글 만들기" }));
    await screen.findByText("일감 「요청서」은 작업 중입니다.");
    fireEvent.click(screen.getByRole("button", { name: "보여 줄 한 장" }));
    await waitFor(() => expect(document.querySelector("[data-sheet='showcase']")).toBeTruthy());
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(["POST /api/bots/runs/r1/sheets/handover", "POST /api/bots/runs/r1/sheets/showcase"]);
  });

  it("project page: shown once the project has a run", async () => {
    const ledger: WorkLedger = { version: 1, workId: "w1", runs: [], plans: [] };
    const empty = fakeApi(() => ledger);
    const { unmount } = render(<WorkSheetKeys api={empty} state={initialState} workId="w1" />);
    await waitFor(() => expect(empty.calls.length).toBe(1));
    expect(screen.queryByRole("button", { name: "넘겨주는 글 만들기" })).toBeNull();
    unmount();
    const full = fakeApi((call) => (call.method === "GET" ? { ...ledger, runs: [{ runId: "r1" }] } : MADE));
    render(<WorkSheetKeys api={full} state={initialState} workId="w1" />);
    fireEvent.click(await screen.findByRole("button", { name: "넘겨주는 글 만들기" }));
    await waitFor(() => expect(full.calls.some((call) => call.path === "/api/bots/works/w1/sheets/handover")).toBe(true));
  });

  it("a paired phone gets no keys", () => {
    const api = { ...fakeApi(() => MADE), isRemote: true } as unknown as Api;
    const { container } = render(<RunSheetKeys api={api} runId="r1" />);
    expect(container.textContent).toBe("");
  });
});

const page = (extra: Partial<WeeklyPage> = {}): WeeklyPage => ({ id: "p1", week: "2030-01-11", from: AT - 7 * 86_400_000, until: AT, state: "offered", madeAt: AT, lapseAt: AT + 3 * 86_400_000, openedAt: null, kept: null, messenger: true, sheet: { ...SHEET, kind: "weekly", title: "주간 돌아보기 — 01-04 ~ 01-11" }, ...extra });

describe("지금: the weekly page", () => {
  it("one quiet row (no card, no count); 열기 marks it opened and shows it; 남기기 keeps it", async () => {
    let live: WeeklyPage[] = [page()];
    const api = fakeApi((call) => {
      if (call.path.endsWith("/live")) return live;
      if (call.path.endsWith("/open")) return page({ state: "opened", openedAt: AT });
      if (call.path.endsWith("/keep")) { live = []; return page({ state: "kept", kept: { path: "/vault/Inbox/주간 돌아보기 2030-01-11.md", where: "vault" } }); }
      return null;
    });
    render(<NowWeekly api={api} state={initialState} now={() => AT + 3600_000} />);
    expect(await screen.findByText(/주간 돌아보기 한 장이 왔습니다 · 01-04 ~ 01-11/)).toBeTruthy();
    expect(screen.getByText(/그대로 두면 01-14 15:00에 저절로 사라집니다/)).toBeTruthy();
    expect(document.querySelector(".now-count, [data-card-id], .badge")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "열기" }));
    expect(document.querySelector("[data-sheet='weekly']")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "남기기" }));
    expect(await screen.findByText(/노트로 남겼습니다 — 볼트의 받은편지함: 주간 돌아보기 2030-01-11.md/)).toBeTruthy();
    expect(api.calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual(["/api/bots/sheets/weekly/p1/open", "/api/bots/sheets/weekly/p1/keep"]);
  });

  it("the four response fields start empty and only the chosen words and evidence are submitted", async () => {
    const offer = page();
    const questions = WEEKLY_INNER_DEFAULT.map((question, index) => ({ question, headingLine: 10 + index }));
    offer.sheet.lines.push(...questions.map((entry) => ({ line: entry.headingLine, text: `### ${entry.question}`, sources: [], fixed: true })));
    offer.sheet.reflection = { format: "dikm", questions, answers: [] };
    const api = fakeApi((call) => call.path.endsWith("/live") ? [offer] : offer);
    render(<NowWeekly api={api} state={initialState} now={() => AT + 1} />);
    fireEvent.click(await screen.findByRole("button", { name: "열기" }));
    expect(screen.getAllByRole("textbox").map((box) => (box as HTMLTextAreaElement).value)).toEqual(["", "", "", ""]);
    const field = screen.getByRole("textbox", { name: WEEKLY_INNER_DEFAULT[3] });
    fireEvent.change(field, { target: { value: "다음 논문에 직접 적용했다." } });
    const source = offer.sheet.lines.find((line) => line.sources.length)!;
    fireEvent.change(screen.getByRole("combobox", { name: `${WEEKLY_INNER_DEFAULT[3]} 근거` }), { target: { value: String(source.line) } });
    fireEvent.click(screen.getByRole("button", { name: "남기기" }));
    await waitFor(() => expect(api.calls.find((call) => call.path.endsWith("/keep"))?.body).toEqual({ answers: [{ prompt: 3, text: "다음 논문에 직접 적용했다.", evidenceLine: source.line }] }));
  });

  it("past its time, lapsed or kept: nothing is drawn", async () => {
    for (const shown of [page({ lapseAt: AT }), page({ state: "lapsed" }), page({ state: "kept" })]) {
      const api = fakeApi(() => [shown]);
      const { container, unmount } = render(<NowWeekly api={api} state={initialState} now={() => AT + 1} />);
      await waitFor(() => expect(api.calls.length).toBe(1));
      expect(container.textContent).toBe("");
      unmount();
    }
  });
});

describe("설정: the weekly switch, day, hour and template", () => {
  const view = (extra: Partial<WeeklyView["settings"]> = {}, template: Partial<WeeklyView["template"]> = {}): WeeklyView => ({
    settings: { ...WEEKLY_DEFAULT, ...extra }, pages: [], next: extra.on ? AT : null,
    template: { format: "dikm", text: WEEKLY_TEMPLATE_DEFAULT, path: "/data/sheets/주간-돌아보기-양식.md", own: false, questions: [...WEEKLY_QUESTIONS_DEFAULT], inner: [...WEEKLY_INNER_DEFAULT], problem: null, ...template },
  });

  it("off by default; one press turns it on; the day and the hour are saved at once; the default wording is said to be editable", async () => {
    const api = fakeApi((call) => (call.method === "GET" ? view() : view({ on: true, ...(call.body as object) })));
    render(<WeeklySetting api={api} />);
    const box = await screen.findByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/기본 양식을 내 말로 고칠 수 있습니다/)).toBeTruthy();
    for (const question of WEEKLY_QUESTIONS_DEFAULT) expect(screen.getByText(question)).toBeTruthy();
    fireEvent.click(box);
    await waitFor(() => expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true));
    fireEvent.change(screen.getByRole("combobox", { name: "주간 돌아보기 요일" }), { target: { value: "1" } });
    fireEvent.change(screen.getByRole("combobox", { name: "주간 돌아보기 시각" }), { target: { value: "9" } });
    await waitFor(() => expect(api.calls.filter((call) => call.method === "PUT").map((call) => call.body)).toEqual([{ on: true }, { day: 1 }, { hour: 9 }]));
    expect(screen.getByText(/다음 한 장:/)).toBeTruthy();
  });

  it("the template editor saves the text; a broken one says it falls back", async () => {
    const api = fakeApi((call) => (call.method === "GET" ? view() : { ...view().template, text: (call.body as { text: string }).text, own: true, problem: "양식의 「네 질문」에 2번 줄이 없습니다." }));
    render(<WeeklySetting api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "양식 고치기" }));
    fireEvent.change(screen.getByRole("textbox", { name: "주간 돌아보기 양식" }), { target: { value: "## 네 질문\n1. 하나\n" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(await screen.findByText(/저장했지만 그대로 쓰지 못합니다 — 기본 질문으로 만듭니다/)).toBeTruthy();
    expect(api.calls.find((call) => call.method === "PUT")!.body).toEqual({ text: "## 네 질문\n1. 하나\n", format: "dikm" });
  });
});
