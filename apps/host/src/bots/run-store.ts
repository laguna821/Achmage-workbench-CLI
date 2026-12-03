import type { DatabaseSync } from "node:sqlite";
import type { JournalEntry, WorkflowRun, WorkflowStep } from "@workbench/contracts";

// The tables of 0.5.7 B5–B7 (`workflow_runs`, `workflow_steps`, `bot_journal`), in the gateway's database beside the
// proposals' and teams' tables. New tables only: a 0.5.6 gateway never reads them. A run and a step are kept as one JSON
// value each with the columns the gateway looks them up by; a journal entry has its own key, so writing the same
// transition twice (a restart in the middle) keeps one entry.

type Row = Record<string, unknown>;

// The 12-19 slide workflow saved its tool outage using this exact old signal.
function readStep(row: Row): WorkflowStep {
  const step = JSON.parse(String(row.data)) as WorkflowStep;
  const wait = step.waiting;
  if (step.state === "waiting_external" && wait?.kind === "external" && wait.key === "slide-browser-command-unblocked"
    && !wait.outward && !wait.until && !wait.folder && !wait.arrived && !wait.signal) {
    return { ...step, state: "waiting_tool", waiting: { kind: "tool", for: wait.for, since: wait.since } };
  }
  return step;
}

export type RunRecord = Omit<WorkflowRun, "steps">;

