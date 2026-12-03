import { randomUUID } from "node:crypto";
import type { Expert, ExpertDraft, ExpertInput, GrantDraft, GrantSubject, Mission, MissionInput, ProposalRevision, ProvisionOperation, ProvisionStepName, Schedule, ScheduleWhen, WorkbenchEvent } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { provisionId } from "./hash.ts";
import { ProvisionFault, type FaultPoint } from "./provision-service.ts";
import type { BotStore } from "./store.ts";

// 전문가 만들기 (0.5.7 C4): from ONE approved `new_expert` revision to exactly one expert (its role note, its profile,
// its place) and its standing missions with their schedules — or, for a plan with `expert.expertId` (entrance C, or a
// "mission more" from entrance A), exactly those missions added to that expert and nothing else. The same machinery as
// a team's provisioning (bots/provision-service.ts): the operation's id is `provisionId(proposalId, hash)`, it lives in
// the same `provisions` table, every id is decided and recorded BEFORE anything is made, each step first looks at
// what exists and only then makes what is missing, and a restart goes on from the first step not done.
//
// Steps: `expert` (create with the decided id; an expert with that id already there is done) → `missions` (each mission
// with its decided id, then its schedule, then the schedule's on/off as the plan says: off unless the plan says on AND
// the approved revision's readiness passed; a within-grant mission gets its grant). Nothing here calls a model.

export type ExpertMakerHooks = {
  experts: {
    exists(id: string): boolean;
    create(input: ExpertInput, fixedId: string): Expert;
    get(id: string): Expert | null;
  };
  missions: {
    get(id: string): Mission | null;
    create(expertId: string, input: MissionInput, fixedId: string): Mission;
    schedules(missionId: string): Schedule[];
    addSchedule(expertId: string, missionId: string, when: ScheduleWhen): Schedule;
    setEnabled(scheduleId: string, enabled: boolean): void;
    attachGrant?(missionId: string, grantId: string): void;
  };
  /** (0.5.8 52a) The plan's 먼저 말 거는 빈도 applied to the expert it made (talk-wire.ts sets it; absent: 부를 때만). */
  talkFrequency?: (expertId: string, frequency: import("@workbench/contracts").TalkFrequency) => void;
  /** The broker's grant for a within-grant mission (idempotent on subject and hash). */
  createGrant?: (draft: GrantDraft, subject: GrantSubject, workId: string, revisionHash: string) => string;
};

export type ExpertMakerOptions = {
  bots: BotStore;
  transaction: <T>(run: () => T) => T;
  publish: (event: WorkbenchEvent) => void;
  hooks: ExpertMakerHooks;
  now?: () => number;
  fault?: (step: ProvisionStepName, point: FaultPoint) => void;
};

/** The steps of an expert operation (a team's operation has `work` first). */
export const isExpertOperation = (operation: Pick<ProvisionOperation, "steps">) => operation.steps[0]?.name === "expert" || operation.steps[0]?.name === "missions";

class NeedsPerson extends Error {}

export class ExpertMaker {
  private readonly options: ExpertMakerOptions;
  private readonly driving = new Map<string, Promise<ProvisionOperation>>();
  constructor(options: ExpertMakerOptions) { this.options = options; }

  /** (0.5.8 52a, talk-wire.ts) How the plan's 먼저 말 거는 빈도 is applied to the expert made. */
  setTalkFrequency(apply: ExpertMakerHooks["talkFrequency"]) { this.options.hooks.talkFrequency = apply; }

  private get store() { return this.options.bots.provisions; }
  private get hooks() { return this.options.hooks; }
  private now() { return this.options.now?.() ?? Date.now(); }
  private fault(step: ProvisionStepName, point: FaultPoint) { this.options.fault?.(step, point); }
  private changed(proposalId: string) { this.options.publish({ type: "bots.changed", proposalId, workId: null }); }

