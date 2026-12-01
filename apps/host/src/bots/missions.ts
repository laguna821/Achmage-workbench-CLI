import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type {
  CommandReceipt, Expert, FolderWatchState, Mission, MissionInput, MissionLimitKind, MissionLimits, MissionRun, MissionView, MissionWake, Provider, RequestActor, Schedule, SchedulePolicy, Session,
  SubmitCommand, UsageWindow, Watch, WorkbenchEvent,
} from "@workbench/contracts";
import type { EventBus } from "../bus.ts";
import { HttpError } from "../errors.ts";
import type { SessionManager } from "../sessions.ts";
import { DESK_DIR, type ExpertService } from "./experts.ts";
import { READ_ONLY_DRAFT, grantIdOf, type GrantBroker } from "./grant-broker.ts";
import { CHANGES_LISTED, changeCount, diffFolder, snapFolder, type FolderMark } from "./mission-snapshot.ts";
import type { MissionBaseline, MissionStore } from "./mission-store.ts";
import {
  MISSION_ENDED, MISSION_EXPERT_PAUSED, MISSION_EXPERT_RETIRED, MISSION_NO_GRANT, MISSION_NOT_WAKE, MISSION_PAUSED, SKIP_UNCHANGED, SKIP_UNCHECKED, changeLine, runRequest,
} from "./mission-text.ts";
import { UrlChecker, urlProblem, type UrlMark } from "./mission-url.ts";
import {
  BUDGET_WAKE_LINE, FOLDED_LINE, PERSON_TODAY_LINE, clampUsage, clockLine, dayStart, quietGap, quietLine, usageFull, usageLine, usageUntil,
} from "./limit-rules.ts";
import { WAKE_FILES, type LimitStore, type PendingWake } from "./limit-store.ts";

// Standing missions (상시 임무, 0.5.7 unit C3; plan § 3.3). A mission keeps an expert's purpose; a run happens only when
// something changed or a time came, and when nothing changed no model is called. Nothing here is a new scheduler:
//  - waking: a mission's schedules are ordinary `Schedule`s (schedules.ts) on the mission's own conversation in the
//    expert's place, marked `mission`; at a due tick the schedule's precheck (`precheck`, no model) decides skip or go,
//    and its send (`wake`) sends the mission's request with actor `{ kind: "expert", expertId, missionId }` through the
//    task service (receipts, the schedule journal). A hub workflow whose target is a mission's conversation wakes it the
//    same way (`hubWake`, event-hub.ts). "Asked" is the person at the PC (`runNow`) or the messenger remote's
//    `ask --expert` (the desk conversation, channels/remote.ts).
//  - 둘러보기: every run's conversation is bound to the mission's grant before the request goes, and the request is
//    marked unattended: `read_only` → the broker's read-only grant (nothing written, run or sent: held by the broker, not
//    by the prompt), `draft` → the same plus writing inside the expert's own 책상/, `within_grant` → the mission's own
//    grant (set by a gateway caller only; no route sets it).
//  - a paused / ended mission or a paused / retired expert: its schedules are turned off with the reason (turned on
//    again only by a person), and any wake — a schedule, an event, the person, a request that waited in a queue — is
//    refused with a line.

export const MISSIONS_PER_EXPERT = 20;
export const SCHEDULES_PER_MISSION = 5;
export const SOURCES_PER_MISSION = 10;
export const PURPOSE_CHARS = 2_000;
export const NOTE_CHARS = 1_000;
const PROJECTS_PER_MISSION = 20;
const WAKES: MissionWake[] = ["schedule", "folder", "hub", "asked"];
/** Draft grants are made per desk folder: the hash names the version of this rule. */
const DRAFT_HASH = "mission-draft:v2";
/**
 * (0.5.7 D1) A mission's look-around: the broker's read-only rules plus the engine tool `workbench-bot` — the way a run
 * reports what it found (`case file`) and offers a lesson (`remember`); the gateway's command table lets an expert's
 * conversation do nothing else with it. v1 (without the tool) grants stay as they were; new runs bind to this one.
 */
const MISSION_READ = { ...READ_ONLY_DRAFT, tools: [...READ_ONLY_DRAFT.tools, "workbench-bot"] };
const MISSION_READ_HASH = "mission-read:v1";

/** What sessions.ts, event-hub.ts and the messenger remote call (`manager.missions`). */
export type MissionHooks = {
  precheck(schedule: Schedule): Promise<string | null>;
  wake(schedule: Schedule, requestId: string): Promise<CommandReceipt>;
  mayEnable(schedule: Schedule): string | null;
  /** Why a mission's request may not go now (also one that waited in a queue), or null. */
  gate(actor: Extract<RequestActor, { kind: "expert" }>): string | null;
  /** The expert's name on its requests ("MFT 연구 전문가가 보냄"). */
  name(expertId: string): string | null;
  /** A hub delivery to a conversation: a mission's → its request and actor, or the refusal; null: not a mission's. */
  hubWake(command: SubmitCommand, workflowId: string): { command: SubmitCommand; actor: RequestActor } | { refused: string } | null;
  /** The experts the messenger remote lists, with what each looks after. */
  directory(): { id: string; name: string; state: Expert["state"]; missions: { purpose: string; state: Mission["state"] }[] }[];
  /** The desk conversation the remote's `ask --expert` hands to (made when first needed). */
  desk(expertId: string): Session;
};

type Look = { ok: true; changed: boolean; changes: string[]; note: string | null; baseline: MissionBaseline } | { ok: false; why: string };

/**
 * (F1) What the limits say about a wake that came: go (with the day's count), or not now — refused (the day's number) or
 * kept as the mission's ONE pending wake (folded while a run of its expert goes, postponed for usage / quiet).
 */
type Gate = { go: true; today: number; over: boolean } | { go: false; kind: MissionLimitKind; why: string; until: number | null; refused: boolean };

/** How often kept wakes are looked at (also right after a mission's turn ends). */
const PENDING_TICK_MS = 30_000;
/** A sent run older than this no longer counts as running (a lost answer must not keep an expert busy for ever). */
const BUSY_FOR_AT_MOST_MS = 6 * 60 * 60_000;

export type MissionPatch = Partial<MissionInput>;

const textOf = (value: unknown) => (typeof value === "string" ? value : "");
/** One name or address as the request lists it: one line, no fence marks, bounded. */
const shown = (text: string) => text.replace(/[\r\n\t]+/g, " ").replace(/<<<|>>>/g, "").slice(0, 200);

export class MissionService {
  private readonly manager: SessionManager;
  private readonly store: MissionStore;
  private readonly experts: ExpertService;
  private readonly grants: GrantBroker;
  private readonly bus: EventBus;
  private readonly urls: UrlChecker;
  private readonly placeProblem: (path: string) => string | null;
  private readonly now: () => number;
  /** What a schedule's precheck found, used by its wake right after (same tick). */
  private readonly pending = new Map<string, Extract<Look, { ok: true }>>();
  /** (F1) Kept wakes and watched files (bots/limit-store.ts); null: no limits (older tests). */
  private readonly limitStore: LimitStore | null;
  /** (F1) The engine's plan windows as it last reported them (the 5-hour usage). */
  private readonly usage: (provider: Provider) => UsageWindow[];
  /** (F1) The broker is told each mission grant's use (clamped to its budget). */
  private readonly reported = new Map<string, string>();
  private readonly ticker: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;
  private firing: Promise<void> | null = null;
  /** (F3) The folder watcher's view of a mission's folders (watch-service.ts sets it). */
  watchStates: (missionId: string) => FolderWatchState[] = () => [];

