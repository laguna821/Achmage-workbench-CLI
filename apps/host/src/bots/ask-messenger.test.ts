import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanMobileKits, mobileKit, type MobileKit } from "../channels/cardmsg-kit.ts";
import { joinExtensions } from "../channels/extensions.ts";
import type { FakeAdapter } from "../channels/fake-adapter.ts";
import { StandInEngine } from "../channels/test-kit.ts";
import { AskMessenger } from "./ask-messenger.ts";
import { AskService } from "./ask-service.ts";
import { readInside } from "./ask-wire.ts";
import { GrantBroker } from "./grant-broker.ts";
import { cleanProvisionRigs } from "./provision-kit.ts";

// 0.5.8 54b in the messenger (plan § 5.10): in a run's 줄기 the person types 「왜 …?」 / 「이 일에 대해: …」 — the line goes
// to the run's ask conversation as the person's request (the way a talk takes a chat's line), the answer comes back in
// that place with the places named as text, and ONE line by rule follows when a named place is not in the record. The
// run is untouched. The real channel core, the mobile module, the in-memory Telegram and Slack, a stand-in engine.

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

const ROLES = [
  { name: "자료 점검", provider: "claude", duty: "대조", reads: "회신", skills: [], leaves: "대조표", when: "처음", humanDecides: "없음", linksTo: "초안에게" },
  { name: "초안", provider: "claude", duty: "초안", reads: "대조표", skills: [], leaves: "초안", when: "다음", humanDecides: "없음", linksTo: "사람에게" },
];
const TWO_WORK = { roles: ROLES, steps: [
  { seq: 1, role: "자료 점검", kind: "work", instruction: "회신과 요청표를 대조합니다", handsOver: ["대조표"] },
  { seq: 2, role: "초안", kind: "work", instruction: "대조표로 요청서 초안을 씁니다", handsOver: ["요청서 초안"] },
] };

async function withAsk(k: MobileKit) {
  const engine = new StandInEngine(() => k.t.manager.sink, "claude");
  k.t.manager.registerAdapter(engine);
  const grants = new GrantBroker({ store: k.t.store.grants, view: (id) => k.t.manager.grantView(id), fixed: () => ({ roots: [], home: join(k.t.dir, "home"), gatewayPorts: [], needles: [] }),
    scrub: (text) => text, notice: (id, item) => k.t.manager.sink.upsertItem(id, item), workExists: (id) => k.t.manager.view.works.has(id), now: () => k.clock.now });
  k.t.manager.grantGate = (sessionId) => grants.governed(sessionId);
  const asks = new AskService({
    store: k.t.store.ask,
    runs: { run: (id) => k.t.runs.run(id), entries: (workId) => k.t.runs.entries(workId), reasons: (runId) => k.t.runs.reasons(runId) },
    proposal: (id) => k.t.store.bots.get(id), ledger: () => null, results: () => null, cases: () => null,
    experts: { get: () => null, role: () => null, folder: () => k.t.dir, provider: () => "claude", missions: () => [], threads: () => [] },
    works: () => k.t.manager.view.works, sessions: () => k.t.manager.view.sessions, items: (id) => k.t.manager.items(id).items,
    createSession: (workId, request, activate) => k.t.manager.createSession(workId, request, activate), markAsk: (sessionId, askId) => k.t.manager.markAsk(sessionId, askId),
    bindGrant: (sessionId, subject, workId) => { const id = grants.readOnlyGrant(workId, subject); grants.bindSession(sessionId, id); return grants.governed(sessionId); },
    unattended: (requestId) => grants.markUnattended(requestId), defaultProvider: () => "claude",
    readProjectFile: (workId, path) => { const root = k.t.manager.view.works.get(workId)?.cwd; return root ? readInside(root, path) : null; },
    vaultRoot: () => null, dataDir: join(k.t.dir, "data"), publish: (event) => k.t.bus.publish(event), scrub: (text) => text, now: () => k.clock.now,
  });
  k.t.manager.asks = { settings: (session, base) => asks.settingsFor(session, base), admit: (session, requestId) => asks.admit(session, requestId) };
  const messenger = new AskMessenger({ asks, store: k.t.store.channels.mobile, runs: () => k.t.runs.runs(), level: (kind) => k.levels[kind], sessions: () => k.t.manager.view.sessions, items: (id) => k.t.manager.items(id).items });
  // As main.ts adds it: before the mobile module.
  k.core.use(joinExtensions(messenger, k.mobile));
  return { engine, grants, asks, messenger };
}

async function handedOver(k: MobileKit) {
  const started = await k.startedRun(TWO_WORK);
  const first = started.member("자료 점검");
  mkdirSync(join(started.cwd, "인계"), { recursive: true });
  writeFileSync(join(started.cwd, "인계/1-자료 점검.md"), "대조표 — 팀원이 쓴 판");
  await k.t.runs.done(first, { summary: "대조했습니다", outputs: [], handover: "인계/1-자료 점검.md" });
  await k.t.end(first, k.t.sent[0]!.commandId);
  await k.settle();
  return started;
}
const bindingOf = (k: MobileKit, adapter: FakeAdapter) => k.t.store.channels.bindings().find((entry) => entry.kind === adapter.kind && !entry.revokedAt)!;

