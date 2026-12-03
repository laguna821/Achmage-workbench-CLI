import type { DatabaseSync } from "node:sqlite";

// What the messenger side of the person's cards keeps (0.5.8 unit 51c). New tables only: a 0.5.7 gateway never reads them.
//   mobile_card_messages   per paired chat: which card (and which revision) went as which message, in which place, and
//                          whether it is still open (its buttons shown) or was closed with a line.
//   mobile_places          per paired chat: a project's / an expert's / a run's place — a Telegram topic, a Slack thread
//                          parent, a Slack private channel the bot made — and the last message there (the reply chain).
//   mobile_board           per paired chat: the 지금 판 messages (part index → message id, the text shown).
// Nothing a messenger sends is trusted from here: a press is the core's own button row; these rows only say where to edit.

type Row = Record<string, unknown>;

export type CardMessageRow = {
  bindingId: string; cardId: string; revision: string; messageId: string; chatId: string; thread: string | null;
  placeKey: string; state: "open" | "closed"; line: string | null; at: number;
  /** What the module needs to show the message again or say what was decided (never read back as authority). */
  card: CardShown;
};
/** The text of the message that carries the buttons, the choices' labels, and where the card belongs. */
export type CardShown = { headline: string; shown: string; shownMarks?: import("./types.ts").Mark[]; choices: { id: string; label: string; text?: boolean }[]; kind: string; runId: string | null; workId: string | null; expertId: string | null };
/** `kind`: topic (Telegram), thread (a Slack thread parent), channel (a Slack private channel), header (Telegram without topics). */
export type PlaceRow = { bindingId: string; key: string; kind: "topic" | "thread" | "channel" | "header"; chatId: string; ref: string | null; last: string | null; title: string; at: number };
export type BoardRow = { bindingId: string; part: number; messageId: string; text: string; chatId: string; at: number };

