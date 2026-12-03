import type { DatabaseSync } from "node:sqlite";
import type { CardPlace, HandOverMark, OpenedFact } from "@workbench/contracts";

// What a person did with a result (0.5.8 unit 53c, C2) — new tables only (a 0.5.7 gateway never reads them):
//   result_opened   a document revision the person opened in a tab (or saved a copy of): the FIRST time, once per revision;
//                   written by the gateway from the route it came through (the PC's window, a paired phone) — a fact with a
//                   time, never "확인"
//   result_handed   「이 결과로 넘긴다」: one mark per (run, result path, revision) — the person's judgement that this
//                   revision may go on in their name

type Row = Record<string, unknown>;

export class ResultStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS result_opened (
        artifact_id TEXT NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL, place TEXT NOT NULL, how TEXT NOT NULL,
        PRIMARY KEY (artifact_id, revision)
      );
      CREATE TABLE IF NOT EXISTS result_handed (
        run_id TEXT NOT NULL, step_id TEXT NOT NULL, path TEXT NOT NULL, artifact_id TEXT, revision INTEGER, sha256 TEXT, at INTEGER NOT NULL, place TEXT NOT NULL,
        PRIMARY KEY (run_id, path, revision)
      );
    `);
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
