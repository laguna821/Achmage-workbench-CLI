import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CARD_CHANGED, type WorkflowStep } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { createHttpServer } from "../http.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { exportMaker, resultRuleStep } from "./result-convert.ts";
import { REPORT_MD } from "./result-fixture.ts";
import { ResultService } from "./result-service.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";
import type { RunHooks } from "./run-service.ts";

// The result where it will be used, over a real gateway's records (0.5.8 53c): the four facts of a run's results, the
// opened fact through the document route a tab uses (once per revision), 「이 결과로 넘긴다」 bound to its card, the
// journal line and the ledger's count; the hand-over's basis checked by the run's 쓰임 when the member hands it in.

const kits: RunRig[] = [];
afterEach(async () => {
  for (const kit of kits.splice(0)) kit.runs.close();
  await cleanProvisionRigs();
});
const write = (cwd: string, path: string, data: string) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), data); };
const step = (t: RunRig, runId: string, seq: number): WorkflowStep => t.runs.run(runId).steps.find((entry) => entry.seq === seq)!;
const refusal = async (run: () => unknown): Promise<string> => { try { await run(); } catch (error) { return (error as Error).message; } throw new Error("not refused"); };

function kit() {
  const hooks: RunHooks = {};
  const t = runRig(newDir(), { hooks });
  kits.push(t);
  hooks.ruleStep = resultRuleStep({ root: (workId) => t.manager.view.works.get(workId)!.cwd, make: exportMaker((text, source, root, options) => t.manager.hangulConvert.exportBytes(text, source, root, options)), documents: t.manager.documents, now: () => t.clock.now });
  const results = new ResultService({ store: t.store.results, runs: t.store.bots.runs, documents: () => t.manager.documents.list(), root: (workId) => t.manager.view.works.get(workId)?.cwd ?? null,
    project: (workId) => { void t.runs.project(workId); }, publish: (event) => t.bus.publish(event), now: () => t.clock.now });
  t.manager.documentOpened = (artifactId, revision, place, how) => { results.opened(artifactId, revision, place, how); };
  return { t, results };
}

const HANDED_PLAN = {
  use: "handed",
  criteriaOpen: [{ n: 1, open: "보고서.hwpx" }],
  steps: [
    { seq: 1, role: "자료 점검", kind: "work", instruction: "수정 요청서를 Markdown으로 씁니다", handsOver: [] },
    { seq: 2, role: "자료 점검", kind: "work", instruction: "한글 파일로 바꿉니다", handsOver: [], nature: "rule", why: "업체는 한글 파일만 받습니다", tool: { kind: "converter", name: "hwpx" } },
  ],
};

