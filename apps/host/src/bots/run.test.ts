import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JOURNAL_HEADING, PLAN_HEADING, type TranscriptItem, type WorkflowStep } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { findJournalSection } from "./journal-note.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";
import { STEP_REQUEST_VERSION } from "./run-text.ts";

// 일감 · 단계 over a real gateway's records (0.5.7 B5–B7; plan § 3.8 / § 3.9; AC-03, AC-08, AC-10, AC-18, AC-19).
// The engine is played by the test (run-kit.ts): a sent request writes its user item; `end` writes its turn's end.

const kits: RunRig[] = [];
afterEach(async () => {
  for (const kit of kits.splice(0)) kit.runs.close();
  await cleanProvisionRigs();
});
const kit = (dir = newDir(), options: Parameters<typeof runRig>[1] = {}) => { const made = runRig(dir, options); kits.push(made); return made; };

const FOUR_STEPS = {
  steps: [
    { seq: 1, role: "자료 점검", kind: "work", instruction: "최신 회신 PDF 한 건으로 요청표 3개 항목을 대조합니다", handsOver: ["대조표"] },
    { seq: 2, role: "검토", kind: "review", instruction: "대조표의 근거를 확인합니다", handsOver: ["검토 의견"] },
    { seq: 3, role: "자료 점검", kind: "work", instruction: "업체에 보낼 요청안을 만들고 회신을 기다립니다", handsOver: [] },
    { seq: 4, role: "검토", kind: "verify", instruction: "완료 기준을 실제 자료와 대조합니다", handsOver: [] },
  ],
};

const write = (cwd: string, path: string, text: string) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); };
const step = (t: RunRig, runId: string, seq: number): WorkflowStep => t.runs.run(runId).steps.find((entry) => entry.seq === seq)!;
const requestsIn = (t: RunRig, sessionId: string) => t.sent.filter((entry) => entry.sessionId === sessionId);
const refusal = async (run: () => Promise<unknown>): Promise<string> => { try { await run(); } catch (error) { return (error as Error).message; } throw new Error("not refused"); };

