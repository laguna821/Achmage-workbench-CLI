import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { EXPERT_REFERENCES_MAX, modelChoiceFor, type ExpertReference } from "@workbench/contracts";
import type {
  AccessMode, AgentProfile, EvidenceRef, Expert, ExpertInput, ExpertView, MemoryCandidate, MemoryChange, Provider, RequestActor, RunSettings, Session,
} from "@workbench/contracts";
import { isRequestActor } from "@workbench/contracts";
import { writeAtomic } from "../atomic-write.ts";
import type { EventBus } from "../bus.ts";
import { HttpError } from "../errors.ts";
import type { GuardRoot } from "../pkm-guard.ts";
import type { SessionManager } from "../sessions.ts";
import type { ExpertCreation, ExpertFiles, ExpertStore } from "./expert-store.ts";
import { CANDIDATE_CHARS, factLine, memoryBlock, memoryLines, oneLine, parseMemory, replaceLine, withLine } from "./expert-memory.ts";
import { EXPERT_FILES_GUARDED, EXPERT_RETIRED, memoryHead, starterRole } from "./expert-text.ts";

// Experts (전문가, 0.5.7 units C1–C2; plan § 2.2, § 3.2, § 3.3). An expert is someone who stays after projects end:
// a record (table `experts`), the role profile it owns (engine, model, effort; its instructions written by the
// gateway from the role note), its own place (a `Work` with `expertHome`) and a folder `<data>/experts/<slug>/`:
//   역할.md  the role note — the person's file (what it is for, how it speaks, what it never does)
//   기억.md  its memory — one fact per line; only a person taking a candidate (or editing) writes it
//   기억/    topic files (later)
//   책상/    the place's work folder: the only place its engines write
// Engines never write the role note or the memory (all three engines: pkm-guard.ts through `sessionRoots`), and an
// expert's conversations never run 전체 접근 (sessions.ts). What a run receives: the role text, then the memory
// block (expert-memory.ts), fixed when the request is admitted (`RunSettings.expertId` / `memoryRevision`).

export const ROLE_FILE = "역할.md";
export const MEMORY_FILE = "기억.md";
export const MEMORY_DIR = "기억";
export const DESK_DIR = "책상";
/** The role note's text as a role profile's instructions (agent-profiles.ts' limit). */
const PROFILE_CHARS = 12_000;
/** What a role note written through Workbench may hold. */
export const ROLE_CHARS = 20_000;
/** Candidates waiting at once per expert; decided ones kept for the screen. */
export const CANDIDATES_WAITING = 50;
const CANDIDATES_KEPT = 200;

export type ExpertPatch = { name?: string; provider?: Provider | null; model?: string | null; effort?: string | null; skills?: string[] };

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const readText = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };

