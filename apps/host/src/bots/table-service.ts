import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import {
  TABLE_BOUND, TABLE_QUIET_MS, TABLE_SEATS, TABLE_STANCES,
  type CreateSessionRequest, type Expert, type Provider, type RequestActor, type RunSettings, type Session, type TableAct, type TableKept, type TableRoom, type TableSeat,
  type TableSide, type TableStance, type TableSummary, type TableTurn, type TableVia, type TableView, type TranscriptItem, type WorkbenchEvent,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { localDay } from "./attention.ts";
import { inertQuote } from "./text-guard.ts";
import type { TableStore } from "./table-store.ts";
import { TABLE_KEEP, TABLE_LINES, keptWords, nameLine, noteQuote, shownAsk, speakerName, tableInstructions, turnRequest, type TurnAsk } from "./table-text.ts";

// 원탁 (0.5.8 unit 54a; plan D3 · C3, rules 9 · 12 · 14 · 15 · 16; HC-10 · HC-08 · HC-11). The gateway never calls a model:
// it seats the experts (each in its OWN conversation at its own place, under the talk's read-only grant), carries what
// was said from one seat to another as framed material, counts, and waits for the person.
//
//  - Nobody speaks unless the person's act allows it: 지목 (one seat once), 넘기기 (B answers A's turn, then — the only
//    way turns between experts happen — A and B go on, up to the room's bound), 모두에게 한 번씩 (each seat once, all on
//    the same material, none seeing the others' answers), 요약 청하기 (one seat, marked as the AI's).
//  - THE BOUND IS THE GATEWAY'S COUNT: `room.sincePerson` rises in the same savepoint that records the next turn, before
//    its request is sent; a person's act sets it back to 0. A tool call cannot make a turn (there is no such tool), a turn
//    ending twice continues once (a turn moves out of `speaking` once), a restart leaves every turn in flight `unknown`
//    and never sends it again, and two rooms never share a conversation or a count.
//  - A room's words reach only its seats' conversations (the request of a seat carries the turns it has not seen, of its
//    own room). The seats' conversations are sealed from workbench-peers (peer-read.ts) and their `workbench-bot` is the
//    `table` kind (remember only: a memory candidate the person decides on).
//  - The conclusion is the person's: one route writes it (the PC, or the paired chat's 「결론: …」); nothing else does.

const TICK_MS = 60_000;
const TEXT_LIMITS = { subject: 200, person: 4_000, conclusion: 8_000 } as const;
const LIVE = new Set<TableTurn["state"]>(["sending", "speaking"]);
const PROVIDERS: Provider[] = ["claude", "codex", "gemini"];

export type TableNews =
  | { kind: "opened"; via: TableVia; bindingId: string | null }
  | { kind: "act"; act: TableAct; person: TableTurn | null; seats: string[]; via: TableVia; bindingId: string | null }
  | { kind: "turn"; turn: TableTurn }
  | { kind: "wait"; line: string }
  | { kind: "quiet" }
  | { kind: "ended"; via: TableVia }
  | { kind: "conclusion"; via: TableVia; bindingId: string | null };

export type TableDeps = {
  store: TableStore;
  experts: { get(id: string): Expert | null; folder(expert: Expert): string };
  /** `<data>/experts` (notes go to `<data>/experts/원탁/남긴 노트/` when no vault inbox is found). */
  expertsRoot: string;
  sessions: () => ReadonlyMap<string, Session>;
  items: (sessionId: string) => TranscriptItem[];
  createSession: (workId: string, request: CreateSessionRequest, activate: boolean) => Session;
  /** Marks a conversation as a seat (`Session.expert.tableId`). */
  markTable: (sessionId: string, tableId: string) => Session;
  /** Binds the seat's conversation to the talk's read-only grant of its expert; false when it could not. */
  bindGrant: (sessionId: string, expert: Expert) => boolean;
  /** Whether the talk's read-only grant of this expert can be bound now (asked for every seat before any conversation is made). */
  grantReady?: (expert: Expert) => boolean;
  /** A conversation made for a room that did not open: unbound and archived (review F4). */
  discard?: (sessionId: string) => void;
  /**
   * A request into a seat's conversation: the shown line, what the engine reads, who sent it (null: the person at this PC;
   * a relay: the gateway carrying another seat's words). `stillWanted` is asked at the last moment before the hand-over;
   * false → throw `TableWithdrawn` and hand nothing over.
   */
  send: (sessionId: string, requestId: string, shown: string, engineText: string, actor: RequestActor | null, stillWanted: () => boolean) => Promise<unknown>;
  cancelQueued?: (sessionId: string, requestId: string) => void;
  interrupt: (sessionId: string) => Promise<unknown>;
  defaultProvider: (expert: Expert) => Provider;
  subscribe: (listener: (event: WorkbenchEvent) => void) => () => void;
  publish: (event: WorkbenchEvent) => void;
  /** The secret scan the messenger path uses (stored secrets + token shapes). */
  scrub: (text: string) => string;
  /** The vault's inbox folder for a note (the talk unit's rule), or null. */
  inbox?: () => string | null;
  /** The note's front matter template (the talk unit's), raw. */
  template?: () => string;
  now?: () => number;
  dayOf?: (at: number) => string;
};

export class TableRefusal extends Error {}
/** The hand-over was withdrawn at the last moment (그만 / 마치기 came first): nothing reached the engine. */
export class TableWithdrawn extends Error {}

/** What a turn the gateway handed over after 그만 still said is kept with this line (never passed on). */
export const AFTER_STOP_LINE = "그만 뒤에 넘어간 요청이라 곧바로 멈추게 했습니다. 그 사이에 한 말은 여기에만 남기고 아무에게도 전하지 않습니다.";
export const STOPPED_BEFORE_LINE = "그만: 보내기 전에 멈췄습니다.";

export class TableService {
  private readonly deps: TableDeps;
  /** Told of what happened in a room (the messenger module listens). */
  onNews: ((room: TableRoom, news: TableNews) => void) | null = null;
  private readonly chains = new Map<string, Promise<unknown>>();
  /** Seat conversations to interrupt as soon as they run (a request handed over after 그만). */
  private readonly toStop = new Set<string>();
  private readonly waitingSeats = new Map<string, TableTurn>();
  /** Rooms the start found in flight (their restart line goes to the messenger once onNews is set: `announce`). */
  private recovered: string[] = [];
  private readonly unsubscribe: () => void;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(deps: TableDeps) {
    this.deps = deps;
    this.recover();
    this.unsubscribe = deps.subscribe((event) => {
      if (event.type === "item.upserted" && event.item.kind === "turnEnd") this.turnEnded(event.sessionId, event.item);
      else if (event.type === "session.upserted" && this.waitingSeats.has(event.session.id)) this.checkWaitingSeat(event.session);
      // A request handed over after 그만: stopped as soon as its conversation runs.
      else if (event.type === "session.upserted" && this.toStop.has(event.session.id) && event.session.status !== "idle" && event.session.status !== "error") void this.deps.interrupt(event.session.id).catch(() => undefined);
    });
  }

  now() { return this.deps.now?.() ?? Date.now(); }
  private get store() { return this.deps.store; }
  private day(at: number) { return (this.deps.dayOf ?? localDay)(at); }

  /** Per room, one thing at a time. */
  private serial<T>(roomId: string, run: () => Promise<T> | T): Promise<T> {
    const before = this.chains.get(roomId) ?? Promise.resolve();
    const next = before.then(run, run);
    this.chains.set(roomId, next.catch(() => undefined));
    return next;
  }

  /** Everything started so far has settled (tests and the rig). */
  async idle() { for (let round = 0; round < 6; round += 1) { await Promise.all([...this.chains.values()]); await new Promise((done) => setTimeout(done, 1)); } }

  private changed(room: TableRoom, news?: TableNews) {
    this.deps.publish({ type: "experts.changed", expertId: null, tableId: room.id });
    if (news) { try { this.onNews?.(room, news); } catch (error) { console.error("table news:", error instanceof Error ? error.message : error); } }
  }

  // ── reading ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  room(roomId: string): TableRoom {
    const room = this.store.room(roomId);
    if (!room) throw new HttpError(404, "table_missing", "그 원탁을 찾지 못했습니다.");
    return room;
  }

  view(roomId: string): TableView {
    this.quietDue();
    const room = this.room(roomId);
    const turns = this.store.turns(room.id);
    return { room, turns, sides: this.sides(room, turns), left: room.exchange ? Math.max(0, room.bound - room.sincePerson) : 0, speaking: turns.some((turn) => LIVE.has(turn.state)) };
  }

  list(expertId: string | null = null): TableSummary[] {
    this.quietDue();
    return this.store.rooms(500)
      .filter((room) => !expertId || room.seats.some((seat) => seat.expertId === expertId))
      .map((room) => ({ id: room.id, subject: room.subject, state: room.state, bound: room.bound, createdAt: room.createdAt, lastActAt: room.lastActAt, endedAt: room.endedAt,
        seats: room.seats.map((seat) => ({ expertId: seat.expertId, name: seat.name, stance: seat.stance })), turns: this.store.turns(room.id).length, conclusion: Boolean(room.conclusion) }));
  }

  /** By rule: each seat's own words in the latest round it spoke (answered turns only), quoted as they are. */
  sides(room: TableRoom, turns: readonly TableTurn[]): TableSide[] {
    return room.seats.map((seat) => {
      const own = turns.filter((turn) => turn.speaker.kind === "expert" && turn.speaker.seatId === seat.id && turn.state === "answered" && !turn.summary);
      const lastRound = own.at(-1)?.round;
      const latest = own.filter((turn) => turn.round === lastRound).at(-1) ?? null;
      return { seatId: seat.id, name: seat.name, stance: seat.stance, turnId: latest?.id ?? null, seq: latest?.seq ?? null, text: latest?.text ?? null };
    });
  }

  /** The room and seat a conversation sits at (null: not a seat). */
  seatOf(session: Pick<Session, "id" | "expert">): { room: TableRoom; seat: TableSeat } | null {
    const roomId = session.expert?.tableId;
    if (!roomId) return null;
    const room = this.store.room(roomId);
    const seat = room?.seats.find((entry) => entry.sessionId === session.id);
    return room && seat ? { room, seat } : null;
  }

  /** What a seat's request receives after the role note and the memory: the room's instructions, its stance, the room's head. */
  settingsFor(session: Session, base: RunSettings): RunSettings {
    const at = this.seatOf(session);
    if (!at) return base;
    return { ...base, instructions: [base.instructions, tableInstructions(at.room, at.seat, this.deps.scrub)].filter(Boolean).join("\n\n") };
  }

  // ── opening ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** 원탁 열기: two or three of the person's experts, a subject, a bound. Each seat gets a new conversation of its own. */
  open(input: unknown, via: TableVia, bindingId: string | null = null): TableView {
    const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const subject = typeof body.subject === "string" ? nameLine(body.subject, (text) => text, TEXT_LIMITS.subject) : "";
    if (!subject) throw new HttpError(400, "table_subject", "무엇을 이야기할지 한 줄로 적어 주세요.");
    const asked = Array.isArray(body.seats) ? body.seats : [];
    if (asked.length < TABLE_SEATS.min || asked.length > TABLE_SEATS.max) throw new HttpError(400, "table_seats", `원탁에는 전문가 ${TABLE_SEATS.min}–${TABLE_SEATS.max}명이 앉습니다.`);
    const bound = body.bound === undefined || body.bound === null ? TABLE_BOUND.default : body.bound;
    if (!Number.isInteger(bound) || (bound as number) < TABLE_BOUND.min || (bound as number) > TABLE_BOUND.max) throw new HttpError(400, "table_bound", `전문가끼리 주고받는 횟수는 ${TABLE_BOUND.min}–${TABLE_BOUND.max}입니다.`);
    const picked: { expert: Expert; stance: TableStance; provider: Provider }[] = [];
    for (const entry of asked) {
      const seat = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      const expert = typeof seat.expertId === "string" ? this.deps.experts.get(seat.expertId) : null;
      if (!expert) throw new HttpError(404, "expert_missing", "자리에 앉힐 전문가를 찾지 못했습니다.");
      if (expert.state === "retired") throw new HttpError(409, "expert_retired", `「${expert.name}」은 퇴역해 원탁에 앉힐 수 없습니다.`);
      if (picked.some((other) => other.expert.id === expert.id)) throw new HttpError(400, "table_seats", "같은 전문가를 두 자리에 앉힐 수 없습니다.");
      const stance = seat.stance === undefined ? "plain" : seat.stance;
      if (!TABLE_STANCES.includes(stance as TableStance)) throw new HttpError(400, "table_stance", "자리의 역할은 「자기 자리대로」나 「반대 심문」입니다.");
      const provider = PROVIDERS.includes(seat.provider as Provider) ? seat.provider as Provider : this.deps.defaultProvider(expert);
      picked.push({ expert, stance: stance as TableStance, provider });
    }
    const id = randomUUID(), at = this.now();
    // All or nothing (review F4): every seat's grant is asked first; then each conversation is made and bound; only when
    // every seat is bound are they marked as seats and the room stored. On any failure what was made is unbound and
    // archived, and the person gets one line naming the seat and why.
    const failed = (expert: Expert, why: string) => new HttpError(409, "table_open", `「${expert.name}」 자리를 만들지 못해 원탁을 열지 않았습니다: ${why}`);
    for (const { expert } of picked) if (this.deps.grantReady && !this.deps.grantReady(expert)) throw failed(expert, "읽기만 하는 허락 범위를 붙일 수 없습니다(거두었거나 멈춘 허락 범위입니다).");
    const made: { expert: Expert; stance: TableStance; session: Session }[] = [];
    try {
      for (const { expert, stance, provider } of picked) {
        let session: Session;
        try { session = this.deps.createSession(expert.homeWorkId, { provider, purpose: `원탁 · ${subject}`.slice(0, 80) }, false); }
        catch (error) { throw failed(expert, `대화를 만들지 못했습니다(${error instanceof Error ? error.message : String(error)}).`); }
        made.push({ expert, stance, session });
        let bound = false;
        try { bound = this.deps.bindGrant(session.id, expert); } catch { bound = false; }
        if (!bound) throw failed(expert, "읽기만 하는 허락 범위를 붙이지 못했습니다.");
      }
      for (const entry of made) entry.session = this.deps.markTable(entry.session.id, id);
    } catch (error) {
      for (const entry of made) { try { this.deps.discard?.(entry.session.id); } catch { /* best effort; nothing of the room is stored */ } }
      throw error instanceof HttpError ? error : new HttpError(409, "table_open", `원탁을 열지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
    const seats: TableSeat[] = made.map(({ expert, stance, session }) => ({ id: randomUUID(), expertId: expert.id, name: expert.name, provider: session.provider, stance, sessionId: session.id }));
    const messenger = body.messenger === true && bindingId ? [bindingId] : [];
    const room: TableRoom = {
      id, subject, seats, bound: bound as number, state: "open", conclusion: null, conclusionAt: null, conclusionVia: null, rounds: 0, sincePerson: 0, exchange: null, waitLine: null,
      messenger, kept: [], openedVia: via, createdAt: at, lastActAt: at, updatedAt: at, endedAt: null,
    };
    this.store.putRoom(room);
    this.changed(room, { kind: "opened", via, bindingId });
    return this.view(id);
  }

  /** The paired chats the room is mirrored to (the person's choice at the PC). */
  setMessenger(roomId: string, bindingIds: string[]): TableRoom {
    const room = this.room(roomId);
    const next = { ...room, messenger: [...new Set(bindingIds)], updatedAt: this.now() };
    this.store.putRoom(next);
    const added = next.messenger.filter((id) => !room.messenger.includes(id));
    for (const bindingId of added) this.changed(next, { kind: "opened", via: "pc", bindingId });
    if (!added.length) this.changed(next);
    return next;
  }

  // ── the person's acts ─────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One act of the person (the PC route, or the paired chat's words and buttons — `via` and `actor` are written by the
   * caller from the route or the adapter, never from a body). Answers when the act is recorded and its requests handed over.
   */
  async act(roomId: string, input: unknown, via: TableVia, actor: RequestActor | null): Promise<TableView> {
    const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const act = body.act as TableAct;
    // 그만 is never queued behind a turn: it closes the exchange on disk at once, then interrupts.
    if (act === "stop") return this.stop(roomId, via);
    if (act === "end") return this.end(roomId, via);
    return this.serial(roomId, () => this.actNow(roomId, body, act, via, actor));
  }

  private bindingOf(actor: RequestActor | null) { return actor?.kind === "messenger" ? actor.bindingId : null; }

  private async actNow(roomId: string, body: Record<string, unknown>, act: TableAct, via: TableVia, actor: RequestActor | null): Promise<TableView> {
    let room = this.room(roomId);
    if (room.state === "ended") throw new HttpError(409, "table_ended", TABLE_LINES.ended);
    const turns = this.store.turns(room.id);
    if (turns.some((turn) => LIVE.has(turn.state))) throw new HttpError(409, "table_busy", TABLE_LINES.busy);
    const words = typeof body.text === "string" ? body.text.replace(/\r\n?/g, "\n").trim() : "";
    if (words.length > TEXT_LIMITS.person) throw new HttpError(400, "table_text", `내 말은 ${TEXT_LIMITS.person.toLocaleString("ko-KR")}자까지입니다.`);
    const seatOf = (value: unknown) => {
      const seat = room.seats.find((entry) => entry.id === value);
      if (!seat) throw new HttpError(400, "table_seat", "이 원탁의 자리가 아닙니다.");
      return seat;
    };
    let plan: { seat: TableSeat; ask: TurnAsk; onTurnId: string | null; summary?: boolean }[] = [];
    let exchange: TableRoom["exchange"] = null;
    switch (act) {
      case "call": plan = [{ seat: seatOf(body.seatId), ask: { kind: "call", personWords: Boolean(words) }, onTurnId: null }]; break;
      case "all": plan = room.seats.map((seat) => ({ seat, ask: { kind: "all", personWords: Boolean(words) } as TurnAsk, onTurnId: null })); break;
      case "summary": plan = [{ seat: seatOf(body.seatId), ask: { kind: "summary" }, onTurnId: null, summary: true }]; break;
      case "pass": {
        const from = turns.find((turn) => turn.id === body.fromTurnId);
        if (!from || from.speaker.kind !== "expert" || from.state !== "answered") throw new HttpError(400, "table_pass", "넘길 말은 이 원탁에서 전문가가 끝까지 한 말이어야 합니다.");
        const fromSeat = seatOf(from.speaker.seatId);
        const seat = seatOf(body.seatId);
        if (seat.id === fromSeat.id) throw new HttpError(400, "table_pass", "자기 말에 자기가 답하게 넘길 수는 없습니다. 다른 자리를 골라 주세요.");
        plan = [{ seat, ask: { kind: "pass", from: nameLine(fromSeat.name, this.deps.scrub, 60), personWords: Boolean(words) }, onTurnId: from.id }];
        if (room.bound > 0) exchange = { a: fromSeat.id, b: seat.id };
        break;
      }
      case "say": if (!words) throw new HttpError(400, "table_text", "남길 말을 적어 주세요."); break;
      default: throw new HttpError(400, "table_act", "지목, 넘기기, 모두에게, 그만, 마치기 가운데 하나입니다.");
    }
    const at = this.now();
    const round = room.rounds + 1;
    let seq = this.store.nextSeq(room.id);
    const person: TableTurn | null = words ? { id: randomUUID(), roomId: room.id, seq: seq++, round, speaker: { kind: "person", via }, act, onTurnId: null, auto: false, text: words, state: "answered", requestId: null, at, endedAt: at } : null;
    const lastSeq = person?.seq ?? seq - 1;
    const planned: TableTurn[] = plan.map((entry) => ({
      id: randomUUID(), roomId: room.id, seq: seq++, round, speaker: { kind: "expert", seatId: entry.seat.id }, act, onTurnId: entry.onTurnId, auto: false, text: "", state: "sending",
      requestId: `table-${room.id.slice(0, 8)}-${round}-${randomUUID().slice(0, 8)}`, ...(entry.summary ? { summary: true } : {}), seenTo: lastSeq, at, endedAt: null,
    }));
    // The act and its turns, the count back to 0 — on disk before anything is sent.
    room = { ...room, state: "open", rounds: round, sincePerson: 0, exchange, waitLine: act === "say" ? TABLE_LINES.saidOnly : null, lastActAt: at, updatedAt: at };
    const recorded = room;
    this.store.commit(() => { this.store.putRoom(recorded); if (person) this.store.putTurn(person); for (const turn of planned) this.store.putTurn(turn); });
    this.changed(room, { kind: "act", act, person, seats: plan.map((entry) => entry.seat.id), via, bindingId: this.bindingOf(actor) });
    // Each seat reads the room up to the person's act (the turns of this round are not each other's material).
    await Promise.all(planned.map((turn, index) => this.dispatch(room.id, turn, plan[index]!.ask, actor)));
    return this.view(room.id);
  }

  /** The turns a seat has not seen, up to `upTo` (its own earlier turns are in its conversation already). */
  private unseen(roomId: string, seatId: string, upTo: number): TableTurn[] {
    const turns = this.store.turns(roomId);
    const mine = turns.filter((turn) => turn.speaker.kind === "expert" && turn.speaker.seatId === seatId && turn.state !== "sending" && turn.state !== "refused");
    const seen = Math.max(0, ...mine.map((turn) => Math.max(turn.seq, turn.seenTo ?? 0)));
    // What a seat said after 그만 is passed on to nobody (review F1).
    return turns.filter((turn) => turn.seq > seen && turn.seq <= upTo && !turn.afterStop && !(turn.speaker.kind === "expert" && turn.speaker.seatId === seatId) && (turn.speaker.kind === "person" || turn.state !== "sending"));
  }

  /** Hands one recorded turn to its seat's conversation. Unknown is never sent again. */
  private async dispatch(roomId: string, turn: TableTurn, ask: TurnAsk, actor: RequestActor | null) {
    const room = this.room(roomId);
    const seat = room.seats.find((entry) => turn.speaker.kind === "expert" && entry.id === turn.speaker.seatId)!;
    const material = this.unseen(room.id, seat.id, turn.seenTo ?? turn.seq - 1);
    const text = turnRequest(ask, seat.name, material, room.seats, this.deps.scrub);
    // Asked again at the last moment before the hand-over (review F1): 그만 / 마치기 since the turn was recorded → nothing goes.
    const stillWanted = () => this.store.turn(turn.id)?.state === "sending" && this.store.room(roomId)?.state !== "ended";
    if (!stillWanted()) return;
    let failure: { state: "refused" | "unknown"; line: string } | null = null;
    let queued = false;
    try {
      const result = await this.deps.send(seat.sessionId, turn.requestId!, shownAsk(ask, room, this.deps.scrub), text, actor, stillWanted);
      queued = typeof result === "object" && result !== null && "delivery" in result && result.delivery === "queued";
    } catch (error) {
      if (error instanceof TableWithdrawn) return;
      const status = error instanceof HttpError ? error.status : 500;
      failure = status < 500 ? { state: "refused", line: `${TABLE_LINES.refused} ${error instanceof Error ? error.message : ""}`.trim() } : { state: "unknown", line: "보낸 요청의 결과를 알 수 없습니다. 다시 보내지 않습니다." };
    }
    const now = this.store.turn(turn.id);
    if (!now) return;
    if (queued) {
      const session = this.deps.sessions().get(seat.sessionId)!;
      if (now.state === "sending") {
        this.waitingSeats.set(seat.sessionId, now);
        this.checkWaitingSeat(session);
        return;
      }
      if (session.queued.some(entry => entry.id === turn.requestId)) {
        this.deps.cancelQueued?.(seat.sessionId, turn.requestId!);
        return;
      }
      if (!this.deps.items(seat.sessionId).some(item => item.id === `user:${turn.requestId}`)) return;
    }
    // Handed over while 그만 / 마치기 happened: stop it as soon as it runs; what it says is kept, marked, passed on to nobody.
    if (now.state === "stopped" && !failure && !now.afterStop) {
      this.store.putTurn({ ...now, afterStop: "pending", line: AFTER_STOP_LINE });
      this.toStop.add(seat.sessionId);
      await this.deps.interrupt(seat.sessionId).catch(() => undefined);
      this.changed(this.room(roomId));
      return;
    }
    if (now.state !== "sending") return;
    if (failure) {
      const ended = { ...now, state: failure.state, line: failure.line, endedAt: this.now() } as TableTurn;
      const current = this.room(roomId);
      const next = { ...current, exchange: null, waitLine: failure.line, updatedAt: this.now() };
      this.store.commit(() => { this.store.putTurn(ended); this.store.putRoom(next); });
      this.changed(next, { kind: "turn", turn: ended });
      return;
    }
    this.store.putTurn({ ...now, state: "speaking" });
    this.changed(this.room(roomId));
  }

  /** An independent seat starts speaking only when its queued request reaches the conversation. */
  private checkWaitingSeat(session: Session) {
    const turn = this.waitingSeats.get(session.id);
    if (!turn || session.queued.some(entry => entry.id === turn.requestId)) return;
    this.waitingSeats.delete(session.id);
    if (this.store.turn(turn.id)?.state !== "sending") return;
    const sent = this.deps.items(session.id).some(item => item.id === `user:${turn.requestId}`);
    this.store.putTurn(sent ? { ...turn, state: "speaking" } : { ...turn, state: "stopped", line: STOPPED_BEFORE_LINE, endedAt: this.now() });
    this.changed(this.room(turn.roomId));
  }

  private withdrawQueued(room: TableRoom, turn: TableTurn) {
    if (!turn.requestId || turn.speaker.kind !== "expert") return;
    const speaker = turn.speaker;
    const seat = room.seats.find(entry => entry.id === speaker.seatId);
    if (seat && this.deps.sessions().get(seat.sessionId)?.queued?.some(entry => entry.id === turn.requestId))
      this.deps.cancelQueued?.(seat.sessionId, turn.requestId);
  }

  /** A turn of a seat's conversation ended: its words are taken (once), and the exchange goes on only within the bound. */
  private turnEnded(sessionId: string, end: Extract<TranscriptItem, { kind: "turnEnd" }>) {
    if (this.closed || !end.requestId) return;
    const found = this.store.turnByRequest(end.requestId);
    if (!found || !(LIVE.has(found.state) || found.afterStop === "pending")) return;
    const room = this.store.room(found.roomId);
    if (!room || !room.seats.some((seat) => seat.sessionId === sessionId && found.speaker.kind === "expert" && seat.id === found.speaker.seatId)) return;
    void this.serial(room.id, () => this.finishTurn(found.id, sessionId, end)).catch((error: unknown) => console.error("table turn:", error instanceof Error ? error.message : error));
  }

  private async finishTurn(turnId: string, sessionId: string, end: Extract<TranscriptItem, { kind: "turnEnd" }>) {
    const turn = this.store.turn(turnId);
    if (!turn) return;
    const items = this.deps.items(sessionId);
    const start = items.findIndex((item) => item.id === `user:${turn.requestId}`);
    const endAt = items.findIndex((item, index) => index > start && item.kind === "turnEnd" && item.requestId === turn.requestId);
    const said = (start >= 0 ? items.slice(start + 1, endAt > start ? endAt : undefined) : [])
      .flatMap((item) => (item.kind === "assistant" && item.text.trim() ? [item.text.trim()] : [])).join("\n\n");
    if (turn.afterStop === "pending") {
      // Said after 그만: kept, marked, never material, never a messenger message, nothing follows.
      this.toStop.delete(sessionId);
      this.store.putTurn({ ...turn, afterStop: "done", text: keptWords(said, this.deps.scrub), line: AFTER_STOP_LINE });
      this.changed(this.room(turn.roomId));
      return;
    }
    if (!LIVE.has(turn.state)) return;
    const state: TableTurn["state"] = end.cause === "restart" ? "unknown" : end.status === "completed" ? "answered" : end.status === "interrupted" ? "stopped" : "failed";
    const line = state === "answered" ? null : state === "stopped" ? "멈췄습니다." : state === "unknown" ? TABLE_LINES.unknownTurn : "이 차례는 끝나지 못했습니다.";
    const ended: TableTurn = { ...turn, text: keptWords(said, this.deps.scrub), state, line, endedAt: this.now() };
    let room = this.room(turn.roomId);
    // What follows, by rule (never by what the words say):
    const turns = this.store.turns(room.id).map((entry) => (entry.id === ended.id ? ended : entry));
    const roundLive = turns.some((entry) => entry.round === ended.round && LIVE.has(entry.state));
    let next: TableTurn | null = null, ask: TurnAsk | null = null;
    const before = room.waitLine;
    const inExchange = room.exchange && room.state === "open" && (ended.act === "pass") && ended.round === room.rounds;
    if (inExchange && state === "answered") {
      if (room.sincePerson < room.bound) {
        const speaker = ended.speaker.kind === "expert" && ended.speaker.seatId === room.exchange!.a ? room.exchange!.b : room.exchange!.a;
        const from = room.seats.find((seat) => ended.speaker.kind === "expert" && seat.id === ended.speaker.seatId)!;
        const count = room.sincePerson + 1;
        next = {
          id: randomUUID(), roomId: room.id, seq: this.store.nextSeq(room.id), round: ended.round, speaker: { kind: "expert", seatId: speaker }, act: "pass", onTurnId: ended.id, auto: true, text: "", state: "sending",
          requestId: `table-${room.id.slice(0, 8)}-${ended.round}-${randomUUID().slice(0, 8)}`, seenTo: ended.seq, at: this.now(), endedAt: null,
        };
        ask = { kind: "exchange", from: nameLine(from.name, this.deps.scrub, 60), count, bound: room.bound };
        room = { ...room, sincePerson: count, updatedAt: this.now() };
      } else {
        room = { ...room, exchange: null, waitLine: TABLE_LINES.boundReached(room.bound), updatedAt: this.now() };
      }
    } else if (inExchange) {
      room = { ...room, exchange: null, waitLine: ended.line ?? null, updatedAt: this.now() };
    } else if (!roundLive && ended.act === "all" && ended.round === room.rounds && turns.filter((entry) => entry.round === ended.round && entry.speaker.kind === "expert").every((entry) => entry.state === "answered")) {
      room = { ...room, waitLine: TABLE_LINES.roundDone, updatedAt: this.now() };
    } else if (ended.act === "pass" && room.bound === 0 && ended.round === room.rounds) {
      room = { ...room, waitLine: TABLE_LINES.boundZero, updatedAt: this.now() };
    }
    const recorded = room;
    // The words, the count and the next turn together — on disk before the next request goes.
    this.store.commit(() => { this.store.putTurn(ended); this.store.putRoom(recorded); if (next) this.store.putTurn(next); });
    this.changed(room, { kind: "turn", turn: ended });
    if (room.waitLine && room.waitLine !== before && !next) this.changed(room, { kind: "wait", line: room.waitLine });
    // Review N4: a turn the gateway carries from one seat to another is not the person's request — it is sent as a relay
    // from the seat whose words it carries (the 0.5.7 sender rules, 내 말 and the ledger read it as not a person's).
    const from = room.seats.find((seat) => ended.speaker.kind === "expert" && seat.id === ended.speaker.seatId);
    if (next && ask) await this.dispatch(room.id, next, ask, from ? { kind: "relay", fromSessionId: from.sessionId } : null);
  }

  /** 그만: the exchange is closed on disk first (no next turn can start), then every turn in flight is interrupted. */
  async stop(roomId: string, via: TableVia): Promise<TableView> {
    const room = this.room(roomId);
    const live = this.store.turns(room.id).filter((turn) => LIVE.has(turn.state));
    const at = this.now();
    const next = { ...room, exchange: null, waitLine: live.length ? TABLE_LINES.stopped : room.waitLine, lastActAt: at, updatedAt: at };
    // On disk at once, in one savepoint: the exchange closed, and every turn not yet handed over stopped — its hand-over
    // (if it has not happened) is withdrawn by `stillWanted`; if it has, `dispatch` stops it as soon as it runs.
    this.store.commit(() => {
      this.store.putRoom(next);
      for (const turn of live) if (turn.state === "sending") this.store.putTurn({ ...turn, state: "stopped", line: STOPPED_BEFORE_LINE, endedAt: at });
    });
    for (const turn of live) {
      if (turn.state === "sending") { this.withdrawQueued(room, turn); continue; }
      const seat = room.seats.find((entry) => turn.speaker.kind === "expert" && entry.id === turn.speaker.seatId);
      if (seat) await this.deps.interrupt(seat.sessionId).catch(() => undefined);
    }
    this.changed(next, live.length ? { kind: "wait", line: TABLE_LINES.stopped } : undefined);
    void via;
    return this.view(room.id);
  }

  /** 원탁 마치기 (with or without a conclusion). */
  async end(roomId: string, via: TableVia): Promise<TableView> {
    const room = this.room(roomId);
    if (room.state === "ended") return this.view(room.id);
    await this.stop(roomId, via);
    const at = this.now();
    const next = { ...this.room(roomId), state: "ended" as const, exchange: null, endedAt: at, updatedAt: at, waitLine: null };
    this.store.putRoom(next);
    this.changed(next, { kind: "ended", via });
    return this.view(room.id);
  }

  // ── the conclusion: the person's ────────────────────────────────────────────────────────────────────────────────────

  /** 결론 칸: only what the person typed (empty clears it). The route and the paired chat's 「결론: …」 are the only callers. */
  conclude(roomId: string, text: unknown, via: TableVia, bindingId: string | null = null): TableRoom {
    const room = this.room(roomId);
    if (typeof text !== "string") throw new HttpError(400, "table_conclusion", "결론은 글이어야 합니다.");
    const words = text.replace(/\r\n?/g, "\n").trim();
    if (words.length > TEXT_LIMITS.conclusion) throw new HttpError(400, "table_conclusion", `결론은 ${TEXT_LIMITS.conclusion.toLocaleString("ko-KR")}자까지입니다.`);
    const at = this.now();
    const next: TableRoom = { ...room, conclusion: words || null, conclusionAt: words ? at : null, conclusionVia: words ? via : null, updatedAt: at };
    this.store.putRoom(next);
    this.changed(next, { kind: "conclusion", via, bindingId });
    return next;
  }

  // ── 남기기 ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * A NEW note (create-only): 내 말 — the person's turns of this room, verbatim, in order (never an expert's words); the
   * conclusion as the person's (or that there was none); the experts' words in marked parts by name.
   */
  keep(roomId: string): TableKept {
    const room = this.room(roomId);
    const turns = this.store.turns(room.id);
    const mine = turns.filter((turn) => turn.speaker.kind === "person" && turn.text.trim());
    const theirs = turns.filter((turn) => turn.speaker.kind === "expert" && turn.text.trim());
    if (!mine.length && !theirs.length && !room.conclusion) throw new HttpError(409, "keep_empty", "아직 이 원탁에 남길 말이 없습니다.");
    const at = this.now(), date = this.day(at);
    const title = `${room.subject} — 원탁 ${date}`;
    const names = room.seats.map((seat) => `「${nameLine(seat.name, (text) => text, 60)}」`).join(", ");
    const text = [
      this.frontMatter({ title, date, expert: room.seats.map((seat) => seat.name).join(", "), topic: room.subject }),
      `# ${nameLine(title, (value) => value, 200)}`,
      "",
      `원탁 「${nameLine(room.subject, (value) => value, 200)}」(자리: ${names})에서 남긴 노트입니다. 「내 말」은 내가 친 문장 그대로, 결론은 내가 쓴 것, 전문가의 말은 이름을 붙여 따로 적었습니다.`,
      "",
      TABLE_KEEP.mine,
      "",
      mine.length ? mine.map((turn) => noteQuote(turn.text)).join("\n\n") : "(이 원탁에서는 내가 친 말이 없습니다.)",
      "",
      TABLE_KEEP.conclusion,
      "",
      room.conclusion ? noteQuote(room.conclusion) : TABLE_KEEP.noConclusion,
      "",
      TABLE_KEEP.experts,
      "",
      ...theirs.flatMap((turn) => [`### ${speakerName(turn, room.seats, (value) => value)} · ${turn.seq}번째${turn.summary ? ` · ${TABLE_KEEP.aiSummary}` : ""}${turn.auto ? " · 전문가끼리" : ""}`, "", inertQuote(turn.text, this.deps.scrub), ""]),
    ].join("\n");
    const inbox = this.deps.inbox?.() ?? null;
    const dir = inbox ?? join(this.deps.expertsRoot, "원탁", "남긴 노트");
    mkdirSync(dir, { recursive: true });
    const stem = `${room.subject} 원탁 ${date}`.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "원탁";
    const path = this.createOnly(dir, stem, text);
    const next = { ...room, kept: [...room.kept, path], updatedAt: at };
    this.store.putRoom(next);
    this.changed(next);
    return { path, where: inbox ? "vault" : "table", mine: mine.length, experts: theirs.length, conclusion: Boolean(room.conclusion) };
  }

  private frontMatter(values: Record<string, string>): string {
    const raw = (this.deps.template?.() ?? "").replace(/\r\n?/g, "\n");
    const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(raw);
    const quoted = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, " ");
    const body = match ? match[1]!.replace(/\{\{(title|date|expert|topic)\}\}/g, (_all, key: string) => quoted(values[key] ?? "")) : `title: "${quoted(values.title ?? "")}"\ncreated: ${values.date}\nsource: "Workbench 원탁 · ${quoted(values.expert ?? "")}"`;
    return `---\n${body}\n---\n`;
  }

  private createOnly(dir: string, stem: string, text: string): string {
    for (let index = 1; index < 100; index += 1) {
      const path = join(dir, index === 1 ? `${stem}.md` : `${stem} (${index}).md`);
      if (existsSync(path)) continue;
      let fd: number;
      try { fd = openSync(path, "wx", 0o644); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw new HttpError(500, "keep_write", `노트를 쓰지 못했습니다: ${(error as Error).message}`); }
      try { writeSync(fd, text); } finally { closeSync(fd); }
      return path;
    }
    throw new HttpError(409, "keep_write", "같은 이름의 노트가 너무 많아 쓰지 않았습니다.");
  }

  // ── restart, quiet ────────────────────────────────────────────────────────────────────────────────────────────────

  /** At start: every turn in flight is `unknown` (never sent again), its room's exchange closed, the room waits for the person. */
  private recover() {
    const live = this.store.inFlight();
    const rooms = new Set<string>();
    const at = this.now();
    for (const turn of live) {
      const room = this.store.room(turn.roomId);
      if (room) this.withdrawQueued(room, turn);
      this.store.putTurn({ ...turn, state: "unknown", line: TABLE_LINES.unknownTurn, endedAt: at });
      rooms.add(turn.roomId);
    }
    for (const roomId of rooms) {
      const room = this.store.room(roomId);
      if (room) this.store.putRoom({ ...room, exchange: null, waitLine: TABLE_LINES.restart, updatedAt: at });
    }
    this.recovered = [...rooms];
  }

  /** The restart line of every room the start found in flight goes to its messenger place, once (review N6). */
  announce() {
    const rooms = this.recovered.splice(0);
    for (const roomId of rooms) { const room = this.store.room(roomId); if (room) this.changed(room, { kind: "wait", line: TABLE_LINES.restart }); }
  }

  /** Rooms nobody called for a day go quiet by themselves: no card, no notice (the messenger retires buttons silently). */
  quietDue(): TableRoom[] {
    const now = this.now(), gone: TableRoom[] = [];
    for (const room of this.store.rooms(2_000)) {
      if (room.state !== "open" || room.lastActAt + TABLE_QUIET_MS > now) continue;
      if (this.store.turns(room.id).some((turn) => LIVE.has(turn.state))) continue;
      const next = { ...room, state: "quiet" as const, exchange: null, updatedAt: now };
      this.store.putRoom(next);
      gone.push(next);
      this.changed(next, { kind: "quiet" });
    }
    return gone;
  }

  start(tickMs = TICK_MS) {
    if (this.timer) return;
    this.timer = setInterval(() => { try { this.quietDue(); } catch { /* next minute */ } }, tickMs);
    this.timer.unref?.();
  }

  close() { this.closed = true; if (this.timer) clearInterval(this.timer); this.timer = null; this.unsubscribe(); }
}