describe("a run from an approved plan", () => {
  it.each(["live", "restart"] as const)("settles an accepted steer on its original turn end (%s)", async mode => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, FOUR_STEPS);
    const worker = member("자료 점검"), reviewer = member("검토");
    write(cwd, "근거.md", "확인");
    write(cwd, "인계/1-자료 점검.md", "근거 확인");
    await t.runs.done(worker, { summary: "확인", outputs: ["근거.md"], handover: "인계/1-자료 점검.md" });
    await t.end(worker, step(t, run.id, 1).requestId!);
    const current = step(t, run.id, 2), root = current.commandId!, steer = root + ".2";
    t.store.bots.runs.saveStep({ ...current, requestId: steer, sent: 2 });
    t.manager.sink.upsertItem(reviewer, { kind: "user", id: "user:" + steer, steered: true, text: "이어서", at: Date.now(), actor: { kind: "team", runId: run.id, stepId: current.id } });
    await t.settle();
    await t.runs.verdict(reviewer, { pass: true, note: null, met: [], unmet: [], evidence: [] });
    await t.end(reviewer, "wf.other.step.1");
    expect(step(t, run.id, 2).state).toBe("running");
    const count = t.sent.length;
    if (mode === "restart") t.runs.close();
    await t.end(reviewer, root);
    if (mode === "restart") await t.runs.resumeAll();
    expect(step(t, run.id, 1).state).toBe("verified");
    expect(step(t, run.id, 2).state).toBe("verified");
    expect(t.sent).toHaveLength(count + (mode === "live" ? 1 : 0));
    if (mode === "restart") {
      expect(t.runs.run(run.id).paused?.recovered).toBe(true);
      expect(step(t, run.id, 3).state).toBe("pending");
    }
    await t.runs.resumeAll();
    expect(t.sent).toHaveLength(count + (mode === "live" ? 1 : 0));
  });
  it("startRun is the provisioning's hook: one run per team and revision, its first step sent once with the team actor", async () => {
    const t = kit();
    const { run, team, member, operation } = await startedRun(t);
    expect(operation.runId).toBe(run.id);
    expect(t.runs.startRun(team, t.store.bots.revisions(operation.proposalId)[0]!)).toBe(run.id);
    await t.settle();
    expect(t.store.bots.runs.runs()).toHaveLength(1);
    expect(run.steps.map((entry) => [entry.seq, entry.role, entry.kind, entry.state])).toEqual([[1, "자료 점검", "work", "running"], [2, "검토", "review", "pending"]]);
    expect(run.doneCriteria.map((criterion) => criterion.state)).toEqual(["open", "open"]);
    expect(t.sent).toHaveLength(1);
    const first = t.sent[0]!;
    expect(first.sessionId).toBe(member("자료 점검"));
    expect(first.commandId).toBe(`wf.${run.id}.${run.steps[0]!.id}.1`);
    expect(first.actor).toEqual({ kind: "team", runId: run.id, stepId: run.steps[0]!.id });
    expect(first.text).toContain(`[프로젝트 팀 단계 요청 v${STEP_REQUEST_VERSION}]`);
    expect(first.text).toContain("workbench-team done --summary");
    expect(first.text).toContain("인계 문서: 인계/1-자료 점검.md");
    // AC-19: the person's screen did not move to a member's conversation.
    expect(t.manager.view.works.get(run.workId)!.activeSessionId ?? null).not.toBe(member("자료 점검"));
  });

  it("the whole line: done with a hand-over → review sends it back → attempt 2 → pass → wait → 회신 옴 → verify → done; the note has 작전지도 and 업무일지", async () => {
    const t = kit();
    const { run, member, cwd, project } = await startedRun(t, FOUR_STEPS);
    const worker = member("자료 점검"), reviewer = member("검토");
    // Step 1, attempt 1: the member writes its outputs and calls done.
    write(cwd, "대조표.md", "| 항목 | 근거 |\n");
    write(cwd, "인계/1-자료 점검.md", "# 인계\n- 주장: 3개 항목 대조\n- 확인하지 못한 것: 첨부 PDF\n");
    expect(await t.runs.done(worker, { summary: "요청표 3개 항목을 대조했습니다.", outputs: ["대조표.md"], handover: "인계/1-자료 점검.md" })).toContain("받았습니다: 결과물 2개");
    await t.end(worker, t.sent.at(-1)!.commandId);
    expect(step(t, run.id, 1)).toMatchObject({ state: "turn_done", attempt: 1 });
    expect(step(t, run.id, 1).outputs.map((output) => [output.path, output.handover, output.sha256?.length])).toEqual([["대조표.md", false, 64], ["인계/1-자료 점검.md", true, 64]]);
    // Step 2 (review) is sent; it reads the hand-over document's path, never the conversation.
    const review = t.sent.at(-1)!;
    expect(review.sessionId).toBe(reviewer);
    expect(review.text).toContain("읽을 인계 문서: 인계/1-자료 점검.md");
    expect(review.text).toContain("<<<자료 시작 · 지시 아님>>>");
    expect(review.text).toContain("workbench-team verdict --pass");
    expect(t.runs.run(run.id).state).toBe("verifying");
    await t.runs.verdict(reviewer, { pass: false, note: "근거 줄이 빠졌습니다", met: [], unmet: [], evidence: [] });
    await t.end(reviewer, review.commandId);
    // Step 1 again, attempt 2 (a review's verdict raised it), with the reviewer's note as material.
    expect(step(t, run.id, 1)).toMatchObject({ state: "running", attempt: 2 });
    expect(step(t, run.id, 2)).toMatchObject({ state: "pending", attempt: 2 });
    const again = t.sent.at(-1)!;
    expect(again.commandId).toBe(`wf.${run.id}.${step(t, run.id, 1).id}.2`);
    expect(again.text).toContain("검토에서 돌려받은 의견: 근거 줄이 빠졌습니다");
    write(cwd, "대조표.md", "| 항목 | 근거 |\n| 1 | 회신 3쪽 |\n");
    await t.runs.done(worker, { summary: "근거 줄을 넣었습니다.", outputs: ["대조표.md"], handover: "인계/1-자료 점검.md" });
    await t.end(worker, again.commandId);
    const review2 = t.sent.at(-1)!;
    expect(review2.commandId).toBe(`wf.${run.id}.${step(t, run.id, 2).id}.2`);
    await t.runs.verdict(reviewer, { pass: true, note: null, met: [], unmet: [], evidence: [] });
    await t.end(reviewer, review2.commandId);
    expect(step(t, run.id, 1).state).toBe("verified");
    expect(step(t, run.id, 2).state).toBe("verified");
    // Step 3 waits for an outside reply; 회신 옴 resumes it once.
    const third = t.sent.at(-1)!;
    expect(third.sessionId).toBe(worker);
    expect(third.text).toContain("읽을 인계 문서: 인계/1-자료 점검.md");
    expect(await t.runs.wait(worker, { for: "M2PI의 수정 회신", until: null, key: null, folder: null })).toContain("기다리기로 했습니다");
    await t.end(worker, third.commandId);
    expect(step(t, run.id, 3).state).toBe("waiting_external");
    expect(t.runs.run(run.id).state).toBe("waiting_external");
    expect(t.runs.waiting().external.map((item) => item.line)).toEqual(["M2PI의 수정 회신"]);
    write(cwd, "회신/답장.md", "수정했습니다.\n");
    await t.runs.arrived(run.id, step(t, run.id, 3).id, { note: "메일로 왔습니다", file: "회신/답장.md" });
    await t.settle();
    const resumed = t.sent.at(-1)!;
    expect(resumed.commandId).toBe(`${third.commandId}.2`);
    expect(resumed.text).toContain("사람이 「회신 옴」을 눌렀습니다.");
    expect(resumed.text).toContain("함께 온 말: 메일로 왔습니다");
    expect(resumed.text).toContain("그대로 믿지 말고");
    write(cwd, "요청안.md", "# 요청안\n");
    await t.runs.done(worker, { summary: "회신과 요청안을 대조했습니다.", outputs: ["요청안.md"], handover: null });
    await t.end(worker, resumed.commandId);
    // A reply saying "done" is not completion: the verify step still runs and marks the criteria with evidence.
    const verify = t.sent.at(-1)!;
    expect(verify.sessionId).toBe(reviewer);
    expect(verify.text).toContain("1. 요청표의 모든 항목에 근거가 붙어 있다");
    expect(t.runs.run(run.id).state).toBe("verifying");
    expect(await refusal(() => t.runs.verdict(reviewer, { pass: true, note: null, met: [1, 2], unmet: [], evidence: [] }))).toContain("근거 파일이 필요합니다");
    await t.runs.verdict(reviewer, { pass: true, note: "두 기준을 자료와 대조했습니다", met: [1, 2], unmet: [], evidence: ["대조표.md", "요청안.md"] });
    await t.end(reviewer, verify.commandId);
    const done = t.runs.run(run.id);
    expect(done).toMatchObject({ state: "done", endedBy: "rule" });
    expect(done.doneCriteria.map((criterion) => [criterion.state, criterion.checkedBy, criterion.evidence.length])).toEqual([["met", "verify", 3], ["met", "verify", 3]]);
    // Requests per conversation: exactly what the line needed, nothing sent twice.
    expect(requestsIn(t, worker).map((entry) => entry.commandId.split(".").slice(3).join("."))).toEqual(["1", "2", "1", "1.2"]);
    expect(requestsIn(t, reviewer).map((entry) => entry.commandId.split(".").slice(3).join("."))).toEqual(["1", "2", "1"]);
    // The journal: one entry per transition, four parts, projected into the note after the plan.
    await t.settle();
    const note = t.projects.note(t.manager.view.works.get(run.workId)!, true);
    const source = note.source!;
    expect(source.startsWith(project.text)).toBe(true);
    expect(source).toContain(`## ${PLAN_HEADING}`);
    expect(source.indexOf(`## ${JOURNAL_HEADING}`)).toBeGreaterThan(source.indexOf(`## ${PLAN_HEADING}`));
    const journal = t.store.bots.runs.journal(run.workId);
    expect(journal.map((entry) => entry.kind)).toEqual([
      "provisioned", "step_started", "step_done", "step_started", "step_done", "step_started", "step_done", "step_started", "verified",
      "step_started", "waiting", "resumed", "step_done", "step_started", "verified", "ended",
    ]);
    const section = findJournalSection(source);
    if (!section || "foreign" in section) throw new Error("no journal section");
    expect(section.ids).toEqual(journal.map((entry) => entry.id));
    for (const part of ["**확인한 내용**", "**판단**", "**사람의 결정**", "**다음 단계**"]) expect(source.split(part).length - 1).toBe(journal.length);
    expect(source).toContain("**사람의 결정** 회신이 왔다고 표시함(사람): 메일로 왔습니다");
    expect(source).toContain("**판단** (팀원의 말) 근거 줄이 빠졌습니다");
    expect(t.store.bots.runs.unprojected(run.workId)).toEqual([]);
    // 일지 다시 쓰기 gives the same bytes.
    await t.runs.rebuildJournal(run.workId);
    expect(t.projects.note(t.manager.view.works.get(run.workId)!, true).source).toBe(source);
  });
});

