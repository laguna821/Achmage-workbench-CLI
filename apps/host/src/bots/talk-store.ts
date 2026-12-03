import type { DatabaseSync } from "node:sqlite";
import type { ExpertTalkSettings, Talk, TalkTopic } from "@workbench/contracts";

// The talk tables (0.5.8 52a): topics, talks, the per-expert setting, the messenger invitations, the requests the
// gateway itself sent into a talk (never the person's words), and what the gateway last saw of each 줄거리 file. All
// new tables an older gateway never reads; nothing existing is rewritten.

type Row = Record<string, unknown>;

/** One invitation message in one paired chat. */
export type TalkMessageRow = {
  id: string; topicId: string; bindingId: string; messenger: string; messageId: string | null;
  state: "sending" | "sent" | "held" | "unknown" | "undeliverable" | "closed"; line: string | null; createdAt: number; updatedAt: number;
};

/** What the gateway last saw of a 줄거리 file (to notice the person's edit and to check a revision). */
export type ThreadSeen = { hash: string; revision: number };

export class TalkStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS talk_topics (
        id TEXT PRIMARY KEY, expert_id TEXT NOT NULL, state TEXT NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS talk_topics_expert ON talk_topics(expert_id, created_at);
      CREATE TABLE IF NOT EXISTS talks (
        id TEXT PRIMARY KEY, expert_id TEXT NOT NULL, session_id TEXT NOT NULL UNIQUE, topic_id TEXT, json TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS talks_expert ON talks(expert_id, created_at);
      CREATE TABLE IF NOT EXISTS talk_settings (expert_id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS talk_messages (
        id TEXT PRIMARY KEY, topic_id TEXT NOT NULL, binding_id TEXT NOT NULL, state TEXT NOT NULL, json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS talk_messages_topic ON talk_messages(topic_id);
      CREATE TABLE IF NOT EXISTS talk_requests (request_id TEXT PRIMARY KEY, talk_id TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS talk_after (run_id TEXT NOT NULL, expert_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (run_id, expert_id));
      CREATE TABLE IF NOT EXISTS talk_threads (expert_id TEXT NOT NULL, file TEXT NOT NULL, hash TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (expert_id, file));
    `);
  }

  // ── topics ──

  putTopic(topic: TalkTopic) {
    this.db.prepare(`INSERT INTO talk_topics (id, expert_id, state, json, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET state = excluded.state, json = excluded.json`).run(topic.id, topic.expertId, topic.state, JSON.stringify(topic), topic.createdAt);
  }

  topic(id: string): TalkTopic | null {
    const row = this.db.prepare("SELECT json FROM talk_topics WHERE id = ?").get(id) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as TalkTopic : null;
  }

  /** Newest first. */
  topics(filter: { expertId?: string | null; states?: TalkTopic["state"][] } = {}, limit = 500): TalkTopic[] {
    const where: string[] = [], args: string[] = [];
    if (filter.expertId) { where.push("expert_id = ?"); args.push(filter.expertId); }
    if (filter.states?.length) { where.push(`state IN (${filter.states.map(() => "?").join(", ")})`); args.push(...filter.states); }
    return (this.db.prepare(`SELECT json FROM talk_topics ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id LIMIT ${Math.max(1, Math.min(limit, 5_000))}`).all(...args) as Row[])
      .map((row) => JSON.parse(String(row.json)) as TalkTopic);
  }

  /** Closed topics past the newest `keep` of an expert go (lapsed / set aside / taken long ago). */
  pruneTopics(expertId: string, keep: number) {
    const ids = (this.db.prepare("SELECT id FROM talk_topics WHERE expert_id = ? AND state IN ('lapsed', 'set_aside', 'taken') ORDER BY created_at DESC LIMIT -1 OFFSET ?").all(expertId, keep) as Row[]).map((row) => String(row.id));
    for (const id of ids) this.db.prepare("DELETE FROM talk_topics WHERE id = ?").run(id);
  }

  // ── talks ──

  putTalk(talk: Talk) {
    this.db.prepare(`INSERT INTO talks (id, expert_id, session_id, topic_id, json, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET json = excluded.json`).run(talk.id, talk.expertId, talk.sessionId, talk.topicId, JSON.stringify(talk), talk.createdAt);
  }

  talk(id: string): Talk | null {
    const row = this.db.prepare("SELECT json FROM talks WHERE id = ?").get(id) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as Talk : null;
  }

  talkOfSession(sessionId: string): Talk | null {
    const row = this.db.prepare("SELECT json FROM talks WHERE session_id = ?").get(sessionId) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as Talk : null;
  }

  /** Newest first. */
  talks(expertId: string | null, limit = 200): Talk[] {
    return (this.db.prepare(`SELECT json FROM talks ${expertId ? "WHERE expert_id = ?" : ""} ORDER BY created_at DESC, id LIMIT ${Math.max(1, Math.min(limit, 2_000))}`).all(...(expertId ? [expertId] : [])) as Row[])
      .map((row) => JSON.parse(String(row.json)) as Talk);
  }

  talksOfTopic(topicId: string): Talk[] {
    return (this.db.prepare("SELECT json FROM talks WHERE topic_id = ? ORDER BY created_at, id").all(topicId) as Row[]).map((row) => JSON.parse(String(row.json)) as Talk);
  }

  // ── settings ──

  settings(expertId: string): ExpertTalkSettings | null {
    const row = this.db.prepare("SELECT json FROM talk_settings WHERE expert_id = ?").get(expertId) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as ExpertTalkSettings : null;
  }

  putSettings(settings: ExpertTalkSettings) {
    this.db.prepare("INSERT INTO talk_settings (expert_id, json) VALUES (?, ?) ON CONFLICT(expert_id) DO UPDATE SET json = excluded.json").run(settings.expertId, JSON.stringify(settings));
  }

  allSettings(): ExpertTalkSettings[] {
    return (this.db.prepare("SELECT json FROM talk_settings ORDER BY expert_id").all() as Row[]).map((row) => JSON.parse(String(row.json)) as ExpertTalkSettings);
  }

  // ── messenger invitations ──

  addMessage(row: TalkMessageRow) {
    this.db.prepare("INSERT INTO talk_messages (id, topic_id, binding_id, state, json) VALUES (?, ?, ?, ?, ?)").run(row.id, row.topicId, row.bindingId, row.state, JSON.stringify(row));
  }

  message(id: string): TalkMessageRow | null {
    const row = this.db.prepare("SELECT json FROM talk_messages WHERE id = ?").get(id) as Row | undefined;
    return row ? JSON.parse(String(row.json)) as TalkMessageRow : null;
  }

  updateMessage(id: string, patch: Partial<Omit<TalkMessageRow, "id" | "topicId" | "bindingId">>, at: number): TalkMessageRow {
    const current = this.message(id);
    if (!current) throw new Error(`talk message ${id} missing`);
    const next = { ...current, ...patch, updatedAt: at };
    this.db.prepare("UPDATE talk_messages SET state = ?, json = ? WHERE id = ?").run(next.state, JSON.stringify(next), id);
    return next;
  }

  messagesOf(topicId: string): TalkMessageRow[] {
    return (this.db.prepare("SELECT json FROM talk_messages WHERE topic_id = ? ORDER BY rowid").all(topicId) as Row[]).map((row) => JSON.parse(String(row.json)) as TalkMessageRow);
  }

  messagesIn(states: TalkMessageRow["state"][]): TalkMessageRow[] {
    return (this.db.prepare(`SELECT json FROM talk_messages WHERE state IN (${states.map(() => "?").join(", ")}) ORDER BY rowid`).all(...states) as Row[]).map((row) => JSON.parse(String(row.json)) as TalkMessageRow);
  }

  // ── requests the gateway sent into a talk (never the person's words) ──

  markRequest(requestId: string, talkId: string, at: number) {
    this.db.prepare("INSERT OR IGNORE INTO talk_requests (request_id, talk_id, at) VALUES (?, ?, ?)").run(requestId, talkId, at);
  }

  gatewayRequests(talkId: string): Set<string> {
    return new Set((this.db.prepare("SELECT request_id FROM talk_requests WHERE talk_id = ?").all(talkId) as Row[]).map((row) => String(row.request_id)));
  }

  // ── 해 본 뒤: made once per (run, expert) ──

  afterMade(runId: string, expertId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 AS found FROM talk_after WHERE run_id = ? AND expert_id = ?").get(runId, expertId));
  }

  markAfter(runId: string, expertId: string, at: number) {
    this.db.prepare("INSERT OR IGNORE INTO talk_after (run_id, expert_id, at) VALUES (?, ?, ?)").run(runId, expertId, at);
  }

  // ── 줄거리 files ──

  thread(expertId: string, file: string): ThreadSeen | null {
    const row = this.db.prepare("SELECT hash, revision FROM talk_threads WHERE expert_id = ? AND file = ?").get(expertId, file) as Row | undefined;
    return row ? { hash: String(row.hash), revision: Number(row.revision) } : null;
  }

  putThread(expertId: string, file: string, seen: ThreadSeen) {
    this.db.prepare("INSERT INTO talk_threads (expert_id, file, hash, revision) VALUES (?, ?, ?, ?) ON CONFLICT(expert_id, file) DO UPDATE SET hash = excluded.hash, revision = excluded.revision").run(expertId, file, seen.hash, seen.revision);
  }
}
