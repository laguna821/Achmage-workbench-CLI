import type { DatabaseSync } from "node:sqlite";
import type { ApprovalGrant, GrantDraft, GrantHold, GrantSubject, GrantUsage, PermissionRequest, PolicyAuditRow, PolicyDecision, RequestActor } from "@workbench/contracts";

// The grants' tables (0.5.7 B2, plan § 3.6), in the gateway's database beside the bots' and experts' tables. New tables
// only: a 0.5.6 gateway never reads them.
//   grants               the grant as in force now (its newest revision and its state)
//   grant_revisions      every revision as approved (a widening is a new row; nothing is edited)
//   grant_sessions       which conversation works under which grant (written by the gateway's own callers)
//   policy_unattended    requests the caller said nobody watches (decided without a card)
//   policy_audit         every decision that was not a plain `ask`

type Row = Record<string, unknown>;

export type GrantState = ApprovalGrant["state"];
export type GrantRevisionRow = { grantId: string; revision: number; draft: GrantDraft; approvedRevisionHash: string | null; by: string; at: number };

export class GrantStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS grants (
        id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL, subject TEXT NOT NULL, work_id TEXT NOT NULL,
        approved_hash TEXT, draft TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS grants_work ON grants(work_id, state);
      CREATE TABLE IF NOT EXISTS grant_revisions (
        grant_id TEXT NOT NULL, revision INTEGER NOT NULL, draft TEXT NOT NULL, approved_hash TEXT, by TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (grant_id, revision)
      );
      CREATE TABLE IF NOT EXISTS grant_sessions (session_id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, bound_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS grant_sessions_grant ON grant_sessions(grant_id);
      CREATE TABLE IF NOT EXISTS policy_unattended (request_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS grant_holds (session_id TEXT NOT NULL, request_id TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (session_id, request_id));
      CREATE TABLE IF NOT EXISTS grant_once (session_id TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (session_id, action));
      CREATE TABLE IF NOT EXISTS grant_usage (grant_id TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS grant_readonly (session_id TEXT PRIMARY KEY, request_id TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS permission_loop_events (
        id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, step_id TEXT NOT NULL, operation TEXT NOT NULL,
        event TEXT NOT NULL, at INTEGER NOT NULL, executed_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS permission_loop_retry (
        run_id TEXT NOT NULL, step_id TEXT NOT NULL, operation TEXT NOT NULL, request_id TEXT NOT NULL,
        PRIMARY KEY(run_id, step_id)
      );
      CREATE INDEX IF NOT EXISTS permission_loop_run ON permission_loop_events(run_id, step_id, operation, id);
      CREATE TABLE IF NOT EXISTS policy_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, session_id TEXT NOT NULL, request_id TEXT, actor TEXT, request TEXT NOT NULL,
        decision TEXT NOT NULL, rule TEXT, grant_id TEXT, grant_revision INTEGER
      );
      CREATE INDEX IF NOT EXISTS policy_audit_session ON policy_audit(session_id, id);
      CREATE INDEX IF NOT EXISTS policy_audit_grant ON policy_audit(grant_id, id);
    `);
  }

  transaction<T>(run: () => T): T {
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

  private grant(row: Row | undefined): ApprovalGrant | null {
    if (!row) return null;
    const draft = JSON.parse(String(row.draft)) as GrantDraft;
    return {
      ...draft, id: String(row.id), revision: Number(row.revision), state: row.state as GrantState, subject: JSON.parse(String(row.subject)) as GrantSubject,
      workId: String(row.work_id), approvedRevisionHash: row.approved_hash === null || row.approved_hash === undefined ? null : String(row.approved_hash),
      createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    };
  }

  get(id: string): ApprovalGrant | null {
    return this.grant(this.db.prepare("SELECT * FROM grants WHERE id = ?").get(id) as Row | undefined);
  }

  list(workId?: string | null): ApprovalGrant[] {
    const rows = (workId ? this.db.prepare("SELECT * FROM grants WHERE work_id = ? ORDER BY created_at, id").all(workId) : this.db.prepare("SELECT * FROM grants ORDER BY created_at, id").all()) as Row[];
    return rows.map((row) => this.grant(row)!);
  }

  insert(input: { id: string; subject: GrantSubject; workId: string; draft: GrantDraft; approvedRevisionHash: string | null; by: string; at: number }): ApprovalGrant {
    return this.transaction(() => {
      this.db.prepare("INSERT INTO grants (id, revision, state, subject, work_id, approved_hash, draft, created_at, updated_at) VALUES (?, 1, 'active', ?, ?, ?, ?, ?, ?)")
        .run(input.id, JSON.stringify(input.subject), input.workId, input.approvedRevisionHash, JSON.stringify(input.draft), input.at, input.at);
      this.db.prepare("INSERT INTO grant_revisions (grant_id, revision, draft, approved_hash, by, at) VALUES (?, 1, ?, ?, ?, ?)")
        .run(input.id, JSON.stringify(input.draft), input.approvedRevisionHash, input.by, input.at);
      return this.get(input.id)!;
    });
  }

  /** A new revision (범위에 추가): the old one stays in grant_revisions. */
  revise(id: string, draft: GrantDraft, approvedRevisionHash: string | null, by: string, at: number): ApprovalGrant {
    return this.transaction(() => {
      const current = this.get(id);
      if (!current) throw new Error("grant_missing");
      const revision = current.revision + 1;
      this.db.prepare("INSERT INTO grant_revisions (grant_id, revision, draft, approved_hash, by, at) VALUES (?, ?, ?, ?, ?, ?)").run(id, revision, JSON.stringify(draft), approvedRevisionHash, by, at);
      this.db.prepare("UPDATE grants SET revision = ?, draft = ?, approved_hash = ?, updated_at = ? WHERE id = ?").run(revision, JSON.stringify(draft), approvedRevisionHash, at, id);
      return this.get(id)!;
    });
  }

  setState(id: string, state: GrantState, at: number) {
    this.db.prepare("UPDATE grants SET state = ?, updated_at = ? WHERE id = ?").run(state, at, id);
  }

  revisions(id: string): GrantRevisionRow[] {
    return (this.db.prepare("SELECT * FROM grant_revisions WHERE grant_id = ? ORDER BY revision").all(id) as Row[]).map((row) => ({
      grantId: String(row.grant_id), revision: Number(row.revision), draft: JSON.parse(String(row.draft)) as GrantDraft,
      approvedRevisionHash: row.approved_hash === null ? null : String(row.approved_hash), by: String(row.by), at: Number(row.at),
    }));
  }

  // ── conversations under a grant ──

  bind(sessionId: string, grantId: string, at: number) {
    this.db.prepare("INSERT OR REPLACE INTO grant_sessions (session_id, grant_id, bound_at) VALUES (?, ?, ?)").run(sessionId, grantId, at);
  }

  unbind(sessionId: string) {
    this.db.prepare("DELETE FROM grant_sessions WHERE session_id = ?").run(sessionId);
  }

  grantOfSession(sessionId: string): string | null {
    const row = this.db.prepare("SELECT grant_id FROM grant_sessions WHERE session_id = ?").get(sessionId) as Row | undefined;
    return row ? String(row.grant_id) : null;
  }

  sessionsOf(grantId: string): string[] {
    return (this.db.prepare("SELECT session_id FROM grant_sessions WHERE grant_id = ? ORDER BY bound_at, session_id").all(grantId) as Row[]).map((row) => String(row.session_id));
  }

  // ── unattended requests ──

  markUnattended(requestId: string, at: number) {
    this.db.prepare("INSERT OR IGNORE INTO policy_unattended (request_id, at) VALUES (?, ?)").run(requestId, at);
  }

  unattended(requestId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 AS hit FROM policy_unattended WHERE request_id = ?").get(requestId));
  }

  // ── holds (one per conversation and turn; what the person's card needs, kept across a restart) ──

  saveHold(hold: GrantHold) {
    this.db.prepare("INSERT OR REPLACE INTO grant_holds (session_id, request_id, json, at) VALUES (?, ?, ?, ?)").run(hold.sessionId, hold.requestId ?? "", JSON.stringify(hold), hold.at);
  }

  hold(sessionId: string, requestId: string | null): GrantHold | null {
    const row = this.db.prepare("SELECT json FROM grant_holds WHERE session_id = ? AND request_id = ?").get(sessionId, requestId ?? "") as Row | undefined;
    return row ? (JSON.parse(String(row.json)) as GrantHold) : null;
  }

  holds(sessionId: string): GrantHold[] {
    return (this.db.prepare("SELECT json FROM grant_holds WHERE session_id = ? ORDER BY at, request_id").all(sessionId) as Row[]).map((row) => JSON.parse(String(row.json)) as GrantHold);
  }

  deleteHold(sessionId: string, requestId: string | null) {
    this.db.prepare("DELETE FROM grant_holds WHERE session_id = ? AND request_id = ?").run(sessionId, requestId ?? "");
  }

  /** Keep the newest `keep` holds of a conversation; the number dropped. */
  trimHolds(sessionId: string, keep: number): number {
    const rows = this.db.prepare("SELECT request_id FROM grant_holds WHERE session_id = ? ORDER BY at DESC, request_id DESC").all(sessionId) as Row[];
    for (const row of rows.slice(keep)) this.db.prepare("DELETE FROM grant_holds WHERE session_id = ? AND request_id = ?").run(sessionId, String(row.request_id));
    return Math.max(0, rows.length - keep);
  }

  rememberOnce(sessionId: string, action: string, at: number) {
    this.db.prepare("INSERT OR REPLACE INTO grant_once (session_id, action, at) VALUES (?, ?, ?)").run(sessionId, action, at);
    this.db.prepare("DELETE FROM grant_once WHERE session_id=? AND rowid NOT IN (SELECT rowid FROM grant_once WHERE session_id=? ORDER BY at DESC, rowid DESC LIMIT 100)").run(sessionId, sessionId);
  }

  takeOnce(sessionId: string, action: string): boolean {
    return Number(this.db.prepare("DELETE FROM grant_once WHERE session_id=? AND action=?").run(sessionId, action).changes) === 1;
  }

  // ── one request under the read-only rules (the workflow's 원본 확인 턴) ──

  setReadOnly(sessionId: string, requestId: string, at: number) {
    this.db.prepare("INSERT OR REPLACE INTO grant_readonly (session_id, request_id, at) VALUES (?, ?, ?)").run(sessionId, requestId, at);
  }

  readOnly(sessionId: string): string | null {
    const row = this.db.prepare("SELECT request_id FROM grant_readonly WHERE session_id = ?").get(sessionId) as Row | undefined;
    return row ? String(row.request_id) : null;
  }

  clearReadOnly(sessionId: string) {
    this.db.prepare("DELETE FROM grant_readonly WHERE session_id = ?").run(sessionId);
  }

  // ── budget use (reported by the team unit) ──

  setUsage(grantId: string, usage: GrantUsage, at: number) {
    this.db.prepare("INSERT OR REPLACE INTO grant_usage (grant_id, json, at) VALUES (?, ?, ?)").run(grantId, JSON.stringify(usage), at);
  }

  usage(grantId: string): GrantUsage | null {
    const row = this.db.prepare("SELECT json FROM grant_usage WHERE grant_id = ?").get(grantId) as Row | undefined;
    return row ? (JSON.parse(String(row.json)) as GrantUsage) : null;
  }

  // ── the record ──

  permissionEvent(runId: string, stepId: string, operation: string, event: "approved" | "retry_refused", at: number): number {
    const row = this.db.prepare("INSERT INTO permission_loop_events(run_id,step_id,operation,event,at) VALUES (?,?,?,?,?)").run(runId, stepId, operation, event, at);
    return Number(row.lastInsertRowid);
  }

  expectPermissionRetry(runId: string, stepId: string, operation: string, requestId: string) {
    this.db.prepare("INSERT OR REPLACE INTO permission_loop_retry(run_id,step_id,operation,request_id) VALUES (?,?,?,?)").run(runId, stepId, operation, requestId);
  }

  finishPermissionRetry(runId: string, stepId: string, operation: string, requestId: string, refused: boolean, at: number) {
    const args = [runId, stepId, operation, requestId] as const;
    if (!this.db.prepare("SELECT 1 FROM permission_loop_retry WHERE run_id=? AND step_id=? AND operation=? AND request_id=?").get(...args)) return;
    this.transaction(() => {
      const matched = this.db.prepare("DELETE FROM permission_loop_retry WHERE run_id=? AND step_id=? AND operation=? AND request_id=?").run(...args);
      if (matched.changes && refused) this.permissionEvent(runId, stepId, operation, "retry_refused", at);
    });
  }

  latestApproval(runId: string, stepId: string, operation: string): number | null {
    const row = this.db.prepare("SELECT id FROM permission_loop_events WHERE run_id=? AND step_id=? AND operation=? AND event='approved' ORDER BY id DESC LIMIT 1").get(runId, stepId, operation);
    return row ? Number(row.id) : null;
  }

  observedExecution(id: number, at: number) {
    this.db.prepare("UPDATE permission_loop_events SET executed_at=? WHERE id=? AND executed_at IS NULL AND event='approved' AND at<=?").run(at, id, at);
  }

  permissionLoops(runId: string) {
    // Only counts and durations leave this query. The operation digest stays in the local store.
    return this.db.prepare(`SELECT step_id, COUNT(CASE WHEN event='approved' THEN 1 END) AS approvals,
      COUNT(CASE WHEN event='retry_refused' THEN 1 END) AS refused,
      (SELECT b.executed_at-b.at FROM permission_loop_events b WHERE b.run_id=a.run_id AND b.step_id=a.step_id
       AND b.operation=a.operation AND b.event='approved' ORDER BY b.id DESC LIMIT 1) AS elapsed
      FROM permission_loop_events a WHERE run_id=? GROUP BY step_id, operation ORDER BY MIN(id)`).all(runId)
      .map(row => ({ stepId: String(row.step_id), approvals: Number(row.approvals), repeatedApprovals: Math.max(0, Number(row.approvals) - 1),
        refusedRetries: Number(row.refused), executionDelayMs: row.elapsed == null ? null : Number(row.elapsed) }));
  }

  audit(row: { at: number; sessionId: string; requestId: string | null; actor: RequestActor | null; request: PermissionRequest; decision: PolicyDecision; rule?: string; grantId?: string }): number {
    const { decision } = row;
    const rule = decision.decision === "ask" ? row.rule ?? null : decision.rule;
    const grantId = decision.decision === "allow" || decision.decision === "hold" ? decision.grantId : row.grantId ?? null;
    const grantRevision = decision.decision === "allow" ? decision.grantRevision : null;
    const result = this.db.prepare("INSERT INTO policy_audit (at, session_id, request_id, actor, request, decision, rule, grant_id, grant_revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.at, row.sessionId, row.requestId, row.actor ? JSON.stringify(row.actor) : null, JSON.stringify(row.request), decision.decision, rule, grantId, grantRevision);
    return Number(result.lastInsertRowid);
  }

  auditRows(filter: { sessionId?: string | null; grantId?: string | null; limit?: number; before?: number | null } = {}): (PolicyAuditRow & { requestId: string | null; grantRevision: number | null })[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.sessionId) { where.push("session_id = ?"); args.push(filter.sessionId); }
    if (filter.grantId) { where.push("grant_id = ?"); args.push(filter.grantId); }
    if (filter.before) { where.push("id < ?"); args.push(filter.before); }
    const limit = Math.max(1, Math.min(500, Math.floor(filter.limit ?? 100)));
    const rows = this.db.prepare(`SELECT * FROM policy_audit ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ${limit}`).all(...args) as Row[];
    return rows.map((row) => ({
      id: Number(row.id), at: Number(row.at), sessionId: String(row.session_id), requestId: row.request_id === null ? null : String(row.request_id),
      actor: row.actor === null ? null : (JSON.parse(String(row.actor)) as RequestActor), request: JSON.parse(String(row.request)) as PermissionRequest,
      decision: row.decision as PolicyAuditRow["decision"], rule: row.rule === null ? null : String(row.rule), grantId: row.grant_id === null ? null : String(row.grant_id),
      grantRevision: row.grant_revision === null ? null : Number(row.grant_revision),
    }));
  }
}