describe("results of a handed-on run (C2, E5)", () => {
  it("facts side by side; the tab's view records 내가 열어 봄 once per revision; 「이 결과로 넘긴다」 is bound to the card, written in the journal and counted by the ledger", async () => {
    const { t, results } = kit();
    const { run, member, cwd } = await startedRun(t, HANDED_PLAN);
    expect(t.runs.run(run.id).use).toBe("handed");
    expect(t.runs.run(run.id).doneCriteria[0]!.opens).toBe("보고서.hwpx");
    const worker = member("자료 점검");
    write(cwd, "보고서.md", REPORT_MD);
    await t.runs.done(worker, { summary: "썼습니다.", outputs: ["보고서.md"], handover: null });
    await t.end(worker, t.sent.at(-1)!.commandId);
    await t.settle();
    expect(step(t, run.id, 2).state).toBe("verified");

    let view = results.results(run.id);
    expect(view.results.map((result) => [result.name, result.final])).toEqual([["보고서.md", false], ["보고서.hwpx", true]]);
    const hwpx = view.results[1]!;
    expect(hwpx.facts.map((fact) => [fact.kind, fact.state])).toEqual([["claimed", "none"], ["file", "yes"], ["review", "none"], ["opened", "no"]]);
    expect(view.criteria[0]!.opens).toMatchObject({ name: "보고서.hwpx", artifactId: hwpx.artifactId, revision: 1 });
    expect(hwpx.handOver).toMatchObject({ kind: "hand_over", judgement: "이 결과를 내 이름으로 넘겨도 되는지", marked: null });

    // The PC window opens the HWPX in a tab: its view registration (as the tab does, with its heartbeats).
    const server = createHttpServer(t.manager, new EventBus(), { token: "t", webDir: null });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      for (let beat = 0; beat < 3; beat += 1) {
        t.clock.now += 1000;
        const response = await fetch(`${base}/api/artifacts/${hwpx.artifactId}/views`, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify({ viewId: "view-a", windowId: "window-a", revision: 1 }) });
        expect(response.status).toBe(200);
      }
    } finally { server.close(); }
    const openings = t.store.results.openings(hwpx.artifactId!);
    expect(openings).toHaveLength(1);
    expect(openings[0]).toMatchObject({ revision: 1, place: "pc", how: "tab" });
    view = results.results(run.id);
    const opened = view.results[1]!.facts[3]!;
    expect(opened.state).toBe("yes");
    expect(opened.line).toMatch(/1판 · PC 탭에서 엶$/);
    expect(opened.line).not.toContain("확인");

    // A stale card (shown before the opening) is refused; the current one is taken once.
    expect(await refusal(() => results.handOver("pc", run.id, { path: hwpx.path, revision: hwpx.handOver!.revision }))).toBe(CARD_CHANGED);
    const card = view.results[1]!.handOver!;
    const marked = results.handOver("pc", run.id, { path: hwpx.path, revision: card.revision });
    expect(marked.results[1]!.handOver!.marked).toMatchObject({ revision: 1, place: "pc" });
    expect(results.handOver("pc", run.id, { path: hwpx.path, revision: card.revision }).results[1]!.handOver!.marked!.at).toBe(marked.results[1]!.handOver!.marked!.at);
    const entries = t.runs.entries(run.workId).filter((entry) => entry.title === "결과 넘김 · 「보고서.hwpx」");
    expect(entries).toHaveLength(1);
    expect(entries[0]!.decision).toBe("이 결과로 넘긴다(사람): 「보고서.hwpx」 1판 · PC에서 정함");
    expect(results.ledgerSource(t.runs.run(run.id))).toEqual([{ unit: "decided_card", label: "결과 넘김 표시: 「보고서.hwpx」 1판", at: expect.any(Number), place: "pc", stepSeq: 2 }]);
    // Not the final result, or a run whose 쓰임 is not handed: no mark.
    expect(await refusal(() => results.handOver("pc", run.id, { path: "보고서.md", revision: "x" }))).toContain("넘길 결과를 찾지 못했습니다");
  }, 120_000);

  it("a rule step and the person's hands (53a × 53c): 「이 단계 다시」 with a sentence is not offered on it and is refused; redoing the step before it converts again", async () => {
    const { t } = kit();
    const { run, member, cwd } = await startedRun(t, HANDED_PLAN);
    const worker = member("자료 점검");
    write(cwd, "보고서.md", REPORT_MD);
    await t.runs.done(worker, { summary: "썼습니다.", outputs: ["보고서.md"], handover: null });
    await t.end(worker, t.sent.at(-1)!.commandId);
    await t.settle();
    const two = step(t, run.id, 2);
    expect(two.state).toBe("verified");
    const hands = (id: string) => t.runs.view(run.id).hands!.find((entry) => entry.stepId === id)!.actions;
    expect(hands(step(t, run.id, 1).id)).toContain("again");
    expect(hands(two.id)).not.toContain("again");
    expect(await refusal(() => t.runs.again(run.id, two.id, { note: "표로 바꿔 주세요" }))).toContain("규칙으로 바꾸는 단계");
    expect(step(t, run.id, 2).state).toBe("verified");
    // The step before it again, with the person's sentence: the conversion waits for its turn and is made again from the new result.
    const first = two.converted!.source.sha256;
    await t.runs.again(run.id, step(t, run.id, 1).id, { note: "표를 항목별 목록으로" });
    await t.settle();
    expect(step(t, run.id, 2).state).toBe("pending");
    write(cwd, "보고서.md", `${REPORT_MD}\n\n- 고친 줄\n`);
    await t.runs.done(worker, { summary: "다시 썼습니다.", outputs: ["보고서.md"], handover: null });
    await t.end(worker, t.sent.at(-1)!.commandId);
    await t.settle();
    const again = step(t, run.id, 2);
    expect(again.state).toBe("verified");
    expect(again.converted!.source.sha256).not.toBe(first);
    expect((again.attempts ?? []).length).toBe(1);
  });

  it("a run without 쓰임 (0.5.7): no card, no basis asked, and the mark is refused", async () => {
    const { t, results } = kit();
    const { run, member, cwd } = await startedRun(t, { steps: [HANDED_PLAN.steps[0]] });
    write(cwd, "보고서.md", REPORT_MD);
    await t.runs.done(member("자료 점검"), { summary: "썼습니다.", outputs: ["보고서.md"], handover: null });
    await t.end(member("자료 점검"), t.sent.at(-1)!.commandId);
    const view = results.results(run.id);
    expect(view.use).toBeNull();
    expect(view.results[0]!.handOver).toBeNull();
    expect(await refusal(() => results.handOver("pc", run.id, { path: "보고서.md", revision: "x" }))).toContain("남에게 넘김");
  }, 60_000);
});

