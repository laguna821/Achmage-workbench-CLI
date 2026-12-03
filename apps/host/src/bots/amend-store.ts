import type { DatabaseSync } from "node:sqlite";
import type { CardPlace, PlanAmendment, ShortenAnswer, ShortenOffer } from "@workbench/contracts";
import type { ReentryPacket } from "./reentry.ts";

// 0.5.8 unit 55a: the amend unit's tables in the gateway's database (additions only — a 0.5.7 gateway never reads them):
//   plan_amendments   one row per re-entry proposal approved (its intent first, then approved → choosing → applied / kept);
//   amend_shorten     one 「더 짧게」 suggestion per ended run (its items and their answers);
//   amend_shorten_kept items answered 그대로, per plan revision (never suggested again for that revision);
//   amend_tools       the tools a plan revision ran with (the baseline Z6 compares with);
//   amend_tools_seen  the tools-changed sheet shown (once per plan revision and change), and what the person chose.

type Row = Record<string, unknown>;

export type ToolsRecheck = {
  teamId: string; key: string; proposalId: string; runId: string | null;
  lines: string[]; place: CardPlace; packet: ReentryPacket | null;
  state: "ready" | "sending" | "done"; problem: string | null;
};

export class AmendStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS plan_amendments (
        proposal_id TEXT PRIMARY KEY, state TEXT NOT NULL, work_id TEXT NOT NULL, team_id TEXT, run_id TEXT, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS plan_amendments_state ON plan_amendments(state);
      CREATE TABLE IF NOT EXISTS amend_shorten (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE, work_id TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS amend_shorten_kept (plan_hash TEXT NOT NULL, item_key TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (plan_hash, item_key));
      CREATE TABLE IF NOT EXISTS amend_tools (team_id TEXT NOT NULL, plan_hash TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (team_id, plan_hash));
      CREATE TABLE IF NOT EXISTS amend_tools_seen (team_id TEXT NOT NULL, key TEXT NOT NULL, choice TEXT, at INTEGER NOT NULL, PRIMARY KEY (team_id, key));
      CREATE TABLE IF NOT EXISTS amend_tools_recheck (team_id TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (team_id, key));
    `);
  }

  /** In the caller's transaction when one is open; else its own. */
  transaction<T>(run: () => T): T {
    if (this.db.isTransaction) return run();
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = run(); this.db.exec("COMMIT"); return result; } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  // ── amendments ────────────────────────────────────────────────────────────────────────────

  get(proposalId: string): PlanAmendment | null {
    const row = this.db.prepare("SELECT data FROM plan_amendments WHERE proposal_id = ?").get(proposalId) as Row | undefined;
    return row ? (JSON.parse(String(row.data)) as PlanAmendment) : null;
  }

  save(record: PlanAmendment) {
    this.db.prepare(`INSERT INTO plan_amendments (proposal_id, state, work_id, team_id, run_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(proposal_id) DO UPDATE SET state = excluded.state, team_id = excluded.team_id, run_id = excluded.run_id, data = excluded.data, updated_at = excluded.updated_at`)
      .run(record.proposalId, record.state, record.workId, record.teamId, record.runId, JSON.stringify(record), record.createdAt, record.updatedAt);
  }

  /** Amendments not yet done (intent, approved, choosing, stale), oldest first. */
  open(): PlanAmendment[] {
    return (this.db.prepare("SELECT data FROM plan_amendments WHERE state IN ('intent', 'approved', 'choosing', 'stale') ORDER BY created_at").all() as Row[]).map((row) => JSON.parse(String(row.data)) as PlanAmendment);
  }

  /** Applied amendments whose after-commit work (note, notices, grant bindings) is not marked finished. */
  unfinished(): PlanAmendment[] {
    return (this.db.prepare("SELECT data FROM plan_amendments WHERE state IN ('applied', 'kept') ORDER BY created_at").all() as Row[])
      .map((row) => JSON.parse(String(row.data)) as PlanAmendment & { finished?: boolean }).filter((record) => !record.finished);
  }

  // ── 더 짧게 ─────────────────────────────────────────────────────────────────────────────────

  offerOf(runId: string): ShortenOffer | null {
    const row = this.db.prepare("SELECT data FROM amend_shorten WHERE run_id = ?").get(runId) as Row | undefined;
    return row ? (JSON.parse(String(row.data)) as ShortenOffer) : null;
  }

  offer(id: string): ShortenOffer | null {
    const row = this.db.prepare("SELECT data FROM amend_shorten WHERE id = ?").get(id) as Row | undefined;
    return row ? (JSON.parse(String(row.data)) as ShortenOffer) : null;
  }

  saveOffer(offer: ShortenOffer) {
    this.db.prepare(`INSERT INTO amend_shorten (id, run_id, work_id, state, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET state = excluded.state, data = excluded.data, updated_at = excluded.updated_at`)
      .run(offer.id, offer.runId, offer.workId, offer.state, JSON.stringify(offer), offer.createdAt, offer.updatedAt);
  }

  openOffers(): ShortenOffer[] {
    return (this.db.prepare("SELECT data FROM amend_shorten WHERE state = 'open' ORDER BY created_at").all() as Row[]).map((row) => JSON.parse(String(row.data)) as ShortenOffer);
  }

  keep(planHash: string, key: string, at: number) {
    this.db.prepare("INSERT OR IGNORE INTO amend_shorten_kept (plan_hash, item_key, at) VALUES (?, ?, ?)").run(planHash, key, at);
  }

  kept(planHash: string): Set<string> {
    return new Set((this.db.prepare("SELECT item_key FROM amend_shorten_kept WHERE plan_hash = ?").all(planHash) as Row[]).map((row) => String(row.item_key)));
  }

  // ── 도구가 바뀌면 ───────────────────────────────────────────────────────────────────────────────

  baseline(teamId: string, planHash: string): unknown | null {
    const row = this.db.prepare("SELECT data FROM amend_tools WHERE team_id = ? AND plan_hash = ?").get(teamId, planHash) as Row | undefined;
    return row ? JSON.parse(String(row.data)) : null;
  }

  setBaseline(teamId: string, planHash: string, data: unknown, at: number) {
    this.db.prepare("INSERT OR IGNORE INTO amend_tools (team_id, plan_hash, data, at) VALUES (?, ?, ?, ?)").run(teamId, planHash, JSON.stringify(data), at);
  }

  seen(teamId: string, key: string): { choice: string | null; at: number } | null {
    const row = this.db.prepare("SELECT choice, at FROM amend_tools_seen WHERE team_id = ? AND key = ?").get(teamId, key) as Row | undefined;
    return row ? { choice: row.choice === null ? null : String(row.choice), at: Number(row.at) } : null;
  }

  markSeen(teamId: string, key: string, choice: string | null, at: number) {
    this.db.prepare(`INSERT INTO amend_tools_seen (team_id, key, choice, at) VALUES (?, ?, ?, ?) ON CONFLICT(team_id, key) DO UPDATE SET choice = COALESCE(excluded.choice, amend_tools_seen.choice)`).run(teamId, key, choice, at);
  }

  recheck(teamId: string, key: string): ToolsRecheck | null {
    const row = this.db.prepare("SELECT data FROM amend_tools_recheck WHERE team_id = ? AND key = ?").get(teamId, key);
    return row ? JSON.parse(String(row.data)) as ToolsRecheck : null;
  }

  reserveRecheck(value: ToolsRecheck) {
    this.db.prepare("INSERT OR IGNORE INTO amend_tools_recheck (team_id, key, state, data) VALUES (?, ?, ?, ?)").run(value.teamId, value.key, value.state, JSON.stringify(value));
    return this.recheck(value.teamId, value.key)!;
  }

  pendingRechecks(): ToolsRecheck[] {
    return this.db.prepare("SELECT data FROM amend_tools_recheck WHERE state <> 'done'").all().map((row) => JSON.parse(String(row.data)) as ToolsRecheck);
  }

  moveRecheck(from: ToolsRecheck["state"], value: ToolsRecheck) {
    const saved = this.db.prepare("UPDATE amend_tools_recheck SET state = ?, data = ? WHERE team_id = ? AND key = ? AND state = ?")
      .run(value.state, JSON.stringify(value), value.teamId, value.key, from);
    return Number(saved.changes) === 1;
  }
}

export type { ShortenAnswer };
