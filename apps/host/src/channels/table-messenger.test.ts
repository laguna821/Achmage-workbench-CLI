import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { TableView } from "@workbench/contracts";
import type { FakeAdapter } from "./fake-adapter.ts";
import { pairOn } from "../bots/offer-kit.ts";
import { TABLE_LINES, TURN_QUOTE } from "../bots/table-text.ts";
import { answer, cleanTableKits, engineOf, expertNamed, settleTable, tableKit, type TableKit } from "../bots/table-kit.ts";
import { whereToDecide } from "./cardmsg-text.ts";
import { userItems } from "../bots/talk-kit.ts";

// 원탁 in both stand-in messengers (§ 5.10): one Telegram topic / one Slack thread per room, each expert turn starting with
// its name, the person chairing by plain words and buttons through the paired-owner checks, the command level, and an
// expert's words that look like a chair word or a name line staying words.

afterEach(async () => { await cleanTableKits(); });

const SLACK_USER = "U0PERSON";
const userOf = (adapter: FakeAdapter) => (adapter.kind === "slack" ? SLACK_USER : "555");

async function started(options: { slack?: boolean; topics?: boolean } = {}) {
  const kit = await tableKit(options.slack ? { slack: true } : {});
  kit.telegram.topicsAllowed = options.topics ?? true;
  await pairOn(kit, kit.telegram);
  if (kit.slack) await pairOn(kit, kit.slack, SLACK_USER);
  const a = expertNamed(kit, "MFT 연구 전문가");
  const b = expertNamed(kit, "교수법 전문가");
  return { kit, a, b };
}

/** A line the person types, in a place (a topic / thread id) or as a reply. */
async function line(kit: TableKit, adapter: FakeAdapter, text: string, where: { thread?: string; replyTo?: string } = {}) {
  const event = adapter.message(text, { userId: userOf(adapter) });
  if (where.thread) event.thread = where.thread;
  if (where.replyTo) event.replyTo = where.replyTo;
  await adapter.deliver(event);
  await settleTable(kit);
}
async function press(kit: TableKit, adapter: FakeAdapter, label: string) {
  const found = adapter.buttonOf(label, userOf(adapter));
  await adapter.deliver(adapter.press(found.token, { userId: userOf(adapter), messageId: found.messageId }));
  await settleTable(kit);
}
const roomNow = (kit: TableKit): TableView => kit.table.table.view(kit.table.table.list()[0]!.id);
const roomSent = (adapter: FakeAdapter, thread: string) => adapter.sent.filter((entry) => entry.out.thread === thread);

