import { markdownWords, noteFileLink, projectRecordSpan } from "./project-records.ts";
import { ownTool } from "./own-tools.ts";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import {
  DEFAULT_STAGES,
  LINK_REASON_LABEL,
  PARTIAL_PROPOSAL,
  PROVIDER_LABEL,
  STAGE_KEY,
  TURN_BREAK_LABEL,
  isUnseen,
  turnBreakOf,
  turnEndText,
  type Artifact,
  type BaseDocument,
  type ArtifactRevision,
  type ChangeLine,
  type FolderNoteTemplate,
  type DocumentAccess,
  projectSourceHref, projectSourcePins, type ProjectSourceDocument, type ProjectSourcePin,
  type ProjectEntryRequest,
  type ProjectEvent,
  type ProjectFacts,
  type ProjectNote,
  type PropertyRow,
  type ProjectPage,
  type ProjectStage,
  type ProjectSummary,
  type ProjectWrite,
  type PropertyField,
  type PropertyType,
  type Provider,
  type Session,
  type StoppedPlace,
  type Work,
} from "@workbench/contracts";
import { PROJECT_NOTE_IN_GIT, WORKBENCH_DIR } from "./artifacts.ts";
import { asUnwritable, writeAtomic } from "./atomic-write.ts";
import type { EventBus } from "./bus.ts";
import { HttpError } from "./errors.ts";
import type { Pkm } from "./pkm.ts";
import { FrontmatterEditError, ID_KEY, applySpan, bodyStart, entryEdit, keyEdit, keyShapes, listValues, newNote, noteFileName, notePreview, readNote, runEdit, setFrontmatterKey, tickEdit, verifySpan, type KeyChange, type ReadNote, type Span, type SpanScope } from "./project-note.ts";
import type { IndexEntry, WorkExtras } from "./search-index.ts";
import { DEFAULT_PROPERTY_TEMPLATE, cleanTemplate, inferType, keyStyle, normalizeValues, propertyRows, templateFromMarkdown, vaultPropertyTypes } from "./project-properties.ts";
import { firstImage, noteTags, parseFrontmatter, splitFrontmatter } from "./frontmatter.ts";
import { baseProperties } from "./project-base.ts";
import type { SessionManager } from "./sessions.ts";
import type { Store } from "./store.ts";

// "프로젝트 = 노트 한 장" (docs/design/프로젝트-노트-설계.md). A work's note is a real Markdown file in
// its folder — `‹이름›.md`, or `.workbench/project.md` in a git repository so the repository gains no
// visible file — made the first time a person writes something. What its sessions did is counted
// when shown (AI 0) and never written into the file. Every write can be undone while the file is
// still as that write left it.

const NOTES_KEY = "project.notes";
const STAGES_KEY = "project.stages";
const TOLD_KEY = "project.told";
const ENTRIES_KEY = "project.entries";
/** The properties template every project shows, and the kinds the user gave property names here. */
const TEMPLATE_KEY = "project.template";
const FOLDER_TEMPLATES_KEY = "project.folderTemplates";
const TYPES_KEY = "project.propertyTypes";
const WEEK = 7 * 24 * 3600 * 1000;
/** How much the change block before a request may take. */
const CHANGE_LIMIT = 1000;

type Told = { at: number; noteRevision: number };
/** What the person wrote to the note that the record shows as such: decisions, questions, stage changes. */
type EntryLog = { workId: string; at: number; section: "decision" | "question" | "stage"; text: string; sessionId: string | null; itemId: string | null };
/** `logged`: the time of the record line this write added (a stage change, a decision), taken back with it. */
type Write = { workId: string; path: string; before: Buffer | null; after: Buffer; at: number; unarchive: boolean; rearchive: boolean; logged?: number };

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const firstLine = (text: string, limit = 120) => {
  const line = text.split("\n").find((entry) => entry.trim())?.trim() ?? "";
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

/** A decision or question line as said to an engine: without its date and source link. */
export const entryGist = (text: string) =>
  text
    .replace(/\s+—\s+[^—]*\(\[원문\]\([^)]*\)\)\s*$/, "")
    .replace(/^\d{4}-\d{2}-\d{2}\s+/, "")
    .trim();