  constructor(deps: {
    manager: SessionManager; store: MissionStore; experts: ExpertService; grants: GrantBroker; bus: EventBus;
    /** The URL precheck (tests pass one that lets their own 127.0.0.1 server through; main.ts the plain one). */
    urls?: UrlChecker;
    /** Why a folder may not be watched (the deny list's places: credentials, the gateway's data), or null. */
    placeProblem?: (path: string) => string | null;
    now?: () => number;
    /** (F1) Kept wakes (limit-store.ts); absent: no limits beyond the 0.5.7 C3 ones. */
    limits?: LimitStore;
    /** (F1) The engine's plan windows (the session manager's adapters); absent: none known. */
    usage?: (provider: Provider) => UsageWindow[];
    /** (F1) How often kept wakes are looked at; 0: only by `firePending()`. */
    tickMs?: number;
  }) {
    this.manager = deps.manager;
    this.store = deps.store;
    this.experts = deps.experts;
    this.grants = deps.grants;
    this.bus = deps.bus;
    this.urls = deps.urls ?? new UrlChecker();
    this.placeProblem = deps.placeProblem ?? (() => null);
    this.now = deps.now ?? Date.now;
    this.limitStore = deps.limits ?? null;
    this.usage = deps.usage ?? (() => []);
    const every = deps.tickMs ?? PENDING_TICK_MS;
    if (this.limitStore && every > 0) { this.ticker = setInterval(() => { void this.firePending(); }, every); this.ticker.unref?.(); }
  }

  close() { if (this.ticker) clearInterval(this.ticker); this.unsubscribe?.(); this.unsubscribe = null; }

  /** The hooks the session manager, the event hub and the remote call; the experts' state changes. */
  attach() {
    const hooks: MissionHooks = {
      precheck: (schedule) => this.precheck(schedule),
      wake: (schedule, requestId) => this.wake(schedule, requestId),
      mayEnable: (schedule) => this.mayEnable(schedule),
      gate: (actor) => { const mission = actor.missionId ? this.store.get(actor.missionId) : null; return mission ? this.refusal(mission, null) : null; },
      name: (expertId) => this.expertOf(expertId)?.name ?? null,
      hubWake: (command, workflowId) => this.hubWake(command, workflowId),
      directory: () => this.directory(),
      desk: (expertId) => this.experts.desk(expertId),
    };
    this.manager.missions = hooks;
    // (F1) A mission's turn ended: a wake kept for later may go now.
    if (this.limitStore && !this.unsubscribe) this.unsubscribe = this.bus.subscribe((event: WorkbenchEvent) => {
      if (event.type === "item.upserted" && event.item.kind === "turnEnd" && this.limitStore!.allPending().length) setImmediate(() => { void this.firePending(); });
    });
    this.experts.stateHook = (expert) => { if (expert.state === "paused") this.turnOff(this.store.list(expert.id), "expert_paused"); };
  }

  private publish(expertId: string, missionId: string) { this.bus.publish({ type: "experts.changed", expertId, missionId }); }
  private scrub(text: string) { return this.manager.scrubber?.text(text) ?? text; }

  private expertOf(expertId: string): Expert | null {
    try { return this.experts.get(expertId); } catch { return null; }
  }

  // ── the record ─────────────────────────────────────────────────────────────────────────────────

  /** A mission with its schedules' ids as they are now (a schedule removed elsewhere is gone from the list). */
  private shown(mission: Mission): Mission {
    return { ...mission, scheduleIds: this.schedulesOf(mission.id).map((schedule) => schedule.id) };
  }

  private schedulesOf(missionId: string): Schedule[] {
    return this.manager.schedules.all().filter((schedule) => schedule.mission?.missionId === missionId);
  }

  list(expertId: string): Mission[] {
    this.experts.get(expertId);
    return this.store.list(expertId).map((mission) => this.shown(mission));
  }

  private require(expertId: string, missionId: string): Mission {
    const mission = this.store.get(missionId);
    if (!mission || mission.expertId !== expertId) throw new HttpError(404, "mission_missing", "그 상시 임무를 찾지 못했습니다.");
    return mission;
  }

  get(expertId: string, missionId: string): Mission { return this.shown(this.require(expertId, missionId)); }

  view(expertId: string, missionId: string, runs = 20): MissionView {
    const mission = this.get(expertId, missionId);
    return { mission, schedules: this.schedulesOf(missionId), runs: this.store.runs(missionId, runs), ...(this.limitStore ? { limits: this.limits(mission) } : {}) };
  }

  runs(expertId: string, missionId: string, limit?: number): MissionRun[] {
    this.require(expertId, missionId);
    return this.store.runs(missionId, limit);
  }

