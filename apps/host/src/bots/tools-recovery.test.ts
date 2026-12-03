import { afterEach, expect, it, vi } from "vitest";
import { HttpError } from "../errors.ts";
import { amendParts, draftOf } from "./amend-kit.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun } from "./run-kit.ts";

afterEach(async () => { vi.restoreAllMocks(); await cleanProvisionRigs(); });

async function setup() {
  const t = runRig(newDir());
  const initial = await startedRun(t);
  let version = "before";
  const parts = () => {
    const made = amendParts(t);
    made.amend.set({ build: () => version });
    return made;
  };
  const first = parts(), team = initial.team.id;
  expect(first.amend.toolsOpen(team)).toBeNull();
  version = "after";
  const sheet = first.amend.toolsOpen(team)!;
  const lines = [sheet.items[0]!.text, sheet.items[2]!.text];
  return { t, team, sheet, lines, first, parts, initial, change: () => { version = "next"; } };
}

it("accepts only the displayed lines and sheet, retaining the original approval until the person approves a new plan", async () => {
  const k = await setup(), { amend } = k.first;
  const old = amend.planOf(k.initial.team)!.revision.hash;
  await expect(amend.toolsAnswer(k.team, { key: k.sheet.key, choice: "recheck", lines: [k.lines[0]!, "화면에 없는 문장"] }, "slack")).rejects.toMatchObject({ code: "tools_lines" });
  expect(k.t.store.amend.recheck(k.team, k.sheet.key)).toBeNull();
  k.change();
  await expect(amend.toolsAnswer(k.team, { key: k.sheet.key, choice: "recheck", lines: k.lines }, "slack")).rejects.toMatchObject({ code: "tools_changed" });
  const current = amend.toolsOpen(k.team)!;
  const result = await amend.toolsAnswer(k.team, { key: current.key, choice: "recheck", lines: [...k.lines].reverse() }, "telegram");
  expect(k.t.store.amend.recheck(k.team, current.key)).toMatchObject({ state: "done", lines: k.lines, proposalId: result.proposalId, place: "telegram" });
  const packet = k.first.creatorSent[0]!;
  for (const words of k.lines) expect(packet.engineText).toContain(words);
  expect(packet.engineText).toContain("텔레그램");
  await expect(amend.toolsAnswer(k.team, { key: current.key, choice: "keep" }, "pc")).rejects.toMatchObject({ code: "tools_changed" });
  expect(amend.planOf(k.t.store.bots.provisions.team(k.team)!)!.revision.hash).toBe(old);
  expect(k.t.store.bots.runs.run(k.initial.run.id)!.revisionHash).toBe(old);
});

it("reuses the same proposal, creator conversation and exact first request after a proven local refusal", async () => {
  const k = await setup(), { amend, creatorSent } = k.first;
  const capture = vi.spyOn(creatorSent, "push").mockImplementationOnce(() => { throw new HttpError(409, "session_busy", "아직 준비 중"); });
  await expect(amend.toolsAnswer(k.team, { key: k.sheet.key, choice: "recheck", lines: k.lines }, "slack")).rejects.toMatchObject({ code: "tools_retry" });
  const attempted = capture.mock.calls[0]![0]!, saved = k.t.store.amend.recheck(k.team, k.sheet.key)!;
  expect(saved).toMatchObject({ state: "ready", place: "slack", lines: k.lines, packet: { engineText: attempted.engineText } });
  const restarted = k.parts();
  await restarted.amend.resumeAll();
  expect(restarted.creatorSent).toHaveLength(0);
  expect(restarted.amend.toolsOpen(k.team)?.key).toBe(k.sheet.key);
  await expect(restarted.amend.toolsAnswer(k.team, { key: k.sheet.key, choice: "recheck", lines: [k.lines[0]!] }, "pc")).rejects.toMatchObject({ code: "tools_reserved" });
  const done = await restarted.amend.toolsAnswer(k.team, { key: k.sheet.key, choice: "recheck" }, "pc");
  expect(done.proposalId).toBe(saved.proposalId);
  expect(restarted.creatorSent).toEqual([attempted]);
  expect(k.t.store.bots.list(k.initial.run.workId).filter((p) => p.entrance === "tools-changed")).toHaveLength(1);
});