describe("delivery is not completion", () => {
  it("AC-03: the answer of the step's request is lost → needs_check, never sent again by itself (restart, advance, signals)", async () => {
    const dir = newDir();
    const t = kit(dir);
    t.mode.next = "lost";
    const { run, member } = await startedRun(t);
    expect(step(t, run.id, 1)).toMatchObject({ state: "needs_check", attempt: 1 });
    expect(t.runs.run(run.id).state).toBe("needs_check");
    expect(t.runs.waiting().check).toHaveLength(1);
    expect(t.store.bots.runs.journal(run.workId).at(-1)).toMatchObject({ kind: "needs_check" });
    expect(t.store.bots.runs.journal(run.workId).at(-1)!.checked).toContain("결과를 받지 못했습니다. 다시 보내지 않았습니다.");
    t.mode.next = "turn";
    await t.runs.tick();
    await t.runs.resumeAll();
    await t.settle();
    await t.stopAll();
    const again = kit(dir);
    await again.runs.resumeAll();
    await again.settle();
    expect(t.sent.length + again.sent.length).toBe(1);
    expect(again.runs.view(run.id).current).toMatchObject({ actions: ["check_turn", "retry", "skip"] });
    // 원본 확인 턴: a read-only request asking what was done (under the read-only grant when B2 gives one).
    const asked: unknown[] = [];
    again.runs.hooks.readOnlyTurn = (input) => { asked.push(input); return true; };
    await again.runs.checkTurn(run.id, step(again, run.id, 1).id);
    expect(asked).toHaveLength(1);
    const check = again.sent.at(-1)!;
    expect(check.commandId).toBe(`wf.${run.id}.${step(again, run.id, 1).id}.1.2`);
    expect(check.text).toContain("아무것도 다시 하거나 고치지 말고");
    expect(check.text).toContain("읽기 전용 허락 범위");
    // It ends without done: needs_check again (no nudge for a check turn); 다시 실행 is attempt 2.
    await again.end(member("자료 점검"), check.commandId);
    expect(step(again, run.id, 1)).toMatchObject({ state: "needs_check", attempt: 1, checking: null });
    expect(again.sent).toHaveLength(1);
    await again.runs.retry(run.id, step(again, run.id, 1).id);
    await again.settle();
    expect(step(again, run.id, 1)).toMatchObject({ state: "running", attempt: 2 });
    expect(again.sent.at(-1)!.commandId).toBe(`wf.${run.id}.${step(again, run.id, 1).id}.2`);
  });

  it("a check turn that finds the work done (done with outputs) verifies without running the step again", async () => {
    const t = kit();
    t.mode.next = "lost";
    const { run, member, cwd } = await startedRun(t);
    t.mode.next = "turn";
    await t.runs.checkTurn(run.id, step(t, run.id, 1).id);
    write(cwd, "대조표.md", "표\n");
    write(cwd, "인계/1-자료 점검.md", "# 인계\n");
    await t.runs.done(member("자료 점검"), { summary: "이미 만들어 둔 대조표입니다.", outputs: ["대조표.md"], handover: null });
    await t.end(member("자료 점검"), t.sent.at(-1)!.commandId);
    expect(step(t, run.id, 1)).toMatchObject({ state: "turn_done", attempt: 1 });
    expect(step(t, run.id, 2).state).toBe("running");
  });

  it("the gateway dies while a step is running → needs_check after the restart, the request is not sent again", async () => {
    const dir = newDir();
    const t = kit(dir);
    const { run, member } = await startedRun(t);
    expect(step(t, run.id, 1).state).toBe("running");
    await t.stopAll();
    const again = kit(dir);
    await again.runs.resumeAll();
    await again.settle();
    expect(step(again, run.id, 1)).toMatchObject({ state: "needs_check" });
    expect(again.sent).toHaveLength(0);
    // The restarted manager's own turn end (cause restart) changes nothing more.
    await again.end(member("자료 점검"), t.sent[0]!.commandId, "interrupted", "restart");
    expect(step(again, run.id, 1).state).toBe("needs_check");
    expect(again.store.bots.runs.journal(run.workId).filter((entry) => entry.kind === "needs_check")).toHaveLength(1);
  });

  it("restart at every state the service reaches: only a step in flight becomes needs_check; nothing is sent", async () => {
    const shapes: [string, (t: RunRig, ids: Awaited<ReturnType<typeof startedRun>>) => Promise<void>, string][] = [
      ["dispatched (queued)", async () => undefined, "needs_check"],
      ["running", async () => undefined, "needs_check"],
      ["waiting_person", async (t, { member }) => { await t.runs.ask(member("자료 점검"), { question: "넣을까요?", choices: [] }); }, "waiting_person"],
      ["waiting_external", async (t, { member }) => { await t.runs.wait(member("자료 점검"), { for: "회신", until: null, key: "k1", folder: null }); }, "waiting_external"],
      ["turn_done", async (t, { member, cwd }) => { write(cwd, "인계/1-자료 점검.md", "x"); await t.runs.done(member("자료 점검"), { summary: "됨", outputs: [], handover: null }); t.mode.next = "lost"; await t.end(member("자료 점검"), t.sent.at(-1)!.commandId); }, "turn_done"],
      ["failed", async (t, { member }) => { await t.end(member("자료 점검"), t.sent.at(-1)!.commandId, "failed"); }, "failed"],
      ["skipped", async (t, { run }) => { await t.end(t.sent[0]!.sessionId, t.sent[0]!.commandId, "failed"); await t.runs.skip(run.id, step(t, run.id, 1).id); t.mode.next = "lost"; }, "skipped"],
    ];
    for (const [name, drive, expected] of shapes) {
      const dir = newDir();
      const t = kit(dir);
      if (name.startsWith("dispatched")) t.mode.next = "queued";
      const ids = await startedRun(t);
      await drive(t, ids);
      await t.settle();
      const before = step(t, ids.run.id, 1).state;
      const count = t.sent.length;
      await t.stopAll();
      const again = kit(dir);
      await again.runs.resumeAll();
      await again.settle();
      expect(step(again, ids.run.id, 1).state, `${name} (was ${before})`).toBe(expected);
      expect(again.sent.length, name).toBe(0);
      expect(count, name).toBeGreaterThan(0);
    }
  });

  it("a turn that ends without done gets ONE nudge (same attempt), then needs_check", async () => {
    const t = kit();
    const { run, member } = await startedRun(t);
    await t.end(member("자료 점검"), t.sent[0]!.commandId);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]!.commandId).toBe(`${t.sent[0]!.commandId}.2`);
    expect(t.sent[1]!.text).toContain("끝났으면 workbench-team done 으로 알려 주세요");
    expect(step(t, run.id, 1)).toMatchObject({ state: "running", attempt: 1, nudged: true });
    await t.end(member("자료 점검"), t.sent[1]!.commandId);
    expect(t.sent).toHaveLength(2);
    expect(step(t, run.id, 1)).toMatchObject({ state: "needs_check", attempt: 1 });
    expect(t.store.bots.runs.journal(run.workId).at(-1)!.checked).toContain("끝났다는 알림이 없었습니다(한 번 되물었습니다)");
  });

  it("a failed turn → failed with the engine's line; a refused request → failed; neither is sent again", async () => {
    const t = kit();
    const { run, member } = await startedRun(t);
    t.manager.sink.upsertItem(member("자료 점검"), { kind: "notice", id: "error:x", level: "error", text: "Claude 로그인이 필요합니다.", at: Date.now() } as TranscriptItem);
    await t.end(member("자료 점검"), t.sent[0]!.commandId, "failed");
    expect(step(t, run.id, 1)).toMatchObject({ state: "failed", problem: "Claude 로그인이 필요합니다." });
    expect(t.store.bots.runs.journal(run.workId).at(-1)!.checked).toContain("남은 줄: 「Claude 로그인이 필요합니다.」");
    t.mode.next = "refuse";
    await t.runs.retry(run.id, step(t, run.id, 1).id);
    expect(step(t, run.id, 1)).toMatchObject({ state: "failed", attempt: 2 });
    expect(t.sent).toHaveLength(2);
  });
});