describe("이 일에 대해 묻기 from the messenger", () => {
  it("Telegram: 「왜 …?」 in the run's topic → the run's ask conversation (the person's line, read-only), the answer back in that topic, one 「찾지 못한 근거」 line; the run untouched", async () => {
    const k = await mobileKit({ hands: true });
    const { engine, asks, messenger, grants } = await withAsk(k);
    await k.pair(k.telegram);
    const { run } = await handedOver(k);
    const binding = bindingOf(k, k.telegram);
    const notice = k.t.store.channels.hands.latest(binding.id, run.id)!;
    const before = JSON.stringify({ run: k.t.runs.run(run.id), journal: k.t.runs.entries(run.workId), sent: k.t.sent.length });
    await k.telegram.deliver({ ...k.telegram.message("왜 1단계 인계 문서가 이렇게 되었나요?"), thread: notice.thread! });
    await k.settle();
    const [ask] = asks.list({ kind: "run", runId: run.id }).asks;
    expect(ask).toMatchObject({ openedVia: "messenger", bindingId: binding.id });
    const asked = engine.sent.find((entry) => entry.sessionId === ask!.sessionId)!;
    expect(asked.text).toContain("왜 1단계 인계 문서가 이렇게 되었나요?");
    expect(k.t.store.grants.unattended(asked.requestId) || [...k.t.manager.items(ask!.sessionId).items].some((item) => item.kind === "user" && k.t.store.grants.unattended(item.id.replace(/^user:/, "")))).toBe(true);
    expect(grants.grantOf(ask!.sessionId)?.approvedRevisionHash).toBe("read-only:v1");
    // The chat's pointer did not move (asking is not entering a conversation).
    expect(k.t.store.channels.binding(binding.id)?.pointerSessionId ?? null).not.toBe(ask!.sessionId);
    const place = asks.material(ask!).places.find((entry) => entry.kind === "handover")!.label;
    engine.say(ask!.sessionId, `팀원이 대조표를 인계 문서로 넘겼습니다.\n기록: 「${place}」에 대조표가 있습니다.\n추론: 「작전지도 9판」을 따랐을 것입니다.`);
    engine.finish(ask!.sessionId);
    await k.settle();
    await messenger.ended(k.t.manager.view.sessions.get(ask!.sessionId)!);
    await k.settle();
    const answer = k.telegram.sent.find((entry) => entry.out.text.includes("팀원이 대조표를 인계 문서로 넘겼습니다"));
    expect(answer?.out.thread).toBe(notice.thread);
    expect(answer!.out.text).toContain(`「${place}」`);
    const notFound = k.telegram.sent.find((entry) => entry.out.text.startsWith("기록에서 찾지 못한 근거"));
    expect(notFound?.out.text).toBe("기록에서 찾지 못한 근거: 「작전지도 9판」 — 답이 이름을 댔지만 이 일감의 기록에 그런 곳이 없습니다.");
    expect(notFound?.out.thread).toBe(notice.thread);
    // Said once only.
    await messenger.ended(k.t.manager.view.sessions.get(ask!.sessionId)!);
    await k.settle();
    expect(k.telegram.sent.filter((entry) => entry.out.text.startsWith("기록에서 찾지 못한 근거"))).toHaveLength(1);
    // A second question: the same conversation.
    await k.telegram.deliver({ ...k.telegram.message("이 일에 대해: 누가 2단계를 시작했나요?"), thread: notice.thread! });
    await k.settle();
    expect(asks.list({ kind: "run", runId: run.id }).asks).toHaveLength(1);
    expect(engine.sent.filter((entry) => entry.sessionId === ask!.sessionId).length + engine.steered.filter((entry) => entry.sessionId === ask!.sessionId).length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify({ run: k.t.runs.run(run.id), journal: k.t.runs.entries(run.workId), sent: k.t.sent.length })).toBe(before);
  });

  it("「읽기와 세우기만」 still asks (it reads); 「끔」 does not; other words in the place stay the mobile module's", async () => {
    const k = await mobileKit({ hands: true, levels: { telegram: "read_stop" } });
    const { asks } = await withAsk(k);
    await k.pair(k.telegram);
    const { run } = await handedOver(k);
    const notice = k.t.store.channels.hands.latest(bindingOf(k, k.telegram).id, run.id)!;
    await k.telegram.deliver({ ...k.telegram.message("왜 이렇게 했나요?"), thread: notice.thread! });
    await k.settle();
    expect(asks.list({ kind: "run", runId: run.id }).asks).toHaveLength(1);
    k.levels.telegram = "off";
    await k.telegram.deliver({ ...k.telegram.message("왜 또?"), thread: notice.thread! });
    await k.settle();
    expect(k.telegram.texts().some((text) => text.includes("메신저 지휘가 꺼져 있습니다"))).toBe(true);
    k.levels.telegram = "all";
    await k.telegram.deliver({ ...k.telegram.message("아무 말"), thread: notice.thread! });
    await k.settle();
    expect(k.telegram.texts().some((text) => text.startsWith("이 자리에서는 카드의 버튼"))).toBe(true);
  });

  it("Slack: in the run's thread, the answer comes back in that thread", async () => {
    const k = await mobileKit({ hands: true });
    const { engine, asks } = await withAsk(k);
    await k.pair(k.slack);
    const { run } = await handedOver(k);
    const binding = bindingOf(k, k.slack);
    const row = k.t.store.channels.mobile.placeRow(binding.id, `run:${run.id}`)!;
    expect(row?.ref).toBeTruthy();
    await k.slack.deliver({ ...k.slack.message("왜 2단계가 시작됐나요?", { userId: "U0HONG" }), thread: row.ref!, chat: { ...k.slack.message("x", { userId: "U0HONG" }).chat, chatId: row.chatId } });
    await k.settle();
    const [ask] = asks.list({ kind: "run", runId: run.id }).asks;
    expect(ask).toBeTruthy();
    engine.say(ask!.sessionId, "1단계가 끝나 2단계가 시작됐습니다.");
    engine.finish(ask!.sessionId);
    await k.settle();
    const answer = k.slack.sent.find((entry) => entry.out.text.includes("1단계가 끝나 2단계가 시작됐습니다"));
    expect(answer?.out.thread).toBe(row.ref);
  });
});
