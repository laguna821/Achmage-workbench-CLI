import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NEVER_CAUGHT, ROLE_NOTE_GUIDE, ROLE_NOTE_PARTS, SHORTEN_DAYS, SHORTEN_ITEMS_MAX, type JournalEntry, type LedgerPlanFacts, type PersonLedger } from "@workbench/contracts";
import { amendParts } from "./amend-kit.ts";
import { approved, cleanProvisionRigs, newDir, type Rig } from "./provision-kit.ts";
import { lastCaught, recheckLines, toolsChanges, toolsItems } from "./retool-rules.ts";
import { runRig, startedRun } from "./run-kit.ts";
import { handoverPath } from "./run-text.ts";
import { shortenApplies, shortenItems, shortenLines } from "./shorten-rules.ts";

// 0.5.8 unit 55a — Z5 (HC-21): 「다음에는 더 짧게」 by rule from the ledger, nothing changes until approval, 그대로
// remembered, rule 14's number; Z6 (HC-19): shown once per (plan revision, tool change), nothing changes, last caught by
// rule from the journal; the conditions of a run that ended well.

afterEach(async () => { await cleanProvisionRigs(); });

const ref = (seq: number, role = "자료 점검") => ({ key: `${role}|work|step ${seq}`, seq, role, kind: "work" as const, instruction: `단계 ${seq}` });

describe("HC-21: the items by rule from generated ledgers", () => {
  // Generated: every combination of untouched / form-only / same-answer facts over 1–4 runs.
  const table: [number, number, number, number][] = [];
  for (const runs of [1, 2, 3, 4]) for (const untouched of [0, 1, 3]) for (const format of [0, 1]) for (const same of [0, 2]) table.push([runs, untouched, format, same]);

  it.each(table)("runs %i, untouched %i, form-only %i, same answers %i", (runs, untouched, format, same) => {
    const facts: LedgerPlanFacts = {
      title: "HNMR", runs, lastRuns: Math.min(runs, 3),
      untouched: Array.from({ length: untouched }, (_, index) => ({ ...ref(index + 1), runs: Math.min(runs, 3) })),
      formatOnly: Array.from({ length: format }, (_, index) => ({ ...ref(10 + index), why: "앞 단계의 꼴을 맞춘다", word: "꼴", previous: "단계 9" })),
      sameAnswer: Array.from({ length: same }, (_, index) => ({ step: ref(20 + index), kind: "hold" as const, target: `make report ${index}`, answer: "once", times: runs, runs })),
    };
    const items = shortenItems(facts, new Set());
    const expected = format + (Math.min(runs, 3) >= 2 ? untouched : 0) + same;
    expect(items.length).toBe(Math.min(expected, SHORTEN_ITEMS_MAX));
    for (const item of items) expect(item.record.length).toBeGreaterThan(5);
    for (const item of items.filter((entry) => entry.source === "untouched")) expect(item.record).toBe(`지난 ${Math.min(runs, 3)}번 모두 손대지 않고 지나감`);
    // 그대로 remembered: a kept item is never suggested again for that plan revision.
    if (items.length) expect(shortenItems(facts, new Set([items[0]!.key])).some((item) => item.key === items[0]!.key)).toBe(false);
  });

  it("applies to a repeated run, or a plan run the second time; the lines the creator gets", () => {
    expect(shortenApplies({ use: "repeated", state: "done" }, 1)).toBe(true);
    expect(shortenApplies({ use: "once", state: "done" }, 1)).toBe(false);
    expect(shortenApplies({ use: null, state: "done" }, 2)).toBe(true);
    expect(shortenApplies({ use: "repeated", state: "cancelled" }, 3)).toBe(false);
    expect(shortenLines([{ key: "a", source: "untouched", seq: 2, role: "검토", what: "2단계 「검토」", record: "지난 3번 모두 손대지 않고 지나감", answer: "remove" }, { key: "b", source: "untouched", seq: 3, role: "검토", what: "3단계", record: "x", answer: "keep" }]))
      .toEqual(["2단계 「검토」: 빼기 — 기록: 지난 3번 모두 손대지 않고 지나감"]);
  });
});

/** A ledger stand-in: every run untouched (no item), so each step of the plan is "untouched". */
const quiet = (runId: string): PersonLedger => ({ runId, ended: true, items: [] } as unknown as PersonLedger);

