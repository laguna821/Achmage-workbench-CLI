import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CARD_CHANGED, type WorkflowStep } from "@workbench/contracts";
import { handsLedger } from "./hands-ledger.ts";
import { MemoryKept, sha256Of } from "./hands-files.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";
import { TAKEN_LINE } from "./run-service.ts";

// 0.5.8 unit 53a — the person's hands on a running job, over a real gateway's records (run-kit): B1 take-over and hand-in
// (HC-02), B2 the corrected hand-over the next request names (HC-03) and the one choice when the next step already
// started, B4 again with the person's sentence and restoring an earlier attempt, the optional why, the ledger's two units,
// and the failure injections the brief names: the gateway killed between take-over and the next step, a take-over racing
// the member's `done` (exactly one result), an answer lost after the hand-in (never sent again).

const kits: RunRig[] = [];
afterEach(async () => { for (const kit of kits.splice(0)) kit.runs.close(); await cleanProvisionRigs(); });

/** A document registry in memory: a file's revision rises when its bytes change (as Documents.track does). */
function fakeDocs() {
  const docs = new Map<string, { artifactId: string; revision: number; sha: string }>();
  const touch = (abs: string) => {
    let data: Buffer;
    try { data = readFileSync(abs); } catch { return null; }
    const sha = sha256Of(data);
    const found = docs.get(abs);
    if (!found) { const made = { artifactId: `doc-${docs.size + 1}`, revision: 1, sha }; docs.set(abs, made); return made; }
    if (found.sha !== sha) { found.revision += 1; found.sha = sha; }
    return found;
  };
  return {
    docs,
    touchDocument: (_workId: string, abs: string) => { const found = touch(abs); return found ? { artifactId: found.artifactId, revision: found.revision } : null; },
    documentAt: (_workId: string, abs: string) => { const found = docs.get(abs); return found ? { artifactId: found.artifactId, revision: found.revision } : null; },
    /** The person saves the document in its tab: a new revision. */
    save: (abs: string, text: string) => { writeFileSync(abs, text); return touch(abs)!.revision; },
  };
}

const ROLES = [
  { name: "자료 점검", provider: "claude", duty: "업체 회신과 요청표를 대조합니다", reads: "업체 회신.pdf, 요청표", skills: [], leaves: "대조표 한 장", when: "팀을 만든 직후", humanDecides: "빠진 항목을 넣을지", linksTo: "초안에게 대조표를 넘깁니다" },
  { name: "초안", provider: "codex", duty: "대조표로 요청서 초안을 씁니다", reads: "대조표", skills: [], leaves: "요청서 초안", when: "대조표가 나온 뒤", humanDecides: "초안을 받아들일지", linksTo: "사람에게 초안을 넘깁니다" },
];
/** Two work steps: the second reads the first's hand-over. */
const TWO_WORK = { roles: ROLES, steps: [
  { seq: 1, role: "자료 점검", kind: "work", instruction: "회신과 요청표를 대조합니다", handsOver: ["대조표"] },
  { seq: 2, role: "초안", kind: "work", instruction: "대조표로 요청서 초안을 씁니다", handsOver: ["요청서 초안"] },
] };

function kit(dir = newDir(), extra: { interrupts?: string[]; kept?: MemoryKept } = {}) {
  const docs = fakeDocs();
  const interrupts = extra.interrupts ?? [];
  const made = runRig(dir, { hooks: { interrupt: (sessionId) => { interrupts.push(sessionId); return true; } }, run: { touchDocument: docs.touchDocument, documentAt: docs.documentAt, kept: extra.kept ?? new MemoryKept() } });
  kits.push(made);
  return Object.assign(made, { docs, interrupts });
}
type Kit = ReturnType<typeof kit>;

const step = (t: RunRig, runId: string, seq: number): WorkflowStep => t.runs.run(runId).steps.find((entry) => entry.seq === seq)!;
const sentTo = (t: RunRig, sessionId: string) => t.sent.filter((entry) => entry.sessionId === sessionId);
const journal = (t: RunRig, workId: string) => t.store.bots.runs.journal(workId);
const refusal = async (work: () => Promise<unknown>): Promise<{ status: number; message: string }> => { try { await work(); } catch (error) { return { status: (error as { status?: number }).status ?? 0, message: (error as Error).message }; } throw new Error("not refused"); };
const write = (cwd: string, rel: string, text: string) => { mkdirSync(join(cwd, rel, ".."), { recursive: true }); writeFileSync(join(cwd, rel), text); };

