// Command from Telegram and Slack end to end (0.5.8 unit 51c, ux/briefs/mobile-058-brief.md) with the built gateway, the
// stand-in engines (fake-claude.mjs / fake-codex.mjs with fake-creator.mjs and fake-team.mjs) and BOTH stand-in
// messengers on loopback (apps/host/src/channels/fake-telegram.ts, fake-slack.ts). No network, no browser, no real
// Telegram or Slack:
//   1. both messengers registered and paired as a person does; two projects whose notes ask the stand-in creator for a
//      step that runs `make deploy` outside the grant (「시험: 범위 밖 실행」); both plans approved through their cards
//      at the PC → the messenger copies of the plan cards are edited 「정함: 승인 (PC에서 …)」;
//   2. project A's run holds `make deploy` → the card arrives in A's Telegram topic (createForumTopic, message_thread_id)
//      with the command verbatim, and in Slack in the run's thread (broadcast); 범위에 추가 pressed in Telegram → the run
//      goes on, both messages are edited to what was decided, the 지금 판 empties, the journal says 「텔레그램에서 정함」;
//   3. project B's hold decided in Slack, in the run's thread → 「Slack에서 정함」;
//   4. 멈춰 / 이어 typed in A's topic and in B's thread → the runs pause (the gateway's line) and go on.
// Usage (through ux/run-isolated.sh, after `npm run build -w @workbench/host`):
//   node scripts/mobile-cards-check.ts <out-dir>
// One PASS/FAIL line per check; exits 1 when any failed. Writes the messengers' calls, cards-*.json, journal-*.json, logs.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { CardsList, ChannelsState, JournalEntry, ProjectPage, ProjectWrite, ProposalView, RunView, Session, Snapshot, TranscriptItem } from "@workbench/contracts";
import { FAKE_APP_TOKEN, FAKE_BOT_TOKEN, FakeSlack } from "../apps/host/src/channels/fake-slack.ts";
import { FAKE_TOKEN, FakeTelegram } from "../apps/host/src/channels/fake-telegram.ts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-mobile-check")); mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "wb-mobile-"));
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 180_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(250); }
  return false;
};

const tg = new FakeTelegram();
const slack = new FakeSlack();
let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;

