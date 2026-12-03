import { messengerMay, TABLE_STANCE_LABEL, type ChannelKind, type Expert, type MessengerCommand, type RequestActor, type TableRoom, type TableSeat, type TableTurn, type TableVia } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { TableStore } from "../bots/table-store.ts";
import type { TableNews, TableService } from "../bots/table-service.ts";
import { TABLE_LINES, headText } from "../bots/table-text.ts";
import { scanned } from "../bots/text-guard.ts";
import { oneLine, quoted, whereToDecide } from "./cardmsg-text.ts";
import type { ChannelExtension, ChannelReach, MessagePlace } from "./core.ts";
import type { Binding, ButtonRow, ChannelStore } from "./store.ts";
import type { ChannelAdapter, Inbound } from "./types.ts";

// 원탁 in the messenger (0.5.8 54a, plan § 5.10 "원탁(D3) — 한 주제 / 한 채널에서. 봇은 하나지만 말하는 전문가 이름이 머리에
// 붙는다"). A module joined to the channel core beside the others (channels/extensions.ts).
//
//  - A room lives in ONE place per paired chat: a Telegram topic in the bot's DM (or, when topics cannot be made, the
//    room's head line and a reply chain), a Slack thread in the DM. Only rooms the person put there: opened from the
//    chat (「원탁 <주제> : 이름, 이름」), or 「메신저에서도」 at the PC.
//  - The bot is one; every expert turn is one message that starts with the expert's name 「이름:」 written by the gateway,
//    its words a quoted block (every line 「│ 」, Telegram `pre` — no bot-command links, no formatting; Slack
//    plain_text; hidden characters shown as ⟦U+XXXX⟧). Long turns are split by the adapter, never cut.
//  - The person chairs by plain words in the room's place (「○○에게 …」, 「○○의 말에 △△가 답해 보세요」, 「모두에게 …」,
//    「그만」, 「결론: …」, 「남겨」, 「마치기」) and by buttons whose rows the core wrote (owner, chat, one press, expiry).
//    An expert's words can never be a chair word or a press: what an expert wrote is only ever sent BY the bot (the
//    adapters drop the bot's own messages), and no button label or button data carries an expert's words.
//  - The command level (설정 › 메신저 지휘) applies through the one rule `messengerMay`: 읽기와 세우기만 reads and stops
//    (그만, 마치기); 끔 hears no chair act but 그만 (stopping is never switched off).

const KIND = { call: "table-call", pass: "table-pass", all: "table-all", stop: "table-stop" } as const;
const KINDS = new Set<string>(Object.values(KIND));
const BUTTON_TTL = 2 * 86_400_000;
type Button = { label: string; kind: string; set: string; ttl: number; data: Data };

type Data = { r?: string; s?: string; t?: string };

/** What the person's words in a room's place mean (by rule; never applied to an expert's words). */
export type ChairWords =
  | { act: "stop" } | { act: "end" } | { act: "keep" }
  | { act: "conclude"; text: string }
  | { act: "all"; text: string }
  | { act: "call"; seatId: string; text: string }
  | { act: "pass"; fromSeatId: string; seatId: string; text: string }
  | { act: "say"; text: string };

/** A seat by its FULL name as the room shows it (in 「」 or not; spaces evened) — never a part of a name (review N2). */
export function seatByFullName(seats: readonly Pick<TableSeat, "id" | "name">[], typed: string): string | null {
  const even = (text: string) => text.trim().replace(/^「(.*)」$/, "$1").replace(/\s+/g, " ").trim();
  const name = even(typed);
  const found = seats.filter((seat) => even(seat.name) === name);
  return name && found.length === 1 ? found[0]!.id : null;
}

/**
 * The person's line as a chair act — ONLY in the exact forms (review N2): 「<자리 이름 전체>에게 …」 (또는 한테 / 께),
 * 「<이름 전체>의 말에 <이름 전체>가/이 답해 …」, 「모두에게 …」, and the words 그만 / 결론: … / 남겨 / 원탁 마치기. Anything
 * else (「함께 …」 among them) is the person's own words left in the room — it calls nobody.
 */