  /** The approved `new_expert` revision of a proposal. */
  private approved(proposalId: string): { revision: ProposalRevision & { expert: ExpertDraft }; id: string } {
    const record = this.options.bots.record(proposalId);
    if (!record) throw new HttpError(404, "proposal_missing", "제안을 찾지 못했습니다.");
    if (!["approved", "provisioning", "active"].includes(record.state) || !record.approvedHash) throw new HttpError(409, "proposal_not_approved", "승인한 제안만 만들 수 있습니다.");
    const revision = this.options.bots.revisions(proposalId).find((entry) => entry.hash === record.approvedHash);
    if (!revision) throw new HttpError(409, "proposal_revision_missing", "승인한 판을 찾지 못했습니다.");
    if (revision.kind !== "new_expert" || !revision.expert) throw new HttpError(409, "proposal_kind", "전문가 계획이 아닙니다.");
    return { revision: revision as ProposalRevision & { expert: ExpertDraft }, id: provisionId(proposalId, record.approvedHash) };
  }

  /** Starts (or goes on with) making the expert of an approved plan. The same approval is the same operation. */
  async start(proposalId: string): Promise<ProvisionOperation> {
    const { revision, id } = this.approved(proposalId);
    if (!this.store.get(id)) {
      const expert = revision.expert;
      if (expert.expertId && !this.hooks.experts.exists(expert.expertId)) throw new HttpError(404, "expert_missing", "임무를 더할 전문가를 찾지 못했습니다.");
      // Every id is decided here and recorded with the operation, before anything is made.
      const expertId = expert.expertId ?? randomUUID();
      const missionIds = Object.fromEntries(expert.missions.map((_mission, index) => [String(index), randomUUID()]));
      const steps: ProvisionStepName[] = expert.expertId ? ["missions"] : ["expert", "missions"];
      const at = this.now();
      this.options.transaction(() => {
        const opened = this.store.open({ id, proposalId, revisionHash: revision.hash, workId: "", at, steps, made: { expert: { expertId }, missions: { expertId, ...missionIds } } });
        if (opened.made) this.options.bots.setState(proposalId, "provisioning", at);
      });
      this.changed(proposalId);
    }
    return this.drive(id);
  }

  /** 다시 시도, and the gateway's start (an operation that was running goes on). */
  drive(id: string): Promise<ProvisionOperation> {
    const running = this.driving.get(id);
    if (running) return running;
    const promise = this.run(id).finally(() => this.driving.delete(id));
    this.driving.set(id, promise);
    return promise;
  }

  private get(id: string) {
    const operation = this.store.get(id);
    if (!operation) throw new HttpError(404, "provision_missing", "생성 작업을 찾지 못했습니다.");
    return operation;
  }

  private async run(id: string): Promise<ProvisionOperation> {
    let operation = this.get(id);
    if (operation.state === "completed" || operation.state === "failed") return operation;
    if (operation.state === "needs_person") { this.store.update(id, { state: "running", problem: null }, this.now()); operation = this.get(id); }
    const { revision } = this.approved(operation.proposalId);
    try {
      for (const step of operation.steps) {
        if (step.state === "done") continue;
        const current = this.get(id);
        if (current.steps.find((entry) => entry.name === step.name)!.state !== "doing") this.store.step(id, step.name, { state: "doing" }, this.now());
        this.fault(step.name, "before");
        if (step.name === "expert") this.stepExpert(this.get(id), revision);
        else if (step.name === "missions") this.stepMissions(this.get(id), revision);
        this.fault(step.name, "after");
      }
    } catch (error) {
      if (error instanceof ProvisionFault) throw error;
      const line = error instanceof NeedsPerson || error instanceof HttpError ? error.message : `만드는 중 문제가 생겼습니다: ${error instanceof Error ? error.message : String(error)}`;
      this.store.update(id, { state: "needs_person", problem: line }, this.now());
      this.changed(operation.proposalId);
      return this.get(id);
    }
    this.options.transaction(() => {
      const at = this.now();
      this.store.update(id, { state: "completed", problem: null }, at);
      const record = this.options.bots.record(operation.proposalId);
      if (record && record.state !== "active") this.options.bots.setState(operation.proposalId, "active", at);
    });
    this.changed(operation.proposalId);
    return this.get(id);
  }