/** The member of step 1 hands in its hand-over and its turn ends. */
async function memberDone(t: Kit, sessionId: string, cwd: string, text = "대조표 — 팀원이 쓴 1판") {
  write(cwd, "인계/1-자료 점검.md", text);
  await t.runs.done(sessionId, { summary: "세 항목을 대조했습니다", outputs: [], handover: "인계/1-자료 점검.md" });
  await t.end(sessionId, sentTo(t, sessionId).at(-1)!.commandId);
}

describe("B1 이 단계는 내가 (HC-02)", () => {
  it("takes a running step over: the turn is interrupted, the draft is kept as an earlier attempt, the person's result goes to the next step; the step before is untouched", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    const first = member("자료 점검"), second = member("초안");
    // The member wrote half a hand-over, then the person takes the step over while its turn runs.
    write(cwd, "인계/1-자료 점검.md", "대조표 초안 — 반쯤");
    const draftSha = sha256Of("대조표 초안 — 반쯤");
    const view = await t.runs.takeOver(run.id, step(t, run.id, 1).id, { why: "업체 사정을 내가 잘 안다" });
    expect(t.interrupts).toEqual([first]);
    const taken = step(t, run.id, 1);
    expect(taken).toMatchObject({ state: "taken_over", attempt: 2, by: "person", requestId: null, takenOver: { place: "pc", why: "업체 사정을 내가 잘 안다", from: "running" } });
    expect(taken.takenOver!.draft.map((output) => output.path)).toEqual(["인계/1-자료 점검.md"]);
    expect(taken.attempts).toMatchObject([{ attempt: 1, by: "member", ended: "interrupted", state: "running", outputs: [{ path: "인계/1-자료 점검.md", sha256: draftSha }] }]);
    expect(view.hands!.find((entry) => entry.stepId === taken.id)!.actions).toEqual(["hand_in", "give_back", "restore"]);
    expect(journal(t, run.workId).at(-1)).toMatchObject({ who: "사람", title: "1단계 · 사람이 직접 함", decision: "사람이 이 단계를 직접 함 — 왜: 업체 사정을 내가 잘 안다 · PC에서 정함" });
    // The member's tool call after that is refused; its turn's end is not read as the step's result.
    expect(await refusal(() => t.runs.done(first, { summary: "끝", outputs: [], handover: "인계/1-자료 점검.md" }))).toMatchObject({ message: TAKEN_LINE });
    await t.end(first, t.sent[0]!.commandId, "interrupted", "stop");
    expect(step(t, run.id, 1).state).toBe("taken_over");
    // The person writes the result (text) and hands it in: the hand-over is the person's, hashed; the next step gets it.
    await t.runs.handIn(run.id, taken.id, { text: "대조표\n- 1항: 맞음\n- 2항: 근거 보강 필요" });
    await t.settle();
    const done = step(t, run.id, 1);
    expect(done).toMatchObject({ state: "verified", by: "person", summary: "대조표" });
    expect(done.outputs).toMatchObject([{ path: "인계/1-자료 점검.md", handover: true, sha256: sha256Of("대조표\n- 1항: 맞음\n- 2항: 근거 보강 필요\n"), revision: expect.any(Number) }]);
    // The member's draft bytes are kept (never overwritten) and still restorable.
    expect(readFileSync(join(cwd, "인계/1-자료 점검.md"), "utf8")).toContain("1항: 맞음");
    const request = sentTo(t, second).at(-1)!.text;
    expect(request).toContain("인계/1-자료 점검.md");
    expect(request).toContain("사람이 이 단계를 직접 하고 남긴 것");
    expect(request).toContain("사람이 남긴 요약: 대조표");
    expect(journal(t, run.workId).find((entry) => entry.title === "1단계 결과(사람)")).toMatchObject({ who: "사람", decision: "사람이 직접 한 결과를 넣음: 대조표 · PC에서 정함" });
    expect(t.runs.reasons(run.id)).toMatchObject([{ seq: 1, kind: "took_over", why: "업체 사정을 내가 잘 안다", condition: "팀원의 초안 1개에서 시작" }]);
  });

  it("HC-02: a later step taken over leaves the earlier step's result as it was", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    await memberDone(t, member("자료 점검"), cwd);
    const before = step(t, run.id, 1);
    expect(before.state).toBe("verified");
    await t.runs.handIn(run.id, step(t, run.id, 2).id, { text: "요청서 초안 — 사람이 씀" });
    await t.settle();
    expect(step(t, run.id, 1)).toEqual(before);
    expect(step(t, run.id, 2)).toMatchObject({ state: "verified", by: "person" });
    expect(t.runs.run(run.id).state).toBe("waiting_person");
  });

  it("gives a taken-over step back before it is finished: a new attempt of the member; the person's work stays an attempt", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    const first = member("자료 점검");
    await t.runs.takeOver(run.id, step(t, run.id, 1).id);
    write(cwd, "인계/1-자료 점검.md", "사람이 쓰다 만 대조표");
    const sent = sentTo(t, first).length;
    await t.runs.giveBack(run.id, step(t, run.id, 1).id, { why: "생각보다 길다" });
    await t.settle();
    const back = step(t, run.id, 1);
    expect(back).toMatchObject({ state: "running", attempt: 3, by: "member", takenOver: null });
    expect(back.attempts!.map((entry) => [entry.attempt, entry.by, entry.ended])).toEqual([[1, "member", "interrupted"], [2, "person", "given_back"]]);
    expect(sentTo(t, first).length).toBe(sent + 1);
    expect(sentTo(t, first).at(-1)!.commandId).toBe(`wf.${run.id}.${back.id}.3`);
    expect(journal(t, run.workId).find((entry) => entry.title === "1단계 · 팀원에게 다시 맡김")).toMatchObject({ decision: "팀원에게 다시 맡김(사람) — 왜: 생각보다 길다 · PC에서 정함" });
  });

  it("a finished step cannot be taken over; a pending later step cannot either (one step at a time)", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    expect(await refusal(() => t.runs.takeOver(run.id, step(t, run.id, 2).id))).toMatchObject({ status: 409 });
    await memberDone(t, member("자료 점검"), cwd);
    expect(await refusal(() => t.runs.takeOver(run.id, step(t, run.id, 1).id))).toMatchObject({ status: 409 });
  });

  it("a review step taken over: the person's opinion (rework with a line) sends the work step back with that line", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t);
    await memberDone(t, member("자료 점검"), cwd);
    const review = step(t, run.id, 2);
    expect(review.state).toBe("running");
    expect(await refusal(() => t.runs.handIn(run.id, review.id, {}))).toMatchObject({ status: 400 });
    await t.runs.handIn(run.id, review.id, { verdict: "rework", note: "2항의 근거 쪽수를 적어 주세요" });
    await t.settle();
    expect(step(t, run.id, 1)).toMatchObject({ state: "running", attempt: 2 });
    expect(sentTo(t, member("자료 점검")).at(-1)!.text).toContain("2항의 근거 쪽수를 적어 주세요");
    expect(journal(t, run.workId).find((entry) => entry.title === "2단계 결과(사람)")).toMatchObject({ who: "사람", decision: "다시 작업(사람이 직접 봄): 2항의 근거 쪽수를 적어 주세요 · PC에서 정함" });
  });
});