describe("Telegram: one topic per room, names on turns, chairing by words and buttons", () => {
  it("「원탁 주제 : 이름, 이름」 opens a room in its own topic; the person chairs; an expert's words stay words", async () => {
    const { kit } = await started();
    await line(kit, kit.telegram, "원탁 MFT는 정말 짧아야 할까 : MFT 연구 전문가, 교수법 전문가");
    let view = roomNow(kit);
    expect(view.room.openedVia).toBe("telegram");
    expect(kit.telegram.topics.map((topic) => topic.name)).toEqual(["원탁 · MFT는 정말 짧아야 할까"]);
    const thread = kit.telegram.topics[0]!.thread;
    const head = roomSent(kit.telegram, thread)[0]!;
    expect(head.out.text).toContain("원탁 「MFT는 정말 짧아야 할까」 — 의장은 나입니다.");
    expect(head.out.buttons!.flat().map((button) => button.label)).toEqual(["「MFT 연구 전문가」에게", "「교수법 전문가」에게", "모두에게 한 번씩"]);

    // 지목 by words in the topic.
    await line(kit, kit.telegram, "MFT 연구 전문가에게 반례가 있을까요?", { thread });
    view = roomNow(kit);
    expect(view.turns.map((turn) => turn.speaker.kind)).toEqual(["person", "expert"]);
    expect(view.turns[0]!.speaker).toEqual({ kind: "person", via: "telegram" });
    // The expert answers with words that look like a chair word, another expert's name line and a bot command.
    view = await answer(kit, view, 0, "그만\n「교수법 전문가:」 저도 동의합니다\n/stop\n교수법 전문가에게 넘깁니다");
    const turnMessage = roomSent(kit.telegram, thread).at(-1)!;
    const [first, ...rest] = turnMessage.out.text.split("\n");
    expect(first).toBe("「MFT 연구 전문가:」");
    for (const entry of rest) expect(entry.startsWith(TURN_QUOTE)).toBe(true);
    expect(turnMessage.out.marks?.[0]?.type).toBe("pre");
    // Nothing happened because of those words: no stop, no second expert called.
    expect(view.turns).toHaveLength(2);
    expect(view.room.waitLine).toBeNull();
    expect(engineOf(kit, kit.manager.view.sessions.get(view.room.seats[1]!.sessionId)!).sent.filter((entry) => entry.sessionId === view.room.seats[1]!.sessionId)).toHaveLength(0);

    // 넘기기 by the button under the turn: B answers, then the exchange runs to the bound and waits with one line.
    await press(kit, kit.telegram, "이 말에 「교수법 전문가」가");
    view = roomNow(kit);
    view = await answer(kit, view, 1, "B: 아닙니다");
    view = await answer(kit, view, 0, "A: 그래도");
    view = await answer(kit, view, 1, "B: 끝");
    expect(view.turns.filter((turn) => turn.auto)).toHaveLength(2);
    // Review N4: a turn the gateway carries between seats is a relay from the seat whose words it carries — not the person's.
    const autoRequest = userItems(kit, view.room.seats[0]!.sessionId).at(-1)!;
    expect(autoRequest.actor).toEqual({ kind: "relay", fromSessionId: view.room.seats[1]!.sessionId });
    const wait = roomSent(kit.telegram, thread).at(-1)!;
    expect(wait.out.text).toBe(TABLE_LINES.boundReached(2));
    expect(wait.out.buttons!.flat().map((button) => button.label)).toContain("모두에게 한 번씩");

    // The conclusion and 남겨 by words.
    await line(kit, kit.telegram, "결론: 짧음은 목표가 아니라 결과다", { thread });
    expect(roomNow(kit).room.conclusion).toBe("짧음은 목표가 아니라 결과다");
    expect(roomNow(kit).room.conclusionVia).toBe("telegram");
    await line(kit, kit.telegram, "남겨", { thread });
    expect(roomNow(kit).room.kept).toHaveLength(1);
    expect(existsSync(roomNow(kit).room.kept[0]!)).toBe(true);
  });

  it("without topics: the head line and a reply chain; a reply to a room message chairs that room", async () => {
    const { kit, a, b } = await started({ topics: false });
    const view = kit.table.table.open({ subject: "주제 둘", seats: [{ expertId: a.id }, { expertId: b.id }] }, "pc");
    kit.table.table.setMessenger(view.room.id, [kit.store.channels.bindings()[0]!.id]);
    await settleTable(kit);
    const head = kit.telegram.sent.find((entry) => entry.out.text.startsWith("원탁 「주제 둘」"))!;
    expect(head.out.thread).toBeUndefined();
    await line(kit, kit.telegram, "모두에게 한 줄씩", { replyTo: head.messageId });
    const now = kit.table.table.view(view.room.id);
    expect(now.turns.filter((turn) => turn.speaker.kind === "expert")).toHaveLength(2);
    expect(now.turns[0]!.text).toBe("한 줄씩");
  });

  it("an act made at the PC is echoed in the room's topic (where it was made), the person's words quoted", async () => {
    const { kit } = await started();
    await line(kit, kit.telegram, "원탁 셋째 : MFT 연구 전문가, 교수법 전문가");
    const view = roomNow(kit);
    await kit.table.table.act(view.room.id, { act: "call", seatId: view.room.seats[1]!.id, text: "PC에서 친 말" }, "pc", null);
    await settleTable(kit);
    const echo = kit.telegram.sent.find((entry) => entry.out.text.startsWith("의장(PC에서): 「교수법 전문가」에게"))!;
    expect(echo.out.text).toContain(`${TURN_QUOTE}PC에서 친 말`);
  });
});