/** A run of the plan that ends with its single step handed in; a second call runs the same plan again in the same project. */
async function endedRun(t: ReturnType<typeof runRig>, over: Record<string, unknown>) {
  const earlier = t.runs.runs()[0];
  let started: Awaited<ReturnType<typeof startedRun>>;
  if (!earlier) started = await startedRun(t, over);
  else {
    for (const team of t.store.bots.provisions.teams(earlier.workId)) if (team.state !== "disbanded") await t.provisions.disband(team.id);
    const p = approved(t as unknown as Rig, { workId: earlier.workId, over });
    const operation = await t.provisions.start(p.id);
    await t.settle();
    const run = t.runs.run(operation.runId!);
    const team = t.store.bots.provisions.team(run.teamId)!;
    started = { project: { work: t.manager.view.works.get(earlier.workId)!, path: "", text: "" }, p, operation, run, team, member: (name: string) => team.members.find((entry) => entry.name === name)!.sessionId!, cwd: t.manager.view.works.get(earlier.workId)!.cwd };
  }
  const step = started.run.steps[0]!;
  mkdirSync(started.cwd, { recursive: true });
  writeFileSync(join(started.cwd, "결과.md"), "끝");
  const handover = step.handsOver.length ? handoverPath(step) : null;
  if (handover) { mkdirSync(join(started.cwd, "인계"), { recursive: true }); writeFileSync(join(started.cwd, handover), "# 인계\n"); }
  await t.runs.done(step.sessionId!, { summary: "끝", outputs: ["결과.md"], handover });
  await t.end(step.sessionId!, step.commandId!);
  await t.settle();
  return started;
}

