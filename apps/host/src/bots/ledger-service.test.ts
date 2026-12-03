import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkbenchEvent, WorkflowStep } from "@workbench/contracts";
import { LedgerService } from "./ledger-service.ts";
import { AT, cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";

// The person's ledger over a real gateway's records (0.5.8 unit 51e): a run's ledger counted from what the run service
// recorded, the note's 「## 사람의 장부」 written once when the run ends and rewritten by the outside answer, a note of a run
// that ended before the ledger ran here left as it is, a paused run and a run cut by a gateway restart counted once.
// Every time is the kit's injected clock.

const kits: RunRig[] = [];
const ledgers: LedgerService[] = [];
afterEach(async () => { for (const ledger of ledgers.splice(0)) ledger.close(); for (const kit of kits.splice(0)) kit.runs.close(); await cleanProvisionRigs(); });
const MIN = 60_000;
const kit = (dir = newDir(), clock = { now: AT + 10 * MIN }) => { const made = runRig(dir, { clock }); kits.push(made); return made; };
const ledgerOf = (t: RunRig) => {
  const made = new LedgerService({
    store: t.store.ledger, bots: t.store.bots, cards: t.store.cards, grants: t.store.grants, team: (id) => t.store.bots.provisions.team(id), works: () => t.manager.view.works,
    notes: { read: (work) => t.projects.note(work, true), write: (workId, summary, span, revision) => t.projects.writePlanSpan(workId, summary, span, revision) },
    publish: (event) => t.bus.publish(event), subscribe: (listener) => t.bus.subscribe(listener), now: () => t.clock.now, retryMs: 20,
  });
  ledgers.push(made);
  return made;
};
const step = (t: RunRig, runId: string, seq: number): WorkflowStep => t.runs.run(runId).steps.find((entry) => entry.seq === seq)!;
const noteText = (t: RunRig, workId: string) => readFileSync(t.projects.note(t.manager.view.works.get(workId)!).path, "utf8");
const sections = (text: string) => text.split("\n").filter((line) => line === "## 사람의 장부").length;
const refusal = async (work: () => unknown): Promise<{ status: number; message: string }> => { try { await work(); } catch (error) { return { status: (error as { status?: number }).status ?? 0, message: (error as Error).message }; } throw new Error("not refused"); };

/** A member's question answered after 25 minutes; both steps done; ended with 여기까지 after 5 more. */
async function runToEnd(t: RunRig, options: { pauseWhileAsked?: boolean } = {}) {
  const { run, member, cwd } = await startedRun(t);
  mkdirSync(join(cwd, "인계"), { recursive: true });
  writeFileSync(join(cwd, "인계/1-자료 점검.md"), "# 인계\n\n대조표\n");
  const worker = member("자료 점검"), reviewer = member("검토");
  await t.runs.ask(worker, { question: "마감은 언제로 할까요?", choices: [] });
  await t.end(worker, t.sent.at(-1)!.commandId);
  if (options.pauseWhileAsked) {
    t.clock.now += 5 * MIN;
    await t.runs.pause(run.id, "telegram");
    t.clock.now += 5 * MIN;
    await t.runs.resumeRun(run.id, "telegram");
    t.clock.now += 15 * MIN;
  } else t.clock.now += 25 * MIN;
  await t.runs.answer(run.id, step(t, run.id, 1).id, { answer: "12월 20일" });
  await t.settle();
  await t.runs.done(worker, { summary: "대조했습니다", outputs: [], handover: "인계/1-자료 점검.md" });
  await t.end(worker, t.sent.at(-1)!.commandId);
  await t.runs.verdict(reviewer, { pass: true, note: null, met: [], unmet: [], evidence: [] });
  await t.end(reviewer, t.sent.at(-1)!.commandId);
  t.clock.now += 5 * MIN;
  await t.runs.end(run.id);
  await t.settle();
  return { run: t.runs.run(run.id), worker };
}

describe("a run's ledger from the run service's records", () => {
  it("keeps legacy permission timings unknown and leaves the nine versioned units unchanged", async () => {
    const t = kit();
    const { run } = await startedRun(t);
    const ledger = ledgerOf(t);
    const before = ledger.runLedger(run.id);
    expect(before.permissionLoops).toBeNull();
    const event = t.store.grants.permissionEvent(run.id, run.steps[0]!.id, "opaque-fixture", "approved", 1000);
    t.store.grants.observedExecution(event, 1750);
    const after = ledger.runLedger(run.id);
    expect(after.counts).toEqual(before.counts);
    expect(after.steps).toBe(before.steps);
    expect(after.permissionLoops).toEqual([{ stepSeq: 1, approvals: 1, repeatedApprovals: 0, refusedRetries: 0, executionDelayMs: 750 }]);
  });
  it("counts by rule; when the run ends the note gets 「## 사람의 장부」 once; the outside answer rewrites it; asked once", async () => {
    const t = kit();
    const ledger = ledgerOf(t);
    const events: WorkbenchEvent[] = [];
    t.bus.subscribe((event) => { events.push(event); });
    const { run } = await runToEnd(t);
    await ledger.settled();
    const counted = ledger.runLedger(run.id);
    expect(counted.ended).toBe(true);
    expect(counted.counts).toMatchObject({ answered_question: 1, decided_card: 2, chose: 0 });
    expect(counted.items.filter((item) => item.unit === "decided_card").map((item) => [item.kind, item.place])).toEqual([["plan_approval", "pc"], ["run_end", "pc"]]);
    expect(counted.items.find((item) => item.kind === "member")!.waitedMs).toBe(25 * MIN);
    expect(counted.outside.state).toBe("open");
    expect(counted.line).toContain("이번에 실제로 한 것 3가지(정한 카드 2, 답한 질문 1)");
    expect(events.some((event) => event.type === "bots.changed" && event.runId === run.id && event.ledger === true)).toBe(true);
    const first = noteText(t, run.workId);
    expect(sections(first)).toBe(1);
    expect(first).toContain(`- ${counted.line}`);
    expect(first).toContain("- **밖에서 손으로 한 일** 아직 답 없음");
    // Another change event for the same run: nothing written again.
    const revision = t.projects.note(t.manager.view.works.get(run.workId)!).revision;
    t.bus.publish({ type: "bots.changed", proposalId: null, workId: run.workId, runId: run.id });
    await ledger.settled();
    expect(t.projects.note(t.manager.view.works.get(run.workId)!).revision).toBe(revision);
    // The quiet row: offered once; 건너뛰기 is recorded as unknown (never as 없음); asked again → refused.
    expect(ledger.outsideRows().map((row) => [row.runId, row.question, row.choices.map((choice) => choice.label).join("/")])).toEqual([[run.id, "Workbench 밖에서 손으로 고친 것이 있었나요?", "없음/있음/건너뛰기"]]);
    const skipped = ledger.answerOutside("phone", run.id, { answer: "skip", line: "무시됨" });
    expect(skipped.outside).toMatchObject({ state: "skipped", line: null, place: "phone" });
    expect(skipped.outsideUnknown).toBe(true);
    expect(skipped.line).toContain("밖에서 한 일은 모름");
    expect(ledger.outsideRows()).toEqual([]);
    expect(await refusal(() => ledger.answerOutside("pc", run.id, { answer: "none" }))).toMatchObject({ status: 409 });
    await ledger.settled();
    const second = noteText(t, run.workId);
    expect(sections(second)).toBe(1);
    expect(second).toContain("- **밖에서 손으로 한 일** 모름(건너뜀)");
    expect(second.slice(0, second.indexOf("## 사람의 장부"))).toBe(first.slice(0, first.indexOf("## 사람의 장부")));
  });

  it("an outside row not answered in 7 days goes away and the ledger says 모름; a bad answer is refused", async () => {
    const t = kit();
    const ledger = ledgerOf(t);
    const { run } = await runToEnd(t);
    expect(await refusal(() => ledger.answerOutside("pc", run.id, { answer: "maybe" }))).toMatchObject({ status: 400 });
    t.clock.now += 8 * 24 * 60 * MIN;
    expect(ledger.outsideRows()).toEqual([]);
    expect(ledger.runLedger(run.id).outside.state).toBe("expired");
    expect(await refusal(() => ledger.answerOutside("pc", run.id, { answer: "none" }))).toMatchObject({ status: 409 });
  });

  it("a project whose run ended before the ledger ran here: its note is left as it is, no outside row", async () => {
    const dir = newDir();
    const t = kit(dir);
    const { run: old } = await runToEnd(t);
    const before = noteText(t, old.workId);
    t.clock.now += 60 * MIN;
    const ledger = ledgerOf(t);
    await ledger.sweep();
    await ledger.settled();
    expect(noteText(t, old.workId)).toBe(before);
    expect(ledger.outsideRows()).toEqual([]);
    expect(ledger.runLedger(old.id).outside.state).toBe("not_asked");
  });

  it("a paused run is counted once (the pause is the person's choice, not a step); the wait spans the pause", async () => {
    const t = kit();
    const ledger = ledgerOf(t);
    const { run } = await runToEnd(t, { pauseWhileAsked: true });
    const counted = ledger.runLedger(run.id);
    expect(counted.counts).toMatchObject({ answered_question: 1, decided_card: 2, chose: 2 });
    expect(counted.steps).toBe(3);
    expect(counted.items.filter((item) => item.unit === "chose").map((item) => [item.kind, item.place])).toEqual([["paused", "telegram"], ["unpaused", "telegram"]]);
    expect(counted.items.find((item) => item.kind === "member")!.waitedMs).toBe(25 * MIN);
  });

  it("a run that ended while no ledger listened (a gateway cut) is found by the sweep after restart, counted once, written once", async () => {
    const dir = newDir();
    const clock = { now: AT + 10 * MIN };
    const t = kit(dir, clock);
    ledgerOf(t).close(); // the ledger ran here once (its `since`), then the gateway goes on without it
    const { run } = await runToEnd(t);
    await t.stopAll();
    kits.splice(kits.indexOf(t), 1);
    const again = kit(dir, clock);
    const ledger = ledgerOf(again);
    await ledger.sweep();
    await ledger.sweep();
    await ledger.settled();
    const text = noteText(again, run.workId);
    expect(sections(text)).toBe(1);
    expect(text.match(/끝난 일감 · /g)).toHaveLength(1);
    const after = ledger.runLedger(run.id);
    expect(after.counts).toMatchObject({ answered_question: 1, decided_card: 2 });
    expect(after.outside.state).toBe("open");
    expect(ledger.workLedger(run.workId).runs).toHaveLength(1);
  });
});
