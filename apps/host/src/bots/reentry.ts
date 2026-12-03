import { approvedTeamPlan, planRevision } from "./team-plan.ts";
import { randomUUID } from "node:crypto";
import { CREATOR_REENTRY_LABEL, STEP_STATE_LABEL, RUN_STATE_LABEL, type CreatorReentry, type ProjectProposal, type ProposalRevision, type Provider, type ReentryRef, type Session, type Work, type WorkflowRun } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { reentryRequest, reentryShownText, REENTRY_LIMITS, type EarlierAnswers, type ReentryMaterial } from "./creator.ts";
import type { BotServiceOptions, CreatorChannelTurn } from "./service.ts";
import type { BotStore } from "./store.ts";

// The creator called back (0.5.8 51d, plan § 5.9 "다시 불려 오는 때"): the same creator conversation kind, started from a
// running team (amend), a repeat-guard stop (reframe), a finished repeated run (shorten) or an engine change
// (tools-changed). Each gets the 0.5.7 + 0.5.8 instructions and its own paragraph (creator.ts `creatorBrief`), and a first
// request with its material framed as material. What it writes is a new proposal of the project with the entrance as its
// mark; its approved revision is NEVER provisioned here — applying an amended plan to a running run is a later unit (B3).
//
// And what every creator start reads first (rule 10, HC-17): the answers the person already gave in this project.

/** Puts a no-team answer's block into the project note; `written` false with a plain `problem` when it could not. */
export type NoteWriter = (work: Work, entry: { proposalId: string; hash: string; line: string; title: string }) => { written: boolean; problem: string | null };

const LIVE = new Set(["approved", "provisioning", "active"]);
const ENDED_RUN = new Set(["done", "failed", "cancelled"]);

/**
 * What the person already answered in a project, newest first, from the records only: answered questions of every
 * earlier plan (any state), the newest `today` / 쓰임 / goal as a result, and what a person decided on the team's cards.
 */
export function earlierAnswers(store: BotStore, workId: string, exceptId: string | null): EarlierAnswers | null {
  const earlier: EarlierAnswers = { questions: [] };
  const seen = new Set<string>();
  for (const record of store.list(workId)) {
    const revisions = store.revisions(record.id);
    // The proposal being written: its own earlier revisions are read by the guard, not repeated as material.
    if (record.id === exceptId) continue;
    for (const revision of [...revisions].reverse()) {
      for (const question of revision.openQuestions) {
        if (!question.answer || seen.has(question.text)) continue;
        seen.add(question.text);
        earlier.questions.push({ text: question.text, answer: question.answer });
      }
      if (earlier.today === undefined && revision.today !== undefined) earlier.today = revision.today;
      if (earlier.use === undefined && revision.use !== undefined) earlier.use = revision.use;
      if (earlier.goalAsResult === undefined && revision.goalAsResult !== undefined) earlier.goalAsResult = revision.goalAsResult;
    }
  }
  earlier.questions = earlier.questions.slice(0, REENTRY_LIMITS.questions);
  const cards = store.runs.journal(workId).filter((entry) => entry.kind === "decided" && entry.decision).slice(-REENTRY_LIMITS.cards);
  if (cards.length) earlier.cards = cards.map((entry) => ({ title: entry.title, decision: entry.decision! }));
  const empty = !earlier.questions.length && earlier.today === undefined && earlier.use === undefined && earlier.goalAsResult === undefined && !earlier.cards;
  return empty ? null : earlier;
}

/** The caller's material lines: strings only, one line each, bounded. */
export function readLines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && Boolean(entry.trim())).slice(0, REENTRY_LIMITS.lines).map((entry) => entry.replace(/\s+/g, " ").trim().slice(0, REENTRY_LIMITS.line * 2));
}

type Deps = {
  options: BotServiceOptions;
  /** 0.5.8 55b (E3): waiting candidate lines of the project (gaps-service.ts), added to the material lines. */
  candidateLines?: ((workId: string) => { lines: string[]; handed: (count: number) => void }) | null;
  now: () => number;
  changed: (proposalId: string | null, workId: string | null) => void;
  plan: (proposalId: string, revision: ProposalRevision, number: number) => string;
};

type Input = { entrance: CreatorReentry; workId?: unknown; runId?: unknown; stepId?: unknown; lines?: unknown; provider?: unknown; activate?: unknown };

/** An internal caller can reserve one proposal and its first command before dispatch. */
export type ReentryPacket = { shown: string; engineText: string; candidates: string[] };
export type ReentryReservation = {
  proposalId: string;
  transaction: <T>(write: () => T) => T;
  packet: ReentryPacket | null;
  sending: (packet: ReentryPacket) => void;
  refused: (error: HttpError) => void;
};

