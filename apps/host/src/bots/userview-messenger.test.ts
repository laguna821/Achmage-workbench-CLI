import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanMobileKits, mobileKit, type MobileKit } from "../channels/cardmsg-kit.ts";
import { cleanProvisionRigs } from "./provision-kit.ts";
import { UserViews } from "./userview-service.ts";
import { handoverPath } from "./run-text.ts";

// 0.5.8 unit 55b (HC-25 probe, E1): the brief said a messenger line to an approved team already works. Reading the
// released code (channels/cardmsg.ts `placed`) showed it did not: in a project's topic a plain line that is not a card
// answer, a stop word or a hand word got the place's help text and no run (the third case below pins that without the
// hook). The smallest change: a line in a project's own place goes to the SAME function as the PC's request line
// (UserViews.requestTeam) with the messenger as the place; the command level still decides (「읽기와 세우기만」 → refused).

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

function viewsOf(k: MobileKit) {
  const t = k.t;
  return new UserViews({
    store: t.store.handon, bots: t.store.bots, teams: (workId) => t.provisions.teams(workId), runs: { runs: (workId) => t.runs.runs(workId), startRun: (team, revision, request, proposalId) => t.runs.startRun(team, revision, request, proposalId) },
    works: () => t.manager.view.works, experts: null, send: async () => undefined, received: { byProposal: () => null, byExpert: () => null }, publish: (event) => t.bus.publish(event), now: () => k.clock.now,
  });
}

/** The stand-in member finishes the one step (a result file), its turn ends, and the person ends the run (여기까지). */
async function finish(k: MobileKit, started: Awaited<ReturnType<MobileKit["startedRun"]>>) {
  for (const planned of [...k.t.runs.run(started.run.id).steps].sort((a, b) => a.seq - b.seq)) {
    const step = k.t.runs.run(started.run.id).steps.find((entry) => entry.id === planned.id)!;
    if (step.kind === "work") {
      const rel = handoverPath(step);
      mkdirSync(join(started.cwd, rel, ".."), { recursive: true });
      writeFileSync(join(started.cwd, rel), "# 대조표\n");
      await k.t.runs.done(step.sessionId!, { summary: "끝", outputs: [], handover: rel });
    } else await k.t.runs.verdict(step.sessionId!, { pass: true, note: null, met: [], unmet: [], evidence: [] });
    await k.t.end(step.sessionId!, k.t.sent.filter((entry) => entry.sessionId === step.sessionId).at(-1)!.commandId);
    await k.settle();
  }
  await k.t.runs.end(started.run.id);
  await k.settle();
}

async function projectTopic(k: MobileKit, workId: string) {
  const binding = k.t.store.channels.bindings().find((entry) => entry.kind === "telegram" && !entry.revokedAt)!;
  const place = await k.mobile.placeTarget(binding.id, { kind: "project", workId });
  return place!;
}

