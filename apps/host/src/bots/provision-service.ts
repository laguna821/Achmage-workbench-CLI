import { createHash, randomUUID } from "node:crypto";
import { modelChoiceFor } from "@workbench/contracts";
import type {
  AgentProfile, CreateSessionRequest, CreateWorkRequest, GrantDraft, GrantSubject, ProjectNote, ProjectWrite, ProposalRevision, ProposalRole,
  ProvisionOperation, ProvisionStepName, Provider, Schedule, Session, Team, TeamMember, Work, WorkbenchEvent,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { Span } from "../project-note.ts";
import { provisionId } from "./hash.ts";
import { planMarkdown } from "./plan-markdown.ts";
import { placePlan } from "./provision-note.ts";
import type { StepRecord } from "./provision-store.ts";
import type { BotStore } from "./store.ts";

// 생성 작업 (0.5.7 B3, plan § 3.7) and 프로젝트 팀 (B4): from ONE approved proposal revision to exactly one project, one
// `## 작전지도` section in its note, one team, one conversation per member, then the grant and the first run through hooks
// later units provide. `id = provisionId(proposalId, hash)`: starting it again — a second press, a phone and the PC at
// once, a restart in the middle — is the same operation, wherever it stands.
//
// Every step first looks at what exists (is there a work with the decided id, does the note carry this hash's marker,
// does a team carry this operation, does each member have its conversation) and only then makes what is missing.
// What the gateway's database holds is made in the same transaction as the step's record; the note is a file, so its
// record is the marker line with the revision's hash inside the file itself. A step that cannot go on puts the
// operation in `needs_person` with one readable line; a note being edited (revision conflict, another editor) makes the
// step wait and try again — it never overwrites.

export type ExpertSettings = { provider: Provider; profileId: string | null; model?: string | null; effort?: string | null };

/**
 * What later units hand in (all optional; without them the operation still completes — see each step).
 * Every hook must be idempotent on its key: a restart may call it again for the same team and revision.
 */
export type ProvisionHooks = {
  reassignMember?: (team: Team, memberId: string, replacement: Team['members'][number] | undefined) => void;
  inspectMembers?: (team: Team, roles: ProposalRole[], memberId?: string) => Promise<import("@workbench/contracts").MemberToolReadiness[]>;
  /** Unit B2: the grant for the team; the same (subject, revisionHash) answers the same grant id. */
  createGrant?: (draft: GrantDraft, subject: GrantSubject, workId: string, revisionHash: string) => string | Promise<string>;
  /** Unit B2: a disbanded team's grant is revoked. */
  revokeGrant?: (grantId: string, reason: string) => void | Promise<void>;
  /** Unit B5: the first run of the approved plan for the team; the same (team.id, revision.hash) answers the same run id. */
  startRun?: (team: Team, revision: ProposalRevision) => string | null | Promise<string | null>;
  /** Unit C: how a lent expert works as this member (null: no such expert now → an ordinary member). */
  expertRunSettings?: (expertId: string, role: ProposalRole, workId: string) => ExpertSettings | null;
};

/** Where a fault is injected in tests: before a step's effect, between the effect and its record, after the record. */
export type FaultPoint = "before" | "between" | "after";
/** A thrown fault stands for the gateway dying there: nothing more is recorded. */
export class ProvisionFault extends Error {}

export type ProvisionManager = {
  enginePrefs?: Pick<import("../engine-prefs.ts").EnginePrefs, "modelDefault">;
  recheckTeamApprovals?(team: Team): Promise<void>;
  view: { works: ReadonlyMap<string, Work>; sessions: ReadonlyMap<string, Session> };
  createWork: (request: CreateWorkRequest, fixedId?: string) => Work;
  createSession: (workId: string, request: CreateSessionRequest, activate: boolean, modelDefault?: import("@workbench/contracts").ModelDefault | null) => Session;
  /** `expertId` (0.5.7 D2): a lent expert's member — the conversation is also marked as that expert's (`Session.expert`). */
  markTeamMember: (sessionId: string, teamMember: { teamId: string; memberId: string }, expertId?: string) => Session;
  profiles: { get: (id: string, provider?: Provider) => AgentProfile; saveTeamProfile: (teamId: string, id: string, input: { name: string; instructions: string }) => AgentProfile };
  schedules: { all: () => Schedule[]; update: (id: string, patch: { enabled?: boolean; offReason?: Schedule["offReason"] }) => Schedule };
};

export type ProvisionProjects = {
  note: (work: Work, snapshot?: boolean) => ProjectNote;
  initializeNote: (workId: string) => ProjectWrite;
  setProperty: (workId: string, key: string, values: string[] | null) => ProjectWrite;
  writePlanSpan: (workId: string, summary: string, span: (text: string) => Span | null, baseRevision: number | null) => ProjectWrite;
};

export type ProvisionOptions = {
  bots: BotStore;
  /** The gateway database's transaction (`Store.transaction`, which nests). */
  transaction: <T>(run: () => T) => T;
  manager: ProvisionManager;
  reviewCatalog?: () => Pick<import("@workbench/contracts").TeamReviewOptions, "hostId" | "engines">;
  projects: ProvisionProjects;
  publish: (event: WorkbenchEvent) => void;
  hooks?: ProvisionHooks;
  /** The plan as Markdown for the note (the proposals service names conversations and documents); default: planMarkdown. */
  planText?: (proposalId: string, revision: ProposalRevision, number: number) => string;
  now?: () => number;
  /** How long a step waits before trying the note again (doubles to 60 s). */
  retryMs?: number;
  fault?: (step: ProvisionStepName, point: FaultPoint) => void;
};

/** The note is being edited: try again later (never overwrite). */
class Wait extends Error {}
/** A person has to look: one readable line. */
class NeedsPerson extends Error {}

const LIVE_PROPOSAL = new Set(["approved", "provisioning", "active"]);
export const TEAM_RELEASED = "팀이 해산되어 이 팀원 대화는 자동 요청이나 다른 대화가 넘기는 일을 받지 않습니다. 직접 쓰는 것은 그대로 됩니다.";
/** 0.5.8 55a: a member's conversation after an approved amended plan dropped its role (kept, never deleted). */
export const MEMBER_LEFT = "이 일감에서 빠짐 — 고친 계획에 이 역할이 없어 자동 요청이나 다른 대화가 넘기는 일을 받지 않습니다. 대화는 지우지 않았고, 직접 쓰는 것은 그대로 됩니다.";

/** The role's text as the member's instructions (its own profile, marked as the team's). */
/** 0.5.8 55b: the run step's line for a team that came in a bundle (its first run starts from the receiver's request line). */
export const RUN_WAITS_FOR_REQUEST = "받은 팀은 첫 요청을 기다립니다 — 「무엇을 맡길까요」에 한 줄을 쓰면 시작합니다.";

export function memberInstructions(role: ProposalRole, title: string): string {
  const lines = [
    `프로젝트 「${title}」의 프로젝트 팀원 「${role.name}」입니다. 사람이 승인한 작전지도(프로젝트 노트의 「## 작전지도」)에 따라 일합니다.`,
    `맡은 책임: ${role.duty}`,
    `읽을 자료: ${role.reads}`,
    `남길 결과: ${role.leaves}`,
    role.when ? `일하는 때: ${role.when}` : "",
    `사람이 판단할 부분(직접 정하지 말고 물어볼 것): ${role.humanDecides}`,
    role.linksTo ? `다른 역할과의 연결: ${role.linksTo}` : "",
    "작전지도에 없는 일, 바깥으로 보내는 일(메일 · 메시지 · 게시 · 구매 · 프로젝트 밖 삭제)은 하지 말고 사람에게 물어보세요.",
  ];
  return lines.filter(Boolean).join("\n");
}

/** (C4) Making an expert from a `new_expert` plan (bots/expert-provision.ts): this service hands those operations over. */
export type ExpertOperations = { start(proposalId: string): Promise<ProvisionOperation>; drive(id: string): Promise<ProvisionOperation> };
const isExpertSteps = (operation: ProvisionOperation) => operation.steps[0]?.name === "expert" || operation.steps[0]?.name === "missions";

export class ProvisionService {
  private readonly options: ProvisionOptions;
  /** (C4) Set by the gateway once experts and missions exist; without it a `new_expert` plan is not made (501). */
  experts: ExpertOperations | null = null;
  private readonly driving = new Map<string, Promise<ProvisionOperation>>();
  private readonly timers = new Map<string, { timer: ReturnType<typeof setTimeout>; delay: number }>();
  private closed = false;
  hooks: ProvisionHooks;

  constructor(options: ProvisionOptions) {
    this.options = options;
    this.hooks = options.hooks ?? {};
  }

  private get store() { return this.options.bots.provisions; }
  private now() { return this.options.now?.() ?? Date.now(); }
  private changed(proposalId: string | null, workId: string | null, teamId: string | null = null) { this.options.publish({ type: "bots.changed", proposalId, workId, teamId }); }
  private fault(step: ProvisionStepName, point: FaultPoint) { this.options.fault?.(step, point); }

  get(id: string): ProvisionOperation {
    const operation = this.store.get(id);
    if (!operation) throw new HttpError(404, "provision_missing", "생성 작업을 찾지 못했습니다.");
    return operation;
  }

  teams(workId: string | null = null): Team[] { return this.store.teams(workId); }

  team(id: string): Team {
    const team = this.store.team(id);
    if (!team) throw new HttpError(404, "team_missing", "팀을 찾지 못했습니다.");
    return team;
  }

  async memberReadiness(teamId: string, memberId?: string) {
    const team = this.team(teamId);
    if (!this.hooks.inspectMembers) throw new HttpError(503, "team_readiness", "팀 도구 상태를 아직 확인할 수 없습니다.");
    const source = team.plan?.proposalId ?? team.proposalId;
    const hash = team.plan?.hash ?? (source ? this.options.bots.record(source)?.approvedHash : null);
    const roles = source && hash ? this.options.bots.revisions(source).find(revision => revision.hash === hash)?.roles : [];
    return this.hooks.inspectMembers(team, roles ?? [], memberId);
  }

  /** The approved revision of a proposal, its number, and the work it is for (null: a new project). */
  private approved(proposalId: string) {
    const record = this.options.bots.record(proposalId);
    if (!record) throw new HttpError(404, "proposal_missing", "제안을 찾지 못했습니다.");
    if (!LIVE_PROPOSAL.has(record.state) || !record.approvedHash) throw new HttpError(409, "proposal_not_approved", "승인한 제안만 만들 수 있습니다.");
    const revisions = this.options.bots.revisions(proposalId);
    const index = revisions.findIndex((revision) => revision.hash === record.approvedHash);
    if (index < 0) throw new HttpError(409, "proposal_revision_missing", "승인한 판을 찾지 못했습니다.");
    const revision = revisions[index]!;
    const target = revision.kind === "new_project" ? null : revision.targetWorkId ?? record.workId ?? null;
    if (revision.kind !== "new_project" && !target) throw new HttpError(409, "proposal_target", "팀을 둘 프로젝트가 정해지지 않았습니다.");
    return { record, revision, number: index + 1, target, id: provisionId(proposalId, record.approvedHash) };
  }

  /** The line refusing a second team for a project, or null. `id`: the operation asking (its own team is no refusal). */
  private teamRefusal(workId: string, id: string): string | null {
    const live = this.store.liveTeam(workId);
    if (live && live.provisionId !== id) {
      const title = (live.proposalId && this.options.bots.current(live.proposalId)?.revision.title) || "이름 없는 팀";
      return `이 프로젝트에는 이미 프로젝트 팀 「${title}」이 있습니다. 그 팀을 해산한 뒤에 새 팀을 꾸릴 수 있습니다.`;
    }
    if (this.store.runningFor(workId, id).length) return "이 프로젝트에 다른 팀을 만드는 중입니다. 그 일이 끝난 뒤에 다시 해 주세요.";
    return null;
  }

  /** Used by the approval list and checked again when the person approves. */
  teamCreationBlocker(proposalId: string, workId: string | null, revision: ProposalRevision): string | null {
    if (revision.kind === "new_project" || revision.kind === "new_expert") return null;
    const target = revision.targetWorkId ?? workId;
    return target ? this.teamRefusal(target, provisionId(proposalId, revision.hash)) : null;
  }

  reviewOptions(id: string, hash: string): import("@workbench/contracts").TeamReviewOptions {
    const revision = this.options.bots.revisions(id).find(entry => entry.hash === hash);
    if (!revision) throw new HttpError(409, "proposal_changed", "작전지도의 최신 판을 확인해 주세요.");
    const catalog = this.options.reviewCatalog?.() ?? { hostId: "local", engines: [] };
    const defaults = Object.fromEntries(revision.roles.map(role => {
      const expert = role.expertId ? this.hooks.expertRunSettings?.(role.expertId, role, revision.targetWorkId ?? "") : null;
      const provider = expert?.provider ?? role.provider;
      let profile: AgentProfile | null = null;
      const id = expert?.profileId ?? role.profileId;
      if (id) try { profile = this.options.manager.profiles.get(id, provider); } catch { /* missing profile falls back to the planned role */ }
      return [role.name, { provider, ...modelChoiceFor(expert ?? {}, profile, this.options.manager.enginePrefs?.modelDefault(provider)) }];
    }));
    return { ...catalog, defaults };
  }

  precheck(proposalId: string, hash: string) {
    const record = this.options.bots.record(proposalId);
    if (!record) return;
    const revision = this.options.bots.revisions(proposalId).find((entry) => entry.hash === hash);
    if (!revision) return;
    const refusal = this.teamCreationBlocker(proposalId, record.workId ?? null, revision);
    if (refusal) throw new HttpError(409, "team_exists", refusal);
  }

  /**
   * Starts (or goes on with) the provisioning of a proposal's approved revision. Idempotent: the same approval is the
   * same operation, and two calls at once share one run. Answers the operation as it stands after this run.
   */
  async start(proposalId: string, localAccess = false): Promise<ProvisionOperation> {
    if (this.expertKind(proposalId)) {
      if (!this.experts) throw new HttpError(501, "experts_off", "전문가 기능이 없어 전문가를 만들 수 없습니다.");
      return this.experts.start(proposalId);
    }
    return this.drive(this.reserveTeam(proposalId, localAccess).id);
  }

  reserveTeam(proposalId: string, localAccess = false): ProvisionOperation {
    const { revision, target, id } = this.approved(proposalId);
    let operation = this.store.get(id);
    if (!operation) {
      const workId = target ?? randomUUID();
      if (target) {
        const refusal = this.teamRefusal(target, id);
        if (refusal) throw new HttpError(409, "team_exists", refusal);
      }
      const at = this.now();
      operation = this.options.transaction(() => {
        const opened = this.store.open({ id, proposalId, revisionHash: revision.hash, workId, at,
          ...((revision.by.kind === "person" && revision.startReview ? revision.startReview.localAccess : localAccess) ? { made: { team: { localAccess: "owner" } } } : {}) });
        if (opened.made) this.options.bots.setState(proposalId, "provisioning", at);
        return opened.operation;
      });
      this.changed(proposalId, operation.workId);
    }
    return operation;
  }

  /** "다시 시도": an operation that waits for a person goes on from its first step not done. */
  async retry(id: string): Promise<ProvisionOperation> {
    const operation = this.get(id);
    if (isExpertSteps(operation)) {
      if (!this.experts) throw new HttpError(501, "experts_off", "전문가 기능이 없어 전문가를 만들 수 없습니다.");
      return this.experts.drive(id);
    }
    return this.drive(id);
  }

  /** (C4) The approved revision of this proposal is an expert plan. */
  private expertKind(proposalId: string): boolean {
    const record = this.options.bots.record(proposalId);
    if (!record?.approvedHash) return false;
    return this.options.bots.revisions(proposalId).find((entry) => entry.hash === record.approvedHash)?.kind === "new_expert";
  }

  /** At the gateway's start: every operation that was running goes on (steps found `doing` are reconciled). */
  resumeAll(): Promise<ProvisionOperation[]> {
    return Promise.all(this.store.running().map((operation) => (isExpertSteps(operation) ? (this.experts ? this.experts.drive(operation.id) : Promise.resolve(operation)) : this.drive(operation.id)).catch(() => this.store.get(operation.id)!)));
  }

  close() {
    this.closed = true;
    for (const { timer } of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private drive(id: string): Promise<ProvisionOperation> {
    const running = this.driving.get(id);
    if (running) return running;
    const promise = this.run(id).finally(() => this.driving.delete(id));
    this.driving.set(id, promise);
    return promise;
  }

  private later(id: string) {
    if (this.closed) return;
    const previous = this.timers.get(id);
    if (previous) clearTimeout(previous.timer);
    const delay = Math.min((previous ? previous.delay * 2 : this.options.retryMs ?? 5_000), 60_000);
    const timer = setTimeout(() => { this.timers.delete(id); void this.drive(id).catch(() => undefined); }, delay);
    timer.unref?.();
    this.timers.set(id, { timer, delay });
  }

  private async run(id: string): Promise<ProvisionOperation> {
    let operation = this.get(id);
    if (operation.state === "completed" || operation.state === "failed") return operation;
    if (operation.state === "needs_person") {
      this.store.update(id, { state: "running", problem: null }, this.now());
      operation = this.get(id);
    }
    const context = this.approved(operation.proposalId);
    try {
      for (const step of operation.steps) {
        if (step.state === "done") continue;
        await this.runStep(this.get(id), step.name, context);
      }
    } catch (error) {
      if (error instanceof ProvisionFault) throw error;
      if (error instanceof Wait) {
        this.store.step(id, (this.get(id).steps.find((step) => step.state !== "done") ?? operation.steps[0]!).name, { state: "doing", detail: error.message }, this.now());
        this.changed(operation.proposalId, operation.workId);
        this.later(id);
        return this.get(id);
      }
      const line = error instanceof NeedsPerson || error instanceof HttpError ? error.message : `만드는 중 문제가 생겼습니다: ${error instanceof Error ? error.message : String(error)}`;
      this.store.update(id, { state: "needs_person", problem: line }, this.now());
      this.changed(operation.proposalId, operation.workId, this.get(id).teamId);
      return this.get(id);
    }
    const timer = this.timers.get(id);
    if (timer) { clearTimeout(timer.timer); this.timers.delete(id); }
    const done = this.get(id);
    this.options.transaction(() => {
      const at = this.now();
      this.store.update(id, { state: "completed", problem: null }, at);
      const team = done.teamId ? this.store.team(done.teamId) : null;
      if (team && team.state === "forming") this.store.saveTeam({ ...team, state: "active", updatedAt: at });
      const record = this.options.bots.record(done.proposalId);
      if (record && record.state !== "active") this.options.bots.setState(done.proposalId, "active", at);
    });
    this.changed(done.proposalId, done.workId, done.teamId);
    return this.get(id);
  }

  private mark(operation: ProvisionOperation, name: ProvisionStepName) {
    const step = operation.steps.find((entry) => entry.name === name)!;
    if (step.state !== "doing") this.store.step(operation.id, name, { state: "doing" }, this.now());
  }

  private done(operation: ProvisionOperation, name: ProvisionStepName, made: Record<string, string>, detail: string | null = null) {
    this.store.step(operation.id, name, { state: "done", made, detail }, this.now());
  }

  private async runStep(operation: ProvisionOperation, name: ProvisionStepName, context: ReturnType<ProvisionService["approved"]>) {
    this.mark(operation, name);
    this.fault(name, "before");
    switch (name) {
      case "work": this.stepWork(operation, context); break;
      case "note": this.stepNote(operation, context); break;
      case "team": this.stepTeam(operation, context); break;
      case "sessions": this.stepSessions(operation, context); break;
      case "grant": await this.stepGrant(operation, context); break;
      case "run": await this.stepRun(operation, context); break;
    }
    this.fault(name, "after");
  }

  // ── ① the project ─────────────────────────────────────────────────────────────────────────

  private stepWork(operation: ProvisionOperation, { revision }: ReturnType<ProvisionService["approved"]>) {
    const works = this.options.manager.view.works;
    if (revision.kind !== "new_project") {
      const work = works.get(operation.workId);
      if (!work) throw new NeedsPerson("팀을 둘 프로젝트를 찾지 못했습니다(지웠을 수 있습니다).");
      if (work.archivedAt) throw new NeedsPerson(`프로젝트 「${work.title}」을 보관해 두어 팀을 만들지 않았습니다. 보관에서 꺼낸 뒤 다시 시도해 주세요.`);
      this.fault("work", "between");
      this.done(operation, "work", { workId: work.id, attached: "1" });
      return;
    }
    const existing = works.get(operation.workId);
    if (existing) { this.done(operation, "work", { workId: existing.id, folder: existing.cwd }); return; }
    this.options.transaction(() => {
      // The person's default place for new projects, as 「새 프로젝트」 makes it (no folder given), with THIS id.
      const work = this.options.manager.createWork({ title: revision.title, titleSource: "user" }, operation.workId);
      this.fault("work", "between");
      this.done(operation, "work", { workId: work.id, folder: work.cwd });
    });
    this.changed(operation.proposalId, operation.workId);
  }

  // ── ② the note: properties (new project), then the plan as one guarded span ───────────────

  private stepNote(operation: ProvisionOperation, { revision, number }: ReturnType<ProvisionService["approved"]>) {
    const projects = this.options.projects;
    const work = this.options.manager.view.works.get(operation.workId);
    if (!work) throw new NeedsPerson("프로젝트를 찾지 못했습니다.");
    const guarded = <T>(run: () => T): T => {
      try { return run(); } catch (error) {
        if (error instanceof HttpError && (error.code === "note_changed" || error.code === "editor_busy")) throw new Wait("노트를 고치는 중이라 끝나기를 기다립니다. 덮어쓰지 않습니다.");
        if (error instanceof HttpError && error.code === "note_unreadable") throw new NeedsPerson("프로젝트 노트의 속성 부분이 읽히지 않아 작전지도를 넣지 않았습니다. 노트를 고친 뒤 다시 시도해 주세요.");
        throw error;
      }
    };
    let note = projects.note(work);
    if (note.problem) throw new NeedsPerson(`프로젝트 노트를 읽지 못했습니다: ${note.problem}`);
    const skipped: string[] = [];
    if (revision.kind === "new_project") {
      if (!note.exists) guarded(() => projects.initializeNote(work.id));
      // Each property once, only where the note has no such key yet: a value a person already wrote is never replaced.
      for (const [key, values] of Object.entries(revision.properties)) {
        note = projects.note(work);
        if (note.properties.some(([name]) => name === key)) continue;
        try { guarded(() => projects.setProperty(work.id, key, values.length ? values : null)); } catch (error) {
          if (error instanceof Wait || error instanceof NeedsPerson) throw error;
          skipped.push(`${key}(${error instanceof Error ? error.message : String(error)})`);
        }
      }
    }
    // Read as a snapshot: a change made outside the app is recorded first, so the base revision is the file as it is.
    note = projects.note(work, true);
    const plan = (this.options.planText ?? ((proposalId, value, at) => planMarkdown(value, { proposalId, number: at })))(operation.proposalId, revision, number);
    const lead = revision.kind === "new_project" ? `목표: ${revision.goal.replace(/\s+/g, " ").trim()}\n\n` : "";
    const place = placePlan(note.source ?? "", plan, revision.hash, lead);
    const detail = skipped.length ? `넣지 못한 속성: ${skipped.join(", ")}` : null;
    if (place.kind === "foreign") throw new NeedsPerson("노트에 사람이 쓴 「## 작전지도」 절이 이미 있어 덮어쓰지 않았습니다. 그 절의 제목을 바꾼 뒤 다시 시도해 주세요.");
    if (place.kind === "same") { this.done(operation, "note", { noteRevision: String(note.revision ?? ""), notePath: note.path }, detail); return; }
    const written = guarded(() => projects.writePlanSpan(work.id, place.replaced ? "작전지도 새 판" : "작전지도 넣음", (text) => {
      const now = placePlan(text, plan, revision.hash, lead);
      return now.kind === "write" ? now.span : null;
    }, note.exists ? note.revision : null));
    // The note is a file: its record is the marker with this hash inside it; a crash here is reconciled by reading it.
    this.fault("note", "between");
    this.done(operation, "note", { noteRevision: String(written.page.note.revision ?? ""), notePath: written.page.note.path }, detail);
  }

  // ── ③ the team ────────────────────────────────────────────────────────────────────────────

  private stepTeam(operation: ProvisionOperation, { record, revision }: ReturnType<ProvisionService["approved"]>) {
    const existing = this.store.teamOf(operation.id);
    if (existing) {
      this.options.transaction(() => { this.store.update(operation.id, { teamId: existing.id }, this.now()); this.done(operation, "team", { teamId: existing.id }); });
      return;
    }
    const at = this.now();
    const members: TeamMember[] = revision.roles.map((role) => ({ id: randomUUID(), name: role.name, ...(revision.by.kind === "person" && revision.startReview && role.startSettings ? { startSettings: role.startSettings, commonInstructions: revision.startReview.instructions, reviewedRole: { duty: role.duty, leaves: role.leaves } } : {}), profileId: null, expertId: role.expertId ?? null, provider: role.provider, sessionId: null, state: "active" }));
    const localAccess = operation.steps.find((step) => step.name === "team")?.made.localAccess === "owner";
    const team: Team = { ...(localAccess ? { localAccess: true } : {}), id: randomUUID(), workId: operation.workId, revision: 1, state: "forming", members, grantId: null, proposalId: record.id, createdAt: at, updatedAt: at, disbandedAt: null };
    this.options.transaction(() => {
      const refusal = this.teamRefusal(operation.workId, operation.id);
      if (refusal) throw new NeedsPerson(refusal);
      this.store.addTeam(team, operation.id);
      this.store.update(operation.id, { teamId: team.id }, at);
      this.fault("team", "between");
      this.done(operation, "team", { teamId: team.id });
    });
    this.changed(operation.proposalId, operation.workId, team.id);
  }

  // ── ④ one conversation per member, never shown in place of the person's ─────────────────────

  private stepSessions(operation: ProvisionOperation, { revision }: ReturnType<ProvisionService["approved"]>) {
    const manager = this.options.manager;
    let team = this.store.teamOf(operation.id);
    if (!team) throw new NeedsPerson("팀 기록을 찾지 못했습니다.");
    const work = manager.view.works.get(operation.workId);
    if (!work) throw new NeedsPerson("프로젝트를 찾지 못했습니다.");
    const notes: string[] = [];
    const made: Record<string, string> = {};
    let first = true;
    for (const member of team.members) {
      const role = revision.roles.find((entry) => entry.name === member.name);
      if (!role) throw new NeedsPerson(`팀원 「${member.name}」의 역할을 계획에서 찾지 못했습니다.`);
      const found = [...manager.view.sessions.values()].find((session) => session.teamMember?.teamId === team!.id && session.teamMember.memberId === member.id);
      if (found) {
        made[member.id] = found.id;
        if (member.sessionId !== found.id) {
          team = { ...team, members: team.members.map((entry) => (entry.id === member.id ? { ...entry, sessionId: found.id, profileId: found.profileId ?? entry.profileId } : entry)), updatedAt: this.now() };
          this.store.saveTeam(team);
        }
        continue;
      }
      // How this member works: a lent expert through its hook; else the role's profile, else a profile of its own.
      let provider: Provider = role.provider, profileId: string | null = null, model: string | null = null, effort: string | null = null;
      let lent: string | undefined;
      if (role.expertId) {
        const settings = this.hooks.expertRunSettings?.(role.expertId, role, work.id) ?? null;
        if (settings) { provider = settings.provider; profileId = settings.profileId; model = settings.model ?? null; effort = settings.effort ?? null; lent = role.expertId; }
        else notes.push(this.hooks.expertRunSettings ? `「${role.name}」: 빌려올 전문가를 찾지 못해 보통 팀원으로 만들었습니다.` : `「${role.name}」: 전문가 연결이 아직 없어 보통 팀원으로 만들었습니다.`);
      }
      if (!profileId && role.profileId) {
        try { manager.profiles.get(role.profileId, provider); profileId = role.profileId; } catch {
          notes.push(`「${role.name}」: 고른 역할 프로필을 쓸 수 없어 계획의 역할 설명으로 만들었습니다.`);
        }
      }
      if (member.startSettings) {
        const selected = member.startSettings.model;
        if (selected && this.options.reviewCatalog && !this.options.reviewCatalog().engines.find(engine => engine.provider === role.provider)?.models.some(entry => entry.id === selected && (!member.startSettings?.effort || entry.efforts.includes(member.startSettings.effort)))) {
          throw new NeedsPerson(`「${role.name}」의 승인된 모델·추론 강도를 현재 엔진에서 찾지 못했습니다. 엔진 연결을 확인한 뒤 다시 시도해 주세요.`);
        }
        if (provider !== role.provider) profileId = null;
        provider = role.provider;
        model = member.startSettings.model;
        effort = member.startSettings.effort;
      }
      const current = team;
      const session = this.options.transaction(() => {
        if (!profileId) profileId = manager.profiles.saveTeamProfile(current.id, `team-${current.id}-${member.id}`, { name: `${role.name} · 팀원`, instructions: memberInstructions(role, work.title) }).id;
        const created = manager.createSession(work.id, { provider, purpose: role.name.slice(0, 80), profileId, model, effort, access: "auto", ...(member.startSettings ? { browser: member.startSettings.browser } : {}) }, false, member.startSettings ? null : manager.enginePrefs?.modelDefault(provider));
        const marked = manager.markTeamMember(created.id, { teamId: current.id, memberId: member.id }, lent);
        team = { ...current, members: current.members.map((entry) => (entry.id === member.id ? { ...entry, sessionId: marked.id, profileId, provider } : entry)), updatedAt: this.now() };
        this.store.saveTeam(team);
        if (first) this.fault("sessions", "between");
        return marked;
      });
      first = false;
      made[member.id] = session.id;
    }
    this.done(operation, "sessions", made, notes.length ? notes.join(" ") : null);
    this.changed(operation.proposalId, operation.workId, team.id);
  }

  // ── ⑤ the grant and ⑥ the first run: later units' hooks ───────────────────────────────────

  private async stepGrant(operation: ProvisionOperation, { revision }: ReturnType<ProvisionService["approved"]>) {
    const team = this.store.teamOf(operation.id);
    if (!team) throw new NeedsPerson("팀 기록을 찾지 못했습니다.");
    if (operation.grantId) { this.done(operation, "grant", { grantId: operation.grantId }); return; }
    if (!this.hooks.createGrant) {
      this.options.transaction(() => {
        this.store.update(operation.id, { grantDraft: revision.grant, grantId: null }, this.now());
        this.fault("grant", "between");
        this.done(operation, "grant", {}, "허락 범위 없음 — 허락 범위 기능이 아직 없어 계획의 초안만 기록했습니다. 팀원 대화는 보통 대화처럼 묻습니다.");
      });
      return;
    }
    const grantId = await this.hooks.createGrant(revision.grant, { teamId: team.id }, operation.workId, revision.hash);
    this.options.transaction(() => {
      this.store.update(operation.id, { grantId, grantDraft: null }, this.now());
      this.store.saveTeam({ ...this.store.team(team.id)!, grantId, updatedAt: this.now() });
      this.fault("grant", "between");
      this.done(operation, "grant", { grantId });
    });
  }

  private async stepRun(operation: ProvisionOperation, { revision }: ReturnType<ProvisionService["approved"]>) {
    const team = this.store.teamOf(operation.id);
    if (!team) throw new NeedsPerson("팀 기록을 찾지 못했습니다.");
    if (operation.runId) { this.done(operation, "run", { runId: operation.runId }); return; }
    if (!this.hooks.startRun) {
      this.fault("run", "between");
      this.done(operation, "run", {}, "일감 기능이 아직 없어 첫 단계를 시작하지 않았습니다.");
      return;
    }
    const runId = await this.hooks.startRun(team, revision);
    // 0.5.8 55b (E1): a team that came in a bundle waits for the receiver's first request line (no run is started).
    if (runId === null) {
      this.fault("run", "between");
      this.done(operation, "run", {}, RUN_WAITS_FOR_REQUEST);
      return;
    }
    this.options.transaction(() => {
      this.store.update(operation.id, { runId }, this.now());
      this.fault("run", "between");
      this.done(operation, "run", { runId });
    });
  }

  // ── B4: disbanding ─────────────────────────────────────────────────────────────────────────

  /**
   * 팀 해산: members released; their conversations stay (readable, a person may still write; no automated or relayed
   * request: `releasedFor`); schedules of those conversations turned off with the reason; the grant revoked through
   * the hook. The project, its note, its journal and its conversations are not touched.
   */
  async setMemberAccess(teamId: string, id: string, access: "inherit" | "plan", revision: number): Promise<Team> {
    const current = this.options.transaction(() => {
      const team = this.team(teamId);
      const member = team.members.find(entry => entry.id === id && entry.state === "active");
      if (!member || team.state !== "active" || team.revision !== revision) throw new HttpError(409, "team_changed", "현재 팀과 팀원 권한을 다시 확인해 주세요.");
      this.store.saveTeam({ ...team, members: team.members.map(entry => entry.id === id ? { ...entry, accessOverride: access } : entry), revision: revision + 1, updatedAt: this.now() });
      return this.team(teamId);
    });
    this.changed(current.proposalId, current.workId, teamId);
    if (current.localAccess && access === "inherit") await this.options.manager.recheckTeamApprovals?.(current);
    return this.team(teamId);
  }

  async setLocalAccess(teamId: string, enabled: boolean, revision: number): Promise<Team> {
    const team = this.team(teamId);
    if (team.state !== "active" || team.revision !== revision) throw new HttpError(409, "team_changed", "팀 상태가 바뀌었습니다. 현재 팀을 다시 확인해 주세요.");
    if (Boolean(team.localAccess) !== enabled) {
      if (!this.store.setLocalAccess(teamId, enabled, revision, this.now())) throw new HttpError(409, "team_changed", "팀 상태가 바뀌었습니다.");
      this.changed(team.proposalId, team.workId, teamId);
    }
    const current = this.team(teamId);
    if (enabled) await this.options.manager.recheckTeamApprovals?.(current);
    return this.team(teamId);
  }

  removeMember(teamId: string, memberId: string, replacementId: string | null, revision: number) {
    const team = this.team(teamId);
    const member = team.members.find(entry => entry.id === memberId);
    if (!member || team.revision !== revision || member.state !== "active" || !["active", "paused"].includes(team.state)) throw new HttpError(409, "team_changed", "팀 구성이 바뀌었습니다. 다시 열어 주세요.");
    const replacement = team.members.find(entry => entry.id === replacementId && entry.id !== member.id && entry.state === "active");
    if (replacementId && !replacement) throw new HttpError(409, "member_needed", "현재 팀의 다른 팀원을 골라 주세요.");
    const session = member.sessionId ? this.options.manager.view.sessions.get(member.sessionId) : null;
    if (session && !["idle", "error"].includes(session.status)) throw new HttpError(409, "member_running", "팀원 대화를 먼저 멈춰 주세요.");
    if (!replacement && team.members.filter(entry => entry.state === "active").length < 2) throw new HttpError(409, "last_member", "마지막 팀원은 팀 해산으로 정리해 주세요.");
    this.options.transaction(() => {
      this.hooks.reassignMember?.(team, member.id, replacement);
      const next = team.members.map(entry => entry.id === member.id ? { ...entry, state: "released" as const, reassignedTo: replacement?.id,
        left: { at: this.now(), proposalId: team.proposalId, line: replacement ? "남은 단계 담당 · " + replacement.name : "팀에서 빠짐" } } : entry);
      this.store.saveTeam({ ...team, members: next, revision: revision + 1, updatedAt: this.now() });
      for (const schedule of this.options.manager.schedules.all()) if (schedule.enabled && schedule.sessionId === member.sessionId) this.options.manager.schedules.update(schedule.id, { enabled: false, offReason: "team_disbanded" });
    });
    this.changed(team.proposalId, team.workId, team.id);
    return this.team(teamId);
  }

  forgetTeam(teamId: string) {
    const team = this.team(teamId);
    if (team.state !== "disbanded") throw new HttpError(409, "team_active", "팀을 먼저 해산해 주세요.");
    this.store.forgetTeam(teamId);
    this.changed(team.proposalId, team.workId, team.id);
    return { ok: true };
  }

  async disband(teamId: string): Promise<Team> {
    const team = this.team(teamId);
    if (team.state === "disbanded") return team;
    const making = this.store.running().find((operation) => operation.teamId === teamId);
    if (making) throw new HttpError(409, "team_forming", "팀을 만드는 중입니다. 다 만든 뒤에 해산해 주세요.");
    const sessionIds = new Set(team.members.map((member) => member.sessionId).filter((id): id is string => Boolean(id)));
    for (const session of this.options.manager.view.sessions.values()) if (session.teamMember?.teamId === teamId) sessionIds.add(session.id);
    const at = this.now();
    const next: Team = { ...team, state: "disbanded", members: team.members.map((member) => ({ ...member, state: "released" })), revision: team.revision + 1, updatedAt: at, disbandedAt: at };
    this.options.transaction(() => {
      this.store.saveTeam(next);
      for (const schedule of this.options.manager.schedules.all()) {
        if (sessionIds.has(schedule.sessionId) && schedule.enabled) this.options.manager.schedules.update(schedule.id, { enabled: false, offReason: "team_disbanded" });
      }
    });
    if (team.grantId && this.hooks.revokeGrant) await this.hooks.revokeGrant(team.grantId, "팀 해산");
    this.changed(team.proposalId, team.workId, team.id);
    return this.team(teamId);
  }

  /** For SessionManager.releasedMember: why this member's conversation takes no automated request, or null. */
  releasedFor(session: Session): string | null {
    if (!session.teamMember) return null;
    const team = this.store.team(session.teamMember.teamId);
    if (!team || team.state === "disbanded") return TEAM_RELEASED;
    const member = team.members.find((entry) => entry.id === session.teamMember!.memberId);
    // 0.5.8 55a: a member an approved amended plan no longer has (its conversation kept, marked).
    if (member?.left) return MEMBER_LEFT;
    return !member || member.state === "released" ? TEAM_RELEASED : null;
  }

  /**
   * 0.5.8 55a (B3): the conversations of the roles an approved amended plan adds, made as provisioning makes a member's
   * (a lent expert's settings, the role's profile, else a team profile of its own; access 자동; never shown in place of
   * the person's). Idempotent over a kill: the member's id is derived from the team, the amendment and the role, and a
   * conversation already marked for that member is taken. The team row is NOT written here — the amend service writes it
   * in the same transaction as the run (a member made but not yet in the team takes no automated request).
   */
  amendMembers(team: Team, revision: ProposalRevision, key: string): TeamMember[] {
    const manager = this.options.manager;
    const work = manager.view.works.get(team.workId);
    if (!work) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
    const active = new Set(team.members.filter((member) => member.state === "active").map((member) => member.name));
    const made: TeamMember[] = [];
    for (const role of revision.roles) {
      if (active.has(role.name)) continue;
      const memberId = `m-${createHash("sha256").update(`${team.id}\0${key}\0${role.name}`).digest("hex").slice(0, 24)}`;
      const found = [...manager.view.sessions.values()].find((session) => session.teamMember?.teamId === team.id && session.teamMember.memberId === memberId);
      let provider: Provider = role.provider, profileId: string | null = null, model: string | null = null, effort: string | null = null;
      let lent: string | undefined;
      if (role.expertId) {
        const settings = this.hooks.expertRunSettings?.(role.expertId, role, work.id) ?? null;
        if (settings) { provider = settings.provider; profileId = settings.profileId; model = settings.model ?? null; effort = settings.effort ?? null; lent = role.expertId; }
      }
      if (found) { made.push({ id: memberId, name: role.name, profileId: found.profileId ?? profileId, expertId: lent ?? null, provider: found.provider, sessionId: found.id, state: "active" }); continue; }
      if (!profileId && role.profileId) { try { manager.profiles.get(role.profileId, provider); profileId = role.profileId; } catch { /* the role's own text below */ } }
      const session = this.options.transaction(() => {
        if (!profileId) profileId = manager.profiles.saveTeamProfile(team.id, `team-${team.id}-${memberId}`, { name: `${role.name} · 팀원`, instructions: memberInstructions(role, work.title) }).id;
        const created = manager.createSession(work.id, { provider, purpose: role.name.slice(0, 80), profileId, model, effort, access: "auto" }, false);
        return manager.markTeamMember(created.id, { teamId: team.id, memberId }, lent);
      });
      made.push({ id: memberId, name: role.name, profileId, expertId: lent ?? null, provider, sessionId: session.id, state: "active" });
    }
    return made;
  }
}

export type { StepRecord };
