import type { DatabaseSync } from "node:sqlite";
import type { MissionLimitKind, MissionRun, MissionWake } from "@workbench/contracts";

// The limits' own tables (0.5.7 F1 / F3): new tables an older gateway never reads; nothing existing is rewritten.
//  - `mission_pending`: the ONE wake a mission keeps for later (folded while a run of its expert was going, postponed
//    for the engine's usage or a lengthened interval). Its request id is fixed when it is decided, and `sending` is
//    written BEFORE the request goes: after a restart a pending wake that was being sent is looked up by that id in
//    the task receipts — found: it went (or its outcome is unknown) and is never sent again; not found: it is sent once.
//  - `watch_seen`: (mission, real path, content hash) a watched folder already woke the mission for — a restart, a rename
//    back, a touch without change never wake it again.

export type PendingWake = {
  missionId: string;
  wake: MissionWake;
  kind: MissionLimitKind;
  why: string;
  /** When it may go (null: as soon as the expert's running run ends). */
  until: number | null;
  /** Fixed when decided (the exactly-once key). */
  requestId: string;
  /** Watched-folder files it names (real paths, bounded). */
  files: string[];
  /** A hub event's material, kept for the request (bounded). */
  material: string | null;
  scheduleId: string | null;
  /** Later wakes folded into this one. */
  folded: number;
  /** The run row that said it was kept (its id). */
  rowId: string;
  createdAt: number;
  /** Written before the request is submitted. */
  sending: boolean;
};

type Row = Record<string, unknown>;

/** Files named in one wake (the rest are counted: "그 밖에 N개"). */
export const WAKE_FILES = 20;
/** Remembered (path, hash) pairs per mission (the oldest are forgotten). */
export const SEEN_KEPT = 5_000;

export class LimitStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS mission_pending (mission_id TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS watch_seen (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, mission_id TEXT NOT NULL, real_path TEXT NOT NULL, sha256 TEXT NOT NULL, at INTEGER NOT NULL,
        UNIQUE (mission_id, real_path, sha256)
      );
      CREATE INDEX IF NOT EXISTS watch_seen_mission ON watch_seen(mission_id, seq);
    `);
  }

  pending(missionId: string): PendingWake | null {
    const row = this.db.prepare("SELECT json FROM mission_pending WHERE mission_id = ?").get(missionId) as Row | undefined;
    return row ? (JSON.parse(String(row.json)) as PendingWake) : null;
  }

  allPending(): PendingWake[] {
    return (this.db.prepare("SELECT json FROM mission_pending ORDER BY at").all() as Row[]).map((row) => JSON.parse(String(row.json)) as PendingWake);
  }

  putPending(wake: PendingWake) {
    this.db.prepare("INSERT INTO mission_pending (mission_id, json, at) VALUES (?, ?, ?) ON CONFLICT(mission_id) DO UPDATE SET json = excluded.json")
      .run(wake.missionId, JSON.stringify(wake), wake.createdAt);
  }

  dropPending(missionId: string) { this.db.prepare("DELETE FROM mission_pending WHERE mission_id = ?").run(missionId); }

  /** True when (mission, path, hash) is new — and it is remembered now. */
  remember(missionId: string, realPath: string, sha256: string, at: number): boolean {
    const result = this.db.prepare("INSERT OR IGNORE INTO watch_seen (mission_id, real_path, sha256, at) VALUES (?, ?, ?, ?)").run(missionId, realPath, sha256, at);
    if (Number(result.changes) === 0) return false;
    this.db.prepare(`DELETE FROM watch_seen WHERE mission_id = ? AND seq NOT IN (SELECT seq FROM watch_seen WHERE mission_id = ? ORDER BY seq DESC LIMIT ?)`).run(missionId, missionId, SEEN_KEPT);
    return true;
  }

  /** Everything remembered for this key (a team folder no step waits on any more). */
  forget(missionId: string) { this.db.prepare("DELETE FROM watch_seen WHERE mission_id = ?").run(missionId); }

  seen(missionId: string, realPath: string, sha256: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM watch_seen WHERE mission_id = ? AND real_path = ? AND sha256 = ?").get(missionId, realPath, sha256));
  }

  seenCount(missionId: string, folder: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM watch_seen WHERE mission_id = ? AND (real_path = ? OR substr(real_path, 1, ?) = ?)").get(missionId, folder, folder.length + 1, `${folder}/`) as Row;
    return Number(row.n);
  }

  /** A mission run row changed by `change` (by its id); false when it is gone. */
  updateRun(rowId: string, change: (run: MissionRun) => MissionRun): boolean {
    const row = this.db.prepare("SELECT seq, json FROM mission_runs WHERE id = ?").get(rowId) as Row | undefined;
    if (!row) return false;
    this.db.prepare("UPDATE mission_runs SET json = ? WHERE seq = ?").run(JSON.stringify(change(JSON.parse(String(row.json)) as MissionRun)), Number(row.seq));
    return true;
  }
}
