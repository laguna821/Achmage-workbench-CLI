import type { DatabaseSync } from "node:sqlite";
import type { ProjectProposal, ProposalDraft, ProposalEntrance, ProposalRevision, ProposalState, ReadinessItem, ReentryRef, RequestActor } from "@workbench/contracts";
import { CaseStore } from "./case-store.ts";
import { OfferStore } from "./offer-store.ts";
import { revisionHash } from "./hash.ts";
import { ProvisionStore } from "./provision-store.ts";
import { RunStore } from "./run-store.ts";

// The bot units' tables (0.5.7), in the gateway's database beside the existing ones. New tables only: a 0.5.6
// gateway never reads them, and nothing existing is rewritten (`proposals` is the document proposals' table, so
// these are `project_proposals`). Later units (grants, provisions, teams, runs, journal) add their own beside these.
//
// A revision is never edited: a changed draft is a new row; the same draft as the newest revision is that revision.

export const PROPOSAL_REVISION_LIMIT = 200;

type Row = Record<string, unknown>;
const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
const number = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export type ProposalRecord = Omit<ProjectProposal, "revisions"> & { revisionCount: number };

export class BotStore {
  private readonly db: DatabaseSync;
  /** 0.5.7 B3 / B4: provisioning operations and teams (provision-store.ts). */
  readonly provisions: ProvisionStore;
  /** 0.5.7 B5–B7: workflow runs, their steps and the work journal (run-store.ts). */
  readonly runs: RunStore;
  /** 0.5.7 D1: cases and their tombstones (case-store.ts). */
  readonly cases: CaseStore;
  /** 0.5.7 D2: the proposals' and cases' messenger messages, and lessons offered back (offer-store.ts). */
  readonly offers: OfferStore;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.provisions = new ProvisionStore(db);
    this.runs = new RunStore(db);
    this.cases = new CaseStore(db);
    this.offers = new OfferStore(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_proposals (
        id TEXT PRIMARY KEY, work_id TEXT, entrance TEXT, case_id TEXT, creator_session_id TEXT, from_session_id TEXT,
        state TEXT NOT NULL, approved_hash TEXT, approved_at INTEGER, provision_id TEXT, snoozed_until INTEGER,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS project_proposals_work ON project_proposals(work_id, state);
      CREATE INDEX IF NOT EXISTS project_proposals_creator ON project_proposals(creator_session_id);
      CREATE TABLE IF NOT EXISTS project_proposal_revisions (
        proposal_id TEXT NOT NULL, seq INTEGER NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL,
        content TEXT NOT NULL, readiness TEXT NOT NULL,
        PRIMARY KEY (proposal_id, seq)
      );
    `);
    // 0.5.8 51d: what a re-entry was started from (JSON, null otherwise). A column added, nothing rewritten: a 0.5.7
    // gateway reads the table as before (it names its columns in SELECT * rows and ignores this one).
    const columns = (db.prepare(`PRAGMA table_info(project_proposals)`).all() as Row[]).map((row) => String(row.name));
    if (!columns.includes("reentry")) db.exec(`ALTER TABLE project_proposals ADD COLUMN reentry TEXT`);
  }

  private transaction<T>(run: () => T): T {
    // 0.5.8 55a: inside the caller's transaction (an amended plan applied as one transition) — part of it.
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

  private toRecord(row: Row): ProposalRecord {
    return {
      id: String(row.id), caseId: text(row.case_id), creatorSessionId: text(row.creator_session_id), state: row.state as ProposalState,
      approvedHash: text(row.approved_hash), approvedAt: number(row.approved_at), provisionId: text(row.provision_id),
      createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
      workId: text(row.work_id), entrance: (text(row.entrance) as ProposalEntrance | null) ?? undefined, fromSessionId: text(row.from_session_id),
      snoozedUntil: number(row.snoozed_until), revisionCount: Number(row.revisions ?? 0),
      ...(row.reentry ? { reentry: JSON.parse(String(row.reentry)) as ReentryRef } : {}),
    };
  }

  private toRevision(row: Row): ProposalRevision {
    const content = JSON.parse(String(row.content)) as ProposalDraft;
    return { hash: String(row.hash), at: Number(row.at), by: JSON.parse(String(row.by)) as RequestActor, ...content, readiness: JSON.parse(String(row.readiness)) as ReadinessItem[] };
  }

  create(input: { id: string; workId: string | null; entrance: ProposalEntrance | null; caseId?: string | null; creatorSessionId?: string | null; fromSessionId?: string | null; state: ProposalState; at: number; reentry?: ReentryRef | null }): ProjectProposal {
    this.db.prepare(`INSERT INTO project_proposals (id, work_id, entrance, case_id, creator_session_id, from_session_id, state, created_at, updated_at, reentry) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.id, input.workId, input.entrance, input.caseId ?? null, input.creatorSessionId ?? null, input.fromSessionId ?? null, input.state, input.at, input.at, input.reentry ? JSON.stringify(input.reentry) : null);
    return this.get(input.id)!;
  }