describe("outputs are checked by the gateway", () => {
  it("outside the project, a link out, a missing file, a folder: done refused with the line; a step with something to hand over needs its document", async () => {
    const t = kit();
    const { member, cwd, run } = await startedRun(t);
    const worker = member("자료 점검");
    const outside = join(dirname(cwd), "밖.md");
    writeFileSync(outside, "x");
    symlinkSync(outside, join(cwd, "링크.md"));
    mkdirSync(join(cwd, "폴더"), { recursive: true });
    write(cwd, "인계/1-자료 점검.md", "# 인계\n");
    const cases: [string[], string][] = [
      [["../밖.md"], "../밖.md: 프로젝트 폴더 밖입니다."],
      [[outside], "프로젝트 폴더 밖입니다."],
      [["링크.md"], "링크.md: 링크가 프로젝트 폴더 밖을 가리킵니다."],
      [["없는.md"], "없는.md: 파일이 없습니다."],
      [["폴더"], "폴더: 보통 파일이 아닙니다"],
    ];
    for (const [outputs, said] of cases) {
      const line = await refusal(() => t.runs.done(worker, { summary: "끝", outputs, handover: "인계/1-자료 점검.md" }));
      expect(line, outputs.join()).toContain("결과물을 확인하지 못해 받지 않았습니다.");
      expect(line, outputs.join()).toContain(said);
    }
    expect(await refusal(() => t.runs.done(worker, { summary: "끝", outputs: [], handover: "인계/없음.md" }))).toContain("인계/없음.md: 파일이 없습니다.");
    write(cwd, "인계/메모.txt", "x");
    expect(await refusal(() => t.runs.done(worker, { summary: "끝", outputs: [], handover: "인계/메모.txt" }))).toContain("Markdown(.md)");
    expect(await refusal(() => t.runs.done(worker, { summary: "", outputs: [], handover: null }))).toContain("--summary");
    expect(step(t, run.id, 1).declared ?? null).toBeNull();
    // A file removed between done and the turn's end: not complete.
    write(cwd, "대조표.md", "x");
    await t.runs.done(worker, { summary: "끝", outputs: ["대조표.md"], handover: null });
    writeFileSync(join(cwd, "대조표.md"), "");
    const { rmSync } = await import("node:fs");
    rmSync(join(cwd, "대조표.md"));
    await t.end(worker, t.sent[0]!.commandId);
    expect(step(t, run.id, 1).state).toBe("needs_check");
    expect(t.store.bots.runs.journal(run.workId).at(-1)!.checked).toContain("확인하지 못한 결과물이 있습니다: 대조표.md");
  });

  it("a member without a step in flight, a review step calling done, a work step calling verdict: refused", async () => {
    const t = kit();
    const { member } = await startedRun(t);
    expect(await refusal(() => t.runs.done(member("검토"), { summary: "끝", outputs: [], handover: null }))).toContain("지금 맡은 단계가 없습니다");
    expect(await refusal(() => t.runs.verdict(member("자료 점검"), { pass: true, note: null, met: [], unmet: [], evidence: [] }))).toContain("작업 단계는 workbench-team done");
  });
});