export function chairWords(line: string, seats: readonly Pick<TableSeat, "id" | "name">[]): ChairWords {
  const text = line.trim();
  if (/^(그만|그만해|그만하자|그만해요)\s*[.!。]?$/.test(text)) return { act: "stop" };
  if (/^(원탁\s*)?마치(기|자|겠습니다)\s*[.!。]?$/.test(text)) return { act: "end" };
  if (/^(남겨|남겨\s*줘|남겨\s*주세요|남기기)\s*[.!。]?$/.test(text)) return { act: "keep" };
  const conclude = /^결론\s*[:：]\s*([\s\S]+)$/.exec(text);
  if (conclude) return { act: "conclude", text: conclude[1]!.trim() };
  const all = /^모두에게(?:\s*한\s*번씩)?(?:\s*[:：,]\s*|\s+|$)([\s\S]*)$/.exec(text);
  if (all) return { act: "all", text: all[1]!.trim() };
  for (const seat of seats) for (const other of seats) {
    if (seat.id === other.id) continue;
    for (const from of [seat.name, `「${seat.name}」`]) for (const to of [other.name, `「${other.name}」`]) {
      const head = `${from}의 말에 ${to}`;
      if (!text.startsWith(head)) continue;
      const rest = /^\s*(?:가|이)\s+답해(?:\s*(?:보세요|봐요|봐|줘요|줘|주세요))?\s*[.!。]?\s*([\s\S]*)$/.exec(text.slice(head.length));
      if (rest) return { act: "pass", fromSeatId: seat.id, seatId: other.id, text: rest[1]!.trim() };
    }
  }
  for (const seat of seats) for (const name of [seat.name, `「${seat.name}」`]) {
    const rest = /^\s*(?:에게|한테|께)(?:\s*[:：,]\s*|\s+|$)([\s\S]*)$/.exec(text.startsWith(name) ? text.slice(name.length) : "\u0000");
    if (rest) return { act: "call", seatId: seat.id, text: rest[1]!.trim() };
  }
  return { act: "say", text };
}

/** The level kind of a chair act (contracts mobile.ts BUTTON_ACTION). */
const LEVEL_KIND: Record<ChairWords["act"] | "open", string> = { stop: "table-stop", end: "table-end", keep: "table-keep", conclude: "table-conclude", all: "table-all", call: "table-call", pass: "table-pass", say: "table-say", open: "table-open" };

/** The most one part of a turn may hold (below Telegram's 4,096; Slack's 3,000 counted after its escaping). */
export const PART_LIMIT = { telegram: 3_800, slack: 2_800 } as const;
const slackLength = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").length;

/**
 * One expert turn as the messenger shows it, in parts that each fit one message (review N3): EVERY part starts with the
 * gateway's own name line (「이름:」, or 「이름 (2/3):」 when split), the words follow as quoted lines (「│ 」, a Telegram
 * `pre` block; Slack plain_text). Split between lines, a line longer than a part between characters — never cut.
 */
export function turnParts(turn: TableTurn, room: Pick<TableRoom, "seats" | "bound">, scrub: (text: string) => string, kind: ChannelKind = "telegram"): { text: string; marks: { type: "pre"; offset: number; length: number }[] }[] {
  const seat = room.seats.find((entry) => turn.speaker.kind === "expert" && entry.id === turn.speaker.seatId);
  const tags = [
    seat && seat.stance !== "plain" ? TABLE_STANCE_LABEL[seat.stance] : "",
    turn.auto ? "전문가끼리" : "",
    turn.summary ? "AI의 정리(내가 청함 · 내 결론이 아님)" : "",
    turn.state === "answered" ? "" : turn.state === "stopped" ? "멈춤" : turn.state === "unknown" ? "끝을 모름" : "끝나지 못함",
  ].filter(Boolean);
  const name = oneLine(seat?.name ?? "전문가");
  const words = scanned(turn.text, scrub).trim();
  const lines = quoted(words || (turn.line ?? "(말이 없었습니다)")).split("\n");
  const limit = PART_LIMIT[kind === "slack" ? "slack" : "telegram"];
  const size = kind === "slack" ? slackLength : (text: string) => text.length;
  const room_ = limit - 80; // the name line's room
  const pieces: string[] = [];
  for (const line of lines) {
    if (size(line) <= room_) { pieces.push(line); continue; }
    // A very long line: in pieces, each again a quoted line.
    let rest = line.slice(2);
    while (rest.length) {
      let take = Math.min(rest.length, room_ - 4);
      while (take > 1 && size(`│ ${rest.slice(0, take)}`) > room_) take -= 1;
      pieces.push(`│ ${rest.slice(0, take)}`);
      rest = rest.slice(take);
    }
  }
  const bodies: string[] = [];
  let current: string[] = [];
  for (const piece of pieces) {
    if (current.length && size([...current, piece].join("\n")) > room_) { bodies.push(current.join("\n")); current = []; }
    current.push(piece);
  }
  if (current.length) bodies.push(current.join("\n"));
  return bodies.map((body, index) => {
    const head = `「${name}${bodies.length > 1 ? ` (${index + 1}/${bodies.length})` : ""}:」${tags.length ? ` (${tags.join(" · ")})` : ""}`;
    return { text: `${head}\n${body}`, marks: [{ type: "pre" as const, offset: head.length + 1, length: body.length }] };
  });
}

