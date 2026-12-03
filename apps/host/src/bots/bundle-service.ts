import { insideFolder } from "./run-files.ts";
import { approvedTeamPlan } from "./team-plan.ts";
import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path";
import {
  BUNDLE_LIMITS, EXPERT_IMPORT_NOTES, IMPORT_NOTES, TALK_FREQUENCY_LABEL, suggestedFrequencyLine, type BundleData, type ExpertStarter, type ExportPreview, type ExportSaved, type ImportAccepted, type ImportNeed, type ImportPreview, type ProposalDraft, type ProposalRevision,
  type Provider, type ReadinessItem, type Received, type TalkFrequency, type Team, type Work, type WorkbenchEvent,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { assemble, expertFrom, teamFromRevision, type Built, type ExportContext, type ExpertSource } from "./bundle-export.ts";
import { commandLines, expertRoleText, parseBundle, teamDraft, type ParsedBundle } from "./bundle-import.ts";
import type { HandonStore } from "./bundle-store.ts";
import { renderExpertMain, renderTeamMain } from "./bundle-text.ts";
import { BundleRefused } from "./bundle-zip.ts";
import { memberInstructions } from "./provision-service.ts";
import { checkReadiness, type ReadinessFacts } from "./readiness.ts";
import type { BotStore } from "./store.ts";

// 건네기 (0.5.8 unit 55b, E2): giving and receiving one file. PC only (bundle-wire.ts refuses a paired device).
//
// Giving: `preview` builds the bundle in memory from the allow-list (bundle-export.ts) and answers what goes in — the
// parts with their sizes, what is left out and why, the names / e-mails it carries, and any secret-scan hit (then there is
// no token: nothing can be written until the place is changed). `save` / `file` hand out EXACTLY the previewed bytes (the
// token is bound to their sha256). Workbench writes the file where the person chose and sends nothing anywhere.
//
// Receiving: `importPreview` parses the file strictly (bundle-import.ts) and answers the method as it will be used, every
// role note in full, what this machine lacks in words, the command lines approval would allow. `accept` (「들이기」):
//   a team   → the file kept read-only under <data>/received/<sha256>.zip (「받은 그대로」), and a PROPOSAL with one
//              revision by the person at this PC — nothing approved, no grant, no team, no run. The receiver approves it
//              with the 0.5.7 approve route (bound to the hash, the grant made then from the narrowest draft);
//   an expert → the file kept the same way, and the expert made in its own place (`<data>/experts/<slug>`) from the
//              role note shown — no mission, so no grant at all. 「들이기」 here is the person's approval of that text.

const TOKEN_MS = 10 * 60_000;
const TOKENS = 20;

export type HandonExperts = {
  view: (id: string) => { expert: { id: string; name: string; profileId: string; skills: string[]; homeWorkId: string; state: string }; role: { text: string }; memory: { lines: string[] } };
  create: (input: { name: string; provider: Provider | null; model: string | null; effort: string | null; role: string; skills?: string[] }, fixedId: string) => { expert: { id: string; homeWorkId: string } };
  nameTaken?: (name: string) => boolean;
  profile: (profileId: string) => { provider: Provider | null; model: string | null; effort: string | null } | null;
  missions: (expertId: string) => number;
  talks: (expertId: string) => number;
  frequency: (expertId: string) => TalkFrequency | null;
};

export type HandonDeps = {
  store: HandonStore;
  bots: BotStore;
  teams: (workId: string | null) => Team[];
  works: () => ReadonlyMap<string, Work>;
  experts: HandonExperts | null;
  facts: (folder: string | null) => ReadinessFacts;
  /** The plan Markdown of a revision as the 0.5.7 plan panel shows it (BotService.plan). */
  plan: (proposalId: string, revision: ProposalRevision, number: number) => string;
  defaultProvider: () => Provider;
  scrub: (text: string) => string;
  dataDir: string;
  home: string;
  user: string | null;
  publish: (event: WorkbenchEvent) => void;
  now?: () => number;
  /** (review N1) The state database's transaction (the proposal, its revision and the received row commit together). */
  transaction?: <T>(run: () => T) => T;
  /** (review L2) Why a chosen save place is refused (the fixed deny list, the installed app, engines' settings), or null. */
  refuseSave?: (realPath: string) => string | null;
  /** Tests: a fault between the parts of 「들이기」 (stands for the gateway dying there). */
  fault?: (point: "created") => void;
};

type Held = { at: number; kind: "export"; bytes: Buffer; sha256: string; fileName: string } | { at: number; kind: "import"; acceptedId?: string; parsed: ParsedBundle; file: Buffer; draft: ProposalDraft | null; roles: ProposalDraft["roles"]; items: ReadinessItem[] };

export class HandonService {
  private readonly deps: HandonDeps;
  private readonly held = new Map<string, Held>();
  constructor(deps: HandonDeps) { this.deps = deps; this.sweep(); }

  /**
   * (review N1) At start: a received file whose 「들이기」 did not commit is removed; one whose row committed but whose
   * rename did not happen is finished. So a kill anywhere leaves either nothing or the complete proposal with its file.
   */
  private sweep() {
    const dir = join(this.deps.dataDir, "received");
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    const known = new Set(this.deps.store.receivedList().map((entry) => entry.sha256));
    for (const name of names) {
      const part = /^([a-f0-9]{64})\.zip\.part$/.exec(name);
      const whole = /^([a-f0-9]{64})\.zip$/.exec(name);
      try {
        if (part && known.has(part[1]!) && !existsSync(join(dir, `${part[1]}.zip`))) renameSync(join(dir, name), join(dir, `${part[1]}.zip`));
        else if (part) rmSync(join(dir, name), { force: true });
        else if (whole && !known.has(whole[1]!)) rmSync(join(dir, name), { force: true });
      } catch { /* Left for the next start. */ }
    }
    if (this.deps.experts) {
      for (const received of this.deps.store.receivedList()) {
        if (received.kind !== "expert" || received.state !== "received" || !received.expertId) continue;
        try {
          const parsed = this.original(received.sha256);
          if (parsed.data.kind === "expert") this.finishExpert(received, parsed.data.expert);
        } catch { /* The accepted original can still be opened and retried. */ }
      }
    }
  }
  private now() { return this.deps.now?.() ?? Date.now(); }

  private hold(entry: Held): string {
    const now = this.now();
    for (const [key, value] of this.held) if (now - value.at > TOKEN_MS) this.held.delete(key);
    while (this.held.size >= TOKENS) this.held.delete(this.held.keys().next().value!);
    const token = randomUUID();
    this.held.set(token, entry);
    return token;
  }

  private take<K extends Held["kind"]>(token: string, kind: K): Extract<Held, { kind: K }> {
    const entry = this.held.get(token);
    if (!entry || entry.kind !== kind || this.now() - entry.at > TOKEN_MS) throw new HttpError(410, "handon_token", "보여 드린 내용이 오래되었습니다. 다시 열어 주세요.");
    return entry as Extract<Held, { kind: K }>;
  }

  private ctx(projectRoot: string | null): ExportContext {
    return { projectRoot, home: this.deps.home, user: this.deps.user, scrub: this.deps.scrub };
  }

  // ── giving ──────────────────────────────────────────────────────────────────────────────────

  /** The approved plan revision of a project's team (the live one, else the last), with the project. */
  teamPlan(workId: string): { work: Work; team: Team; proposalId: string; revision: ProposalRevision; number: number } {
    const work = this.deps.works().get(workId);
    if (!work) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
    const teams = this.deps.teams(workId).sort((a, b) => Number(a.state === "disbanded") - Number(b.state === "disbanded") || b.createdAt - a.createdAt);
    for (const team of teams) {
      const plan = approvedTeamPlan(this.deps.bots, team);
      if (plan && plan.revision.kind !== "new_expert") return { work, team, ...plan };
    }
    throw new HttpError(409, "handon_no_plan", "이 프로젝트에는 승인한 팀 계획이 없습니다. 팀을 꾸려 승인한 뒤에 건넬 수 있습니다.");
  }

  private expertSource(expertId: string): ExpertSource {
    const experts = this.deps.experts;
    if (!experts) throw new HttpError(501, "handon_experts", "전문가 기능이 없는 게이트웨이입니다.");
    let view: ReturnType<HandonExperts["view"]>;
    try { view = experts.view(expertId); } catch { throw new HttpError(404, "expert_missing", "전문가를 찾지 못했습니다."); }
    const profile = experts.profile(view.expert.profileId);
    const origin = this.expertOrigin(view.expert.name);
    return {
      name: view.expert.name, keeps: origin?.keeps ?? "", role: view.role.text, provider: profile?.provider ?? null, skills: view.expert.skills,
      starter: origin?.starter ?? null, talkFrequency: experts.frequency(expertId),
      has: { missions: experts.missions(expertId), memoryLines: view.memory.lines.length, talks: experts.talks(expertId), model: Boolean(profile?.model || profile?.effort) },
    };
  }

  /** What the expert was made with, when an approved 「전문가 만들기」 plan made it (its keeps and starter). */
  private expertOrigin(name: string): { keeps: string; starter: ExpertStarter | null } | null {
    for (const record of this.deps.bots.list()) {
      if (!record.approvedHash) continue;
      const revision = this.deps.bots.revisions(record.id).find((entry) => entry.hash === record.approvedHash);
      const expert = revision?.kind === "new_expert" ? revision.expert : undefined;
      if (expert && !expert.expertId && expert.name === name) return { keeps: expert.keeps, starter: expert.starter ?? null };
    }
    return null;
  }

  /** Built (not written): the summary the person reads before the one press. */
  preview(input: { kind: unknown; workId?: unknown; expertId?: unknown }): ExportPreview {
    let built: Built;
    if (input.kind === "team") {
      if (typeof input.workId !== "string") throw new HttpError(400, "work", "어느 프로젝트의 팀인지(workId) 알려 주세요.");
      const plan = this.teamPlan(input.workId);
      built = teamFromRevision(plan.revision, this.ctx(plan.work.cwd));
    } else if (input.kind === "expert") {
      if (typeof input.expertId !== "string") throw new HttpError(400, "expert", "어느 전문가인지(expertId) 알려 주세요.");
      built = expertFrom(this.expertSource(input.expertId), this.ctx(null));
    } else throw new HttpError(400, "kind", "건넬 것은 team 또는 expert입니다.");
    const made = assemble(built.data);
    const blocked = built.blocked;
    const token = blocked.length ? null : this.hold({ at: this.now(), kind: "export", bytes: made.bytes, sha256: made.sha256, fileName: made.fileName });
    return {
      token, kind: built.data.kind, title: built.data.kind === "team" ? built.data.team.title : built.data.expert.name, fileName: made.fileName,
      parts: made.parts, bytes: made.bytes.length, sha256: blocked.length ? null : made.sha256, contents: made.contents, leftOut: built.leftOut, shown: built.shown, blocked,
    };
  }

  /** The previewed bytes, for a browser's download (the person chooses where in the browser's own dialog). */
  file(token: string): { bytes: Buffer; fileName: string } {
    const entry = this.take(token, "export");
    return { bytes: entry.bytes, fileName: entry.fileName };
  }

  /**
   * The previewed bytes written where the person chose (the desktop's save dialog gave the path). Refused: a relative
   * path, a place inside Workbench's own data folder, a missing folder, a link or anything but a regular file at the
   * path. `.zip` is added when missing. Opened without following a link (O_NOFOLLOW).
   */
  save(token: string, path: unknown): ExportSaved {
    const entry = this.take(token, "export");
    return { ...writeWhereChosen({ dataDir: this.deps.dataDir, refuse: this.deps.refuseSave }, path, entry.bytes, ".zip"), sha256: entry.sha256 };
  }

  // ── receiving ───────────────────────────────────────────────────────────────────────────────

  async importPreview(file: Buffer): Promise<ImportPreview> {
    let parsed: ParsedBundle;
    try { parsed = parseBundle(file); } catch (error) { throw refusal(error); }
    if (parsed.data.kind === "team") {
      let draft: ProposalDraft;
      try { draft = teamDraft(parsed.data.team, this.deps.scrub); } catch (error) { throw refusal(error); }
      const { roles, items } = await checkReadiness(draft, this.deps.facts(null));
      const commands = commandLines(parsed.data.team);
      const needs: ImportNeed[] = [...items.filter((item) => item.id !== "ledger" && item.id !== "goal-result" && item.id !== "step-why" && item.id !== "rule-tool").map((item) => ({
        kind: needKind(item.id), name: item.label, ok: item.ok, words: [item.detail, item.ok ? null : item.fix].filter(Boolean).join(" — ") || (item.ok ? "있습니다" : "없습니다"),
      })), ...commands.map((line) => programNeed(line))];
      const token = this.hold({ at: this.now(), kind: "import", parsed, file, draft, roles, items });
      return {
        token, kind: "team", title: draft.title, sha256: parsed.sha256, bytes: parsed.bytes, main: renderTeamMain(parsed.data.team),
        roleNotes: draft.roles.map((role) => ({ name: role.name, provider: role.provider, text: memberInstructions(role, draft.title) })),
        steps: draft.steps.map((step) => ({ seq: step.seq, role: step.role, text: step.instruction })),
        needs, commands, notes: [...IMPORT_NOTES],
      };
    }
    const expert = parsed.data.expert;
    const provider = expert.provider ?? this.deps.defaultProvider();
    const facts = this.deps.facts(null);
    const engine = facts.engine(provider);
    const registered = new Set((await facts.skills(null).catch(() => [])).map((skill) => skill.name));
    const needs: ImportNeed[] = [
      { kind: "engine", name: `${provider} 로그인`, ok: Boolean(engine?.installed && engine.loggedIn !== false), words: !engine?.installed ? "이 PC에 설치되어 있지 않습니다 — 설정 › AI 엔진" : engine.loggedIn === false ? "로그인되어 있지 않습니다 — 설정 › AI 엔진" : "있습니다" },
      ...expert.skills.map((name) => ({ kind: "skill" as const, name: `스킬 「${name}」`, ok: registered.has(name), words: registered.has(name) ? "스킬 목록에 있습니다" : "이 PC의 스킬 목록에 없습니다 — 이름만 왔습니다(설치하지 않습니다)" })),
      { kind: "folder", name: "전문가의 자리", ok: true, words: "들이면 Workbench의 전문가 폴더에 새로 만듭니다" },
    ];
    const token = this.hold({ at: this.now(), kind: "import", parsed, file, draft: null, roles: [], items: [] });
    return {
      token, kind: "expert", title: expert.name, sha256: parsed.sha256, bytes: parsed.bytes, main: renderExpertMain(expert),
      roleNotes: [{ name: expert.name, provider: expert.provider, text: expertRoleText(expert) }], steps: [], needs, commands: [],
      // (review H2) the giver's frequency is a line of text; nothing is armed.
      notes: [...EXPERT_IMPORT_NOTES, ...(expert.talkFrequency && expert.talkFrequency !== "on_call" ? [suggestedFrequencyLine(TALK_FREQUENCY_LABEL[expert.talkFrequency])] : [])],
    };
  }

  /**
   * (review N1) The file as received, kept read-only by its hash (「받은 그대로」) in two moves: written as `<sha>.zip.part`
   * before the record, renamed to `<sha>.zip` after it committed. Answers whether this call wrote it (false: kept before).
   */
  private stage(file: Buffer, sha256: string): boolean {
    const dir = join(this.deps.dataDir, "received");
    mkdirSync(dir, { recursive: true });
    if (existsSync(join(dir, `${sha256}.zip`))) { this.original(sha256); return false; }
    const part = join(dir, `${sha256}.zip.part`);
    rmSync(part, { force: true });
    const fd = openSync(part, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o400);
    try { writeSync(fd, file); } finally { closeSync(fd); }
    try { chmodSync(part, 0o400); } catch { /* Windows: read-only bit only. */ }
    return true;
  }
  private settle(sha256: string, staged: boolean, committed: boolean) {
    if (!staged) return;
    const dir = join(this.deps.dataDir, "received");
    if (committed) renameSync(join(dir, `${sha256}.zip.part`), join(dir, `${sha256}.zip`));
    else rmSync(join(dir, `${sha256}.zip.part`), { force: true });
  }
  private tx<T>(run: () => T): T { return this.deps.transaction ? this.deps.transaction(run) : run(); }

  /** 「들이기」. */
  accept(token: string): ImportAccepted {
    const entry = this.take(token, "import");
    const previous = entry.acceptedId ? this.deps.store.getReceived(entry.acceptedId) : null;
    if (previous && (previous.kind === "team" || previous.state === "made")) return this.accepted(previous);
    const { parsed } = entry;
    const at = this.now();
    if (parsed.data.kind === "team") {
      // The same file taken in before and its proposal still waiting: that one (no second proposal for one press twice).
      const waiting = this.deps.store.waitingWithHash(parsed.sha256);
      const open = waiting?.proposalId ? this.deps.bots.record(waiting.proposalId) : null;
      if (waiting && open && ["draft", "offered", "interviewing"].includes(open.state)) return this.accepted(waiting);
      // (review N1) one recorded transition: the proposal, its revision and the received row commit together.
      const staged = this.stage(entry.file, parsed.sha256);
      const proposalId = randomUUID();
      const received: Received = { id: randomUUID(), kind: "team", title: entry.draft!.title, sha256: parsed.sha256, bytes: parsed.bytes, receivedAt: at, state: "received", proposalId, expertId: null, workId: null };
      try {
        this.tx(() => {
          this.deps.bots.create({ id: proposalId, workId: null, entrance: null, state: "offered", at });
          this.deps.fault?.("created");
          this.deps.bots.append(proposalId, { ...entry.draft!, roles: entry.roles }, entry.items, { kind: "person" }, at, () => undefined);
          this.deps.store.addReceived(received);
        });
      } catch (error) { this.settle(parsed.sha256, staged, false); throw error; }
      this.settle(parsed.sha256, staged, true);
      entry.acceptedId = received.id;
      this.deps.publish({ type: "bots.changed", proposalId, workId: null });
      return this.accepted(received);
    }
    const experts = this.deps.experts;
    if (!experts) throw new HttpError(501, "handon_experts", "전문가 기능이 없는 게이트웨이입니다.");
    const expert = parsed.data.expert;
    let received = this.deps.store.receivedList().find((item) => item.kind === "expert" && item.sha256 === parsed.sha256 && item.state !== "declined");
    if (received?.state === "made") return this.accepted(received);
    if (!received) {
      if (experts.nameTaken?.(expert.name)) throw new HttpError(409, "expert_name_taken", "같은 이름의 전문가가 이미 있습니다.");
      const staged = this.stage(entry.file, parsed.sha256);
      received = { id: randomUUID(), kind: "expert", title: expert.name, sha256: parsed.sha256, bytes: parsed.bytes, receivedAt: at,
        state: "received", proposalId: null, expertId: randomUUID(), workId: null };
      try { this.deps.store.addReceived(received); }
      catch (error) { this.settle(parsed.sha256, staged, false); throw error; }
      this.settle(parsed.sha256, staged, true);
    }
    entry.acceptedId = received.id;
    return this.finishExpert(received, expert);
  }

  /** The import intent, its original bytes and a stable expert ID exist before any expert is created. */
  private finishExpert(received: Received, expert: Extract<BundleData, { kind: "expert" }>["expert"]): ImportAccepted {
    const experts = this.deps.experts!;
    const made = experts.create({ name: expert.name, provider: expert.provider, model: null, effort: null, role: expertRoleText(expert), skills: expert.skills }, received.expertId!);
    this.deps.fault?.("created");
    const completed = { ...received, state: "made" as const, workId: made.expert.homeWorkId };
    this.tx(() => {
      this.deps.store.updateReceived(received.id, { state: "made", workId: completed.workId });
      this.deps.store.setView(`expert:${received.expertId}`, "user", received.receivedAt);
    });
    return this.accepted(completed);
  }

  private accepted(received: Received): ImportAccepted {
    this.original(received.sha256);
    if (received.kind === "expert") return { received, proposalId: null, hash: null, plan: null, readiness: [], expertId: received.expertId, homeWorkId: received.workId };
    const current = received.proposalId ? this.deps.bots.current(received.proposalId) : null;
    return {
      received, proposalId: received.proposalId, hash: current?.revision.hash ?? null,
      plan: current ? this.deps.plan(received.proposalId!, current.revision, current.number) : null, readiness: current?.revision.readiness ?? [], expertId: null, homeWorkId: null,
    };
  }

  /** What was received, newest first, with its state now (a team's proposal approved → made, declined → declined). */
  received(): Received[] {
    return this.deps.store.receivedList().map((entry) => {
      if (entry.kind !== "team" || !entry.proposalId) return entry;
      const record = this.deps.bots.record(entry.proposalId);
      const state = !record ? entry.state : ["approved", "provisioning", "active"].includes(record.state) ? "made" : ["declined", "superseded", "expired"].includes(record.state) ? "declined" : "received";
      const workId = record?.workId ?? this.deps.teams(null).find((team) => team.proposalId === entry.proposalId)?.workId ?? null;
      return { ...entry, state, workId };
    });
  }

  /** 「받은 그대로」: the received file's main Markdown, read from the kept file (it is never changed). */
  receivedMain(id: string): { title: string; text: string; sha256: string } {
    const entry = this.deps.store.getReceived(id);
    if (!entry) throw new HttpError(404, "received_missing", "받은 묶음을 찾지 못했습니다.");
    const parsed = this.original(entry.sha256);
    return { title: entry.title, text: parsed.main, sha256: parsed.sha256 };
  }

  private original(sha256: string): ParsedBundle {
    try {
      const fd = openSync(join(this.deps.dataDir, "received", `${sha256}.zip`), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const stat = fstatSync(fd);
        if (stat.isFile() && stat.size <= BUNDLE_LIMITS.fileBytes) {
          const parsed = parseBundle(readFileSync(fd));
          if (parsed.sha256 === sha256) return parsed;
        }
      } finally { closeSync(fd); }
    } catch { /* Unavailable and invalid originals have the same recovery action. */ }
    throw new HttpError(410, "received_gone", "보관한 파일이 없거나 받은 원본과 다릅니다. 처음 받은 파일을 확인해 주세요.");
  }

  /** The bundle a received proposal came in (null: made here). */
  receivedOf(proposalId: string | null | undefined): Received | null {
    return proposalId ? this.deps.store.byProposal(proposalId) : null;
  }
}

/**
 * Bytes written where the person chose (a desktop save dialog gave the path). Review L2: the place is judged by its REAL
 * path — the parent folder resolved with its links followed, compared case-folded where the file system folds case —
 * and refused inside Workbench's data folder and wherever `refuse` says (the fixed deny list, the installed app, the
 * engines' settings). Create-only: an existing file is never truncated or overwritten; a numbered name is used instead.
 */
export function writeWhereChosen(guard: { dataDir: string; refuse?: ((realPath: string) => string | null) | undefined; caseFold?: boolean }, path: unknown, bytes: Buffer, extension: ".zip" | ".md"): { path: string; bytes: number } {
  if (typeof path !== "string" || !path.trim() || !isAbsolute(path) || /[\u0000-\u001f]/.test(path)) throw new HttpError(400, "handon_path", "저장할 곳을 다시 골라 주세요.");
  const wanted = resolve(path.toLowerCase().endsWith(extension) ? path : `${path}${extension}`);
  let parent: string;
  try { parent = realpathSync(dirname(wanted)); if (!statSync(parent).isDirectory()) throw new Error("not a folder"); } catch { throw new HttpError(400, "handon_path", "저장할 폴더가 없습니다. 다른 곳을 골라 주세요."); }
  const fold = guard.caseFold ?? (process.platform === "win32" || process.platform === "darwin");
  const key = (value: string) => (fold ? value.toLowerCase() : value);
  let data = resolve(guard.dataDir);
  try { data = realpathSync(data); } catch { /* Not made yet. */ }
  const name = basename(wanted), stem = name.slice(0, name.length - extname(name).length);
  for (let n = 1; n < 100; n += 1) {
    const target = join(parent, n === 1 ? name : `${stem} (${n})${extension}`);
    if (key(data) === key(target) || insideFolder(key(data), key(data), key(target))) throw new HttpError(400, "handon_path", "Workbench의 자료 폴더 안에는 저장하지 않습니다. 다른 곳을 골라 주세요.");
    const why = guard.refuse?.(target);
    if (why) throw new HttpError(400, "handon_path", `그곳에는 저장하지 않습니다(${why}). 다른 곳을 골라 주세요.`);
    let fd: number;
    try { fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o644); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw new HttpError(400, "handon_path", "그곳에 저장하지 못했습니다. 다른 곳을 골라 주세요."); }
    try { writeSync(fd, bytes); } finally { closeSync(fd); }
    return { path: target, bytes: bytes.length };
  }
  throw new HttpError(409, "handon_path", "같은 이름의 파일이 너무 많습니다. 다른 이름을 골라 주세요.");
}

function refusal(error: unknown): HttpError {
  if (error instanceof BundleRefused) return new HttpError(422, "bundle_refused", `받지 않았습니다: ${error.message}`);
  return error instanceof HttpError ? error : new HttpError(422, "bundle_refused", `받지 않았습니다: ${error instanceof Error ? error.message : String(error)}`);
}

const needKind = (id: string): ImportNeed["kind"] => (id.startsWith("engine") || id.startsWith("policy") ? "engine" : id.startsWith("skill") ? "skill" : id === "folder" ? "folder" : "tool");

/** A rule step's command: is its program on this machine's PATH? (A name looked up; nothing is run.) */
function programNeed(line: string): ImportNeed {
  const program = line.trim().split(/\s+/)[0] ?? "";
  const found = Boolean(program) && !program.includes("/") && (process.env.PATH ?? "").split(delimiter).some((dir) => {
    try { return Boolean(dir) && statSync(join(dir, program)).isFile(); } catch { return false; }
  });
  return { kind: "command", name: `명령 「${basename(program) || line}」`, ok: found, words: found ? "이 PC에 있습니다(실행하지 않았습니다)" : "이 PC에서 찾지 못했습니다 — 이름만 왔습니다(설치하지 않습니다)" };
}

export type { BundleData };
