import type { DatabaseSync } from "node:sqlite";
import type { Case } from "@workbench/contracts";

// The cases' own tables (0.5.7 D1, plan § 3.4), beside the other bot tables: new tables an older gateway never reads.
//   cases          one row per case; `identity` and `primary_key` are what a filing is matched by (rules: case-rules.ts),
//                  `merged_into` set when the person merged it into another.
//   case_closures  the tombstone of a dismissed / resolved case for 30 days: a filing with the same identity or the same
//                  primary source is recorded on the closed case (and reopens it only when a source's version changed).

type Row = Record<string, unknown>;
const parse = (row: Row | undefined) => (row ? (JSON.parse(String(row.json)) as Case) : null);

export class CaseStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS cases (
        id TEXT PRIMARY KEY, identity TEXT NOT NULL, primary_key TEXT NOT NULL, state TEXT NOT NULL, merged_into TEXT,
        json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS cases_identity ON cases(identity);
      CREATE INDEX IF NOT EXISTS cases_primary ON cases(primary_key);
      CREATE INDEX IF NOT EXISTS cases_state ON cases(state, updated_at);
      CREATE TABLE IF NOT EXISTS case_closures (
        case_id TEXT PRIMARY KEY, identity TEXT NOT NULL, primary_key TEXT NOT NULL, closed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS case_closures_identity ON case_closures(identity);
      CREATE INDEX IF NOT EXISTS case_closures_primary ON case_closures(primary_key);
    `);
  }

  /** One change of the cases as one (BEGIN IMMEDIATE): a filing's match and write cannot interleave with another's. */
  transaction<T>(run: () => T): T {
    if (this.db.isTransaction) return run();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  get(id: string): Case | null {
    return parse(this.db.prepare("SELECT json FROM cases WHERE id = ?").get(id) as Row | undefined);
  }

  put(entry: Case, primaryKey: string) {
    this.db.prepare(`INSERT INTO cases (id, identity, primary_key, state, merged_into, json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET state = excluded.state, merged_into = excluded.merged_into, json = excluded.json, updated_at = excluded.updated_at`)
      .run(entry.id, entry.identity, primaryKey, entry.state, entry.mergedInto ?? null, JSON.stringify(entry), entry.createdAt, entry.updatedAt);
  }

  /** Cases not closed whose identity or primary source is this one, newest first (merged ones included: the caller follows them). */
  live(identity: string, primaryKey: string): Case[] {
    return (this.db.prepare(`SELECT json FROM cases WHERE (identity = ? OR primary_key = ?) AND state NOT IN ('dismissed', 'resolved') ORDER BY (identity = ?) DESC, updated_at DESC, id`)
      .all(identity, primaryKey, identity) as Row[]).map((row) => parse(row)!);
  }

  /** Closed cases whose tombstone is still there (not expired at `now`) for this identity or primary source, newest first. */
  tombstoned(identity: string, primaryKey: string, now: number): Case[] {
    return (this.db.prepare(`SELECT c.json FROM case_closures t JOIN cases c ON c.id = t.case_id WHERE (t.identity = ? OR t.primary_key = ?) AND t.expires_at > ?
      ORDER BY (t.identity = ?) DESC, t.closed_at DESC, c.id`).all(identity, primaryKey, now, identity) as Row[]).map((row) => parse(row)!);
  }

  close(entry: Case, primaryKey: string, closedAt: number, expiresAt: number) {
    this.db.prepare(`INSERT INTO case_closures (case_id, identity, primary_key, closed_at, expires_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(case_id) DO UPDATE SET closed_at = excluded.closed_at, expires_at = excluded.expires_at`).run(entry.id, entry.identity, primaryKey, closedAt, expiresAt);
  }

  reopen(caseId: string) {
    this.db.prepare("DELETE FROM case_closures WHERE case_id = ?").run(caseId);
  }

  tombstone(caseId: string): { closedAt: number; expiresAt: number } | null {
    const row = this.db.prepare("SELECT closed_at, expires_at FROM case_closures WHERE case_id = ?").get(caseId) as Row | undefined;
    return row ? { closedAt: Number(row.closed_at), expiresAt: Number(row.expires_at) } : null;
  }

  /** Expired tombstones forgotten (the closed case itself stays, for the record). */
  prune(now: number): number {
    return Number(this.db.prepare("DELETE FROM case_closures WHERE expires_at <= ?").run(now).changes);
  }

  /** Open cases (open, offered, snoozed, accepted), not merged, newest first. */
  open(limit = 1_000): Case[] {
    return (this.db.prepare(`SELECT json FROM cases WHERE state IN ('open', 'offered', 'snoozed', 'accepted') AND merged_into IS NULL ORDER BY updated_at DESC, id LIMIT ?`).all(limit) as Row[]).map((row) => parse(row)!);
  }

  /** Every case not merged (closed ones too), newest first. */
  all(limit = 1_000): Case[] {
    return (this.db.prepare(`SELECT json FROM cases WHERE merged_into IS NULL ORDER BY updated_at DESC, id LIMIT ?`).all(limit) as Row[]).map((row) => parse(row)!);
  }

  countOpen(): number {
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM cases WHERE state IN ('open', 'offered', 'snoozed', 'accepted') AND merged_into IS NULL`).get() as Row).n);
  }
}