/** The whole turn as one text (one part) — kept for callers that show a turn whole. */
export function turnMessage(turn: TableTurn, room: Pick<TableRoom, "seats" | "bound">, scrub: (text: string) => string) {
  return turnParts(turn, room, scrub, "telegram")[0]!;
}

export type TableMessengerDeps = {
  table: TableService;
  store: TableStore;
  channels: ChannelStore;
  /** 설정 › 메신저 지휘, per messenger. */
  level: (kind: ChannelKind) => MessengerCommand;
  experts: () => Expert[];
  scrub: (text: string) => string;
  now?: () => number;
};

export class TableMessenger implements ChannelExtension {
  private readonly deps: TableMessengerDeps;
  private reach: ChannelReach | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(deps: TableMessengerDeps) { this.deps = deps; }

  private now() { return this.deps.now?.() ?? Date.now(); }
  private get store() { return this.deps.store; }

  private serial<T>(run: () => Promise<T> | T): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Everything started so far has settled (tests and the rig). */
  async idle() { for (let round = 0; round < 6; round += 1) { await this.chain; await this.deps.table.idle(); await new Promise((done) => setTimeout(done, 1)); } }

  attach(reach: ChannelReach) { this.reach = reach; }

  /** The service's news: what happened in a room goes to every chat the room lives in. */
  news(room: TableRoom, news: TableNews) {
    void this.serial(() => this.tell(room, news)).catch((error: unknown) => console.error("table messenger:", error instanceof Error ? error.message : error));
  }

  private live(bindingId: string): Binding | null {
    const binding = this.reach?.binding(bindingId) ?? this.deps.channels.binding(bindingId);
    return binding && !binding.revokedAt ? binding : null;
  }

  private async tell(room: TableRoom, news: TableNews) {
    if (!this.reach?.running) return;
    for (const bindingId of room.messenger) {
      const binding = this.live(bindingId);
      if (!binding) continue;
      if (news.kind === "opened") { if (news.bindingId === bindingId) await this.head(binding, room); continue; }
      if (news.kind === "quiet" || news.kind === "ended") {
        const at = this.now();
        for (const row of this.store.messagesOf(room.id)) if (row.bindingId === bindingId) this.deps.channels.retireMessage(bindingId, row.messageId, at);
        if (news.kind === "ended") await this.say(binding, room, `ended:${room.id}`, { text: `원탁 「${oneLine(room.subject)}」을 마쳤습니다${room.conclusion ? " — 결론은 내가 쓴 대로 남았습니다" : " — 결론 없이"}. 「남겨」라고 보내면 노트로 남깁니다.` }, null);
        continue;
      }
      if (news.kind === "act") {
        // The act is echoed only where the person did not make it (the PC, or the other messenger).
        if (news.bindingId === bindingId) continue;
        const where = news.via === "pc" ? "PC에서" : news.via === "telegram" ? "텔레그램에서" : "Slack에서";
        const names = news.seats.map((id) => `「${oneLine(room.seats.find((seat) => seat.id === id)?.name ?? "")}」`).join(", ");
        const what = news.act === "call" ? `${names}에게` : news.act === "all" ? "모두에게 한 번씩" : news.act === "pass" ? `넘기기 → ${names}` : news.act === "summary" ? `${names}에게 정리를 청함` : "말만 남김";
        const head = `의장(${where}): ${what}`;
        const words = news.person ? quoted(scanned(news.person.text, this.deps.scrub)) : "";
        await this.say(binding, room, `act:${room.id}:${room.rounds}`, words ? { text: `${head}\n${words}`, marks: [{ type: "pre", offset: head.length + 1, length: words.length }] } : { text: head }, null);
        continue;
      }
      if (news.kind === "turn") {
        if (news.turn.afterStop) continue; // said after 그만: passed on to nobody
        const parts = turnParts(news.turn, room, this.deps.scrub, binding.kind);
        for (const [index, part] of parts.entries()) {
          const last = index === parts.length - 1;
          await this.say(binding, room, `turn:${news.turn.id}${parts.length > 1 ? `:${index + 1}` : ""}`, part, news.turn, last && news.turn.state === "answered" ? this.passButtons(room, news.turn) : undefined);
        }
        continue;
      }
      // Keys from the room's own record (review N6): a restart neither skips nor doubles a line.
      if (news.kind === "wait") { await this.say(binding, room, `wait:${room.id}:${room.rounds}:${room.updatedAt}`, { text: news.line }, null, this.chairButtons(room)); continue; }
      if (news.kind === "conclusion" && news.bindingId !== bindingId) {
        const head = room.conclusion ? "결론(내가 씀):" : "결론 칸을 비웠습니다.";
        const words = room.conclusion ? quoted(scanned(room.conclusion, this.deps.scrub)) : "";
        await this.say(binding, room, `conclusion:${room.id}:${room.conclusionAt ?? 0}:${room.updatedAt}`, words ? { text: `${head}\n${words}`, marks: [{ type: "pre", offset: head.length + 1, length: words.length }] } : { text: head }, null);
      }
    }
  }

