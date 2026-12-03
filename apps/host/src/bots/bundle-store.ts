import type { DatabaseSync } from "node:sqlite";
import type { BundleKind, HandonView, Received, ReceivedState } from "@workbench/contracts";

// The tables of 0.5.8 55b — new tables only; nothing existing is read or rewritten (a 0.5.7 gateway never opens them).
//   handon_received    — one row per bundle taken in (들이기): what it was, its sha256 (the file itself is kept read-only
//                        under <data>/received/<sha256>.zip — 「받은 그대로」), what it became (a proposal / an expert).
//   handon_views       — the view a team (keyed by its project) or an expert opens in: the one the person last chose.
//   handon_candidates  — E3 lines the person offered as candidates for the next amendment (sent_at: handed to a creator).

type Row = Record<string, unknown>;

export type Candidate = { id: string; workId: string; key: string; line: string; at: number; sentAt: number | null };

export class HandonStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS handon_received (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, received_at INTEGER NOT NULL,
        state TEXT NOT NULL, proposal_id TEXT, expert_id TEXT, work_id TEXT
      );
      CREATE INDEX IF NOT EXISTS handon_received_proposal ON handon_received(proposal_id);
      CREATE TABLE IF NOT EXISTS handon_views (subject TEXT PRIMARY KEY, view TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS handon_candidates (
        id TEXT PRIMARY KEY, work_id TEXT NOT NULL, key TEXT NOT NULL, line TEXT NOT NULL, at INTEGER NOT NULL, sent_at INTEGER,
        UNIQUE (work_id, key)
      );
    `);
  }

  private received(row: Row): Received {
    return {
      id: String(row.id), kind: String(row.kind) as BundleKind, title: String(row.title), sha256: String(row.sha256), bytes: Number(row.bytes), receivedAt: Number(row.received_at),
      state: String(row.state) as ReceivedState, proposalId: row.proposal_id ? String(row.proposal_id) : null, expertId: row.expert_id ? String(row.expert_id) : null, workId: row.work_id ? String(row.work_id) : null,
    };
  }

  addReceived(entry: Received) {
    this.db.prepare(`INSERT INTO handon_received (id, kind, title, sha256, bytes, received_at, state, proposal_id, expert_id, work_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(entry.id, entry.kind, entry.title, entry.sha256, entry.bytes, entry.receivedAt, entry.state, entry.proposalId, entry.expertId, entry.workId);
  }

  updateReceived(id: string, patch: Partial<Pick<Received, "state" | "proposalId" | "expertId" | "workId">>) {
    const now = this.getReceived(id);
    if (!now) return;
    const next = { ...now, ...patch };
    this.db.prepare(`UPDATE handon_received SET state = ?, proposal_id = ?, expert_id = ?, work_id = ? WHERE id = ?`).run(next.state, next.proposalId, next.expertId, next.workId, id);
  }

  getReceived(id: string): Received | null {
    const row = this.db.prepare(`SELECT * FROM handon_received WHERE id = ?`).get(id) as Row | undefined;
    return row ? this.received(row) : null;
  }

  receivedList(): Received[] {
    return (this.db.prepare(`SELECT * FROM handon_received ORDER BY received_at DESC, id`).all() as Row[]).map((row) => this.received(row));
  }

  byProposal(proposalId: string): Received | null {
    const row = this.db.prepare(`SELECT * FROM handon_received WHERE proposal_id = ?`).get(proposalId) as Row | undefined;
    return row ? this.received(row) : null;
  }

  byExpert(expertId: string): Received | null {
    const row = this.db.prepare(`SELECT * FROM handon_received WHERE expert_id = ?`).get(expertId) as Row | undefined;
    return row ? this.received(row) : null;
  }

  byWork(workId: string): Received | null {
    const row = this.db.prepare(`SELECT * FROM handon_received WHERE work_id = ? ORDER BY received_at DESC`).get(workId) as Row | undefined;
    return row ? this.received(row) : null;
  }

  /** The same file taken in before and still waiting (no second proposal for the same bundle while one waits). */
  waitingWithHash(sha256: string): Received | null {
    const row = this.db.prepare(`SELECT * FROM handon_received WHERE sha256 = ? AND state = 'received' ORDER BY received_at DESC`).get(sha256) as Row | undefined;
    return row ? this.received(row) : null;
  }

  // ── views ──

  view(subject: string): { view: HandonView; at: number } | null {
    const row = this.db.prepare(`SELECT view, at FROM handon_views WHERE subject = ?`).get(subject) as Row | undefined;
    return row ? { view: String(row.view) as HandonView, at: Number(row.at) } : null;
  }

  setView(subject: string, view: HandonView, at: number) {
    this.db.prepare(`INSERT INTO handon_views (subject, view, at) VALUES (?, ?, ?) ON CONFLICT(subject) DO UPDATE SET view = excluded.view, at = excluded.at`).run(subject, view, at);
  }

  // ── E3 candidates ──

  addCandidate(entry: Omit<Candidate, "sentAt">): boolean {
    const result = this.db.prepare(`INSERT OR IGNORE INTO handon_candidates (id, work_id, key, line, at, sent_at) VALUES (?, ?, ?, ?, ?, NULL)`).run(entry.id, entry.workId, entry.key, entry.line, entry.at);
    return Number(result.changes) > 0;
  }

  candidates(workId: string): Candidate[] {
    return (this.db.prepare(`SELECT * FROM handon_candidates WHERE work_id = ? ORDER BY at, id`).all(workId) as Row[]).map((row) => ({
      id: String(row.id), workId: String(row.work_id), key: String(row.key), line: String(row.line), at: Number(row.at), sentAt: row.sent_at === null || row.sent_at === undefined ? null : Number(row.sent_at),
    }));
  }

  markSent(ids: string[], at: number) {
    const statement = this.db.prepare(`UPDATE handon_candidates SET sent_at = ? WHERE id = ? AND sent_at IS NULL`);
    for (const id of ids) statement.run(at, id);
  }
}
