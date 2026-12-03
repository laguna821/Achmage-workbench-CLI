import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkflowRun } from "@workbench/contracts";
import { PDFDocument } from "../../../../vendor/ieumoffice/node_modules/pdf-lib/cjs/index.js";
import { resultPreview } from "../bots/result-pdf.ts";
import type { ChannelReach } from "./core.ts";
import { FakeSlack, FAKE_APP_TOKEN, FAKE_BOT_TOKEN, SCOPES_059 } from "./fake-slack.ts";
import { FakeTelegram, FAKE_TOKEN } from "./fake-telegram.ts";
import { ChannelLog } from "./log.ts";
import { ResultDelivery } from "./result-delivery.ts";
import { SlackAdapter } from "./slack.ts";
import { TelegramAdapter } from "./telegram.ts";
import { cleanKits, startKit } from "./test-kit.ts";
import type { ChannelAdapter, ChatRef } from "./types.ts";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0).reverse()) await close(); cleanKits(); });
const name = "confidential-request.md";
const person = "U0HONG", dm = "D0HONG";

/** Actual ChannelCore egress, Slack Web API and Telegram Bot API adapters, isolated loopback endpoints. */
async function base() {
  const k = await startKit();
  const root = join(k.dataDir, "works", "example");
  mkdirSync(root, { recursive: true });
  const bytes = Buffer.from("Synthetic academic report");
  writeFileSync(join(root, name), bytes);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const run = { id: "run-1", workId: "project", steps: [{ id: "producer", kind: "work", state: "verified", outputs: [{ path: name, artifactId: null, revision: null, sha256: hash }] }] } as unknown as WorkflowRun;
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Page one"); pdf.addPage().drawText("Final page");
  const pdfBytes = Buffer.from(await pdf.save());
  const delivery = new ResultDelivery({ store: k.store.results, dataDir: k.dataDir, root: () => root, documents: k.manager.documents,
    projectChannel: (bindingId, chatId) => k.store.channels.mobile.channelPlace(chatId)?.bindingId === bindingId,
    makePdf: async () => ({ bytes: pdfBytes, pages: 2 }), previewPdf: resultPreview, stored: () => [], clean: e => String(e), changed: () => {} });
  let reach!: ChannelReach;
  k.core.use({ attach: value => { reach = value; } });
  const connect = (adapter: ChannelAdapter, userId: string, chatId: string) => {
    k.core.attach(adapter);
    return k.store.channels.addBinding({ kind: adapter.kind, botId: adapter.botId, userId, chatId, displayName: "Test person" });
  };
  return { k, log: new ChannelLog(k.redactor, () => {}), delivery, run, reach, hash, root, connect };
}

async function slack() {
  const fake = new FakeSlack(); await fake.start(); fake.scopes = [...SCOPES_059];
  const b = await base();
  const adapter = new SlackAdapter({ botId: fake.botId, botUserId: fake.botUserId, baseUrl: fake.api, teamId: fake.teamId, journal: b.k.store.channels, log: b.log,
    tokens: async () => ({ bot: FAKE_BOT_TOKEN, app: FAKE_APP_TOKEN }), minSendGapMs: 0 });
  const binding = b.connect(adapter, person, dm);
  const channel = await adapter.createChannel("wb-project");
  expect(channel).toBeTruthy(); expect(await adapter.invite(channel!, person)).toBe(true);
  const project = fake.channels.find(c => c.id === channel)!;
  b.k.store.channels.mobile.setPlace({ bindingId: binding.id, key: "project:project", kind: "channel", chatId: project.id, title: "Test", ref: null, last: null, at: Date.now() });
  const to = { chatId: project.id, thread: "1700000000.000002" };
  clean.push(async () => { await b.k.core.close(); await fake.stop(); await b.k.manager.shutdown(); b.k.store.close(); });
  return { ...b, fake, adapter, binding, project, to, deliver: () => b.delivery.deliver(binding, adapter, b.reach, b.run, to) };
}