  private chairButtons(room: TableRoom): Button[][] {
    return [
      room.seats.map((seat) => ({ label: `「${oneLine(seat.name)}」에게`, kind: KIND.call, set: `table:${room.id}`, ttl: BUTTON_TTL, data: { r: room.id, s: seat.id } })),
      [{ label: "모두에게 한 번씩", kind: KIND.all, set: `table:${room.id}`, ttl: BUTTON_TTL, data: { r: room.id } }],
    ];
  }

  /** Under an expert's turn: 「이 말에 ○○가」 for every other seat (넘기기), and the chair row. */
  private passButtons(room: TableRoom, turn: TableTurn): Button[][] {
    const speaker = turn.speaker.kind === "expert" ? turn.speaker.seatId : null;
    return [
      room.seats.filter((seat) => seat.id !== speaker).map((seat) => ({ label: `이 말에 「${oneLine(seat.name)}」가`, kind: KIND.pass, set: `table:${room.id}`, ttl: BUTTON_TTL, data: { r: room.id, s: seat.id, t: turn.id } })),
      [{ label: "그만", kind: KIND.stop, set: `table-stop:${room.id}`, ttl: BUTTON_TTL, data: { r: room.id } }],
    ];
  }

  /** The room's place in this chat (made the first time): a Telegram topic, a Slack thread under the head, or the main line. */
  private async whereIn(binding: Binding, room: TableRoom): Promise<MessagePlace> {
    const row = this.store.place(room.id, binding.id);
    if (!row) return {};
    if (row.kind === "topic" && row.ref) return { thread: row.ref };
    if (row.kind === "thread" && row.ref) return { thread: row.ref };
    return row.last ? { replyTo: row.last } : {};
  }

  private async head(binding: Binding, room: TableRoom) {
    if (this.store.place(room.id, binding.id)) return;
    const adapter = this.reach?.adapterOf(binding) ?? null;
    let topic: string | null = null;
    if (binding.kind === "telegram" && adapter?.enableTopics && adapter.createTopic) {
      const on = await adapter.enableTopics().catch(() => false);
      if (on) topic = await adapter.createTopic({ kind: binding.kind, botId: binding.botId, chatId: binding.chatId, chatType: "dm" }, `원탁 · ${oneLine(room.subject)}`.slice(0, 120)).catch(() => null);
    }
    this.store.setPlace({ roomId: room.id, bindingId: binding.id, kind: topic ? "topic" : binding.kind === "slack" ? "thread" : "header", chatId: binding.chatId, ref: topic, last: null, at: this.now() });
    const id = await this.reach!.say(binding.id, `table:${room.id}:${binding.id}:head`, { text: headText(room, this.deps.scrub), plain: true, buttons: this.chairButtons(room), ...(topic ? { to: { thread: topic } } : {}) });
    if (!id) return;
    this.store.addMessage({ bindingId: binding.id, messageId: id, roomId: room.id, turnId: null, at: this.now() });
    if (binding.kind === "slack" && !topic) this.store.setPlace({ roomId: room.id, bindingId: binding.id, kind: "thread", chatId: binding.chatId, ref: id, last: id, at: this.now() });
    else this.store.setLast(room.id, binding.id, id);
    this.reach!.audit(binding, "table.open", { target: room.id, result: topic ? "topic" : binding.kind === "slack" ? "thread" : "header" });
  }