describe("B1 failure injections", () => {
  it("a stopped turn that ends late: the next request to THAT conversation waits for it (a stop holds what is queued behind it), the run's chain does not", async () => {
    const t = kit();
    const { run, member } = await startedRun(t, TWO_WORK);
    const first = member("자료 점검");
    const order: string[] = [];
    let release = () => undefined as void;
    t.runs.hooks.interrupt = () => new Promise<boolean>((done) => { order.push("stop asked"); release = () => { order.push("stopped"); done(true); }; });
    await t.runs.takeOver(run.id, step(t, run.id, 1).id);
    expect(step(t, run.id, 1).state).toBe("taken_over");
    const sent = sentTo(t, first).length;
    const back = t.runs.giveBack(run.id, step(t, run.id, 1).id);
    await new Promise((done) => setTimeout(done, 50));
    expect(sentTo(t, first).length).toBe(sent);
    order.push("released");
    release();
    await back;
    await t.settle();
    expect(sentTo(t, first).length).toBe(sent + 1);
    expect(order).toEqual(["stop asked", "released", "stopped"]);
  });

  it("the gateway killed between the take-over and the next step: still the person's after a restart, the old turn's end is not read, the hand-in sends the next step exactly once", async () => {
    const dir = newDir();
    const t = kit(dir);
    const { run, member } = await startedRun(t, TWO_WORK);
    const first = member("자료 점검"), second = member("초안");
    const oldRequest = t.sent[0]!.commandId;
    await t.runs.takeOver(run.id, step(t, run.id, 1).id);
    await t.stopAll();
    const again = kit(dir);
    await again.runs.resumeAll();
    await again.settle();
    expect(step(again, run.id, 1).state).toBe("taken_over");
    expect(again.sent).toHaveLength(0);
    // The interrupted turn's end arrives late, on the new gateway: nothing happens to the step.
    await again.end(first, oldRequest, "interrupted", "stop");
    expect(step(again, run.id, 1).state).toBe("taken_over");
    await again.runs.handIn(run.id, step(again, run.id, 1).id, { text: "대조표 — 사람" });
    await again.settle();
    expect(sentTo(again, second)).toHaveLength(1);
    expect(sentTo(again, first)).toHaveLength(0);
  });

  it("the next step's answer lost after the hand-in: 결과 확인 필요, never sent again (also after a restart)", async () => {
    const dir = newDir();
    const t = kit(dir);
    const { run, member } = await startedRun(t, TWO_WORK);
    await t.runs.takeOver(run.id, step(t, run.id, 1).id);
    t.mode.next = "lost";
    await t.runs.handIn(run.id, step(t, run.id, 1).id, { text: "대조표 — 사람" });
    await t.settle();
    expect(step(t, run.id, 1).state).toBe("verified");
    expect(step(t, run.id, 2).state).toBe("needs_check");
    const count = sentTo(t, member("초안")).length;
    await t.stopAll();
    const again = kit(dir);
    await again.runs.resumeAll();
    await again.settle();
    expect(step(again, run.id, 2).state).toBe("needs_check");
    expect(again.sent).toHaveLength(0);
    expect(count).toBe(1);
  });

  it("the member's done first, then the take-over: exactly one result — the person's; the member's declared files are the draft", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    const first = member("자료 점검");
    write(cwd, "인계/1-자료 점검.md", "팀원의 대조표");
    await t.runs.done(first, { summary: "다 했습니다", outputs: [], handover: "인계/1-자료 점검.md" });
    await t.runs.takeOver(run.id, step(t, run.id, 1).id);
    await t.end(first, t.sent[0]!.commandId);
    expect(step(t, run.id, 1).state).toBe("taken_over");
    expect(step(t, run.id, 1).takenOver!.draft).toMatchObject([{ path: "인계/1-자료 점검.md", sha256: sha256Of("팀원의 대조표") }]);
    await t.runs.handIn(run.id, step(t, run.id, 1).id, {});
    await t.settle();
    const results = journal(t, run.workId).filter((entry) => entry.title === "1단계 결과" || entry.title === "1단계 결과(사람)");
    expect(results.map((entry) => entry.title)).toEqual(["1단계 결과(사람)"]);
    expect(step(t, run.id, 1)).toMatchObject({ state: "verified", by: "person" });
  });

  it("the take-over and the member's done at the same moment: one wins, the other is refused or set aside — never two results", async () => {
    for (const order of ["done-first", "take-first"] as const) {
      const t = kit();
      const { run, member, cwd } = await startedRun(t, TWO_WORK);
      const first = member("자료 점검");
      write(cwd, "인계/1-자료 점검.md", "팀원의 대조표");
      const done = () => t.runs.done(first, { summary: "다 했습니다", outputs: [], handover: "인계/1-자료 점검.md" }).then(() => "accepted", (error: Error) => error.message);
      const take = () => t.runs.takeOver(run.id, step(t, run.id, 1).id).then(() => "taken");
      const [a, b] = order === "done-first" ? await Promise.all([done(), take()]) : (await Promise.all([take(), done()])).reverse();
      expect(b).toBe("taken");
      expect(a === "accepted" || a === TAKEN_LINE).toBe(true);
      await t.end(first, t.sent[0]!.commandId);
      expect(step(t, run.id, 1).state).toBe("taken_over");
      await t.runs.handIn(run.id, step(t, run.id, 1).id, {});
      await t.settle();
      expect(journal(t, run.workId).filter((entry) => entry.title === "1단계 결과" || entry.title === "1단계 결과(사람)")).toHaveLength(1);
    }
  });
});

