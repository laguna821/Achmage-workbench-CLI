import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { cleanMobileKits, mobileKit, press, type MobileKit } from "../channels/cardmsg-kit.ts";
import { joinExtensions } from "../channels/extensions.ts";
import { AttentionStore } from "./attention-store.ts";
import { AttentionNumber } from "./attention.ts";
import { cleanProvisionRigs } from "./provision-kit.ts";
import { SheetMessenger } from "./sheet-messenger.ts";
import { SheetService } from "./sheet-service.ts";
import { SheetStore } from "./sheet-store.ts";

// 0.5.8 55c in the messenger: 「넘겨주는 글」 typed in a run's 줄기 sends the page there as the file it is (Telegram topic,
// Slack run thread); nothing is sent to any engine; at 「끔」 the module does not take it; the run is untouched.

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

const ROLES = [
  { name: "자료 점검", provider: "claude", duty: "대조", reads: "회신", skills: [], leaves: "대조표", when: "처음", humanDecides: "없음", linksTo: "초안에게" },
  { name: "초안", provider: "claude", duty: "초안", reads: "대조표", skills: [], leaves: "초안", when: "다음", humanDecides: "없음", linksTo: "사람에게" },
];
const TWO_WORK = { roles: ROLES, steps: [
  { seq: 1, role: "자료 점검", kind: "work", instruction: "회신과 요청표를 대조합니다", handsOver: ["대조표"] },
  { seq: 2, role: "초안", kind: "work", instruction: "대조표로 요청서 초안을 씁니다", handsOver: ["요청서 초안"] },
] };