  private async say(binding: Binding, room: TableRoom, key: string, body: { text: string; marks?: { type: "pre"; offset: number; length: number }[] }, turn: TableTurn | null, buttons?: Button[][]) {
    if (!this.store.place(room.id, binding.id)) await this.head(binding, room);
    const to = await this.whereIn(binding, room);
    const id = await this.reach!.say(binding.id, `table:${binding.id}:${key}`, { text: body.text, ...(body.marks ? { marks: body.marks } : {}), plain: true, ...(buttons ? { buttons } : {}), ...(Object.keys(to).length ? { to } : {}) });
    if (!id) return;
    this.store.addMessage({ bindingId: binding.id, messageId: id, roomId: room.id, turnId: turn?.id ?? null, at: this.now() });
    this.store.setLast(room.id, binding.id, id);
  }

  // ── inbound ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The room a line was said in: its topic / thread, or a reply to one of its messages; only a room this chat holds. */
  private roomOfLine(binding: Binding, event: Extract<Inbound, { type: "message" }>): TableRoom | null {
    let roomId: string | null = null;
    if (event.thread) roomId = this.store.placeByRef(binding.id, event.chat.chatId, event.thread)?.roomId ?? this.store.message(binding.id, event.thread)?.roomId ?? null;
    if (!roomId && event.replyTo) roomId = this.store.message(binding.id, event.replyTo)?.roomId ?? null;
    if (!roomId) return null;
    const room = this.deps.table.room(roomId);
    return room.messenger.includes(binding.id) ? room : null;
  }

  private actorOf(binding: Binding): RequestActor { return { kind: "messenger", bindingId: binding.id }; }
  private viaOf(binding: Binding): TableVia { return binding.kind === "slack" ? "slack" : "telegram"; }

  /** A line in a room's place: the person chairs. */
  async placed(_adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>): Promise<boolean> {
    let room: TableRoom | null;
    try { room = this.roomOfLine(binding, event); } catch { return false; }
    if (!room) return false;
    if (event.forwarded) { this.reach?.audit(binding, "refused", { target: room.id, result: "forwarded" }); return true; }
    const line = event.text.trim();
    if (!line) return true;
    const words = chairWords(line, room.seats);
    await this.serial(() => this.chair(binding, room!, words, (text) => reply(text, "table")));
    return true;
  }

  private async chair(binding: Binding, room: TableRoom, words: ChairWords, say: (text: string) => Promise<unknown>) {
    const level = this.deps.level(binding.kind);
    if (!messengerMay(level, LEVEL_KIND[words.act])) { await say(whereToDecide(level, binding.kind)); return; }
    const via = this.viaOf(binding);
    try {
      switch (words.act) {
        case "stop": await this.deps.table.stop(room.id, via); this.reach?.audit(binding, "table.stop", { target: room.id }); return;
        case "end": await this.deps.table.end(room.id, via); this.reach?.audit(binding, "table.end", { target: room.id }); return;
        case "conclude": this.deps.table.conclude(room.id, words.text, via, binding.id); this.reach?.audit(binding, "table.conclusion", { target: room.id }); await say("결론 칸에 적었습니다(내 말 그대로)."); return;
        case "keep": { const kept = this.deps.table.keep(room.id); this.reach?.audit(binding, "table.keep", { target: room.id, result: kept.where }); await say(`노트를 남겼습니다(${kept.where === "vault" ? "볼트의 받은편지함" : "원탁 폴더"}): 내 말 ${kept.mine}개, 전문가의 말 ${kept.experts}개${kept.conclusion ? ", 내 결론" : ", 결론 없음"}.`); return; }
        case "say": await this.deps.table.act(room.id, { act: "say", text: words.text }, via, this.actorOf(binding)); await say(TABLE_LINES.saidOnly); return;
        case "pass": {
          const from = this.deps.table.view(room.id).turns.filter((turn) => turn.speaker.kind === "expert" && turn.speaker.seatId === words.fromSeatId && turn.state === "answered").at(-1);
          if (!from) { await say("그 전문가가 아직 끝까지 한 말이 없습니다. 먼저 「이름에게」로 불러 주세요."); return; }
          await this.deps.table.act(room.id, { act: "pass", fromTurnId: from.id, seatId: words.seatId, text: words.text }, via, this.actorOf(binding));
          break;
        }
        case "call": await this.deps.table.act(room.id, { act: "call", seatId: words.seatId, text: words.text }, via, this.actorOf(binding)); break;
        case "all": await this.deps.table.act(room.id, { act: "all", text: words.text }, via, this.actorOf(binding)); break;
      }
      this.reach?.audit(binding, `table.${words.act}`, { target: room.id });
    } catch (error) {
      await say(error instanceof HttpError || error instanceof Error ? error.message : String(error));
    }
  }

