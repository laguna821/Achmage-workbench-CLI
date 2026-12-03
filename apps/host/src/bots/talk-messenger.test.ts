import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { FakeAdapter } from "../channels/fake-adapter.ts";
import { pairOn } from "./offer-kit.ts";
import { LAPSE_MS } from "./talk-rules.ts";
import { talkCommands } from "./talk-tool.ts";
import { KEEP_AI_HEADING, KEEP_MINE_HEADING, OPENING_ENGINE, TALK_LABEL, TALK_LINES } from "./talk-text.ts";
import { cleanTalkKits, expertWithDesk, settleTalk, talkKit, userItems, type TalkKit } from "./talk-kit.ts";

// § 5.10 커피챗 in the messenger (Telegram and Slack, the in-memory messengers): the invitation, 이야기하기 continuing the
// talk in that chat, 남겨, 다음에, lapse (the message closes, its buttons die), the attention number across kinds with the
// exemption (HC-26's second half), long answers split and never cut.

afterEach(async () => { await cleanTalkKits(); });

const SLACK_USER = "U0PERSON";
const userOf = (adapter: FakeAdapter) => (adapter.kind === "slack" ? SLACK_USER : "555");

async function started(options: { slack?: boolean; frequency?: "weekly" | "daily_short" } = {}) {
  const kit = await talkKit(options.slack ? { slack: true } : {});
  await pairOn(kit, kit.telegram);
  if (kit.slack) await pairOn(kit, kit.slack, SLACK_USER);
  const { expert, desk } = expertWithDesk(kit);
  kit.wire.talk.setFrequency(expert.id, options.frequency ?? "weekly");
  return { kit, expert, desk };
}

async function offerTopic(kit: TalkKit, sessionId: string, title = "MFT는 정말 짧아야 할까") {
  const out = await talkCommands(() => kit.wire.talk).talk!.run({ sessionId, args: ["offer", "--kind", "counter", "--title", title, "--body", "지난 학기 사례에서 긴 개입이 더 나았던 때가 있었습니다. 그 사례가 지금 생각과 부딪힙니다.", "--evidence", "강의 계획서", "--evidence", "MFT 노트"], input: "" });
  await settleTalk(kit);
  return out;
}

const invitations = (adapter: FakeAdapter) => adapter.sent.filter((entry) => entry.chat.chatId === userOf(adapter) && entry.out.text.includes("이야깃거리를 가져왔습니다"));
const press = async (kit: TalkKit, adapter: FakeAdapter, label: string) => {
  const found = adapter.buttonOf(label, userOf(adapter));
  await adapter.deliver(adapter.press(found.token, { userId: userOf(adapter), messageId: found.messageId }));
  await settleTalk(kit);
  return found;
};
const say = async (kit: TalkKit, adapter: FakeAdapter, text: string) => { await adapter.deliver(adapter.message(text, { userId: userOf(adapter) })); await settleTalk(kit); };

