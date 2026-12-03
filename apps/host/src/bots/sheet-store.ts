import type { DatabaseSync } from "node:sqlite";
import { WEEKLY_DEFAULT, type CardPlace, type Sheet, type SaidFirstKind, type WeeklyFormat, type WeeklyPage, type WeeklySettings } from "@workbench/contracts";

// The records of the pages made by rule (0.5.8 unit 55c) — new tables only (a 0.5.7 gateway never reads them):
//   sheet_documents   the last file each page (kind + what it is about) was written to: a page made again becomes a new
//                     revision of the same document while the file is still the bytes Workbench wrote; a file someone
//                     changed is never written over (a new name instead)
//   weekly_pages      one row per week ever made (the week's key is unique: never a second page for a week); the page's
//                     text is dropped when it lapses (nothing accumulates, HC-08); `kept` when the person pressed 남기기
//   weekly_messages   the messenger messages of a weekly invitation (closed when it lapses or is kept)
// The switch lives in the gateway's meta `sheets.weekly`. Read-only queries over other units' tables: result_opened
// (53c) and said_first (52a).

type Row = Record<string, unknown>;
const SETTINGS = "sheets.weekly";

export type SheetDocRow = { kind: string; scope: string; path: string; artifactId: string | null; revision: number | null; sha256: string; at: number };
export type WeeklyMessageRow = { pageId: string; bindingId: string; messageId: string | null; state: "sent" | "closed" };

export class SheetStore {
  private readonly db: DatabaseSync;
  private readonly getMeta: (key: string) => string | null;
  private readonly setMeta: (key: string, value: string) => void;

  constructor(db: DatabaseSync, meta: { get: (key: string) => string | null; set: (key: string, value: string) => void }) {
    this.db = db;
    this.getMeta = meta.get;
    this.setMeta = meta.set;
    db.exec(`
      CREATE TABLE IF NOT EXISTS sheet_documents (
        kind TEXT NOT NULL, scope TEXT NOT NULL, path TEXT NOT NULL, artifact_id TEXT, revision INTEGER, sha256 TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (kind, scope)
      );
      CREATE TABLE IF NOT EXISTS weekly_pages (
        id TEXT PRIMARY KEY, week TEXT NOT NULL UNIQUE, from_at INTEGER NOT NULL, until_at INTEGER NOT NULL, state TEXT NOT NULL,
        made_at INTEGER NOT NULL, lapse_at INTEGER NOT NULL, opened_at INTEGER, kept_path TEXT, kept_where TEXT, messenger INTEGER NOT NULL, sheet TEXT
      );
      CREATE TABLE IF NOT EXISTS weekly_messages (
        page_id TEXT NOT NULL, binding_id TEXT NOT NULL, message_id TEXT, state TEXT NOT NULL, PRIMARY KEY (page_id, binding_id)
      );
    `);
  }

  // ── documents ───────────────────────────────────────────────────────────────────────────────────

  document(kind: string, scope: string): SheetDocRow | null {
    const row = this.db.prepare("SELECT * FROM sheet_documents WHERE kind = ? AND scope = ?").get(kind, scope) as Row | undefined;
    return row ? { kind: String(row.kind), scope: String(row.scope), path: String(row.path), artifactId: row.artifact_id === null ? null : String(row.artifact_id), revision: row.revision === null ? null : Number(row.revision), sha256: String(row.sha256), at: Number(row.at) } : null;
  }

  putDocument(row: SheetDocRow) {
    this.db.prepare("INSERT INTO sheet_documents (kind, scope, path, artifact_id, revision, sha256, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(kind, scope) DO UPDATE SET path = excluded.path, artifact_id = excluded.artifact_id, revision = excluded.revision, sha256 = excluded.sha256, at = excluded.at")
      .run(row.kind, row.scope, row.path, row.artifactId, row.revision, row.sha256, row.at);
  }

  // ── the weekly switch ───────────────────────────────────────────────────────────────────────────