  /** 「원탁 <주제> : 이름, 이름[, 이름]」 on the DM's main line opens a room here. Every other line is not this module's. */
  async message(_adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>): Promise<boolean> {
    if (event.files.length || event.forwarded) return false;
    const match = /^원탁\s+(.+?)\s*[:：]\s*(.+)$/s.exec(event.text.trim());
    if (!match) return false;
    const level = this.deps.level(binding.kind);
    if (!messengerMay(level, LEVEL_KIND.open)) { await reply(whereToDecide(level, binding.kind), "table"); return true; }
    const experts = this.deps.experts().filter((expert) => expert.state !== "retired");
    const names = match[2]!.split(/[,，、]|\s와\s|\s과\s/).map((entry) => entry.trim()).filter(Boolean);
    const picked = names.map((name) => seatByFullName(experts.map((expert) => ({ id: expert.id, name: expert.name })), name));
    if (picked.some((id) => !id) || new Set(picked).size !== picked.length) {
      await reply(`전문가 이름을 알아보지 못했습니다. 이렇게 보내 주세요: 원탁 <주제> : ${experts.slice(0, 3).map((expert) => oneLine(expert.name)).join(", ") || "이름, 이름"}`, "table");
      return true;
    }
    await this.serial(async () => {
      try {
        const view = this.deps.table.open({ subject: match[1]!, seats: picked.map((expertId) => ({ expertId })), messenger: true }, this.viaOf(binding), binding.id);
        this.reach?.audit(binding, "table.opened", { target: view.room.id });
      } catch (error) { await reply(error instanceof Error ? error.message : String(error), "table"); }
    });
    return true;
  }

  async button(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "button" }>, row: ButtonRow): Promise<boolean> {
    if (!KINDS.has(row.kind)) return false;
    let data: Data;
    try { data = (row.data ? JSON.parse(row.data) : {}) as Data; } catch { data = {}; }
    const ack = (note?: string) => adapter.ackButton(event.ackHandle, note).catch(() => undefined);
    let room: TableRoom | null = null;
    try { room = data.r ? this.deps.table.room(data.r) : null; } catch { room = null; }
    if (!room || !room.messenger.includes(binding.id)) { await ack("이 원탁은 여기서 이끌 수 없습니다."); return true; }
    const say = (text: string) => this.reach?.reply(binding.id, `ack:table:${event.eventId}`, text) ?? Promise.resolve(null);
    const words: ChairWords | null = row.kind === KIND.stop ? { act: "stop" } : row.kind === KIND.all ? { act: "all", text: "" }
      : row.kind === KIND.call && data.s ? { act: "call", seatId: data.s, text: "" } : null;
    await ack(row.kind === KIND.stop ? "그만" : "부릅니다");
    if (row.kind === KIND.pass && data.s && data.t) {
      const level = this.deps.level(binding.kind);
      if (!messengerMay(level, LEVEL_KIND.pass)) { await say(whereToDecide(level, binding.kind)); return true; }
      await this.serial(async () => {
        try { await this.deps.table.act(room!.id, { act: "pass", fromTurnId: data.t, seatId: data.s }, this.viaOf(binding), this.actorOf(binding)); this.reach?.audit(binding, "table.pass", { target: room!.id }); }
        catch (error) { await say(error instanceof Error ? error.message : String(error)); }
      });
      return true;
    }
    if (words) await this.serial(() => this.chair(binding, room!, words, say));
    return true;
  }

  /** The stop word (멈춰, /stop …) said in a room's place: the round stops (at every level, in every gate state). */
  async stopIn(_adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>): Promise<string | null> {
    let room: TableRoom | null;
    try { room = this.roomOfLine(binding, event); } catch { return null; }
    if (!room) return null;
    await this.deps.table.stop(room.id, this.viaOf(binding));
    this.reach?.audit(binding, "table.stop", { target: room.id });
    return `원탁 「${oneLine(room.subject)}」: ${TABLE_LINES.stopped}`;
  }
}