describe("B2 인계 문서를 고치고 잇기 (HC-03)", () => {
  it("corrected before the next step starts: a new revision, and the next step's request names it", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    const first = member("자료 점검"), second = member("초안");
    await t.runs.pause(run.id, "pc");
    await memberDone(t, first, cwd);
    expect(step(t, run.id, 1).state).toBe("turn_done");
    const opened = await t.runs.openHandover(run.id, step(t, run.id, 1).id);
    expect(opened).toMatchObject({ path: "인계/1-자료 점검.md", revision: 1, current: 1, by: "member", next: { seq: 2, started: false } });
    const abs = resolve(cwd, "인계/1-자료 점검.md");
    const saved = t.docs.save(abs, "대조표 — 사람이 2항을 고침");
    expect(saved).toBe(2);
    expect(t.runs.handoverOf(opened.artifactId!)).toMatchObject([{ stepId: opened.stepId, revision: 1, current: 2 }]);
    // Bound to the revision the person saw.
    expect(await refusal(() => t.runs.editHandover(run.id, opened.stepId, { revision: 1 }))).toEqual({ status: 409, message: CARD_CHANGED });
    await t.runs.editHandover(run.id, opened.stepId, { revision: 2, why: "2항의 단위가 틀렸다" });
    expect(journal(t, run.workId).at(-1)).toMatchObject({ title: "1단계 · 인계 문서 고침", decision: "사람이 고침(1판 → 2판) — 왜: 2항의 단위가 틀렸다 · PC에서 정함" });
    expect(sentTo(t, second)).toHaveLength(0);
    await t.runs.resumeRun(run.id, "pc");
    await t.settle();
    const request = sentTo(t, second).at(-1)!.text;
    expect(request).toContain("인계/1-자료 점검.md (2판 — 사람이 고친 판, 1판에서)");
    expect(request).toContain(sha256Of("대조표 — 사람이 2항을 고침").slice(0, 12));
    expect(step(t, run.id, 1).handoverEdits).toMatchObject([{ from: 1, to: 2, why: "2항의 단위가 틀렸다", place: "pc" }]);
  });

  it("the next step already started with the old revision: one choice — 그대로 두기 sends nothing; 고친 판으로 이 단계 다시 interrupts it and sends it again naming the new revision", async () => {
    for (const choice of ["keep", "again"] as const) {
      const t = kit();
      const { run, member, cwd } = await startedRun(t, TWO_WORK);
      const first = member("자료 점검"), second = member("초안");
      await memberDone(t, first, cwd);
      expect(step(t, run.id, 2).state).toBe("running");
      const opened = await t.runs.openHandover(run.id, step(t, run.id, 1).id);
      const revision = t.docs.save(resolve(cwd, opened.path), "대조표 — 고친 판");
      const sent = sentTo(t, second).length;
      const view = await t.runs.editHandover(run.id, opened.stepId, { revision });
      expect(sentTo(t, second).length).toBe(sent);
      expect(step(t, run.id, 2).handoverStale).toMatchObject({ fromSeq: 1, from: 1, to: 2 });
      expect(view.hands!.find((entry) => entry.stepId === step(t, run.id, 2).id)!.actions).toEqual(expect.arrayContaining(["handover_again", "handover_keep"]));
      expect(journal(t, run.workId).at(-1)!.next).toContain("이미 앞 판으로 시작했습니다");
      await t.runs.handoverChoice(run.id, step(t, run.id, 2).id, { choice });
      await t.settle();
      if (choice === "keep") {
        expect(sentTo(t, second).length).toBe(sent);
        expect(step(t, run.id, 2)).toMatchObject({ state: "running", attempt: 1, handoverStale: null });
        expect(journal(t, run.workId).at(-1)!.decision).toBe("앞 판으로 한 그대로 둠(사람) · PC에서 정함");
      } else {
        expect(t.interrupts).toEqual([second]);
        expect(sentTo(t, second).length).toBe(sent + 1);
        expect(sentTo(t, second).at(-1)!.text).toContain("(2판 — 사람이 고친 판, 1판에서)");
        expect(step(t, run.id, 2)).toMatchObject({ state: "running", attempt: 2, handoverStale: null });
        expect(step(t, run.id, 2).attempts).toMatchObject([{ attempt: 1, ended: "replaced" }]);
        expect(journal(t, run.workId).at(-1)!.decision).toBe("고친 판(2판)으로 이 단계 다시(사람) · PC에서 정함");
      }
      expect(await refusal(() => t.runs.handoverChoice(run.id, step(t, run.id, 2).id, { choice: "keep" }))).toMatchObject({ status: 409 });
    }
  });

  it("from the messenger: the whole corrected file, bound to the revision the notice showed", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    await t.runs.pause(run.id, "pc");
    await memberDone(t, member("자료 점검"), cwd);
    const opened = await t.runs.openHandover(run.id, step(t, run.id, 1).id);
    expect(await refusal(() => t.runs.editHandoverWith(run.id, opened.stepId, { data: Buffer.from("고친 것"), shown: 7 }, "telegram"))).toEqual({ status: 409, message: CARD_CHANGED });
    await t.runs.editHandoverWith(run.id, opened.stepId, { data: Buffer.from("대조표 — 휴대폰에서 고침"), shown: 1 }, "telegram");
    expect(readFileSync(resolve(cwd, opened.path), "utf8")).toBe("대조표 — 휴대폰에서 고침");
    expect(journal(t, run.workId).at(-1)!.decision).toBe("사람이 고침(1판 → 2판) · 텔레그램에서 정함");
  });
});

