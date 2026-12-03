import { AMEND_WORDS, messengerMay, type ChannelKind, type MessengerCommand, type Session, type WorkflowRun } from "@workbench/contracts";
import type { ChannelExtension, ChannelReach, MessagePlace } from "../channels/core.ts";
import type { MobileStore, PlaceRow } from "../channels/cardmsg-store.ts";
import type { Binding } from "../channels/store.ts";
import type { ChannelAdapter, Inbound } from "../channels/types.ts";
import type { AmendService } from "./amend-service.ts";
import type { BotStore } from "./store.ts";

// 0.5.8 unit 55a (rule 16, plan § 5.10 「남은 계획 고치기(B3) — 그 줄기에서 크리에이터와 이야기 → 새 판의 제안 메시지 → 승인」).
// A module joined to the channel core BEFORE the mobile command module (as the ask unit's is), so its own line is seen first:
//
//  - In a run's 줄기 (its Telegram topic / the project's topic, its Slack thread, a reply to one of its cards) the person
//    types 「남은 계획 고치기: …」 → the creator is called back for that run with that line (entrance amend; the same as
//    the PC's key, not focused on the PC). Said again while that creator still interviews, the line goes on to its
//    conversation (`continueWith`), and the creator's answer comes back in the run's place (`answerPlace`).
//  - The new revision arrives as the amended plan's card (amend-cards.ts: 바뀌는 것 and the grant's lines apart) through
//    the mobile module; approving it there applies it (the card's revision binds the lines; the place is the messenger).
// Starting a creator acts, so it needs the level 전부 (contracts `messengerMay`, "decide").

/** 「남은 계획 고치기: …」 → what follows (empty when nothing does); null: not this module's line. */
export function amendWords(line: string): string | null {
  const text = line.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  const found = new RegExp(`^${AMEND_WORDS}(?=$|[\\s:：])[\\s:：]*`).exec(text);
  return found ? text.slice(found[0].length).trim() : null;
}

export type AmendMessengerDeps = {
  amend: AmendService;
  bots: BotStore;
  store: MobileStore;
  runs: () => WorkflowRun[];
  level: (kind: ChannelKind) => MessengerCommand;
  sessions: () => ReadonlyMap<string, Session>;
};

export const AMEND_HELP = `「${AMEND_WORDS}: 고칠 것」처럼 한 줄로 보내 주세요(예: 「${AMEND_WORDS}: 3단계는 빼고 요약을 한 쪽으로」). 크리에이터가 고친 판을 쓰면 승인할 카드가 이 자리로 옵니다.`;

export class AmendMessenger implements ChannelExtension {
  private readonly deps: AmendMessengerDeps;
  private reach: ChannelReach | null = null;
  constructor(deps: AmendMessengerDeps) { this.deps = deps; }

  attach(reach: ChannelReach) { this.reach = reach; }

  private placeOfLine(binding: Binding, event: Extract<Inbound, { type: "message" }>): { place: PlaceRow | null; runId: string | null } {
    const store = this.deps.store;
    const chatId = event.chat.chatId;
    const card = event.replyTo ? store.byMessage(binding.id, event.replyTo, event.chat.chatId) : event.thread ? store.byMessage(binding.id, event.thread, event.chat.chatId) : null;
    let place = event.thread ? store.placeByRef(binding.id, event.thread, chatId) : null;
    if (!place && chatId !== binding.chatId) place = store.channelPlace(chatId);
    const origin = store.originAt(binding.id, chatId, event.thread, event.replyTo);
    return { place, runId: card?.card.runId ?? origin?.runId ?? null };
  }

  /** The live run a line is about: its card's run, the run's thread, the project's one live run. */
  private runOf(place: PlaceRow | null, cardRun: string | null): WorkflowRun | null | "none" {
    const live = this.deps.runs().filter((run) => run.state !== "done" && run.state !== "cancelled");
    if (cardRun) return live.find((run) => run.id === cardRun) ?? "none";
    if (place?.key.startsWith("run:")) return live.find((run) => run.id === place.key.slice(4)) ?? "none";
    if (place?.key.startsWith("project:")) {
      const of = live.filter((run) => run.workId === place.key.slice(8));
      return of.length === 1 ? of[0]! : "none";
    }
    return null;
  }