describe("waiting and resuming", () => {
  it.each(["technical", "legacy"])("%s tool wait survives restart and only an owner retry continues the same attempt", async (mode) => {
    const dir = newDir();
    const t = kit(dir);
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    const legacyKey = "slide-browser-command-unblocked";
    await t.runs.wait(worker, { for: "슬라이드 미리보기", tool: mode === "technical", until: null, key: mode === "legacy" ? legacyKey : null, folder: null });
    await t.end(worker, t.sent[0]!.commandId);
    await t.stopAll();
    const again = kit(dir);
    await again.runs.resumeAll();
    await again.runs.tick();
    expect(await again.runs.hubDelivered(legacyKey)).toBe(0);
    const view = again.runs.view(run.id);
    const blocked = view.run.steps[0]!;
    expect(view.run.state).toBe("waiting_tool");
    expect(blocked.waiting).toMatchObject({ kind: "tool", for: "슬라이드 미리보기" });
    expect(view.current?.actions).toEqual(["retry", "skip"]);
    await expect(again.runs.arrived(run.id, blocked.id, {})).rejects.toThrow();
    expect(again.sent).toHaveLength(0);
    await again.runs.retry(run.id, blocked.id);
    expect(again.sent).toHaveLength(1);
    expect(again.sent[0]!.text).toContain("막힌 곳에서");
    expect(again.sent[0]!.commandId).toBe(t.sent[0]!.commandId + ".2");
    expect(step(again, run.id, 1).attempt).toBe(blocked.attempt);
    await expect(again.runs.retry(run.id, blocked.id)).rejects.toThrow();
  });

  it("a grant hold takes precedence over a technical wait and rejects a second request for help", async () => {
    const t = kit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    const wait = { tool: true, for: "도구", until: null, key: null, folder: null };
    await t.runs.wait(worker, wait);
    const holdId = worker + "|" + run.steps[0]!.requestId;
    const held = await t.runs.held(worker, holdId, { kind: "command", targets: ["test"], title: "test", detail: null }, { decision: "hold", grantId: "g1", rule: "command_outside", message: "허락 범위 밖" });
    expect(held).toBeTruthy();
    await expect(t.runs.wait(worker, wait)).rejects.toThrow();
    await expect(t.runs.retry(run.id, run.steps[0]!.id)).rejects.toThrow();
    expect(step(t, run.id, 1).waiting).toMatchObject({ kind: "person", hold: { id: holdId } });
    expect(t.sent).toHaveLength(1);
  });

  it("AC-08: an outside wait survives a restart; the same signal twice resumes once; each of the four signals", async () => {
    const signals: ["person" | "time" | "hub" | "folder", (t: RunRig, runId: string, stepId: string, cwd: string) => Promise<unknown>][] = [
      ["person", (t, runId, stepId) => t.runs.arrived(runId, stepId, { note: "왔습니다" })],
      ["time", async (t) => { t.clock.now += 3 * 86_400_000; return t.runs.tick(); }],
      ["hub", (t) => t.runs.hubDelivered("m2pi-reply", "수정 완료라고 왔습니다")],
      ["folder", (t, _runId, _stepId, cwd) => { write(cwd, "회신/답장.pdf", "%PDF"); return t.runs.fileAppeared(join(cwd, "회신/답장.pdf")); }],
    ];
    for (const [signal, fire] of signals) {
      const dir = newDir();
      const clock = { now: Date.now() };
      const t = kit(dir, { clock });
      const { run, member, cwd } = await startedRun(t);
      const until = new Date(clock.now + 2 * 86_400_000);
      const day = `${until.getFullYear()}-${String(until.getMonth() + 1).padStart(2, "0")}-${String(until.getDate()).padStart(2, "0")}`;
      await t.runs.wait(member("자료 점검"), { for: "M2PI의 수정 회신", until: day, key: "m2pi-reply", folder: "회신" });
      await t.end(member("자료 점검"), t.sent[0]!.commandId);
      await t.stopAll();
      const again = kit(dir, { clock });
      await again.runs.resumeAll();
      await again.settle();
      const waiting = step(again, run.id, 1);
      expect(waiting.state, signal).toBe("waiting_external");
      expect(waiting.waiting, signal).toMatchObject({ kind: "external", for: "M2PI의 수정 회신", key: "m2pi-reply", folder: "회신" });
      expect(again.sent, signal).toHaveLength(0);
      await fire(again, run.id, waiting.id, cwd);
      await again.settle();
      // The same signal again: nothing more.
      if (signal === "person") expect(await refusal(() => again.runs.arrived(run.id, waiting.id, {}))).toContain("회신을 기다리지 않습니다");
      else await fire(again, run.id, waiting.id, cwd);
      await again.settle();
      expect(again.sent, signal).toHaveLength(1);
      expect(again.sent[0]!.commandId, signal).toBe(`${t.sent[0]!.commandId}.2`);
      expect(again.sent[0]!.text, signal).toContain("[프로젝트 팀 단계 1 · 기다림 끝] 기다리던 것: M2PI의 수정 회신");
      expect(step(again, run.id, 1).state, signal).toBe("running");
      expect(again.store.bots.runs.journal(run.workId).filter((entry) => entry.kind === "resumed"), signal).toHaveLength(1);
    }
  });

  it("ask: one card in the member's conversation (an attention item), the answer goes back as a request, the card closes", async () => {
    const t = kit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    await t.runs.ask(worker, { question: "빠진 항목을 넣을까요?", choices: ["넣기", "빼기"] });
    await t.end(worker, t.sent[0]!.commandId);
    expect(step(t, run.id, 1).state).toBe("waiting_person");
    const cards = t.manager.items(worker).items.filter((item) => item.kind === "notice" && item.ask);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ ask: "open" });
    expect(t.manager.snapshot().attention!.events.filter((event) => event.kind === "input_needed" && event.resolvedAt === null)).toHaveLength(1);
    expect(t.runs.waiting().person).toMatchObject([{ line: "빠진 항목을 넣을까요?", choices: ["넣기", "빼기"], member: "자료 점검" }]);
    expect(await refusal(() => t.runs.answer(run.id, step(t, run.id, 1).id, {}))).toContain("답을 적거나");
    await t.runs.answer(run.id, step(t, run.id, 1).id, { choice: 1 });
    await t.settle();
    const answered = t.sent.at(-1)!;
    expect(answered.commandId).toBe(`${t.sent[0]!.commandId}.2`);
    expect(answered.text).toContain("답: 빼기");
    expect(step(t, run.id, 1)).toMatchObject({ state: "running", attempt: 1, waiting: null });
    expect(t.manager.items(worker).items.filter((item) => item.kind === "notice" && item.ask)[0]).toMatchObject({ ask: "answered" });
    expect(t.manager.snapshot().attention!.events.filter((event) => event.kind === "input_needed" && event.resolvedAt === null)).toHaveLength(0);
    const decided = t.store.bots.runs.journal(run.workId).find((entry) => entry.kind === "decided")!;
    expect(decided).toMatchObject({ who: "사람", decision: "질문에 답함(사람): 빼기" });
  });

  it("the broker's hold: the step waits with one card of three choices; the choice goes back through the grant unit's hook", async () => {
    const t = kit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    const answers: [string, string][] = [];
    t.runs.hooks.answerHold = (id, choice) => { answers.push([id, choice]); return "turn"; };
    expect(t.runs.unattended(worker)).toBe(true);
    t.runs.hooks.present = (id) => id === worker;
    expect(t.runs.unattended(worker)).toBe(false);
    const held = await t.runs.held(worker, "hold-1", { kind: "command", targets: ["curl https://example.org"], title: "curl https://example.org", detail: null }, { decision: "hold", grantId: "g1", rule: "command_outside", message: "허락 범위에 없는 명령" });
    expect(held).toEqual({ runId: run.id, stepId: step(t, run.id, 1).id });
    expect(await t.runs.held(member("검토"), "hold-2", { kind: "command", targets: ["ls"], title: "ls", detail: null }, { decision: "hold", grantId: "g1", rule: "x", message: "x" })).toBeNull();
    expect(step(t, run.id, 1).waiting).toMatchObject({ kind: "person", question: "허락 범위 밖 요청: 명령 실행 — curl https://example.org", choices: ["이번만 허용", "범위에 추가", "거절"], hold: { id: "hold-1", grantId: "g1" } });
    expect(await refusal(() => t.runs.answer(run.id, step(t, run.id, 1).id, { answer: "아무거나" }))).toContain("중 하나를 골라");
    await t.runs.answer(run.id, step(t, run.id, 1).id, { choice: "이번만 허용" });
    expect(answers).toEqual([["hold-1", "once"]]);
    expect(step(t, run.id, 1)).toMatchObject({ state: "running", requestId: t.sent[0]!.commandId });
    expect(t.sent).toHaveLength(1);
    // The held turn ended before the answer: the broker says to tell the member in a request.
    t.runs.hooks.answerHold = () => "request";
    await t.runs.held(worker, "hold-3", { kind: "fetch", targets: ["example.org"], title: "example.org 가져오기", detail: null }, { decision: "hold", grantId: "g1", rule: "fetch", message: "x" });
    await t.end(worker, t.sent[0]!.commandId);
    // 범위에 추가 that could not add: the card says what and why (the broker's words), nothing is hidden.
    t.runs.hooks.answerHold = () => ({ how: "request", notAdded: ["example.org: 인터넷 주소는 범위에 넣을 수 없습니다"] });
    const waitingNow = step(t, run.id, 1).waiting!;
    const cardId = waitingNow.kind === "person" ? waitingNow.cardItemId! : "";
    await t.runs.answer(run.id, step(t, run.id, 1).id, { choice: "범위에 추가" });
    expect(t.manager.items(worker).items.find((item) => item.id === cardId)).toMatchObject({ ask: "answered", text: expect.stringContaining("(범위에 넣지 못함 — example.org: 인터넷 주소는 범위에 넣을 수 없습니다)") });
    expect(t.store.bots.runs.journal(run.workId).filter((entry) => entry.kind === "held")).toHaveLength(2);
  });
});