function withSheets(k: MobileKit) {
  const db = new DatabaseSync(":memory:");
  const meta = new Map<string, string>();
  const metaApi = { get: (key: string) => meta.get(key) ?? null, set: (key: string, value: string) => { meta.set(key, value); } };
  const store = new SheetStore(db, metaApi);
  const sheets = new SheetService({
    store, attention: new AttentionNumber({ store: new AttentionStore(db), getMeta: metaApi.get, setMeta: metaApi.set }),
    bots: { record: (id) => k.t.store.bots.record(id), revisions: (id) => k.t.store.bots.revisions(id), list: (workId) => k.t.store.bots.list(workId), current: (id) => k.t.store.bots.current(id),
      runs: { run: (id) => k.t.runs.run(id), runs: (workId) => k.t.runs.runs(workId), runJournal: (id) => { const run = k.t.runs.run(id); return run ? k.t.runs.entries(run.workId).filter((entry) => entry.runId === id) : []; } } },
    works: () => k.t.manager.view.works, ledger: () => null, results: () => null, cards: async () => [], documents: k.t.manager.documents, talks: () => [],
    dataDir: join(k.t.dir, "data"), vaultRoot: () => null, scrub: (text) => text, publish: (event) => k.t.bus.publish(event), now: () => k.clock.now,
  });
  const messenger = new SheetMessenger({ sheets, store, mobile: k.t.store.channels.mobile, channels: k.t.store.channels, runs: () => k.t.runs.runs(), level: (kind) => k.levels[kind], dataDir: join(k.t.dir, "data") });
  k.core.use(joinExtensions(messenger, k.mobile));
  sheets.onWeekly = (page) => messenger.weeklyChanged(page);
  return { sheets, messenger };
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

describe("넘겨주는 글 from the messenger", () => {
  it("Telegram: in the run's topic the page comes back as a file in that topic; no engine request; the run untouched", async () => {
    const k = await mobileKit({ hands: true });
    const { messenger } = withSheets(k);
    await k.pair(k.telegram);
    const { run } = await handedOver(k);
    const binding = k.t.store.channels.bindings().find((entry) => entry.kind === "telegram" && !entry.revokedAt)!;
    const notice = k.t.store.channels.hands.latest(binding.id, run.id)!;
    const sentBefore = k.t.sent.length;
    const before = JSON.stringify(k.t.runs.run(run.id));
    await k.telegram.deliver({ ...k.telegram.message("넘겨주는 글"), thread: notice.thread! });
    await k.settle();
    await messenger.idle();
    const out = k.telegram.sent.find((entry) => entry.out.text.includes("넘겨주는 글 — 일감"));
    expect(out?.out.thread).toBe(notice.thread);
    const upload = k.telegram.uploads.find((entry) => entry.name.endsWith(".md") && entry.bytes.toString("utf8").startsWith("# 넘겨주는 글"));
    expect(upload).toBeTruthy();
    const text = upload!.bytes.toString("utf8");
    expect(text).toMatch(/^# 넘겨주는 글 — 일감 「/);
    expect(text).toContain("## 끝난 것");
    expect(text).toContain("1단계 「자료 점검」");
    expect(k.t.sent.length).toBe(sentBefore);
    expect(JSON.stringify(k.t.runs.run(run.id))).toBe(before);
  });

  it("Slack: in the run's thread; at 「끔」 the module leaves the line alone", async () => {
    const k = await mobileKit({ hands: true });
    withSheets(k);
    await k.pair(k.slack);
    const { run } = await handedOver(k);
    const binding = k.t.store.channels.bindings().find((entry) => entry.kind === "slack" && !entry.revokedAt)!;
    const row = k.t.store.channels.mobile.placeRow(binding.id, `run:${run.id}`)!;
    const chat = { ...k.slack.message("x", { userId: "U0HONG" }).chat, chatId: row.chatId };
    await k.slack.deliver({ ...k.slack.message("넘겨주는 글", { userId: "U0HONG" }), thread: row.ref!, chat });
    await k.settle();
    const out = k.slack.sent.find((entry) => entry.out.text.includes("넘겨주는 글 — 일감"));
    expect(out?.out.thread).toBe(row.ref);
    expect(k.slack.uploads.some((entry) => entry.bytes.toString("utf8").startsWith("# 넘겨주는 글"))).toBe(true);
    k.levels.slack = "off";
    const count = k.slack.uploads.length;
    await k.slack.deliver({ ...k.slack.message("넘겨주는 글", { userId: "U0HONG" }), thread: row.ref!, chat });
    await k.settle();
    expect(k.slack.uploads.length).toBe(count);
  });

  it.each(["telegram", "slack"] as const)("%s saves the offered week once from the paired message; the other chat’s old button cannot create a copy", async (kind) => {
    const k = await mobileKit();
    const { sheets, messenger } = withSheets(k);
    await k.pair(k.telegram); await k.pair(k.slack);
    const page = (await sheets.rigMake())!;
    await messenger.idle(); await k.settle();
    const adapter = k[kind];
    const other = kind === "telegram" ? k.slack : k.telegram;
    k.levels[kind] = "read_stop";
    await press(k, adapter, "남기기");
    expect(sheets.live().map((entry) => entry.id)).toContain(page.id);
    k.levels[kind] = "all";
    await press(k, adapter, "남기기"); await messenger.idle();
    const kept = sheets.archived(page.id);
    expect(kept.sheet.reflection?.answers).toEqual([]);
    expect(readFileSync(kept.kept!.path, "utf8")).toContain("## 나의 돌아보기");
    expect(adapter.texts(kind === "slack" ? "U0HONG" : "555").some((text) => text.includes("Workbench의 주간 돌아보기 폴더에"))).toBe(true);
    await press(k, other, "남기기"); await messenger.idle();
    expect(readdirSync(sheets.keepPlace().dir)).toHaveLength(1);
    expect(k.t.store.channels.auditList().filter((entry) => entry.action === "weekly.keep")).toHaveLength(1);
  });

  it.each(["telegram", "slack"] as const)("%s keeps a partial human answer in the invitation’s own thread without sending it to an engine", async (kind) => {
    const k = await mobileKit();
    const { sheets, messenger } = withSheets(k);
    const adapter = k[kind];
    const binding = await k.pair(adapter);
    const page = (await sheets.rigMake())!;
    await messenger.idle();
    const notice = adapter.buttonOf("남기기", binding.chatId);
    const response = (text: string) => ({ ...adapter.message(text, { userId: binding.userId }), ...(kind === "slack" ? { thread: notice.messageId } : { replyTo: notice.messageId }) });
    const sends = k.t.sent.length;
    await adapter.deliver({ ...response("주간지 남기기\nM. 전달된 글"), forwarded: true });
    k.levels[kind] = "read_stop";
    await adapter.deliver(response("주간지 남기기\nM. 아직"));
    expect(sheets.live()).toHaveLength(1);
    k.levels[kind] = "all";
    await adapter.deliver(response("주간지 남기기\nM. 강의에서 다른 예를 써 봤다.\n질문이 두 개 나왔다."));
    await messenger.idle(); await k.settle();
    expect(sheets.archived(page.id).sheet.reflection?.answers).toEqual([{ prompt: 3, text: "강의에서 다른 예를 써 봤다.\n질문이 두 개 나왔다." }]);
    expect(k.t.sent.length).toBe(sends);
  });

  it("a weekly page the number admitted: one message with the file in each paired chat; when it lapses the message says so", async () => {
    const k = await mobileKit({ hands: true });
    const { sheets, messenger } = withSheets(k);
    await k.pair(k.telegram);
    const sheet = await sheets.weeklySheet(k.clock.now - 7 * 86_400_000, k.clock.now);
    const page = { id: "p1", week: "2030-01-11", from: k.clock.now - 7 * 86_400_000, until: k.clock.now, state: "offered" as const, madeAt: k.clock.now, lapseAt: k.clock.now + 3 * 86_400_000, openedAt: null, kept: null, messenger: true, sheet };
    messenger.weeklyChanged(page);
    messenger.weeklyChanged(page);
    await messenger.idle();
    await k.settle();
    expect(k.telegram.sent.filter((entry) => entry.out.text.startsWith("주간 돌아보기 한 장이 왔습니다"))).toHaveLength(1);
    expect(k.telegram.uploads.some((entry) => entry.bytes.toString("utf8").startsWith("# 주간 돌아보기"))).toBe(true);
    messenger.weeklyChanged({ ...page, state: "lapsed" });
    await messenger.idle();
    await k.settle();
    expect(JSON.stringify(k.telegram.edits ?? k.telegram.sent)).toContain("기한이 지나 사라졌습니다");
    // not admitted: nothing goes out
    const count = k.telegram.sent.length;
    messenger.weeklyChanged({ ...page, id: "p2", messenger: false });
    await messenger.idle();
    expect(k.telegram.sent.length).toBe(count);
  });
});
