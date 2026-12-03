import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import {
  WEEKLY_ANSWER_LIMIT, WEEKLY_DIKM_TEMPLATE_FILE, WEEKLY_LAPSE_DAYS, WEEKLY_TEMPLATE_DEFAULT, WEEKLY_TEMPLATE_FILE, WEEKLY_TEMPLATE_LEGACY,
  type Artifact, type PersonCard, type PersonLedger, type ProposalRevision, type RunResults, type Sheet, type SheetMade, type SheetScope, type Talk,
  type WeeklyAnswer, type WeeklyFormat, type WeeklyPage, type WeeklySettings, type WeeklyTemplate, type WeeklyView, type WorkbenchEvent, type Work, type WorkflowRun,
} from "@workbench/contracts";
import { writeAtomic } from "../atomic-write.ts";
import { HttpError } from "../errors.ts";
import type { SaidFirst } from "./attention.ts";
import { planKey } from "./ledger-count.ts";
import { handoverSheet, keptWeeklyNote, showcaseSheet, weeklySheet, withWeeklyAnswers, type RunRecords } from "./sheet-build.ts";
import type { SheetStore } from "./sheet-store.ts";
import { isoDay, parseTemplate } from "./sheet-text.ts";
import type { BotStore } from "./store.ts";

// The three pages made by rule, in the gateway (0.5.8 unit 55c). It gathers the records (runs, journal, approved plans,
// the one list of cards, the ledger, the results, the talks, the attention number's record) and hands them to the pure
// builders (sheet-build.ts). It never sends a request to an engine and never calls a model.
//
//  - 넘겨주는 글 / 보여 줄 한 장: made on demand (one key), saved as a document of the project — the same file again
//    while it is still the bytes Workbench wrote (the document registry keeps every earlier revision), a new name when
//    someone changed the file. Never written anywhere else.
//  - 주간 돌아보기: off by default (`sheets.weekly`); when on, the minute's look makes ONE page for the week once its slot
//    (the person's day and hour, the PC's local time) has passed — never for a week before it was turned on, never twice
//    for one week (unique week key) — offers it as one invitation (home row on the PC; on the messengers only when the
//    attention number admits `weekly_page`), and lets it lapse after WEEKLY_LAPSE_DAYS unless the person keeps it
//    (남기기: the vault's inbox folder if a vault is connected and has one, else Workbench's own folder — nothing else in
//    the vault is touched). A lapsed page's text is dropped.

