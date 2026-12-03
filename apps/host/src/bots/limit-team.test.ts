import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkflowStep } from "@workbench/contracts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";
import { REWORK_ALLOWED, TEAM_REPEAT_LINE } from "./limit-rules.ts";

// 0.5.7 F1 — a project team's steps under the limits: the member engine's 5-hour usage (a step nobody asked for now
// waits with the budget-style card and goes on by itself when the usage frees; the person's own 다시 실행 / 회신 옴 are
// never held), the loop guards (the same request text three times; a step sent back for rework past the limit), and the
// person's 이어서 하기 that lets ONE request past a limit.

const kits: RunRig[] = [];
afterEach(async () => { for (const kit of kits.splice(0)) kit.runs.close(); await cleanProvisionRigs(); });

function teamKit() {
  const usage = { full: new Set<string>(), until: 0, all: false };
  const clock = { now: new Date(2026, 11, 2, 10, 0).getTime() };
  const t = runRig(newDir(), { clock, hooks: { usageFull: (sessionId) => (usage.all || usage.full.has(sessionId) ? { line: "사용 한도가 거의 찼습니다(5시간 사용량 95%). 12시 30분에 풀립니다.", until: usage.until } : null) } });
  kits.push(t);
  return { t, usage, clock };
}
const write = (cwd: string, path: string, text: string) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); };
const step = (t: RunRig, runId: string, seq: number): WorkflowStep => t.runs.run(runId).steps.find((entry) => entry.seq === seq)!;
const openCards = (t: RunRig, sessionId: string) => t.manager.items(sessionId).items.filter((item) => item.kind === "notice" && item.ask === "open");

type Kind = "first" | "resume_hub" | "resume_time" | "resume_person" | "retry";
const KINDS: Kind[] = ["first", "resume_hub", "resume_time", "resume_person", "retry"];
/** Who asked for it at this moment: the person's own are never held by usage. */
const PERSON: Record<Kind, boolean> = { first: false, resume_hub: false, resume_time: false, resume_person: true, retry: true };

describe("usage states × request kinds (generated)", () => {
  for (const kind of KINDS) for (const full of [false, true]) {
    const held = full && !PERSON[kind];
    it(`${kind} with the engine ${full ? "nearly full" : "free"} → ${held ? "held with the card" : "sent"}`, async () => {
      const { t, usage, clock } = teamKit();
      const { run, member } = await startedRun(t);
      const worker = member("자료 점검");
      // Bring step 1 to the point where `kind` is the next request (the first one went before usage filled).
      if (kind.startsWith("resume")) {
        await t.runs.wait(worker, { for: "회신", until: kind === "resume_time" ? "2026-12-02 11:00" : null, key: "k", folder: null });
        await t.end(worker, t.sent[0]!.commandId);
      } else if (kind === "retry") await t.end(worker, t.sent[0]!.commandId, "failed");
      const before = t.sent.length;
      if (full) { usage.full.add(worker); usage.until = clock.now + 30 * 60_000; }
      if (kind === "first") {
        // A fresh run's first step: start a second team's run with the engine full.
        usage.all = full;
        const second = await startedRun(t);
        const w2 = second.member("자료 점검");
        const first = step(t, second.run.id, 1);
        if (held) {
          expect(first).toMatchObject({ state: "waiting_person", waiting: { budget: { cause: "usage", until: usage.until, why: "first" } } });
          // 0.5.8 Z2 (D-1): a usage wait asks nothing — no open card in the conversation, ONE plain line that it goes on by itself.
          expect(openCards(t, w2)).toHaveLength(0);
          expect(t.manager.items(w2).items.filter((item) => item.kind === "notice" && item.text.includes("사용 한도로 기다립니다: 사용 한도가 거의 찼습니다") && item.text.endsWith("그때 저절로 이어 갑니다."))).toHaveLength(1);
        } else expect(first.state).toBe("running");
        return;
      }
      if (kind === "resume_hub") await t.runs.hubDelivered("k", "왔습니다");
      if (kind === "resume_time") { clock.now = new Date(2026, 11, 2, 11, 1).getTime(); await t.runs.tick(); }
      if (kind === "resume_person") await t.runs.arrived(run.id, step(t, run.id, 1).id, { note: "왔습니다" });
      if (kind === "retry") await t.runs.retry(run.id, step(t, run.id, 1).id);
      await t.settle();
      if (held) {
        expect(t.sent.length).toBe(before);
        expect(step(t, run.id, 1)).toMatchObject({ state: "waiting_person", waiting: { kind: "person", question: expect.stringMatching(/^사용 한도: /), budget: { cause: "usage" } } });
        expect(t.store.bots.runs.journal(run.workId).at(-1)).toMatchObject({ kind: "held", title: "1단계 · 사용 한도" });
      } else expect(t.sent.length).toBe(before + 1);
    });
  }
});