describe("HC-21 on a gateway: one suggestion, nothing changes until approval, gone when not answered, the number", () => {
  it("a repeated run that ended: ONE suggestion of the shorten kind; answering starts the creator; the plan byte-identical until approval", async () => {
    const clock = { now: new Date(2026, 11, 3, 9, 0).getTime() };
    const t = runRig(newDir(), { clock });
    const parts = amendParts(t, { clock });
    parts.amend.set({ ledger: { runLedger: quiet } });
    const steps = [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조합니다", handsOver: [] }];
    const started = await endedRun(t, { steps, doneCriteria: ["대조됨"], use: "repeated" });
    const run = t.runs.run(started.run.id);
    expect(run.state).toBe("waiting_person");
    await t.runs.end(run.id);
    const ended = t.runs.run(run.id);
    // One run is not a pattern for 「손대지 않음」: nothing to suggest yet.
    expect(parts.amend.shortenFor(ended)).toBeNull();
    // The same plan ended before (a second run of it): untouched in both.
    const second = await endedRun(t, { steps, doneCriteria: ["대조됨"], use: "repeated" });
    await t.runs.end(second.run.id);
    const revisionsBefore = JSON.stringify(t.store.bots.revisions(second.p.id));
    const offer = parts.amend.shortenFor(t.runs.run(second.run.id))!;
    expect(offer.items.map((item) => item.record)).toEqual(["지난 2번 모두 손대지 않고 지나감"]);
    expect(parts.amend.shortenFor(t.runs.run(second.run.id))).toBeNull(); // once per run
    const cards = parts.amend.cards().filter((card) => card.kind === "shorten_suggestion");
    expect(cards.length).toBe(1);
    expect(cards[0]!.systemInitiated).toBe(true);
    expect(cards[0]!.choices.map((choice) => choice.id)).toEqual(["remove", "merge", "tool", "keep"]);
    await parts.amend.decide(cards[0]!, "remove", "telegram");
    // The creator was called back (shorten) with the line; the plan and the run are untouched until a revision is approved.
    expect(parts.creatorSent.at(-1)!.engineText).toContain("빼기 — 기록: 지난 2번 모두 손대지 않고 지나감");
    expect(JSON.stringify(t.store.bots.revisions(second.p.id))).toBe(revisionsBefore);
    expect(parts.amend.cards().filter((card) => card.kind === "shorten_suggestion")).toEqual([]);
    expect(t.store.bots.runs.runJournal(second.run.id).some((entry) => entry.decision === "빼기(사람) · 텔레그램에서 정함")).toBe(true);
  });

  it("그대로 is remembered for the plan revision; an unanswered suggestion is gone after SHORTEN_DAYS", async () => {
    const clock = { now: new Date(2026, 11, 3, 9, 0).getTime() };
    const t = runRig(newDir(), { clock });
    const parts = amendParts(t, { clock });
    parts.amend.set({ ledger: { runLedger: quiet } });
    const steps = [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조합니다", handsOver: [] }];
    for (let n = 0; n < 2; n += 1) { const started = await endedRun(t, { steps, doneCriteria: ["대조됨"], use: "repeated" }); await t.runs.end(started.run.id); }
    const [newest] = t.runs.runs();
    const offer = parts.amend.shortenFor(newest!)!;
    await parts.amend.decide(parts.amend.cards().find((card) => card.kind === "shorten_suggestion")!, "keep", "pc");
    expect(t.store.amend.kept(offer.planHash).has(offer.items[0]!.key)).toBe(true);
    // A third run of the same revision: the kept item is not suggested again.
    const third = await endedRun(t, { steps, doneCriteria: ["대조됨"], use: "repeated" });
    await t.runs.end(third.run.id);
    const again = parts.amend.shortenFor(t.runs.run(third.run.id));
    expect(again === null || !again.items.some((item) => item.key === offer.items[0]!.key)).toBe(true);
    // Not answered → gone after SHORTEN_DAYS (rule 14: it does not pile up).
    t.store.amend.saveOffer({ ...offer, id: "fresh", runId: "other", state: "open", items: offer.items.map((item) => ({ ...item, answer: null })) });
    expect(parts.amend.cards().some((card) => card.id === "shorten:fresh")).toBe(true);
    clock.now += SHORTEN_DAYS * 86_400_000 + 1;
    expect(parts.amend.cards().some((card) => card.id === "shorten:fresh")).toBe(false);
    expect(t.store.amend.offer("fresh")!.state).toBe("gone");
  });
});

describe("HC-19: tools changed — shown once, nothing changes, last caught by rule", () => {
  it("lastCaught reads the journal by rule (and says 「한 번도 걸린 적 없음」)", () => {
    const at = new Date(2026, 10, 20, 14, 5).getTime();
    const journal = [
      { kind: "step_done", who: "검토(팀원)", title: "2단계 검토 의견", checked: "「검토」가 「자료 점검」의 결과물을 보고 다시 작업 의견을 냈습니다(팀원의 의견입니다).", at },
      { kind: "held", who: "자료 점검(팀원)", title: "1단계 · 같은 요청 반복", checked: "", at: at + 60_000 },
    ] as JournalEntry[];
    const items = toolsItems({ steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [], why: "대조표가 없으면 검토가 볼 것이 없다" }, { seq: 2, role: "검토", kind: "review", instruction: "근거 확인", handsOver: [] }] }, journal, [{ role: "학술 비서", lines: ["중간 요약을 먼저 보낸다"] }]);
    expect(items.find((item) => item.key.startsWith("step:1"))!).toMatchObject({ why: "대조표가 없으면 검토가 볼 것이 없다", lastCaught: "11월 20일 14:05 — 검토가 이 단계의 결과를 다시 작업으로 돌려보냄" });
    expect(items.find((item) => item.key.startsWith("step:2"))!.lastCaught).toBe("11월 20일 14:05 — 다시 작업으로 돌려보냄");
    expect(items.find((item) => item.key.startsWith("step:2"))!.why).toBe("아직 안 적음");
    expect(items.find((item) => item.key === "limit:repeat")!.lastCaught).toBe("11월 20일 14:06 — 1단계 · 같은 요청 반복");
    expect(items.find((item) => item.key === "limit:budget")!.lastCaught).toBe(NEVER_CAUGHT);
    expect(items.find((item) => item.kind === "recheck")!.text).toBe("중간 요약을 먼저 보낸다");
    expect(lastCaught([], () => true, () => "")).toBe(NEVER_CAUGHT);
  });

  it("the role note's second part, and the guidance sentence (versioned)", () => {
    expect(recheckLines(`# 학술 비서\n\n## ${ROLE_NOTE_PARTS[0]}\n- 맡은 일\n\n## ${ROLE_NOTE_PARTS[1]}\n- 중간 요약을 먼저 보낸다\n- 되묻기 두 번까지\n\n## 그 밖\n- x`)).toEqual(["중간 요약을 먼저 보낸다", "되묻기 두 번까지"]);
    expect(recheckLines("# 예전 노트\n- 한 덩어리")).toEqual([]);
    expect(ROLE_NOTE_GUIDE).toContain("1판");
    expect(ROLE_NOTE_GUIDE).toContain("고쳐 쓰지 마세요");
    expect(toolsChanges({ members: [{ memberId: "m", role: "검토", provider: "codex", model: "a" }], build: "0.5.7" }, { members: [{ memberId: "m", role: "검토", provider: "codex", model: "b" }], build: "0.5.8" }).map((change) => change.line))
      .toEqual(["「검토」의 모델: a → b", "Workbench 판: 0.5.7 → 0.5.8"]);
  });

  it("on a gateway: no change → nothing; a changed build → shown once per (plan revision, change), remembered; nothing changes; 다시 살핀다 calls the creator", async () => {
    const clock = { now: new Date(2026, 11, 3, 9, 0).getTime() };
    const t = runRig(newDir(), { clock });
    const parts = amendParts(t, { clock });
    let build = "0.5.7";
    parts.amend.set({ build: () => build });
    const started = await startedRun(t);
    expect(parts.amend.toolsOpen(started.team.id)).toBeNull(); // the baseline is recorded at first sight
    expect(parts.amend.toolsOpen(started.team.id)).toBeNull();
    build = "0.5.8";
    const before = { run: t.runs.run(started.run.id), team: t.store.bots.provisions.team(started.team.id), revisions: t.store.bots.revisions(started.p.id) };
    const sheet = parts.amend.toolsOpen(started.team.id)!;
    expect(sheet.changes.map((change) => change.line)).toEqual(["Workbench 판: 0.5.7 → 0.5.8"]);
    expect(sheet.items.filter((item) => item.kind === "step" || item.kind === "check").length).toBe(2);
    expect(sheet.items.every((item) => item.why && item.lastCaught)).toBe(true);
    // Shown once: the second open of the page shows nothing; nothing changed by showing it.
    expect(parts.amend.toolsOpen(started.team.id)).toBeNull();
    expect({ run: t.runs.run(started.run.id), team: t.store.bots.provisions.team(started.team.id), revisions: t.store.bots.revisions(started.p.id) }).toEqual(before);
    expect(await parts.amend.toolsAnswer(started.team.id, { key: sheet.key, choice: "keep" }, "pc")).toMatchObject({ proposalId: null });
    await expect(parts.amend.toolsAnswer(started.team.id, { key: sheet.key, choice: "recheck", lines: [sheet.items[0]!.text] }, "phone")).rejects.toMatchObject({ code: "tools_changed" });
    build = "0.5.9";
    const again = parts.amend.toolsOpen(started.team.id)!;
    const recheck = await parts.amend.toolsAnswer(started.team.id, { key: again.key, choice: "recheck", lines: [again.items[0]!.text] }, "phone");
    expect(recheck.proposalId).toBeTruthy();
    expect(t.store.bots.record(recheck.proposalId!)!.entrance).toBe("tools-changed");
    expect(parts.creatorSent.at(-1)!.engineText).toContain(sheet.items[0]!.text);
    expect(t.runs.run(started.run.id)).toEqual(before.run);
  });
});

describe("a run that ended well records its conditions by rule", () => {
  it("engine and model per role, forms, who handled which step — in the journal's closing entry, once", async () => {
    const clock = { now: new Date(2026, 11, 3, 9, 0).getTime() };
    const t = runRig(newDir(), { clock });
    const parts = amendParts(t, { clock });
    const started = await endedRun(t, { steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조합니다", handsOver: [] }], doneCriteria: ["대조됨"] });
    await t.runs.tickCriterion(started.run.id, "c1", { state: "met" });
    await t.runs.end(started.run.id);
    const run = t.runs.run(started.run.id);
    parts.amend.conditions(run);
    parts.amend.conditions(run);
    const entries = t.store.bots.runs.runJournal(run.id).filter((entry) => entry.title === "일감 끝 · 잘 끝난 조건");
    expect(entries.length).toBe(1);
    expect(entries[0]!.checked).toBe("엔진: 「자료 점검」 Claude(기본 모델) / 자료 꼴: MD / 누가: 1단계 팀원");
  });
});
