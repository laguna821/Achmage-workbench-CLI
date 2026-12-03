import type { ProposalState, ProposalStep } from "./bots.ts";

// The plan's new shape (0.5.8 unit 51d, plan § 5 Z3 · Z4 and the baseline of Z1; rules 1, 8, 9, 10). Every field is
// OPTIONAL on the 0.5.7 draft types (bots.ts): a 0.5.7 revision has none of them and stays valid, hashes and renders
// exactly as before. The creator fills them; `planMarkdown` shows them ("아직 안 적음" when one is missing).
//
//   goalAsResult  the goal as a result — who comes to know what, what gets decided or delivered — beside the activity
//   use           쓰임: how far checks go (once / repeated / handed); later units scale their weight by it
//   today         how the person does this job now, in their own words, asked once (or "unknown": 모름) — the ledger's baseline
//   removed       what was removed or merged in today's way, and why (없앤 것 · 합친 것)
//   way           the rung of the answer ladder, cheapest first, and why a cheaper one does not do
//   steps[].nature / .why / .tool   what kind of work a step is, what it is there to prevent, the tool for a rule step

/** 쓰임 (Z4): a result used once, again and again, or handed to someone else / sent outside. */
export type PlanUse = "once" | "repeated" | "handed";
export const PLAN_USES: readonly PlanUse[] = ["once", "repeated", "handed"];
export const PLAN_USE_LABEL: Record<PlanUse, string> = { once: "한 번 쓰고 끝", repeated: "되풀이", handed: "남에게 넘김 · 바깥으로" };

/** What kind of work a step is (Z3 ③). Only `judgement` is a step the person must judge. */
export type StepNature = "rule" | "criteria" | "judgement";
export const STEP_NATURES: readonly StepNature[] = ["rule", "criteria", "judgement"];
export const STEP_NATURE_LABEL: Record<StepNature, string> = { rule: "규칙으로 맞고 틀림이 갈리는 일", criteria: "기준을 주면 되는 일", judgement: "내 안목이 드는 일" };

/**
 * The tool a `rule` step names: a bundled converter, a command inside the grant, or none (the engine does it). Running a
 * rule step without an engine turn is a later unit; here it is a field, its validation and its line in the plan.
 */
export type StepTool = { kind: "converter"; name: string } | { kind: "command"; line: string } | { kind: "none" };
export const NO_TOOL_LINE = "도구 없음 — 엔진이 함";

/** The answer ladder, cheapest first (Z3 ⑤, § 5.9). The last three are 0.5.7's three team shapes, same meaning. */
export type PlanRung = "remove" | "tool" | "skill" | "team" | "expert";
export const PLAN_LADDER: readonly PlanRung[] = ["remove", "tool", "skill", "team", "expert"];
export const PLAN_RUNG_LABEL: Record<PlanRung, string> = { remove: "없애기", tool: "도구 하나", skill: "있는 전문가에 스킬 하나", team: "이번만 쓰는 팀", expert: "새 전문가" };
/** The rungs that need no team: such a plan has no roles, is never provisioned, and ends as a line in the project note. */
export const NO_TEAM_RUNGS: readonly PlanRung[] = ["remove", "tool"];
export const NO_TEAM_LINE_PREFIX = "이 일은 팀 없이: ";

export type PlanWay = {
  rung: PlanRung;
  /** Why this rung. */
  why: string;
  /** Why the cheaper rungs do not do (required for every rung above `remove`). */
  notCheaper?: string;
  /** `remove` / `tool`: how the job is done without a team, one line (goes into the note after NO_TEAM_LINE_PREFIX). */
  instead?: string;
};

/** One thing removed from, or merged in, the way the job is done today. */
export type RemovedEntry = { what: string; how: "removed" | "merged"; why: string; into?: string };

/** The plan fields of 0.5.8 (all optional on `ProposalRevision`). */
export type PlanShape = {
  goalAsResult?: string;
  use?: PlanUse;
  /** The person's own steps today, or "unknown" (모름). */
  today?: string[] | "unknown";
  removed?: RemovedEntry[];
  way?: PlanWay;
};

/** The step fields of 0.5.8 (all optional on `ProposalStep`). */
export type StepShape = { nature?: StepNature; why?: string; tool?: StepTool };