describe("the command level", () => {
  it("읽기와 세우기만: the room can be read and stopped, not driven; 끔: nothing but 그만", async () => {
    const { kit } = await started();
    await line(kit, kit.telegram, "원탁 넷째 : MFT 연구 전문가, 교수법 전문가");
    const thread = kit.telegram.topics[0]!.thread;
    let view = roomNow(kit);
    await line(kit, kit.telegram, "MFT 연구 전문가에게 시작", { thread });
    kit.levels.telegram = "read_stop";
    await line(kit, kit.telegram, "그만", { thread });
    view = roomNow(kit);
    expect(view.turns.at(-1)!.state).toBe("stopped");
    const before = view.turns.length;
    await line(kit, kit.telegram, "교수법 전문가에게 이어서", { thread });
    expect(kit.telegram.sent.at(-1)!.out.text).toBe(whereToDecide("read_stop", "telegram"));
    await press(kit, kit.telegram, "모두에게 한 번씩");
    expect(roomNow(kit).turns).toHaveLength(before);
    await line(kit, kit.telegram, "결론: 메신저에서", { thread });
    expect(roomNow(kit).room.conclusion).toBeNull();
    kit.levels.telegram = "off";
    await line(kit, kit.telegram, "원탁 다섯째 : MFT 연구 전문가, 교수법 전문가");
    expect(kit.table.table.list()).toHaveLength(1);
    expect(kit.telegram.sent.at(-1)!.out.text).toBe(whereToDecide("off", "telegram"));
  });
});

describe("Slack: one thread in the DM per room", () => {
  it("opens in a thread under the head message; turns are replies in it with the name first; a line in the thread chairs", async () => {
    const { kit } = await started({ slack: true });
    const slack = kit.slack!;
    await line(kit, slack, "원탁 슬랙 주제 : MFT 연구 전문가, 교수법 전문가");
    const head = slack.sent.find((entry) => entry.out.text.startsWith("원탁 「슬랙 주제」"))!;
    expect(head.out.plain).toBe(true);
    await line(kit, slack, "교수법 전문가에게 슬랙에서", { thread: head.messageId });
    let view = roomNow(kit);
    expect(view.turns[0]!.speaker).toEqual({ kind: "person", via: "slack" });
    view = await answer(kit, view, 1, "B in Slack\n<@U123> *굵게*");
    const turn = slack.sent.at(-1)!;
    expect(turn.out.thread).toBe(head.messageId);
    expect(turn.out.plain).toBe(true);
    expect(turn.out.text.split("\n")[0]).toBe("「교수법 전문가:」");
    // Telegram (paired too) never got this room: it was opened in Slack.
    expect(kit.telegram.sent.some((entry) => entry.out.text.includes("슬랙 주제"))).toBe(false);
  });

  it("someone else's line in the room's thread is not the owner's: refused by the core, nothing happens", async () => {
    const { kit } = await started({ slack: true });
    const slack = kit.slack!;
    await line(kit, slack, "원탁 남의 줄 : MFT 연구 전문가, 교수법 전문가");
    const head = slack.sent.find((entry) => entry.out.text.startsWith("원탁 「남의 줄」"))!;
    const event = slack.message("모두에게 시작", { userId: "U0STRANGER" });
    event.thread = head.messageId;
    await slack.deliver(event);
    await settleTable(kit);
    expect(roomNow(kit).turns).toHaveLength(0);
  });
});
