// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HAND_OVER_LABEL, RESULT_FACT_KINDS, RESULT_FACT_LABEL, type Artifact, type ResultFact, type ResultFactState, type RunResult, type RunResults } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { CriterionOpen, ResultFacts, RunResultsBlock } from "./Results.tsx";

// The result where it will be used, on screen (0.5.8 53c). HC-05 GENERATED: every combination of the four facts' states
// renders with its own label and its own mark kind; the opened fact never reads 확인 and no other fact reads 열어 / 내가;
// there is no 「내가 봄」 button; 「이 결과로 넘긴다」 is offered only on a handed run's final result and sends the card's revision.

afterEach(() => cleanup());
type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return { isRemote: false, calls, request: vi.fn(async (method: string, path: string, body?: unknown) => { const call = { method, path, body }; calls.push(call); const answer = route(call); if (answer instanceof Error) throw answer; return answer; }) } as unknown as Api & { calls: Call[] };
}
const LINES: Record<ResultFact["kind"], Record<ResultFactState, string>> = {
  claimed: { yes: "12-03 14:02 · 「작성」", no: "아직", none: "팀원이 아니라 Workbench가 바꾼 파일입니다: 「보고서.md」 2판에서" },
  file: { yes: "프로젝트 폴더에 있음 · 2판", no: "확인하지 못함", none: "—" },
  review: { yes: "「검토」의 통과 의견 · 12-03 14:05", no: "아직 — 「검토」 차례", none: "검토 단계 없음" },
  opened: { yes: "12-03 14:10 · 2판 · PC 탭에서 엶", no: "아직 없음", none: "아직 없음" },
};
const STATES: ResultFactState[] = ["yes", "no", "none"];
const factsOf = (states: ResultFactState[]): ResultFact[] => RESULT_FACT_KINDS.map((kind, index) => ({ kind, state: states[index]!, at: null, line: LINES[kind][states[index]!] }));
const result = (over: Partial<RunResult> = {}): RunResult => ({ stepId: "s2", seq: 2, role: "작성", path: "보고서.hwpx", name: "보고서.hwpx", artifactId: "hx", revision: 1, sha256: "b", converted: null, facts: factsOf(["none", "yes", "none", "no"]), final: true, handOver: null, ...over });
const card = { kind: "hand_over" as const, revision: "rev-1", headline: "「보고서.hwpx」 1판을 내 이름으로 넘길지 정할 차례입니다", judgement: "이 결과를 내 이름으로 넘겨도 되는지", prevents: "열어 보지 않았거나 다른 판의 결과가 내 이름으로 남에게 가는 것", done: "2단계 「작성」의 결과 「보고서.hwpx」 1판.", facts: [], stopped: "일감은 멈추지 않습니다. 이 결과에 넘긴다는 표시가 아직 없습니다.", effect: "「이 결과로 넘긴다」: …", kept: "누르지 않으면 결과 파일은 그대로 있고, 넘긴다는 표시만 없습니다.", marked: null };
const stateWith = (artifacts: Artifact[] = []): State => ({ ...initialState, ready: true, artifacts: Object.fromEntries(artifacts.map((artifact) => [artifact.id, artifact])) });

describe("HC-05 on screen (generated over every state of the four facts)", () => {
  const combos: ResultFactState[][] = [];
  for (const a of STATES) for (const b of STATES) for (const c of STATES) for (const d of STATES) combos.push([a, b, c, d]);
  it(`${combos.length} combinations: four labels in order, one mark kind each, the opened fact never 확인, the others never 열어 / 내가`, () => {
    for (const states of combos) {
      const { container, unmount } = render(<ResultFacts facts={factsOf(states)} />);
      const terms = [...container.querySelectorAll("dt")];
      expect(terms.map((term) => term.textContent)).toEqual(RESULT_FACT_KINDS.map((kind) => RESULT_FACT_LABEL[kind]));
      const marks = [...container.querySelectorAll(".result-mark")];
      expect(marks.map((mark) => mark.getAttribute("data-mark-kind"))).toEqual([...RESULT_FACT_KINDS]);
      const opened = container.querySelector('dd[data-fact="opened"]')!.textContent ?? "";
      expect(`${terms[3]!.textContent} ${opened}`).not.toMatch(/확인/);
      for (const kind of ["claimed", "file", "review"]) expect(`${container.querySelector(`dt[data-fact="${kind}"]`)!.textContent} ${container.querySelector(`dd[data-fact="${kind}"]`)!.textContent}`).not.toMatch(/열어|내가|엶/);
      // No button anywhere says 「내가 봄」 / 「확인」: opening the file IS the fact.
      expect(container.querySelectorAll("button")).toHaveLength(0);
      unmount();
    }
  });
});

