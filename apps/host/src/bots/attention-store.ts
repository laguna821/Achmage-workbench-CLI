import type { DatabaseSync } from "node:sqlite";
import type { SaidFirstKind } from "@workbench/contracts";

// The attention number's record (0.5.8 52a, rule 14): one row per thing the system asked to say first on a messenger,
// with the answer it got. A new table an older gateway never reads; nothing existing is rewritten.

type Row = Record<string, unknown>;

export type SaidRow = { kind: SaidFirstKind; ref: string; day: string; admitted: boolean; at: number };

export class AttentionStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS said_first (
        kind TEXT NOT NULL, ref TEXT NOT NULL, day TEXT NOT NULL, admitted INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (kind, ref)
      );
      CREATE INDEX IF NOT EXISTS said_first_day ON said_first(day);
    `);
  }

  get(kind: SaidFirstKind, ref: string): SaidRow | null {
    const row = this.db.prepare("SELECT kind, ref, day, admitted, at FROM said_first WHERE kind = ? AND ref = ?").get(kind, ref) as Row | undefined;
    return row ? { kind: String(row.kind) as SaidFirstKind, ref: String(row.ref), day: String(row.day), admitted: Number(row.admitted) === 1, at: Number(row.at) } : null;
  }

  /** Insert once: false when a row for (kind, ref) was already there. */
  add(row: SaidRow): boolean {
    return Number(this.db.prepare("INSERT OR IGNORE INTO said_first (kind, ref, day, admitted, at) VALUES (?, ?, ?, ?, ?)").run(row.kind, row.ref, row.day, row.admitted ? 1 : 0, row.at).changes) > 0;
  }

  day(day: string): SaidRow[] {
    return (this.db.prepare("SELECT kind, ref, day, admitted, at FROM said_first WHERE day = ? ORDER BY at").all(day) as Row[])
      .map((row) => ({ kind: String(row.kind) as SaidFirstKind, ref: String(row.ref), day: String(row.day), admitted: Number(row.admitted) === 1, at: Number(row.at) }));
  }

  /** Rows older than `before` go (their refs are not asked again after so long). */
  prune(before: number) {
    this.db.prepare("DELETE FROM said_first WHERE at < ?").run(before);
  }
}