  private async start(binding: Binding, run: WorkflowRun, rest: string, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>) {
    if (!messengerMay(this.deps.level(binding.kind), "answer")) { await reply("이 메신저의 지휘는 「읽기와 세우기만」이라 계획을 고치는 일은 PC에서 합니다.", "amend"); return; }
    if (!rest) { await reply(AMEND_HELP, "amend"); return; }
    try {
      const requestId = `amend-m:${binding.kind}:${binding.botId}:${event.eventId}`;
      const thread = binding.kind === "slack" ? event.thread ?? event.messageId : event.thread;
      const replyTo = binding.kind === "telegram" ? event.messageId ?? event.replyTo : undefined;
      const to = { chatId: event.chat.chatId, ...(thread ? { thread } : {}), ...(replyTo ? { replyTo } : {}) };
      const channel = { origin: { channel: binding.kind, bindingId: binding.id }, requestId,
        remember: (sessionId: string, id: string) => this.deps.store.keepCreatorPlace(binding.id, sessionId, id, to) };
      const started = await this.deps.amend.startFrom(binding.kind, run.id, rest, "messenger", channel);
      this.reach?.audit(binding, "amend", { target: run.id, sessionId: started.sessionId });
      if (started.continued) {
        channel.remember(started.sessionId, requestId);
        await this.reach?.continueWith(binding.id, started.sessionId, requestId, rest);
      }
      else await reply(started.line, "amend");
    } catch (error) {
      await reply(error instanceof Error ? error.message : String(error), "amend");
    }
  }

  async placed(_adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>): Promise<boolean> {
    if (event.files.length || event.forwarded) return false;
    const rest = amendWords(event.text);
    if (rest === null || this.deps.level(binding.kind) === "off") return false;
    const { place, runId } = this.placeOfLine(binding, event);
    const run = this.runOf(place, runId);
    if (run === null) return false;
    if (run === "none") { await reply("여기서 고칠 돌고 있는 일감이 없습니다(끝났거나 이 자리의 일감이 여럿입니다). 그 일감의 자리에서 보내 주세요.", "amend"); return true; }
    await this.start(binding, run, rest, event, reply);
    return true;
  }

  /** On the DM's main line: taken only when exactly one run is live (else: where to say it). */
  async message(_adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>): Promise<boolean> {
    if (event.files.length || event.forwarded) return false;
    const rest = amendWords(event.text);
    if (rest === null || this.deps.level(binding.kind) === "off") return false;
    const live = this.deps.runs().filter((run) => run.state !== "done" && run.state !== "cancelled");
    if (live.length !== 1) { await reply(live.length ? `돌고 있는 일감이 ${live.length}개입니다. 고칠 일감의 자리(주제 · 스레드)에서 보내 주세요.` : "돌고 있는 일감이 없습니다.", "amend"); return true; }
    await this.start(binding, live[0]!, rest, event, reply);
    return true;
  }

  /** The creator's answer of an amend started from a run goes to that run's place in this chat. */
  answerPlace(binding: Binding, sessionId: string, requestId?: string): MessagePlace | null {
    const source = requestId ? this.deps.store.creatorPlace(binding.id, sessionId, requestId) : null;
    if (source) return source;
    const proposalId = this.deps.sessions().get(sessionId)?.creator?.proposalId;
    const record = proposalId ? this.deps.bots.record(proposalId) : null;
    const runId = record?.entrance === "amend" ? record.reentry?.runId ?? null : null;
    if (!runId || !record?.workId) return null;
    const store = this.deps.store;
    if (binding.kind === "slack") {
      const row = store.placeRow(binding.id, `run:${runId}`);
      return row?.ref ? { ...(row.chatId !== binding.chatId ? { chatId: row.chatId } : {}), thread: row.ref } : null;
    }
    const row = store.placeRow(binding.id, `project:${record.workId}`);
    if (row?.kind === "topic" && row.ref) return { thread: row.ref };
    return row?.last ? { replyTo: row.last } : null;
  }
}