describe("result file recipients through the platform adapters", () => {
  it("sends the original, full PDF and first-page picture only to the verified private Slack project thread", async () => {
    const r = await slack();
    await r.deliver(); await r.deliver();
    expect(r.fake.shared.map(f => f.name)).toEqual([name, "confidential-request.pdf", "confidential-request 1쪽 미리보기.png"]);
    expect(r.fake.messages.filter(m => m.files?.length).every(m => m.channel === r.to.chatId && m.thread_ts === r.to.thread)).toBe(true);
    expect(r.fake.of("conversations.info").length).toBeGreaterThan(1);
    expect(r.fake.of("conversations.members").length).toBeGreaterThan(1);
    expect(r.delivery.sourceForReply(r.binding.id, r.project.id, r.fake.messages.at(-1)!.ts)?.sha256).toBe(r.hash);
    r.project.members.push("Uanother");
    expect(await r.delivery.canUsePlace(r.binding, r.adapter, r.to)).toBe(false);
  });

  it("protects the text and attachments of a normal project decision card at the shared send boundary", async () => {
    const r = await slack();
    const parent = await r.reach.say(r.binding.id, "decision-one", { text: "판 확인", to: { chatId: r.project.id } });
    if (!parent) throw new Error("The private project's parent message was not posted");
    const to = { chatId: r.project.id, thread: parent };
    const first = await r.reach.say(r.binding.id, "decision-detail", { text: "이 판을 판단할 근거", to,
      files: [{ path: join(r.root, name), name, mime: "text/markdown" }] });
    expect(first).toBeTruthy();
    expect(r.fake.shared).toHaveLength(1);
    r.project.members.push("Uguest");
    const held = await r.reach.say(r.binding.id, "decision-two", { text: "변경된 판의 근거", to,
      files: [{ path: join(r.root, name), name, mime: "text/markdown" }] });
    expect(held).toBeNull();
    expect(r.fake.messages.some((entry) => entry.text.includes("변경된 판의 근거"))).toBe(false);
    expect(r.fake.shared).toHaveLength(1);
  });

  it.each(["public", "shared", "additional member", "unavailable scope", "unregistered channel", "changed during upload"])("holds a %s Slack destination and recovers only on the paired DM notice", async condition => {
    const r = await slack();
    if (condition === "public") r.project.private = false;
    if (condition === "shared") r.project.shared = true;
    if (condition === "additional member") r.project.members.push("Uthird");
    if (condition === "unavailable scope") r.fake.scopes = r.fake.scopes.filter(s => s !== "groups:read");
    if (condition === "unregistered channel") r.k.store.channels.mobile.deletePlace(r.binding.id, "project:project");
    if (condition === "changed during upload") r.fake.afterUpload = () => { r.project.members.push("Uthird"); };
    await r.deliver(); await r.deliver();
    expect(r.fake.shared).toEqual([]);
    expect(r.fake.messages.filter(m => m.channel === r.project.id)).toEqual([]);
    expect(r.fake.of("files.completeUploadExternal")).toHaveLength(0);
    const notices = r.fake.messages.filter(m => m.channel === dm && m.text.includes("결과 받기"));
    expect(notices).toHaveLength(1); expect(notices[0]!.text).not.toContain(name);
    expect(r.k.store.results.audienceHeld(r.run.id)).toBe(true);
    expect(r.delivery.runForReply(r.binding.id, r.project.id, notices[0]!.ts)).toBeNull();
    expect(await r.delivery.recoverToDm(r.binding, r.adapter, r.reach, r.run, "another-ts")).toBe(false);
    writeFileSync(join(r.root, name), "later edit");
    expect(await r.delivery.recoverToDm(r.binding, r.adapter, r.reach, r.run, notices[0]!.ts)).toBe(true);
    await r.deliver();
    expect(r.fake.shared.map(f => f.name)).toEqual([name, "confidential-request.pdf", "confidential-request 1쪽 미리보기.png"]);
    expect(r.fake.messages.filter(m => m.files?.length).every(m => m.channel === dm && m.thread_ts === notices[0]!.ts)).toBe(true);
    expect(r.delivery.dmThread(r.binding.id, r.run.id)).toBe(notices[0]!.ts);
    expect(r.k.store.results.audienceHeld(r.run.id)).toBe(false);
  });

  it("withholds a staged Slack upload after its person disconnects the binding", async () => {
    const r = await slack();
    r.fake.afterUpload = () => { r.k.store.channels.updateBinding(r.binding.id, { revokedAt: Date.now() }); };
    await r.deliver();
    expect(r.fake.shared).toHaveLength(0);
    expect(r.fake.of("files.completeUploadExternal")).toHaveLength(0);
    expect(r.fake.messages.some(m => m.text.includes(name))).toBe(false);
  });

  it("sends Telegram multipart result attachments to the paired DM topic and its exact reply", async () => {
    const fake = new FakeTelegram(); await fake.start();
    const b = await base();
    const adapter = new TelegramAdapter({ botId: fake.botId, token: () => FAKE_TOKEN, baseUrl: fake.url, journal: b.k.store.channels, log: b.log, minSendGapMs: 0 });
    const binding = b.connect(adapter, "555", "555");
    clean.push(async () => { await b.k.core.close(); await fake.stop(); await b.k.manager.shutdown(); b.k.store.close(); });
    const dmChat: ChatRef = { kind: "telegram", botId: fake.botId, chatId: "555", chatType: "dm" };
    expect(await adapter.enableTopics()).toBe(true);
    const topic = await adapter.createTopic(dmChat, "검토");
    expect(topic).toBeTruthy();
    await b.delivery.deliver(binding, adapter, b.reach, b.run, { chatId: "other", thread: topic! });
    expect(fake.of("sendDocument")).toHaveLength(0);
    const to = { thread: topic!, replyTo: "11" };
    await b.delivery.deliver(binding, adapter, b.reach, b.run, to);
    const uploads = fake.calls.filter(c => c.method === "sendDocument" || c.method === "sendPhoto");
    expect(uploads).toHaveLength(3);
    expect(uploads.map(u => u.file?.name)).toEqual([name, "confidential-request.pdf", "confidential-request 1쪽 미리보기.png"]);
    expect(uploads.every(u => u.params.chat_id === 555 && String(u.params.message_thread_id) === topic && JSON.parse(String(u.params.reply_parameters)).message_id === 11)).toBe(true);
    expect(b.delivery.sourceForReply(binding.id, binding.chatId, String(uploads[1]!.messageId))?.sha256).toBe(b.hash);
  });
});