it("uses the displayed team approval when the live run still points to an older plan", async () => {
  const k = await setup(), { amend } = k.first;
  const plan = amend.planOf(k.initial.team)!;
  k.t.store.bots.provisions.saveTeam({ ...k.initial.team, plan: { proposalId: plan.proposalId, hash: plan.revision.hash, at: k.t.clock.now } });
  k.t.store.bots.runs.saveRun({ ...k.initial.run, revisionHash: "an-older-run" });
  expect(amend.toolsOpen(k.team, true)).toMatchObject({ runId: null, planHash: plan.revision.hash });
  const answer = await amend.toolsAnswer(k.team, { key: k.sheet.key, choice: "recheck", lines: k.lines }, "pc");
  expect(k.t.store.bots.record(answer.proposalId!)?.reentry).toMatchObject({ runId: null, proposalId: plan.proposalId });
  expect(k.t.store.bots.runs.run(k.initial.run.id)!.revisionHash).toBe("an-older-run");
});

it("resumes a reserved selection after a stop before the first command", async () => {
  const k = await setup();
  k.t.store.amend.reserveRecheck({ teamId: k.team, key: k.sheet.key, proposalId: "reserved-recheck", state: "ready", place: "phone", runId: k.sheet.runId, lines: k.lines, packet: null, problem: null });
  const restarted = k.parts();
  await restarted.amend.resumeAll();
  await restarted.amend.resumeAll();
  expect(restarted.creatorSent).toHaveLength(1);
  expect(restarted.creatorSent[0]!.requestId).toBe("creator-reserved-recheck");
  expect(k.t.store.amend.recheck(k.team, k.sheet.key)?.state).toBe("done");
});

it("keeps a recorded gateway send failure pending even when dispatch returned a local receipt", async () => {
  const k = await setup(), { amend, creatorSent } = k.first;
  vi.spyOn(creatorSent, "push").mockImplementationOnce((command) => {
    k.t.manager.sink.upsertItem(command.sessionId, { kind: "notice", id: `error:${command.requestId}`, level: "error", text: "엔진 전송 중 연결이 끊겼습니다.", at: k.t.clock.now });
    return Array.prototype.push.call(creatorSent, command);
  });
  const out = await amend.toolsAnswer(k.team, { key: k.sheet.key, choice: "recheck", lines: k.lines }, "pc");
  expect(out.line).toContain("전달 여부");
  expect(amend.toolsOpen(k.team, true)?.pending).toEqual({ state: "check", lines: k.lines });
  await amend.resumeAll();
  expect(creatorSent).toHaveLength(1);
});

it("keeps a possibly delivered command for inspection through restart and concurrent actions, then recognizes a real draft", async () => {
  const k = await setup(), { amend, creatorSent } = k.first;
  const write = Array.prototype.push;
  vi.spyOn(creatorSent, "push").mockImplementationOnce((entry) => {
    write.call(creatorSent, entry); throw new Error("응답을 받기 전에 연결이 끊김");
  });
  const answer = { key: k.sheet.key, choice: "recheck" as const, lines: k.lines };
  const [first, second] = await Promise.all([amend.toolsAnswer(k.team, answer, "slack"), amend.toolsAnswer(k.team, answer, "phone")]);
  expect(first.proposalId).toBe(second.proposalId);
  expect(first.line).toContain("확인");
  expect(creatorSent).toHaveLength(1);
  const restarted = k.parts();
  await restarted.amend.resumeAll();
  const check = await restarted.amend.toolsAnswer(k.team, answer, "pc");
  expect(check.line).toContain("확인");
  expect(restarted.creatorSent).toHaveLength(0);
  const id = first.proposalId!, base = amend.planOf(k.initial.team)!.revision;
  k.t.store.bots.append(id, draftOf(base), [], { kind: "relay", fromSessionId: creatorSent[0]!.sessionId }, k.t.clock.now, () => undefined);
  await restarted.amend.resumeAll();
  expect(k.t.store.amend.recheck(k.team, k.sheet.key)).toMatchObject({ state: "done", proposalId: id, place: "slack" });
  expect(restarted.creatorSent).toHaveLength(0);
});