export class RunStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS workflow_runs (
        id TEXT PRIMARY KEY, work_id TEXT NOT NULL, team_id TEXT NOT NULL, revision_hash TEXT NOT NULL, state TEXT NOT NULL,
        data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE (team_id, revision_hash)
      );
      CREATE INDEX IF NOT EXISTS workflow_runs_work ON workflow_runs(work_id, state);
      CREATE TABLE IF NOT EXISTS workflow_steps (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, seq INTEGER NOT NULL, state TEXT NOT NULL, session_id TEXT, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workflow_steps_run ON workflow_steps(run_id, seq);
      CREATE INDEX IF NOT EXISTS workflow_steps_session ON workflow_steps(session_id, state);
      CREATE TABLE IF NOT EXISTS bot_journal (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, key TEXT UNIQUE, work_id TEXT NOT NULL, run_id TEXT, step_id TEXT,
        kind TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL, projected INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS bot_journal_work ON bot_journal(work_id, seq);
      CREATE TABLE IF NOT EXISTS workflow_budget (grant_id TEXT PRIMARY KEY, day TEXT NOT NULL, dispatches INTEGER NOT NULL);
    `);
  }

  /** In the caller's transaction when one is open; else its own. */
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

  // ── runs and steps ──────────────────────────────────────────────────────────────────────────

  private toRun(row: Row): WorkflowRun {
    const record = JSON.parse(String(row.data)) as RunRecord;
    const steps = this.steps(String(row.id));
    const state = record.state === "waiting_external" && steps.some(step => step.state === "waiting_tool") ? "waiting_tool" : record.state;
    return { ...record, state, steps };
  }

  run(id: string): WorkflowRun | null {
    const row = this.db.prepare(`SELECT * FROM workflow_runs WHERE id = ?`).get(id) as Row | undefined;
    return row ? this.toRun(row) : null;
  }

  /** The run of a team for an approved revision (one per pair). */
  runOf(teamId: string, revisionHash: string): WorkflowRun | null {
    const row = this.db.prepare(`SELECT * FROM workflow_runs WHERE team_id = ? AND revision_hash = ?`).get(teamId, revisionHash) as Row | undefined;
    return row ? this.toRun(row) : null;
  }

  /** A project's runs (every run when `workId` is null), newest first. */
  runs(workId: string | null = null): WorkflowRun[] {
    const rows = workId
      ? this.db.prepare(`SELECT * FROM workflow_runs WHERE work_id = ? ORDER BY created_at DESC, id`).all(workId)
      : this.db.prepare(`SELECT * FROM workflow_runs ORDER BY created_at DESC, id`).all();
    return (rows as Row[]).map((row) => this.toRun(row));
  }

  /** Runs that have not ended. */
  live(): WorkflowRun[] {
    return (this.db.prepare(`SELECT * FROM workflow_runs WHERE state NOT IN ('done', 'cancelled') ORDER BY created_at, id`).all() as Row[]).map((row) => this.toRun(row));
  }

  /** Runs not ended, and those that ended after `since`. */
  recent(since: number): WorkflowRun[] {
    return (this.db.prepare(`SELECT * FROM workflow_runs WHERE state NOT IN ('done', 'cancelled') OR updated_at >= ? ORDER BY created_at DESC, id`).all(since) as Row[]).map((row) => this.toRun(row));
  }

  /** `key` (0.5.8 55b): the UNIQUE column's value when it is not the revision hash — a request run's `<hash>#<request id>`. */
  addRun(run: WorkflowRun, key?: string) {
    const { steps, ...record } = run;
    this.transaction(() => {
      this.db.prepare(`INSERT INTO workflow_runs (id, work_id, team_id, revision_hash, state, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(run.id, run.workId, run.teamId, key ?? run.revisionHash ?? "", run.state, JSON.stringify(record), run.createdAt, run.updatedAt);
      for (const step of steps) this.db.prepare(`INSERT INTO workflow_steps (id, run_id, seq, state, session_id, data) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(step.id, step.runId, step.seq, step.state, step.sessionId, JSON.stringify(step));
    });
  }

  saveRun(run: RunRecord | WorkflowRun) {
    const { steps: _steps, ...record } = run as WorkflowRun;
    this.db.prepare(`UPDATE workflow_runs SET state = ?, data = ?, updated_at = ? WHERE id = ?`).run(record.state, JSON.stringify(record), record.updatedAt, record.id);
  }

  steps(runId: string): WorkflowStep[] {
    return (this.db.prepare(`SELECT data FROM workflow_steps WHERE run_id = ? ORDER BY seq, id`).all(runId) as Row[]).map(readStep);
  }

  step(id: string): WorkflowStep | null {
    const row = this.db.prepare(`SELECT data FROM workflow_steps WHERE id = ?`).get(id) as Row | undefined;
    return row ? readStep(row) : null;
  }

  /** 0.5.8 55a (B3): a step an approved amended plan adds (in the caller's transaction). */
  insertStep(step: WorkflowStep) {
    this.db.prepare(`INSERT INTO workflow_steps (id, run_id, seq, state, session_id, data) VALUES (?, ?, ?, ?, ?, ?)`).run(step.id, step.runId, step.seq, step.state, step.sessionId, JSON.stringify(step));
  }

  /** 0.5.8 55a (B3): a step an approved amended plan no longer has (never a finished one: amend-plan.ts keeps those). */
  removeStep(id: string) {
    this.db.prepare(`DELETE FROM workflow_steps WHERE id = ? AND state NOT IN ('verified', 'skipped')`).run(id);
  }

  /** 0.5.8 55a (B3): the run now runs this approved revision (its `revision_hash` column; the JSON is saveRun's). */
  retarget(runId: string, revisionHash: string) {
    this.db.prepare(`UPDATE workflow_runs SET revision_hash = ? WHERE id = ?`).run(revisionHash, runId);
  }

  saveStep(step: WorkflowStep) {
    // 0.5.8 55a: the seq column follows the record (an amended plan may move a step not yet started).
    this.db.prepare(`UPDATE workflow_steps SET state = ?, session_id = ?, seq = ?, data = ? WHERE id = ?`).run(step.state, step.sessionId, step.seq, JSON.stringify(step), step.id);
  }

  /** Steps of a conversation in one of `states` (a member works one step at a time). */
  stepsOf(sessionId: string, states: readonly string[]): WorkflowStep[] {
    const indexedStates = states.includes("waiting_tool") ? [...new Set([...states, "waiting_external"])] : states;
    const marks = indexedStates.map(() => "?").join(", ");
    return (this.db.prepare(`SELECT data FROM workflow_steps WHERE session_id = ? AND state IN (${marks}) ORDER BY seq`).all(sessionId, ...indexedStates) as Row[]).map(readStep).filter(step => states.includes(step.state));
  }

  // ── a grant's dispatches today (0.5.7 B5: the budget's runsToday, kept across restarts) ─────

  /** Step requests sent under this grant on `day` (local YYYY-MM-DD); 0 when the stored count is of another day. */
  dispatches(grantId: string, day: string): number {
    const row = this.db.prepare(`SELECT day, dispatches FROM workflow_budget WHERE grant_id = ?`).get(grantId) as Row | undefined;
    return row && String(row.day) === day ? Number(row.dispatches) : 0;
  }

  countDispatch(grantId: string, day: string): number {
    const next = this.dispatches(grantId, day) + 1;
    this.db.prepare(`INSERT INTO workflow_budget (grant_id, day, dispatches) VALUES (?, ?, ?) ON CONFLICT(grant_id) DO UPDATE SET day = excluded.day, dispatches = excluded.dispatches`).run(grantId, day, next);
    return next;
  }

  // ── journal ─────────────────────────────────────────────────────────────────────────────────

  /** Adds an entry once per `key` (null: always). Answers the entry kept under the key. */
  addEntry(entry: JournalEntry, key: string | null): { entry: JournalEntry; added: boolean } {
    return this.transaction(() => {
      if (key) {
        const found = this.db.prepare(`SELECT data FROM bot_journal WHERE key = ?`).get(key) as Row | undefined;
        if (found) return { entry: JSON.parse(String(found.data)) as JournalEntry, added: false };
      }
      this.db.prepare(`INSERT INTO bot_journal (id, key, work_id, run_id, step_id, kind, data, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(entry.id, key, entry.workId, entry.runId, entry.stepId, entry.kind, JSON.stringify(entry), entry.at);
      return { entry, added: true };
    });
  }

  /** A project's entries, oldest first (the journal's order). */
  journal(workId: string): JournalEntry[] {
    return (this.db.prepare(`SELECT data FROM bot_journal WHERE work_id = ? ORDER BY seq`).all(workId) as Row[]).map((row) => JSON.parse(String(row.data)) as JournalEntry);
  }

  runJournal(runId: string): JournalEntry[] {
    return (this.db.prepare(`SELECT data FROM bot_journal WHERE run_id = ? ORDER BY seq`).all(runId) as Row[]).map((row) => JSON.parse(String(row.data)) as JournalEntry);
  }

  /** Entries not yet written into the note, oldest first. */
  unprojected(workId: string): JournalEntry[] {
    return (this.db.prepare(`SELECT data FROM bot_journal WHERE work_id = ? AND projected = 0 ORDER BY seq`).all(workId) as Row[]).map((row) => JSON.parse(String(row.data)) as JournalEntry);
  }

  /** Projects with entries not yet in their note. */
  pendingWorks(): string[] {
    return (this.db.prepare(`SELECT DISTINCT work_id FROM bot_journal WHERE projected = 0`).all() as Row[]).map((row) => String(row.work_id));
  }

  markProjected(ids: readonly string[]) {
    if (!ids.length) return;
    this.transaction(() => { for (const id of ids) this.db.prepare(`UPDATE bot_journal SET projected = 1 WHERE id = ?`).run(id); });
  }
}
