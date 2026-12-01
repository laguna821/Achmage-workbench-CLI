import type { DatabaseSync } from "node:sqlite";
import type { ChannelKind, OfferMessage, OfferMessageState } from "@workbench/contracts";

// The messenger part of 0.5.7 D2 in the gateway's database: new tables only (a 0.5.6 gateway never reads them).
//  - `offer_messages`: one row per message the gateway sent (or holds) to one paired chat — a proposal revision's
//    "이런 프로젝트를 만들까요?" or a case's notice — and what became of it. The press itself is checked by the channel
//    core against its own button rows (`channel_buttons`); a row here says which revision a message carries.
//  - `offer_lessons`: the memory candidates offered from a finished run's verified steps, once per (run, step).

type Row = Record<string, unknown>;
const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
const number = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export type OfferRow = OfferMessage & { noticeAt: number | null };

export class OfferStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS offer_messages (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, proposal_id TEXT, case_id TEXT, hash TEXT, revision INTEGER,
        binding_id TEXT NOT NULL, messenger TEXT NOT NULL, state TEXT NOT NULL, message_id TEXT,
        ready INTEGER NOT NULL DEFAULT 0, proceed INTEGER NOT NULL DEFAULT 0, line TEXT, approved_via TEXT, notice_at INTEGER,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS offer_messages_proposal ON offer_messages(proposal_id, created_at);
      CREATE INDEX IF NOT EXISTS offer_messages_case ON offer_messages(case_id, created_at);
      CREATE TABLE IF NOT EXISTS offer_lessons (
        run_id TEXT NOT NULL, step_id TEXT NOT NULL, expert_id TEXT NOT NULL, candidate_id TEXT, result TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (run_id, step_id)
      );
    `);
  }

  private toRow(row: Row): OfferRow {
    return {
      id: String(row.id), kind: row.kind as OfferRow["kind"], proposalId: text(row.proposal_id), caseId: text(row.case_id), hash: text(row.hash),
      revision: number(row.revision), bindingId: String(row.binding_id), messenger: row.messenger as ChannelKind, state: row.state as OfferMessageState,
      messageId: text(row.message_id), ready: Number(row.ready) === 1, proceed: Number(row.proceed) === 1, line: text(row.line),
      approvedVia: (text(row.approved_via) as OfferRow["approvedVia"]) ?? null, noticeAt: number(row.notice_at),
      createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    };
  }

  add(row: OfferRow): OfferRow {
    this.db.prepare(`INSERT INTO offer_messages (id, kind, proposal_id, case_id, hash, revision, binding_id, messenger, state, message_id, ready, proceed, line, approved_via, notice_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row.id, row.kind, row.proposalId, row.caseId, row.hash, row.revision, row.bindingId, row.messenger, row.state, row.messageId, row.ready ? 1 : 0, row.proceed ? 1 : 0, row.line, row.approvedVia ?? null, row.noticeAt, row.createdAt, row.updatedAt);
    return this.get(row.id)!;
  }

  get(id: string): OfferRow | null {
    const row = this.db.prepare("SELECT * FROM offer_messages WHERE id = ?").get(id) as Row | undefined;
    return row ? this.toRow(row) : null;
  }

  update(id: string, patch: Partial<Pick<OfferRow, "state" | "messageId" | "line" | "approvedVia">>, at: number): OfferRow {
    const columns: Record<string, string> = { state: "state", messageId: "message_id", line: "line", approvedVia: "approved_via" };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || !columns[key]) continue;
      this.db.prepare(`UPDATE offer_messages SET ${columns[key]} = ?, updated_at = ? WHERE id = ?`).run(value as string | null, at, id);
    }
    return this.get(id)!;
  }

  setReady(id: string, ready: boolean) {
    this.db.prepare("UPDATE offer_messages SET ready = ? WHERE id = ?").run(ready ? 1 : 0, id);
  }

  /** A proposal's messages, oldest first. */
  forProposal(proposalId: string): OfferRow[] {
    return (this.db.prepare("SELECT * FROM offer_messages WHERE proposal_id = ? ORDER BY created_at, rowid").all(proposalId) as Row[]).map((row) => this.toRow(row));
  }

  forCase(caseId: string): OfferRow[] {
    return (this.db.prepare("SELECT * FROM offer_messages WHERE case_id = ? AND kind = 'case' ORDER BY created_at, rowid").all(caseId) as Row[]).map((row) => this.toRow(row));
  }

  /** Messages in a state (held ones to send when a chat opens; snoozed ones to send again; approved ones to follow). */
  inState(states: OfferMessageState[]): OfferRow[] {
    return (this.db.prepare(`SELECT * FROM offer_messages WHERE state IN (${states.map(() => "?").join(", ")}) ORDER BY created_at, rowid`).all(...states) as Row[]).map((row) => this.toRow(row));
  }

  /** Proposals that have any message (to look at again at start). */
  proposals(): string[] {
    return (this.db.prepare("SELECT DISTINCT proposal_id FROM offer_messages WHERE proposal_id IS NOT NULL").all() as Row[]).map((row) => String(row.proposal_id));
  }

  list(limit = 500): OfferRow[] {
    return (this.db.prepare("SELECT * FROM offer_messages ORDER BY created_at DESC, rowid DESC LIMIT ?").all(limit) as Row[]).map((row) => this.toRow(row));
  }

  // ── lessons back ───────────────────────────────────────────────────────────────────────────────

  lessonOf(runId: string, stepId: string): { expertId: string; candidateId: string | null; result: string } | null {
    const row = this.db.prepare("SELECT * FROM offer_lessons WHERE run_id = ? AND step_id = ?").get(runId, stepId) as Row | undefined;
    return row ? { expertId: String(row.expert_id), candidateId: text(row.candidate_id), result: String(row.result) } : null;
  }

  /** Recorded once: false when a row for (run, step) already exists. */
  recordLesson(input: { runId: string; stepId: string; expertId: string; candidateId: string | null; result: string; at: number }): boolean {
    return Number(this.db.prepare("INSERT OR IGNORE INTO offer_lessons (run_id, step_id, expert_id, candidate_id, result, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(input.runId, input.stepId, input.expertId, input.candidateId, input.result, input.at).changes) > 0;
  }
}