/** The folder name of a new expert: ASCII from its name, else "expert"; made once and never changed. */
export function slugOf(name: string, taken: (slug: string) => boolean): string {
  const base = name.normalize("NFKD").replace(/[^\x00-\x7f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "expert";
  for (let index = 1; ; index += 1) {
    const slug = index === 1 ? base : `${base}-${index}`;
    if (!taken(slug)) return slug;
  }
}

const textOf = (value: unknown) => (typeof value === "string" ? value : "");

/** 0.6.4 E1: the 참고 자료 as the expert's conversations read them — one line each, after the memory; empty when none. */
export function referenceBlock(references: readonly ExpertReference[], scrub: (text: string) => string = (text) => text): string {
  if (!references.length) return "";
  return `\n\n참고 자료 (사람이 고른 것, 읽기만):\n${references.map((entry) => `- ${entry.kind === "folder" ? "폴더" : "파일"} 「${scrub(entry.label)}」: ${scrub(entry.path)}`).join("\n")}`;
}

export class ExpertService {
  private readonly manager: SessionManager;
  private readonly store: ExpertStore;
  private readonly bus: EventBus;
  readonly root: string;
  private readonly now: () => number;
  /** (C3, bots/missions.ts) Told after an expert was paused, retired or restored: its missions' schedules follow. */
  stateHook: ((expert: Expert) => void) | null = null;

  constructor(deps: { manager: SessionManager; store: ExpertStore; dataDir: string; bus: EventBus; now?: () => number }) {
    this.manager = deps.manager;
    this.store = deps.store;
    this.bus = deps.bus;
    this.root = join(deps.dataDir, "experts");
    this.now = deps.now ?? Date.now;
    this.finishMemoryFiles();
  }

  /** Hooks the session manager and the vault guard call (main.ts wires them; tests too). */
  attach(pkm?: { sessionRoots: ((session: Session) => GuardRoot[]) | null } | null) {
    this.manager.expertSettings = (session, access) => this.runSettings(session.expert!.expertId, session, access);
    this.manager.expertGate = (session) => this.gate(session);
    this.manager.profileOwner = (profileId) => this.store.byProfile(profileId)?.name ?? this.store.reservedProfileOwner(profileId);
    if (pkm) pkm.sessionRoots = (session) => this.sessionRoots(session);
  }

  private scrub(text: string) { return this.manager.scrubber?.text(text) ?? text; }
  private publish(expertId: string | null) { this.bus.publish({ type: "experts.changed", expertId }); }
  private dir(expert: Expert) { return join(this.root, expert.slug); }
  rolePath(expert: Expert) { return join(this.dir(expert), ROLE_FILE); }
  memoryPath(expert: Expert) { return join(this.dir(expert), MEMORY_FILE); }

  // ── the record ─────────────────────────────────────────────────────────────────────────────────

  private finishMemoryFiles() {
    for (const entry of this.store.pendingMemoryFiles()) {
      try {
        if (!/^[a-z0-9-]+$/.test(entry.slug) || this.store.slugTaken(entry.slug)) continue;
        const dir = join(this.root, entry.slug);
        if (!lstatSync(this.root).isDirectory() || !lstatSync(dir).isDirectory()) continue;
        const path = join(dir, MEMORY_FILE), file = lstatSync(path, { throwIfNoEntry: false });
        if (file?.isFile() && file.nlink === 1 && sha(readFileSync(path, "utf8")) === entry.hash) rmSync(path);
        this.store.finishMemoryFile(entry.id);
      } catch { /* Retry on startup, including when a device holds the file open. */ }
    }
  }

  deleteRetired(id: string, revision: unknown) {
    const expert = this.row(id).expert;
    if (expert.state !== "retired" || revision !== expert.revision) throw new HttpError(409, "expert_changed", "퇴역 상태와 최신 판을 다시 확인해 주세요.");
    const dir = this.dir(expert);
    if (!lstatSync(this.root).isDirectory() || !lstatSync(dir).isDirectory() || !/^[a-z0-9-]+$/.test(expert.slug)) throw new HttpError(409, "expert_folder", "전문가 폴더의 실제 위치를 확인할 수 없습니다.");
    const file = this.memoryPath(expert);
    const memory = lstatSync(file, { throwIfNoEntry: false });
    if (memory && (!memory.isFile() || memory.nlink !== 1)) throw new HttpError(409, "expert_memory_shared", "다른 위치와 연결된 기억 파일입니다.");
    this.manager.deleteExpertRecords(expert, memory ? sha(readFileSync(file, "utf8")) : null);
    this.finishMemoryFiles();
    this.publish(null);
    return { ok: true };
  }

  list(): Expert[] { return this.store.list().map((row) => this.sync(row.expert.id).expert); }

  private row(id: string) {
    const row = this.store.get(id);
    if (!row) throw new HttpError(404, "expert_missing", "전문가를 찾지 못했습니다.");
    return row;
  }

  get(id: string): Expert { return this.sync(id).expert; }

  view(id: string): ExpertView {
    const { expert, files } = this.sync(id);
    return {
      expert,
      role: { text: readText(this.rolePath(expert)), revision: files.roleRevision, path: this.rolePath(expert) },
      memory: { lines: memoryLines(readText(this.memoryPath(expert))).map((line) => this.scrub(line)), revision: expert.memory.revision, path: this.memoryPath(expert) },
      candidates: this.store.candidates(id),
      history: this.store.changes(id),
    };
  }

  /**
   * What the gateway last saw of the two files, brought up to date: an outside edit (an Obsidian user edits the file
   * directly) is a new revision; the owned profile's instructions follow the role note.
   */
  private sync(id: string): { expert: Expert; files: ExpertFiles } {
    const { expert, files } = this.row(id);
    const role = readText(this.rolePath(expert)), memory = readText(this.memoryPath(expert));
    let changed = false;
    const next = { expert: { ...expert, memory: { ...expert.memory } }, files: { ...files } };
    if (sha(role) !== files.roleHash) { next.files.roleHash = sha(role); next.files.roleRevision += 1; changed = true; }
    if (sha(memory) !== files.memoryHash) { next.files.memoryHash = sha(memory); next.expert.memory.revision += 1; changed = true; }
    const profile = this.ownedProfile(next.expert, role);
    if (profile.id !== next.expert.profileId) { next.expert.profileId = profile.id; changed = true; }
    if (changed) { this.store.put(next.expert, next.files); this.publish(id); }
    return next;
  }

  /** The owned profile, its instructions the role note's text (made again if it went missing). */
  private ownedProfile(expert: Expert, role: string): AgentProfile {
    const instructions = role.trim().slice(0, PROFILE_CHARS);
    const profiles = this.manager.profiles;
    const found = profiles.list().find((entry) => entry.id === expert.profileId);
    if (found && found.instructions === instructions && found.name === expert.name) return found;
    const input = { name: expert.name, provider: found?.provider ?? null, model: found?.model ?? null, effort: found?.effort ?? null, access: null, instructions };
    return found ? profiles.save(input, found.id, found.revision) : profiles.save(input);
  }

  private checkName(name: unknown): string {
    const text = textOf(name).trim();
    if (!text || text.length > 80) throw new HttpError(400, "expert_name", "전문가 이름은 1~80자로 적어 주세요.");
    if (this.store.pendingName(text) || this.store.list().some((row) => row.expert.name === text && row.expert.state !== "retired")) throw new HttpError(409, "expert_name_taken", "같은 이름의 전문가가 이미 있습니다.");
    return text;
  }

  private checkSkills(skills: unknown): string[] {
    if (skills === undefined) return [];
    if (!Array.isArray(skills) || skills.length > 40 || skills.some((skill) => typeof skill !== "string" || !skill.trim() || skill.length > 120)) throw new HttpError(400, "expert_skills", "스킬 이름을 확인해 주세요.");
    return [...new Set(skills.map((skill: string) => skill.trim()))];
  }

  private prepareCreation(input: ExpertInput) {
    if (!input || typeof input !== "object") throw new HttpError(400, "expert_input", "전문가 정보를 확인해 주세요.");
    const name = this.checkName(input.name);
    const skills = this.checkSkills(input.skills);
    const given = textOf(input.role).trim();
    if (given.length > ROLE_CHARS) throw new HttpError(400, "expert_role", `역할 노트는 ${ROLE_CHARS.toLocaleString("ko-KR")}자까지입니다.`);
    const role = `${given || starterRole(name).trim()}\n`;
    // The profile first: its checks (engine, model, effort) refuse a wrong input before anything is made.
    const profile = this.manager.profiles.save({ name, provider: input.provider ?? null, model: input.model ?? null, effort: input.effort ?? null, access: null, instructions: role.trim().slice(0, PROFILE_CHARS) });
    const slug = slugOf(name, (candidate) => this.store.slugTaken(candidate) || Boolean(lstatSync(join(this.root, candidate), { throwIfNoEntry: false })));
    return { name, skills, role, profile, slug };
  }

  private newRecord(id: string, homeWorkId: string, plan: { name: string; slug: string; profile: AgentProfile; skills: string[] }): Expert {
    const { name, slug, profile, skills } = plan, now = this.now();
    return { id, revision: 1, slug, name, state: "active", profileId: profile.id, homeWorkId, deskSessionId: null, skills,
      memory: { revision: 1, lineLimit: 200 }, projects: [], createdAt: now, updatedAt: now, retiredAt: null };
  }

  private initialFiles(dir: string, name: string, role: string, resume = false) {
    for (const child of [DESK_DIR, MEMORY_DIR]) {
      const path = join(dir, child), existing = resume && lstatSync(path, { throwIfNoEntry: false });
      if (!existing) mkdirSync(path, { recursive: true });
      else if (!existing.isDirectory()) throw this.folderConflict();
    }
    for (const [file, text] of [[ROLE_FILE, role], [MEMORY_FILE, memoryHead(name)]] as const) {
      const path = join(dir, file), existing = resume && lstatSync(path, { throwIfNoEntry: false });
      if (!existing) writeAtomic(path, text);
      else if (!existing.isFile()) throw this.folderConflict();
    }
  }

  private folderConflict() {
    return new HttpError(409, "expert_folder_taken", "전문가에게 예약한 경로에 다른 폴더나 파일이 있습니다. 해당 경로를 확인해 주세요.");
  }

  /** Publish complete notes once. The locally issued profile ID identifies this reservation's directory after a restart. */
  private installReservedFolder({ expert, role }: ExpertCreation) {
    const dir = this.dir(expert), staging = join(this.root, `.pending-${expert.profileId}`);
    const marker = `.workbench-expert-${expert.profileId}`;
    const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });
    const existing = entry(dir);
    if (existing) {
      if (existing.isDirectory() && entry(join(dir, marker))?.isFile()) return;
      throw this.folderConflict();
    }
    mkdirSync(this.root, { recursive: true });
    const partial = entry(staging);
    if (!partial) mkdirSync(staging);
    else if (!partial.isDirectory()) throw this.folderConflict();
    if (!entry(join(staging, marker))?.isFile()) {
      if (readdirSync(staging).length) throw this.folderConflict();
      writeFileSync(join(staging, marker), "", { flag: "wx" });
    }
    this.initialFiles(staging, expert.name, role, true);
    if (entry(dir)) throw this.folderConflict();
    renameSync(staging, dir);
  }

  private putNew(expert: Expert, role: string) {
    this.store.put(expert, { roleRevision: 1, roleHash: sha(role), memoryHash: sha(memoryHead(expert.name)) });
  }

  /** Both the received original and an approved provisioning plan supply a stable ID for resuming creation. */
  create(input: ExpertInput, fixedId?: string): ExpertView {
    if (fixedId) {
      const plan = this.store.atomically(() => {
        if (this.store.get(fixedId)) return null;
        const pending = this.store.creation(fixedId);
        if (pending) return pending;
        const parts = this.prepareCreation(input);
        const reserved = { expert: this.newRecord(fixedId, randomUUID(), parts), role: parts.role };
        this.store.reserveCreation(reserved);
        return reserved;
      });
      if (plan) {
        this.store.atomically(() => {
          if (!this.store.get(fixedId)) this.installReservedFolder(plan);
        });
        const expert = plan.expert;
        this.manager.ensureExpertHome(fixedId, expert.name, join(this.dir(expert), DESK_DIR), expert.homeWorkId);
        this.store.atomically(() => {
          if (this.store.get(fixedId)) return;
          this.putNew(expert, plan.role);
          this.store.finishCreation(fixedId);
        });
        this.publish(fixedId);
      }
      return this.view(fixedId);
    }
    const parts = this.prepareCreation(input), dir = join(this.root, parts.slug);
    try { this.initialFiles(dir, parts.name, parts.role); }
    catch (error) {
      this.manager.profiles.remove(parts.profile.id, parts.profile.revision);
      rmSync(dir, { recursive: true, force: true });
      throw new HttpError(500, "expert_folder", `전문가의 폴더를 만들지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
    const id = randomUUID();
    const home = this.manager.ensureExpertHome(id, parts.name, join(dir, DESK_DIR));
    const expert = this.newRecord(id, home.id, parts);
    this.putNew(expert, parts.role);
    this.publish(expert.id);
    return this.view(expert.id);
  }

  /** 전문가로 올리기: an expert from a role profile. The role's text becomes the first role note; the role stays as it was. */
  promote(profileId: string, name?: string): ExpertView {
    if (this.store.byProfile(profileId)) throw new HttpError(409, "profile_expert", "이미 전문가가 가진 역할입니다.");
    const profile = this.manager.profiles.get(profileId);
    return this.create({ name: name?.trim() || profile.name, provider: profile.provider, model: profile.model, effort: profile.effort, role: profile.instructions });
  }

  private save(expert: Expert, expectedRevision: unknown, change: (expert: Expert) => Expert): Expert {
    if (expert.revision !== expectedRevision) throw new HttpError(409, "expert_changed", "다른 화면에서 전문가를 고쳤습니다. 다시 열어 주세요.");
    const next = { ...change(expert), revision: expert.revision + 1, updatedAt: this.now() };
    this.store.put(next, this.row(expert.id).files);
    this.publish(expert.id);
    return next;
  }

  /** Rename, change engine / model / effort, skills. The place and the profile follow the name; the slug never changes. */
  update(id: string, patch: ExpertPatch, expectedRevision: unknown): ExpertView {
    const expert = this.get(id);
    if (expert.revision !== expectedRevision) throw new HttpError(409, "expert_changed", "다른 화면에서 전문가를 고쳤습니다. 다시 열어 주세요.");
    const name = patch.name !== undefined && patch.name.trim() !== expert.name ? this.checkName(patch.name) : expert.name;
    const skills = patch.skills !== undefined ? this.checkSkills(patch.skills) : expert.skills;
    const engine = patch.provider !== undefined || patch.model !== undefined || patch.effort !== undefined;
    if (engine || name !== expert.name) {
      const profile = this.manager.profiles.get(expert.profileId);
      this.manager.profiles.save({ name, provider: patch.provider !== undefined ? patch.provider : profile.provider, model: patch.model !== undefined ? patch.model : profile.model,
        effort: patch.effort !== undefined ? patch.effort : profile.effort, access: null, instructions: profile.instructions }, profile.id, profile.revision);
    }
    if (name !== expert.name) this.manager.renameExpertHome(expert.homeWorkId, name);
    this.save(expert, expectedRevision, (current) => ({ ...current, name, skills }));
    return this.view(id);
  }

  /** 잠시 멈춤: its standing missions do not wake (unit C3); a person can still talk to it. */
  pause(id: string, expectedRevision: unknown): ExpertView {
    const expert = this.get(id);
    if (expert.state === "retired") throw new HttpError(409, "expert_retired", EXPERT_RETIRED);
    const paused = this.save(expert, expectedRevision, (current) => ({ ...current, state: "paused" }));
    this.stateHook?.(paused);
    return this.view(id);
  }

  /**
   * 퇴역: its place stays, read only (no new request is admitted there); the schedules of its place's conversations are
   * turned off with the reason; the role note and the memory stay; the project conversations it took part in are untouched.
   */
  retire(id: string, expectedRevision: unknown): ExpertView {
    const expert = this.get(id);
    if (expert.state === "retired") return this.view(id);
    const retired = this.save(expert, expectedRevision, (current) => ({ ...current, state: "retired", retiredAt: this.now() }));
    const home = new Set([...this.manager.view.sessions.values()].filter((session) => session.workId === expert.homeWorkId).map((session) => session.id));
    for (const schedule of this.manager.schedules.all().filter((entry) => home.has(entry.sessionId) && entry.enabled)) this.manager.schedules.update(schedule.id, { enabled: false, offReason: "retired" });
    this.stateHook?.(retired);
    return this.view(id);
  }

  /** 다시 불러오기: sending works again. Schedules turned off at retiring stay off until the person turns them on. */
  restore(id: string, expectedRevision: unknown): ExpertView {
    const expert = this.get(id);
    if (expert.state === "active") return this.view(id);
    const restored = this.save(expert, expectedRevision, (current) => ({ ...current, state: "active", retiredAt: null }));
    this.stateHook?.(restored);
    return this.view(id);
  }

  /** Why a request to this conversation is not admitted now (an expert retired: its own place only), or null. */
  gate(session: Session): string | null {
    const expertId = session.expert?.expertId;
    if (!expertId) return null;
    const expert = this.store.get(expertId)?.expert;
    return expert?.state === "retired" && session.workId === expert.homeWorkId ? EXPERT_RETIRED : null;
  }

  // ── the role note ──────────────────────────────────────────────────────────────────────────────

  role(id: string): ExpertView["role"] { return this.view(id).role; }

  /** Write the role note (the revision the screen read is checked); the owned profile follows. */
  writeRole(id: string, text: unknown, expectedRevision: unknown): ExpertView["role"] {
    const { expert, files } = this.sync(id);
    if (files.roleRevision !== expectedRevision) throw new HttpError(409, "role_changed", "역할 노트가 그사이 바뀌었습니다. 다시 열어 고쳐 주세요.");
    const body = textOf(text);
    if (body.length > ROLE_CHARS) throw new HttpError(400, "expert_role", `역할 노트는 ${ROLE_CHARS.toLocaleString("ko-KR")}자까지입니다.`);
    const role = body.endsWith("\n") ? body : `${body}\n`;
    writeAtomic(this.rolePath(expert), role);
    this.sync(id);
    return this.role(id);
  }

  // ── 참고 자료 (0.6.4 E1) ───────────────────────────────────────────────────────────────────────

  /** Point the expert at a folder or a file (read only). The same path twice is kept once. */
  addReference(id: string, input: { kind?: unknown; path?: unknown }): ExpertView {
    const expert = this.get(id);
    const kind = input.kind === "folder" || input.kind === "file" ? input.kind : null;
    if (!kind) throw new HttpError(400, "reference_kind", "폴더 또는 파일을 골라 주세요.");
    const raw = typeof input.path === "string" ? input.path.trim() : "";
    if (!raw || raw.length > 1000 || !isAbsolute(raw)) throw new HttpError(400, "reference_path", "참고 자료는 전체 경로로 골라 주세요.");
    const path = resolve(raw);
    const found = (() => { try { return statSync(path); } catch { return null; } })();
    if (kind === "folder" ? !found?.isDirectory() : !found?.isFile()) throw new HttpError(400, "reference_missing", `그 자리에 ${kind === "folder" ? "폴더가" : "파일이"} 없습니다. 경로를 확인해 주세요.`);
    const inside = (root: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
    if (this.store.list().some(({ expert: other }) => other.id !== expert.id && inside(this.dir(other)))) throw new HttpError(400, "reference_other_expert", "다른 전문가의 폴더는 참고 자료로 넣을 수 없습니다.");
    const current = expert.references ?? [];
    if (current.some((entry) => entry.path === path)) return this.view(id);
    if (current.length >= EXPERT_REFERENCES_MAX) throw new HttpError(409, "reference_limit", `참고 자료는 ${EXPERT_REFERENCES_MAX}개까지입니다. 하나를 빼고 넣어 주세요.`);
    const entry: ExpertReference = { id: randomUUID(), kind, path, label: basename(path) || path, addedAt: this.now() };
    this.save(expert, expert.revision, (now) => ({ ...now, references: [...(now.references ?? []), entry] }));
    return this.view(id);
  }

  removeReference(id: string, referenceId: string): ExpertView {
    const expert = this.get(id);
    if (!(expert.references ?? []).some((entry) => entry.id === referenceId)) throw new HttpError(404, "reference_missing", "그 참고 자료를 찾지 못했습니다.");
    this.save(expert, expert.revision, (now) => ({ ...now, references: (now.references ?? []).filter((entry) => entry.id !== referenceId) }));
    return this.view(id);
  }

  // ── its place and desk ─────────────────────────────────────────────────────────────────────────

  /**
   * The desk conversation, made when first needed and never shown in place of what the person is looking at
   * (`activate` false). A changed engine starts a new desk; the old one stays in the place.
   */
  desk(id: string, provider?: Provider): Session {
    const expert = this.get(id);
    if (expert.state === "retired") throw new HttpError(409, "expert_retired", EXPERT_RETIRED);
    const profile = this.manager.profiles.get(expert.profileId);
    const wanted = provider ?? profile.provider ?? this.defaultEngine();
    const current = expert.deskSessionId ? this.manager.view.sessions.get(expert.deskSessionId) : undefined;
    if (current && !current.archivedAt && current.provider === wanted) return current;
    const session = this.manager.createSession(expert.homeWorkId, { provider: wanted, purpose: "책상", ...(!profile.provider || profile.provider === wanted ? { profileId: profile.id } : {}) }, false);
    const row = this.row(id);
    this.store.put({ ...row.expert, deskSessionId: session.id, updatedAt: this.now() }, row.files);
    this.publish(id);
    return session;
  }

  /** The engine an expert without a chosen engine works with: the first installed. */
  defaultEngine(): Provider {
    const providers = this.manager.snapshot().providers;
    return (["claude", "codex", "gemini"] as const).find((name) => providers.find((status) => status.provider === name)?.installed) ?? "claude";
  }

  // ── what a run receives ────────────────────────────────────────────────────────────────────────

  /**
   * The run settings of a conversation working as this expert (its desk, or a project conversation it is lent to):
   * the engine choices as `AgentProfiles.resolve` makes them, access no further than 자동, and as instructions the role
   * note then the memory block. Fixed when a request is admitted: a request waiting in the queue keeps them.
   */
  runSettings(expertId: string, session: Session, access?: AccessMode): RunSettings {
    const { expert } = this.sync(expertId);
    const profile = this.manager.profiles.get(expert.profileId);
    const same = !profile.provider || profile.provider === session.provider;
    const role = readText(this.rolePath(expert)).trim();
    const block = memoryBlock(memoryLines(readText(this.memoryPath(expert))), (text) => this.scrub(text));
    const chosen = access ?? this.manager.accessOf(session);
    return {
      provider: session.provider,
      ...modelChoiceFor(session, same ? profile : null, session.modelDefault),
      access: chosen === "full" ? "auto" : chosen,
      instructions: `${role}\n\n${block.text}${referenceBlock(expert.references ?? [], (text) => this.scrub(text))}`,
      profileId: profile.id, profileRevision: profile.revision, profileName: expert.name,
      expertId: expert.id, memoryRevision: expert.memory.revision,
    };
  }

  /** The paths an expert's conversation must not write: every expert's role note, memory and memory folder. */
  protectedRoots(): GuardRoot[] {
    return [
      ...this.store.list().flatMap(({ expert }) => [this.rolePath(expert), this.memoryPath(expert), join(this.dir(expert), MEMORY_DIR)].map((path) => ({ path, reason: EXPERT_FILES_GUARDED }))),
      ...(this.extraRoots?.() ?? []),
    ];
  }

  /** (0.5.8 52a, bots/talk-wire.ts) More of an expert's files guarded exactly like the role note: every expert's 이야기/ (줄거리). */
  extraRoots: (() => GuardRoot[]) | null = null;

  /** (0.5.8 52a) The expert's folder `<data>/experts/<slug>`. */
  folder(expert: Expert): string { return this.dir(expert); }

  sessionRoots(session: Session | undefined): GuardRoot[] {
    // 0.6.4 review, finding 4: also for the AI of a document or a page opened from the expert's conversation.
    return session && this.manager.lineage(session).some((at) => at.expert) ? this.protectedRoots() : [];
  }

  // ── memory: candidates a person takes ──────────────────────────────────────────────────────────

  /**
   * A line offered for the expert's memory (the engine tool `workbench-bot remember` calls this; unit D1). It waits
   * for a person: nothing is written to `기억.md` here. The text and its evidence are scrubbed before they are kept.
   * `by`: who offered it, written by the gateway (never read from what an engine sent).
   */
  offer(expertId: string, text: string, evidence: EvidenceRef[], by: RequestActor): MemoryCandidate {
    const { expert } = this.sync(expertId);
    if (expert.state === "retired") throw new HttpError(409, "expert_retired", EXPERT_RETIRED);
    if (!isRequestActor(by)) throw new HttpError(400, "memory_actor", "누가 올린 후보인지 알 수 없습니다.");
    const line = oneLine(this.scrub(textOf(text)), CANDIDATE_CHARS);
    if (!line) throw new HttpError(400, "memory_empty", "기억할 내용이 비어 있습니다.");
    if (!Array.isArray(evidence) || evidence.length > 10) throw new HttpError(400, "memory_evidence", "근거는 10개까지입니다.");
    const waiting = this.store.candidates(expertId).filter((entry) => entry.state === "offered");
    const same = waiting.find((entry) => entry.text === line);
    if (same) return same;
    if (waiting.length >= CANDIDATES_WAITING) throw new HttpError(429, "memory_full", `기다리는 기억 후보가 ${CANDIDATES_WAITING}개입니다. 사람이 고른 뒤에 더 올릴 수 있습니다.`);
    const scrubbed = (this.manager.scrubber?.value(evidence) ?? evidence) as EvidenceRef[];
    const candidate: MemoryCandidate = { id: randomUUID(), expertId, text: line, evidence: scrubbed, by, state: "offered", at: this.now(), decidedAt: null };
    this.store.putCandidate(candidate);
    this.publish(expertId);
    return candidate;
  }

  /** Where a candidate was learnt, in words a person reads in the memory line. */
  private sourceOf(evidence: EvidenceRef[]): string | null {
    const words = evidence.slice(0, 3).map((ref) => {
      switch (ref.kind) {
        case "item": { const session = this.manager.view.sessions.get(ref.sessionId); return session ? `대화 「${session.purpose}」` : "대화"; }
        case "document": { const artifact = this.manager.documents.find(ref.artifactId); return artifact ? `문서 「${artifact.name}」${ref.revision ? ` ${ref.revision}판` : ""}` : "문서"; }
        case "file": return ref.path;
        case "url": return ref.url;
        case "external": return `${ref.system} ${ref.ref}`;
        default: return null;
      }
    }).filter((word): word is string => Boolean(word));
    return words.length ? words.join(", ") : null;
  }

  /** The memory file changed by the gateway with its history entry, as one; the revision moves on. */
  private changeMemory(expertId: string, write: (text: string) => { text: string; change: Omit<MemoryChange, "id" | "expertId" | "revision" | "at"> }): MemoryChange {
    const { expert, files } = this.sync(expertId);
    const path = this.memoryPath(expert);
    const { text, change } = write(readText(path));
    const at = this.now();
    const entry: MemoryChange = { id: randomUUID(), expertId, revision: expert.memory.revision + 1, at, ...change };
    this.store.atomically(() => {
      writeAtomic(path, text);
      this.store.addChange(entry);
      this.store.put({ ...expert, memory: { ...expert.memory, revision: entry.revision }, updatedAt: at }, { ...files, memoryHash: sha(text) });
    });
    return entry;
  }

  private candidateOf(expertId: string, candidateId: string): MemoryCandidate {
    const candidate = this.store.candidate(candidateId);
    if (!candidate || candidate.expertId !== expertId) throw new HttpError(404, "memory_candidate", "그 기억 후보를 찾지 못했습니다.");
    return candidate;
  }

  /** 반영: the gateway writes the line (date · text · 근거) at the end of `기억.md`. A decided candidate is answered as it is. */
  take(expertId: string, candidateId: string): ExpertView {
    const candidate = this.candidateOf(expertId, candidateId);
    if (candidate.state === "offered") {
      const at = this.now();
      const line = factLine(candidate.text, at, this.sourceOf(candidate.evidence));
      this.changeMemory(expertId, (text) => ({ text: withLine(text, line), change: { kind: "add", author: "candidate", before: null, after: line, index: parseMemory(text).at.length, candidateId } }));
      this.store.putCandidate({ ...candidate, state: "taken", decidedAt: at });
      this.store.pruneCandidates(expertId, CANDIDATES_KEPT);
      this.publish(expertId);
    }
    return this.view(expertId);
  }

  /** 모두 반영: every waiting candidate, oldest first. */
  takeAll(expertId: string): ExpertView {
    for (const candidate of this.store.candidates(expertId).filter((entry) => entry.state === "offered")) this.take(expertId, candidate.id);
    return this.view(expertId);
  }

  /** 버림. */
  drop(expertId: string, candidateId: string): ExpertView {
    const candidate = this.candidateOf(expertId, candidateId);
    if (candidate.state === "offered") {
      this.store.putCandidate({ ...candidate, state: "dropped", decidedAt: this.now() });
      this.store.pruneCandidates(expertId, CANDIDATES_KEPT);
      this.publish(expertId);
    }
    return this.view(expertId);
  }

  private lineAt(expertId: string, index: unknown, before: unknown, expectedRevision: unknown) {
    const { expert } = this.sync(expertId);
    if (expert.memory.revision !== expectedRevision) throw new HttpError(409, "memory_changed", "기억이 그사이 바뀌었습니다. 다시 열어 고쳐 주세요.");
    const lines = memoryLines(readText(this.memoryPath(expert)));
    // The screen shows lines with stored credential values hidden: either form names the line.
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= lines.length || (lines[index] !== before && this.scrub(lines[index]!) !== before)) throw new HttpError(409, "memory_changed", "고치려는 줄이 그사이 바뀌었습니다. 다시 열어 주세요.");
    return lines[index]!;
  }

  /** A person edits one line (only a person does). */
  editLine(expertId: string, index: unknown, before: unknown, text: unknown, expectedRevision: unknown): ExpertView {
    const old = this.lineAt(expertId, index, before, expectedRevision);
    const next = oneLine(this.scrub(textOf(text)));
    if (!next) throw new HttpError(400, "memory_empty", "빈 줄로 고칠 수 없습니다. 지우려면 지우기를 눌러 주세요.");
    if (next !== old) this.changeMemory(expertId, (text) => ({ text: replaceLine(text, index as number, next), change: { kind: "edit", author: "person", before: old, after: next, index: index as number } }));
    this.publish(expertId);
    return this.view(expertId);
  }

  /** A person removes one line. */
  removeLine(expertId: string, index: unknown, before: unknown, expectedRevision: unknown): ExpertView {
    const old = this.lineAt(expertId, index, before, expectedRevision);
    this.changeMemory(expertId, (text) => ({ text: replaceLine(text, index as number, null), change: { kind: "remove", author: "person", before: old, after: null, index: index as number } }));
    this.publish(expertId);
    return this.view(expertId);
  }

  /** 되돌리기: a change taken back once (an add removed, an edit's old text back, a removed line back where it was). */
  undo(expertId: string, changeId: string): ExpertView {
    const change = this.store.change(changeId);
    if (!change || change.expertId !== expertId) throw new HttpError(404, "memory_change", "그 변경을 찾지 못했습니다.");
    if (change.kind === "undo") throw new HttpError(409, "memory_undo", "되돌리기는 되돌릴 수 없습니다. 다시 고쳐 주세요.");
    if (change.undoneBy) throw new HttpError(409, "memory_undo", "이미 되돌린 변경입니다.");
    const { expert } = this.sync(expertId);
    const lines = memoryLines(readText(this.memoryPath(expert)));
    // Where the line is now: at its index if it is still there, else the same text elsewhere.
    const find = (text: string | null) => (text === null ? -1 : lines[change.index ?? -1] === text ? change.index! : lines.lastIndexOf(text));
    let write: (text: string) => string;
    if (change.kind === "remove") write = (text) => withLine(text, change.before ?? "", change.index);
    else {
      const at = find(change.after);
      if (at < 0) throw new HttpError(409, "memory_undo", "그 줄이 그사이 바뀌거나 지워져 되돌릴 수 없습니다.");
      write = change.kind === "add" ? (text) => replaceLine(text, at, null) : (text) => replaceLine(text, at, change.before);
    }
    const undo = this.changeMemory(expertId, (text) => ({ text: write(text), change: { kind: "undo", author: "person", before: change.after, after: change.before, index: change.index, undoes: change.id } }));
    this.store.updateChange({ ...change, undoneBy: undo.id });
    this.publish(expertId);
    return this.view(expertId);
  }
}