  record(id: string): ProposalRecord | null {
    const row = this.db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM project_proposal_revisions r WHERE r.proposal_id = p.id) AS revisions FROM project_proposals p WHERE p.id = ?`).get(id) as Row | undefined;
    return row ? this.toRecord(row) : null;
  }

  get(id: string): ProjectProposal | null {
    const record = this.record(id);
    if (!record) return null;
    const { revisionCount: _count, ...proposal } = record;
    return { ...proposal, revisions: this.revisions(id) };
  }

  revisions(id: string): ProposalRevision[] {
    return (this.db.prepare(`SELECT * FROM project_proposal_revisions WHERE proposal_id = ? ORDER BY seq`).all(id) as Row[]).map((row) => this.toRevision(row));
  }

  /** The newest revision and its number (1 for the first). */
  current(id: string): { revision: ProposalRevision; number: number } | null {
    const row = this.db.prepare(`SELECT * FROM project_proposal_revisions WHERE proposal_id = ? ORDER BY seq DESC LIMIT 1`).get(id) as Row | undefined;
    return row ? { revision: this.toRevision(row), number: Number(row.seq) } : null;
  }

  /** Newest first; a project's only when `workId` is given. */
  list(workId?: string | null): ProposalRecord[] {
    const where = workId ? "WHERE p.work_id = ?" : "";
    const rows = this.db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM project_proposal_revisions r WHERE r.proposal_id = p.id) AS revisions FROM project_proposals p ${where} ORDER BY p.updated_at DESC, p.id`).all(...(workId ? [workId] : [])) as Row[];
    return rows.map((row) => this.toRecord(row));
  }

  /** The proposal a creator conversation writes (the newest one it is the creator of). */
  byCreator(sessionId: string): ProposalRecord | null {
    const row = this.db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM project_proposal_revisions r WHERE r.proposal_id = p.id) AS revisions FROM project_proposals p WHERE p.creator_session_id = ? ORDER BY p.created_at DESC LIMIT 1`).get(sessionId) as Row | undefined;
    return row ? this.toRecord(row) : null;
  }

  setCreator(id: string, sessionId: string, at: number) {
    this.db.prepare(`UPDATE project_proposals SET creator_session_id = ?, updated_at = ? WHERE id = ?`).run(sessionId, at, id);
  }

  setState(id: string, state: ProposalState, at: number, snoozedUntil?: number | null) {
    if (snoozedUntil === undefined) this.db.prepare(`UPDATE project_proposals SET state = ?, updated_at = ? WHERE id = ?`).run(state, at, id);
    else this.db.prepare(`UPDATE project_proposals SET state = ?, snoozed_until = ?, updated_at = ? WHERE id = ?`).run(state, snoozedUntil, at, id);
  }

  /**
   * A draft as the newest revision: the same content as the newest revision is that revision (nothing written);
   * otherwise a new row. `check` runs inside the same transaction (the proposal's state may have changed meanwhile).
   */
  append(id: string, draft: ProposalDraft, readiness: ReadinessItem[], by: RequestActor, at: number, check: (record: ProposalRecord) => void): { revision: ProposalRevision; number: number; appended: boolean } {
    const hash = revisionHash(draft);
    return this.transaction(() => {
      const record = this.record(id);
      if (!record) throw new Error("proposal missing");
      check(record);
      const last = this.current(id);
      if (last && last.revision.hash === hash) return { ...last, appended: false };
      const seq = (last?.number ?? 0) + 1;
      if (seq > PROPOSAL_REVISION_LIMIT) throw new RevisionLimit();
      this.db.prepare(`INSERT INTO project_proposal_revisions (proposal_id, seq, hash, at, by, content, readiness) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(id, seq, hash, at, JSON.stringify(by), JSON.stringify(draft), JSON.stringify(readiness));
      this.db.prepare(`UPDATE project_proposals SET updated_at = ? WHERE id = ?`).run(at, id);
      return { revision: { hash, at, by, ...draft, readiness }, number: seq, appended: true };
    });
  }

  /** Approves with `hash` once: the first approval is kept (a second call reads it back). `provisionId` null: a no-team answer taken (0.5.8 51d). */
  approve(id: string, hash: string, provisionId: string | null, at: number, check: (record: ProposalRecord, current: string | null) => void): ProposalRecord {
    return this.transaction(() => {
      const record = this.record(id);
      if (!record) throw new Error("proposal missing");
      check(record, this.current(id)?.revision.hash ?? null);
      if ((record.state === "approved" || record.state === "provisioning" || record.state === "active") && record.approvedHash === hash) return record;
      this.db.prepare(`UPDATE project_proposals SET state = 'approved', approved_hash = ?, approved_at = ?, provision_id = ?, snoozed_until = NULL, updated_at = ? WHERE id = ?`).run(hash, at, provisionId, at, id);
      return this.record(id)!;
    });
  }

  /** Open proposals of the same project and entrance that a new one replaces. */
  supersede(workId: string, entrance: ProposalEntrance, except: string, at: number): string[] {
    const rows = this.db.prepare(`SELECT id FROM project_proposals WHERE work_id = ? AND entrance = ? AND id != ? AND state IN ('draft', 'offered', 'interviewing')`).all(workId, entrance, except) as Row[];
    for (const row of rows) this.setState(String(row.id), "superseded", at);
    return rows.map((row) => String(row.id));
  }
}

export class RevisionLimit extends Error {
  constructor() { super(`제안의 판이 ${PROPOSAL_REVISION_LIMIT}개를 넘었습니다. 새로 시작해 주세요.`); }
}