describe("B4 내 말을 붙여 한 단계만 다시", () => {
  it("the same step again with the person's sentence framed as the person's instruction; the old turn interrupted; the previous attempt restorable", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    const first = member("자료 점검");
    await t.runs.pause(run.id, "pc");
    await memberDone(t, first, cwd, "대조표 1판 — 표로");
    await t.runs.resumeRun(run.id, "pc");
    await t.settle();
    // Step 2 has started; again on step 1 sets it back (its result kept) and sends step 1 again.
    expect(step(t, run.id, 2).state).toBe("running");
    const view = await t.runs.again(run.id, step(t, run.id, 1).id, { note: "표 대신 항목별 목록으로 써 주세요", why: "받는 사람이 표를 못 읽는다" });
    await t.settle();
    expect(t.interrupts).toEqual([member("초안")]);
    const redo = step(t, run.id, 1);
    expect(redo).toMatchObject({ state: "running", attempt: 2, personNote: { text: "표 대신 항목별 목록으로 써 주세요", place: "pc" } });
    expect(step(t, run.id, 2)).toMatchObject({ state: "pending", attempt: 2 });
    const request = sentTo(t, first).at(-1)!.text;
    expect(request).toContain("사람의 지시(이번 시도에 사람이 붙인 말): 표 대신 항목별 목록으로 써 주세요");
    expect(request.indexOf("사람의 지시")).toBeLessThan(request.indexOf("<<<자료 시작") === -1 ? Infinity : request.indexOf("<<<자료 시작"));
    expect(journal(t, run.workId).find((entry) => entry.title === "1단계 · 사람의 말로 다시")).toMatchObject({ decision: "이 단계 다시(사람): 표 대신 항목별 목록으로 써 주세요 — 왜: 받는 사람이 표를 못 읽는다 · PC에서 정함" });
    expect(journal(t, run.workId).find((entry) => entry.title === "1단계 · 사람의 말로 다시")!.checked).toContain("뒤 단계(2단계)는 다시 차례를 기다립니다");
    expect(view.hands!.find((entry) => entry.stepId === redo.id)!.attempts.map((entry) => entry.attempt)).toEqual([1]);
    // Attempt 2 writes a different hand-over; the person restores attempt 1 — its bytes come back, attempt 2 is kept.
    write(cwd, "인계/1-자료 점검.md", "대조표 2판 — 목록");
    await t.runs.done(first, { summary: "목록으로 바꿨습니다", outputs: [], handover: "인계/1-자료 점검.md" });
    await t.end(first, sentTo(t, first).at(-1)!.commandId);
    await t.runs.pause(run.id, "pc");
    expect(step(t, run.id, 1).state).toBe("verified");
    await t.runs.restore(run.id, step(t, run.id, 1).id, { attempt: 1, why: "목록이 더 길다" });
    expect(readFileSync(join(cwd, "인계/1-자료 점검.md"), "utf8")).toBe("대조표 1판 — 표로");
    const restored = step(t, run.id, 1);
    expect(restored).toMatchObject({ state: "turn_done", attempt: 3, summary: "세 항목을 대조했습니다" });
    expect(restored.attempts!.map((entry) => entry.attempt)).toEqual([1, 2]);
    expect(journal(t, run.workId).at(-1)).toMatchObject({ title: "1단계 · 이전 결과로 되돌림", decision: "시도 1의 결과로 되돌림(사람) — 왜: 목록이 더 길다 · PC에서 정함" });
  });

  it("refused: without a sentence; on a paused run; when a later work step already finished (its result is kept)", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    expect(await refusal(() => t.runs.again(run.id, step(t, run.id, 1).id, { note: "  " }))).toMatchObject({ status: 400 });
    await t.runs.pause(run.id, "pc");
    expect(await refusal(() => t.runs.again(run.id, step(t, run.id, 1).id, { note: "다시" }))).toMatchObject({ status: 409 });
    await t.runs.resumeRun(run.id, "pc");
    await memberDone(t, member("자료 점검"), cwd);
    write(cwd, "인계/2-초안.md", "초안");
    await t.runs.done(member("초안"), { summary: "초안", outputs: [], handover: "인계/2-초안.md" });
    await t.end(member("초안"), sentTo(t, member("초안")).at(-1)!.commandId);
    expect(step(t, run.id, 2).state).toBe("verified");
    expect(await refusal(() => t.runs.again(run.id, step(t, run.id, 1).id, { note: "다시" }))).toMatchObject({ status: 409, message: expect.stringContaining("끝난 단계의 결과는 지키므로") });
  });
});

