import type { DatabaseSync } from "node:sqlite";
import type { OutwardDraft, OutwardState } from "@workbench/contracts";

// Members' drafts of what goes outside (0.5.8 unit 53b). One row per (draft, revision); a new table only — a 0.5.7
// gateway never reads it. Everything in a row was written by the gateway from a member's checked, scrubbed input; the
// state and the person's decisions are written only by the outward service from a card decision.
//   outward_drafts   draft id, revision, run, step, work, conversation, state, when, the draft as JSON

type Row = Record<string, unknown>;

export class OutwardStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS outward_drafts (
        id TEXT NOT NULL, revision INTEGER NOT NULL, run_id TEXT NOT NULL, step_id TEXT NOT NULL, work_id TEXT NOT NULL,
        session_id TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, json TEXT NOT NULL,
        PRIMARY KEY (id, revision)
      );
      CREATE INDEX IF NOT EXISTS outward_drafts_step ON outward_drafts(step_id, at);
      CREATE INDEX IF NOT EXISTS outward_drafts_state ON outward_drafts(state);
    `);
  }

  private draft(row: Row): OutwardDraft {
    return { ...(JSON.parse(String(row.json)) as OutwardDraft), state: String(row.state) as OutwardState };
  }

  /** A new revision (the gateway's own; an existing (id, revision) is never overwritten). */
  add(draft: OutwardDraft): void {
    this.db.prepare("INSERT INTO outward_drafts (id, revision, run_id, step_id, work_id, session_id, state, at, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(draft.id, draft.revision, draft.runId, draft.stepId, draft.workId, draft.sessionId, draft.state, draft.at, JSON.stringify(draft));
  }

  /** The state and the person's marks of one revision (the content never changes). */
  save(draft: OutwardDraft): void {
    this.db.prepare("UPDATE outward_drafts SET state = ?, json = ? WHERE id = ? AND revision = ?").run(draft.state, JSON.stringify(draft), draft.id, draft.revision);
  }

  get(id: string, revision: number): OutwardDraft | null {
    const row = this.db.prepare("SELECT * FROM outward_drafts WHERE id = ? AND revision = ?").get(id, revision) as Row | undefined;
    return row ? this.draft(row) : null;
  }

  /** The newest revision of a draft. */
  latest(id: string): OutwardDraft | null {
    const row = this.db.prepare("SELECT * FROM outward_drafts WHERE id = ? ORDER BY revision DESC LIMIT 1").get(id) as Row | undefined;
    return row ? this.draft(row) : null;
  }

  /** The newest draft of a step (any state), or null. */
  ofStep(stepId: string): OutwardDraft | null {
    const row = this.db.prepare("SELECT * FROM outward_drafts WHERE step_id = ? ORDER BY at DESC, revision DESC LIMIT 1").get(stepId) as Row | undefined;
    return row ? this.draft(row) : null;
  }

  /** Revisions on a person's card now (open or handed over), NEWEST first (review F7: old rows never starve a new card; bounded). */
  live(limit = 200): OutwardDraft[] {
    return (this.db.prepare(`SELECT * FROM outward_drafts WHERE state IN ('open', 'handed') ORDER BY at DESC, revision DESC LIMIT ${Math.max(1, Math.min(1000, Math.floor(limit)))}`).all() as Row[]).map((row) => this.draft(row));
  }

  /** Revisions of a conversation that wait on the person (open or handed over), newest first. */
  waitingOf(sessionId: string): OutwardDraft[] {
    return (this.db.prepare("SELECT * FROM outward_drafts WHERE session_id = ? AND state IN ('open', 'handed') ORDER BY at DESC LIMIT 20").all(sessionId) as Row[]).map((row) => this.draft(row));
  }
}