/** The question the creator asks once for `today`. */
export const TODAY_QUESTION = "지금은 이 일을 어떻게 하시나요?";
/** Readiness (by rule) when the plan has more person-judgement steps than `today` has steps: a question, not a refusal. */
export const MORE_STEPS_QUESTION = "지금보다 내가 할 일이 늘어납니다 — 그래도 진행할까요?";
/** What the plan says for a 0.5.8 field the creator has not written yet. */
export const NOT_WRITTEN = "아직 안 적음";

/** Whether a revision carries any 0.5.8 field (a 0.5.7 revision renders and checks exactly as before). */
export function hasPlanShape(plan: PlanShape & { steps: (ProposalStep & StepShape)[] }): boolean {
  return plan.goalAsResult !== undefined || plan.use !== undefined || plan.today !== undefined || plan.removed !== undefined || plan.way !== undefined
    || plan.steps.some((step) => step.nature !== undefined || step.why !== undefined || step.tool !== undefined);
}

/** Whether the plan's answer needs no team (`remove` / `tool`). */
export const isNoTeam = (plan: PlanShape) => Boolean(plan.way && NO_TEAM_RUNGS.includes(plan.way.rung));

/**
 * The person's ledger from the plan, by rule (Z1's baseline): `today` — the steps the person does now (null: "모름";
 * undefined: not written); `withTeam` — the plan's steps where a person judges (nature `judgement`); `unmarked` — steps
 * without a nature (not counted); `noTeam` — the answer needs no team (the team never runs).
 */
export type PlanLedger = { today: number | null | undefined; withTeam: number; unmarked: number; noTeam: boolean };
export function planLedger(plan: PlanShape & { steps: (ProposalStep & StepShape)[] }): PlanLedger {
  return {
    today: plan.today === undefined ? undefined : plan.today === "unknown" ? null : plan.today.length,
    withTeam: plan.steps.filter((step) => step.nature === "judgement").length,
    unmarked: plan.steps.filter((step) => step.nature === undefined).length,
    noTeam: isNoTeam(plan),
  };
}

/**
 * Where the creator is called back to (re-entry points, § 5.9 "다시 불려 오는 때"); the conversation is the same creator.
 *   amend          남은 계획 고치기 — a running team's remaining plan; the material is the run so far (B3 applies it later)
 *   reframe        질문을 바꾼다 — from a repeat-guard stop; the step, its goal and what failed three times
 *   shorten        더 짧게 — after a repeated run; the material is handed in by the caller (Z5)
 *   tools-changed  도구가 바뀜 — after an engine / tool change (Z6)
 */
export type CreatorReentry = "amend" | "reframe" | "shorten" | "tools-changed";
export const CREATOR_REENTRIES: readonly CreatorReentry[] = ["amend", "reframe", "shorten", "tools-changed"];
export const CREATOR_REENTRY_LABEL: Record<CreatorReentry, string> = { amend: "남은 계획 고치기", reframe: "질문을 바꾼다", shorten: "다음에는 더 짧게", "tools-changed": "도구가 바뀐 뒤 다시 보기" };
export const isReentry = (entrance: unknown): entrance is CreatorReentry => CREATOR_REENTRIES.includes(entrance as CreatorReentry);

/** What a re-entry was started from (kept on the proposal for the unit that applies its approved revision). */
export type ReentryRef = { runId: string | null; stepId: string | null; teamId: string | null; proposalId: string | null };

/**
 * `POST /api/bots/creators` for a re-entry: `workId` or `runId` names the project; `lines` is the caller's material
 * (shorten: required; tools-changed: what changed; reframe: what failed, when the caller has it better than the record).
 */
export type ReentryStart = { entrance: CreatorReentry; workId?: string; runId?: string; stepId?: string; lines?: string[]; provider?: string; activate?: boolean };

/** `POST /api/bots/proposals/:id/accept` — a no-team answer taken: the line is in the project note, nothing is made. */
export type NoTeamAcceptance = {
  proposalId: string; hash: string; state: ProposalState;
  /** The line as written ("이 일은 팀 없이: …"). */
  line: string;
  /** Whether the project note holds it now; `problem` says why not (the acceptance stands; accepting again retries). */
  written: boolean;
  problem: string | null;
};