  settings(): WeeklySettings {
    try {
      const raw = JSON.parse(this.getMeta(SETTINGS) ?? "null") as Partial<WeeklySettings> | null;
      if (!raw || typeof raw !== "object") return { ...WEEKLY_DEFAULT };
      const day = Number.isInteger(raw.day) && raw.day! >= 0 && raw.day! <= 6 ? raw.day! : WEEKLY_DEFAULT.day;
      const hour = Number.isInteger(raw.hour) && raw.hour! >= 0 && raw.hour! <= 23 ? raw.hour! : WEEKLY_DEFAULT.hour;
      return { on: raw.on === true, day, hour, since: typeof raw.since === "number" ? raw.since : null };
    } catch { return { ...WEEKLY_DEFAULT }; }
  }

  setSettings(settings: WeeklySettings) { this.setMeta(SETTINGS, JSON.stringify(settings)); }

  templateFormat(): WeeklyFormat | null {
    const format = this.getMeta("sheets.weekly.template");
    return format === "legacy" || format === "dikm" ? format : null;
  }

  setTemplateFormat(format: WeeklyFormat) { this.setMeta("sheets.weekly.template", format); }

  // ── weekly pages ────────────────────────────────────────────────────────────────────────────────

  private page_(row: Row): WeeklyPage {
    const sheet = row.sheet === null ? null : JSON.parse(String(row.sheet)) as Sheet;
    return {
      id: String(row.id), week: String(row.week), from: Number(row.from_at), until: Number(row.until_at), state: String(row.state) as WeeklyPage["state"],
      madeAt: Number(row.made_at), lapseAt: Number(row.lapse_at), openedAt: row.opened_at === null ? null : Number(row.opened_at),
      kept: row.kept_path === null ? null : { path: String(row.kept_path), where: String(row.kept_where) as "vault" | "workbench" },
      messenger: Number(row.messenger) === 1,
      sheet: sheet ?? { kind: "weekly", scope: { kind: "week", from: Number(row.from_at), until: Number(row.until_at) }, title: "", madeAt: Number(row.made_at), markdown: "", lines: [], notes: [] },
    };
  }