describe("the invitation in the messenger", () => {
  it("goes to every paired chat: who, kind, title, sentences, evidence names; [이야기하기] [다음에]", async () => {
    const { kit, desk } = await started({ slack: true });
    await offerTopic(kit, desk.id);
    for (const adapter of [kit.telegram, kit.slack!]) {
      const [message] = invitations(adapter);
      expect(message, adapter.kind).toBeDefined();
      expect(message!.out.text).toContain("전문가 「MFT 연구 전문가」가 이야깃거리를 가져왔습니다 · 반례");
      expect(message!.out.text).toContain("「MFT는 정말 짧아야 할까」");
      expect(message!.out.text).toContain("근거: 「강의 계획서」, 「MFT 노트」");
      expect(message!.out.text).toContain(TALK_LINES.invitationFoot);
      expect(message!.out.buttons!.flat().map((button) => button.label)).toEqual([TALK_LABEL.take, TALK_LABEL.later]);
    }
    expect(kit.wire.attention.today(kit.clock.now)).toMatchObject({ said: 1, byKind: { talk_invitation: 1 } });
  });

  it("이야기하기 (Telegram): the talk opens, the chat moves into it, the opening comes back here, the person's lines go to the talk; 남겨 keeps exactly what was typed; the other chat's invitation closes", async () => {
    const { kit, desk } = await started({ slack: true });
    await offerTopic(kit, desk.id);
    await press(kit, kit.telegram, TALK_LABEL.take);
    const [talk] = kit.wire.talk.talks(null);
    expect(talk).toMatchObject({ openedVia: "messenger", state: "open" });
    const binding = kit.store.channels.bindings().find((entry) => entry.kind === "telegram")!;
    expect(kit.store.channels.binding(binding.id)!.pointerSessionId).toBe(talk!.sessionId);
    expect(kit.telegram.texts().some((text) => text.includes(TALK_LINES.taken))).toBe(true);
    // The opening reached the engine through the chat, with the talk's instructions.
    expect(kit.claude.sent.find((entry) => entry.sessionId === talk!.sessionId)!.text).toContain(OPENING_ENGINE);
    expect(userItems(kit, talk!.sessionId)[0]!.runSettings!.instructions).toContain("[커피챗 · 대화 지침 v1]");
    kit.claude.say(talk!.sessionId, "지난 학기 3주차를 떠올려 보세요. 그때 긴 개입은 왜 필요했나요?");
    kit.claude.finish(talk!.sessionId);
    await settleTalk(kit);
    expect(kit.telegram.texts().some((text) => text.includes("지난 학기 3주차를 떠올려 보세요"))).toBe(true);
    // The person answers in the chat: it goes to the talk.
    await say(kit, kit.telegram, "학생이 처음 말을 꺼내기까지 시간이 걸렸어");
    expect(userItems(kit, talk!.sessionId).map((item) => item.text)).toContain("학생이 처음 말을 꺼내기까지 시간이 걸렸어");
    kit.claude.say(talk!.sessionId, "그 시간은 개입의 일부였을까요, 개입 밖이었을까요?");
    kit.claude.finish(talk!.sessionId);
    await settleTalk(kit);
    // 남겨
    await say(kit, kit.telegram, "남겨");
    expect(kit.telegram.texts().some((text) => text.startsWith("노트를 남겼습니다(전문가의 폴더)"))).toBe(true);
    const kept = kit.wire.talk.talk(talk!.id).kept;
    expect(kept).toHaveLength(1);
    const note = readFileSync(kept[0]!, "utf8");
    const mine = note.slice(note.indexOf(`\n${KEEP_MINE_HEADING}\n`) + KEEP_MINE_HEADING.length + 2, note.indexOf(`\n${KEEP_AI_HEADING}\n`)).trim();
    expect(mine).toBe("> 학생이 처음 말을 꺼내기까지 시간이 걸렸어");
    // The Slack copy of the invitation: closed, its buttons dead.
    const slackEdit = kit.slack!.edits.find((entry) => entry.out.text.includes(TALK_LINES.takenElsewhere));
    expect(slackEdit).toBeDefined();
    await press(kit, kit.slack!, TALK_LABEL.take);
    expect(kit.wire.talk.talks(null)).toHaveLength(1);
  });

  it("이야기하기 (Slack) then [남겨] and [해 보자] by button", async () => {
    const { kit, desk } = await started({ slack: true });
    await offerTopic(kit, desk.id);
    await press(kit, kit.slack!, TALK_LABEL.take);
    const [talk] = kit.wire.talk.talks(null);
    kit.claude.finish(talk!.sessionId);
    await settleTalk(kit);
    await say(kit, kit.slack!, "그럼 3주차에 시험해 보자");
    kit.claude.finish(talk!.sessionId);
    await settleTalk(kit);
    await press(kit, kit.slack!, TALK_LABEL.keep);
    expect(kit.wire.talk.talk(talk!.id).kept).toHaveLength(1);
    const before = kit.store.bots.list(null).length;
    await press(kit, kit.slack!, "해 보자");
    expect(kit.store.bots.list(null).length).toBe(before + 1);
    expect(kit.wire.talk.talk(talk!.id).proposalId).not.toBeNull();
    expect(kit.slack!.texts(SLACK_USER).some((text) => text.includes("크리에이터가 계획을 세우기 시작했습니다"))).toBe(true);
  });

  it("다음에: set aside; every chat's message closes; nothing else happens", async () => {
    const { kit, desk } = await started({ slack: true });
    await offerTopic(kit, desk.id);
    await press(kit, kit.slack!, TALK_LABEL.later);
    expect(kit.wire.talk.topics()).toEqual([]);
    expect(kit.telegram.edits.some((entry) => entry.out.text.includes(TALK_LINES.later))).toBe(true);
    expect(kit.wire.talk.talks(null)).toEqual([]);
    await press(kit, kit.telegram, TALK_LABEL.take);
    expect(kit.wire.talk.talks(null)).toEqual([]);
  });

  it("HC-08: not answered — after three days the message says it passed, its buttons are dead, nothing is sent again", async () => {
    const { kit, desk } = await started();
    await offerTopic(kit, desk.id);
    const sentBefore = kit.telegram.sent.length;
    kit.clock.now += LAPSE_MS;
    await kit.wire.talk.tick();
    await settleTalk(kit);
    expect(kit.telegram.edits.at(-1)!.out.text).toContain(TALK_LINES.lapsed);
    await press(kit, kit.telegram, TALK_LABEL.take);
    expect(kit.wire.talk.talks(null)).toEqual([]);
    for (let index = 0; index < 6; index += 1) { kit.clock.now += 86_400_000; await kit.wire.talk.tick(); await settleTalk(kit); }
    expect(invitations(kit.telegram)).toHaveLength(1);
    expect(kit.telegram.sent.length - sentBefore).toBeLessThanOrEqual(1);
  });
});