const DAY = 86_400_000;
const TICK_MS = 60_000;
const OPEN_PROPOSAL = new Set(["draft", "offered", "interviewing"]);
const FOLDER = { handover: "넘겨주는 글", showcase: "보여 줄 한 장" } as const;

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const inside = (path: string, root: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
/** A file name from a title: no path or reserved characters, bounded. */
export const safeName = (text: string, fallback = "일감") => {
  const name = String(text ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f/\\:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 80).trim();
  return name || fallback;
};
/** A repeated plan's short key (the ledger's planKey, hashed: the screen passes it back). */
export const planId = (run: WorkflowRun) => sha(planKey(run)).slice(0, 12);

/** The last moment of the person's slot at or before `at` (local time). */
export function lastSlot(at: number, settings: Pick<WeeklySettings, "day" | "hour">): number {
  const date = new Date(at);
  date.setHours(settings.hour, 0, 0, 0);
  date.setDate(date.getDate() - ((date.getDay() - settings.day + 7) % 7));
  if (date.getTime() > at) date.setDate(date.getDate() - 7);
  return date.getTime();
}
/** The slot after `at`. */
export function nextSlot(at: number, settings: Pick<WeeklySettings, "day" | "hour">): number {
  const date = new Date(lastSlot(at, settings));
  date.setDate(date.getDate() + 7);
  return date.getTime();
}
const weekBefore = (slot: number) => { const date = new Date(slot); date.setDate(date.getDate() - 7); return date.getTime(); };

export type SheetDeps = {
  store: SheetStore;
  bots: Pick<BotStore, "record" | "revisions" | "list" | "current"> & { runs: Pick<BotStore["runs"], "run" | "runs" | "runJournal"> };
  works: () => ReadonlyMap<string, Work>;
  ledger: (runId: string) => PersonLedger | null;
  results: (runId: string) => RunResults | null;
  /** The open cards of the one list. */
  cards: () => Promise<readonly PersonCard[]>;
  documents: { list(): Artifact[]; track(workId: string, cwd: string, path: string, author: "user", sessionId: null, note: string | null): unknown };
  talks: () => Talk[];
  attention: SaidFirst & { daily(): number };
  dataDir: string;
  vaultRoot: () => string | null;
  scrub: (text: string) => string;
  publish: (event: WorkbenchEvent) => void;
  now?: () => number;
};

export class SheetService {
  private readonly deps: SheetDeps;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  /** Told when a weekly page was made (offered), kept or lapsed (the messenger module listens). */
  onWeekly: ((page: WeeklyPage) => void) | null = null;

  constructor(deps: SheetDeps) { this.deps = deps; }

  now() { return this.deps.now?.() ?? Date.now(); }
  private get store() { return this.deps.store; }
  private changed(workId: string | null, runId: string | null = null) {
    this.deps.publish({ type: "bots.changed", proposalId: null, workId, runId, sheets: true });
  }

  // ── records ──────────────────────────────────────────────────────────────────────────────────

  private approved(run: WorkflowRun): { revision: ProposalRevision | null; number: number | null } {
    if (!run.proposalId) return { revision: null, number: null };
    const revisions = this.deps.bots.revisions(run.proposalId);
    const index = revisions.findIndex((revision) => revision.hash === run.revisionHash);
    return index < 0 ? { revision: null, number: null } : { revision: revisions[index]!, number: index + 1 };
  }

  private records(run: WorkflowRun, cards: readonly PersonCard[]): RunRecords {
    const { revision, number } = this.approved(run);
    const safe = <T>(read: () => T | null): T | null => { try { return read(); } catch { return null; } };
    return {
      run, workTitle: this.deps.works().get(run.workId)?.title ?? "", journal: this.deps.bots.runs.runJournal(run.id),
      revision, revisionNumber: number, proposalId: run.proposalId,
      ledger: safe(() => this.deps.ledger(run.id)), results: safe(() => this.deps.results(run.id)),
      cards: cards.filter((card) => card.subject.runId === run.id),
    };
  }

  private run(id: string): WorkflowRun {
    const run = this.deps.bots.runs.run(id);
    if (!run) throw new HttpError(404, "run_missing", "일감을 찾지 못했습니다.");
    return run;
  }
  private work(id: string): Work {
    const work = this.deps.works().get(id);
    if (!work) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
    return work;
  }
  private runsOf(workId: string) { return [...this.deps.bots.runs.runs(workId)].sort((a, b) => b.createdAt - a.createdAt); }

  // ── 넘겨주는 글 · 보여 줄 한 장 ─────────────────────────────────────────────────────────────────

  async handoverOfRun(runId: string): Promise<SheetMade> {
    const run = this.run(runId), cards = await this.deps.cards();
    const sheet = handoverSheet({ scope: { kind: "run", workId: run.workId, runId }, workTitle: this.deps.works().get(run.workId)?.title ?? "", runs: [this.records(run, cards)], now: this.now() });
    return this.save(sheet, run.workId, `run:${run.id}`, "handover", safeName(run.title), `일감 「${run.title}」`);
  }

  async handoverOfWork(workId: string): Promise<SheetMade> {
    const work = this.work(workId), cards = await this.deps.cards();
    const sheet = handoverSheet({ scope: { kind: "work", workId }, workTitle: work.title, runs: this.runsOf(workId).map((run) => this.records(run, cards)), now: this.now() });
    return this.save(sheet, workId, `work:${workId}`, "handover", "프로젝트 전체", `프로젝트 「${work.title}」`);
  }

  async showcaseOfRun(runId: string): Promise<SheetMade> {
    const run = this.run(runId), cards = await this.deps.cards();
    const sheet = showcaseSheet({ scope: { kind: "run", workId: run.workId, runId }, runs: [this.records(run, cards)], now: this.now() });
    return this.save(sheet, run.workId, `run:${run.id}`, "showcase", safeName(run.title), `일감 「${run.title}」`);
  }

  /** One repeated plan of the project (its runs grouped by the ledger's planKey); default: the plan of its latest run. */
  async showcaseOfPlan(workId: string, plan: string | null): Promise<SheetMade> {
    this.work(workId);
    const runs = this.runsOf(workId);
    if (!runs.length) throw new HttpError(409, "no_runs", "이 프로젝트에는 아직 일감이 없습니다.");
    const key = plan ?? planId(runs[0]!);
    const group = runs.filter((run) => planId(run) === key);
    if (!group.length) throw new HttpError(404, "plan_missing", "그 계획의 일감을 찾지 못했습니다.");
    const cards = await this.deps.cards();
    const scope: SheetScope = { kind: "plan", workId, planKey: key, runIds: group.map((run) => run.id) };
    const sheet = showcaseSheet({ scope, runs: group.map((run) => this.records(run, cards)), now: this.now() });
    return this.save(sheet, workId, `plan:${workId}:${key}`, "showcase", `${safeName(group[0]!.title)} (되풀이)`, `되풀이하는 일 「${group[0]!.title}」`);
  }

  /**
   * The page as a document of the project: `<project>/<folder>/<name>.md`. Made again → the same file while it is still
   * the bytes written last (a new revision of the same document; the registry keeps the earlier ones), else a free name.
   */
  private save(sheet: Sheet, workId: string, scope: string, kind: "handover" | "showcase", name: string, about: string): SheetMade {
    const work = this.deps.works().get(workId);
    if (!work?.cwd || !existsSync(work.cwd)) return { sheet, document: null, problem: "프로젝트 폴더를 찾지 못해 문서로 남기지 못했습니다. 화면의 글은 그대로입니다." };
    const dir = join(work.cwd, FOLDER[kind]);
    try {
      mkdirSync(dir, { recursive: true });
      const before = this.store.document(kind, scope);
      let path: string | null = null;
      if (before && inside(before.path, work.cwd) && existsSync(before.path)) {
        try { if (sha(readFileSync(before.path)) === before.sha256) path = before.path; } catch { /* unreadable: a new name */ }
      }
      if (!path) {
        for (let index = 1; index < 100 && !path; index += 1) {
          const candidate = join(dir, index === 1 ? `${name}.md` : `${name} (${index}).md`);
          if (!existsSync(candidate)) path = candidate;
        }
      }
      if (!path) return { sheet, document: null, problem: "같은 이름의 문서가 너무 많아 남기지 못했습니다." };
      writeAtomic(path, sheet.markdown);
      this.deps.documents.track(workId, work.cwd, path, "user", null, `Workbench가 기록에서 규칙으로 만든 ${kind === "handover" ? "넘겨주는 글" : "보여 줄 한 장"} · ${about}`);
      const artifact = this.deps.documents.list().find((entry) => entry.workId === workId && entry.path === path && !entry.removed) ?? null;
      this.store.putDocument({ kind, scope, path, artifactId: artifact?.id ?? null, revision: artifact?.revision ?? null, sha256: sha(sheet.markdown), at: sheet.madeAt });
      this.changed(workId, sheet.scope.kind === "run" ? sheet.scope.runId : null);
      return { sheet, document: { path, name: artifact?.name ?? path.split(/[\\/]/).at(-1)!, artifactId: artifact?.id ?? null, revision: artifact?.revision ?? null }, problem: null };
    } catch (error) {
      return { sheet, document: null, problem: `문서로 남기지 못했습니다: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /** The file of the latest 넘겨주는 글 of a run (the messenger sends it), made now. */
  async handoverFile(runId: string): Promise<{ path: string; name: string; title: string } | null> {
    const made = await this.handoverOfRun(runId);
    if (made.document) return { path: made.document.path, name: made.document.name, title: made.sheet.title };
    // No project folder: a copy in the gateway's own place (sent, never put anywhere else).
    const dir = join(this.deps.dataDir, "sheets", "files");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${safeName(this.run(runId).title)}-넘겨주는 글.md`);
    writeAtomic(path, made.sheet.markdown);
    return { path, name: `넘겨주는 글 — ${safeName(this.run(runId).title)}.md`, title: made.sheet.title };
  }

  // ── 주간 돌아보기 ──────────────────────────────────────────────────────────────────────────────

  private activeFormat(): WeeklyFormat {
    return this.store.templateFormat() ?? (existsSync(this.templatePath("legacy")) ? "legacy" : "dikm");
  }

  templatePath(format: WeeklyFormat = this.activeFormat()) {
    return join(this.deps.dataDir, "sheets", format === "legacy" ? WEEKLY_TEMPLATE_FILE : WEEKLY_DIKM_TEMPLATE_FILE);
  }

  template(): WeeklyTemplate {
    const format = this.activeFormat();
    const path = this.templatePath(format);
    const own = existsSync(path);
    let text = format === "legacy" ? WEEKLY_TEMPLATE_LEGACY : WEEKLY_TEMPLATE_DEFAULT;
    if (own) { try { text = readFileSync(path, "utf8"); } catch { text = ""; } }
    return { text, path, own, format, ...parseTemplate(text, format) };
  }

  selectTemplate(format: unknown): WeeklyTemplate {
    if (format !== "legacy" && format !== "dikm") throw new HttpError(400, "template_format", "주간 양식의 판을 확인해 주세요.");
    this.store.setTemplateFormat(format);
    this.changed(null);
    return this.template();
  }

  writeTemplate(text: unknown, expectedFormat?: unknown): WeeklyTemplate {
    if (typeof text !== "string" || text.length > 20_000) throw new HttpError(400, "template_text", "양식은 20,000자까지의 글입니다.");
    const format = this.activeFormat();
    if (expectedFormat !== undefined && expectedFormat !== format) throw new HttpError(409, "template_changed", "사용 중인 양식이 바뀌었습니다. 현재 양식을 다시 열어 주세요.");
    mkdirSync(join(this.deps.dataDir, "sheets"), { recursive: true });
    writeAtomic(this.templatePath(format), text);
    this.changed(null);
    return this.template();
  }

  settings(): WeeklySettings { return this.store.settings(); }

  setSettings(input: Record<string, unknown>): WeeklyView {
    const before = this.store.settings();
    const next: WeeklySettings = { ...before };
    if (input.on !== undefined) {
      if (typeof input.on !== "boolean") throw new HttpError(400, "weekly_on", "켜기(true) 또는 끄기(false)입니다.");
      next.on = input.on;
      if (input.on && !before.on) next.since = this.now();
    }
    if (input.day !== undefined) {
      if (typeof input.day !== "number" || !Number.isInteger(input.day) || input.day < 0 || input.day > 6) throw new HttpError(400, "weekly_day", "요일은 0(일요일)부터 6(토요일)까지입니다.");
      next.day = input.day;
    }
    if (input.hour !== undefined) {
      if (typeof input.hour !== "number" || !Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23) throw new HttpError(400, "weekly_hour", "시각은 0시부터 23시까지입니다.");
      next.hour = input.hour;
    }
    this.store.setSettings(next);
    // Turned off: the invitation still waiting goes now (nothing of it stays).
    if (before.on && !next.on) for (const page of this.store.live()) if (page.state === "offered") this.lapse(page);
    this.changed(null);
    return this.view();
  }

  view(): WeeklyView {
    const settings = this.store.settings();
    const now = this.now();
    return { settings, pages: this.store.pages(), archive: this.store.archive(), template: this.template(), next: settings.on ? this.firstSlotFrom(now, settings) : null };
  }

  /** The invitations still offered (the PC home's rows). */
  live(): WeeklyPage[] { const now = this.now(); return this.store.live().filter((page) => page.lapseAt > now); }

  private firstSlotFrom(now: number, settings: WeeklySettings): number {
    const last = lastSlot(now, settings);
    const week = isoDay(last);
    if (settings.since !== null && last >= settings.since && !this.store.pageOfWeek(week)) return last;
    return nextSlot(now, settings);
  }

  /** The minute's look: lapse what is due; make this week's page once its slot has passed (when on). */
  tick(): Promise<void> {
    if (this.ticking) return this.ticking;
    this.ticking = this.tickNow().finally(() => { this.ticking = null; });
    return this.ticking;
  }

  private async tickNow() {
    const now = this.now();
    for (const page of this.store.due(now)) this.lapse(page);
    const settings = this.store.settings();
    if (!settings.on) return;
    const slot = lastSlot(now, settings);
    if (settings.since === null || slot < settings.since) return;
    const week = isoDay(slot);
    if (this.store.pageOfWeek(week)) return;
    await this.makeWeekly(weekBefore(slot), slot, week);
  }

  /**
   * scripts/sheets-check.ts only (WORKBENCH_SHEETS_RIG=1; the route answers 404 otherwise): the week ending at `until`
   * (default now) made at once instead of waiting for the person's slot. The same rules after that: once per week key,
   * under the attention number, lapsing.
   */
  rigMake(until?: number): Promise<WeeklyPage | null> {
    const end = typeof until === "number" && Number.isFinite(until) ? until : this.now();
    return this.makeWeekly(weekBefore(end), end, isoDay(end));
  }
  rig = false;

  private async makeWeekly(from: number, until: number, week: string): Promise<WeeklyPage | null> {
    const now = this.now();
    const sheet = await this.weeklySheet(from, until);
    const page: WeeklyPage = { id: randomUUID(), week, from, until, state: "offered", madeAt: now, lapseAt: now + WEEKLY_LAPSE_DAYS * DAY, openedAt: null, kept: null, messenger: false, sheet };
    if (!this.store.addPage(page)) return null;
    // ONE invitation: always on the PC home; on the messengers only when the attention number admits it (rule 14).
    const admitted = this.deps.attention.admit("weekly_page", now, page.id);
    if (admitted) this.store.setMessenger(page.id);
    const made = this.store.page(page.id)!;
    const shown = made;
    this.changed(null);
    try { this.onWeekly?.(shown); } catch { /* the messenger's trouble never undoes the page */ }
    return shown;
  }

  /** The page made from the records of [from, until) (also used by the tests and the rig through `weekly` routes). */
  async weeklySheet(from: number, until: number): Promise<Sheet> {
    const template = this.template();
    const cards = await this.deps.cards();
    const runs = this.deps.bots.runs.runs(null).filter((run) => run.createdAt < until).map((run) => this.records(run, cards));
    const results = new Set(runs.flatMap((entry) => entry.run.steps.flatMap((step) => step.outputs.map((output) => output.artifactId)).filter((id): id is string => Boolean(id))));
    const documents = new Map(this.deps.documents.list().map((artifact) => [artifact.id, artifact]));
    const opened = this.store.openedBetween(from, until).filter((row) => results.has(row.artifactId)).flatMap((row) => {
      const artifact = documents.get(row.artifactId);
      return artifact ? [{ ...row, name: artifact.name, workId: artifact.workId, path: artifact.path }] : [];
    });
    const proposals = this.deps.bots.list(null);
    const shortened = proposals.filter((record) => record.entrance === "shorten" && record.approvedAt !== null && record.approvedAt >= from && record.approvedAt < until && record.approvedHash).flatMap((record) => {
      const revisions = this.deps.bots.revisions(record.id);
      const index = revisions.findIndex((revision) => revision.hash === record.approvedHash);
      return index < 0 ? [] : [{ proposalId: record.id, workId: record.workId ?? null, approvedAt: record.approvedAt!, revision: revisions[index]!, number: index + 1, title: revisions[index]!.title }];
    });
    const openQuestions = proposals.filter((record) => OPEN_PROPOSAL.has(record.state)).flatMap((record) => {
      const current = this.deps.bots.current(record.id);
      return current ? current.revision.openQuestions.filter((question) => !question.answer).map((question) => ({ proposalId: record.id, title: current.revision.title, question })) : [];
    });
    return weeklySheet({
      from, until, now: this.now(), format: template.format, custom: template.own && !template.problem, questions: template.questions, inner: template.inner, templateProblem: template.problem,
      runs, opened, handed: this.store.handedBetween(from, until), talks: this.deps.talks(), shortened, openQuestions, cards,
      said: this.store.saidBetween(from, until), daily: this.deps.attention.daily(),
    });
  }

  private lapse(page: WeeklyPage) {
    if (!this.store.setLapsed(page.id)) return;
    const after = this.store.page(page.id);
    this.changed(null);
    if (after) try { this.onWeekly?.(after); } catch { /* ignore */ }
  }

  private livePage(id: string): WeeklyPage {
    const page = this.store.page(id);
    if (!page) throw new HttpError(404, "weekly_missing", "주간 돌아보기를 찾지 못했습니다.");
    if (page.state !== "kept" && (page.state === "lapsed" || page.lapseAt <= this.now())) throw new HttpError(409, "weekly_lapsed", "기한이 지나 사라진 한 장입니다. 남은 것은 없습니다.");
    return page;
  }

  archived(id: string): WeeklyPage {
    const page = this.store.page(id);
    if (!page || page.state !== "kept") throw new HttpError(404, "weekly_missing", "보관한 주간지를 찾지 못했습니다.");
    return page;
  }

  open(id: string): WeeklyPage {
    const page = this.livePage(id);
    this.store.setOpened(page.id, this.now());
    this.changed(null);
    return this.store.page(id)!;
  }

  /** 남기기: a NEW note (create-only) in the vault's inbox folder, else Workbench's own folder. Nothing else is written. */
  keep(id: string, input?: unknown): WeeklyPage {
    const page = this.livePage(id);
    const answers = readWeeklyAnswers(page.sheet, input);
    if (page.state === "kept" && page.kept) {
      if (answers.length && JSON.stringify(answers) !== JSON.stringify(page.sheet.reflection?.answers)) {
        throw new HttpError(409, "weekly_kept", "다른 자리에서 이미 남긴 주간지입니다. 작성한 응답을 복사해 보관한 노트에 덧붙일 수 있습니다.");
      }
      return page;
    }
    const sheet = withWeeklyAnswers(page.sheet, id, answers);
    const place = this.keepPlace();
    mkdirSync(place.dir, { recursive: true });
    const at = this.now();
    const text = keptWeeklyNote(sheet, at, this.deps.scrub);
    const path = createOnly(place.dir, `주간 돌아보기 ${page.week}.md`, text);
    this.store.setKept(page.id, path, place.where, sheet);
    const after = this.store.page(id)!;
    this.changed(null);
    try { this.onWeekly?.(after); } catch { /* ignore */ }
    return after;
  }

  /** The vault's inbox folder (a top-level folder named like an inbox, never through a link) — the talk unit's rule. */
  keepPlace(): { dir: string; where: "vault" | "workbench" } {
    const root = this.deps.vaultRoot();
    if (root && existsSync(root)) {
      try {
        const realRoot = realpathSync(root);
        const inbox = readdirSync(realRoot, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
          .map((entry) => entry.name)
          .filter((name) => /inbox|받은\s*편지함|인박스/i.test(name))
          .sort((a, b) => a.localeCompare(b, "ko"))[0];
        if (inbox) {
          const dir = join(realRoot, inbox);
          if (!lstatSync(dir).isSymbolicLink() && inside(realpathSync(dir), realRoot)) return { dir, where: "vault" };
        }
      } catch { /* the vault cannot be read now */ }
    }
    return { dir: join(this.deps.dataDir, "sheets", "주간 돌아보기"), where: "workbench" };
  }

  start(tickMs = TICK_MS) {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, tickMs);
    this.timer.unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

function readWeeklyAnswers(sheet: Sheet, input: unknown): WeeklyAnswer[] {
  if (input === undefined) return [];
  const prompts = sheet.reflection?.questions ?? [];
  const invalid = () => new HttpError(400, "weekly_answers", "이 주간지에 표시된 질문과 근거를 선택해 주세요.");
  if (!Array.isArray(input) || input.length > prompts.length) throw invalid();
  const answers: WeeklyAnswer[] = [];
  for (const value of input) {
    if (!value || !Number.isInteger(value.prompt) || !prompts[value.prompt] || answers.some((answer) => answer.prompt === value.prompt)) throw invalid();
    if (typeof value.text !== "string" || !value.text.trim() || value.text.length > WEEKLY_ANSWER_LIMIT) {
      throw new HttpError(400, "weekly_text", `응답은 질문마다 ${WEEKLY_ANSWER_LIMIT}자까지 쓸 수 있습니다. 건너뛸 칸은 비워 주세요.`);
    }
    const { prompt, text, evidenceLine } = value;
    if (evidenceLine !== undefined && !sheet.lines.some((line) => line.line === evidenceLine && line.line < prompts[0]!.headingLine && line.sources.length)) throw invalid();
    answers.push({ prompt, text: text.replace(/\r\n?/g, "\n"), ...(evidenceLine !== undefined ? { evidenceLine } : {}) });
  }
  return answers.sort((a, b) => a.prompt - b.prompt);
}

/** Write a new file; never an existing one (O_EXCL), a number added when the name is taken. */
function createOnly(dir: string, name: string, text: string): string {
  const stem = name.replace(/\.md$/, "");
  for (let index = 1; index < 100; index += 1) {
    const path = join(dir, index === 1 ? name : `${stem} (${index}).md`);
    let fd: number;
    try { fd = openSync(path, "wx", 0o644); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw new HttpError(500, "keep_write", `노트를 쓰지 못했습니다: ${(error as Error).message}`); }
    try { writeSync(fd, text); } finally { closeSync(fd); }
    return path;
  }
  throw new HttpError(409, "keep_write", "같은 이름의 노트가 너무 많아 쓰지 않았습니다.");
}
