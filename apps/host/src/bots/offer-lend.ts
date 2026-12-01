import type { AgentProfile, EvidenceRef, Expert, JournalEntry, MemoryCandidate, ProposalRole, RequestActor, Team, WorkflowRun } from "@workbench/contracts";
import type { ExpertSettings } from "./provision-service.ts";
import type { OfferStore } from "./offer-store.ts";

// 전문가 파견 (0.5.7 D2, plan § 2.2): an expert lent to a project team, and what comes back.
//
// Lending — provisioning asks `lendSettings` for a role that names an expert. A working (active) expert answers how the
// member's conversation is made: in the PROJECT (its folder; never the expert's own place), the role's engine, the
// expert's owned profile when it fits that engine. Provisioning then marks the conversation `teamMember` AND
// `expert` (sessions.ts markTeamMember): every request it gets carries the expert's run settings (its role note and
// memory block, admitted per request — bots/experts.ts runSettings), its two files stay protected as in any expert
// conversation, 전체 접근 is refused, and the team's grant governs it (createGrant binds every member's conversation).
// A paused or retired expert answers null (readiness has already said so, with a fix line).
//
// Lessons back — when a run ends `done`, for each lent expert ONE memory candidate per VERIFIED step of that member
// whose `workbench-team done` carried `--lesson`; evidence: the step's journal entry, its request, its outputs. Kept
// once per (run, step) in `offer_lessons`, so a second call, a restart or the start-up look offer nothing again. No
// lesson line, an unverified step, a member that is not a lent expert → nothing.

export type LendDeps = {
  expert: (id: string) => Expert | null;
  profile: (id: string) => AgentProfile | null;
};

export function lendSettings(deps: LendDeps) {
  return (expertId: string, role: ProposalRole): ExpertSettings | null => {
    const expert = deps.expert(expertId);
    if (!expert || expert.state !== "active") return null;
    const profile = deps.profile(expert.profileId);
    const fits = Boolean(profile && (!profile.provider || profile.provider === role.provider));
    return { provider: role.provider, profileId: fits ? profile!.id : null, model: fits ? profile!.model ?? null : null, effort: fits ? profile!.effort ?? null : null };
  };
}

export type LessonDeps = {
  store: OfferStore;
  team: (teamId: string) => Team | null;
  journal: (workId: string) => JournalEntry[];
  offer: (expertId: string, text: string, evidence: EvidenceRef[], by: RequestActor) => MemoryCandidate;
  runs: () => WorkflowRun[];
  now?: () => number;
};

export const LESSON_EVIDENCE = 10;

export class LessonsBack {
  private readonly deps: LessonDeps;
  constructor(deps: LessonDeps) { this.deps = deps; }

  /** One run that ended: what it offers (idempotent). Answers the candidates made now. */
  offered(run: WorkflowRun): MemoryCandidate[] {
    if (run.state !== "done") return [];
    const team = this.deps.team(run.teamId);
    if (!team) return [];
    const made: MemoryCandidate[] = [];
    let journal: JournalEntry[] | null = null;
    for (const step of run.steps) {
      const member = team.members.find((entry) => entry.id === step.memberId);
      const lesson = step.declared?.kind === "done" ? step.declared.lesson?.trim() : null;
      if (!member?.expertId || step.state !== "verified" || step.kind !== "work" || !lesson) continue;
      if (this.deps.store.lessonOf(run.id, step.id)) continue;
      journal ??= this.deps.journal(run.workId);
      const entry = journal.filter((item) => item.stepId === step.id && item.kind === "step_done").at(-1) ?? journal.filter((item) => item.stepId === step.id).at(-1) ?? null;
      const evidence: EvidenceRef[] = [
        ...(entry ? [{ kind: "external" as const, system: "업무일지", ref: `${run.workId}#${entry.id}` }] : []),
        ...(step.sessionId && step.declared?.requestId ? [{ kind: "item" as const, sessionId: step.sessionId, itemId: `user:${step.declared.requestId}` }] : []),
        ...step.outputs.filter((output) => output.path && output.sha256).map((output) => ({ kind: "file" as const, path: output.path!, sha256: output.sha256! })),
      ].slice(0, LESSON_EVIDENCE);
      let candidate: MemoryCandidate | null = null, result = "offered";
      try { candidate = this.deps.offer(member.expertId, lesson, evidence, { kind: "team", runId: run.id, stepId: step.id }); } catch (error) {
        result = `refused: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300);
      }
      // Recorded either way: a refusal (the expert retired, its waiting list full) is not tried again on every look.
      if (this.deps.store.recordLesson({ runId: run.id, stepId: step.id, expertId: member.expertId, candidateId: candidate?.id ?? null, result, at: this.deps.now?.() ?? Date.now() }) && candidate) made.push(candidate);
    }
    return made;
  }

  /** At the gateway's start: runs that ended done while nothing listened (a restart between the end and the offer). */
  resume(): number {
    let count = 0;
    for (const run of this.deps.runs()) if (run.state === "done") count += this.offered(run).length;
    return count;
  }
}
