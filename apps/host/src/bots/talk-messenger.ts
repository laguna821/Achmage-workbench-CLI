import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { Expert, TalkTopic } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { ChannelExtension, ChannelMessage, ChannelReach, MessagePlace } from "../channels/core.ts";
import type { Binding, ButtonRow, ChannelStore } from "../channels/store.ts";
import type { ChannelAdapter, Inbound } from "../channels/types.ts";
import type { TalkMessageRow, TalkStore } from "./talk-store.ts";
import type { TalkService } from "./talk-service.ts";
import { TALK_LABEL, TALK_LINES, invitationText } from "./talk-text.ts";

// 커피챗 in the messenger (0.5.8 52a, plan § 5.10): a module joined to the channel core beside the credential store's
// and the proposals' (channels/extensions.ts).
//
//  - An invitation the attention number admitted goes to every paired chat (held while a chat is paused or locked):
//    who, which kind, the title, the sentences, the evidence names; [이야기하기] [다음에]. When the topic is answered
//    anywhere or lapses, every message of it is edited to say so and its buttons retire (no old button stays live).
//  - 이야기하기 opens the talk in the expert's place and moves this chat's pointer to it (as 「이 대화로 들어가기」 does):
//    the gateway's opening goes through the chat (the answer comes back here), and every next line of the chat goes to
//    the talk — 0.5.7's way of asking an expert from the remote, kept in one place.
//  - "남겨" (typed while the chat is in a talk, or the [남겨] button) keeps the note (내 말 남기기): the person's own
//    sentences only. "해 보자" from the messenger: the [해 보자] button under the kept note's line (the person's press).
//
// A press reaches this module only as a button row of the core's own table (owner, chat, gate, one press, not expired:
// checked by the core); the row's data must name this module's own row and its topic.

const KIND = { take: "talk-take", later: "talk-later", never: "talk-never-revive", keep: "talk-keep", project: "talk-project" } as const;
const KINDS = new Set<string>(Object.values(KIND));
const BUTTON_TTL = 4 * 86_400_000;
const KEEP_WORDS = /^\s*(남겨|남겨\s*줘|남겨\s*주세요|남겨줘|남기기)\s*[.!。]?\s*$/;

type Data = { o?: string; t?: string; k?: string };

export type TalkMessengerDeps = {
  talk: TalkService;
  store: TalkStore;
  channels: ChannelStore;
  expert: (id: string) => Expert | null;
  noteSuppressed?: (path: string) => boolean;
  /** The chat's pointer moves to the talk (channels/core.ts `setPointer`). */
  setPointer: (bindingId: string, sessionId: string) => void;
  scrub: (text: string) => string;
  now?: () => number;
};

export class TalkMessenger implements ChannelExtension {
  private readonly deps: TalkMessengerDeps;
  /** Set by the gateway once the revived-note service is available. */
  neverRevived: ((topicId: string) => unknown) | null = null;
  private reach: ChannelReach | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(deps: TalkMessengerDeps) { this.deps = deps; }

  /**
   * 0.5.8 51c STEP 2b: where an expert's messages go in a chat (the expert's Telegram topic; the mobile module's
   * `placeTarget`), wired in main.ts. Absent or null: the chat's main line, as before.
   */
  place: ((bindingId: string, expertId: string) => Promise<MessagePlace | null>) | null = null;
  private async whereFor(bindingId: string, expertId: string): Promise<MessagePlace | null> {
    try { return (await this.place?.(bindingId, expertId)) ?? null; } catch { return null; }
  }

  private now() { return this.deps.now?.() ?? Date.now(); }
  private get store() { return this.deps.store; }

  private serial<T>(run: () => Promise<T> | T): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Everything started so far has settled (tests and the rig). */
  async idle() { for (let round = 0; round < 4; round += 1) { await this.chain; await new Promise((done) => setTimeout(done, 1)); } }

  attach(reach: ChannelReach) { this.reach = reach; }

  private bindings(): Binding[] { return this.deps.channels.bindings().filter((binding) => !binding.revokedAt); }

  /** The talk service's hook: an admitted invitation goes out; an answered or lapsed topic's messages are closed. */
  topicChanged(topic: TalkTopic) {
    void this.serial(async () => {
      if (topic.state === "invited") { if (topic.messenger) await this.invite(topic); return; }
      const suppressed = topic.state === "set_aside" && topic.note && this.deps.noteSuppressed?.(topic.note.path);
      const line = suppressed ? "이 노트는 다시 제안하지 않습니다." : topic.state === "taken" ? TALK_LINES.takenElsewhere : topic.state === "set_aside" ? TALK_LINES.later : TALK_LINES.lapsed;
      for (const row of this.store.messagesOf(topic.id)) await this.close(row, line);
    }).catch((error: unknown) => console.error("talk messenger:", error instanceof Error ? error.message : error));
  }

