import type { DatabaseSync } from "node:sqlite";
import type { Mission, MissionRun } from "@workbench/contracts";

// The standing missions' own tables (0.5.7 C3, plan § 3.3), beside the experts' (expert-store.ts): new tables an older
// gateway never reads; nothing existing is rewritten. `missions.baseline` is what the precheck saw at the last run
// (folder snapshots and page marks, mission-snapshot.ts / mission-url.ts), compared at the next tick; `mission_runs`
// is every wake: sent, skipped (and why), refused.

/** What the precheck compares against: per watched place, its last mark. */
export type MissionBaseline = { folders: Record<string, unknown>; urls: Record<string, unknown> };

type Row = Record<string, unknown>;

/** Runs kept per mission (the oldest are forgotten). */
export const RUNS_KEPT = 500;

export class MissionStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS missions (
        id TEXT PRIMARY KEY, expert_id TEXT NOT NULL, json TEXT NOT NULL, baseline TEXT, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS missions_expert ON missions(expert_id, created_at);
      CREATE TABLE IF NOT EXISTS mission_runs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, mission_id TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mission_runs_mission ON mission_runs(mission_id, seq);
    `);
  }

  list(expertId?: string): Mission[] {
    const rows = expertId
      ? this.db.prepare("SELECT json FROM missions WHERE expert_id = ? ORDER BY created_at, id").all(expertId)
      : this.db.prepare("SELECT json FROM missions ORDER BY created_at, id").all();
    return (rows as Row[]).map((row) => JSON.parse(String(row.json)) as Mission);
  }

  get(id: string): Mission | null {
    const row = this.db.prepare("SELECT json FROM missions WHERE id = ?").get(id) as Row | undefined;
    return row ? (JSON.parse(String(row.json)) as Mission) : null;
  }

  put(mission: Mission) {
    this.db.prepare(`INSERT INTO missions (id, expert_id, json, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET json = excluded.json`).run(mission.id, mission.expertId, JSON.stringify(mission), mission.createdAt);
  }

  baseline(id: string): MissionBaseline | null {
    const row = this.db.prepare("SELECT baseline FROM missions WHERE id = ?").get(id) as Row | undefined;
    if (!row?.baseline) return null;
    try { return JSON.parse(String(row.baseline)) as MissionBaseline; } catch { return null; }
  }

  setBaseline(id: string, baseline: MissionBaseline | null) {
    this.db.prepare("UPDATE missions SET baseline = ? WHERE id = ?").run(baseline ? JSON.stringify(baseline) : null, id);
  }

  addRun(run: MissionRun) {
    this.db.prepare("INSERT INTO mission_runs (id, mission_id, status, json, at) VALUES (?, ?, ?, ?, ?)").run(run.id, run.missionId, run.status, JSON.stringify(run), run.at);
    this.db.prepare(`DELETE FROM mission_runs WHERE mission_id = ? AND seq NOT IN (
      SELECT seq FROM mission_runs WHERE mission_id = ? ORDER BY seq DESC LIMIT ?)`).run(run.missionId, run.missionId, RUNS_KEPT);
  }

  /** (0.5.7 D1) The run that sent `requestId` (the newest such row) changed by `change`; false when there is none. */
  updateRun(requestId: string, change: (run: MissionRun) => MissionRun): boolean {
    const row = this.db.prepare("SELECT seq, json FROM mission_runs WHERE json_extract(json, '$.requestId') = ? ORDER BY seq DESC LIMIT 1").get(requestId) as Row | undefined;
    if (!row) return false;
    this.db.prepare("UPDATE mission_runs SET json = ? WHERE seq = ?").run(JSON.stringify(change(JSON.parse(String(row.json)) as MissionRun)), Number(row.seq));
    return true;
  }

  /** The newest runs first. */
  runs(missionId: string, limit = 50): MissionRun[] {
    return (this.db.prepare("SELECT json FROM mission_runs WHERE mission_id = ? ORDER BY seq DESC LIMIT ?").all(missionId, Math.max(1, Math.min(limit, RUNS_KEPT))) as Row[])
      .map((row) => JSON.parse(String(row.json)) as MissionRun);
  }
}
