import type { DatabaseSync } from "node:sqlite";
import type { GrantDraft, ProvisionOperation, ProvisionStepName, Team, TeamMember } from "@workbench/contracts";

// The tables of 0.5.7 B3 / B4 (`provisions`, `teams`), in the gateway's database beside the proposals' tables. New
// tables only. A step's record is written in the caller's transaction when there is one (`Store.transaction` nests),
// so what a step made and the line saying it made it are committed together.

export const PROVISION_STEPS: ProvisionStepName[] = ["work", "note", "team", "sessions", "grant", "run"];

type Row = Record<string, unknown>;
const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
const number = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export type StepRecord = ProvisionOperation["steps"][number];

export class ProvisionStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS provisions (
        id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, revision_hash TEXT NOT NULL, work_id TEXT NOT NULL, state TEXT NOT NULL,
        steps TEXT NOT NULL, team_id TEXT, grant_id TEXT, run_id TEXT, grant_draft TEXT, problem TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS provisions_state ON provisions(state);
      CREATE TABLE IF NOT EXISTS teams (
        id TEXT PRIMARY KEY, work_id TEXT NOT NULL, provision_id TEXT UNIQUE, proposal_id TEXT, revision INTEGER NOT NULL,
        state TEXT NOT NULL, members TEXT NOT NULL, grant_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        disbanded_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS teams_work ON teams(work_id, state);
    `);
    if (!(db.prepare("PRAGMA table_info(teams)").all() as Row[]).some((column) => column.name === "local_access")) db.exec("ALTER TABLE teams ADD COLUMN local_access INTEGER NOT NULL DEFAULT 0");
    // 0.5.8 55a: the plan in force after an approved re-entry (JSON; absent: the proposal the team was made from).
    if (!(db.prepare("PRAGMA table_info(teams)").all() as Row[]).some((column) => column.name === "plan")) db.exec("ALTER TABLE teams ADD COLUMN plan TEXT");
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

  private toOperation(row: Row): ProvisionOperation {
    return {
      id: String(row.id), proposalId: String(row.proposal_id), revisionHash: String(row.revision_hash), state: row.state as ProvisionOperation["state"],
      workId: String(row.work_id), steps: JSON.parse(String(row.steps)) as StepRecord[], teamId: text(row.team_id), grantId: text(row.grant_id),
      runId: text(row.run_id), problem: text(row.problem), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
      grantDraft: row.grant_draft ? (JSON.parse(String(row.grant_draft)) as GrantDraft) : null,
    };
  }

  private toTeam(row: Row): Team {
    return {
      id: String(row.id), workId: String(row.work_id), revision: Number(row.revision), state: row.state as Team["state"],
      members: JSON.parse(String(row.members)) as TeamMember[], grantId: text(row.grant_id), proposalId: text(row.proposal_id),
      createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), disbandedAt: number(row.disbanded_at),
      ...(row.local_access === 1 ? { localAccess: true } : {}),
      ...(row.plan ? { plan: JSON.parse(String(row.plan)) as Team["plan"] } : {}),
    };
  }

  // ── operations ──────────────────────────────────────────────────────────────────────────────

  get(id: string): ProvisionOperation | null {
    const row = this.db.prepare(`SELECT * FROM provisions WHERE id = ?`).get(id) as Row | undefined;
    return row ? this.toOperation(row) : null;
  }

  /** The operation with `id`, made with `workId` when there is none (the first call's workId is kept for good). */
  open(input: { id: string; proposalId: string; revisionHash: string; workId: string; at: number;
    /** (C4) Another list of steps (an expert's: `expert`, `missions`), and ids decided before anything is made. */
    steps?: ProvisionStepName[]; made?: Partial<Record<ProvisionStepName, Record<string, string>>> }): { operation: ProvisionOperation; made: boolean } {
    return this.transaction(() => {
      const existing = this.get(input.id);
      if (existing) return { operation: existing, made: false };
      const steps: StepRecord[] = (input.steps ?? PROVISION_STEPS).map((name) => ({ name, state: "pending", made: { ...(input.made?.[name] ?? {}) }, detail: null, at: null }));
      this.db.prepare(`INSERT INTO provisions (id, proposal_id, revision_hash, work_id, state, steps, created_at, updated_at) VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`)
        .run(input.id, input.proposalId, input.revisionHash, input.workId, JSON.stringify(steps), input.at, input.at);
      return { operation: this.get(input.id)!, made: true };
    });
  }

  running(): ProvisionOperation[] {
    return (this.db.prepare(`SELECT * FROM provisions WHERE state = 'running' ORDER BY created_at`).all() as Row[]).map((row) => this.toOperation(row));
  }

  /** One step's record (merged into what it already made). */
  step(id: string, name: ProvisionStepName, patch: { state: StepRecord["state"]; made?: Record<string, string>; detail?: string | null }, at: number): ProvisionOperation {
    return this.transaction(() => {
      const operation = this.get(id);
      if (!operation) throw new Error("provision missing");
      const steps = operation.steps.map((step) => (step.name === name ? { ...step, state: patch.state, made: { ...step.made, ...(patch.made ?? {}) }, detail: patch.detail === undefined ? step.detail : patch.detail, at } : step));
      this.db.prepare(`UPDATE provisions SET steps = ?, updated_at = ? WHERE id = ?`).run(JSON.stringify(steps), at, id);
      return this.get(id)!;
    });
  }

  update(id: string, patch: { state?: ProvisionOperation["state"]; teamId?: string; grantId?: string | null; runId?: string | null; grantDraft?: GrantDraft | null; problem?: string | null }, at: number) {
    const sets: string[] = [], values: (string | number | null)[] = [];
    const put = (column: string, value: string | number | null) => { sets.push(`${column} = ?`); values.push(value); };
    if (patch.state !== undefined) put("state", patch.state);
    if (patch.teamId !== undefined) put("team_id", patch.teamId);
    if (patch.grantId !== undefined) put("grant_id", patch.grantId);
    if (patch.runId !== undefined) put("run_id", patch.runId);
    if (patch.grantDraft !== undefined) put("grant_draft", patch.grantDraft ? JSON.stringify(patch.grantDraft) : null);
    if (patch.problem !== undefined) put("problem", patch.problem);
    put("updated_at", at);
    this.db.prepare(`UPDATE provisions SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
  }

  // ── teams ───────────────────────────────────────────────────────────────────────────────────

  team(id: string): Team | null {
    const row = this.db.prepare(`SELECT * FROM teams WHERE id = ?`).get(id) as Row | undefined;
    return row ? this.toTeam(row) : null;
  }

  teamOf(provisionId: string): Team | null {
    const row = this.db.prepare(`SELECT * FROM teams WHERE provision_id = ?`).get(provisionId) as Row | undefined;
    return row ? this.toTeam(row) : null;
  }

  /** A project's teams, newest first (all of them when `workId` is null). */
  teams(workId: string | null = null): Team[] {
    const rows = workId
      ? this.db.prepare(`SELECT * FROM teams WHERE work_id = ? ORDER BY created_at DESC, id`).all(workId)
      : this.db.prepare(`SELECT * FROM teams ORDER BY created_at DESC, id`).all();
    return (rows as Row[]).map((row) => this.toTeam(row));
  }

  setLocalAccess(id: string, enabled: boolean, revision: number, at: number): boolean {
    const updated = this.db.prepare("UPDATE teams SET local_access=?, revision=revision+1, updated_at=? WHERE id=? AND revision=? AND state='active'")
      .run(enabled ? 1 : 0, at, id, revision);
    return Number(updated.changes) === 1;
  }

  /** The project's team that is not disbanded (one per project in 0.5.7), with the operation that made it. */
  liveTeam(workId: string): (Team & { provisionId: string | null }) | null {
    const row = this.db.prepare(`SELECT * FROM teams WHERE work_id = ? AND state != 'disbanded' ORDER BY created_at LIMIT 1`).get(workId) as Row | undefined;
    return row ? { ...this.toTeam(row), provisionId: text(row.provision_id) } : null;
  }

  /** Running operations for this project other than `except` (a second team must not start beside them). */
  runningFor(workId: string, except: string): ProvisionOperation[] {
    return (this.db.prepare(`SELECT * FROM provisions WHERE work_id = ? AND id != ? AND state IN ('running', 'needs_person')`).all(workId, except) as Row[]).map((row) => this.toOperation(row));
  }

  forgetTeam(id: string) {
    this.db.prepare("DELETE FROM teams WHERE id = ? AND state = 'disbanded'").run(id);
  }

  addTeam(team: Team, provisionId: string) {
    this.db.prepare(`INSERT INTO teams (id, work_id, provision_id, proposal_id, revision, state, members, grant_id, created_at, updated_at, disbanded_at, local_access) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(team.id, team.workId, provisionId, team.proposalId, team.revision, team.state, JSON.stringify(team.members), team.grantId, team.createdAt, team.updatedAt, team.disbandedAt, team.localAccess ? 1 : 0);
  }

  saveTeam(team: Team) {
    this.db.prepare(`UPDATE teams SET revision = ?, state = ?, members = ?, grant_id = ?, updated_at = ?, disbanded_at = ?, plan = ? WHERE id = ?`)
      .run(team.revision, team.state, JSON.stringify(team.members), team.grantId, team.updatedAt, team.disbandedAt, team.plan ? JSON.stringify(team.plan) : null, team.id);
  }
}