describe("HC-25: a line to an approved team from Telegram", () => {
  it("in the project's topic, a line starts a run of the approved plan with those words (the place: 텔레그램)", async () => {
    let views: UserViews | null = null;
    const k = await mobileKit({ request: (workId, line, place) => views!.requestTeam(workId, line, place) });
    views = viewsOf(k);
    await k.pair(k.telegram);
    const started = await k.startedRun();
    const { run } = started;
    await finish(k, started);
    const place = await projectTopic(k, run.workId);
    await k.telegram.deliver({ ...k.telegram.message("회신 두 건을 더 맞춰 주세요"), thread: place.thread });
    await k.settle();
    const runs = k.t.runs.runs(run.workId);
    expect(runs).toHaveLength(2);
    expect(runs.find((entry) => entry.id !== run.id)!.request).toMatchObject({ text: "회신 두 건을 더 맞춰 주세요", place: "telegram" });
    expect(k.telegram.texts().some((text) => text.includes("팀에 맡겼습니다"))).toBe(true);
  });

  it("starts from a named team in a Slack DM and keeps the original thread across a replay and a thank-you", async () => {
    let views: UserViews;
    let workId = "";
    const k = await mobileKit({ teams: () => [{ workId, title: "연구실" }], request: (id, line, place) => views.requestTeam(id, line, place) });
    views = viewsOf(k);
    const binding = await k.pair(k.slack);
    const initial = await k.startedRun();
    workId = initial.run.workId;
    await finish(k, initial);
    const event = { ...k.slack.message("팀 연구실: 두 기준을 대조해 주세요", { userId: binding.userId }), messageId: "101.04" };
    await k.slack.deliver(event);
    await k.settle();
    const run = k.t.runs.runs(workId).find((r) => r.id !== initial.run.id)!;
    const receipt = k.t.store.channels.mobile.originOfRun(run.id)!;
    expect(receipt).toMatchObject({ bindingId: binding.id, workId, runId: run.id, to: { chatId: binding.chatId, thread: event.messageId } });
    expect(await k.mobile.placeTarget(binding.id, { kind: "run", runId: run.id })).toEqual(receipt.to);
    const reopened = k.t.store.channels.mobile.startRequest(binding.id, event.eventId, workId, { chatId: binding.chatId }, () => { throw Error("a replay must return the receipt"); });
    expect(reopened).toEqual(receipt);
    const posted = k.t.store.channels.outbox(`team-request:${binding.id}:${event.eventId}`)!;
    expect(posted.messageId).toBeTruthy();
    expect(k.t.store.channels.mobile.originAt(binding.id, binding.chatId, undefined, posted.messageId!)).toEqual(receipt);
    expect(k.t.store.channels.mobile.originAt(binding.id, "other-chat", undefined, posted.messageId!)).toBeNull();
    await finish(k, { ...initial, run });
    await k.slack.deliver(event);
    await k.slack.deliver({ ...k.slack.message("감사합니다!", { userId: binding.userId }), thread: event.messageId });
    await k.settle();
    await k.slack.deliver({ ...k.slack.message("이번 결과를 오후 회의에서 읽어 보겠습니다.", { userId: binding.userId }), thread: event.messageId });
    await k.settle();
    expect(k.t.runs.runs(workId)).toHaveLength(2);
    expect(k.slack.sent.filter((entry) => entry.out.text.includes("팀에 맡겼습니다") && entry.out.thread === event.messageId)).toHaveLength(1);
  });

  it("without the hook (as released): the line gets the place's help text and starts nothing", async () => {
    const k = await mobileKit({});
    await k.pair(k.telegram);
    const started = await k.startedRun();
    await finish(k, started);
    const place = await projectTopic(k, started.run.workId);
    await k.telegram.deliver({ ...k.telegram.message("회신 두 건을 더 맞춰 주세요"), thread: place.thread });
    await k.settle();
    expect(k.t.runs.runs(started.run.workId)).toHaveLength(1);
    expect(k.telegram.texts().some((text) => text.includes("이 자리에서는 카드의 버튼"))).toBe(true);
  });

  it("while a run goes on, the line says so and starts nothing; at 「읽기와 세우기만」 it is refused", async () => {
    let views: UserViews | null = null;
    const k = await mobileKit({ request: (workId, line, place) => views!.requestTeam(workId, line, place) });
    views = viewsOf(k);
    await k.pair(k.telegram);
    const started = await k.startedRun();
    const { run } = started;
    const place = await projectTopic(k, run.workId);
    await k.telegram.deliver({ ...k.telegram.message("하나 더 해 주세요"), thread: place.thread });
    await k.settle();
    expect(k.t.runs.runs(run.workId)).toHaveLength(1);
    expect(k.telegram.texts().some((text) => text.includes("아직 끝나지 않았습니다"))).toBe(true);
    k.levels.telegram = "read_stop";
    await finish(k, started);
    await k.telegram.deliver({ ...k.telegram.message("이번에는 맡겨 주세요"), thread: place.thread });
    await k.settle();
    expect(k.t.runs.runs(run.workId)).toHaveLength(1);
  });
});