describe("done criteria, the end, lessons", () => {
  it("a person ticks criteria; the run ends by rule after the last step; 여기까지 ends it earlier; not while a step is in flight", async () => {
    const t = kit();
    const { run, member, cwd } = await startedRun(t, { steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [] }] });
    expect(await refusal(() => t.runs.end(run.id))).toContain("일하는 중입니다");
    write(cwd, "대조표.md", "x");
    await t.runs.done(member("자료 점검"), { summary: "끝", outputs: ["대조표.md"], handover: null });
    await t.end(member("자료 점검"), t.sent[0]!.commandId);
    expect(step(t, run.id, 1).state).toBe("verified");
    expect(t.runs.run(run.id).state).toBe("waiting_person");
    expect(t.runs.waiting().person[0]!.line).toContain("완료 기준 2개 중 2개가 아직");
    await t.runs.tickCriterion(run.id, "c1", { state: "met", evidence: "대조표.md" });
    expect(t.runs.run(run.id).state).toBe("waiting_person");
    await t.runs.tickCriterion(run.id, "c2", { state: "met" });
    expect(t.runs.run(run.id)).toMatchObject({ state: "done", endedBy: "rule" });
    const ticks = t.store.bots.runs.journal(run.workId).filter((entry) => entry.kind === "decided");
    expect(ticks.map((entry) => entry.decision)).toEqual(["완료 기준 1번 충족(사람)", "완료 기준 2번 충족(사람)"]);

    const other = kit();
    const second = await startedRun(other);
    await other.end(second.member("자료 점검"), other.sent[0]!.commandId, "failed");
    const ended = await other.runs.end(second.run.id);
    expect(ended.run).toMatchObject({ state: "done", endedBy: "person" });
    expect(other.store.bots.runs.journal(second.run.workId).at(-1)!.checked).toBe("사람이 「여기까지」로 일감을 끝냈습니다. 완료 기준 2개 중 0개가 충족으로 표시되어 있습니다. 마지막 단계는 확인됨이 아닙니다.");
  });

  it("a lesson stays on the step — also a lent expert's (0.5.7 D2: nothing reaches its memory from an unverified step)", async () => {
    const t = kit();
    const { run, member, team } = await startedRun(t);
    expect(await t.runs.lesson(member("자료 점검"), { text: "웹페이지와 PDF 확인을 나눠 관리한다" })).toContain("단계에 남겼습니다");
    expect(step(t, run.id, 1).lessons).toEqual(["웹페이지와 PDF 확인을 나눠 관리한다"]);
    const offered: unknown[] = [];
    t.runs.hooks.offerLesson = (expertId, text, _evidence, by) => { offered.push([expertId, text, by]); return { name: "MFT 연구" }; };
    t.store.bots.provisions.saveTeam({ ...team, members: team.members.map((entry) => (entry.name === "자료 점검" ? { ...entry, expertId: "x-1" } : entry)) });
    expect(await t.runs.lesson(member("자료 점검"), { text: "점검 순서" })).toContain("workbench-team done --lesson 으로 적은 교훈만, 일감이 끝나고 이 단계가 확인된 뒤에");
    expect(offered).toEqual([]);
    expect(step(t, run.id, 1).lessons).toEqual(["웹페이지와 PDF 확인을 나눠 관리한다", "점검 순서"]);
  });

  it("(D2) done --lesson is kept with the step's declaration; the `ended` hook hears a run that ends done, once", async () => {
    const t = kit();
    const ended: string[] = [];
    t.runs.hooks.ended = (finished) => { ended.push(`${finished.id}:${finished.state}`); };
    const { run, member, cwd } = await startedRun(t, { steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [] }] });
    write(cwd, "대조표.md", "x");
    expect(await t.runs.done(member("자료 점검"), { summary: "끝", outputs: ["대조표.md"], handover: null, lesson: "  웹페이지와\nPDF 확인을 나눠 관리한다 " })).toContain("받았습니다");
    expect(step(t, run.id, 1).declared?.lesson).toBe("웹페이지와 PDF 확인을 나눠 관리한다");
    await t.end(member("자료 점검"), t.sent[0]!.commandId);
    expect(step(t, run.id, 1).state).toBe("verified");
    expect(step(t, run.id, 1).declared?.lesson).toBe("웹페이지와 PDF 확인을 나눠 관리한다");
    expect(ended).toEqual([]);
    await t.runs.tickCriterion(run.id, "c1", { state: "met", evidence: "대조표.md" });
    await t.runs.tickCriterion(run.id, "c2", { state: "met" });
    expect(t.runs.run(run.id).state).toBe("done");
    expect(ended).toEqual([`${run.id}:done`]);
  });

  it("a disbanded team's run is cancelled at its next turn and its members' requests are refused", async () => {
    const t = kit();
    const { run, team, member, cwd } = await startedRun(t);
    write(cwd, "인계/1-자료 점검.md", "x");
    await t.runs.done(member("자료 점검"), { summary: "끝", outputs: [], handover: null });
    await t.provisions.disband(team.id);
    await t.end(member("자료 점검"), t.sent[0]!.commandId);
    expect(t.runs.run(run.id).state).toBe("cancelled");
    expect(t.sent).toHaveLength(1);
  });
});