export class MobileStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS mobile_card_messages (
        binding_id TEXT NOT NULL, card_id TEXT NOT NULL, revision TEXT NOT NULL, message_id TEXT NOT NULL, chat_id TEXT NOT NULL,
        thread TEXT, place_key TEXT NOT NULL, state TEXT NOT NULL, line TEXT, at INTEGER NOT NULL, card TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (binding_id, card_id, revision)
      );
      CREATE INDEX IF NOT EXISTS mobile_card_messages_msg ON mobile_card_messages(binding_id, message_id);
      CREATE TABLE IF NOT EXISTS mobile_places (
        binding_id TEXT NOT NULL, key TEXT NOT NULL, kind TEXT NOT NULL, chat_id TEXT NOT NULL, ref TEXT, last TEXT, title TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (binding_id, key)
      );
      CREATE INDEX IF NOT EXISTS mobile_places_ref ON mobile_places(binding_id, ref);
      CREATE TABLE IF NOT EXISTS mobile_board (
        binding_id TEXT NOT NULL, part INTEGER NOT NULL, message_id TEXT NOT NULL, text TEXT NOT NULL, chat_id TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (binding_id, part)
      );
    `);
  }

  private card(row: Row): CardMessageRow {
    return {
      bindingId: String(row.binding_id), cardId: String(row.card_id), revision: String(row.revision), messageId: String(row.message_id), chatId: String(row.chat_id),
      thread: row.thread === null || row.thread === undefined ? null : String(row.thread), placeKey: String(row.place_key), state: String(row.state) === "closed" ? "closed" : "open",
      line: row.line === null || row.line === undefined ? null : String(row.line), at: Number(row.at),
      card: { headline: "", shown: "", choices: [], kind: "", runId: null, workId: null, expertId: null, ...(JSON.parse(String(row.card ?? "{}")) as Partial<CardShown>) },
    };
  }

  addCard(row: Omit<CardMessageRow, "state" | "line">) {
    // A row closed earlier (the card left the list and came back undecided) is replaced: the card is shown anew.
    this.db.prepare("INSERT OR REPLACE INTO mobile_card_messages (binding_id, card_id, revision, message_id, chat_id, thread, place_key, state, line, at, card) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?)")
      .run(row.bindingId, row.cardId, row.revision, row.messageId, row.chatId, row.thread, row.placeKey, row.at, JSON.stringify(row.card));
  }

  cardRow(bindingId: string, cardId: string, revision: string): CardMessageRow | null {
    const row = this.db.prepare("SELECT * FROM mobile_card_messages WHERE binding_id = ? AND card_id = ? AND revision = ?").get(bindingId, cardId, revision) as Row | undefined;
    return row ? this.card(row) : null;
  }

  /** Every card message still showing its buttons in this chat. */
  openCards(bindingId: string): CardMessageRow[] {
    return (this.db.prepare("SELECT * FROM mobile_card_messages WHERE binding_id = ? AND state = 'open' ORDER BY at").all(bindingId) as Row[]).map((row) => this.card(row));
  }

  /** The card message a message id is (the reply chain and the Slack thread find their card / place by it). */
  byMessage(bindingId: string, messageId: string): CardMessageRow | null {
    const row = this.db.prepare("SELECT * FROM mobile_card_messages WHERE binding_id = ? AND message_id = ? ORDER BY at DESC LIMIT 1").get(bindingId, messageId) as Row | undefined;
    return row ? this.card(row) : null;
  }

  /** The message shown anew (fresh buttons after a refused press, or a new message after a closed edit window). */
  moveCard(bindingId: string, cardId: string, revision: string, messageId: string) {
    this.db.prepare("UPDATE mobile_card_messages SET message_id = ? WHERE binding_id = ? AND card_id = ? AND revision = ?").run(messageId, bindingId, cardId, revision);
  }

  /** Every card message of a run in this chat that is still open (Slack: the run's thread). */
  openOfRun(bindingId: string, runId: string): CardMessageRow[] {
    return this.openCards(bindingId).filter((row) => row.card.runId === runId);
  }

  closeCard(bindingId: string, cardId: string, revision: string, line: string) {
    this.db.prepare("UPDATE mobile_card_messages SET state = 'closed', line = ? WHERE binding_id = ? AND card_id = ? AND revision = ?").run(line, bindingId, cardId, revision);
  }

  private place(row: Row): PlaceRow {
    return {
      bindingId: String(row.binding_id), key: String(row.key), kind: String(row.kind) as PlaceRow["kind"], chatId: String(row.chat_id),
      ref: row.ref === null || row.ref === undefined ? null : String(row.ref), last: row.last === null || row.last === undefined ? null : String(row.last), title: String(row.title), at: Number(row.at),
    };
  }

  placeRow(bindingId: string, key: string): PlaceRow | null {
    const row = this.db.prepare("SELECT * FROM mobile_places WHERE binding_id = ? AND key = ?").get(bindingId, key) as Row | undefined;
    return row ? this.place(row) : null;
  }

  setPlace(row: Omit<PlaceRow, "at"> & { at: number }) {
    this.db.prepare("INSERT OR REPLACE INTO mobile_places (binding_id, key, kind, chat_id, ref, last, title, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.bindingId, row.key, row.kind, row.chatId, row.ref, row.last, row.title, row.at);
  }

  deletePlace(bindingId: string, key: string) {
    this.db.prepare("DELETE FROM mobile_places WHERE binding_id = ? AND key = ?").run(bindingId, key);
  }

  placesOf(bindingId: string): PlaceRow[] {
    return (this.db.prepare("SELECT * FROM mobile_places WHERE binding_id = ?").all(bindingId) as Row[]).map((row) => this.place(row));
  }

  setLast(bindingId: string, key: string, last: string) {
    this.db.prepare("UPDATE mobile_places SET last = ? WHERE binding_id = ? AND key = ?").run(last, bindingId, key);
  }

  /** The place a topic id / thread parent is (in this chat), or null. */
  placeByRef(bindingId: string, ref: string, chatId?: string): PlaceRow | null {
    const row = (chatId
      ? this.db.prepare("SELECT * FROM mobile_places WHERE binding_id = ? AND ref = ? AND chat_id = ? ORDER BY at DESC LIMIT 1").get(bindingId, ref, chatId)
      : this.db.prepare("SELECT * FROM mobile_places WHERE binding_id = ? AND ref = ? ORDER BY at DESC LIMIT 1").get(bindingId, ref)) as Row | undefined;
    return row ? this.place(row) : null;
  }

  /** A private channel the bot made, by its id (any binding): the core asks before it refuses a non-direct chat. */
  channelPlace(chatId: string): PlaceRow | null {
    const row = this.db.prepare("SELECT * FROM mobile_places WHERE kind = 'channel' AND chat_id = ? ORDER BY at DESC LIMIT 1").get(chatId) as Row | undefined;
    return row ? this.place(row) : null;
  }

  board(bindingId: string): BoardRow[] {
    return (this.db.prepare("SELECT * FROM mobile_board WHERE binding_id = ? ORDER BY part").all(bindingId) as Row[]).map((row) => ({
      bindingId: String(row.binding_id), part: Number(row.part), messageId: String(row.message_id), text: String(row.text), chatId: String(row.chat_id), at: Number(row.at),
    }));
  }

  setBoard(row: BoardRow) {
    this.db.prepare("INSERT OR REPLACE INTO mobile_board (binding_id, part, message_id, text, chat_id, at) VALUES (?, ?, ?, ?, ?, ?)").run(row.bindingId, row.part, row.messageId, row.text, row.chatId, row.at);
  }

  clearBoard(bindingId: string) {
    this.db.prepare("DELETE FROM mobile_board WHERE binding_id = ?").run(bindingId);
  }

  /**
   * The newest decision on a card (any revision), read from the cards unit's own table (bots/card-store.ts) — read only.
   * Null when the table is not there yet or nothing was decided.
   */
  lastDecision(cardId: string): { choiceId: string; place: string; at: number; revision: string } | null {
    try {
      const row = this.db.prepare("SELECT choice_id, place, at, revision FROM person_card_decisions WHERE card_id = ? ORDER BY at DESC LIMIT 1").get(cardId) as Row | undefined;
      return row ? { choiceId: String(row.choice_id), place: String(row.place), at: Number(row.at), revision: String(row.revision) } : null;
    } catch {
      return null;
    }
  }
}
