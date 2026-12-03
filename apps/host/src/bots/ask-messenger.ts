import type { MessengerCommand, ChannelKind, Session, TranscriptItem, WorkflowRun } from "@workbench/contracts";
import type { ChannelExtension, ChannelReach, MessagePlace } from "../channels/core.ts";
import type { MobileStore, PlaceRow } from "../channels/cardmsg-store.ts";
import type { Binding } from "../channels/store.ts";
import type { ChannelAdapter, Inbound } from "../channels/types.ts";
import type { AskService } from "./ask-service.ts";
import { ASK_LINES } from "./ask-text.ts";

// 이 일에 대해 묻기 in the messenger (0.5.8 54b, plan § 5.10 「커피챗 · 이 일에 대해 묻기 — 대화 그대로」). A module joined to
// the channel core BEFORE the mobile command module, so a line of its own is seen first; every other line goes on to it.
//
//  - In a run's 줄기 (its Telegram project topic, its Slack run thread, a reply to one of its cards) the person types
//    「왜 …?」 or 「이 일에 대해: …」: the line goes, as the person's own request, to the run's ask conversation (the latest
//    one, the same conversation the PC lists; a new one when there is none) — the way a talk takes a chat's line
//    (`continueWith`). Asking reads, so it is allowed at every command level but 「끔」 (contracts `messengerMay`: chat).
//  - The answer comes back in that place (this module's `answerPlace`, read by the core where it sends an owed answer):
//    the engine names the places as text.
//  - When an answer named a place the record does not have, ONE line follows it, by rule: 「기록에서 찾지 못한 근거: …」.

/** 「왜 …?」 → the whole line; 「이 일에 대해: …」 → what follows. Null: not an ask. */
export function askWords(line: string): string | null {
  const text = line.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  if (/^왜(?=$|[\s?？,.!])/.test(text)) return text.length > 1 ? text : null;
  const about = /^이\s*일에\s*대해\s*[:：]\s*/.exec(text);
  if (about) { const rest = text.slice(about[0].length).trim(); return rest || null; }
  return null;
}

export type AskMessengerDeps = {
  asks: AskService;
  store: MobileStore;
  runs: () => WorkflowRun[];
  level: (kind: ChannelKind) => MessengerCommand;
  sessions: () => ReadonlyMap<string, Session>;
  items: (sessionId: string) => TranscriptItem[];
};

export class AskMessenger implements ChannelExtension {
  private readonly deps: AskMessengerDeps;
  private reach: ChannelReach | null = null;
  constructor(deps: AskMessengerDeps) { this.deps = deps; }

  attach(reach: ChannelReach) { this.reach = reach; }

  /** The place row a line was said in, and the run its card is about (the mobile module's reading of a line, its tables). */
  private placeOfLine(binding: Binding, event: Extract<Inbound, { type: "message" }>): { place: PlaceRow | null; runId: string | null } {
    const store = this.deps.store;
    const chatId = event.chat.chatId;
    const card = event.replyTo ? store.byMessage(binding.id, event.replyTo, event.chat.chatId) : event.thread ? store.byMessage(binding.id, event.thread, event.chat.chatId) : null;
    let place = event.thread ? store.placeByRef(binding.id, event.thread, chatId) : null;
    if (!place && chatId !== binding.chatId) place = store.channelPlace(chatId);
    return { place, runId: card?.card.runId ?? null };
  }

  /** The run a line is about: its card's run, the run's thread, or the project's one live run (else its latest). */
  private runOf(place: PlaceRow | null, cardRun: string | null): WorkflowRun | null | "none" {
    const runs = this.deps.runs();
    if (cardRun) return runs.find((run) => run.id === cardRun) ?? "none";
    if (place?.key.startsWith("run:")) return runs.find((run) => run.id === place.key.slice(4)) ?? "none";
    if (place?.key.startsWith("project:")) {
      const of = runs.filter((run) => run.workId === place.key.slice(8));
      const live = of.filter((run) => run.state !== "done" && run.state !== "cancelled");
      if (live.length === 1) return live[0]!;
      return [...of].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? "none";
    }
    return null;
  }

  async placed(_adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>): Promise<boolean> {
    if (event.files.length || event.forwarded) return false;
    const question = askWords(event.text);
    if (!question) return false;
    // 끔: the mobile module answers with its own line about the level.
    if (this.deps.level(binding.kind) === "off") return false;
    const { place, runId } = this.placeOfLine(binding, event);
    const run = this.runOf(place, runId);
    if (run === null) return false; // not a run's place (an expert's topic: the expert's own conversation takes it)
    if (run === "none") { await reply(ASK_LINES.noRun, "ask"); return true; }
    try {
      const before = this.deps.asks.list({ kind: "run", runId: run.id }).asks.length;
      const ask = this.deps.asks.forRun(run.id, binding.id);
      this.reach?.audit(binding, "ask", { target: run.id, sessionId: ask.sessionId });
      if (this.deps.asks.list({ kind: "run", runId: run.id }).asks.length > before) await reply(`일감 「${run.title}」에 대해 묻는 대화를 열었습니다. 이 대화는 기록을 읽기만 합니다 — 일감은 그대로 갑니다.`, "ask-opened");
      await this.reach?.continueWith(binding.id, ask.sessionId, `ask-m:${binding.kind}:${event.eventId}`, question);
    } catch (error) {
      await reply(error instanceof Error ? error.message : String(error), "ask");
    }
    return true;
  }

  /** The answer of an ask about a run goes to that run's place in this chat (its Telegram topic, its Slack thread). */
  answerPlace(binding: Binding, sessionId: string): MessagePlace | null {
    const ask = this.deps.asks.ofSession(sessionId);
    if (!ask || ask.about.kind !== "run") return null;
    const runId = ask.about.runId;
    const store = this.deps.store;
    if (binding.kind === "slack") {
      const row = store.placeRow(binding.id, `run:${runId}`);
      return row?.ref ? { ...(row.chatId !== binding.chatId ? { chatId: row.chatId } : {}), thread: row.ref } : null;
    }
    const row = store.placeRow(binding.id, `project:${ask.workId}`);
    if (row?.kind === "topic" && row.ref) return { thread: row.ref };
    return row?.last ? { replyTo: row.last } : null;
  }

  /**
   * A turn of an ask conversation ended: when its answer named a place the record does not have and the question came
   * from a paired chat, ONE line follows in that chat's place (once per answer, the outbox's key).
   */
  async ended(session: Session) {
    const ask = session.ask ? this.deps.asks.ofSession(session.id) : null;
    if (!ask || !this.reach?.running) return;
    const items = this.deps.items(session.id);
    const last = items.findLast((item) => item.kind === "assistant" && !item.streaming);
    if (!last) return;
    const question = items.slice(0, items.indexOf(last)).findLast((item) => item.kind === "user");
    const origin = question?.kind === "user" ? question.origin : undefined;
    if (!origin) return;
    const answer = this.deps.asks.view(ask.id).answers.find((entry) => entry.itemId === last.id);
    if (!answer?.notFound.length) return;
    const binding = this.reach.binding(origin.bindingId);
    if (!binding) return;
    const to = this.answerPlace(binding, session.id);
    await this.reach.say(binding.id, `ask-nf:${session.id}:${last.id}`, { text: ASK_LINES.notFoundLine(answer.notFound), ...(to ? { to } : {}) });
  }
}