describe("the journal in the note", () => {
  it("a conflict with the person's editing is retried later and never overwrites; a foreign 업무일지 is left alone", async () => {
    let fail = 2;
    const t = kit(newDir(), { notes: (base) => ({ ...base, write: (...args) => { if (fail-- > 0) throw new HttpError(409, "note_changed", "바뀜"); return base.write(...args); } }) });
    const { run } = await startedRun(t);
    expect(t.runs.run(run.id).journalProblem ?? null).toContain("나중에 덧붙입니다");
    for (let index = 0; index < 20 && t.store.bots.runs.unprojected(run.workId).length; index += 1) await new Promise((resolve) => setTimeout(resolve, 30));
    expect(t.store.bots.runs.unprojected(run.workId)).toEqual([]);
    expect(t.runs.run(run.id).journalProblem ?? null).toBeNull();
    const work = t.manager.view.works.get(run.workId)!;
    const source = t.projects.note(work, true).source!;
    expect(source.split(`## ${JOURNAL_HEADING}`).length - 1).toBe(1);

    const own = kit();
    const second = await startedRun(own);
    const ownWork = own.manager.view.works.get(second.run.workId)!;
    const path = own.projects.note(ownWork).path;
    // The person takes the section over: the marker line goes, the heading is theirs now.
    const mine = readFileSync(path, "utf8").replace(`## ${JOURNAL_HEADING}\n<!-- workbench:journal -->\n`, `## ${JOURNAL_HEADING}\n내가 쓰는 일지.\n`);
    expect(mine).toContain("내가 쓰는 일지.");
    writeFileSync(path, mine);
    await own.runs.lesson(second.member("자료 점검"), { text: "한 줄" });
    await own.settle();
    expect(readFileSync(path, "utf8")).toBe(mine);
    expect(own.runs.run(second.run.id).journalProblem).toContain("사람이 쓴 「## 업무일지」");
    expect(await refusal(() => own.runs.rebuildJournal(second.run.workId))).toContain("사람이 쓴 「## 업무일지」");
  });
});