describe("B4 past the grant's budget", () => {
  it("the person's own 「이 단계 다시」 goes once past a used-up budget as the person's decision (no second press); the journal says so", async () => {
    const t = kit();
    const { run, member, team } = await startedRun(t, TWO_WORK);
    // The team runs under a grant (the stand-in rig made none): the budget is asked only then.
    t.store.bots.provisions.saveTeam({ ...t.store.bots.provisions.team(team.id)!, grantId: "g-budget" });
    t.runs.hooks.budgetRefusal = () => "단계 수(2개)를 다 썼습니다.";
    const sent = sentTo(t, member("자료 점검")).length;
    await t.runs.again(run.id, step(t, run.id, 1).id, { note: "최신 회신만 쓰세요" });
    await t.settle();
    expect(sentTo(t, member("자료 점검")).length).toBe(sent + 1);
    expect(journal(t, run.workId).at(-1)!.checked).toContain("허락 범위의 한도(「단계 수(2개)를 다 썼습니다.」)를 넘겨 사람의 결정으로 한 번 보냈습니다(허락 범위는 그대로)");
  });
});

describe("the ledger's reserved units (51e: took_over · edited) and the reasons (E3)", () => {
  it("counts one take-over and each correction (hand-over, again, restore) — the hand-in, giving back and the B2 choice add nothing", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, TWO_WORK);
    await t.runs.takeOver(run.id, step(t, run.id, 1).id, { why: "내가 안다" });
    await t.runs.handIn(run.id, step(t, run.id, 1).id, { text: "대조표 — 사람" });
    await t.settle();
    const opened = await t.runs.openHandover(run.id, step(t, run.id, 1).id);
    const revision = t.docs.save(resolve(cwd, opened.path), "대조표 — 사람이 다시 고침");
    await t.runs.editHandover(run.id, opened.stepId, { revision, why: "숫자 오타" });
    await t.runs.handoverChoice(run.id, step(t, run.id, 2).id, { choice: "again" });
    await t.runs.again(run.id, step(t, run.id, 2).id, { note: "더 짧게" }, "slack");
    await t.settle();
    const items = handsLedger(t.runs.run(run.id));
    expect(items.map((item) => [item.unit, item.stepSeq, item.place])).toEqual([["took_over", 1, "pc"], ["edited", 1, "pc"], ["edited", 2, "slack"]]);
    expect(items[1]!.label).toBe("1단계 인계 문서를 고침(1판 → 2판)");
    expect(t.runs.reasons(run.id).map((reason) => [reason.kind, reason.why, reason.condition])).toEqual([["took_over", "내가 안다", "빈 데서 시작"], ["handover_edited", "숫자 오타", "인계 문서 1판 → 2판"]]);
    void member;
  });
});