describe("the run card's results", () => {
  const view = (over: Partial<RunResults> = {}): RunResults => ({ runId: "r1", use: "handed", results: [result({ name: "보고서.md", path: "보고서.md", artifactId: "md", final: false, facts: factsOf(["yes", "yes", "none", "yes"]) }), result({ handOver: card, converted: { source: { path: "보고서.md", artifactId: "md", revision: 2, sha256: "a" }, output: { path: "보고서.hwpx", artifactId: "hx", revision: 1, sha256: "b" }, tool: "kordoc", version: "4.18.13", warnings: [], at: 0 } })], criteria: [], basis: [{ stepId: "s1", seq: 1, role: "작성", counts: { record: 3, interpretation: 2, unknown: 1 }, shape: "full" }], ...over });

  it("names open the file where it is used; the converted file says Workbench made it; the basis counts line; 「이 결과로 넘긴다」 sends the card's revision", async () => {
    const opened: string[] = [];
    const api = fakeApi((call) => (call.method === "GET" ? view() : view({ results: view().results.map((entry) => (entry.handOver ? { ...entry, handOver: { ...card, marked: { runId: "r1", stepId: "s2", path: "보고서.hwpx", artifactId: "hx", revision: 1, sha256: "b", at: 0, place: "pc" } } } : entry)) })));
    render(<RunResultsBlock api={api} state={stateWith()} runId="r1" onOpenDocument={(id) => opened.push(id)} />);
    await screen.findByText("보고서.hwpx");
    fireEvent.click(screen.getByText("보고서.hwpx"));
    expect(opened).toEqual(["hx"]);
    expect(screen.getByText(/Workbench가 바꾼 파일 · kordoc 4.18.13/)).toBeTruthy();
    expect(screen.getByText("1단계 「작성」 인계 문서의 근거: 확인 3 · 해석 2 · 아직 모름 1")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: HAND_OVER_LABEL })).toHaveLength(1);
    for (const label of ["끝난 것", "지금 멈춘 것", "고르면", "그만두면"]) expect(screen.getByText(label)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: HAND_OVER_LABEL }));
    await waitFor(() => expect(api.calls.some((call) => call.method === "POST" && call.path === "/api/bots/runs/r1/results/hand-over")).toBe(true));
    expect(api.calls.find((call) => call.method === "POST")!.body).toEqual({ path: "보고서.hwpx", revision: "rev-1" });
    await waitFor(() => expect(screen.queryByRole("button", { name: HAND_OVER_LABEL })).toBeNull());
    expect(screen.queryByRole("button", { name: /내가 봄|확인함/ })).toBeNull();
  });

  it("no hand-over card on a run whose 쓰임 is not 넘김 (the gateway sends none); nothing at all without results", async () => {
    const api = fakeApi(() => view({ use: "once", results: view().results.map((entry) => ({ ...entry, handOver: null })), basis: [] }));
    render(<RunResultsBlock api={api} state={stateWith()} runId="r1" onOpenDocument={() => undefined} />);
    await screen.findByText("보고서.hwpx");
    expect(screen.queryByRole("button", { name: HAND_OVER_LABEL })).toBeNull();
    cleanup();
    const empty = fakeApi(() => view({ results: [], basis: [] }));
    const { container } = render(<RunResultsBlock api={empty} state={stateWith()} runId="r1" onOpenDocument={() => undefined} />);
    await waitFor(() => expect(empty.calls).toHaveLength(1));
    expect(container.textContent).toBe("");
  });

  it("shows the private DM recovery instruction for held handover-only results", async () => {
    const api = fakeApi(() => view({ results: [], basis: [], deliveryHeld: true }));
    render(<RunResultsBlock api={api} state={stateWith()} runId="r1" onOpenDocument={() => undefined} />);
    expect((await screen.findByRole("status")).textContent).toContain("개인 DM의 안내에 ‘결과 받기’");
  });

  it("a criterion's 「열어 볼 것」 opens the project's document at that path (or says it is not there yet)", () => {
    const artifact = { id: "hx", workId: "w1", path: "/p/결과/보고서.hwpx", name: "보고서.hwpx", format: "hwpx", revision: 1 } as Artifact;
    const opened: string[] = [];
    render(<CriterionOpen state={stateWith([artifact])} run={{ workId: "w1" }} criterion={{ id: "c1", text: "한글 파일이 열린다", state: "open", evidence: [], checkedBy: null, opens: "결과/보고서.hwpx" }} onOpenDocument={(id) => opened.push(id)} />);
    fireEvent.click(screen.getByText("열어 볼 것: 보고서.hwpx"));
    expect(opened).toEqual(["hx"]);
    cleanup();
    render(<CriterionOpen state={stateWith()} run={{ workId: "w1" }} criterion={{ id: "c1", text: "x", state: "open", evidence: [], checkedBy: null, opens: "결과/보고서.hwpx" }} onOpenDocument={() => undefined} />);
    expect(screen.getByText("열어 볼 것: 보고서.hwpx(아직 없음)")).toBeTruthy();
  });
});
