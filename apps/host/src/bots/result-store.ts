import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CardPlace, HandOverMark, OpenedFact, ResultPdfState } from "@workbench/contracts";

// What a person did with a result (0.5.8 unit 53c, C2) — new tables only (a 0.5.7 gateway never reads them):
//   result_opened   a document revision the person opened in a tab (or saved a copy of): the FIRST time, once per revision;
//                   written by the gateway from the route it came through (the PC's window, a paired phone) — a fact with a
//                   time, never "확인"
//   result_handed   「이 결과로 넘긴다」: one mark per (run, result path, revision) — the person's judgement that this
//                   revision may go on in their name

type Row = Record<string, unknown>;

export type ResultSource = { stepId: string; path: string; artifactId: string | null; revision: number | null; sha256: string };
export type KeptResult = { key: string; source: ResultSource; pdf: ResultPdfState; attempt: number };

export const resultKey = (runId: string, source: Omit<ResultSource, "stepId">) =>
  createHash("sha256").update(JSON.stringify([runId, source.path, source.artifactId, source.revision, source.sha256])).digest("hex");

export class ResultStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS result_opened (
        artifact_id TEXT NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL, place TEXT NOT NULL, how TEXT NOT NULL,
        PRIMARY KEY (artifact_id, revision)
      );
      CREATE TABLE IF NOT EXISTS result_mobile_files (
        key TEXT PRIMARY KEY, run_id TEXT NOT NULL, source TEXT NOT NULL, pdf TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS result_mobile_run ON result_mobile_files(run_id);
      CREATE TABLE IF NOT EXISTS result_mobile_targets (
        key TEXT PRIMARY KEY, binding_id TEXT NOT NULL, chat_id TEXT NOT NULL, run_id TEXT NOT NULL, file_key TEXT
      );
      CREATE TABLE IF NOT EXISTS result_pdf_retries (
        key TEXT NOT NULL, event_id TEXT NOT NULL, PRIMARY KEY(key, event_id)
      );
      CREATE TABLE IF NOT EXISTS result_mobile_dm (
        binding_id TEXT NOT NULL, run_id TEXT NOT NULL, thread TEXT, held INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(binding_id, run_id)
      );
      CREATE TABLE IF NOT EXISTS result_handed (
        run_id TEXT NOT NULL, step_id TEXT NOT NULL, path TEXT NOT NULL, artifact_id TEXT, revision INTEGER, sha256 TEXT, at INTEGER NOT NULL, place TEXT NOT NULL,
        PRIMARY KEY (run_id, path, revision)
      );
    `);
  }

  target(key: string, bindingId: string, chatId: string, runId: string, fileKey: string | null) {
    this.db.prepare("INSERT OR IGNORE INTO result_mobile_targets(key, binding_id, chat_id, run_id, file_key) VALUES (?, ?, ?, ?, ?)").run(key, bindingId, chatId, runId, fileKey);
  }

  runForReply(bindingId: string, chatId: string, messageId: string): string | null {
    const row = this.db.prepare(`SELECT t.run_id FROM result_mobile_targets t JOIN channel_outbox o ON o.key = t.key
      WHERE t.binding_id = ? AND t.chat_id = ? AND o.state = 'sent' AND o.message_id = ? LIMIT 1`).get(bindingId, chatId, messageId);
    return row ? String(row.run_id) : null;
  }

  dmThread(bindingId: string, runId: string): string | null {
    const row = this.db.prepare("SELECT thread FROM result_mobile_dm WHERE binding_id = ? AND run_id = ?").get(bindingId, runId);
    return typeof row?.thread === "string" ? row.thread : null;
  }

  audienceHeld(runId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM result_mobile_dm WHERE run_id = ? AND held = 1 LIMIT 1").get(runId));
  }

  setAudienceHeld(bindingId: string, runId: string, held: boolean): boolean {
    const updated = held
      ? this.db.prepare(`INSERT INTO result_mobile_dm(binding_id,run_id,held) VALUES (?,?,1)
        ON CONFLICT(binding_id,run_id) DO UPDATE SET held = 1 WHERE thread IS NULL AND held = 0`).run(bindingId, runId)
      : this.db.prepare("UPDATE result_mobile_dm SET held = 0 WHERE binding_id = ? AND run_id = ? AND held = 1").run(bindingId, runId);
    return Number(updated.changes) > 0;
  }

  acceptDm(bindingId: string, runId: string, dm: string, offerKey: string, repliedTo: string): boolean {
    this.db.prepare(`UPDATE result_mobile_dm SET thread = ?, held = 0 WHERE binding_id = ? AND run_id = ? AND thread IS NULL
      AND EXISTS (SELECT 1 FROM result_mobile_targets t JOIN channel_outbox o ON o.key = t.key
        WHERE t.key = ? AND t.binding_id = ? AND t.run_id = ? AND t.chat_id = ? AND o.state = 'sent' AND o.message_id = ?)`)
      .run(repliedTo, bindingId, runId, offerKey, bindingId, runId, dm, repliedTo);
    return this.dmThread(bindingId, runId) === repliedTo;
  }

  sourceForReply(bindingId: string, chatId: string, messageId: string) {
    const row = this.db.prepare(`SELECT t.run_id, f.source FROM result_mobile_targets t JOIN channel_outbox o ON o.key = t.key
      JOIN result_mobile_files f ON f.key = t.file_key WHERE t.binding_id = ? AND t.chat_id = ? AND o.state = 'sent' AND o.message_id = ? LIMIT 1`)
      .get(bindingId, chatId, messageId);
    if (!row) return null;
    const source = JSON.parse(String(row.source)) as ResultSource;
    return { runId: String(row.run_id), stepId: source.stepId, path: source.path, sha256: source.sha256 };
  }

  rememberFile(runId: string, source: ResultSource) {
    this.db.prepare("INSERT OR IGNORE INTO result_mobile_files(key, run_id, source, pdf) VALUES (?, ?, ?, ?)")
      .run(resultKey(runId, source), runId, JSON.stringify(source), JSON.stringify({ state: "pending" }));
  }

  files(runId: string): KeptResult[] {
    return this.db.prepare("SELECT key, source, pdf, attempt FROM result_mobile_files WHERE run_id = ? ORDER BY rowid").all(runId)
      .map(row => ({ key: String(row.key), source: JSON.parse(String(row.source)) as ResultSource, pdf: JSON.parse(String(row.pdf)) as ResultPdfState, attempt: Number(row.attempt) }));
  }

  pdf(key: string, value: ResultPdfState) {
    this.db.prepare("UPDATE result_mobile_files SET pdf = ? WHERE key = ?").run(JSON.stringify(value), key);
  }

  /** One request may be redelivered. Its claim and the local conversion becoming resumable commit together. */
  retryPdf(key: string, eventId: string): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const inserted = this.db.prepare("INSERT OR IGNORE INTO result_pdf_retries(key, event_id) VALUES (?, ?)").run(key, eventId);
      if (Number(inserted.changes)) this.db.prepare("UPDATE result_mobile_files SET pdf = ?, attempt = attempt + 1 WHERE key = ?").run(JSON.stringify({ state: "pending" }), key);
      this.db.exec("COMMIT");
      return Number(inserted.changes) > 0;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  private opened_(row: Row): OpenedFact {
    return { artifactId: String(row.artifact_id), revision: Number(row.revision), at: Number(row.at), place: String(row.place) as CardPlace, how: String(row.how) as OpenedFact["how"] };
  }

  /** The first opening of this revision is kept; a later one changes nothing. Answers whether this one was the first. */
  open(fact: OpenedFact): boolean {
    const result = this.db.prepare("INSERT OR IGNORE INTO result_opened (artifact_id, revision, at, place, how) VALUES (?, ?, ?, ?, ?)")
      .run(fact.artifactId, fact.revision, fact.at, fact.place, fact.how);
    return Number(result.changes) > 0;
  }

  opened(artifactId: string, revision: number): OpenedFact | null {
    const row = this.db.prepare("SELECT * FROM result_opened WHERE artifact_id = ? AND revision = ?").get(artifactId, revision) as Row | undefined;
    return row ? this.opened_(row) : null;
  }

  /** Every revision of a document the person opened, oldest first. */
  openings(artifactId: string): OpenedFact[] {
    return (this.db.prepare("SELECT * FROM result_opened WHERE artifact_id = ? ORDER BY revision").all(artifactId) as Row[]).map((row) => this.opened_(row));
  }

  private handed_(row: Row): HandOverMark {
    return { runId: String(row.run_id), stepId: String(row.step_id), path: String(row.path), artifactId: row.artifact_id === null ? null : String(row.artifact_id),
      revision: row.revision === null ? null : Number(row.revision), sha256: row.sha256 === null ? null : String(row.sha256), at: Number(row.at), place: String(row.place) as CardPlace };
  }

  /** One mark per (run, path, revision); the same again answers the first. */
  hand(mark: HandOverMark): { mark: HandOverMark; again: boolean } {
    const result = this.db.prepare("INSERT OR IGNORE INTO result_handed (run_id, step_id, path, artifact_id, revision, sha256, at, place) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(mark.runId, mark.stepId, mark.path, mark.artifactId, mark.revision, mark.sha256, mark.at, mark.place);
    return { mark: this.handed(mark.runId, mark.path, mark.revision)!, again: Number(result.changes) === 0 };
  }

  handed(runId: string, path: string, revision: number | null): HandOverMark | null {
    const row = (revision === null
      ? this.db.prepare("SELECT * FROM result_handed WHERE run_id = ? AND path = ? AND revision IS NULL").get(runId, path)
      : this.db.prepare("SELECT * FROM result_handed WHERE run_id = ? AND path = ? AND revision = ?").get(runId, path, revision)) as Row | undefined;
    return row ? this.handed_(row) : null;
  }

  marks(runId: string): HandOverMark[] {
    return (this.db.prepare("SELECT * FROM result_handed WHERE run_id = ? ORDER BY at").all(runId) as Row[]).map((row) => this.handed_(row));
  }
}