  private async invite(topic: TalkTopic, only?: Binding) {
    const sent = this.store.messagesOf(topic.id);
    for (const binding of only ? [only] : this.bindings()) {
      if (sent.some((row) => row.bindingId === binding.id && row.state !== "held")) continue;
      const existing = sent.find((row) => row.bindingId === binding.id);
      const at = this.now();
      const row: TalkMessageRow = existing ?? { id: randomUUID(), topicId: topic.id, bindingId: binding.id, messenger: binding.kind, messageId: null, state: "sending", line: null, createdAt: at, updatedAt: at };
      if (!existing) this.store.addMessage(row);
      await this.deliver(row, topic);
    }
  }

  private async deliver(row: TalkMessageRow, topic: TalkTopic) {
    const reach = this.reach;
    const expert = this.deps.expert(topic.expertId);
    const text = invitationText(topic, expert?.name ?? "전문가", this.deps.scrub);
    const key = `talk:${row.id}`;
    const data = { o: row.id, t: topic.id };
    const to = await this.whereFor(row.bindingId, topic.expertId);
    const buttons: NonNullable<ChannelMessage["buttons"]> = [[{ label: TALK_LABEL.take, kind: KIND.take, set: "talk", ttl: BUTTON_TTL, data }, { label: TALK_LABEL.later, kind: KIND.later, set: "talk", ttl: BUTTON_TTL, data }]];
    if (topic.note && this.neverRevived) buttons.push([{ label: "이 노트 다시 제안하지 않기", kind: KIND.never, set: "talk", ttl: BUTTON_TTL, data }]);
    const messageId = reach?.running ? await reach.say(row.bindingId, key, { text, ...(to ? { to } : {}), buttons, group: { sessionId: `talk:${row.id}` } }) : null;
    const state = reach?.sent(key) ?? null;
    const next: TalkMessageRow["state"] = messageId || state === "sent" ? "sent" : state === "unknown" || state === "sending" ? "unknown" : state === "undeliverable" ? "undeliverable" : "held";
    this.store.updateMessage(row.id, { state: next, ...(messageId ? { messageId } : {}) }, this.now());
    if (reach && messageId) reach.audit(reach.binding(row.bindingId)!, "talk.invite", { target: topic.id });
  }

  private async close(row: TalkMessageRow, line: string) {
    if (row.state === "closed") return;
    const at = this.now();
    this.store.updateMessage(row.id, { state: "closed", line }, at);
    if (row.messageId) {
      this.deps.channels.retireMessage(row.bindingId, row.messageId, at);
      const topic = this.store.topic(row.topicId);
      await this.reach?.edit(row.bindingId, row.messageId, `${topic ? `「${topic.title}」\n` : ""}${line}`);
    }
  }

  /** A chat opened again: its held invitations go now, if still invited. */
  async reopened(binding: Binding) {
    await this.serial(async () => {
      for (const row of this.store.messagesIn(["held"])) {
        if (row.bindingId !== binding.id) continue;
        const topic = this.store.topic(row.topicId);
        if (!topic || topic.state !== "invited" || topic.lapseAt <= this.now()) { this.store.updateMessage(row.id, { state: "closed" }, this.now()); continue; }
        await this.deliver(row, topic);
      }
    });
  }

  /** "남겨" typed while the chat is in a talk. Every other line is not this module's. */
  async message(_adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>): Promise<boolean> {
    if (event.files.length || !KEEP_WORDS.test(event.text)) return false;
    const fresh = this.deps.channels.binding(binding.id) ?? binding;
    const talk = fresh.pointerSessionId ? this.deps.talk.talkOfSession(fresh.pointerSessionId) : null;
    if (!talk) return false;
    await this.serial(() => this.keep(binding, talk.id, (text) => reply(text, "talk-keep")));
    return true;
  }

