import type { DatabaseSync } from "node:sqlite";
import type { Expert, MemoryCandidate, MemoryChange } from "@workbench/contracts";

// The experts' own tables (0.5.7, plan § 3.2–3.3), in the gateway's database beside the existing ones. All of them
// are new tables an older gateway never reads; nothing existing is rewritten. The role note and the memory live in
// the expert's folder as Markdown (the person's files); these tables keep the record, what the gateway last saw of
// those files (hash and revision, to notice an outside edit), the candidates and the history of memory changes.

/** What the gateway last saw of an expert's two files. */
export type ExpertFiles = { roleRevision: number; roleHash: string; memoryHash: string };
export type ExpertRow = { expert: Expert; files: ExpertFiles };
/** Recipient resources reserved together before a fixed-ID creation touches the filesystem. */
export type ExpertCreation = { expert: Expert; role: string };

type Row = Record<string, unknown>;

export class ExpertStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS experts (
        id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, profile_id TEXT NOT NULL, json TEXT NOT NULL, files TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS expert_file_cleanup (id TEXT PRIMARY KEY, slug TEXT NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS expert_creations (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, slug TEXT NOT NULL UNIQUE, profile_id TEXT NOT NULL UNIQUE, json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS expert_memory_candidates (
        id TEXT PRIMARY KEY, expert_id TEXT NOT NULL, state TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS expert_memory_candidates_expert ON expert_memory_candidates(expert_id, at);
      CREATE TABLE IF NOT EXISTS expert_memory_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, expert_id TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS expert_memory_changes_expert ON expert_memory_changes(expert_id, seq);
    `);
  }

  private row(row: Row | undefined): ExpertRow | null {
    return row ? { expert: JSON.parse(String(row.json)) as Expert, files: JSON.parse(String(row.files)) as ExpertFiles } : null;
  }

  list(): ExpertRow[] {
    return (this.db.prepare("SELECT json, files FROM experts ORDER BY created_at, id").all() as Row[]).map((row) => this.row(row)!);
  }

  get(id: string): ExpertRow | null {
    return this.row(this.db.prepare("SELECT json, files FROM experts WHERE id = ?").get(id) as Row | undefined);
  }

  slugTaken(slug: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM experts WHERE slug = ? UNION ALL SELECT 1 FROM expert_creations WHERE slug = ?").get(slug, slug));
  }

  creation(id: string): ExpertCreation | null {
    const row = this.db.prepare("SELECT json FROM expert_creations WHERE id = ?").get(id);
    return row ? JSON.parse(String(row.json)) as ExpertCreation : null;
  }

  pendingName(name: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM expert_creations WHERE name = ?").get(name));
  }

  reservedProfileOwner(profileId: string): string | null {
    const row = this.db.prepare("SELECT name FROM expert_creations WHERE profile_id = ?").get(profileId);
    return row ? String(row.name) : null;
  }

  reserveCreation(plan: ExpertCreation) {
    const { id, name, slug, profileId } = plan.expert;
    this.db.prepare("INSERT INTO expert_creations (id, name, slug, profile_id, json) VALUES (?, ?, ?, ?, ?)")
      .run(id, name, slug, profileId, JSON.stringify(plan));
  }

  finishCreation(id: string) {
    this.db.prepare("DELETE FROM expert_creations WHERE id = ?").run(id);
  }

  byProfile(profileId: string): Expert | null {
    return this.row(this.db.prepare("SELECT json, files FROM experts WHERE profile_id = ?").get(profileId) as Row | undefined)?.expert ?? null;
  }

  pendingMemoryFiles() {
    return this.db.prepare("SELECT id, slug, hash FROM expert_file_cleanup").all() as { id: string; slug: string; hash: string }[];
  }
  finishMemoryFile(id: string) { this.db.prepare("DELETE FROM expert_file_cleanup WHERE id = ?").run(id); }

  forget(id: string, slug: string, memoryHash: string | null) {
    if (memoryHash) this.db.prepare("INSERT INTO expert_file_cleanup(id, slug, hash) VALUES (?, ?, ?)").run(id, slug, memoryHash);
    this.db.prepare("DELETE FROM mission_runs WHERE mission_id IN (SELECT id FROM missions WHERE expert_id = ?)").run(id);
    this.db.prepare("DELETE FROM talk_messages WHERE topic_id IN (SELECT id FROM talk_topics WHERE expert_id = ?)").run(id);
    this.db.prepare("DELETE FROM talk_requests WHERE talk_id IN (SELECT id FROM talks WHERE expert_id = ?)").run(id);
    for (const table of ["expert_memory_candidates", "expert_memory_changes", "missions", "talk_settings", "talk_threads", "talk_after", "talks", "talk_topics"])
      this.db.prepare("DELETE FROM " + table + " WHERE expert_id = ?").run(id);
    this.db.prepare("DELETE FROM experts WHERE id = ?").run(id);
  }

  put(expert: Expert, files: ExpertFiles) {
    this.db.prepare(`INSERT INTO experts (id, slug, profile_id, json, files, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET profile_id = excluded.profile_id, json = excluded.json, files = excluded.files`)
      .run(expert.id, expert.slug, expert.profileId, JSON.stringify(expert), JSON.stringify(files), expert.createdAt);
  }

  candidates(expertId: string): MemoryCandidate[] {
    return (this.db.prepare("SELECT json FROM expert_memory_candidates WHERE expert_id = ? ORDER BY at, rowid").all(expertId) as Row[]).map((row) => JSON.parse(String(row.json)) as MemoryCandidate);
  }

  candidate(id: string): MemoryCandidate | null {
    const row = this.db.prepare("SELECT json FROM expert_memory_candidates WHERE id = ?").get(id) as Row | undefined;
    return row ? (JSON.parse(String(row.json)) as MemoryCandidate) : null;
  }

  putCandidate(candidate: MemoryCandidate) {
    this.db.prepare(`INSERT INTO expert_memory_candidates (id, expert_id, state, json, at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET state = excluded.state, json = excluded.json`)
      .run(candidate.id, candidate.expertId, candidate.state, JSON.stringify(candidate), candidate.at);
  }

  /** Decided candidates beyond the newest `keep` of an expert are forgotten (the memory file and the history keep what was taken). */
  pruneCandidates(expertId: string, keep: number) {
    this.db.prepare(`DELETE FROM expert_memory_candidates WHERE expert_id = ? AND state != 'offered' AND id NOT IN (
      SELECT id FROM expert_memory_candidates WHERE expert_id = ? AND state != 'offered' ORDER BY at DESC, rowid DESC LIMIT ?)`).run(expertId, expertId, keep);
  }

  changes(expertId: string, limit = 200): MemoryChange[] {
    return (this.db.prepare("SELECT json FROM expert_memory_changes WHERE expert_id = ? ORDER BY seq DESC LIMIT ?").all(expertId, limit) as Row[])
      .map((row) => JSON.parse(String(row.json)) as MemoryChange).reverse();
  }

  change(id: string): MemoryChange | null {
    const row = this.db.prepare("SELECT json FROM expert_memory_changes WHERE id = ?").get(id) as Row | undefined;
    return row ? (JSON.parse(String(row.json)) as MemoryChange) : null;
  }

  addChange(change: MemoryChange) {
    this.db.prepare("INSERT INTO expert_memory_changes (id, expert_id, json, at) VALUES (?, ?, ?, ?)").run(change.id, change.expertId, JSON.stringify(change), change.at);
  }

  updateChange(change: MemoryChange) {
    this.db.prepare("UPDATE expert_memory_changes SET json = ? WHERE id = ?").run(JSON.stringify(change), change.id);
  }

  /** Several writes as one (a memory change and its history entry). */
  atomically<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const out = run(); this.db.exec("COMMIT"); return out; }
    catch (error) { try { this.db.exec("ROLLBACK"); } catch { /* none open */ } throw error; }
  }
}