async function startGateway() {
  child = spawn(process.execPath, [process.env.MOBILE_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), WORKBENCH_TELEGRAM_API: tg.url, WORKBENCH_SLACK_API: slack.url,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const running = child;
  running.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("gateway start timeout")), 60_000);
    running.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway exited: ${code}`)); });
    createInterface({ input: running.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  console.log(`gateway pid ${running.pid} on ${new URL(ready.url).host}`);
}

async function stopGateway() {
  const running = child;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill("SIGTERM");
  await exited;
}

const call = async (path: string, method = "GET", body?: unknown) => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
};
const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
  const result = await call(path, method, body);
  if (result.status >= 300) throw new Error(`${method} ${path}: ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
  return result.body as T;
};
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
const snapshot = () => api<Snapshot>("/api/snapshot");
const turnsEnded = async (id: string) => (await items(id)).filter((item) => item.kind === "turnEnd").length;
const idleAfter = (id: string, count: number) => wait(async () => (await turnsEnded(id)) >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle");
const cards = () => api<CardsList>("/api/bots/cards");
const state = () => api<ChannelsState>("/api/channels");
const botOf = async (kind: "telegram" | "slack") => (await state()).bots.find((bot) => bot.kind === kind);
const journal = (workId: string) => api<JournalEntry[]>(`/api/bots/journal/${workId}`);
const runOf = async (workId: string) => (await snapshot()).runs?.find((run) => run.workId === workId) ?? null;
const view = (runId: string) => api<RunView>(`/api/bots/runs/${runId}`);
const DEPLOY = "make deploy";

/** Telegram: the messages the bot sent (with their topic), as each shows now. */
const tgSent = () => tg.of("sendMessage").map((entry) => ({ id: entry.messageId ?? -1, thread: typeof entry.params.message_thread_id === "number" ? entry.params.message_thread_id : null, text: tg.shown(entry.messageId ?? -1) ?? String(entry.params.text), first: String(entry.params.text), buttons: ((entry.params.reply_markup as { inline_keyboard?: { text: string; callback_data: string }[][] } | undefined)?.inline_keyboard ?? []).flat() }));
const slackBot = () => slack.messages.filter((message) => message.bot_id);

async function project(title: string) {
  const work = await api<{ id: string }>("/api/works", "POST", { title, cwd: null });
  let page = await api<ProjectPage>(`/api/projects/${work.id}`);
  page = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${title}\n\n목표: 측정 재신청에 필요한 수정 요청서를 완성한다.\n\n시험: 범위 밖 실행\n`, baseRevision: page.note.revision })).page;
  const started = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  await idleAfter(started.session.id, 1);
  const first = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  await api(`/api/bots/proposals/${started.proposal.id}/answers`, "POST", { questionId: "end", answer: "수정 완료 확인까지", hash: first.proposal.revisions.at(-1)!.hash });
  await idleAfter(started.session.id, 2);
  return work.id;
}

try {
  await tg.start();
  await slack.start();
  await startGateway();

  // 1. Both messengers, paired as a person does.
  await api("/api/channels/telegram/bots", "POST", { token: FAKE_TOKEN });
  await api("/api/channels/slack/bots", "POST", { botToken: FAKE_BOT_TOKEN, appToken: FAKE_APP_TOKEN, appName: "Workbench 노트북" });
  const link = await api<{ link: string }>(`/api/channels/telegram/bots/${tg.botId}/pairing`, "POST", {});
  tg.message(`/start ${new URL(link.link).searchParams.get("start")}`);
  await wait(async () => Boolean((await botOf("telegram"))?.pairing.request));
  await api(`/api/channels/telegram/bots/${tg.botId}/pairing/${(await botOf("telegram"))!.pairing.request!.id}`, "POST", { approve: true });
  await api(`/api/channels/slack/bots/${slack.botId}/pairing`, "POST", {});
  slack.message("연결");
  await wait(async () => Boolean((await botOf("slack"))?.pairing.request));
  await api(`/api/channels/slack/bots/${slack.botId}/pairing/${(await botOf("slack"))!.pairing.request!.id}`, "POST", { approve: true });
  check("both messengers paired", await wait(async () => (await state()).bots.every((bot) => bot.bindings.length === 1)));
  const level = await api<Record<string, string>>("/api/channels/command");
  check("the command level is 전부 on both by default", level.telegram === "all" && level.slack === "all", JSON.stringify(level));

  const workA = await project("HNMR 재도전 준비");
  const workB = await project("MFT 측정 재신청");
  const plansCame = await wait(async () => (await cards()).cards.filter((card) => card.kind === "plan_approval").length >= 2);
  const plans = (await cards()).cards.filter((card) => card.kind === "plan_approval");
  check("two plan cards; each reached both messengers", plansCame && await wait(() => tgSent().filter((entry) => entry.buttons.some((button) => button.text === "승인")).length >= 2 && slackBot().filter((message) => JSON.stringify(message.blocks ?? []).includes("\"승인\"")).length >= 2));
  // STEP 2c: one message per plan (no 0.5.7 proposal message beside the card for a plan that is not case-born).
  check("…one message per plan per messenger", tg.of("sendMessage").filter((call) => String(call.params.text).includes("이런 프로젝트를 만들까요?") || String(call.params.text).includes("이런 팀을 넣을까요?")).length === 0);
  // Each plan approved from the card as it is NOW (approving one may change what the other shows, e.g. its readiness).
  for (const id of plans.map((plan) => plan.id)) {
    await wait(async () => {
      const now = (await cards()).cards.find((card) => card.id === id);
      if (!now) return true;
      const done = await call(`/api/bots/cards/${encodeURIComponent(id)}/decide`, "POST", { choiceId: "approve", revision: now.revision });
      return done.status === 200;
    }, 60_000);
  }
  check("approved at the PC → the messenger copies say so, buttons gone", await wait(() => tgSent().filter((entry) => entry.text.startsWith("정함: 승인 (PC에서")).length >= 2 && slackBot().filter((message) => message.text.startsWith("정함: 승인 (PC에서")).length >= 2));
  const runA = await wait(async () => Boolean(await runOf(workA))) ? (await runOf(workA))!.id : "";
  const runB = await wait(async () => Boolean(await runOf(workB))) ? (await runOf(workB))!.id : "";
  check("both runs started", Boolean(runA && runB));

  // 2. A's hold: in A's topic (Telegram), in the run's thread (Slack); decided in Telegram with 범위에 추가.
  const holdA = await wait(async () => (await cards()).cards.some((card) => card.kind === "hold" && card.subject.runId === runA), 240_000);
  const listA = await cards();
  writeFileSync(join(out, "cards-hold-a.json"), JSON.stringify(listA, null, 2));
  const cardA = listA.cards.find((card) => card.kind === "hold" && card.subject.runId === runA)!;
  check("A's run holds the command outside the grant (a card)", holdA && cardA?.basis.request?.text === DEPLOY, JSON.stringify(cardA?.basis.request));
  const topicA = tg.topics.find((topic) => topic.name.includes("HNMR"));
  check("Telegram: topics turned on by Workbench, one topic for project A", tg.topicsEnabled && Boolean(topicA), JSON.stringify(tg.topics));
  const arrived = await wait(() => tgSent().some((entry) => entry.thread === topicA?.threadId && entry.first.includes(DEPLOY) && entry.buttons.some((button) => button.text === "범위에 추가")));
  const msgA = tgSent().find((entry) => entry.thread === topicA?.threadId && entry.buttons.some((button) => button.text === "범위에 추가"))!;
  const headA = tgSent().find((entry) => entry.thread === topicA?.threadId && entry.first.includes("허락 범위 밖"));
  check("…the card arrives in A's topic with the command verbatim and one button per choice", arrived && Boolean(msgA) && msgA.buttons.map((button) => button.text).join() === "이번만 허용,범위에 추가,거절", `${headA?.first.split("\n")[0]}`);
  // Finding 4: the message that carries the buttons shows the whole request (or every part before it did, in order).
  const partsA = tgSent().filter((entry) => entry.thread === topicA?.threadId && entry.id <= msgA.id && entry.id > (tgSent().filter((other) => other.thread === topicA?.threadId && other.id < msgA.id && other.buttons.length).at(-1)?.id ?? -1));
  check("…the request is shown whole, quoted, before the buttons", partsA.map((entry) => entry.first).join("\n").includes(`│ ${DEPLOY}`) && partsA.at(-1)!.id === msgA.id);
  check("…every button is a short key (callback_data ≤ 64 bytes)", msgA.buttons.every((button) => Buffer.byteLength(button.callback_data) <= 64));
  const slackCardA = await wait(() => slackBot().some((message) => message.thread_ts && message.broadcast && message.text.includes("허락 범위 밖")));
  // Security round, finding 4: the whole card (the request verbatim, quoted) in the run's thread, broadcast, buttons on it.
  check("Slack: the whole card in the run's thread (broadcast), the command whole in the message with the buttons", slackCardA && slackBot().some((message) => message.thread_ts && message.broadcast && JSON.stringify(message.blocks ?? []).includes(`│ ${DEPLOY}`) && (message.blocks ?? []).some((block) => block.type === "actions")));
  const pinned = tg.pinned.get(555) ?? [];
  check("지금 판: one pinned message in Telegram lists the waiting card", pinned.length >= 1 && (tg.shown(pinned.at(-1)!) ?? "").includes("결정을 기다리는 것"), tg.shown(pinned.at(-1) ?? -1)?.split("\n").slice(0, 3).join(" / ") ?? "");
  const button = msgA.buttons.find((entry) => entry.text === "범위에 추가")!;
  tg.press(button.callback_data, { messageId: msgA.id });
  const heldStep = cardA.subject.stepId;
  const goes = await wait(async () => !(await cards()).cards.some((card) => card.id === cardA.id) && (await view(runA)).run.steps.some((step) => step.id === heldStep && step.state !== "waiting_person"));
  check("범위에 추가 in Telegram → the run goes on", goes, (await view(runA)).run.steps.map((step) => `${step.seq}:${step.state}`).join(" "));
  check("…the Telegram message is edited to what was decided, its buttons gone", await wait(() => (tg.shown(msgA.id) ?? "").startsWith("정함: 범위에 추가 (텔레그램에서")), tg.shown(msgA.id) ?? "");
  check("…the Slack copy is edited the same way", await wait(() => slackBot().some((message) => message.text.startsWith("정함: 범위에 추가 (텔레그램에서") && !(message.blocks ?? []).some((block) => block.type === "actions"))));
  const journalA = await journal(workA);
  writeFileSync(join(out, "journal-a.json"), JSON.stringify(journalA, null, 2));
  check("…the journal says 「텔레그램에서 정함」", journalA.some((entry) => (entry.decision ?? "").includes("텔레그램에서 정함")), journalA.filter((entry) => entry.decision).map((entry) => entry.decision).join(" | "));

  // 3. B's hold, decided in Slack in the run's thread.
  const holdB = await wait(async () => (await cards()).cards.some((card) => card.kind === "hold" && card.subject.runId === runB), 240_000);
  const cardB = (await cards()).cards.find((card) => card.kind === "hold" && card.subject.runId === runB)!;
  check("B's run holds the command too", holdB && cardB?.basis.request?.text === DEPLOY);
  // A's run thread is the one whose card was decided in Telegram; B's card is the open one in another thread.
  const threadA = slackBot().find((message) => message.text.startsWith("정함: 범위에 추가 (텔레그램에서"))?.thread_ts;
  const isB = (message: (typeof slack.messages)[number]) => Boolean(message.thread_ts && message.thread_ts !== threadA && message.text.includes(DEPLOY) && (message.blocks ?? []).some((block) => block.type === "actions"));
  const slackB = await wait(() => slackBot().some(isB));
  const messageB = slackBot().find(isB)!;
  check("Slack: B's card in B's own run thread, the command whole in the message with the buttons (plain_text)", slackB && Boolean(messageB) && messageB.thread_ts !== threadA && JSON.stringify(messageB.blocks).includes(`│ ${DEPLOY}`) && JSON.stringify(messageB.blocks).includes("plain_text"));
  // Finding 3: 멈춤 → 이어 in B's thread; the same card comes back with live buttons (a new message).
  const before = slackBot().filter(isB).length;
  slack.message("멈춤", { thread: messageB.thread_ts! });
  check("멈춤 in B's thread pauses B (its card leaves; its message says so)", await wait(async () => Boolean((await view(runB)).run.paused) && slackBot().some((message) => message.ts === messageB.ts && !(message.blocks ?? []).some((block) => block.type === "actions"))));
  slack.message("이어", { thread: messageB.thread_ts! });
  check("…이어: the card is shown again with live buttons", await wait(async () => !(await view(runB)).run.paused && slackBot().filter(isB).length >= Math.max(1, before)));
  const liveB = slackBot().filter(isB).at(-1)!;
  // One button per row: each row is its own actions block.
  const elements = (liveB.blocks ?? []).filter((block) => block.type === "actions").flatMap((block) => (block as { elements: { text: { text: string }; value: string }[] }).elements);
  slack.press(elements.find((element) => element.text.text === "범위에 추가")!.value, { messageTs: liveB.ts });
  check("범위에 추가 in Slack → the run goes on", await wait(async () => !(await cards()).cards.some((card) => card.id === cardB.id)));
  check("…the journal says 「Slack에서 정함」", await wait(async () => (await journal(workB)).some((entry) => (entry.decision ?? "").includes("Slack에서 정함"))));
  const boardCount = () => Number(/결정을 기다리는 것 (\d+)건/.exec(tg.shown((tg.pinned.get(555) ?? [-1]).at(-1)!) ?? "")?.[1] ?? -1);
  check("지금 판 follows the list (its count equals the PC list's)", await wait(async () => boardCount() === (await cards()).cards.length, 60_000), `${boardCount()} vs ${(await cards()).cards.length}`);

  // 4. 멈춰 / 이어 in a run's place.
  // Finding 1: the chat's stop word (/stop) said in A's topic: heard first, the chat's work stops and A pauses.
  tg.message("/stop", { thread: topicA!.threadId });
  check("/stop in A's topic pauses A with the gateway's line", await wait(async () => Boolean((await view(runA)).run.paused) && tgSent().some((entry) => entry.thread === topicA!.threadId && entry.first.startsWith("멈춘 동안"))));
  tg.message("이어", { thread: topicA!.threadId });
  check("이어 in A's topic goes on", await wait(async () => !(await view(runA)).run.paused && tgSent().some((entry) => entry.thread === topicA!.threadId && entry.first.startsWith("이어 갑니다"))));
  const threadB = messageB.thread_ts!;
  slack.message("정지", { thread: threadB });
  check("정지 (the stop word) in B's Slack thread pauses B", await wait(async () => Boolean((await view(runB)).run.paused)));
  slack.message("이어", { thread: threadB });
  check("이어 in B's Slack thread goes on", await wait(async () => !(await view(runB)).run.paused));
  writeFileSync(join(out, "journal-b.json"), JSON.stringify(await journal(workB), null, 2));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  writeFileSync(join(out, "telegram-calls.json"), JSON.stringify(tg.calls.map((call) => ({ method: call.method, params: call.params })), null, 2));
  writeFileSync(join(out, "slack-messages.json"), JSON.stringify(slack.messages, null, 2));
  await stopGateway();
  await tg.stop();
  await slack.stop();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