  private checkSources(value: unknown): Watch[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > SOURCES_PER_MISSION) throw new HttpError(400, "mission_sources", `살펴볼 곳은 ${SOURCES_PER_MISSION}개까지입니다.`);
    const seen = new Set<string>();
    return value.map((entry: unknown): Watch => {
      const source = (entry ?? {}) as Record<string, unknown>;
      let watch: Watch;
      if (source.kind === "folder") {
        const path = textOf(source.path).trim();
        if (!path || path.length > 1_000 || !isAbsolute(path)) throw new HttpError(400, "mission_folder", "지켜볼 폴더는 전체 경로로 적어 주세요.");
        const full = resolve(path);
        let folder = false;
        try { folder = statSync(full).isDirectory(); } catch { folder = false; }
        if (!folder) throw new HttpError(400, "mission_folder", `그 폴더를 찾지 못했습니다: ${full}`);
        const problem = this.placeProblem(full);
        if (problem) throw new HttpError(400, "mission_folder", problem);
        watch = { kind: "folder", path: full };
      } else if (source.kind === "url") {
        const url = textOf(source.url).trim();
        const problem = urlProblem(url);
        if (problem) throw new HttpError(400, "mission_url", problem);
        watch = { kind: "url", url };
      } else if (source.kind === "project") {
        const workId = textOf(source.workId);
        const work = this.manager.view.works.get(workId);
        if (!work || work.messengerHome || work.expertHome || work.archivedAt) throw new HttpError(400, "mission_project", "그 프로젝트를 찾지 못했습니다.");
        watch = { kind: "project", workId };
      } else if (source.kind === "engine_tool") {
        const note = textOf(source.note).trim();
        if (!note || note.length > 500) throw new HttpError(400, "mission_tool", "엔진 도구 설명은 1~500자로 적어 주세요.");
        watch = { kind: "engine_tool", note };
      } else throw new HttpError(400, "mission_sources", "살펴볼 곳의 종류는 폴더, 웹 주소, 프로젝트, 엔진 도구입니다.");
      const key = JSON.stringify(watch);
      if (seen.has(key)) throw new HttpError(400, "mission_sources", "같은 곳을 두 번 적었습니다.");
      seen.add(key);
      return watch;
    });
  }

  private checkProjects(value: unknown): string[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > PROJECTS_PER_MISSION) throw new HttpError(400, "mission_projects", `프로젝트는 ${PROJECTS_PER_MISSION}개까지입니다.`);
    return [...new Set(value.map((workId: unknown) => {
      const work = typeof workId === "string" ? this.manager.view.works.get(workId) : undefined;
      if (!work || work.messengerHome || work.expertHome) throw new HttpError(400, "mission_projects", "그 프로젝트를 찾지 못했습니다.");
      return work.id;
    }))];
  }

  /** The fields of a mission as a person wrote them, checked (each one only when given; `base` fills the rest). */
  private fields(input: MissionPatch, base: Omit<Mission, "id" | "expertId" | "revision" | "state" | "createdAt" | "updatedAt" | "lastRunAt" | "lastSkipAt" | "scheduleIds" | "grantId">) {
    const purpose = input.purpose !== undefined ? textOf(input.purpose).trim() : base.purpose;
    if (!purpose || purpose.length > PURPOSE_CHARS) throw new HttpError(400, "mission_purpose", `무엇을 계속 맡을지 1~${PURPOSE_CHARS.toLocaleString("ko-KR")}자로 적어 주세요.`);
    const sources = input.sources !== undefined ? this.checkSources(input.sources) : base.sources;
    let wakeOn = base.wakeOn;
    if (input.wakeOn !== undefined) {
      if (!Array.isArray(input.wakeOn) || input.wakeOn.some((wake) => !WAKES.includes(wake))) throw new HttpError(400, "mission_wake", "깨어나는 계기는 예약, 폴더, 외부 사건, 부탁 중에서 고릅니다.");
      wakeOn = WAKES.filter((wake) => input.wakeOn!.includes(wake));
    }
    const precheck = input.precheck !== undefined ? input.precheck : base.precheck;
    if (!["none", "folder_changed", "url_changed"].includes(precheck)) throw new HttpError(400, "mission_precheck", "사전 확인은 없음, 폴더 변화, 웹 페이지 변화 중에서 고릅니다.");
    if (precheck === "folder_changed" && !sources.some((source) => source.kind === "folder")) throw new HttpError(400, "mission_precheck", "폴더 변화를 확인하려면 지켜볼 폴더를 하나 이상 적어 주세요.");
    if (precheck === "url_changed" && !sources.some((source) => source.kind === "url")) throw new HttpError(400, "mission_precheck", "웹 페이지 변화를 확인하려면 웹 주소를 하나 이상 적어 주세요.");
    let notifyWhen = base.notifyWhen;
    if (input.notifyWhen !== undefined) {
      const given = (input.notifyWhen ?? {}) as Record<string, unknown>;
      const note = textOf(given.note);
      if (!["medium", "high"].includes(given.minImpact as string) || note.length > NOTE_CHARS) throw new HttpError(400, "mission_notify", `알릴 기준은 중간 이상 또는 큰 것, 설명은 ${NOTE_CHARS.toLocaleString("ko-KR")}자까지입니다.`);
      notifyWhen = { minImpact: given.minImpact as "medium" | "high", note };
    }
    const autonomy = input.autonomy !== undefined ? input.autonomy : base.autonomy;
    if (!["read_only", "draft", "within_grant"].includes(autonomy)) throw new HttpError(400, "mission_autonomy", "어디까지 스스로 할지는 읽기만, 초안까지, 허락 범위 안 중에서 고릅니다.");
    const reviewAt = input.reviewAt !== undefined ? input.reviewAt : base.reviewAt;
    if (reviewAt !== null && (typeof reviewAt !== "number" || !Number.isSafeInteger(reviewAt) || reviewAt < 0)) throw new HttpError(400, "mission_review", "다시 볼 날을 확인해 주세요.");
    const projects = input.projects !== undefined ? this.checkProjects(input.projects) : base.projects ?? [];
    return { purpose, sources, wakeOn, precheck, notifyWhen, autonomy, reviewAt, projects };
  }

  /** A new mission of an active or paused expert, with its own conversation in the expert's place (made now, not shown in place of what the person looks at). */
  create(expertId: string, input: MissionInput, fixedId?: string): Mission {
    // (0.5.7 C4) Provisioning from an approved plan decides the id first: the same id again answers that mission.
    const made = fixedId ? this.store.get(fixedId) : null;
    if (made) { if (made.expertId !== expertId) throw new HttpError(409, "mission_input", "다른 전문가의 임무입니다."); return this.shown(made); }
    if (!input || typeof input !== "object") throw new HttpError(400, "mission_input", "상시 임무를 확인해 주세요.");
    const expert = this.experts.get(expertId);
    if (expert.state === "retired") throw new HttpError(409, "expert_retired", MISSION_EXPERT_RETIRED);
    if (this.store.list(expertId).filter((mission) => mission.state !== "ended").length >= MISSIONS_PER_EXPERT) throw new HttpError(409, "mission_limit", `한 전문가의 상시 임무는 ${MISSIONS_PER_EXPERT}개까지입니다. 끝낸 임무는 세지 않습니다.`);
    const fields = this.fields(input, { purpose: "", sources: [], wakeOn: ["schedule", "asked"], precheck: "none", notifyWhen: { minImpact: "medium", note: "" }, autonomy: "read_only", reviewAt: null, projects: [] });
    const now = this.now();
    const mission: Mission = { id: fixedId ?? randomUUID(), expertId, revision: 1, state: "active", ...fields, scheduleIds: [], grantId: null, lastRunAt: null, lastSkipAt: null, createdAt: now, updatedAt: now, sessionId: null };
    mission.sessionId = this.makeConversation(expert, mission).id;
    this.store.put(mission);
    this.publish(expertId, mission.id);
    return this.shown(mission);
  }

  private makeConversation(expert: Expert, mission: Mission, suffix = ""): Session {
    const profile = this.manager.profiles.get(expert.profileId);
    const provider = profile.provider ?? this.experts.defaultEngine();
    const purpose = `임무 · ${mission.purpose.replace(/\s+/g, " ").slice(0, 30)}${suffix}`;
    return this.manager.createSession(expert.homeWorkId, { provider, purpose, profileId: profile.id }, false);
  }

  private save(mission: Mission, expectedRevision: unknown, change: (mission: Mission) => Mission): Mission {
    if (mission.revision !== expectedRevision) throw new HttpError(409, "mission_changed", "다른 화면에서 상시 임무를 고쳤습니다. 다시 열어 주세요.");
    const next = { ...change(mission), revision: mission.revision + 1, updatedAt: this.now() };
    this.store.put(next);
    this.publish(mission.expertId, mission.id);
    return next;
  }

  /** Edit (the revision the screen read is checked). An ended mission is not edited. */
  update(expertId: string, missionId: string, patch: MissionPatch, expectedRevision: unknown): Mission {
    const mission = this.require(expertId, missionId);
    if (mission.state === "ended") throw new HttpError(409, "mission_ended", MISSION_ENDED);
    if (mission.revision !== expectedRevision) throw new HttpError(409, "mission_changed", "다른 화면에서 상시 임무를 고쳤습니다. 다시 열어 주세요.");
    const fields = this.fields(patch ?? {}, mission);
    // Different places to watch: the next look starts afresh (its first run names no change).
    if (JSON.stringify(fields.sources) !== JSON.stringify(mission.sources) || fields.precheck !== mission.precheck) this.store.setBaseline(missionId, null);
    return this.shown(this.save(mission, expectedRevision, (current) => ({ ...current, ...fields })));
  }

  /** 잠시 멈춤: its schedules are turned off with the reason; wakes are refused until 다시 켜기. */
  pause(expertId: string, missionId: string, expectedRevision: unknown): Mission {
    const mission = this.require(expertId, missionId);
    if (mission.state === "ended") throw new HttpError(409, "mission_ended", MISSION_ENDED);
    const next = mission.state === "paused" ? mission : this.save(mission, expectedRevision, (current) => ({ ...current, state: "paused" }));
    this.turnOff([next], "mission_paused");
    return this.shown(next);
  }

  /** 다시 켜기: wakes are admitted again. Its schedules stay off until the person turns them on (nothing restarts by itself). */
  resume(expertId: string, missionId: string, expectedRevision: unknown): Mission {
    const mission = this.require(expertId, missionId);
    if (mission.state === "ended") throw new HttpError(409, "mission_ended", MISSION_ENDED);
    if (mission.state === "active") return this.shown(mission);
    return this.shown(this.save(mission, expectedRevision, (current) => ({ ...current, state: "active" })));
  }

  /** 끝내기: final. Its schedules are turned off; its conversation and runs stay as they were. */
  end(expertId: string, missionId: string, expectedRevision: unknown): Mission {
    const mission = this.require(expertId, missionId);
    const next = mission.state === "ended" ? mission : this.save(mission, expectedRevision, (current) => ({ ...current, state: "ended" }));
    this.turnOff([next], "mission_ended");
    return this.shown(next);
  }

  /** A gateway caller (an approved proposal, unit D2) gives a `within_grant` mission its grant. Never an HTTP body. */
  attachGrant(missionId: string, grantId: string): Mission {
    const mission = this.store.get(missionId);
    if (!mission) throw new HttpError(404, "mission_missing", "그 상시 임무를 찾지 못했습니다.");
    const grant = this.grants.get(grantId);
    if (!grant || !("missionId" in grant.subject) || grant.subject.missionId !== missionId || grant.subject.expertId !== mission.expertId) throw new HttpError(409, "mission_grant", "이 임무의 허락 범위가 아닙니다.");
    const next = { ...mission, grantId, revision: mission.revision + 1, updatedAt: this.now() };
    this.store.put(next);
    this.publish(mission.expertId, missionId);
    return this.shown(next);
  }

  private turnOff(missions: Mission[], reason: "mission_paused" | "mission_ended" | "expert_paused") {
    const ids = new Set(missions.map((mission) => mission.id));
    for (const schedule of this.manager.schedules.all().filter((entry) => entry.mission && ids.has(entry.mission.missionId) && entry.enabled)) {
      this.manager.schedules.update(schedule.id, { enabled: false, offReason: reason });
    }
  }

  /** A schedule of the mission on its conversation (`new_run`: a new conversation per run beside it). */
  addSchedule(expertId: string, missionId: string, body: { when?: unknown; policy?: Partial<SchedulePolicy> }): Schedule {
    const mission = this.require(expertId, missionId);
    const refused = this.refusal(mission, null);
    if (refused) throw new HttpError(409, "mission_off", refused);
    if (!mission.wakeOn.includes("schedule")) throw new HttpError(409, "mission_wake", MISSION_NOT_WAKE("schedule"));
    if (this.schedulesOf(missionId).length >= SCHEDULES_PER_MISSION) throw new HttpError(409, "mission_schedules", `한 임무의 예약은 ${SCHEDULES_PER_MISSION}개까지입니다.`);
    const session = this.conversation(mission);
    const policy = body.policy && typeof body.policy === "object" ? { mode: body.policy.mode, missed: body.policy.missed, timezone: body.policy.timezone, expiresAt: body.policy.expiresAt, maxRuns: body.policy.maxRuns } : undefined;
    const schedule = this.manager.schedules.create({ sessionId: session.id, text: `상시 임무: ${mission.purpose.replace(/\s+/g, " ").slice(0, 200)}`, when: body.when as never,
      policy: policy ? Object.fromEntries(Object.entries(policy).filter(([, value]) => value !== undefined)) as Partial<SchedulePolicy> : undefined }, undefined, { expertId, missionId });
    this.publish(expertId, missionId);
    return schedule;
  }

  /** The mission's conversation, made again if it went missing or was archived. */
  private conversation(mission: Mission): Session {
    const current = mission.sessionId ? this.manager.view.sessions.get(mission.sessionId) : undefined;
    if (current && !current.archivedAt) return current;
    const expert = this.experts.get(mission.expertId);
    const session = this.makeConversation(expert, mission);
    this.store.put({ ...(this.store.get(mission.id) ?? mission), sessionId: session.id });
    return session;
  }

  // ── when it may wake ───────────────────────────────────────────────────────────────────────────

  /** Why this mission may not wake now (and by `wake`, when given), or null. */
  private refusal(mission: Mission, wake: MissionWake | null): string | null {
    const expert = this.expertOf(mission.expertId);
    if (!expert || expert.state === "retired") return MISSION_EXPERT_RETIRED;
    if (mission.state === "ended") return MISSION_ENDED;
    if (mission.state === "paused") return MISSION_PAUSED;
    if (expert.state === "paused") return MISSION_EXPERT_PAUSED;
    if (wake && wake !== "asked" && !mission.wakeOn.includes(wake)) return MISSION_NOT_WAKE(wake);
    return null;
  }

  private mayEnable(schedule: Schedule): string | null {
    const mission = schedule.mission ? this.store.get(schedule.mission.missionId) : null;
    if (!mission) return "그 상시 임무를 찾지 못했습니다.";
    return this.refusal(mission, "schedule");
  }

  private record(mission: Mission, run: Omit<MissionRun, "id" | "missionId" | "expertId" | "at">): MissionRun {
    const at = this.now();
    // (D1) A run that went counts the cases it files (`workbench-bot case file`): 0 until one is filed.
    const entry: MissionRun = { id: randomUUID(), missionId: mission.id, expertId: mission.expertId, at, ...run, changes: run.changes.map((line) => this.scrub(line)), ...(run.status === "sent" ? { casesFiled: 0 } : {}) };
    this.store.addRun(entry);
    const fresh = this.store.get(mission.id) ?? mission;
    if (run.status === "skipped") this.store.put({ ...fresh, lastSkipAt: at });
    if (run.status === "sent") this.store.put({ ...fresh, lastRunAt: at });
    this.publish(mission.expertId, mission.id);
    return entry;
  }

  /** A refused wake: one line in the mission's conversation (updated, not repeated) and a run row. */
  private refuse(mission: Mission, wake: MissionWake, why: string, scheduleId: string | null, limit?: MissionRun["limit"]): MissionRun {
    const sessionId = mission.sessionId && this.manager.view.sessions.has(mission.sessionId) ? mission.sessionId : null;
    if (sessionId) this.manager.sink.upsertItem(sessionId, { kind: "notice", id: `mission-refused:${mission.id}`, level: "info", text: why, at: this.now() });
    return this.record(mission, { wake, status: "refused", why, changes: [], scheduleId, requestId: null, sessionId: null, ...(limit ? { limit } : {}) });
  }

  // ── the precheck (no model) ────────────────────────────────────────────────────────────────────

  /** Look at the mission's watched places and compare with the last run's marks. Never throws. */
  private async look(mission: Mission): Promise<Look> {
    const before = this.store.baseline(mission.id);
    const baseline: MissionBaseline = { folders: { ...(before?.folders ?? {}) }, urls: { ...(before?.urls ?? {}) } };
    const changes: string[] = [];
    const notes: string[] = [];
    let changed = false, reached = 0, first = false;
    if (mission.precheck === "folder_changed") {
      const folders = mission.sources.filter((source): source is Extract<Watch, { kind: "folder" }> => source.kind === "folder");
      const budget = { hashed: 0 };
      for (const folder of folders) {
        const mark = await snapFolder(folder.path, budget);
        if (mark.missing) { notes.push(`폴더를 찾지 못함: ${shown(folder.path)}`); continue; }
        reached += 1;
        const previous = (before?.folders[folder.path] as FolderMark | undefined) ?? null;
        baseline.folders[folder.path] = mark;
        if (mark.truncated) notes.push(`폴더가 커서 앞쪽 일부만 살폈습니다: ${shown(folder.path)}`);
        if (!previous) { first = true; changed = true; continue; }
        const diff = diffFolder(previous, mark);
        if (!changeCount(diff)) continue;
        changed = true;
        const where = folders.length > 1 ? `${shown(folder.path)}/` : "";
        for (const kind of ["added", "changed", "removed"] as const) for (const name of diff[kind]) changes.push(changeLine(kind, where, shown(name)));
      }
      if (!reached) return { ok: false, why: notes.join(" / ") || "지켜보는 폴더가 없습니다." };
    } else if (mission.precheck === "url_changed") {
      for (const source of mission.sources) {
        if (source.kind !== "url") continue;
        const previous = (before?.urls[source.url] as UrlMark | undefined) ?? null;
        const result = await this.urls.check(source.url, previous);
        if (!result.ok) { notes.push(`${shown(source.url)}: ${result.why}`); continue; }
        reached += 1;
        baseline.urls[source.url] = result.mark;
        if (!previous) { first = true; changed = true; continue; }
        if (result.changed) { changed = true; changes.push(`- 바뀐 웹 페이지: ${shown(source.url)}`); }
      }
      if (!reached) return { ok: false, why: notes.join(" / ") || "살펴볼 웹 주소가 없습니다." };
    } else return { ok: true, changed: true, changes: [], note: null, baseline };
    const listed = changes.slice(0, CHANGES_LISTED);
    if (changes.length > listed.length) listed.push(`- 그 밖에 ${changes.length - listed.length}개 더`);
    if (first) notes.unshift("처음 살펴보는 곳이 있어 그곳은 바뀐 것을 따로 짚지 않았습니다.");
    return { ok: true, changed, changes: listed, note: notes.length ? notes.map((line) => `(${line})`).join("\n") : null, baseline };
  }

  /** A mission schedule's due tick: unchanged → skipped (recorded, `lastSkipAt`), nothing sent; changed → kept for `wake`. */
  private async precheck(schedule: Schedule): Promise<string | null> {
    const mission = schedule.mission ? this.store.get(schedule.mission.missionId) : null;
    this.pending.delete(schedule.id);
    if (!mission || this.refusal(mission, "schedule")) return null;
    // (F1) The limits first: a wake that may not go now is recorded (refused, or kept as the ONE pending wake) and the
    // schedule's occurrence is skipped with that line — nothing is looked at, nothing sent.
    const gate = this.gate(mission, "schedule");
    if (!gate.go) { this.held(mission, "schedule", gate, { scheduleId: schedule.id }); return gate.why; }
    if (mission.precheck === "none") return null;
    const look = await this.look(mission);
    if (!look.ok) {
      const why = SKIP_UNCHECKED(look.why);
      this.record(mission, { wake: "schedule", status: "skipped", why, changes: [], scheduleId: schedule.id, requestId: null, sessionId: null });
      return why;
    }
    if (!look.changed) {
      this.record(mission, { wake: "schedule", status: "skipped", why: SKIP_UNCHANGED, changes: [], scheduleId: schedule.id, requestId: null, sessionId: null });
      return SKIP_UNCHANGED;
    }
    this.pending.set(schedule.id, look);
    return null;
  }

  // ── waking ─────────────────────────────────────────────────────────────────────────────────────

  /** A mission schedule's send: the mission's request (what the precheck found), or the refusal (journal: rejected). */
  private async wake(schedule: Schedule, requestId: string): Promise<CommandReceipt> {
    const mission = schedule.mission ? this.store.get(schedule.mission.missionId) : null;
    if (!mission || mission.expertId !== schedule.mission?.expertId) throw new HttpError(409, "mission_missing", "그 상시 임무를 찾지 못했습니다.");
    const found = this.pending.get(schedule.id) ?? null;
    this.pending.delete(schedule.id);
    const refused = this.refusal(mission, "schedule");
    if (refused) {
      this.refuse(mission, "schedule", refused, schedule.id);
      if (this.manager.schedules.all().find((entry) => entry.id === schedule.id)?.enabled) this.manager.schedules.update(schedule.id, { enabled: false, offReason: this.offReason(mission) });
      throw new HttpError(409, "mission_off", refused);
    }
    // No precheck (or none kept): the run goes with what a fresh look says, without skipping.
    const look = found ?? (mission.precheck === "none" ? null : await this.look(mission));
    return this.dispatch(mission, "schedule", requestId, { look, scheduleId: schedule.id, newRun: schedule.policy?.mode === "new_run", source: "schedule" });
  }

  private offReason(mission: Mission): "mission_paused" | "mission_ended" | "expert_paused" | "retired" {
    const expert = this.expertOf(mission.expertId);
    if (!expert || expert.state === "retired") return "retired";
    return mission.state === "ended" ? "mission_ended" : mission.state === "paused" ? "mission_paused" : "expert_paused";
  }

  /** 지금 살펴보기 (the person at the PC): a run now, not skipped; the request names what changed if the mission checks. */
  async runNow(expertId: string, missionId: string): Promise<{ run: MissionRun; receipt: CommandReceipt }> {
    const mission = this.require(expertId, missionId);
    const refused = this.refusal(mission, "asked");
    if (refused) { this.refuse(mission, "asked", refused, null); throw new HttpError(409, "mission_off", refused); }
    // (F1) A person's own wake counts but is never refused by the day's number nor held by usage / a running run.
    const gate = this.gate(mission, "asked");
    if (!gate.go) { this.refuse(mission, "asked", gate.why, null, { kind: gate.kind, until: null }); throw new HttpError(409, "mission_limit", gate.why); }
    const look = mission.precheck === "none" ? null : await this.look(mission);
    const receipt = await this.dispatch(mission, "asked", `mission-${missionId}-${randomUUID()}`, { look, scheduleId: null, newRun: false, ...(gate.over ? { why: PERSON_TODAY_LINE(gate.today + 1) } : {}) });
    return { run: this.store.runs(missionId, 1)[0]!, receipt };
  }

  private grantFor(mission: Mission, expert: Expert): string | null {
    const subject = { expertId: expert.id, missionId: mission.id };
    if (mission.autonomy === "read_only") return this.grants.createGrant(MISSION_READ, subject, expert.homeWorkId, MISSION_READ_HASH);
    if (mission.autonomy === "draft") {
      const desk = this.manager.view.works.get(expert.homeWorkId)?.cwd ?? join(this.experts.root, expert.slug, DESK_DIR);
      return this.grants.createGrant({ ...MISSION_READ, files: { write: [desk], read: "anywhere" } }, subject, expert.homeWorkId, DRAFT_HASH);
    }
    const grant = mission.grantId ? this.grants.get(mission.grantId) : null;
    return grant && grant.state === "active" && grant.workId === expert.homeWorkId && "missionId" in grant.subject && grant.subject.missionId === mission.id ? grant.id : null;
  }

  /** Bind the run's conversation to the mission's grant: true when it is under it now. */
  private govern(mission: Mission, expert: Expert, sessionId: string): boolean {
    const grantId = this.grantFor(mission, expert);
    if (!grantId) return false;
    this.grants.bindSession(sessionId, grantId);
    return this.grants.governed(sessionId);
  }

  private request(mission: Mission, expert: Expert, wake: MissionWake, look: Look | null, material?: string | null) {
    const changes = look?.ok ? look.changes : [];
    const note = look ? (look.ok ? look.note : `(확인하지 못함: ${shown(look.why)})`) : null;
    return runRequest({ mission, expertName: expert.name, wake, changes: changes.map((line) => this.scrub(line)), changeNote: note ? this.scrub(note) : null,
      deskPath: this.manager.view.works.get(expert.homeWorkId)?.cwd ?? join(this.experts.root, expert.slug, DESK_DIR),
      projectTitle: (workId) => this.manager.view.works.get(workId)?.title ?? null, material });
  }

  /** Send the mission's request into its conversation (or a new one), under its grant, unattended, as the expert. */
  private async dispatch(mission: Mission, wake: MissionWake, requestId: string, run: { look: Look | null; scheduleId: string | null; newRun: boolean; source?: "schedule"; why?: string; files?: string[]; material?: string | null }): Promise<CommandReceipt> {
    const expert = this.experts.get(mission.expertId);
    const home = this.conversation(mission);
    const target = run.newRun ? this.makeConversation(expert, mission, " · 예약") : home;
    if (!this.govern(mission, expert, target.id)) {
      this.refuse(mission, wake, MISSION_NO_GRANT, run.scheduleId);
      throw new HttpError(409, "mission_grant", MISSION_NO_GRANT);
    }
    const text = this.request(mission, expert, wake, run.look, run.material);
    this.grants.markUnattended(requestId);
    const actor: RequestActor = { kind: "expert", expertId: expert.id, missionId: mission.id };
    const receipt = await this.manager.tasks.submit({ commandId: requestId, hostId: target.hostId, workspaceId: target.workspaceId!, sessionId: target.id, text, mode: "queue" }, run.source, undefined, actor);
    const changes = run.look?.ok ? run.look.changes : [];
    if (receipt.status === "rejected") {
      this.record(mission, { wake, status: "refused", why: receipt.detail ?? "보내지 못했습니다.", changes, scheduleId: run.scheduleId, requestId, sessionId: target.id });
      return receipt;
    }
    // The marks move on only with a run that went: a lost send looks again next time.
    if (run.look?.ok) this.store.setBaseline(mission.id, run.look.baseline);
    this.record(mission, { wake, status: "sent", why: run.why ?? null, changes, scheduleId: run.scheduleId, requestId, sessionId: target.id, today: this.sentToday(mission.id) + 1, ...(run.files?.length ? { files: run.files } : {}) });
    this.reportUse(mission);
    return receipt;
  }

  /** A signed outside event for a mission's conversation (event-hub.ts): the mission's request with the event as material. */
  private hubWake(command: SubmitCommand, workflowId: string): { command: SubmitCommand; actor: RequestActor } | { refused: string } | null {
    const mission = this.store.list().find((entry) => entry.sessionId === command.sessionId);
    if (!mission) return null;
    const refused = this.refusal(mission, "hub");
    if (refused) { this.refuse(mission, "hub", refused, null); return { refused }; }
    // (F1) Not now: refused (the day's number), or kept with the event's words as material for the ONE pending wake.
    const gate = this.gate(mission, "hub");
    if (!gate.go) { this.held(mission, "hub", gate, { material: command.text }); return { refused: gate.why }; }
    const expert = this.experts.get(mission.expertId);
    if (!this.govern(mission, expert, command.sessionId)) { this.refuse(mission, "hub", MISSION_NO_GRANT, null); return { refused: MISSION_NO_GRANT }; }
    this.grants.markUnattended(command.commandId);
    const text = this.request(mission, expert, "hub", null, command.text);
    this.record(mission, { wake: "hub", status: "sent", why: `외부 사건 (${shown(workflowId)})`, changes: [], scheduleId: null, requestId: command.commandId, sessionId: command.sessionId, today: this.sentToday(mission.id) + 1 });
    this.reportUse(mission);
    return { command: { ...command, text, profileId: null }, actor: { kind: "expert", expertId: expert.id, missionId: mission.id } };
  }

  /**
   * scripts/missions-check.ts only (WORKBENCH_MISSIONS_RIG=1, mission-http.ts): the mission's schedules that are on are
   * due now and the schedules tick once — the ordinary tick (precheck, journal, send), not a shortcut around it.
   */
  async rigTick(expertId: string, missionId: string): Promise<MissionView> {
    this.require(expertId, missionId);
    const now = this.now();
    for (const schedule of this.schedulesOf(missionId)) if (schedule.enabled) schedule.nextAt = now - 1;
    await this.manager.schedules.tick();
    return this.view(expertId, missionId);
  }


  // ── (F1) limits: the day's number, one run at a time per expert, the engine's usage, quiet missions ─────────

  /** Runs of this mission sent since local midnight. */
  private sentToday(missionId: string): number {
    const from = dayStart(this.now());
    return this.store.runs(missionId, 500).filter((run) => run.status === "sent" && run.at >= from).length;
  }

  /**
   * The mission's grant and its budget, or null. `make`: a read / draft mission's grant is made as a wake would (the
   * read fields only look: an id computed the same way, nothing written).
   */
  private budgetOf(mission: Mission, make = true): { grantId: string; budget: { maxRunsPerDay: number; maxConcurrent: number; maxSteps: number }; active: boolean } | null {
    const expert = this.expertOf(mission.expertId);
    if (!expert) return null;
    let grantId: string | null = null;
    const subject = { expertId: expert.id, missionId: mission.id };
    if (!make && mission.autonomy !== "within_grant") grantId = grantIdOf(subject, expert.homeWorkId, mission.autonomy === "read_only" ? MISSION_READ_HASH : DRAFT_HASH);
    else try { grantId = this.grantFor(mission, expert); } catch { grantId = null; }
    const grant = grantId ? this.grants.get(grantId) : null;
    if (!grant && !make && mission.autonomy !== "within_grant") return { grantId: grantId!, budget: (mission.autonomy === "read_only" ? MISSION_READ : READ_ONLY_DRAFT).budget, active: true };
    return grant ? { grantId: grant.id, budget: grant.budget, active: grant.state === "active" } : null;
  }

  /** A sent run of this expert's missions whose request is still queued or whose turn has not ended. */
  private expertBusy(expertId: string): boolean {
    const since = this.now() - BUSY_FOR_AT_MOST_MS;
    for (const mission of this.store.list(expertId)) {
      for (const run of this.store.runs(mission.id, 10)) {
        if (run.at < since) break;
        if (run.status !== "sent" || !run.requestId || !run.sessionId) continue;
        const session = this.manager.view.sessions.get(run.sessionId);
        if (!session || session.archivedAt) continue;
        if (session.queued.some((entry) => entry.id === run.requestId)) return true;
        const items = this.manager.items(run.sessionId).items;
        const started = items.some((item) => item.id === `user:${run.requestId}`);
        const ended = items.some((item) => item.kind === "turnEnd" && item.requestId === run.requestId);
        if (started && !ended && session.status !== "idle" && session.status !== "error") return true;
      }
    }
    return false;
  }

  private providerOf(mission: Mission): Provider | null {
    const session = mission.sessionId ? this.manager.view.sessions.get(mission.sessionId) : undefined;
    if (session) return session.provider;
    const expert = this.expertOf(mission.expertId);
    if (!expert) return null;
    try { return this.manager.profiles.get(expert.profileId).provider ?? this.experts.defaultEngine(); } catch { return null; }
  }

  /**
   * The limits, in order: the grant (not in force → refused), the day's number (refused; a person's own wake goes and
   * is counted), then for wakes nobody asked for at this moment: a run of the same expert still going (folded), the
   * engine's 5-hour usage (postponed to its reset), a quiet streak (postponed to the lengthened interval).
   */
  private gate(mission: Mission, wake: MissionWake, now = this.now()): Gate {
    if (!this.limitStore) return { go: true, today: 0, over: false };
    const today = this.sentToday(mission.id);
    const budget = this.budgetOf(mission);
    const person = wake === "asked";
    if (budget && !budget.active) return { go: false, kind: "budget", why: "허락 범위가 지금 쓰이지 않는 상태입니다(만료되었거나 멈춤).", until: null, refused: true };
    const over = Boolean(budget && today >= budget.budget.maxRunsPerDay);
    if (over && !person) return { go: false, kind: "budget", why: BUDGET_WAKE_LINE(budget!.budget.maxRunsPerDay), until: null, refused: true };
    if (person) return { go: true, today, over };
    if (this.expertBusy(mission.expertId)) return { go: false, kind: "busy", why: FOLDED_LINE, until: null, refused: false };
    const provider = this.providerOf(mission);
    const full = provider ? usageFull(this.usage(provider), now) : null;
    if (full) return { go: false, kind: "usage", why: `${usageLine(full, now)} 그때 한 번 살펴봅니다.`, until: usageUntil(full, now), refused: false };
    const quiet = quietGap(this.store.runs(mission.id, 50));
    if (quiet && now < quiet.last + quiet.gapMs) {
      const until = quiet.last + quiet.gapMs;
      return { go: false, kind: "quiet", why: `${quietLine(quiet)} 다음 살펴보기: ${clockLine(until, now)}.`, until, refused: false };
    }
    return { go: true, today, over: false };
  }

  /**
   * A wake that may not go now: refused (a run row with the reason, nothing kept), or kept as the mission's ONE pending
   * wake — a second one is folded into it (its count, its files), never queued.
   */
  private held(mission: Mission, wake: MissionWake, gate: Extract<Gate, { go: false }>, extra: { scheduleId?: string | null; files?: string[]; material?: string | null }) {
    if (gate.refused) { this.refuse(mission, wake, gate.why, extra.scheduleId ?? null, { kind: gate.kind, until: null }); return; }
    const store = this.limitStore!;
    const kept = store.pending(mission.id);
    if (kept && !kept.sending) {
      const files = [...new Set([...kept.files, ...(extra.files ?? [])])].slice(0, WAKE_FILES);
      const until = kept.until === null || gate.until === null ? (kept.until ?? gate.until) : Math.max(kept.until, gate.until);
      const next: PendingWake = { ...kept, files, folded: kept.folded + 1, until, kind: gate.kind, why: gate.why, material: extra.material ?? kept.material };
      store.putPending(next);
      store.updateRun(kept.rowId, (run) => ({ ...run, why: gate.why, limit: { kind: gate.kind, until, folded: next.folded }, ...(files.length ? { files } : {}) }));
      this.publish(mission.expertId, mission.id);
      return;
    }
    const row = this.record(mission, { wake, status: "skipped", why: gate.why, changes: [], scheduleId: extra.scheduleId ?? null, requestId: null, sessionId: null,
      limit: { kind: gate.kind, until: gate.until }, ...(extra.files?.length ? { files: extra.files.slice(0, WAKE_FILES) } : {}) });
    if (kept?.sending) return; // the one being sent covers it
    store.putPending({ missionId: mission.id, wake, kind: gate.kind, why: gate.why, until: gate.until, requestId: `mission-${mission.id}-w-${randomUUID()}`,
      files: (extra.files ?? []).slice(0, WAKE_FILES), material: extra.material ? extra.material.slice(0, 60_000) : null, scheduleId: extra.scheduleId ?? null, folded: 0, rowId: row.id, createdAt: this.now(), sending: false });
  }

  /**
   * Kept wakes whose time came (and whose expert is free) go now, each ONCE: asked again through the limits (a wake that
   * is still not allowed stays kept, a day's number now used up refuses it), `sending` written before the request.
   * After a restart a wake that was being sent is looked up by its request id in the receipts: found → it went (or its
   * outcome is unknown: never sent again); not found → sent now, once.
   */
  firePending(): Promise<void> {
    if (!this.limitStore) return Promise.resolve();
    if (this.firing) return this.firing;
    this.firing = (async () => {
      try {
        for (const kept of this.limitStore!.allPending()) await this.fireOne(kept).catch(() => undefined);
      } finally { this.firing = null; }
    })();
    return this.firing;
  }

  private async fireOne(kept: PendingWake) {
    const store = this.limitStore!;
    const mission = this.store.get(kept.missionId);
    if (!mission) { store.dropPending(kept.missionId); return; }
    if (kept.sending) {
      const receipt = this.manager.tasks.receipt(kept.requestId);
      if (receipt) {
        if (!this.store.runs(mission.id, 50).some((run) => run.requestId === kept.requestId && run.status === "sent")) {
          this.record(mission, { wake: kept.wake, status: "sent", why: "게이트웨이가 다시 켜진 뒤 확인함: 이미 보낸 요청입니다(다시 보내지 않음).", changes: [], scheduleId: kept.scheduleId, requestId: kept.requestId, sessionId: receipt.sessionId });
        }
        store.dropPending(mission.id);
        return;
      }
    } else {
      const refused = this.refusal(mission, kept.wake === "asked" ? "asked" : kept.wake);
      if (refused) { store.dropPending(mission.id); this.refuse(mission, kept.wake, refused, kept.scheduleId); return; }
      if (kept.until !== null && kept.until > this.now()) return;
      const gate = this.gate(mission, kept.wake);
      if (!gate.go) {
        if (gate.refused) { store.dropPending(mission.id); this.refuse(mission, kept.wake, gate.why, kept.scheduleId, { kind: gate.kind, until: null }); return; }
        if (gate.kind !== kept.kind || gate.until !== kept.until) {
          store.putPending({ ...kept, kind: gate.kind, why: gate.why, until: gate.until });
          store.updateRun(kept.rowId, (run) => ({ ...run, why: gate.why, limit: { kind: gate.kind, until: gate.until, folded: kept.folded } }));
          this.publish(mission.expertId, mission.id);
        }
        return;
      }
      store.putPending({ ...kept, sending: true });
    }
    // Decided: it goes now (the precheck looks again; nothing changed meanwhile → recorded as skipped, nothing sent).
    const look = mission.precheck === "none" ? null : await this.look(mission);
    if (look?.ok && !look.changed && !kept.files.length && !kept.material) {
      store.dropPending(mission.id);
      this.record(mission, { wake: kept.wake, status: "skipped", why: SKIP_UNCHANGED, changes: [], scheduleId: kept.scheduleId, requestId: null, sessionId: null });
      return;
    }
    const files = kept.files.map((path) => `- 새로 들어온 파일: ${shown(path)}`);
    const merged: Look | null = files.length ? { ok: true, changed: true, changes: [...files, ...(look?.ok ? look.changes : [])].slice(0, CHANGES_LISTED), note: look?.ok ? look.note : null, baseline: look?.ok ? look.baseline : (this.store.baseline(mission.id) ?? { folders: {}, urls: {} }) } : look;
    try {
      await this.dispatch(mission, kept.wake, kept.requestId, { look: merged, scheduleId: kept.scheduleId, newRun: false, files: kept.files, material: kept.material,
        why: kept.folded ? `미뤄 둔 살펴보기 (그사이 ${kept.folded}번 더 모아 한 번으로)` : "미뤄 둔 살펴보기" });
    } finally { store.dropPending(mission.id); }
  }

  /** (F3) The folder watcher: new files in a watched folder of an active mission that wakes on `folder` — ONE wake. */
  async folderWake(missionId: string, files: string[]): Promise<"sent" | "kept" | "refused"> {
    const mission = this.store.get(missionId);
    if (!mission) return "refused";
    const refused = this.refusal(mission, "folder");
    if (refused) return "refused";
    const named = [...new Set(files)].slice(0, WAKE_FILES);
    const gate = this.gate(mission, "folder");
    if (!gate.go) { this.held(mission, "folder", gate, { files: named }); return gate.refused ? "refused" : "kept"; }
    const look = mission.precheck === "none" ? null : await this.look(mission);
    const lines = named.map((path) => `- 새로 들어온 파일: ${shown(path)}`);
    if (files.length > named.length) lines.push(`- 그 밖에 ${files.length - named.length}개 더`);
    const merged: Look = { ok: true, changed: true, changes: [...lines, ...(look?.ok ? look.changes.filter((line) => !lines.includes(line)) : [])].slice(0, CHANGES_LISTED + 1), note: look?.ok ? look.note : null,
      baseline: look?.ok ? look.baseline : (this.store.baseline(mission.id) ?? { folders: {}, urls: {} }) };
    try {
      await this.dispatch(mission, "folder", `mission-${missionId}-f-${randomUUID()}`, { look: merged, scheduleId: null, newRun: false, files: named });
      return "sent";
    } catch { return "refused"; }
  }

  /** The grant's use as the broker counts it (runs today, one at a time), only when it changed; clamped to the budget. */
  private reportUse(mission: Mission) {
    const budget = this.budgetOf(mission);
    if (!budget) return;
    const usage = clampUsage({ runsToday: this.sentToday(mission.id), concurrent: this.expertBusy(mission.expertId) ? 1 : 0, steps: 0 }, budget.budget);
    const key = JSON.stringify(usage);
    if (this.reported.get(budget.grantId) === key) return;
    this.reported.set(budget.grantId, key);
    try { this.grants.reportUsage(budget.grantId, usage); } catch { this.reported.delete(budget.grantId); }
  }

  /** (G) What the limits say about this mission now. */
  limits(mission: Mission): MissionLimits {
    const runs = this.store.runs(mission.id, 50);
    const budget = this.budgetOf(mission, false);
    const refused = runs.find((run) => run.status === "refused");
    const kept = this.limitStore?.pending(mission.id) ?? null;
    const quiet = quietGap(runs);
    return {
      today: this.sentToday(mission.id),
      perDay: budget?.budget.maxRunsPerDay ?? null,
      lastRefusal: refused ? { at: refused.at, why: refused.why ?? "", kind: refused.limit?.kind ?? null } : null,
      pending: kept ? { at: kept.until, kind: kept.kind, why: kept.why, wake: kept.wake, files: kept.files, folded: kept.folded } : null,
      quiet: quiet ? { gapMs: quiet.gapMs, runs: quiet.runs, line: quietLine(quiet) } : null,
      watches: mission.wakeOn.includes("folder") ? this.watchStates(mission.id) : [],
    };
  }

  /** (F3) A line in the mission's conversation from the folder watcher (one per folder, updated not repeated). */
  watchNotice(missionId: string, id: string, text: string) {
    const mission = this.store.get(missionId);
    if (mission?.sessionId && this.manager.view.sessions.has(mission.sessionId)) this.manager.sink.upsertItem(mission.sessionId, { kind: "notice", id, level: "info", text: this.scrub(text), at: this.now() });
    if (mission) this.publish(mission.expertId, mission.id);
  }

  /** (F3) The active missions that wake on a folder, with their folders (the watcher reads it). */
  watched(): { missionId: string; folders: string[] }[] {
    return this.store.list().filter((mission) => mission.state === "active" && mission.wakeOn.includes("folder") && !this.refusal(mission, "folder"))
      .map((mission) => ({ missionId: mission.id, folders: mission.sources.filter((source): source is Extract<Watch, { kind: "folder" }> => source.kind === "folder").map((source) => source.path) }))
      .filter((entry) => entry.folders.length > 0);
  }

  // ── what the messenger remote reads ────────────────────────────────────────────────────────────

  private directory() {
    return this.experts.list().map((expert) => ({
      id: expert.id, name: expert.name, state: expert.state,
      missions: this.store.list(expert.id).filter((mission) => mission.state !== "ended").map((mission) => ({ purpose: mission.purpose, state: mission.state })),
    }));
  }
}