/** The approved plan a run (or else the project's live team) runs: the proposal, its revision and number. */
function approvedPlan(store: BotStore, workId: string, run: WorkflowRun | null): { proposalId: string; revision: ProposalRevision; number: number } | null {
  if (run?.proposalId) return planRevision(store, run.proposalId, run.revisionHash);
  const team = store.provisions.teams(workId).find((entry) => entry.state !== "disbanded");
  if (team) return approvedTeamPlan(store, team);
  const candidates = store.list(workId).filter((record) => LIVE.has(record.state) && record.approvedHash);
  for (const record of candidates) {
    if (!record?.approvedHash) continue;
    const revisions = store.revisions(record.id);
    const index = revisions.findIndex((revision) => revision.hash === record.approvedHash);
    if (index >= 0 && revisions[index]!.kind !== "new_expert") return { proposalId: record.id, revision: revisions[index]!, number: index + 1 };
  }
  return null;
}

/** Starts a re-entry creator: checks, the proposal with its mark, the conversation, the first request (material). */
export async function startReentry(deps: Deps, input: Input, channel?: CreatorChannelTurn, reserved?: ReentryReservation): Promise<{ proposal: ProjectProposal; session: Session; sent: boolean; problem: string | null }> {
  const { options } = deps;
  const store = options.store;
  const entrance = input.entrance;
  const run = typeof input.runId === "string" ? store.runs.run(input.runId) : null;
  if (input.runId !== undefined && input.runId !== null && !run) throw new HttpError(404, "run_missing", "실행을 찾지 못했습니다.");
  if ((entrance === "amend" || entrance === "reframe") && !run) throw new HttpError(400, "run", "어느 실행인지(runId) 알려 주세요.");
  if (run && typeof input.workId === "string" && input.workId !== run.workId) throw new HttpError(400, "work", "그 실행은 이 프로젝트의 것이 아닙니다.");
  const workId = run?.workId ?? (typeof input.workId === "string" ? input.workId : null);
  const work = workId ? options.works().get(workId) : undefined;
  if (!work) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
  if (work.archivedAt) throw new HttpError(409, "work_archived", "보관한 프로젝트에서는 시작할 수 없습니다.");
  if (work.messengerHome) throw new HttpError(409, "messenger_home", "메신저 자리에서는 팀을 꾸리지 않습니다. 프로젝트에서 시작해 주세요.");
  if (entrance === "amend" && ENDED_RUN.has(run!.state)) throw new HttpError(409, "run_ended", "끝난 실행에는 고칠 남은 계획이 없습니다. 「더 짧게」나 새 팀 꾸리기를 써 주세요.");
  const step = entrance === "reframe" ? run!.steps.find((entry) => entry.id === input.stepId) ?? null : null;
  if (entrance === "reframe" && !step) throw new HttpError(404, "step_missing", "그 단계를 찾지 못했습니다.");
  const lines = readLines(input.lines);
  if (entrance === "shorten" && !lines.length) throw new HttpError(400, "lines", "넘겨줄 기록(lines)이 없습니다. 이번 실행에서 무엇이 짧아질 수 있는지 한 줄 이상 넘겨 주세요.");

  // 0.5.8 55b (E3): the candidates the person chose go with this re-entry as material lines (handed once).
  // Review N1: marked handed only after the creator's first request really went (below).
  const candidates = entrance !== "reframe" ? deps.candidateLines?.(work.id) ?? null : null;
  const included = candidates?.lines.slice(0, Math.max(0, REENTRY_LIMITS.lines - lines.length)) ?? [];
  lines.push(...included);
  const approved = approvedPlan(store, work.id, run);
  const plan = approved && !reserved?.packet ? deps.plan(approved.proposalId, approved.revision, approved.number) : null;
  const provider: Provider = input.provider === "claude" || input.provider === "codex" || input.provider === "gemini" ? input.provider : options.defaultProvider();
  const at = deps.now();
  const id = reserved?.proposalId ?? randomUUID();
  const reentry: ReentryRef = { runId: run?.id ?? null, stepId: step?.id ?? null, teamId: run?.teamId ?? null, proposalId: approved?.proposalId ?? null };
  const purpose = step ? `${CREATOR_REENTRY_LABEL[entrance]} · ${step.role ?? `${step.seq}번 단계`}`.slice(0, 80) : CREATOR_REENTRY_LABEL[entrance];
  const create = () => {
    const original = reserved && store.record(id);
    if (original) {
      const old = original.creatorSessionId ? options.sessions().get(original.creatorSessionId) : null;
      if (original.workId !== work.id || original.entrance !== entrance || original.reentry?.runId !== reentry.runId
        || original.state !== "interviewing" || !old || old.archivedAt) throw new HttpError(409, "creator_changed", "기존 크리에이터 대화와 계획을 다시 확인해 주세요.");
      return old;
    }
    const created = options.createSession(work.id, { provider, purpose }, input.activate === true);
    store.create({ id, workId: work.id, entrance, creatorSessionId: created.id, state: "interviewing", at, reentry });
    const replaced = store.supersede(work.id, entrance, id, at);
    const session = options.markCreator(created.id, id);
    for (const old of replaced) deps.changed(old, work.id);
    deps.changed(id, work.id);
    return session;
  };
  const session = reserved ? reserved.transaction(create) : create();

  let sent = true, problem: string | null = null;
  try {
    const makePacket = (): ReentryPacket => {
      const material: ReentryMaterial = {
        entrance, work, note: options.note(work), earlier: earlierAnswers(store, work.id, id), plan,
        run: run && (entrance === "amend" || entrance === "reframe") ? {
          title: run.title, state: RUN_STATE_LABEL[run.state] ?? run.state,
          steps: run.steps.map((entry) => ({ seq: entry.seq, role: entry.role ?? "", state: STEP_STATE_LABEL[entry.state] ?? entry.state, instruction: entry.instruction, attempt: entry.attempt, outputs: entry.outputs.map((output) => output.path ?? output.artifactId ?? "").filter(Boolean), summary: entry.summary, problem: entry.problem ?? null })),
        } : null,
        step: step ? {
          seq: step.seq, role: step.role ?? "", instruction: step.instruction, attempts: step.attempt,
          goal: stepGoal(step.seq, step.handsOver, approved?.revision ?? null, run!.goal),
          failures: [...failuresOf(store, run!, step.id), ...lines],
        } : null,
        lines: entrance === "reframe" ? [] : lines,
        scrub: options.scrub,
      };
      return { shown: reentryShownText(entrance), engineText: reentryRequest(material), candidates: included };
    };
    const requestId = channel?.requestId ?? `creator-${id}`;
    channel?.remember(session.id, requestId);
    const packet = reserved?.packet ?? makePacket();
    reserved?.sending(packet);
    try {
      await options.send(session.id, requestId, packet.shown, packet.engineText, channel?.origin);
    } catch (error) {
      // These specific gateway checks run before creating a receipt or calling an engine.
      if (reserved && error instanceof HttpError && ["session_busy", "person_only", "repeat_limit", "chain_limit"].includes(error.code)) reserved.refused(error);
      throw error;
    }
    if (reserved) {
      const failure = options.items(session.id).find((item) => item.kind === "notice" && (item.id === `error:${requestId}` || item.id === `queue-failed:${requestId}`));
      if (failure?.kind === "notice") throw new Error(failure.text);
    }
    if (packet.candidates.every((line, index) => candidates?.lines[index] === line)) candidates?.handed(packet.candidates.length);
  } catch (error) {
    sent = false;
    problem = error instanceof Error ? error.message : String(error);
  }
  return { proposal: store.get(id)!, session, sent, problem };
}