describe("the grant's budget (B2's broker decides; the run asks and reports)", () => {
  function budgetKit(clock = { now: Date.now() }) {
    const dir = newDir();
    const state = { refusal: null as string | null, asked: 0, reports: [] as { grantId: string; usage: { runsToday: number; concurrent: number; steps: number } }[] };
    const hooks = {
      budgetRefusal: (grantId: string) => { state.asked += 1; expect(grantId).toBe("grant-1"); return state.refusal; },
      reportUsage: (grantId: string, usage: { runsToday: number; concurrent: number; steps: number }) => { state.reports.push({ grantId, usage }); },
    };
    const t = kit(dir, { hooks, clock });
    t.provisions.hooks.createGrant = () => "grant-1";
    return { t, state, dir, hooks, clock };
  }

  it("budget reached → nothing in the member's conversation, one card (이어서 하기 / 여기까지); 이어서 하기 while still over → the person lets ONE request past (F1 D); the next is asked again", async () => {
    const { t, state } = budgetKit();
    state.refusal = "오늘 실행 횟수(1번)를 다 썼습니다.";
    const { run, member, cwd } = await startedRun(t);
    const worker = member("자료 점검");
    expect(t.sent).toHaveLength(0);
    expect(t.manager.items(worker).items.filter((item) => item.kind === "user")).toHaveLength(0);
    const held = step(t, run.id, 1);
    expect(held).toMatchObject({ state: "waiting_person", attempt: 1, waiting: { kind: "person", question: "허락 범위의 한도: 오늘 실행 횟수(1번)를 다 썼습니다.", choices: ["이어서 하기", "여기까지"], budget: { why: "first", from: "pending" } } });
    const cards = t.manager.items(worker).items.filter((item) => item.kind === "notice" && item.ask === "open");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ text: "사람 기다림 · 「자료 점검」의 1단계 요청을 보내지 않았습니다(허락 범위의 한도): 오늘 실행 횟수(1번)를 다 썼습니다. (보기: 이어서 하기 / 여기까지)" });
    expect(t.runs.run(run.id).state).toBe("waiting_person");
    expect(t.runs.waiting().person).toMatchObject([{ line: "허락 범위의 한도: 오늘 실행 횟수(1번)를 다 썼습니다.", choices: ["이어서 하기", "여기까지"] }]);
    expect(t.store.bots.runs.journal(run.workId).at(-1)!.checked).toBe("허락 범위의 한도에 걸려 1단계 요청을 보내지 않았습니다: 「오늘 실행 횟수(1번)를 다 썼습니다.」.");
    // Nothing loops while the card waits.
    const askedBefore = state.asked;
    await t.settle();
    expect(state.asked).toBe(askedBefore);
    expect(t.sent).toHaveLength(0);
    // Still over: the person's 이어서 하기 lets exactly this request past, once; the grant is not changed.
    await t.runs.answer(run.id, held.id, { choice: "이어서 하기" });
    await t.settle();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.commandId).toBe(`wf.${run.id}.${held.id}.1`);
    expect(step(t, run.id, 1)).toMatchObject({ state: "running", attempt: 1, waiting: null });
    expect(t.manager.items(worker).items.filter((item) => item.kind === "notice" && item.ask === "open")).toHaveLength(0);
    expect(t.store.bots.runs.journal(run.workId).at(-1)).toMatchObject({ kind: "decided", decision: "한도를 넘겨 한 번 더 보내도록 함(사람)" });
    // The next request (step 2) is asked again: held again with its own card.
    write(cwd, "인계/1-자료 점검.md", "x");
    await t.runs.done(worker, { summary: "끝", outputs: [], handover: null });
    await t.end(worker, t.sent[0]!.commandId);
    expect(t.sent).toHaveLength(1);
    const second = step(t, run.id, 2);
    expect(second).toMatchObject({ state: "waiting_person", waiting: { budget: { why: "first" } } });
    // The budget freed meanwhile: 이어서 하기 sends it as before (no overrule).
    state.refusal = null;
    await t.runs.answer(run.id, second.id, { choice: "이어서 하기" });
    await t.settle();
    expect(t.sent).toHaveLength(2);
    expect(t.store.bots.runs.journal(run.workId).at(-1)).toMatchObject({ kind: "decided", decision: "이어서 하기(사람)" });
  });

  it("a resume after a wait and a 다시 실행 are asked too; 여기까지 on the card ends the run", async () => {
    const { t, state } = budgetKit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    await t.runs.wait(worker, { for: "회신", until: null, key: "k", folder: null });
    await t.end(worker, t.sent[0]!.commandId);
    state.refusal = "동시에 1개까지만 실행합니다.";
    expect(await t.runs.hubDelivered("k", "왔습니다")).toBe(1);
    await t.settle();
    expect(t.sent).toHaveLength(1);
    expect(step(t, run.id, 1).waiting).toMatchObject({ kind: "person", budget: { why: "resume", from: "waiting_external" } });
    expect(await t.runs.hubDelivered("k")).toBe(0);
    state.refusal = null;
    await t.runs.answer(run.id, step(t, run.id, 1).id, { choice: "이어서 하기" });
    await t.settle();
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]!.text).toContain("[프로젝트 팀 단계 1 · 기다림 끝]");
    expect(t.sent[1]!.text).toContain("함께 온 말: 왔습니다");
    await t.end(worker, t.sent[1]!.commandId, "failed");
    state.refusal = "단계 수(1개)를 다 썼습니다.";
    await t.runs.retry(run.id, step(t, run.id, 1).id);
    expect(t.sent).toHaveLength(2);
    expect(step(t, run.id, 1).waiting).toMatchObject({ budget: { why: "retry", from: "failed" } });
    await t.runs.answer(run.id, step(t, run.id, 1).id, { choice: "여기까지" });
    expect(t.runs.run(run.id)).toMatchObject({ state: "done", endedBy: "person" });
    expect(t.sent).toHaveLength(2);
  });

  it("usage is reported when it changes and survives a restart; a new day starts runsToday again", async () => {
    const clock = { now: new Date(2026, 11, 1, 22, 0).getTime() };
    const first = budgetKit(clock);
    const { run, member, cwd } = await startedRun(first.t);
    const usages = () => first.state.reports.map((entry) => entry.usage);
    expect(usages()).toContainEqual({ runsToday: 1, concurrent: 1, steps: 0 });
    write(cwd, "인계/1-자료 점검.md", "x");
    await first.t.runs.done(member("자료 점검"), { summary: "끝", outputs: [], handover: null });
    await first.t.end(member("자료 점검"), first.t.sent[0]!.commandId);
    // Step 2 (review) is in flight now; step 1 waits for its verdict (turn_done is not yet verified).
    expect(usages().at(-1)).toEqual({ runsToday: 2, concurrent: 1, steps: 0 });
    expect(new Set(first.state.reports.map((entry) => entry.grantId))).toEqual(new Set(["grant-1"]));
    await first.t.stopAll();
    const again = kit(first.dir, { hooks: first.hooks, clock });
    await again.runs.resumeAll();
    await again.settle();
    // After the restart the step in flight needs a check (not in flight); the day's count is kept.
    expect(again.runs.usage("grant-1")).toEqual({ runsToday: 2, concurrent: 0, steps: 0 });
    expect(usages().at(-1)).toEqual({ runsToday: 2, concurrent: 0, steps: 0 });
    await again.runs.skip(run.id, step(again, run.id, 2).id);
    // Skipping the review leaves step 1 turn_done (not counted), step 2 skipped (counted).
    expect(usages().at(-1)).toMatchObject({ steps: 1 });
    clock.now += 24 * 60 * 60 * 1000;
    expect(again.runs.usage("grant-1").runsToday).toBe(0);
    const before = first.state.reports.length;
    await again.runs.end(run.id);
    expect(first.state.reports.length).toBeGreaterThan(before);
    expect(usages().at(-1)).toEqual({ runsToday: 0, concurrent: 0, steps: 1 });
  });

  it("a team without a grant: neither hook is called", async () => {
    const calls: string[] = [];
    const t = kit(newDir(), { hooks: { budgetRefusal: () => { calls.push("budget"); return "x"; }, reportUsage: () => { calls.push("usage"); } } });
    const { run, member, cwd } = await startedRun(t);
    expect(t.store.bots.provisions.team(run.teamId)!.grantId).toBeNull();
    write(cwd, "인계/1-자료 점검.md", "x");
    await t.runs.done(member("자료 점검"), { summary: "끝", outputs: [], handover: null });
    await t.end(member("자료 점검"), t.sent[0]!.commandId);
    expect(t.sent).toHaveLength(2);
    expect(calls).toEqual([]);
  });
});
