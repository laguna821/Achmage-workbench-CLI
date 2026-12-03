import type { DatabaseSync } from "node:sqlite";
import type { CardPlace, LedgerOutsideState } from "@workbench/contracts";

// The person's ledger's own records (0.5.8 unit 51e). Everything it COUNTS is read from records other parts already keep;
// these two tables hold only what nothing else records. New tables only: a 0.5.7 gateway never reads them.
//   person_ledger_runs   one row per run that ended under a gateway with the ledger: the answer to 「Workbench 밖에서 손으로
//                        고친 것이 있었나요?」 (none / some / skipped; null while not answered), its one line, where and when;
//                        whether the note's 「## 사람의 장부」 has the run as it is now (`written`), and why not (`problem`)
//   person_ledger_meta   `since`: when the ledger first ran here — runs that ended before are never written into a note

type Row = Record<string, unknown>;

export type LedgerRunRow = {
  runId: string; workId: string; endedAt: number;
  outside: "none" | "some" | "skipped" | null; line: string | null; answeredAt: number | null; place: CardPlace | null;
  written: boolean; problem: string | null;
};

export class LedgerStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS person_ledger_runs (
        run_id TEXT PRIMARY KEY, work_id TEXT NOT NULL, ended_at INTEGER NOT NULL,
        outside TEXT, line TEXT, answered_at INTEGER, place TEXT, written INTEGER NOT NULL DEFAULT 0, problem TEXT
      );
      CREATE INDEX IF NOT EXISTS person_ledger_runs_work ON person_ledger_runs(work_id, ended_at);
      CREATE TABLE IF NOT EXISTS person_ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  private row(row: Row): LedgerRunRow {
    return {
      runId: String(row.run_id), workId: String(row.work_id), endedAt: Number(row.ended_at),
      outside: (row.outside ?? null) as LedgerRunRow["outside"], line: row.line == null ? null : String(row.line),
      answeredAt: row.answered_at == null ? null : Number(row.answered_at), place: (row.place ?? null) as CardPlace | null,
      written: Number(row.written) === 1, problem: row.problem == null ? null : String(row.problem),
    };
  }

  /** When the ledger first ran on this data (set once). */
  since(now: number): number {
    this.db.prepare("INSERT OR IGNORE INTO person_ledger_meta (key, value) VALUES ('since', ?)").run(String(now));
    return Number((this.db.prepare("SELECT value FROM person_ledger_meta WHERE key = 'since'").get() as Row).value);
  }

  get(runId: string): LedgerRunRow | null {
    const row = this.db.prepare("SELECT * FROM person_ledger_runs WHERE run_id = ?").get(runId) as Row | undefined;
    return row ? this.row(row) : null;
  }

  /** The row of an ended run, made once (a second call keeps the first). Answers whether it was made now. */
  ended(runId: string, workId: string, endedAt: number): boolean {
    return Number(this.db.prepare("INSERT OR IGNORE INTO person_ledger_runs (run_id, work_id, ended_at) VALUES (?, ?, ?)").run(runId, workId, endedAt).changes) > 0;
  }

  forWork(workId: string): LedgerRunRow[] {
    return (this.db.prepare("SELECT * FROM person_ledger_runs WHERE work_id = ? ORDER BY ended_at, run_id").all(workId) as Row[]).map((row) => this.row(row));
  }

  /** Rows whose outside question is still open and ended after `since`. */
  open(since: number): LedgerRunRow[] {
    return (this.db.prepare("SELECT * FROM person_ledger_runs WHERE outside IS NULL AND ended_at >= ? ORDER BY ended_at DESC").all(since) as Row[]).map((row) => this.row(row));
  }

  /** Projects whose note does not show their runs as they are now. */
  unwritten(): string[] {
    return (this.db.prepare("SELECT DISTINCT work_id FROM person_ledger_runs WHERE written = 0").all() as Row[]).map((row) => String(row.work_id));
  }

  /** The answer, once: a second answer is refused (false). */
  answer(runId: string, outside: "none" | "some" | "skipped", line: string | null, at: number, place: CardPlace): boolean {
    return Number(this.db.prepare("UPDATE person_ledger_runs SET outside = ?, line = ?, answered_at = ?, place = ?, written = 0 WHERE run_id = ? AND outside IS NULL")
      .run(outside, line, at, place, runId).changes) > 0;
  }

  setWritten(workId: string, written: boolean, problem: string | null) {
    this.db.prepare("UPDATE person_ledger_runs SET written = ?, problem = ? WHERE work_id = ?").run(written ? 1 : 0, problem, workId);
  }

  // ── reading other units' records (read only; a missing table reads as nothing) ─────────────────

  receivedTeam(proposalId: string): boolean {
    try { return Boolean(this.db.prepare("SELECT 1 FROM handon_received WHERE kind = 'team' AND proposal_id = ?").get(proposalId)); }
    catch { return false; } // The installed unit predates imported teams.
  }

  /** Before v0.5.9 the offer was durably recorded here, without a journal event. */
  earlierShorten(runId: string): number | null {
    try {
      const row = this.db.prepare("SELECT created_at FROM amend_shorten WHERE run_id = ?").get(runId);
      return row ? Number(row.created_at) : null;
    } catch { return null; }
  }

  /** The messenger a plan was approved from (0.5.7 D2 offers: `approved_via = 'messenger'`), or null. */
  messengerApproval(proposalId: string): CardPlace | null {
    try {
      const row = this.db.prepare("SELECT messenger FROM offer_messages WHERE proposal_id = ? AND approved_via = 'messenger' ORDER BY updated_at LIMIT 1").get(proposalId) as Row | undefined;
      const messenger = row ? String(row.messenger) : null;
      return messenger === "telegram" || messenger === "slack" ? messenger : null;
    } catch { return null; }
  }

  /** The person's card decisions (0.5.8 51a, `person_card_decisions`) between two times, oldest first. */
  cardDecisions(from: number, until: number): { cardId: string; choiceId: string; place: CardPlace; at: number }[] {
    try {
      return (this.db.prepare("SELECT card_id, choice_id, place, at FROM person_card_decisions WHERE at >= ? AND at <= ? ORDER BY at").all(from, until) as Row[])
        .map((row) => ({ cardId: String(row.card_id), choiceId: String(row.choice_id), place: String(row.place) as CardPlace, at: Number(row.at) }));
    } catch { return []; }
  }

  /** The state of the outside row as the ledger shows it. */
  static outsideState(row: LedgerRunRow | null, now: number, days: number): LedgerOutsideState {
    if (!row) return "not_asked";
    if (row.outside === "none" || row.outside === "some") return row.outside;
    if (row.outside === "skipped") return "skipped";
    return now - row.endedAt > days * 86_400_000 ? "expired" : "open";
  }
}
