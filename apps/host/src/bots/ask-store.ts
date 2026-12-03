import type { DatabaseSync } from "node:sqlite";
import type { Ask, AskAbout, RevivedNote } from "@workbench/contracts";

// The tables of 0.5.8 54b — new tables only; nothing existing is read or rewritten (a 0.5.7 gateway never opens them).
//   asks            — one row per ask conversation (이 일에 대해 묻기), keyed by the thing it is about.
//   revive_offered  — (note, reason) pairs the gateway made a topic of: never again (D6 "offered once").
//   revive_never    — notes the person said 「이 노트는 꺼내지 않기」 to: never offered again.
//   revive_looks    — when the gateway last looked for an expert (its own pace, apart from the talk's looks).

type Row = Record<string, unknown>;

export const aboutKey = (about: AskAbout) => (about.kind === "run" ? `run:${about.runId}` : about.kind === "case" ? `case:${about.caseId}` : `expert:${about.expertId}`);

export class AskStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS asks (
        id TEXT PRIMARY KEY, about TEXT NOT NULL, session_id TEXT NOT NULL UNIQUE, json TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS asks_about ON asks(about, created_at);
      CREATE TABLE IF NOT EXISTS revive_offered (
        note TEXT NOT NULL, reason TEXT NOT NULL, expert_id TEXT NOT NULL, topic_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (note, reason)
      );
      CREATE TABLE IF NOT EXISTS revive_never (note TEXT PRIMARY KEY, name TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS revive_looks (expert_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
    `);
  }

  // ── asks ──

  put(ask: Ask) {
    this.db.prepare(`INSERT INTO asks (id, about, session_id, json, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET json = excluded.json`).run(ask.id, aboutKey(ask.about), ask.sessionId, JSON.stringify(ask), ask.createdAt);
  }

  get(id: string): Ask | null {
    const row = this.db.prepare("SELECT json FROM asks WHERE id = ?").get(id) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as Ask : null;
  }

  ofSession(sessionId: string): Ask | null {
    const row = this.db.prepare("SELECT json FROM asks WHERE session_id = ?").get(sessionId) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as Ask : null;
  }

  /** Newest first. */
  of(about: AskAbout, limit = 100): Ask[] {
    return (this.db.prepare(`SELECT json FROM asks WHERE about = ? ORDER BY created_at DESC, id LIMIT ${Math.max(1, Math.min(limit, 1_000))}`).all(aboutKey(about)) as Row[]).map((row) => JSON.parse(String(row.json)) as Ask);
  }

  // ── 되살리기 ──

  offered(note: string, reason: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM revive_offered WHERE note = ? AND reason = ?").get(note, reason));
  }

  markOffered(note: string, reason: string, expertId: string, topicId: string, at: number) {
    this.db.prepare("INSERT OR IGNORE INTO revive_offered (note, reason, expert_id, topic_id, at) VALUES (?, ?, ?, ?, ?)").run(note, reason, expertId, topicId, at);
  }

  /** The note a revive topic was made of (for 「이 노트는 꺼내지 않기」 from the topic). */
  noteOfTopic(topicId: string): string | null {
    const row = this.db.prepare("SELECT note FROM revive_offered WHERE topic_id = ?").get(topicId) as Row | undefined;
    return row ? String(row.note) : null;
  }

  never(note: string): boolean { return Boolean(this.db.prepare("SELECT 1 FROM revive_never WHERE note = ?").get(note)); }
  markNever(note: string, name: string, at: number) { this.db.prepare("INSERT OR IGNORE INTO revive_never (note, name, at) VALUES (?, ?, ?)").run(note, name, at); }
  nevers(): { path: string; name: string; at: number }[] {
    return (this.db.prepare("SELECT note, name, at FROM revive_never ORDER BY at DESC").all() as Row[]).map((row) => ({ path: String(row.note), name: String(row.name), at: Number(row.at) }));
  }

  lookedAt(expertId: string): number | null {
    const row = this.db.prepare("SELECT at FROM revive_looks WHERE expert_id = ?").get(expertId) as Row | undefined;
    return row ? Number(row.at) : null;
  }
  setLooked(expertId: string, at: number) {
    this.db.prepare("INSERT INTO revive_looks (expert_id, at) VALUES (?, ?) ON CONFLICT(expert_id) DO UPDATE SET at = excluded.at").run(expertId, at);
  }
}

export type { RevivedNote };