describe("근거 by the run's 쓰임, when the member hands in (A2)", () => {
  const PLAN = (use: string) => ({
    use,
    steps: [
      { seq: 1, role: "자료 점검", kind: "work", instruction: "대조합니다", handsOver: ["대조표"] },
      { seq: 2, role: "검토", kind: "work", instruction: "요청서를 씁니다", handsOver: ["요청서"] },
    ],
  });

  it("넘김: the request says the shape; a hand-over without it is refused; the counts go into the journal; the next step cannot drop an 아직 모름", async () => {
    const { t, results } = kit();
    const { run, member, cwd } = await startedRun(t, PLAN("handed"));
    const first = t.sent[0]!;
    expect(first.text).toContain("근거(이 일감은 남에게 넘김)");
    write(cwd, "대조표.md", "| 항목 |\n");
    write(cwd, "인계/1-자료 점검.md", "# 인계\n- 주장: 3개 항목 대조\n");
    const refused = await refusal(() => t.runs.done(member("자료 점검"), { summary: "대조했습니다.", outputs: ["대조표.md"], handover: "인계/1-자료 점검.md" }));
    expect(refused).toContain("인계 문서의 근거를 받지 않았습니다");
    write(cwd, "인계/1-자료 점검.md", "# 인계\n## 근거\n- 기록에서 확인: 온도는 298 K — 읽은 것: 회신.pdf 2판\n- 아직 모름: 첨부 PDF의 서명이 유효한지\n");
    await t.runs.done(member("자료 점검"), { summary: "대조했습니다.", outputs: ["대조표.md"], handover: "인계/1-자료 점검.md" });
    await t.end(member("자료 점검"), t.sent.at(-1)!.commandId);
    expect(step(t, run.id, 1).basis).toMatchObject({ shape: "full", counts: { record: 1, interpretation: 0, unknown: 1 } });
    const done = t.runs.entries(run.workId).find((entry) => entry.title === "1단계 결과")!;
    expect(done.checked).toContain("인계 문서의 근거: 확인 1 · 해석 0 · 아직 모름 1.");
    expect(results.results(run.id).basis).toEqual([{ stepId: step(t, run.id, 1).id, seq: 1, role: "자료 점검", counts: { record: 1, interpretation: 0, unknown: 1 }, shape: "full" }]);
    // Step 2 received the 아직 모름; dropping it (or calling it 문제없음) is refused.
    write(cwd, "요청서.md", "요청서\n");
    write(cwd, "인계/2-검토.md", "## 근거\n- 해석: 서명은 문제없음\n");
    const dropped = await refusal(() => t.runs.done(member("검토"), { summary: "썼습니다.", outputs: ["요청서.md"], handover: "인계/2-검토.md" }));
    expect(dropped).toContain("「아직 모름: 첨부 PDF의 서명이 유효한지」이 빠졌습니다");
    write(cwd, "인계/2-검토.md", "## 근거\n- 아직 모름: 첨부 PDF의 서명이 유효한지\n- 기록에서 확인: 요청서를 썼다 — 읽은 것: 요청서.md\n");
    expect(await t.runs.done(member("검토"), { summary: "썼습니다.", outputs: ["요청서.md"], handover: "인계/2-검토.md" })).toContain("받았습니다");
  }, 60_000);

  it("한 번 쓰고 끝: only the counts line; the request says so", async () => {
    const { t } = kit();
    const { run, member, cwd } = await startedRun(t, PLAN("once"));
    expect(t.sent[0]!.text).toContain("근거(이 일감은 한 번 쓰고 끝)");
    write(cwd, "대조표.md", "x\n");
    write(cwd, "인계/1-자료 점검.md", "# 인계\n근거: 확인 3 · 해석 2 · 아직 모름 1\n");
    await t.runs.done(member("자료 점검"), { summary: "대조했습니다.", outputs: ["대조표.md"], handover: "인계/1-자료 점검.md" });
    expect(step(t, run.id, 1).basis).toMatchObject({ shape: "counts", counts: { record: 3, interpretation: 2, unknown: 1 } });
  }, 60_000);
});
