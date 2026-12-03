import type { DatabaseSync } from "node:sqlite";
import type { CardDecision, CardPlace } from "@workbench/contracts";

// The person's decisions on cards (0.5.8 unit 51a): one row per (card, revision) — deciding the same revision twice
// answers the first result (from any place). A new table only: a 0.5.7 gateway never reads it.
//   person_card_decisions   card id, revision, choice, place (written by the gateway from the route / adapter), when, line

type Row = Record<string, unknown>;

export class CardStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS person_card_decisions (
        card_id TEXT NOT NULL, revision TEXT NOT NULL, choice_id TEXT NOT NULL, place TEXT NOT NULL, at INTEGER NOT NULL, line TEXT NOT NULL,
        PRIMARY KEY (card_id, revision)
      );
      CREATE INDEX IF NOT EXISTS person_card_decisions_card ON person_card_decisions(card_id, at);
    `);
  }

  private decision(row: Row): CardDecision {
    return { cardId: String(row.card_id), revision: String(row.revision), choiceId: String(row.choice_id), place: String(row.place) as CardPlace, at: Number(row.at), again: false, line: String(row.line) };
  }

  find(cardId: string, revision: string): CardDecision | null {
    const row = this.db.prepare("SELECT * FROM person_card_decisions WHERE card_id = ? AND revision = ?").get(cardId, revision) as Row | undefined;
    return row ? this.decision(row) : null;
  }

  /** Records one decision; a second for the same (card, revision) keeps the first (answers it). */
  add(decision: Omit<CardDecision, "again">): CardDecision {
    this.db.prepare("INSERT OR IGNORE INTO person_card_decisions (card_id, revision, choice_id, place, at, line) VALUES (?, ?, ?, ?, ?, ?)")
      .run(decision.cardId, decision.revision, decision.choiceId, decision.place, decision.at, decision.line);
    return this.find(decision.cardId, decision.revision)!;
  }

  /** The newest decision on a card with this choice (any revision), or null. */
  latest(cardId: string, choiceId: string): CardDecision | null {
    const row = this.db.prepare("SELECT * FROM person_card_decisions WHERE card_id = ? AND choice_id = ? ORDER BY at DESC LIMIT 1").get(cardId, choiceId) as Row | undefined;
    return row ? this.decision(row) : null;
  }

  /** Decisions, newest first (the person's record; bounded). */
  recent(limit = 100): CardDecision[] {
    return (this.db.prepare(`SELECT * FROM person_card_decisions ORDER BY at DESC LIMIT ${Math.max(1, Math.min(1000, Math.floor(limit)))}`).all() as Row[]).map((row) => this.decision(row));
  }
}