describe("the attention number across kinds (rule 14, HC-26's second half)", () => {
  it("a case notice uses the day's one; the invitation then stays on the PC only (and lapses there); a team waiting for a decision is never dropped", async () => {
    const { kit, expert, desk } = await started();
    kit.wire.attention.setDaily(1, kit.clock.now);
    // 0.5.7's case notice (impact high: offered at once) — said first, counted.
    kit.cases.file(desk.id, { matterKey: "hnmr", title: "HNMR 수정 요청 건", summary: "업체가 회신했습니다.", impact: "high", sources: [{ kind: "message", ref: "mail-1" }] });
    await settleTalk(kit);
    expect(kit.telegram.texts().some((text) => text.includes("「HNMR 수정 요청 건」"))).toBe(true);
    expect(kit.wire.attention.today(kit.clock.now)).toMatchObject({ said: 1, byKind: { case_notice: 1 }, line: "오늘 먼저 꺼낸 말 1 / 1" });
    // The invitation: over the number — PC home list only.
    await offerTopic(kit, desk.id);
    expect(invitations(kit.telegram)).toHaveLength(0);
    expect(kit.wire.talk.topics()).toHaveLength(1);
    expect(kit.wire.talk.topics()[0]).toMatchObject({ state: "invited", messenger: false });
    expect(kit.wire.attention.today(kit.clock.now).heldBack).toBe(1);
    // The next day it is not sent either; it lapses on the PC.
    kit.clock.now += 86_400_000;
    await kit.wire.talk.tick();
    await settleTalk(kit);
    expect(invitations(kit.telegram)).toHaveLength(0);
    kit.clock.now += LAPSE_MS;
    await kit.wire.talk.tick();
    expect(kit.wire.talk.topics()).toEqual([]);
    expect(kit.wire.attention.admit("waiting_decision", kit.clock.now, "team-x:card-1")).toBe(true);
    void expert;
  });

  it("with the number at 0 nothing is said first: no case notice, no invitation on the messenger", async () => {
    const { kit, desk } = await started();
    kit.wire.attention.setDaily(0, kit.clock.now);
    kit.cases.file(desk.id, { matterKey: "k0", title: "사안 0", summary: "요약", impact: "high", sources: [{ kind: "message", ref: "mail-0" }] });
    await offerTopic(kit, desk.id);
    expect(kit.telegram.texts().some((text) => text.includes("「사안 0」"))).toBe(false);
    expect(invitations(kit.telegram)).toHaveLength(0);
    // The PC keeps both: the case's own notice, the invitation in the home list.
    expect(kit.cases.open().some((entry) => entry.title === "사안 0" && entry.notice)).toBe(true);
    expect(kit.wire.talk.topics()).toHaveLength(1);
  });
});

describe("long text", () => {
  it("an expert's long answer in a messenger talk is never cut: the head in the chat, the whole answer as a file (the core's 0.5.6 way)", async () => {
    const { kit, desk } = await started();
    await offerTopic(kit, desk.id);
    await press(kit, kit.telegram, TALK_LABEL.take);
    const [talk] = kit.wire.talk.talks(null);
    const long = Array.from({ length: 180 }, (_unused, index) => `${index + 1}번째 문장은 길게 이어지는 생각의 한 조각이며 끝까지 전해져야 합니다.`).join("\n");
    kit.claude.say(talk!.sessionId, long);
    kit.claude.finish(talk!.sessionId);
    await settleTalk(kit);
    expect(kit.telegram.texts().some((text) => text.includes("1번째 문장은"))).toBe(true);
    const file = kit.telegram.uploads.find((upload) => upload.name.endsWith("답.md"));
    expect(file).toBeDefined();
    const whole = file!.bytes.toString("utf8");
    for (let index = 1; index <= 180; index += 1) expect(whole).toContain(`${index}번째 문장은 길게 이어지는 생각의 한 조각이며 끝까지 전해져야 합니다.`);
    expect(kit.telegram.sent.every((entry) => entry.out.text.length <= 4096)).toBe(true);
  });
});

describe("0.5.8 51c STEP 2b: the invitation goes to the expert's place", () => {
  it("with a place set (the mobile module's placeTarget): the invitation and the opening go to that topic; without one, to the main line", async () => {
    const { kit, desk, expert } = await started();
    const asked: string[] = [];
    kit.wire.messenger!.place = async (bindingId, expertId) => { asked.push(`${bindingId}:${expertId}`); return { thread: "901" }; };
    await offerTopic(kit, desk.id);
    const [message] = invitations(kit.telegram);
    expect(message!.out.thread).toBe("901");
    expect(asked.every((entry) => entry.endsWith(`:${expert.id}`))).toBe(true);
    await press(kit, kit.telegram, TALK_LABEL.take);
    expect(kit.telegram.sent.find((entry) => entry.out.text === TALK_LINES.taken)?.out.thread).toBe("901");
  });
});