/** A step's goal as the plan states it: what it hands over and why it is there, else the run's goal. */
function stepGoal(seq: number, handsOver: string[], revision: ProposalRevision | null, runGoal: string): string {
  const planned = revision?.steps.find((entry) => entry.seq === seq);
  const parts = [handsOver.length ? `넘길 것: ${handsOver.join(", ")}` : null, planned?.why ? `왜 있는가: ${planned.why}` : null, `일감의 목표: ${runGoal}`];
  return parts.filter(Boolean).join(" · ");
}

/** What failed on a step, from the record: its journal's failures and waits, its problem line, the repeat guard's line. */
function failuresOf(store: BotStore, run: WorkflowRun, stepId: string): string[] {
  const out: string[] = [];
  for (const entry of store.runs.runJournal(run.id)) {
    if (entry.stepId !== stepId || !["failed", "needs_check", "waiting", "step_done"].includes(entry.kind)) continue;
    out.push(`${entry.title}: ${entry.checked}${entry.judgement ? ` — ${entry.judgement}` : ""}`);
  }
  const step = run.steps.find((entry) => entry.id === stepId);
  if (step?.problem) out.push(`지금의 문제: ${step.problem}`);
  const waiting = step?.waiting;
  if (waiting?.kind === "person" && waiting.budget?.cause === "repeat") out.push(`반복 한도: ${waiting.budget.line}`);
  return out.slice(-REENTRY_LIMITS.failures);
}
