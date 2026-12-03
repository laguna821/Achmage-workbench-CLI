import type { DatabaseSync } from "node:sqlite";
import type { TableRoom, TableTurn } from "@workbench/contracts";

// The 원탁 tables (0.5.8 54a): rooms, turns, and the messenger's places and messages of a room. New tables only (an
// older gateway never reads them; nothing existing is rewritten). The room row and the turn rows of one step are written
// in ONE savepoint (`commit`): the count of turns between experts is on disk before any request of it is sent.

type Row = Record<string, unknown>;

/** Where a room lives in one paired chat: a Telegram topic, a Slack thread (its parent), or a header + reply chain. */
export type TablePlaceRow = { roomId: string; bindingId: string; kind: "topic" | "thread" | "header"; chatId: string; ref: string | null; last: string | null; at: number };
/** One message of a room in one chat (to answer a reply to it, to retire its buttons). */
export type TableMessageRow = { bindingId: string; messageId: string; roomId: string; turnId: string | null; at: number };

export class TableStore {
  private readonly db: DatabaseSync;
  private depth = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS table_rooms (id TEXT PRIMARY KEY, state TEXT NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS table_turns (
        id TEXT PRIMARY KEY, room_id TEXT NOT NULL, seq INTEGER NOT NULL, request_id TEXT, state TEXT NOT NULL, json TEXT NOT NULL,
        UNIQUE (room_id, seq)
      );
      CREATE INDEX IF NOT EXISTS table_turns_request ON table_turns(request_id);
      CREATE TABLE IF NOT EXISTS table_places (
        room_id TEXT NOT NULL, binding_id TEXT NOT NULL, kind TEXT NOT NULL, chat_id TEXT NOT NULL, ref TEXT, last TEXT, at INTEGER NOT NULL,
        PRIMARY KEY (room_id, binding_id)
      );
      CREATE TABLE IF NOT EXISTS table_messages (
        binding_id TEXT NOT NULL, message_id TEXT NOT NULL, room_id TEXT NOT NULL, turn_id TEXT, at INTEGER NOT NULL,
        PRIMARY KEY (binding_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS table_messages_room ON table_messages(room_id);
    `);
  }

  /** Writes together or not at all (nested calls join the outer one). */
  commit<T>(run: () => T): T {
    const name = `table_${this.depth}`;
    this.db.exec(`SAVEPOINT ${name}`);
    this.depth += 1;
    try {
      const value = run();
      this.depth -= 1;
      this.db.exec(`RELEASE ${name}`);
      return value;
    } catch (error) {
      this.depth -= 1;
      this.db.exec(`ROLLBACK TO ${name}`);
      this.db.exec(`RELEASE ${name}`);
      throw error;
    }
  }

  // ── rooms ──

  putRoom(room: TableRoom) {
    this.db.prepare(`INSERT INTO table_rooms (id, state, json, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET state = excluded.state, json = excluded.json`).run(room.id, room.state, JSON.stringify(room), room.createdAt);
  }

  room(id: string): TableRoom | null {
    const row = this.db.prepare("SELECT json FROM table_rooms WHERE id = ?").get(id) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as TableRoom : null;
  }

  /** Newest first. */
  rooms(limit = 200): TableRoom[] {
    return (this.db.prepare(`SELECT json FROM table_rooms ORDER BY created_at DESC, id LIMIT ${Math.max(1, Math.min(limit, 2_000))}`).all() as Row[]).map((row) => JSON.parse(String(row.json)) as TableRoom);
  }

  // ── turns ──

  putTurn(turn: TableTurn) {
    this.db.prepare(`INSERT INTO table_turns (id, room_id, seq, request_id, state, json) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET request_id = excluded.request_id, state = excluded.state, json = excluded.json`).run(turn.id, turn.roomId, turn.seq, turn.requestId, turn.state, JSON.stringify(turn));
  }

  turn(id: string): TableTurn | null {
    const row = this.db.prepare("SELECT json FROM table_turns WHERE id = ?").get(id) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as TableTurn : null;
  }

  turnByRequest(requestId: string): TableTurn | null {
    const row = this.db.prepare("SELECT json FROM table_turns WHERE request_id = ?").get(requestId) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as TableTurn : null;
  }

  /** In order. */
  turns(roomId: string): TableTurn[] {
    return (this.db.prepare("SELECT json FROM table_turns WHERE room_id = ? ORDER BY seq").all(roomId) as Row[]).map((row) => JSON.parse(String(row.json)) as TableTurn);
  }

  /** Turns in flight anywhere (the restart's look). */
  inFlight(): TableTurn[] {
    return (this.db.prepare("SELECT json FROM table_turns WHERE state IN ('sending', 'speaking') ORDER BY room_id, seq").all() as Row[]).map((row) => JSON.parse(String(row.json)) as TableTurn);
  }

  nextSeq(roomId: string): number {
    const row = this.db.prepare("SELECT MAX(seq) AS seq FROM table_turns WHERE room_id = ?").get(roomId) as Row | undefined;
    return Number(row?.seq ?? 0) + 1;
  }

  // ── the messenger ──

  place(roomId: string, bindingId: string): TablePlaceRow | null {
    const row = this.db.prepare("SELECT * FROM table_places WHERE room_id = ? AND binding_id = ?").get(roomId, bindingId) as Row | undefined;
    return row ? placeOf(row) : null;
  }

  placeByRef(bindingId: string, chatId: string, ref: string): TablePlaceRow | null {
    const row = this.db.prepare("SELECT * FROM table_places WHERE binding_id = ? AND chat_id = ? AND ref = ?").get(bindingId, chatId, ref) as Row | undefined;
    return row ? placeOf(row) : null;
  }

  setPlace(row: TablePlaceRow) {
    this.db.prepare(`INSERT INTO table_places (room_id, binding_id, kind, chat_id, ref, last, at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(room_id, binding_id) DO UPDATE SET kind = excluded.kind, chat_id = excluded.chat_id, ref = excluded.ref, last = excluded.last, at = excluded.at`)
      .run(row.roomId, row.bindingId, row.kind, row.chatId, row.ref, row.last, row.at);
  }

  setLast(roomId: string, bindingId: string, messageId: string) {
    this.db.prepare("UPDATE table_places SET last = ? WHERE room_id = ? AND binding_id = ?").run(messageId, roomId, bindingId);
  }

  addMessage(row: TableMessageRow) {
    this.db.prepare("INSERT OR IGNORE INTO table_messages (binding_id, message_id, room_id, turn_id, at) VALUES (?, ?, ?, ?, ?)").run(row.bindingId, row.messageId, row.roomId, row.turnId, row.at);
  }

  message(bindingId: string, messageId: string): TableMessageRow | null {
    const row = this.db.prepare("SELECT * FROM table_messages WHERE binding_id = ? AND message_id = ?").get(bindingId, messageId) as Row | undefined;
    return row ? { bindingId: String(row.binding_id), messageId: String(row.message_id), roomId: String(row.room_id), turnId: row.turn_id === null ? null : String(row.turn_id), at: Number(row.at) } : null;
  }

  messagesOf(roomId: string): TableMessageRow[] {
    return (this.db.prepare("SELECT * FROM table_messages WHERE room_id = ? ORDER BY at").all(roomId) as Row[]).map((row) => ({ bindingId: String(row.binding_id), messageId: String(row.message_id), roomId: String(row.room_id), turnId: row.turn_id === null ? null : String(row.turn_id), at: Number(row.at) }));
  }
}

const placeOf = (row: Row): TablePlaceRow => ({
  roomId: String(row.room_id), bindingId: String(row.binding_id), kind: String(row.kind) as TablePlaceRow["kind"], chatId: String(row.chat_id),
  ref: row.ref === null ? null : String(row.ref), last: row.last === null ? null : String(row.last), at: Number(row.at),
});