  private async keep(binding: Binding, talkId: string, say: (text: string) => Promise<unknown>) {
    try {
      const note = this.deps.talk.keep(talkId);
      this.reach?.audit(binding, "talk.keep", { target: talkId, result: note.where });
      const where = note.where === "vault" ? "볼트의 받은편지함" : "전문가의 폴더";
      await this.reach?.say(binding.id, `talk-kept:${talkId}:${note.path}`, {
        text: `노트를 남겼습니다(${where}): ${basename(note.path)}\n내 말 ${note.mine}개를 그대로 옮겼고, AI의 정리는 따로 표시했습니다${note.summary ? "" : "(이번에는 정리가 없습니다)"}. 아래 세 질문은 비워 두었습니다.\n해 보고 싶어지면 [해 보자]를 누르세요. 누르지 않으면 아무 일도 생기지 않습니다.`,
        buttons: [[{ label: "해 보자", kind: KIND.project, set: `talk-project:${talkId}`, ttl: BUTTON_TTL, data: { k: talkId } }]],
      });
    } catch (error) {
      await say(error instanceof HttpError || error instanceof Error ? error.message : String(error));
    }
  }

  async button(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "button" }>, row: ButtonRow): Promise<boolean> {
    if (!KINDS.has(row.kind)) return false;
    const data = (row.data ? JSON.parse(row.data) : {}) as Data;
    const ack = (note?: string) => adapter.ackButton(event.ackHandle, note).catch(() => undefined);
    const reply = (text: string, part = "0") => this.reach?.reply(binding.id, `ack:talk:${event.eventId}:${part}`, text) ?? Promise.resolve(null);
    await this.serial(async () => {
      if (row.kind === KIND.keep || row.kind === KIND.project) {
        const talk = data.k ? this.store.talk(data.k) : null;
        if (!talk) { await ack(TALK_LINES.noTalk); return; }
        if (row.kind === KIND.keep) { await ack(); await this.keep(binding, talk.id, (text) => reply(text)); return; }
        await ack("계획을 시작합니다");
        try {
          const started = await this.deps.talk.project(talk.id, {}, { kind: "messenger", bindingId: binding.id });
          this.reach?.audit(binding, "talk.project", { target: talk.id, result: started.proposalId });
          await reply(started.again ? "이미 이 이야기로 계획을 세우는 중입니다." : "이 이야기를 자료로 크리에이터가 계획을 세우기 시작했습니다. 계획이 준비되면 알려 드립니다. 만들지는 계획을 보고 정하시면 됩니다.");
        } catch (error) { await reply(error instanceof Error ? error.message : String(error)); }
        return;
      }
      const own = data.o ? this.store.message(data.o) : null;
      if (!own || own.bindingId !== binding.id || own.topicId !== data.t) { await ack(TALK_LINES.gone); return; }
      if (row.kind === KIND.never) {
        const topic = this.store.topic(own.topicId);
        if (!topic?.note || topic.state !== "invited" || topic.lapseAt <= this.now() || !this.neverRevived) { await ack(TALK_LINES.gone); return; }
        this.neverRevived(topic.id);
        this.reach?.audit(binding, "talk.never-revive", { target: topic.id });
        await ack("이 노트는 다시 제안하지 않습니다.");
        return;
      }
      if (row.kind === KIND.later) {
        const topic = this.deps.talk.setAside(own.topicId);
        this.reach?.audit(binding, "talk.later", { target: topic.id });
        await ack(TALK_LINES.later);
        return;
      }
      // 이야기하기
      let taken;
      try { taken = await this.deps.talk.take(own.topicId, { kind: "messenger", bindingId: binding.id }); } catch (error) {
        await ack(error instanceof Error ? error.message.slice(0, 180) : TALK_LINES.gone);
        return;
      }
      await ack("이야기를 시작합니다");
      this.reach?.audit(binding, "talk.take", { target: taken.topic.id, sessionId: taken.talk.sessionId });
      if (!taken.opened) { await reply(TALK_LINES.takenElsewhere); return; }
      try { this.deps.setPointer(binding.id, taken.talk.sessionId); } catch (error) { await reply(error instanceof Error ? error.message : String(error)); return; }
      const to = await this.whereFor(binding.id, taken.talk.expertId);
      await this.reach?.say(binding.id, `talk-taken:${taken.talk.id}`, { text: TALK_LINES.taken, ...(to ? { to } : {}), buttons: [[{ label: TALK_LABEL.keep, kind: KIND.keep, set: `talk-keep:${taken.talk.id}`, ttl: BUTTON_TTL, data: { k: taken.talk.id } }]] });
      // The gateway's opening, through the chat: the expert's first words come back here.
      const requestId = this.deps.talk.openingId(taken.talk);
      void this.reach?.continueWith(binding.id, taken.talk.sessionId, requestId, this.deps.talk.openingText(taken.talk));
    });
    return true;
  }
}