  private expertIdOf(operation: ProvisionOperation): string {
    const id = operation.steps.find((step) => step.name === "missions")?.made.expertId ?? operation.steps.find((step) => step.name === "expert")?.made.expertId;
    if (!id) throw new NeedsPerson("만들 전문가의 id가 기록에 없습니다.");
    return id;
  }

  // ── ① the expert ──────────────────────────────────────────────────────────────────────────

  private stepExpert(operation: ProvisionOperation, revision: ProposalRevision & { expert: ExpertDraft }) {
    const expertId = this.expertIdOf(operation);
    const expert = revision.expert;
    // Creation commits its recipient reservation before publishing its files and home.
    const made = this.hooks.experts.exists(expertId) ? this.hooks.experts.get(expertId)! : this.hooks.experts.create({ name: expert.name,
      provider: expert.provider, model: expert.model ?? null, effort: expert.effort ?? null, role: expert.role, skills: expert.skills }, expertId);
    this.options.transaction(() => {
      if (expert.talkFrequency && !expert.expertId) this.hooks.talkFrequency?.(made.id, expert.talkFrequency);
      this.fault("expert", "between");
      this.store.step(operation.id, "expert", { state: "done", made: { expertId: made.id, homeWorkId: made.homeWorkId } }, this.now());
    });
    this.changed(operation.proposalId);
  }

  // ── ② the missions, their schedules and grants ──────────────────────────────────────────────

  private stepMissions(operation: ProvisionOperation, revision: ProposalRevision & { expert: ExpertDraft }) {
    const expertId = this.expertIdOf(operation);
    const owner = this.hooks.experts.get(expertId);
    if (!owner) throw new NeedsPerson("전문가를 찾지 못했습니다(지웠을 수 있습니다).");
    if (owner.state === "retired") throw new NeedsPerson(`전문가 「${owner.name}」이 퇴역해 임무를 더하지 않았습니다. 다시 불러온 뒤 다시 시도해 주세요.`);
    const made = operation.steps.find((step) => step.name === "missions")!.made;
    const ready = revision.readiness.every((item) => item.ok);
    const notes: string[] = [];
    revision.expert.missions.forEach((draft, index) => {
      const missionId = made[String(index)];
      if (!missionId) throw new NeedsPerson("임무의 id가 기록에 없습니다.");
      const { schedule, ...input } = draft;
      // The mission and its conversation in one transaction with nothing else: a restart finds it by its decided id.
      let mission = this.hooks.missions.get(missionId);
      if (!mission) {
        mission = this.options.transaction(() => this.hooks.missions.create(expertId, input, missionId));
        if (index === 0) this.fault("missions", "between");
      }
      if (schedule) {
        let current = this.hooks.missions.schedules(missionId)[0] ?? null;
        if (!current) current = this.hooks.missions.addSchedule(expertId, missionId, schedule.when);
        const on = schedule.on === true && ready;
        if (current.enabled !== on) {
          // Turning on may be refused (the expert paused meanwhile): the schedule stays off and the line says so.
          try { this.hooks.missions.setEnabled(current.id, on); } catch (error) { notes.push(`임무 ${index + 1}의 예약을 켜지 못해 꺼 두었습니다: ${error instanceof Error ? error.message : String(error)}`); }
        }
        if (schedule.on && !ready) notes.push(`임무 ${index + 1}의 예약은 실행 준비가 다 되지 않아 꺼 두었습니다.`);
      }
      if (draft.autonomy === "within_grant" && !mission.grantId && this.hooks.createGrant && this.hooks.missions.attachGrant) {
        const grantId = this.hooks.createGrant(revision.grant, { expertId, missionId }, owner.homeWorkId, revision.hash);
        this.hooks.missions.attachGrant(missionId, grantId);
      }
    });
    this.store.step(operation.id, "missions", { state: "done", made: { ...made, expertId }, detail: notes.length ? notes.join(" ") : null }, this.now());
    this.changed(operation.proposalId);
  }
}

export { ProvisionFault };