describe("usage: per engine, freed by itself, overruled by the person", () => {
  it("held while full; at the reset the tick sends it ONCE and closes the card; a second tick sends nothing", async () => {
    const { t, usage, clock } = teamKit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    await t.runs.wait(worker, { for: "회신", until: null, key: "k", folder: null });
    await t.end(worker, t.sent[0]!.commandId);
    usage.full.add(worker); usage.until = clock.now + 60 * 60_000;
    await t.runs.hubDelivered("k", "왔습니다");
    await t.settle();
    expect(t.sent).toHaveLength(1);
    await t.runs.tick();
    expect(t.sent).toHaveLength(1);
    clock.now = usage.until + 1;
    await t.runs.tick();
    expect(t.sent).toHaveLength(1); // still full: waits on
    usage.full.clear();
    await t.runs.tick();
    await t.runs.tick();
    await t.settle();
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]!.text).toContain("함께 온 말: 왔습니다");
    expect(openCards(t, worker)).toHaveLength(0);
    expect(t.store.bots.runs.journal(run.workId).at(-1)).toMatchObject({ title: "1단계 · 사용 한도 풀림" });
  });

  it("a team on two engines: only the member whose engine is full waits", async () => {
    const { t, usage, clock } = teamKit();
    const { run, member, cwd } = await startedRun(t);
    const worker = member("자료 점검"), reviewer = member("검토");
    usage.full.add(worker); usage.until = clock.now + 60_000;
    write(cwd, "인계/1-자료 점검.md", "x");
    await t.runs.done(worker, { summary: "끝", outputs: [], handover: null });
    await t.end(worker, t.sent[0]!.commandId);
    expect(t.sent.at(-1)!.sessionId).toBe(reviewer);
    expect(step(t, run.id, 2).state).toBe("running");
  });

  it("이어서 하기 on a usage card while still full: the person lets that one request past; the journal says it", async () => {
    const { t, usage, clock } = teamKit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    await t.runs.wait(worker, { for: "회신", until: null, key: "k", folder: null });
    await t.end(worker, t.sent[0]!.commandId);
    usage.full.add(worker); usage.until = clock.now + 60 * 60_000;
    await t.runs.hubDelivered("k");
    await t.settle();
    await t.runs.answer(run.id, step(t, run.id, 1).id, { choice: "이어서 하기" });
    await t.settle();
    expect(t.sent).toHaveLength(2);
    expect(t.store.bots.runs.journal(run.workId).at(-1)).toMatchObject({ kind: "decided", decision: "한도를 넘겨 한 번 더 보내도록 함(사람)", checked: expect.stringContaining("사용 한도") });
  });
});

describe("loop guards", () => {
  it("the same request text three times in 30 minutes: the fourth waits for the person with the loop card", async () => {
    const { t } = teamKit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    for (let round = 0; round < 3; round += 1) {
      await t.runs.wait(worker, { for: "회신", until: null, key: "k", folder: null });
      await t.end(worker, t.sent.at(-1)!.commandId);
      expect(await t.runs.hubDelivered("k", "같은 회신")).toBe(1);
      await t.settle();
    }
    expect(t.sent).toHaveLength(4);
    await t.runs.wait(worker, { for: "회신", until: null, key: "k", folder: null });
    await t.end(worker, t.sent.at(-1)!.commandId);
    await t.runs.hubDelivered("k", "같은 회신");
    await t.settle();
    expect(t.sent).toHaveLength(4);
    expect(step(t, run.id, 1)).toMatchObject({ state: "waiting_person", waiting: { question: `같은 요청 반복: ${TEAM_REPEAT_LINE}`, budget: { cause: "repeat" } } });
    expect(openCards(t, worker)).toHaveLength(1);
    // The person decides: once more.
    await t.runs.answer(run.id, step(t, run.id, 1).id, { choice: "이어서 하기" });
    await t.settle();
    expect(t.sent).toHaveLength(5);
  });

  it(`a step sent back for rework ${REWORK_ALLOWED} times goes; the next send-back waits with the card naming the loop`, async () => {
    const { t } = teamKit();
    const { run, member, cwd } = await startedRun(t);
    const worker = member("자료 점검"), reviewer = member("검토");
    write(cwd, "인계/1-자료 점검.md", "x");
    for (let round = 0; round <= REWORK_ALLOWED; round += 1) {
      await t.runs.done(worker, { summary: `${round}`, outputs: [], handover: null });
      await t.end(worker, t.sent.at(-1)!.commandId);
      expect(t.sent.at(-1)!.sessionId).toBe(reviewer);
      await t.runs.verdict(reviewer, { pass: false, note: "다시", met: [], unmet: [], evidence: [] });
      await t.end(reviewer, t.sent.at(-1)!.commandId);
    }
    const first = step(t, run.id, 1);
    expect(first).toMatchObject({ state: "waiting_person", waiting: { budget: { cause: "repeat", why: "rework" } } });
    expect(first.waiting?.kind === "person" ? first.waiting.question : null).toBe(`같은 요청 반복: 같은 요청이 ${REWORK_ALLOWED + 1}번 반복됐습니다: 「검토」가 「자료 점검」의 일을 ${REWORK_ALLOWED + 1}번 되돌렸습니다. 고리처럼 도는 것 같아 더 되돌리지 않았습니다.`);
    const sends = t.sent.filter((entry) => entry.sessionId === worker).length;
    expect(sends).toBe(REWORK_ALLOWED + 1);
    await t.runs.answer(run.id, first.id, { choice: "여기까지" });
    expect(t.runs.run(run.id)).toMatchObject({ state: "done", endedBy: "person" });
  });
});