  /** Insert once per week: false when the week already has its page (it is never made twice). */
  addPage(page: WeeklyPage): boolean {
    return Number(this.db.prepare("INSERT OR IGNORE INTO weekly_pages (id, week, from_at, until_at, state, made_at, lapse_at, opened_at, kept_path, kept_where, messenger, sheet) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(page.id, page.week, page.from, page.until, page.state, page.madeAt, page.lapseAt, page.openedAt, page.kept?.path ?? null, page.kept?.where ?? null, page.messenger ? 1 : 0, JSON.stringify(page.sheet)).changes) > 0;
  }

  page(id: string): WeeklyPage | null {
    const row = this.db.prepare("SELECT * FROM weekly_pages WHERE id = ?").get(id) as Row | undefined;
    return row ? this.page_(row) : null;
  }

  pageOfWeek(week: string): WeeklyPage | null {
    const row = this.db.prepare("SELECT * FROM weekly_pages WHERE week = ?").get(week) as Row | undefined;
    return row ? this.page_(row) : null;
  }

  pages(limit = 20): WeeklyPage[] {
    return (this.db.prepare("SELECT * FROM weekly_pages ORDER BY made_at DESC LIMIT ?").all(limit) as Row[]).map((row) => this.page_(row));
  }

  archive(): { id: string; week: string }[] {
    return this.db.prepare("SELECT id, week FROM weekly_pages WHERE state = 'kept' ORDER BY week DESC").all() as { id: string; week: string }[];
  }

  setMessenger(id: string) { this.db.prepare("UPDATE weekly_pages SET messenger = 1 WHERE id = ?").run(id); }
  setOpened(id: string, at: number) { this.db.prepare("UPDATE weekly_pages SET state = 'opened', opened_at = COALESCE(opened_at, ?) WHERE id = ? AND state = 'offered'").run(at, id); }
  setKept(id: string, path: string, where: "vault" | "workbench", sheet: Sheet) {
    this.db.prepare("UPDATE weekly_pages SET state = 'kept', kept_path = ?, kept_where = ?, sheet = ? WHERE id = ? AND state IN ('offered', 'opened')")
      .run(path, where, JSON.stringify(sheet), id);
  }
  /** Lapsed: the text goes (nothing of an unopened invitation stays); the row stays so the week is never made again. */
  setLapsed(id: string) { return Number(this.db.prepare("UPDATE weekly_pages SET state = 'lapsed', sheet = NULL WHERE id = ? AND state IN ('offered', 'opened')").run(id).changes) > 0; }
  due(now: number): WeeklyPage[] {
    return (this.db.prepare("SELECT * FROM weekly_pages WHERE state IN ('offered', 'opened') AND lapse_at <= ?").all(now) as Row[]).map((row) => this.page_(row));
  }
  live(): WeeklyPage[] {
    return (this.db.prepare("SELECT * FROM weekly_pages WHERE state IN ('offered', 'opened') ORDER BY made_at DESC").all() as Row[]).map((row) => this.page_(row));
  }

  weekForMessage(bindingId: string, messageId: string): string | null {
    const row = this.db.prepare("SELECT page_id FROM weekly_messages WHERE binding_id = ? AND message_id = ?").get(bindingId, messageId) as Row | undefined;
    return row ? String(row.page_id) : null;
  }

  messages(pageId: string): WeeklyMessageRow[] {
    return (this.db.prepare("SELECT * FROM weekly_messages WHERE page_id = ?").all(pageId) as Row[]).map((row) => ({ pageId: String(row.page_id), bindingId: String(row.binding_id), messageId: row.message_id === null ? null : String(row.message_id), state: String(row.state) as WeeklyMessageRow["state"] }));
  }
  putMessage(row: WeeklyMessageRow) {
    this.db.prepare("INSERT INTO weekly_messages (page_id, binding_id, message_id, state) VALUES (?, ?, ?, ?) ON CONFLICT(page_id, binding_id) DO UPDATE SET message_id = excluded.message_id, state = excluded.state").run(row.pageId, row.bindingId, row.messageId, row.state);
  }

  // ── read-only over other units' records ─────────────────────────────────────────────────────────

  /** Revisions the person opened in [from, until) (53c's table; absent on an older database: none). */
  openedBetween(from: number, until: number): { artifactId: string; revision: number; at: number; place: CardPlace; how: "tab" | "copy" }[] {
    try {
      return (this.db.prepare("SELECT * FROM result_opened WHERE at >= ? AND at < ? ORDER BY at").all(from, until) as Row[])
        .map((row) => ({ artifactId: String(row.artifact_id), revision: Number(row.revision), at: Number(row.at), place: String(row.place) as CardPlace, how: String(row.how) as "tab" | "copy" }));
    } catch { return []; }
  }

  /** 「이 결과로 넘긴다」 marks in [from, until). */
  handedBetween(from: number, until: number): import("@workbench/contracts").HandOverMark[] {
    try {
      return (this.db.prepare("SELECT * FROM result_handed WHERE at >= ? AND at < ? ORDER BY at").all(from, until) as Row[]).map((row) => ({
        runId: String(row.run_id), stepId: String(row.step_id), path: String(row.path), artifactId: row.artifact_id === null ? null : String(row.artifact_id),
        revision: row.revision === null ? null : Number(row.revision), sha256: row.sha256 === null ? null : String(row.sha256), at: Number(row.at), place: String(row.place) as CardPlace,
      }));
    } catch { return []; }
  }

  /** What the system said first and was admitted in [from, until) (52a's table). */
  saidBetween(from: number, until: number): { kind: SaidFirstKind; ref: string; at: number }[] {
    try {
      return (this.db.prepare("SELECT kind, ref, at FROM said_first WHERE admitted = 1 AND at >= ? AND at < ? ORDER BY at").all(from, until) as Row[])
        .map((row) => ({ kind: String(row.kind) as SaidFirstKind, ref: String(row.ref), at: Number(row.at) }));
    } catch { return []; }
  }
}