const SOURCE_LINK = /\(\[원문\]\(workbench:\/\/session\/([^#)\s]+)(?:#([^)\s]+))?\)\)/;

/**
 * A note's decisions and open questions as search entries: the line without its date and source
 * link is the title; the date (else the note's time) is when; a line from a conversation opens it
 * at that answer. Keyed by the line's words, so lines moving around keep their entries.
 */
export function noteEntries(workId: string, path: string, read: ReadNote, at: number): IndexEntry[] {
  const out: IndexEntry[] = [];
  const add = (kind: "decision" | "question", entry: ReadNote["decisions"][number]) => {
    const title = entryGist(entry.text);
    if (!title) return;
    const source = SOURCE_LINK.exec(entry.text);
    const day = /^(\d{4})-(\d{2})-(\d{2})\b/.exec(entry.text);
    out.push({
      key: `decision:${workId}:${kind === "decision" ? "d" : "q"}:${createHash("sha256").update(entry.text).digest("hex").slice(0, 16)}`,
      kind,
      scope: "decision",
      workId,
      sessionId: source?.[1] ?? null,
      itemId: source?.[2] ?? null,
      path,
      at: day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime() : at,
      title,
      body: "",
      extra: kind === "question" ? { done: entry.done } : {},
    });
  };
  for (const entry of read.decisions) add("decision", entry);
  for (const entry of read.questions) add("question", entry);
  return out;
}

/** What an agreeing reply agreed on: the line with the mark, else the last line before it (plain, ≤ 80). */
export function agreedWords(reply: string) {
  const lines = reply.split("\n");
  const at = lines.findIndex((line) => line.includes("[[합의]]"));
  if (at === -1) return "";
  const plain = (line: string) => line.replace(/\[\[합의\]\]/g, "").replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").replace(/[*_`#>]/g, "").trim();
  for (let index = at; index >= 0; index -= 1) {
    const words = plain(lines[index]!);
    if (words) return words.length > 80 ? `${words.slice(0, 79)}…` : words;
  }
  return "";
}

/** Is this folder inside a git repository? (Walks up to the root looking for `.git`.) */
export function inGitRepository(folder: string): boolean {
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return true;
    if (dirname(at) === at) return false;
  }
}

/** Lines added and removed between two texts, counted as multisets of lines (no AI, rough on purpose). */
export function lineCounts(before: string, after: string) {
  const count = (text: string) => {
    const map = new Map<string, number>();
    for (const line of text.split("\n")) map.set(line, (map.get(line) ?? 0) + 1);
    return map;
  };
  const a = count(before);
  const b = count(after);
  let added = 0;
  let removed = 0;
  for (const [line, n] of b) added += Math.max(0, n - (a.get(line) ?? 0));
  for (const [line, n] of a) removed += Math.max(0, n - (b.get(line) ?? 0));
  return { added, removed };
}

export class Projects {
  private readonly store: Store;
  private readonly bus: EventBus;
  private readonly manager: SessionManager;
  private readonly pkm: Pkm;
  private readonly writes = new Map<string, Write>();
  private readonly branches = new Map<string, { at: number; branch: string | null }>();
  /** Notes as last read, by path: read again only when the file's time or size changed. */
  private readonly summaryCache = new Map<string, { key: string; read: ReadNote; at: number; base: BaseDocument | null }>();
  /** Works this module is archiving or restoring itself: the archive listener leaves those alone. */
  private readonly quiet = new Set<string>();

  constructor(store: Store, bus: EventBus, manager: SessionManager, pkm: Pkm) {
    this.store = store;
    this.bus = bus;
    this.manager = manager;
    this.pkm = pkm;
    manager.changeHook = (session, work, omit) => this.changeBlock(session, work, omit);
    manager.toldHook = (session) => this.markTold(session);
    pkm.projectCard = (work) => this.cardInfo(work);
    pkm.projectStage = (work) => this.stageOf(work, this.note(work));
    pkm.projectRule = (workId, fill) => this.ruleFill(workId, fill);
    // "찾는 길": decisions and open questions are found by search, and a work by its note's aliases,
    // properties and words. A note written here, by an engine, or (noticed when lists read it)
    // outside is indexed again.
    store.workExtras = (workId) => this.workExtras(workId);
    bus.subscribe((event) => {
      if (event.type === "artifact.upserted" && event.artifact.role === "project-note") this.indexNote(event.artifact.workId);
    });
    this.store.search.transaction(() => {
      for (const workId of Object.keys(this.notePaths())) this.indexNote(workId);
    });
  }

  // ── stored small things ─────────────────────────────────────────────────────────────────

  private readJson<T>(key: string, fallback: T): T {
    try {
      const raw = this.store.getMeta(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  }

  private writeJson(key: string, value: unknown) {
    this.store.setMeta(key, JSON.stringify(value));
  }

  private publish(workId: string | null) {
    if (workId) this.indexNote(workId);
    this.bus.publish({ type: "project.changed", workId });
  }

  stages(): ProjectStage[] {
    const saved = this.readJson<ProjectStage[] | null>(STAGES_KEY, null);
    return saved?.length ? saved : DEFAULT_STAGES;
  }

  /** The stage names and colours (설정). Notes keep the names they were written with. */
  setStages(list: ProjectStage[]): ProjectStage[] {
    const clean: ProjectStage[] = [];
    for (const stage of list) {
      const name = String(stage.name ?? "").trim().slice(0, 30);
      const color = /^#[0-9a-f]{6}$/i.test(String(stage.color ?? "")) ? String(stage.color).toLowerCase() : "#8b8d98";
      if (!name || clean.some((entry) => entry.name === name)) continue;
      clean.push({ name, color, ...(stage.archive ? { archive: true } : {}) });
    }
    if (!clean.length) throw new HttpError(400, "no_stages", "단계가 하나는 있어야 합니다.");
    // One archive stage at most: the first one marked.
    let archive = false;
    for (const stage of clean) {
      if (stage.archive && archive) delete stage.archive;
      if (stage.archive) archive = true;
    }
    this.writeJson(STAGES_KEY, clean);
    this.publish(null);
    return clean;
  }

  // ── where the note is ───────────────────────────────────────────────────────────────────

  private work(workId: string): Work {
    const work = this.manager.view.works.get(workId);
    if (!work) throw new HttpError(404, "work_not_found", "그 프로젝트가 없습니다.");
    return work;
  }

  private notePaths() {
    return this.readJson<Record<string, string>>(NOTES_KEY, {});
  }

  /** The note's path: where it was made (even if the work was renamed since), else where it would go. */
  notePath(work: Work): string {
    const known = this.notePaths()[work.id];
    if (known && existsSync(known)) return known;
    const found = this.findNote(work);
    if (found) {
      this.writeJson(NOTES_KEY, { ...this.notePaths(), [work.id]: found });
      return found;
    }
    return this.newPath(work);
  }

  /** A note of this work the user moved or renamed: found by its `workbench_id` among the folder's notes. */
  private findNote(work: Work): string | null {
    const candidates = [join(work.cwd, WORKBENCH_DIR, PROJECT_NOTE_IN_GIT)];
    try {
      for (const name of readdirSync(work.cwd).slice(0, 400)) if (name.toLowerCase().endsWith(".md")) candidates.push(join(work.cwd, name));
    } catch {
      return null;
    }
    for (const path of candidates) {
      try {
        if (!statSync(path).isFile()) continue;
        if (readNote(readFileSync(path, "utf8").slice(0, 4096)).id === work.id) return path;
      } catch {
        // Not readable now: not this one.
      }
    }
    return null;
  }

  private newPath(work: Work): string {
    if (inGitRepository(work.cwd)) return join(work.cwd, WORKBENCH_DIR, PROJECT_NOTE_IN_GIT);
    const base = noteFileName(work.title);
    const taken = (path: string) => existsSync(path);
    let path = join(work.cwd, base);
    for (let index = 1; taken(path); index += 1) path = join(work.cwd, base.replace(/\.md$/, ` (프로젝트${index > 1 ? ` ${index}` : ""}).md`));
    return path;
  }

  private noteArtifact(work: Work, path: string): Artifact | null {
    return this.manager.documents.list().find((artifact) => artifact.workId === work.id && artifact.path === path) ?? null;
  }

  // ── reading ─────────────────────────────────────────────────────────────────────────────

  note(work: Work, snapshot = false): ProjectNote {
    const path = this.notePath(work);
    // An editable page must pair its body with the exact revision the editor will submit.
    // Recording external bytes only updates our history; it never writes to the original.
    if (snapshot) {
      const tracked = this.manager.documents.track(work.id, work.cwd, path, "external", null, "외부에서 바뀐 프로젝트 노트");
      if (tracked) this.manager.documents.setRole(tracked.artifact.id, "project-note");
    }
    const artifact = this.noteArtifact(work, path);
    const revisions = artifact ? this.manager.documents.revisions(artifact.id) : [];
    const last = revisions.at(-1) ?? null;
    const base = { path, revision: artifact?.revision ?? null, lastAuthor: last?.author ?? null, lastSessionId: last?.sessionId ?? null, artifactId: artifact?.id ?? null };
    if (!existsSync(path)) return { ...base, exists: false, properties: [], stage: null, tags: work.tags ?? [], decisions: [], questions: [], body: "", runs: [{ start: 0, end: 0, text: "" }], source: "", problem: null };
    let text: string;
    try {
      text = readFileSync(snapshot && artifact ? this.manager.documents.revisionPath(artifact.id, artifact.revision) : path, "utf8");
    } catch (error) {
      return { ...base, exists: true, properties: [], stage: null, tags: [], decisions: [], questions: [], body: "", problem: `노트를 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}` };
    }
    const read = readNote(text);
    return { ...base, exists: true, properties: read.properties, stage: read.stage, tags: read.tags, decisions: read.decisions, questions: read.questions, body: read.body, free: read.free, runs: read.runs, source: text, problem: read.problem };
  }

  /** The properties panel rows, each marked editable unless its value has a shape the page leaves to the source. */
  private rowsOf(work: Work, properties: [string, string[] | null][], text: string): PropertyRow[] {
    const shapes = keyShapes(text);
    return propertyRows(this.fieldsFor(work), properties, this.typeResolver(work)).map((row) => ({ ...row, editable: shapes[row.key] !== "opaque" }));
  }

  /** The newest revision whose front matter still reads, for a note whose front matter does not (§4). */
  private lastReadable(work: Work, note: ProjectNote): ProjectPage["lastReadable"] {
    if (!note.artifactId || !note.revision) return null;
    const revisions = this.manager.documents.revisions(note.artifactId);
    for (let index = revisions.length - 1; index >= 0; index -= 1) {
      const revision = revisions[index]!;
      if (revision.revision >= note.revision) continue;
      const text = this.revisionText(note.artifactId, revision.revision);
      if (text === null) continue;
      const read = readNote(text);
      if (read.problem) continue;
      // Who made the change that broke it: the revision after the readable one.
      const breaking = revisions.find((entry) => entry.revision === revision.revision + 1) ?? revision;
      return { revision: revision.revision, author: breaking.author, sessionId: breaking.sessionId, at: breaking.at, rows: this.rowsOf(work, read.properties, text), text, current: note.source ?? "" };
    }
    return null;
  }

  /** The stage shown: the archive stage for an archived work, else what the note says. */
  stageOf(work: Work, note: ProjectNote): string | null {
    if (work.archivedAt) return this.stages().find((stage) => stage.archive)?.name ?? note.stage;
    return note.stage;
  }

  page(workId: string): ProjectPage {
    const work = this.work(workId);
    const note = this.note(work, true);
    const noteTemplate = this.effectiveTemplate(work.folderId);
    const sessionIds = new Set([...this.manager.view.sessions.values()].filter((session) => session.workId === workId).map((session) => session.id));
    return {
      workId,
      note: { ...note, stage: this.stageOf(work, note) },
      facts: this.facts(work),
      events: this.events(work, Date.now() - WEEK, 60),
      card: this.pkm.cardFor(work),
      stages: this.stages(),
      readNotes: this.pkm.notesReadBy(sessionIds),
      rows: this.rowsOf(work, note.properties, note.source ?? ""),
      lastReadable: note.problem ? this.lastReadable(work, note) : null,
      knownKeys: this.knownKeys(),
      noteTemplate: noteTemplate ? { folderId: noteTemplate.folderId, folderName: noteTemplate.folderName } : null,
    };
  }

  recordIndex(workId: string, baseRevision: number | null, access?: DocumentAccess) {
    const work = this.work(workId), path = this.notePath(work);
    const documents = this.manager.documents.list().filter((artifact) => artifact.workId === workId && artifact.path !== path);
    const sessions = [...this.manager.view.sessions.values()].filter((session) => session.workId === workId);
    return this.write(workId, "산출물·대화·일지 목차를 노트에 기록", (text) => ({
      span: projectRecordSpan(text, path, documents, sessions), scope: { kind: "body" },
    }), { baseRevision, access });
  }

  sourceDocument(workId: string, artifactId: string, revision?: number): ProjectSourceDocument {
    const work = this.work(workId);
    const id = artifactId || this.note(work, true).artifactId;
    const artifact = this.manager.documents.list().find((entry) => entry.id === id && entry.workId === workId && entry.format === "markdown");
    if (!artifact) throw new HttpError(404, "source_missing", "이 프로젝트의 Markdown 원문을 찾지 못했습니다.");
    // A current original edited in another app is first tracked as a distinct revision. No writes go to its path.
    if (revision === undefined) this.manager.documents.track(work.id, work.cwd, artifact.path, "external", null, "원문에서 확인한 판");
    const revisions = this.manager.documents.revisions(artifact.id);
    const pinned = revision === undefined ? revisions.at(-1) : revisions.find((entry) => entry.revision === revision);
    const text = pinned && this.revisionText(artifact.id, pinned.revision);
    if (!pinned || typeof text !== "string") throw new HttpError(404, "source_revision", "선택한 원문 판을 찾지 못했습니다.");
    return { workId, artifactId: artifact.id, title: artifact.name, revision: pinned.revision, revisions: revisions.map((entry) => entry.revision),
      sha256: pinned.sha256, source: text, decisions: readNote(text).decisions };
  }

  adoptSource(workId: string, pin: ProjectSourcePin, judgment: ProjectSourcePin | null, reason: string, baseRevision: number | null, access?: DocumentAccess, basis: unknown = "record"): ProjectWrite {
    if (!pin || typeof pin.workId !== "string" || pin.workId === workId || !reason.trim() || reason.length > 1000) throw new HttpError(400, "source_choice", "다른 프로젝트의 원문과 이번에 쓰는 이유를 골라 주세요.");
    if (basis !== "record" && basis !== "interpretation" && basis !== "unknown") throw new HttpError(400, "source_basis", "근거를 읽은 방식을 골라 주세요.");
    const basisLabel = { record: "기록에서 확인", interpretation: "해석", unknown: "아직 모름" }[basis];
    const read = (source: ProjectSourcePin) => {
      if (source.workId !== pin.workId || typeof source.artifactId !== "string" || !source.artifactId || !Number.isSafeInteger(source.revision) || source.revision < 1 || !Number.isSafeInteger(source.line) || source.line < 1) throw new HttpError(400, "source_line", "고른 원문의 판과 줄을 확인해 주세요.");
      const document = this.sourceDocument(source.workId, source.artifactId, source.revision);
      const words = document.source.split(/\r?\n/)[source.line - 1]?.trim();
      if (!words) throw new HttpError(400, "source_line", "원문에 선택한 줄이 없습니다.");
      return { document, words };
    };
    const { document, words } = read(pin);
    const judgmentRecord = judgment ? read(judgment) : null;
    if (judgment && !judgmentRecord?.document.decisions.some((decision) => decision.line + 1 === judgment.line)) throw new HttpError(400, "source_judgment", "당시 결정에 기록된 줄을 골라 주세요.");
    const href = projectSourceHref(pin);
    const artifact = this.manager.documents.get(document.artifactId);
    const target = this.notePath(this.work(workId));
    if (existsSync(target)) {
      const destination = statSync(target), original = existsSync(artifact.path) && statSync(artifact.path);
      if (original && original.dev === destination.dev && original.ino === destination.ino) throw new HttpError(409, "same_source", "두 프로젝트가 같은 원문 파일을 가리킵니다.");
    }
    const filepath = noteFileLink(target, artifact.path);
    const title = markdownWords(this.work(pin.workId).title);
    const original = `[${title} · ${markdownWords(document.title)} r${pin.revision} · ${pin.line}행](${href})`;
    const old = judgment && judgmentRecord ? `[당시 결정 r${judgment.revision}](${projectSourceHref(judgment)}) · ${markdownWords(judgmentRecord.words.replace(/^- /, ""))}` : "당시 판단 · 아직 모름";
    const line = `출처 · ${original} · ${markdownWords(words)} ([원문 파일](<${filepath}>)) · ${old} · 근거를 읽은 방식(사람) · ${basisLabel} · 이번 판단(사람) · ${markdownWords(reason)}`;
    return this.write(workId, "다른 프로젝트의 원문과 판을 채택", (text) => {
      if (readNote(text).decisions.some((entry) => entry.text === line)) return null;
      return { span: entryEdit(text, "decision", line), scope: { kind: "body", section: "decision" } };
    }, { baseRevision, access });
  }

  // ── properties: kinds and the template ──────────────────────────────────────────────────

  /** The properties template (the user's, else the default). */
  template(): PropertyField[] {
    const saved = this.readJson<unknown>(TEMPLATE_KEY, null);
    if (!saved) return DEFAULT_PROPERTY_TEMPLATE.map((field) => ({ ...field }));
    try {
      return cleanTemplate(saved);
    } catch {
      return DEFAULT_PROPERTY_TEMPLATE.map((field) => ({ ...field }));
    }
  }

  /** Save the template (null: back to the default); every project's panel follows. */
  setTemplate(value: unknown): PropertyField[] {
    if (value === null) this.store.setMeta(TEMPLATE_KEY, "");
    else this.writeJson(TEMPLATE_KEY, cleanTemplate(value));
    this.publish(null);
    return this.template();
  }

  /** A template from a Markdown file's front matter (not saved: the dialog shows it first). */
  importTemplate(markdown: string): PropertyField[] {
    return templateFromMarkdown(markdown, this.vaultTypes());
  }

  private effectiveTemplate(folderId: string | null): FolderNoteTemplate["effective"] {
    const saved = this.readJson<Record<string, string>>(FOLDER_TEMPLATES_KEY, {});
    const seen = new Set<string>();
    for (let id = folderId; id && !seen.has(id); ) {
      seen.add(id);
      const folder = this.manager.view.folders.get(id);
      if (!folder) break;
      if (typeof saved[id] === "string") return { folderId: id, folderName: folder.name, markdown: saved[id]! };
      id = folder.parentId;
    }
    return null;
  }

  folderTemplate(folderId: string): FolderNoteTemplate {
    if (!this.manager.view.folders.has(folderId)) throw new HttpError(404, "folder_not_found", "그 분류 폴더가 없습니다.");
    const own = this.readJson<Record<string, string>>(FOLDER_TEMPLATES_KEY, {})[folderId] ?? null;
    const effective = this.effectiveTemplate(folderId);
    return { folderId, own, effective, fields: effective ? this.noteTemplateFields(effective.markdown) : [] };
  }

  private noteTemplateFields(markdown: string): PropertyField[] {
    return splitFrontmatter(markdown).yaml === null ? [] : this.importTemplate(markdown);
  }

  setFolderTemplate(folderId: string, markdown: unknown): FolderNoteTemplate {
    this.folderTemplate(folderId);
    const saved = this.readJson<Record<string, string>>(FOLDER_TEMPLATES_KEY, {});
    if (markdown === null) delete saved[folderId];
    else {
      if (typeof markdown !== "string" || Buffer.byteLength(markdown) > 256_000) throw new HttpError(400, "bad_template", "노트 템플릿은 256KB 이하의 마크다운이어야 합니다.");
      const problem = readNote(markdown).problem;
      if (problem) throw new HttpError(400, "bad_template", problem);
      saved[folderId] = markdown;
    }
    this.writeJson(FOLDER_TEMPLATES_KEY, saved);
    this.publish(null);
    return this.folderTemplate(folderId);
  }

  private fieldsFor(work?: Work): PropertyField[] {
    const template = work ? this.effectiveTemplate(work.folderId) : null;
    if (!template) return this.template();
    const fields = this.noteTemplateFields(template.markdown);
    const keys = new Set(fields.map((field) => field.key));
    return [...fields, ...this.template().filter((field) => !keys.has(field.key))];
  }

  /** Explicit create, or the first property/entry write, copies the template without touching it. */
  initializeNote(workId: string): ProjectWrite {
    if (this.note(this.work(workId)).exists) throw new HttpError(409, "note_exists", "프로젝트 노트가 이미 있어 템플릿으로 덮어쓰지 않았습니다.");
    return this.write(workId, "폴더 템플릿 적용", () => null);
  }

  private vaultTypes() {
    return vaultPropertyTypes(this.pkm.vault.root);
  }

  /** A property's kind: the user's choice here, the template's, the vault's Obsidian's, else what its value shows. */
  typeOf(key: string, values: string[] | null, work?: Work): PropertyType {
    return this.typeResolver(work)(key, values);
  }

  /** `typeOf` with its sources read once, for the many properties of a list of projects. */
  private typeResolver(work?: Work): (key: string, values: string[] | null) => PropertyType {
    const chosen = this.readJson<Record<string, PropertyType>>(TYPES_KEY, {});
    const template = new Map(this.fieldsFor(work).map((field) => [field.key, field.type] as const));
    let vault: Map<string, PropertyType> | null = null;
    return (key, values) => {
      if (key === STAGE_KEY) return "stage";
      const kind = chosen[key] ?? template.get(key);
      if (kind) return kind;
      vault ??= this.vaultTypes();
      return vault.get(key) ?? inferType(key, values);
    };
  }

  /** "형식 바꾸기" on a row: remembered for that name in every project (the value is rewritten in that form when it is next written). */
  setPropertyType(key: string, type: PropertyType): Record<string, PropertyType> {
    const name = key.trim();
    if (!name || name === ID_KEY || name === STAGE_KEY) throw new HttpError(400, "bad_key", "그 속성의 형식은 바꿀 수 없습니다.");
    const types = { ...this.readJson<Record<string, PropertyType>>(TYPES_KEY, {}), [name]: type };
    this.writeJson(TYPES_KEY, types);
    this.publish(null);
    return types;
  }

  /** Names to suggest when adding a property: the template's, the vault's, and other projects' notes'. */
  private knownKeys(): { key: string; type: PropertyType }[] {
    const keys = new Map<string, PropertyType>();
    for (const field of this.template()) keys.set(field.key, field.type);
    for (const [key, type] of this.vaultTypes()) if (!keys.has(key)) keys.set(key, type);
    for (const path of Object.values(this.notePaths())) {
      for (const [key, values] of this.readCached(path)?.read.properties ?? []) if (key !== ID_KEY && !keys.has(key)) keys.set(key, this.typeOf(key, values));
      if (keys.size > 300) break;
    }
    return [...keys].map(([key, type]) => ({ key, type }));
  }

  /** Everything recorded in the project, newest first (기록 칸 "전체"). */
  allEvents(workId: string) {
    return this.events(this.work(workId), 0, 300);
  }

  /** Every project as lists show it (archived ones too: the archive stage's column). */
  summaries(): ProjectSummary[] {
    const out: ProjectSummary[] = [];
    for (const work of this.manager.view.works.values()) {
      const typeOf = this.typeResolver(work);
      const path = this.notePaths()[work.id] ?? null;
      const known = path ? this.readCached(path) : null;
      const read = known?.read ?? null;
      // Changed since it was last read (outside the app too): its search entries follow.
      if (known?.fresh) this.indexNote(work.id);
      const archiveStage = this.stages().find((stage) => stage.archive)?.name ?? null;
      out.push({
        workId: work.id,
        stage: work.archivedAt ? (archiveStage ?? read?.stage ?? null) : (read?.stage ?? null),
        tags: read?.tags ?? work.tags ?? [],
        related: [...new Set([...(read?.properties.find(([key]) => key === "관련")?.[1] ?? []), ...projectSourcePins(read?.body ?? "").map((pin) => `workbench://project/${pin.workId}`)])],
        decisions: read?.decisions.length ?? 0,
        questions: read?.questions.filter((entry) => !entry.done).length ?? 0,
        noteExists: Boolean(read),
        properties: (read?.properties ?? []).map(([key, values]) => ({ key, type: typeOf(key, values), values: values ?? [] })),
        noteUpdatedAt: known?.at ?? null,
        preview: read ? notePreview(read.free) : null,
        ...(read && path ? this.thumbnail(work, path, read, known?.at ?? 0) : {}),
        ...(known?.base ? { base: known.base } : {}),
      });
    }
    return out;
  }

  private thumbnail(work: Work, path: string, read: ReadNote, at: number): Pick<ProjectSummary, "thumb" | "thumbUpdatedAt"> {
    const cover = ["thumbnail", "cover", "썸네일", "표지"].map((key) => read.properties.find(([name]) => name.toLowerCase() === key)?.[1]?.[0]?.trim()).find(Boolean);
    const image = cover ? (firstImage(cover.startsWith("[[") ? `!${cover}` : cover) ?? { kind: /^https?:\/\//i.test(cover) ? "url" as const : "link" as const, target: cover }) : firstImage(read.body);
    if (!image) return { thumb: null };
    if (image.kind === "url") return { thumb: { url: image.target }, thumbUpdatedAt: at };
    try {
      const file = this.pkm.workImage(work.id, path, image.target);
      return { thumb: { project: work.id, src: image.target }, thumbUpdatedAt: Math.max(at, statSync(file).mtimeMs) };
    } catch {
      // Obsidian embeds can refer to a visible image elsewhere in the connected vault.
      if (image.kind !== "embed") return { thumb: null };
    }
    try {
      const from = this.pkm.vault.root ? relative(this.pkm.vault.root, path).split(sep).join("/") : "";
      const vault = this.pkm.notes.resolveImage(from, { kind: "embed", target: image.target });
      if (!vault) return { thumb: null };
      const file = this.pkm.vaultImage(vault);
      return { thumb: { vault }, thumbUpdatedAt: Math.max(at, statSync(file).mtimeMs) };
    } catch { return { thumb: null }; }
  }

  image(workId: string, src: string) {
    const work = this.work(workId);
    return this.pkm.workImage(workId, this.notePath(work), src);
  }

  exportBase(path: string, source: string) {
    if (!isAbsolute(path) || extname(path).toLowerCase() !== ".base" || Buffer.byteLength(source) > 256_000) throw new HttpError(400, "bad_base_export", "256KB 이하의 .base 파일로 저장해 주세요.");
    try { writeFileSync(path, source, { flag: "wx", encoding: "utf8" }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new HttpError(409, "file_exists", "같은 이름의 파일이 있습니다. 새 이름으로 저장해 주세요."); throw error; }
    return { path };
  }

  /** A note as last read; read again (`fresh`) only when the file's time or size changed. Null: none. */
  private readCached(path: string): { read: ReadNote; at: number; fresh: boolean; base: BaseDocument | null } | null {
    try {
      const stats = statSync(path);
      const key = `${stats.mtimeMs}:${stats.size}:${this.pkm.vault.root ?? ""}`;
      const cached = this.summaryCache.get(path);
      if (cached?.key === key) return { ...cached, fresh: false };
      const text = readFileSync(path, "utf8");
      const read = readNote(text);
      const note = baseProperties(text);
      const vaultRelative = this.pkm.vault.root ? relative(this.pkm.vault.root, path) : null;
      const filePath = (vaultRelative !== null && !isAbsolute(vaultRelative) && !vaultRelative.startsWith(`..${sep}`) ? vaultRelative : path).split(sep).join("/");
      const { yaml, body } = splitFrontmatter(text);
      const base: BaseDocument | null = note ? { note, file: { name: basename(path), basename: basename(path, extname(path)), path: filePath, folder: filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "", ext: extname(path).slice(1), mtime: new Date(stats.mtimeMs).toISOString(), ctime: new Date(stats.birthtimeMs || stats.ctimeMs).toISOString(), size: stats.size, tags: noteTags(parseFrontmatter(yaml), body) } } : null;
      this.summaryCache.set(path, { key, read, at: stats.mtimeMs, base });
      return { read, at: stats.mtimeMs, fresh: true, base };
    } catch {
      return null;
    }
  }

  // ── found by search ("찾는 길") ─────────────────────────────────────────────────────────

  /** What a work's own search entry gets from its note: aliases, properties (the stage among them), its own words. */
  private workExtras(workId: string): WorkExtras | null {
    const path = this.notePaths()[workId];
    const read = path ? this.readCached(path)?.read : null;
    if (!read) return null;
    const name = (key: string) => key.trim().replace(/:$/, "").toLowerCase();
    return {
      aliases: read.properties.filter(([key]) => name(key) === "aliases").flatMap(([, values]) => values ?? []),
      tags: read.tags,
      properties: read.properties.filter(([key]) => !/^(aliases|tags?)$/.test(name(key))),
      text: read.free,
    };
  }

  /**
   * A work's note in the search index: each decision and open question its own entry (scope "결정",
   * under its work, opening where it came from), and the work's entry again. Search is a
   * convenience: a failure here changes nothing else, and the next change of the note tries again.
   */
  private indexNote(workId: string) {
    try {
      const work = this.manager.view.works.get(workId);
      const path = work ? (this.notePaths()[workId] ?? null) : null;
      const known = path ? this.readCached(path) : null;
      const entries = work && path && known ? noteEntries(workId, path, known.read, known.at) : [];
      const prefix = `decision:${workId}:`;
      this.store.search.transaction(() => {
        const keep = new Set(entries.map((entry) => entry.key));
        for (const key of this.store.search.signatures(prefix).keys()) if (!keep.has(key)) this.store.search.remove(key);
        for (const entry of entries) this.store.search.put(entry);
        if (work) this.store.indexWork(workId);
      });
    } catch {
      // Not indexed now; found again after the note's next change.
    }
  }

  // ── counted, not written ────────────────────────────────────────────────────────────────

  /**
   * 멈춘 곳: what breaks left for the person, newest first. A session whose last turn broke off (its
   * engine died, the app restarted, the answer failed) or that reported an error, or that keeps
   * requests it did not send; a proposal a cut turn left; a link a break paused. A stop the
   * person made is not one, unless it kept requests or left a partial proposal.
   */
  private stopped(work: Work, sessions: Session[], fileIds: Set<string>): StoppedPlace[] {
    const out: StoppedPlace[] = [];
    const ends = this.store.lastTurnEnds(work.id);
    const name = (session: Session) => `${PROVIDER_LABEL[session.provider]} · ${session.purpose}`;
    for (const session of sessions) {
      // Going again (or asking for an approval): no longer stopped there.
      if (session.status === "starting" || session.status === "running" || session.status === "interrupting" || session.status === "awaitingApproval") continue;
      const end = ends.get(session.id);
      const broke = end ? turnBreakOf(end.status, end.cause) : null;
      const held = session.queued.filter((message) => message.held).length;
      const why = [
        end && broke && broke !== "stop" ? turnEndText(end) : session.status === "error" || session.lastError ? `오류${session.lastError ? `: ${firstLine(session.lastError, 60)}` : ""}` : null,
        held ? `보내지 않은 요청 ${held}개` : null,
      ].filter((part): part is string => Boolean(part));
      if (why.length) out.push({ kind: "session", text: `${name(session)} — ${why.join(" · ")}`, sessionId: session.id, at: end?.at ?? session.updatedAt });
    }
    const names = new Map(this.manager.documents.list().map((artifact) => [artifact.id, artifact.name] as const));
    for (const proposal of this.manager.documents.listProposals()) {
      if (proposal.status !== "pending" || !proposal.interruptedBy || !fileIds.has(proposal.artifactId)) continue;
      const text = `${names.get(proposal.artifactId) ?? "문서"} — ${PARTIAL_PROPOSAL} · ${TURN_BREAK_LABEL[proposal.interruptedBy]}`;
      out.push({ kind: "proposal", text, sessionId: proposal.sessionId, artifactId: proposal.artifactId, proposalId: proposal.id, at: proposal.updatedAt });
    }
    const all = this.manager.view.sessions;
    for (const link of this.manager.links.list()) {
      if (link.state !== "paused" || !link.reason || link.reason === "manual" || link.reason === "typed") continue;
      const mine = link.participants.filter((id) => sessions.some((session) => session.id === id));
      if (!mine.length) continue;
      const speaker = link.participants[link.turn];
      const text = `${link.participants.map((id) => all.get(id)?.purpose ?? "세션").join(" ⇄ ")} — ${LINK_REASON_LABEL[link.reason]}`;
      out.push({ kind: "link", text, sessionId: speaker && mine.includes(speaker) ? speaker : mine[0]!, at: link.updatedAt });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  private branch(cwd: string): string | null {
    const cached = this.branches.get(cwd);
    if (cached && Date.now() - cached.at < 30_000) return cached.branch;
    let branch: string | null = null;
    if (inGitRepository(cwd)) {
      try {
        branch = execFileSync(ownTool("git"), ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
      } catch {
        branch = null;
      }
    }
    this.branches.set(cwd, { at: Date.now(), branch });
    return branch;
  }

  facts(work: Work): ProjectFacts {
    const sessions = [...this.manager.view.sessions.values()].filter((session) => session.workId === work.id && !session.archivedAt);
    const newest = (list: Session[]) => list.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? null;
    const waiting = sessions.filter((session) => session.status === "awaitingApproval");
    const failed = sessions.filter((session) => session.status === "error" || Boolean(session.lastError));
    const artifacts = this.manager.documents.list().filter((artifact) => artifact.workId === work.id);
    const files = artifacts.filter((artifact) => artifact.role !== "project-note");
    const fileIds = new Set(files.map((artifact) => artifact.id));
    const pending = this.manager.documents
      .listProposals()
      .filter((proposal) => fileIds.has(proposal.artifactId) && proposal.status === "pending")
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const engines: Partial<Record<Provider, number>> = {};
    for (const session of sessions) engines[session.provider] = (engines[session.provider] ?? 0) + 1;
    const counts = this.store.workCounts(work.id);
    const revisions = { user: 0, engine: 0, external: 0 };
    for (const artifact of files) for (const revision of this.manager.documents.revisions(artifact.id)) revisions[revision.author] += 1;
    const sessionIds = new Set(sessions.map((session) => session.id));
    return {
      sessions: sessions.length,
      running: sessions.filter((session) => session.status === "starting" || session.status === "running" || session.status === "interrupting").length,
      attention: waiting.length,
      errors: failed.length,
      stopped: this.stopped(work, sessions, fileIds),
      unread: sessions.filter(isUnseen).length,
      proposals: pending.length,
      attentionSessionId: newest(waiting),
      errorSessionId: newest(failed),
      proposalId: pending[0]?.id ?? null,
      proposalArtifactId: pending[0]?.artifactId ?? null,
      lastActivity: Math.max(work.updatedAt, ...sessions.map((session) => session.updatedAt), ...files.map((artifact) => artifact.updatedAt)) || null,
      createdAt: work.createdAt,
      engines,
      models: [...new Set(sessions.map((session) => session.engineModel ?? session.model).filter((model): model is string => Boolean(model)))],
      requests: counts.requests,
      turnMs: counts.turnMs,
      files: files.length,
      revisions,
      schedules: this.manager.schedules.all().filter((schedule) => sessionIds.has(schedule.sessionId)).length,
      worktrees: sessions.filter((session) => session.worktree).length,
      folder: work.cwd,
      branch: this.branch(work.cwd),
    };
  }

  /** Requests, plan decisions, revisions, applied or dropped proposals, decisions and questions written here. */
  private events(work: Work, since: number, limit: number): ProjectEvent[] {
    const sessions = this.manager.view.sessions;
    const providerOf = (sessionId: string | null | undefined) => (sessionId ? (sessions.get(sessionId)?.provider ?? null) : null);
    const names = new Map(this.manager.documents.list().filter((artifact) => artifact.workId === work.id).map((artifact) => [artifact.id, artifact] as const));
    const events: ProjectEvent[] = [];
    for (const { sessionId, item } of this.store.workItems(work.id, since, limit)) {
      if (item.kind === "user" && !item.peer && !item.link) {
        events.push({ id: `request:${item.id}`, at: item.at, kind: "request", text: firstLine(item.text), sessionId, artifactId: null, by: "user", itemId: item.id });
      } else if (item.kind === "approval" && item.plan && (item.decision === "accept" || item.decision === "decline")) {
        events.push({ id: `plan:${item.id}`, at: item.at, kind: "plan", text: item.decision === "decline" ? "계획을 고쳐 달라고 함" : "계획대로 진행", sessionId, artifactId: null, by: "user", itemId: item.id });
      } else if (item.kind === "notice") {
        events.push({ id: `worktree:${item.id}`, at: item.at, kind: "worktree", text: `격리 사본의 변경을 원래 폴더에 적용 · ${sessions.get(sessionId)?.purpose ?? "세션"}`, sessionId, artifactId: null, by: "user", itemId: item.id });
      }
    }
    const mine = new Set([...sessions.values()].filter((session) => session.workId === work.id).map((session) => session.id));
    const purpose = (sessionId: string) => sessions.get(sessionId)?.purpose || "세션";
    // Hand-overs between sessions: answered (or not) as the source session saw it.
    for (const handoff of this.manager.listHandoffs()) {
      if (!mine.has(handoff.sourceSessionId) && !mine.has(handoff.targetSessionId)) continue;
      const at = handoff.answeredAt ?? handoff.createdAt;
      if (at < since || handoff.status === "sent") continue;
      const outcome = handoff.status === "answered" ? "답 받음" : "답 받지 못함";
      const sessionId = mine.has(handoff.sourceSessionId) ? handoff.sourceSessionId : handoff.targetSessionId;
      events.push({ id: `handoff:${handoff.id}`, at, kind: "handoff", text: `${purpose(handoff.sourceSessionId)} → ${purpose(handoff.targetSessionId)}: ${firstLine(handoff.text, 60)} · ${outcome}`, sessionId, artifactId: null, by: providerOf(handoff.targetSessionId) });
    }
    // Linked sessions that ended: who, why, how many hand-overs.
    for (const link of this.manager.links.list()) {
      if (link.state !== "ended" || !link.endedAt || link.endedAt < since) continue;
      const here = link.participants.find((id) => mine.has(id));
      if (!here) continue;
      const reason = link.reason ? ` · ${LINK_REASON_LABEL[link.reason]}` : "";
      // Agreed: what was agreed, from the reply that said so (its words before the mark).
      let agreed = "";
      if (link.reason === "agreed") {
        try {
          const last = this.manager.links.turns(link.id).turns.filter((turn) => turn.reply.includes("[[합의]]")).at(-1);
          const words = last ? agreedWords(last.reply) : "";
          if (words) agreed = ` "${words}"`;
        } catch {
          // The link's turns cannot be read now: the line says only that it was agreed.
        }
      }
      events.push({ id: `link:${link.id}`, at: link.endedAt, kind: "link", text: `세션 잇기 끝 · ${link.participants.map(purpose).join(" ⇄ ")}${reason}${agreed} · ${link.hops}번 주고받음`, sessionId: here, artifactId: null, by: null });
    }
    for (const revision of this.store.workRevisions(work.id, since, limit)) {
      const artifact = names.get(revision.artifactId);
      // The person's own writes to the note show as what they wrote (stage, decisions), not as revisions.
      if (!artifact || (artifact.role === "project-note" && revision.author !== "engine")) continue;
      const by = revision.author === "engine" ? providerOf(revision.sessionId) : revision.author;
      const what = artifact.role === "project-note" ? "프로젝트 노트" : artifact.name;
      events.push({ id: `revision:${revision.artifactId}:${revision.revision}`, at: revision.at, kind: "revision", text: `${what} r${revision.revision}${revision.note ? ` · ${firstLine(revision.note, 60)}` : ""}`, sessionId: revision.sessionId, artifactId: revision.artifactId, by });
    }
    for (const proposal of this.manager.documents.listProposals()) {
      const artifact = names.get(proposal.artifactId);
      if (!artifact || proposal.updatedAt < since || (proposal.status !== "applied" && proposal.status !== "discarded")) continue;
      events.push({ id: `proposal:${proposal.id}`, at: proposal.updatedAt, kind: "proposal", text: `${artifact.name} 수정안 ${proposal.status === "applied" ? "적용" : "버림"}`, sessionId: proposal.sessionId, artifactId: artifact.id, proposalId: proposal.id, by: "user" });
    }
    for (const entry of this.readJson<EntryLog[]>(ENTRIES_KEY, [])) {
      if (entry.workId !== work.id || entry.at < since) continue;
      events.push({ id: `${entry.section}:${entry.at}`, at: entry.at, kind: entry.section, text: entry.text, sessionId: entry.sessionId, artifactId: null, by: "user", itemId: entry.itemId });
    }
    return events.sort((a, b) => b.at - a.at).slice(0, limit);
  }

  // ── writing (one key or one line), with a way back ──────────────────────────────────────

  /**
   * Write the note: one writer at a time (this is synchronous), one base. Before anything, a file
   * changed outside the app is recorded as a revision of its own, so no outside change is ever lost
   * from the history. Then, when `baseRevision` is given (every write a person makes), the write is
   * refused unless it is the current revision (null: the person saw no file, and there is none) —
   * always, whatever changed and wherever; nothing is re-applied. The edit is one span computed from
   * the current text, applied as `before[0:start] + replacement + before[end:]` and checked by
   * `verifySpan`; any failure leaves the file untouched.
   */
  private write(workId: string, summary: string | ((before: string, after: string) => string), edit: (text: string) => { span: Span; scope: SpanScope } | null, side: { unarchive?: boolean; rearchive?: boolean; baseRevision?: number | null; access?: DocumentAccess; allowBroken?: boolean } = {}): ProjectWrite {
    const work = this.work(workId);
    const path = this.notePath(work);
    this.manager.documents.registry.assertPath(path, side.access);
    this.recordOutside(work, path);
    const before = existsSync(path) ? readFileSync(path) : null;
    if (side.baseRevision !== undefined && !this.isCurrent(work, path, before !== null, side.baseRevision)) {
      throw new HttpError(409, "note_changed", "그 사이 노트가 바뀌거나 삭제되었습니다. 내 편집은 유지했습니다. 최신 노트를 확인해 주세요.");
    }
    const template = before ? null : this.effectiveTemplate(work.folderId);
    const text = before ? before.toString("utf8") : template ? setFrontmatterKey(template.markdown, ID_KEY, [work.id]) : newNote(work.id);
    if (before && !side.allowBroken && readNote(text).problem) throw new HttpError(409, "note_unreadable", "노트의 속성 부분이 망가져 있어 고치지 않았습니다. 마지막으로 읽힌 판으로 되돌려 주세요.");
    let next = text;
    try {
      const planned = edit(text);
      if (planned) {
        next = applySpan(text, planned.span);
        verifySpan(text, next, planned.span, planned.scope);
      }
    } catch (error) {
      if (error instanceof FrontmatterEditError) throw new HttpError(409, `note_${error.code}`, error.message);
      throw error;
    }
    const said = typeof summary === "function" ? summary(text, next) : summary;
    if (before && next === text) return { token: "", created: false, summary: said, page: this.page(workId) };
    try {
      mkdirSync(dirname(path), { recursive: true });
    } catch (error) {
      throw asUnwritable(path, error);
    }
    writeAtomic(path, next);
    this.writeJson(NOTES_KEY, { ...this.notePaths(), [work.id]: path });
    this.recordRevision(work, path, null);
    const token = randomUUID();
    this.writes.set(token, { workId, path, before, after: Buffer.from(next), at: Date.now(), unarchive: Boolean(side.unarchive), rearchive: Boolean(side.rearchive) });
    for (const [key, entry] of this.writes) if (Date.now() - entry.at > 3600_000 || this.writes.size > 100) this.writes.delete(key);
    this.publish(workId);
    return { token, created: !before, summary: said, page: this.page(workId) };
  }

  /** Record the bytes on disk as a revision of their own when they differ from the latest recorded one (an outside change). */
  private recordOutside(work: Work, path: string) {
    if (!existsSync(path)) return;
    const tracked = this.manager.documents.track(work.id, work.cwd, path, "external", null, "앱 밖에서 바뀐 프로젝트 노트");
    if (tracked) this.manager.documents.setRole(tracked.artifact.id, "project-note");
  }

  /** Is `revision` (what the person saw) still the note: the current revision, or no file seen and none there. */
  private isCurrent(work: Work, path: string, exists: boolean, revision: number | null) {
    return exists ? (this.noteArtifact(work, path)?.revision ?? null) === revision : revision === null;
  }

  /** A key write: the one span `keyEdit` declares, checked as a key edit. */
  private keyed(name: string, change: KeyChange, how: Parameters<typeof setFrontmatterKey>[3] = {}) {
    return (text: string) => {
      const edit = keyEdit(text, name, change, how);
      return edit && { span: edit, scope: { kind: "key" as const, key: name, intended: edit.intended } };
    };
  }

  /** The note as a document: each write is a revision; the note stays out of document lists. */
  private recordRevision(work: Work, path: string, sessionId: string | null) {
    const tracked = this.manager.documents.track(work.id, work.cwd, path, sessionId ? "engine" : "user", sessionId, "프로젝트 노트");
    const artifact = tracked?.artifact ?? this.noteArtifact(work, path);
    if (artifact) this.manager.documents.setRole(artifact.id, "project-note");
  }

  /**
   * Write a property in its kind's form (`type`: as the panel knows it; else the kind this name has).
   * A list changes one item per write: `change` adds, removes or renames one (the new value is
   * normalised — tag aliasing, a date — the existing items stay as written); `values` sets a scalar
   * or a list one item away from what it is.
   */
  setProperty(workId: string, key: string, values: string[] | null, type: PropertyType | null = null, access?: DocumentAccess, baseRevision?: number | null, change?: { add?: string; remove?: string; rename?: [string, string] }): ProjectWrite {
    const name = key.trim();
    if (!name || name === ID_KEY) throw new HttpError(400, "bad_key", "그 이름의 속성은 쓸 수 없습니다.");
    if (name === STAGE_KEY) return this.setStage(workId, values?.[0] ?? null, null, access, baseRevision);
    const kind = type ?? this.typeOf(name, values ?? (change?.add !== undefined ? [change.add] : null), this.work(workId));
    const one = (value: string) => {
      const out = normalizeValues(kind, [value]);
      if (out.length !== 1) throw new HttpError(400, "one_value", "한 번에 한 값씩 넣어 주세요.");
      return out[0]!;
    };
    const asked = (text: string): KeyChange => {
      if (change?.add !== undefined) return { add: one(change.add) };
      if (change?.remove !== undefined) return { remove: change.remove };
      if (change?.rename) return { rename: [change.rename[0], one(change.rename[1])] };
      if (values === null) return { set: null };
      if (kind === "list" || kind === "tags" || kind === "links") {
        const current = listValues(text, name) ?? [];
        return { set: values.filter(Boolean).map((value) => (current.includes(value) ? value : one(value))) };
      }
      return { set: normalizeValues(kind, values) };
    };
    // The notice says what the note now holds for the key, from what it held before.
    const shown = (text: string) => readNote(text).properties.find(([entry]) => entry === name)?.[1]?.join(", ") || "값 없음";
    const said = (before: string, after: string) => (values === null && !change ? `${name} 지움 (${shown(before)})` : `${name}: ${shown(before)} → ${shown(after)}`);
    const result = this.write(workId, said, (text) => this.keyed(name, asked(text), keyStyle(kind))(text), { access, baseRevision });
    if (name === "tags") this.manager.updateWork(workId, { tags: result.page.note.tags });
    return result;
  }

  /** Set the stage; the archive stage puts the work in the archive, leaving it takes it out. */
  /** `via`: what set it when not the person's menu (a rule), said in the record. */
  setStage(workId: string, name: string | null, via: string | null = null, access?: DocumentAccess, baseRevision?: number | null): ProjectWrite {
    const work = this.work(workId);
    const stages = this.stages();
    const target = name ? stages.find((stage) => stage.name === name) : null;
    if (name && !target) throw new HttpError(400, "unknown_stage", "설정에 없는 단계입니다.");
    const previous = this.stageOf(work, this.note(work));
    const archiving = Boolean(target?.archive) && !work.archivedAt;
    const leaving = !target?.archive && Boolean(work.archivedAt);
    this.quiet.add(workId);
    try {
      if (archiving) this.manager.updateWork(workId, { archived: true });
      if (leaving) this.manager.updateWork(workId, { archived: false });
    } finally {
      this.quiet.delete(workId);
    }
    try {
      const written = this.write(workId, `단계: ${previous ?? "값 없음"} → ${name ?? "값 없음"}`, this.keyed(STAGE_KEY, { set: name ? [name] : null }), { unarchive: archiving, rearchive: leaving, access, baseRevision });
      if (written.token) this.logEntry({ workId, section: "stage", text: `단계 ${previous ?? "값 없음"} → ${name ?? "값 없음"}${via ? ` (${via})` : ""}`, sessionId: null, itemId: null }, written.token);
      return written.token ? { ...written, page: this.page(workId) } : written;
    } catch (error) {
      this.quiet.add(workId);
      try {
        if (archiving) this.manager.updateWork(workId, { archived: false });
        if (leaving) this.manager.updateWork(workId, { archived: true });
      } finally {
        this.quiet.delete(workId);
      }
      throw error;
    }
  }

  /**
   * What a placement rule fills (pkm-rules.ts): the stage while the project has none (not the
   * archive stage), and its tag into a note that exists, so the work's tags and its note's agree.
   * Never in the way of the rule's placing itself.
   */
  private ruleFill(workId: string, fill: { stage: string | null; tag: string | null; rule: string }) {
    try {
      const work = this.work(workId);
      if (fill.stage && !this.stageOf(work, this.note(work)) && this.stages().some((stage) => stage.name === fill.stage && !stage.archive)) {
        this.setStage(workId, fill.stage, `규칙 「${fill.rule}」`);
      }
      const note = this.note(work);
      if (fill.tag && note.exists && !note.problem && !note.tags.includes(fill.tag)) this.setProperty(workId, "tags", null, "tags", undefined, undefined, { add: fill.tag });
    } catch {
      // The rule placed the work; its note is left as it was.
    }
  }

  addEntry(workId: string, request: ProjectEntryRequest, access?: DocumentAccess): ProjectWrite {
    const text = String(request.text ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (!text) throw new HttpError(400, "empty_entry", "남길 글이 없습니다.");
    const section = request.section === "question" ? "question" : "decision";
    const session = request.sessionId ? this.manager.view.sessions.get(request.sessionId) : null;
    const today = new Date();
    const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const source = session ? ` — ${PROVIDER_LABEL[session.provider]} · ${session.purpose || "세션"} ([원문](workbench://session/${session.id}${request.itemId ? `#${request.itemId}` : ""}))` : "";
    const line = `${stamp} ${text}${source}`;
    const result = this.write(workId, section === "decision" ? `결정: ${text}` : `열린 질문: ${text}`, (current) => ({ span: entryEdit(current, section, line), scope: { kind: "body", section } }), { access, ...(request.baseRevision !== undefined ? { baseRevision: request.baseRevision } : {}) });
    this.logEntry({ workId, section, text, sessionId: session?.id ?? null, itemId: request.itemId ?? null }, result.token);
    return { ...result, page: this.page(workId) };
  }

  /** A record line for what the person wrote; `token` ties it to that write, so "되돌리기" takes it back too. */
  private logEntry(entry: Omit<EntryLog, "at">, token: string | null = null) {
    const log = this.readJson<EntryLog[]>(ENTRIES_KEY, []);
    const at = Math.max(Date.now(), (log.at(-1)?.at ?? 0) + 1);
    log.push({ ...entry, at });
    this.writeJson(ENTRIES_KEY, log.slice(-2000));
    const write = token ? this.writes.get(token) : undefined;
    if (write) write.logged = at;
  }

  /** Tick or untick the open question on `line` (which must still read `text`). */
  setQuestionDone(workId: string, line: number, done: boolean, access?: DocumentAccess, baseRevision?: number | null, text?: string): ProjectWrite {
    const tick = (current: string) => {
      const question = readNote(current).questions.find((entry) => entry.line === line);
      if (!question || (text !== undefined && question.text !== text)) throw new FrontmatterEditError("moved", "그 사이 그 열린 질문이 바뀌었습니다. 노트를 다시 확인해 주세요.");
      return { span: tickEdit(current, line, done), scope: { kind: "body" as const, section: "question" as const } };
    };
    return this.write(workId, done ? "열린 질문 닫음" : "열린 질문 다시 엶", tick, { access, ...(baseRevision !== undefined ? { baseRevision } : {}) });
  }


  /**
   * 0.5.7 B3: one guarded body span the gateway writes for a team's plan (`## 작전지도`, bots/provision-note.ts), only
   * from the revision it read (`baseRevision`): checked as a body edit, so the front matter, decisions, open questions
   * and every heading outside the span stay as they were. `span` null: nothing to write.
   */
  writePlanSpan(workId: string, summary: string, span: (text: string) => Span | null, baseRevision: number | null): ProjectWrite {
    return this.write(workId, summary, (text) => { const planned = span(text); return planned && { span: planned, scope: { kind: "body" } }; }, { baseRevision });
  }

  /** The body as edited in the app; refused when the note changed since the editor read it. */
  setBodyText(workId: string, body: string, baseRevision: number | null, access?: DocumentAccess): ProjectWrite {
    return this.write(workId, "노트 본문 고침", (text) => ({ span: { start: bodyStart(text), end: text.length, replacement: body }, scope: { kind: "body-all" } }), { baseRevision, access });
  }

  /** One run of the note's words, as edited in place: only `start`..`end` changes, and only if it still reads `expected`. */
  setRun(workId: string, run: { index: number; expected: string; text: string }, baseRevision: number | null, access?: DocumentAccess): ProjectWrite {
    return this.write(workId, "노트 본문 고침", (text) => ({ span: runEdit(text, run.index, run.expected, run.text), scope: { kind: "body" } }), { baseRevision, access });
  }

  /** The whole file, as edited in "원문 전체": refused when its front matter would not read. */
  setSource(workId: string, text: string, baseRevision: number | null, access?: DocumentAccess): ProjectWrite {
    return this.write(workId, "노트 원문 고침", (current) => ({ span: { start: 0, end: current.length, replacement: text }, scope: { kind: "whole" } }), { baseRevision, access, allowBroken: true });
  }

  /** Put an earlier revision back (the last readable one, when the front matter broke), whoever changed it since. */
  revertTo(workId: string, revision: number, access?: DocumentAccess, baseRevision?: number | null): ProjectWrite {
    const note = this.note(this.work(workId));
    const text = note.artifactId ? this.revisionText(note.artifactId, revision) : null;
    if (!note.artifactId || text === null || revision >= (note.revision ?? 0)) throw new HttpError(409, "nothing_to_revert", "되돌릴 판이 없습니다.");
    return this.write(workId, `노트를 r${revision}로 되돌림`, (current) => ({ span: { start: 0, end: current.length, replacement: text }, scope: { kind: "whole" } }), { access, allowBroken: true, ...(baseRevision !== undefined ? { baseRevision } : {}) });
  }

  /** Put the note back as it was before a write, if nothing changed it since. */
  undo(workId: string, token: string, access?: DocumentAccess, baseRevision?: number | null): ProjectPage {
    const entry = this.writes.get(token);
    if (!entry || entry.workId !== workId) throw new HttpError(404, "write_not_found", "되돌릴 수 있는 기록이 없습니다.");
    this.manager.documents.registry.assertPath(entry.path, access);
    // Like every write: outside bytes recorded first, and only from the revision the person was shown.
    this.recordOutside(this.work(workId), entry.path);
    if (baseRevision !== undefined && !this.isCurrent(this.work(workId), entry.path, existsSync(entry.path), baseRevision)) {
      throw new HttpError(409, "note_changed", "그 뒤에 노트가 바뀌어 되돌리지 않았습니다.");
    }
    const current = existsSync(entry.path) ? readFileSync(entry.path) : null;
    if (!current || !current.equals(entry.after)) throw new HttpError(409, "note_changed", "그 뒤에 노트가 바뀌어 되돌리지 않았습니다.");
    const work = this.work(workId);
    if (entry.before === null) {
      unlinkSync(entry.path);
      const paths = this.notePaths();
      delete paths[workId];
      this.writeJson(NOTES_KEY, paths);
      const artifact = this.noteArtifact(work, entry.path);
      if (artifact) this.manager.documents.check(artifact.id);
    } else {
      writeAtomic(entry.path, entry.before);
      this.recordRevision(work, entry.path, null);
    }
    this.quiet.add(workId);
    try {
      if (entry.unarchive) this.manager.updateWork(workId, { archived: false });
      if (entry.rearchive) this.manager.updateWork(workId, { archived: true });
    } finally {
      this.quiet.delete(workId);
    }
    this.writes.delete(token);
    if (entry.logged !== undefined) this.writeJson(ENTRIES_KEY, this.readJson<EntryLog[]>(ENTRIES_KEY, []).filter((line) => !(line.workId === workId && line.at === entry.logged)));
    this.publish(workId);
    return this.page(workId);
  }

  /** An engine changed the note: put back the revision before its change (as a person's write). */
  revertEngineEdit(workId: string, access?: DocumentAccess, baseRevision?: number | null): ProjectWrite {
    const work = this.work(workId);
    const note = this.note(work);
    if (!note.artifactId || note.lastAuthor !== "engine" || !note.revision || note.revision < 2) throw new HttpError(409, "nothing_to_revert", "되돌릴 엔진의 변경이 없습니다.");
    const before = readFileSync(this.manager.documents.revisionPath(note.artifactId, note.revision - 1), "utf8");
    return this.write(workId, `엔진이 바꾼 노트를 r${note.revision - 1}로 되돌림`, (current) => ({ span: { start: 0, end: current.length, replacement: before }, scope: { kind: "whole" } }), { access, ...(baseRevision !== undefined ? { baseRevision } : {}) });
  }

  // ── what the engines are told ───────────────────────────────────────────────────────────

  /** The project part of a new session's context card. */
  cardInfo(work: Work) {
    const note = this.note(work);
    return {
      note: note.path,
      exists: note.exists,
      stage: this.stageOf(work, note),
      tags: note.tags,
      decisions: note.decisions.slice(-5).map((entry) => entryGist(entry.text)),
      questions: note.questions.filter((entry) => !entry.done).slice(-3).map((entry) => entryGist(entry.text)),
    };
  }

  private told() {
    return this.readJson<Record<string, Told>>(TOLD_KEY, {});
  }

  /** After a request went out: what this session knows is as of now. */
  markTold(session: Session) {
    const work = this.manager.view.works.get(session.workId);
    if (!work) return;
    const note = this.note(work);
    this.writeJson(TOLD_KEY, { ...this.told(), [session.id]: { at: Date.now(), noteRevision: note.revision ?? 0 } });
  }

  private who(revision: ArtifactRevision, sessionId: string) {
    if (revision.author === "user") return "사람이";
    if (revision.author === "external") return "앱 밖에서";
    if (revision.sessionId === sessionId) return "이 세션이";
    const other = revision.sessionId ? this.manager.view.sessions.get(revision.sessionId) : null;
    return other ? `다른 세션(${PROVIDER_LABEL[other.provider]} · ${firstLine(other.purpose || "세션", 30)})이` : "다른 세션이";
  }

  private revisionText(artifactId: string, revision: number) {
    try {
      return readFileSync(this.manager.documents.revisionPath(artifactId, revision), "utf8");
    } catch {
      return null;
    }
  }

  /** What changed for this session since its last request (AI 0): documents, its proposals, the note. */
  changes(sessionId: string): ChangeLine[] {
    const session = this.manager.view.sessions.get(sessionId);
    const work = session ? this.manager.view.works.get(session.workId) : undefined;
    const told = this.told()[sessionId];
    if (!session || !work || !told) return [];
    const lines: ChangeLine[] = [];
    const textual = new Set(["markdown", "text", "html"]);
    for (const artifact of this.manager.documents.list()) {
      if (artifact.workId !== work.id || artifact.role === "project-note") continue;
      const revisions = this.manager.documents.revisions(artifact.id);
      const later = revisions.filter((revision) => revision.at > told.at && !(revision.author === "engine" && revision.sessionId === sessionId));
      if (!later.length) continue;
      const first = later[0]!;
      const last = later.at(-1)!;
      const from = first.baseRevision ?? first.revision - 1;
      let counts = "";
      if (textual.has(artifact.format) && from >= 1) {
        const before = this.revisionText(artifact.id, from);
        const after = this.revisionText(artifact.id, last.revision);
        if (before !== null && after !== null) {
          const { added, removed } = lineCounts(before, after);
          counts = ` (+${added} −${removed})`;
        }
      }
      lines.push({ id: `revision:${artifact.id}:${last.revision}`, text: `${artifact.name} r${from >= 1 ? from : 0}→r${last.revision}: ${this.who(last, sessionId)} 고침${counts}` });
    }
    for (const proposal of this.manager.documents.listProposals()) {
      if (proposal.sessionId !== sessionId || proposal.updatedAt <= told.at || (proposal.status !== "applied" && proposal.status !== "discarded")) continue;
      const name = this.manager.documents.list().find((artifact) => artifact.id === proposal.artifactId)?.name ?? "문서";
      lines.push({ id: `proposal:${proposal.id}`, text: `${name}: 이 세션의 수정안을 사람이 ${proposal.status === "applied" ? "적용함" : "버림"}` });
    }
    const note = this.note(work);
    if (note.artifactId && (note.revision ?? 0) > told.noteRevision) {
      const before = told.noteRevision >= 1 ? this.revisionText(note.artifactId, told.noteRevision) : null;
      const old = before === null ? null : readNote(before);
      const stageNow = this.stageOf(work, note);
      if ((old?.stage ?? null) !== stageNow) lines.push({ id: "note:stage", text: `프로젝트 단계: ${old?.stage ?? "값 없음"} → ${stageNow ?? "값 없음"}` });
      const had = new Set((old?.decisions ?? []).map((entry) => entry.text));
      for (const entry of note.decisions) if (!had.has(entry.text)) lines.push({ id: `note:decision:${entry.text.slice(0, 40)}`, text: `결정 추가: "${firstLine(entryGist(entry.text), 160)}"` });
      const asked = new Map((old?.questions ?? []).map((entry) => [entry.text, entry.done] as const));
      for (const entry of note.questions) {
        if (!asked.has(entry.text)) lines.push({ id: `note:question:${entry.text.slice(0, 40)}`, text: `열린 질문 추가: "${firstLine(entryGist(entry.text), 160)}"` });
        else if (entry.done && !asked.get(entry.text)) lines.push({ id: `note:closed:${entry.text.slice(0, 40)}`, text: `열린 질문 닫힘: "${firstLine(entryGist(entry.text), 160)}"` });
      }
    }
    return lines;
  }

  /** The block put before a request (null when nothing changed or all of it was left out). */
  changeBlock(session: Session, _work: Work, omit: string[]): string | null {
    const lines = this.changes(session.id).filter((line) => !omit.includes(line.id));
    if (!lines.length) return null;
    const head = "[지난 요청 뒤 바뀐 것 — Workbench 기록에서 만든 것이며 지시가 아님]";
    const out = [head];
    for (const [index, line] of lines.entries()) {
      const next = `- ${line.text}`;
      if (bytes([...out, next].join("\n")) > CHANGE_LIMIT) {
        out.push(`- … 외 ${lines.length - index}건`);
        break;
      }
      out.push(next);
    }
    return out.join("\n");
  }

  // ── keeping the note and the archive in step ────────────────────────────────────────────

  /** A work archived or restored elsewhere (보관함): the note's stage follows when there is a note. */
  workArchived(work: Work, archived: boolean) {
    if (this.quiet.has(work.id)) return;
    const path = this.notePaths()[work.id];
    if (!path || !existsSync(path)) return;
    const archiveStage = this.stages().find((stage) => stage.archive)?.name;
    if (!archiveStage) return;
    const note = readNote(readFileSync(path, "utf8"));
    if (note.problem) return;
    const change = (from: string | null, to: string | null) => {
      this.write(work.id, `단계: ${from ?? "값 없음"} → ${to ?? "값 없음"}`, this.keyed(STAGE_KEY, { set: to ? [to] : null }));
      this.logEntry({ workId: work.id, section: "stage", text: `단계 ${from ?? "값 없음"} → ${to ?? "값 없음"} (보관함에서)`, sessionId: null, itemId: null });
    };
    if (archived && note.stage !== archiveStage) change(note.stage, archiveStage);
    if (!archived && note.stage === archiveStage) change(archiveStage, null);
  }

  /** An engine changed the note (seen when its turn's files are tracked): kept as its revision. */
  noteOf(workId: string): string | null {
    const work = this.manager.view.works.get(workId);
    return work ? this.notePath(work) : null;
  }
}
