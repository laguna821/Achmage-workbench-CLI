import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, writeSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import {
  ASK_ENGINE_WHY_LABEL, ASK_READ_ONLY,
  type Ask, type AskAbout, type AskEngineWhy, type AskKeptNote, type AskList, type AskView, type Case, type CreateSessionRequest, type Expert, type GrantSubject,
  type HandReason, type JournalEntry, type Mission, type MissionRun, type PersonLedger, type ProjectProposal, type Provider, type RunResults, type RunSettings,
  type Session, type TranscriptItem, type WorkbenchEvent, type Work, type WorkflowRun,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { localDay } from "./attention.ts";
import { caseMaterial, expertMaterial, runMaterial, type AskMaterial } from "./ask-material.ts";
import { indexPlaces, readAnswer } from "./ask-places.ts";
import type { AskStore } from "./ask-store.ts";
import { askInstructions } from "./ask-text.ts";
import { quoteVerbatim } from "./talk-text.ts";
import { inertQuote } from "./text-guard.ts";
import { threadFileName } from "./talk-rules.ts";

// 이 일에 대해 묻기 (0.5.8 unit 54b, plan A3 · A4). The gateway never calls a model: it opens a conversation kept with the
// thing (a run's project, or the expert's place), binds it to the ready-made READ-ONLY grant, marks every request of it
// as unattended at the broker (so anything outside reading is refused — never a card the person must answer), and hands
// each request the answering instructions and the thing's record as framed material, assembled by rule at that moment.
//
// Asking changes nothing in the run: no state, no card, no journal entry, no ledger step. The ledger counts from the
// journal, the cards and the TEAM's grant record (ledger-count.ts); an ask conversation is none of those (its own
// read-only grant, its own table), so the ledger cannot see it — tested by comparing the run, its ledger and the cards
// byte for byte before and after an ask (ask.test.ts).

/** One grant per place for every ask there: the ready-made read-only rules (READ_ONLY_DRAFT, hash read-only:v1). */
export const ASK_SUBJECT = "ask";

export type AskDeps = {
  store: AskStore;
  runs: { run(id: string): WorkflowRun; entries(workId: string): JournalEntry[]; reasons(runId: string): HandReason[] };
  proposal: (id: string) => ProjectProposal | null;
  ledger: (runId: string) => PersonLedger | null;
  results: (runId: string) => RunResults | null;
  cases: (id: string) => Case | null;
  experts: {
    get(id: string): Expert | null;
    role(id: string): { text: string; revision: number; path: string } | null;
    folder(expert: Expert): string;
    /** The expert's own engine (its role profile). */
    provider(expert: Expert): Provider;
    missions(expertId: string): { mission: Mission; runs: MissionRun[] }[];
    /** The 줄거리 files of its talks. */
    threads(expert: Expert): { name: string; path: string; text: string }[];
  };
  works: () => ReadonlyMap<string, Work>;
  sessions: () => ReadonlyMap<string, Session>;
  items: (sessionId: string) => TranscriptItem[];
  createSession: (workId: string, request: CreateSessionRequest, activate: boolean) => Session;
  markAsk: (sessionId: string, askId: string) => Session;
  /** Binds the conversation to the read-only grant of that place; false when it could not. */
  bindGrant: (sessionId: string, subject: GrantSubject, workId: string) => boolean;
  /** The broker: nobody answers cards for this request (anything outside reading is refused). */
  unattended: (requestId: string) => void;
  /** The person's default engine. */
  defaultProvider: () => Provider;
  /** A project file's text now (a hand-over document), relative to the project folder. */
  readProjectFile: (workId: string, path: string) => string | null;
  artifactOf?: (workId: string, path: string) => string | null;
  vaultRoot: () => string | null;
  dataDir: string;
  publish: (event: WorkbenchEvent) => void;
  scrub: (text: string) => string;
  now?: () => number;
  dayOf?: (at: number) => string;
};

const inside = (path: string, root: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };

export class AskService {
  private readonly deps: AskDeps;
  constructor(deps: AskDeps) { this.deps = deps; }

  private now() { return this.deps.now?.() ?? Date.now(); }
  private get store() { return this.deps.store; }

  // ── what an ask is about ───────────────────────────────────────────────────────────────────

  /** The thing, read now: its title, where the conversation lives, which engine answers and why, the grant's subject. */
  private thing(about: AskAbout): { title: string; workId: string; provider: Provider; why: AskEngineWhy; subject: GrantSubject } {
    if (about.kind === "run") {
      let run: WorkflowRun;
      try { run = this.deps.runs.run(about.runId); } catch { throw new HttpError(404, "run_missing", "일감을 찾지 못했습니다."); }
      // The run's creator conversation's engine when it exists (it wrote the plan); else the person's default.
      const proposal = run.proposalId ? this.deps.proposal(run.proposalId) : null;
      const creator = proposal?.creatorSessionId ? this.deps.sessions().get(proposal.creatorSessionId) ?? null : null;
      return { title: run.title, workId: run.workId, provider: creator?.provider ?? this.deps.defaultProvider(), why: creator ? "creator" : "default", subject: { teamId: ASK_SUBJECT } };
    }
    if (about.kind === "case") {
      const entry = this.deps.cases(about.caseId);
      if (!entry) throw new HttpError(404, "case_missing", "사안을 찾지 못했습니다.");
      // The conversation goes to the place of the expert who found it last (the case lives there).
      const finder = [...entry.discoveries].sort((a, b) => b.at - a.at).map((found) => this.deps.experts.get(found.expertId)).find((expert): expert is Expert => Boolean(expert)) ?? null;
      if (!finder) throw new HttpError(409, "case_expert", "이 사안을 찾은 전문가를 찾지 못해 물을 자리가 없습니다.");
      return { title: entry.title, workId: finder.homeWorkId, provider: this.deps.experts.provider(finder), why: "expert", subject: { expertId: finder.id, missionId: ASK_SUBJECT } };
    }
    const expert = this.deps.experts.get(about.expertId);
    if (!expert) throw new HttpError(404, "expert_missing", "전문가를 찾지 못했습니다.");
    return { title: expert.name, workId: expert.homeWorkId, provider: this.deps.experts.provider(expert), why: "expert", subject: { expertId: expert.id, missionId: ASK_SUBJECT } };
  }

  /** A body's `about`, checked (ids only; nothing else is read from it). */
  static aboutOf(value: unknown): AskAbout {
    const about = value as Record<string, unknown> | null;
    const id = (key: string) => typeof about?.[key] === "string" && /^[A-Za-z0-9._:-]{1,120}$/.test(about[key] as string) ? about[key] as string : null;
    if (about?.kind === "run" && id("runId")) return { kind: "run", runId: id("runId")! };
    if (about?.kind === "case" && id("caseId")) return { kind: "case", caseId: id("caseId")! };
    if (about?.kind === "expert" && id("expertId")) return { kind: "expert", expertId: id("expertId")! };
    throw new HttpError(400, "ask_about", "무엇에 대해 묻는지(일감, 사안, 전문가)가 필요합니다.");
  }

  // ── opening, listing ───────────────────────────────────────────────────────────────────────

  /** 「이 일에 대해 묻기」: a new conversation about the thing (kept with it), read-only, nothing sent yet. */
  open(about: AskAbout, via: { kind: "pc" } | { kind: "messenger"; bindingId: string } = { kind: "pc" }): Ask {
    const thing = this.thing(about);
    const id = randomUUID();
    let session = this.deps.createSession(thing.workId, { provider: thing.provider, purpose: `묻기 · ${thing.title}`.slice(0, 80) }, false);
    session = this.deps.markAsk(session.id, id);
    if (!this.deps.bindGrant(session.id, thing.subject, thing.workId)) throw new HttpError(409, "ask_grant", "읽기만 하는 허락 범위를 붙이지 못해 묻는 대화를 열지 않았습니다.");
    const now = this.now();
    const ask: Ask = { id, about, title: thing.title, sessionId: session.id, workId: thing.workId, provider: session.provider, engineWhy: thing.why, openedVia: via.kind, bindingId: via.kind === "messenger" ? via.bindingId : null, kept: [], createdAt: now, updatedAt: now };
    this.store.put(ask);
    this.changed(ask);
    return ask;
  }

  list(about: AskAbout): AskList { return { asks: this.store.of(about) }; }

  get(askId: string): Ask {
    const ask = this.store.get(askId);
    if (!ask) throw new HttpError(404, "ask_missing", "그 묻는 대화를 찾지 못했습니다.");
    return ask;
  }

  ofSession(sessionId: string): Ask | null { return this.store.ofSession(sessionId); }

  /** The messenger: the latest ask of this run that still has its conversation, else a new one (the same conversation wherever asked). */
  forRun(runId: string, bindingId: string): Ask {
    const about: AskAbout = { kind: "run", runId };
    const live = this.store.of(about, 20).find((ask) => { const session = this.deps.sessions().get(ask.sessionId); return session && !session.archivedAt; });
    return live ?? this.open(about, { kind: "messenger", bindingId });
  }

  private changed(ask: Ask) {
    this.deps.publish({ type: "bots.changed", proposalId: null, workId: ask.workId, askId: ask.id, ...(ask.about.kind === "run" ? { runId: ask.about.runId } : ask.about.kind === "case" ? { caseId: ask.about.caseId } : {}) });
  }

  // ── what each request receives ─────────────────────────────────────────────────────────────

  /** The thing's record as material, assembled now by rule. */
  material(ask: Ask): AskMaterial {
    const scrub = this.deps.scrub;
    const about = ask.about;
    if (about.kind === "run") {
      const run = this.deps.runs.run(about.runId);
      const work = this.deps.works().get(run.workId) ?? null;
      const safe = <T>(read: () => T): T | null => { try { return read(); } catch { return null; } };
      return runMaterial({
        run, work: work?.title ?? null, root: work?.cwd ?? null,
        proposal: run.proposalId ? this.deps.proposal(run.proposalId) : null,
        journal: this.deps.runs.entries(run.workId).filter((entry) => entry.runId === run.id),
        ledger: safe(() => this.deps.ledger(run.id)),
        reasons: safe(() => this.deps.runs.reasons(run.id)) ?? [],
        results: safe(() => this.deps.results(run.id)),
        read: (path) => this.deps.readProjectFile(run.workId, path),
        artifactOf: (path) => this.deps.artifactOf?.(run.workId, path) ?? null,
      }, scrub);
    }
    if (about.kind === "case") {
      const entry = this.deps.cases(about.caseId);
      if (!entry) throw new HttpError(404, "case_missing", "사안을 찾지 못했습니다.");
      return caseMaterial({ entry, expertName: (id) => this.deps.experts.get(id)?.name ?? null }, scrub);
    }
    const expert = this.deps.experts.get(about.expertId);
    const role = expert ? this.deps.experts.role(expert.id) : null;
    if (!expert || !role) throw new HttpError(404, "expert_missing", "전문가를 찾지 못했습니다.");
    return expertMaterial({ expert, role, threads: this.deps.experts.threads(expert), missions: this.deps.experts.missions(expert.id) }, scrub);
  }

  /** Wired around the session manager's run settings: an ask's request gets the instructions and the material after the rest. */
  settingsFor(session: Session, base: RunSettings): RunSettings {
    const ask = session.ask ? this.store.get(session.ask.askId) : this.store.ofSession(session.id);
    if (!ask) return base;
    let material: string;
    try { material = this.material(ask).text; } catch (error) { material = `[기록을 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}]`; }
    return { ...base, instructions: [base.instructions, askInstructions(ask.about.kind), material].filter(Boolean).join("\n\n") };
  }

  /** Every request into an ask conversation, from any place (the PC, the phone, the messenger): nobody answers cards for it. */
  admit(session: Session, requestId: string) {
    if (session.ask || this.store.ofSession(session.id)) this.deps.unattended(requestId);
  }

  // ── reading the answers ─────────────────────────────────────────────────────────────────────

  view(askId: string): AskView {
    const ask = this.get(askId);
    let places: AskMaterial["places"] = [];
    try { places = this.material(ask).places; } catch { places = []; }
    const index = indexPlaces(places);
    const answers = [];
    let question: string | null = null;
    for (const item of this.deps.items(ask.sessionId)) {
      if (item.kind === "user") question = item.text;
      else if (item.kind === "assistant" && !item.streaming && item.text.trim()) { answers.push(readAnswer({ itemId: item.id, at: item.at, question, text: item.text }, index)); question = null; }
    }
    return { ask, answers, places: places.length, readOnly: ASK_READ_ONLY, engine: ASK_ENGINE_WHY_LABEL[ask.engineWhy] };
  }

  /** The person's own questions (never an engine's text, a relayed or scheduled one). */
  mine(ask: Ask): string[] {
    return this.deps.items(ask.sessionId)
      .filter((item): item is Extract<TranscriptItem, { kind: "user" }> => item.kind === "user")
      .filter((item) => !item.from && !item.peer && !item.link && !item.scheduled && !item.undelivered)
      .filter((item) => !item.actor || item.actor.kind === "person" || item.actor.kind === "messenger")
      .map((item) => item.text).filter((text) => text.trim().length > 0);
  }

  // ── 내 말 남기기 (the way a talk keeps one) ──────────────────────────────────────────────────

  /** Where a kept note goes: the vault's inbox folder when one exists (as talks do), else the expert's or Workbench's folder. */
  private keepPlace(ask: Ask): { dir: string; where: AskKeptNote["where"] } {
    const root = this.deps.vaultRoot();
    if (root && existsSync(root)) {
      try {
        const realRoot = realpathSync(root);
        const inbox = readdirSync(realRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name)
          .filter((name) => /inbox|받은\s*편지함|인박스/i.test(name)).sort((a, b) => a.localeCompare(b, "ko"))[0];
        if (inbox) {
          const dir = join(realRoot, inbox);
          if (!lstatSync(dir).isSymbolicLink() && inside(realpathSync(dir), realRoot)) return { dir, where: "vault" };
        }
      } catch { /* the vault cannot be read now */ }
    }
    const expertId = ask.about.kind === "expert" ? ask.about.expertId : null;
    const expert = expertId ? this.deps.experts.get(expertId) : null;
    if (expert) return { dir: join(this.deps.experts.folder(expert), "이야기", "남긴 노트"), where: "expert" };
    return { dir: join(this.deps.dataDir, "asks", "남긴 노트"), where: "data" };
  }

  keep(askId: string): AskKeptNote {
    const ask = this.get(askId);
    const mine = this.mine(ask);
    if (!mine.length) throw new HttpError(409, "keep_empty", "아직 내가 물은 것이 없어 남길 것이 없습니다.");
    const view = this.view(askId);
    const now = this.now(), date = (this.deps.dayOf ?? localDay)(now);
    const title = `「${ask.title}」에 대해 물은 것 — ${date}`;
    const quoted = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, " ");
    const answers = view.answers.map((answer) => {
      const lines = [answer.conclusion, ...answer.segments].filter((segment) => segment !== null).map((segment) => `${segment!.kind === "plain" ? "" : `${segment!.kind === "record" ? "기록" : segment!.kind === "inferred" ? "추론" : "기록에 없음"}: `}${segment!.text}`);
      const found = [answer.conclusion, ...answer.segments].flatMap((segment) => segment?.cited ?? []);
      const places = found.length ? `\n\n짚은 곳: ${found.map((entry) => `「${entry.label}」${entry.found ? "" : "(기록에서 찾지 못한 근거)"}`).join(", ")}` : "";
      // The AI's words are inert in a note of the person's vault (no tag, link, embed or HTML from them — text-guard.ts).
      return inertQuote(`${lines.join("\n\n")}${places}`, this.deps.scrub);
    });
    const text = [
      "---", `title: "${quoted(title)}"`, `created: ${date}`, `source: "Workbench 이 일에 대해 묻기 · ${quoted(ask.title)}"`, "---", "",
      `# ${title}`, "",
      "「이 일에 대해 묻기」에서 남긴 노트입니다. 아래 「내 말」은 내가 친 문장 그대로입니다.", "",
      "## 내 말", "", mine.map(quoteVerbatim).join("\n\n"), "",
      "## 기록을 짚은 답 (AI 작성 · 내가 확인했다는 뜻이 아님)", "",
      answers.length ? answers.join("\n\n---\n\n") : "(아직 답이 없습니다.)", "",
    ].join("\n");
    const place = this.keepPlace(ask);
    mkdirSync(place.dir, { recursive: true });
    const name = threadFileName(`${ask.title} 묻기 ${date}`, (entry) => existsSync(join(place.dir, entry)));
    const path = this.createOnly(place.dir, name, text);
    const next = { ...this.get(askId), kept: [...ask.kept, path], updatedAt: now };
    this.store.put(next);
    this.changed(next);
    return { path, where: place.where, mine: mine.length };
  }

  private createOnly(dir: string, name: string, text: string): string {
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
}
