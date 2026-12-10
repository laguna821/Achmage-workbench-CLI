import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AgainInput, CardPlace, CommandReceipt, GiveBackInput, HandAction, HandEvent, HandInInput, HandKind, HandoverChoiceInput, HandoverDoc, HandoverInput, HandReason, RestoreInput,
  StepAttempt, StepHands, TakeOverInput, DoneCriterion, EvidenceRef, GrantHold, GrantSubject, GrantUsage, JournalEntry, PermissionRequest, PolicyDecision, ProjectNote, ProjectWrite, ProposalRevision,
  RequestActor, RunAction, RunState, RunView, RunWaitingList, Session, StepOutput, StepState, Team, TranscriptItem, Work,
  WorkbenchEvent, WorkflowRun, WorkflowStep,
} from "@workbench/contracts";
import { endsStep } from "./turn-owner.ts";
import { browserOn, memberAccess, AGAIN_NOTE_MAX, CARD_CHANGED, CARD_PLACE_LABEL, HAND_OUTPUTS_MAX, HAND_TEXT_MAX, STEP_STATE_LABEL, WHY_MAX, pauseLine } from "@workbench/contracts";
import { MemoryKept, safeName, sha256Of, writeInProject, type Kept } from "./hands-files.ts";
import { HttpError } from "../errors.ts";
import type { Span } from "../project-note.ts";
import { placeEntries, rebuildSpan } from "./journal-note.ts";
import { journalText, type Delivery, type EvidenceNames, type JournalFact, type OutputFact } from "./journal-text.ts";
import { byteBudget, type ByteBudget } from "./file-hash.ts";
import { checkFile, insideFolder } from "./run-files.ts";
import { moveStep, type StepEvent, type TurnFacts } from "./run-machine.ts";
import type { RunStore } from "./run-store.ts";
import { OVERRULE_DECISION, REPEAT_ALLOWED, REWORK_ALLOWED, REWORK_LINE, TEAM_REPEAT_LINE, questionKey, repeats, type Earlier } from "./limit-rules.ts";
import { answerRequest, checkRequest, handoverPath, holdRequest, line, nudgeRequest, resumeRequest, retryToolRequest, stepRequest, type Arrival, type HandoverRef } from "./run-text.ts";
// 0.5.8 53c (result unit): the rule step, the criterion's link, the run's 쓰임 and the hand-over's basis — named hooks only.
import { ruleOf, type RuleOutcome } from "./result-convert.ts";
import { basisLine, checkBasis, upstreamUnknowns } from "./result-basis.ts";

// 일감 · 단계 (0.5.7 B5 / B6 / B7, plan § 3.8 / § 3.9): a project team's run of an approved plan, advanced by the
// GATEWAY — never by a model. One step at a time: the next starts when the one before is `verified` (or skipped by a
// person). A step's request goes into the member's conversation through `TaskService.submit` with
// `commandId = wf.<run>.<step>.<attempt>` and the actor `{ kind: "team", runId, stepId }`, never activating it.
//
// Delivery is not completion: a delivered request is `dispatched`; its own user item makes it `running`; its turn ending
// `completed` with the member's `done` (and every declared output found inside the project and hashed by the gateway)
// makes it `turn_done`; it is `verified` when no review / verify step follows it, or when that step passed it. A lost
// answer or a restart while dispatched / running → `needs_check`, never sent again by itself (AC-03). Every transition
// that matters to a person adds one journal entry (journal-text.ts) and the project note's `## 업무일지` is a projection
// of those entries (journal-note.ts).
//
// The grant unit (B2) is not in this branch: what this service needs from it and gives it is `RunHooks` and the two
// methods `held` / `unattended` — wired in ONE place (bots/gateway.ts `gatewayBots(..., runHooks)`).

/** What other units hand in (all optional). */
export type RunHooks = {
  /**
   * Unit B2: the person's choice on a held request goes back to the broker. The answer says how the step goes on:
   * `turn` — the engine's turn that was held continues (nothing is sent); `request` — the member is told the choice in a
   * new request (the held turn already ended).
   */
  clearHold?: (holdId: string) => void;
  requestHold?: (sessionId: string, requestId: string) => GrantHold | null;
  permissionRetryRecorder?: (holdId: string) => { refused(requestId?: string): void; expect(requestId: string): void } | undefined;
  canRetryHold?: (holdId: string) => boolean;
  answerHold?: (holdId: string, choice: "once" | "add" | "deny") => HoldAnswer | Promise<HoldAnswer>;
  /** Unit B2: run this request of this conversation under the read-only grant (원본 확인 턴). False / absent: it could not. */
  readOnlyTurn?: (input: { sessionId: string; requestId: string; workId: string; subject: GrantSubject }) => boolean | Promise<boolean>;
  /** Unit C: a lent expert's lesson as a memory candidate (`ExpertService.offer`); answers the expert's name. */
  offerLesson?: (expertId: string, text: string, evidence: EvidenceRef[], by: RequestActor) => { name: string } | Promise<{ name: string }>;
  /**
   * 0.5.7 D2: told once a run ends `done` (by rule or by the person), after its record and journal entry are written. The
   * hook must be idempotent (bots/offer-lend.ts keys on run and step; it also looks again at the gateway's start).
   */
  ended?: (run: WorkflowRun) => void | Promise<void>;
  /** Whether a person is looking at this conversation now (the attention presence); absent: nobody. */
  present?: (sessionId: string) => boolean;
  /**
   * Unit B2 (grant-broker.ts `budgetRefusal`): asked before a step's request is dispatched (its first request, a rework,
   * 다시 실행, a 원본 확인 턴, a resume after a wait) for a team that has a grant. A line: nothing is sent; the step waits
   * for the person with one card (이어서 하기 / 여기까지).
   */
  budgetRefusal?: (grantId: string) => string | null;
  /** Unit B2 (grant-broker.ts `reportUsage`): the grant's use, called whenever it changes (never for a team without a grant). */
  reportUsage?: (grantId: string, usage: GrantUsage) => void;
  /**
   * 0.5.7 F1: the member's engine's 5-hour usage is nearly used (the 세션 잇기 number): the line and when to look again;
   * null: work may start. Asked before a step's request nobody asked for at this moment (not 다시 실행, a 원본 확인 턴,
   * 회신 옴 — the person's own). Per conversation: a team with members on two engines holds only the full one's steps.
   */
  usageFull?: (sessionId: string) => { line: string; until: number } | null;
  /**
   * 0.5.8 53c (E5, HC-18): a `rule` step (a converter step of the plan) is done by the GATEWAY — no request, no engine turn.
   * The hook makes the form (bots/result-convert.ts `resultRuleStep`); absent: the step needs checking with that line.
   */
  ruleStep?: (run: WorkflowRun, step: WorkflowStep) => Promise<RuleOutcome>;
  /**
   * 0.5.8 53a: stop the member's turn in this conversation (the person took the step over, or asked for it again). Called
   * AFTER the step's record no longer points at the turn, so its end is never read as the step's result.
   */
  interrupt?: (sessionId: string) => Promise<boolean> | boolean;
};

export type RunNotes = {
  /** The note as it is now (a snapshot read: an outside edit is recorded first). */
  read: (work: Work) => ProjectNote;
  /** One guarded span written from the revision read (Projects.writePlanSpan: body edit, nothing else touched). */
  write: (workId: string, summary: string, span: (text: string) => Span | null, baseRevision: number | null) => ProjectWrite;
};

export type RunOptions = {
  runs: RunStore;
  team: (teamId: string) => Team | null;
  sessions: () => ReadonlyMap<string, Session>;
  works: () => ReadonlyMap<string, Work>;
  items: (sessionId: string) => readonly TranscriptItem[];
  /** TaskService.submit into a member's conversation (mode queue, never activating it). */
  submit: (input: { sessionId: string; commandId: string; text: string }, actor: RequestActor) => Promise<CommandReceipt>;
  /** A notice item in a member's conversation (the person's card: `ask`). */
  upsertItem: (sessionId: string, item: TranscriptItem) => void;
  subscribe: (listener: (event: WorkbenchEvent) => void) => () => void;
  publish: (event: WorkbenchEvent) => void;
  notes: RunNotes;
  /** A document of the project at this path (its id and revision), if it is one. */
  documentAt?: (workId: string, absPath: string) => { artifactId: string; revision: number } | null;
  /** Names for the journal's evidence line (a document's title, a conversation's name). */
  names?: EvidenceNames;
  scrub: (text: string) => string;
  hooks?: RunHooks;
  now?: () => number;
  /** How long the journal waits before trying the note again (doubles to 60 s). */
  retryMs?: number;
  /** How often outside waits with a date are looked at (default 60 s); 0: only by `tick()`. */
  tickMs?: number;
  /** 0.5.8 53a: where an attempt set aside keeps its files by hash (default: in memory). */
  kept?: Kept;
  /**
   * 0.5.8 53a: record the file at `absPath` as a revision of a project document (the document registry's `track`): the
   * member's draft before the person opens it, the person's text result, a corrected hand-over from the messenger. Answers
   * its id and revision, or null when it is not a document.
   */
  touchDocument?: (workId: string, absPath: string, by: "member" | "person", sessionId: string | null, note: string) => { artifactId: string; revision: number } | null;
};

/** 0.5.7 D2: `workbench-team done --lesson` (one line, this many characters). */
export const DONE_LESSON = 300;
/** How a held request's answer reaches the member (`turn`: its turn goes on; `request`: a new request tells it), and what 범위에 추가 could not add. */
export type HoldAnswer = "turn" | "request" | { how: "turn" | "request"; notAdded?: string[] };
const HOLD_KIND: Record<string, string> = { command: "명령 실행", edit: "파일 변경", read: "파일 읽기", fetch: "인터넷 읽기", mcp: "도구 사용", other: "요청" };

/** Bytes the gateway hashes for one tool call, and for one step's request (security round, finding 2; as the cases'). */
export const RUN_FILE_BYTES = { perCall: 128 * 1024 * 1024, perRequest: 512 * 1024 * 1024 } as const;

export const RUN_LIMITS = { summary: 400, question: 500, choices: 5, choice: 100, awaited: 300, note: 600, answer: 2_000, lesson: 500, lessons: 10, outputs: 10, evidence: 10, key: 120, waitDays: 365, arrivedNote: 2_000 } as const;

const IN_FLIGHT: ReadonlySet<StepState> = new Set(["dispatched", "running"]);
/** 0.5.8 53a: the states a person may take over from, and 「이 단계 다시」 applies to (as run-machine.ts). */
const AGAIN_RULE_LINE = "이 단계는 Workbench가 규칙으로 바꾸는 단계라, 말을 붙여 줄 팀원이 없습니다. 앞 단계를 다시 하면 이 단계도 다시 바꿉니다.";
const TAKEABLE: ReadonlySet<StepState> = new Set(["pending", "rework", "dispatched", "running", "waiting_person", "waiting_tool", "waiting_external", "failed", "needs_check"]);
const AGAINABLE: ReadonlySet<StepState> = new Set(["dispatched", "running", "turn_done", "verified", "waiting_person", "waiting_tool", "waiting_external", "rework", "failed", "needs_check"]);
/** 0.5.8 53a: the person's one line of why (optional). */
const whyOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? line(value, WHY_MAX) : null);
const FINAL: ReadonlySet<StepState> = new Set(["verified", "skipped"]);
const ENDED: ReadonlySet<RunState> = new Set(["done", "cancelled"]);
const HOLD_CHOICES = ["이번만 허용", "범위에 추가", "거절"] as const;
const BUDGET_CHOICES = ["이어서 하기", "여기까지"] as const;
type BudgetHold = NonNullable<Extract<NonNullable<WorkflowStep["waiting"]>, { kind: "person" }>["budget"]>;
type Gated = "first" | "rework" | "retry" | "check" | "resume";
/** 0.5.7 F1: what a limit says before a step's request goes (null: it may go). */
type LimitHold = { line: string; cause: NonNullable<BudgetHold["cause"]>; until: number | null };
const CARD_HEAD: Record<NonNullable<BudgetHold["cause"]>, string> = { budget: "허락 범위의 한도", usage: "사용 한도", repeat: "같은 요청 반복" };
const pad2 = (value: number) => String(value).padStart(2, "0");
/** The local day a dispatch counts on (runsToday): YYYY-MM-DD. */
const dayOf = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`; };
const HOLD_VALUE = { "이번만 허용": "once", "범위에 추가": "add", "거절": "deny" } as const;
const isReviewer = (step: WorkflowStep | undefined) => Boolean(step && (step.kind === "review" || step.kind === "verify"));
const commandOf = (runId: string, stepId: string, attempt: number) => `wf.${runId}.${stepId}.${attempt}`;
const RESTART_PROBLEM = "앱이 다시 시작될 때 진행 중이었습니다. 결과를 확인하지 못했습니다.";
const userOf = (item: TranscriptItem) => (item.kind === "user" && item.id.startsWith("user:wf.") ? item.id.slice(5) : null);

export class ToolRefusal extends Error {}

/** A planned step as the run's step (startRun's mapping; 0.5.8 55a: also an amended plan's new steps). */
function memberForRole(team: Team, role: string) {
  const active = team.members.find(entry => entry.name === role && entry.state === "active");
  if (active) return active;
  let member = team.members.filter(entry => entry.name === role).at(-1);
  const seen = new Set<string>();
  while (member?.state === "released" && member.reassignedTo && !seen.has(member.id)) {
    seen.add(member.id);
    const replacementId = member.reassignedTo;
    member = team.members.find(entry => entry.id === replacementId);
  }
  return member?.state === "active" ? member : undefined;
}

export function plannedStep(runId: string, planned: ProposalRevision["steps"][number], member: Team["members"][number] | undefined, seq: number): WorkflowStep {
  return {
    id: randomUUID(), runId, seq, memberId: member?.id ?? "", kind: planned.kind, instruction: planned.instruction, handsOver: [...planned.handsOver],
    state: "pending", attempt: 1, commandId: null, sessionId: member?.sessionId ?? null, waiting: null, outputs: [], summary: null, verdict: null,
    startedAt: null, endedAt: null, role: planned.role, requestId: null, sent: 0, nudged: false, declared: null, checking: null, problem: null, lessons: [],
    ...ruleOf(planned), // 0.5.8 53c hook: a converter step is the gateway's
    ...(planned.stance === "cross_examine" && planned.kind !== "work" ? { stance: planned.stance } : {}), // 0.5.8 54a (C3)
  };
}

/**
 * 0.5.8 55a (B3): an approved amended plan applied to a live run — what the amend service hands `amendRun`. `plan` is
 * amend-plan.ts's step list; `tx` writes the team, the grant, the amendment's record and the journal INSIDE the same
 * database transaction as the steps and the run (one recorded transition: a kill comes back before or after it).
 */
export type AmendBuild = {
  plan: import("./amend-plan.ts").StepPlan;
  team: Team;
  revision: ProposalRevision;
  proposalId: string;
  place: CardPlace | null;
  why: string;
  lines: string[];
  reframed: { stepId: string; goal: string } | null;
  tx: (run: WorkflowRun) => void;
};

/** 0.5.8 B5: what a person's action on a paused run is told (nothing is sent until 이어 가기). */
/** 0.5.8 53a: how long a request waits for a stopped turn of its conversation to end (then it goes anyway). */
export const STOP_WAIT_MS = 30_000;
export const PAUSED_LINE = "멈춘 일감입니다. 「이어 가기」를 누른 뒤에 해 주세요.";
export { questionKey } from "./limit-rules.ts";
/** The place a decision came from, as the journal's 사람의 결정 line ends (only when the call named its place). */
const placeSuffix = (place: CardPlace | null | undefined) => (place ? ` · ${CARD_PLACE_LABEL[place]}에서 정함` : "");

export class RunService {
  private readonly options: RunOptions;
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly notes = new Map<string, Promise<unknown>>();
  private readonly retries = new Map<string, { timer: ReturnType<typeof setTimeout>; delay: number }>();
  /** The usage last reported per grant (a report is made only when it changed). */
  private readonly reported = new Map<string, string>();
  private readonly unsubscribe: () => void;
  private readonly ticker: ReturnType<typeof setInterval> | null;
  private closed = false;
  hooks: RunHooks;

  constructor(options: RunOptions) {
    this.options = options;
    this.hooks = options.hooks ?? {};
    this.unsubscribe = options.subscribe((event) => this.observe(event));
    const every = options.tickMs ?? 60_000;
    this.ticker = every > 0 ? setInterval(() => { void this.tick(); }, every) : null;
    this.ticker?.unref?.();
  }

  reassignMember(team: Team, memberId: string, replacement: Team["members"][number] | undefined) {
    const runs = this.store.live().filter(run => run.teamId === team.id);
    const remaining = runs.flatMap(run => run.steps.filter(step => step.memberId === memberId && step.state !== "verified" && step.state !== "skipped"));
    if (runs.some(run => this.chains.has(run.id)) || remaining.some(step => step.state !== "pending" || step.commandId))
      throw new HttpError(409, "member_running", "진행 중인 단계를 먼저 인수하거나 일감을 끝낸 뒤 팀원을 빼 주세요.");
    if (remaining.length && !replacement?.sessionId)
      throw new HttpError(409, "member_needed", "남은 단계에 배정할 다른 팀원을 선택해 주세요.");
    if (replacement) for (const step of remaining) this.store.saveStep({ ...step, memberId: replacement.id, sessionId: replacement.sessionId, role: replacement.name });
  }

  private get store() { return this.options.runs; }
  private now() { return this.options.now?.() ?? Date.now(); }
  private scrub(text: string) { return this.options.scrub(text); }
  private changed(run: Pick<WorkflowRun, "id" | "workId" | "teamId" | "proposalId">) {
    this.options.publish({ type: "bots.changed", proposalId: run.proposalId, workId: run.workId, teamId: run.teamId, runId: run.id });
  }

  close() {
    this.closed = true;
    this.unsubscribe();
    if (this.ticker) clearInterval(this.ticker);
    for (const { timer } of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
  }

  /** One run's work at a time: every change of a run goes through here (tool calls, events, a person's actions). */
  private serial<T>(runId: string, work: () => Promise<T> | T): Promise<T> {
    const before = this.chains.get(runId) ?? Promise.resolve();
    const next = before.then(work, work);
    const kept = next.catch(() => undefined);
    this.chains.set(runId, kept);
    void kept.then(() => { if (this.chains.get(runId) === kept) this.chains.delete(runId); });
    return next;
  }

  /** Waits for every queued change (tests, rigs). */
  async settled() {
    for (let round = 0; round < 20; round += 1) {
      const pending = [...this.chains.values(), ...this.notes.values()];
      if (!pending.length) return;
      await Promise.all(pending);
    }
  }

  // ── reading ────────────────────────────────────────────────────────────────────────────────

  run(id: string): WorkflowRun {
    const run = this.store.run(id);
    if (!run) throw new HttpError(404, "run_missing", "일감을 찾지 못했습니다.");
    return this.withToolHold(run);
  }

  runs(workId: string | null = null): WorkflowRun[] { return this.store.runs(workId).map(run => this.withToolHold(run)); }

  /** A project's journal entries, oldest first. */
  entries(workId: string): JournalEntry[] { return this.store.journal(workId); }

  /** Runs not ended and those ended in the last day (the snapshot's). */
  recent(): WorkflowRun[] { return this.store.recent(this.now() - 24 * 60 * 60 * 1000).map(run => this.withToolHold(run)); }

  private step(run: WorkflowRun, stepId: string): WorkflowStep {
    const step = run.steps.find((entry) => entry.id === stepId);
    if (!step) throw new HttpError(404, "step_missing", "단계를 찾지 못했습니다.");
    return step;
  }

  view(id: string): RunView {
    const run = this.run(id);
    const team = this.options.team(run.teamId);
    const current = this.current(run.steps);
    const members = (team?.members ?? []).map((member) => {
      const mine = run.steps.filter((step) => step.memberId === member.id);
      const shown = (current && current.memberId === member.id ? current : null) ?? mine.filter((step) => step.startedAt !== null).at(-1) ?? null;
      return { memberId: member.id, name: member.name, sessionId: member.sessionId, stepId: shown?.id ?? null, state: shown?.state ?? null };
    });
    const actions = this.actionsOf(run, current);
    return { run, journal: this.store.runJournal(id), members, current: current ? { stepId: current.id, actions: actions.step } : null, actions: actions.run,
      ...(run.paused ? { pause: { at: run.paused.at, place: run.paused.place, line: this.pauseLineOf(run) } } : {}), hands: this.handsOf(run, current) };
  }

  /** 0.5.8 B5: the one line of what stays as it is while paused. */
  pauseLineOf(run: WorkflowRun): string {
    if (run.paused?.recovered) return "종료 기록에서 팀원의 결과를 복구했습니다. 이어 가기를 누르면 다음 단계로 진행합니다.";
    const finished = run.steps.filter((step) => FINAL.has(step.state) || step.state === "turn_done").length;
    const busy = run.steps.find((step) => IN_FLIGHT.has(step.state) && !step.pausedNudge);
    return pauseLine(finished, busy ? `${busy.seq}단계 「${line(busy.role ?? "팀원", 40)}」` : null);
  }

  private requestHold(step: WorkflowStep): GrantHold | null {
    if (!step.sessionId || !step.requestId) return null;
    const hold = this.hooks.requestHold?.(step.sessionId, step.requestId);
    return hold?.actor?.kind === "team" && hold.actor.runId === step.runId && hold.actor.stepId === step.id
      && hold.sessionId === step.sessionId && hold.requestId === step.requestId && hold.requests.length ? hold : null;
  }

  /** Old runs could persist a tool wait and its unresolved permission request separately. Expose one decision. */
  private withToolHold(run: WorkflowRun): WorkflowRun {
    if (ENDED.has(run.state)) return run;
    const step = this.current(run.steps);
    if (step?.state !== "waiting_tool" || step.waiting?.kind !== "tool") return run;
    const hold = this.requestHold(step);
    if (!hold) return run;
    const request = hold.requests[0]!;
    const question = `도구가 멈춘 요청을 확인해 주세요. ${line(step.waiting.for, 300)}`;
    const held: WorkflowStep = { ...step, state: "waiting_person", waiting: { kind: "person", question, askedAt: hold.at,
      choices: [...HOLD_CHOICES, "기존 요청 거절 후 도구 다시 시도"], recoverTool: true,
      cardItemId: `wf-tool-hold:${step.id}:${step.requestId}:${hold.at}`,
      hold: { id: `${hold.sessionId}|${hold.requestId}`, grantId: hold.grantId, rule: "outside", message: question, request } } };
    return { ...run, state: "waiting_person", steps: run.steps.map(entry => entry.id === step.id ? held : entry) };
  }

  private actionsOf(run: WorkflowRun, current: WorkflowStep | null): { run: RunAction[]; step: RunAction[] } {
    if (ENDED.has(run.state)) return { run: ["rebuild_journal"], step: [] };
    const step: RunAction[] = [];
    if (current) {
      if (current.state === "waiting_person") step.push("answer", "skip");
      // 53b (review note): a step waiting on a draft is decided on the draft's card — no 「회신 옴」 for it.
      else if (current.state === "waiting_tool") step.push("retry", "skip");
      else if (current.state === "waiting_external") step.push(...(current.waiting?.kind === "external" && current.waiting.outward ? [] : ["arrived" as const]), "skip");
      // 0.5.8 53c: a rule step has no conversation to ask (no 원본 확인 턴).
      else if (current.state === "needs_check") step.push(current.checking || current.rule ? "skip" : "check_turn", "retry", "skip");
      else if (current.state === "failed") step.push("retry", "skip");
      else if (!IN_FLIGHT.has(current.state)) step.push("skip");
    }
    const busy = current ? IN_FLIGHT.has(current.state) : false;
    const run_: RunAction[] = ["tick", "rebuild_journal"];
    if (!busy) run_.unshift("end");
    return { run: run_, step: [...new Set(step)] };
  }

  /** 「지금」: what waits for a person, for a reply, and what needs checking — over every live run. */
  waiting(workId: string | null = null): RunWaitingList {
    const list: RunWaitingList = { person: [], external: [], check: [] };
    for (const record of this.store.live()) {
      const run = this.withToolHold(record);
      if (workId && run.workId !== workId) continue;
      // 0.5.8 B5: a paused run waits for 이어 가기 only (its cards come back then).
      if (run.paused) continue;
      const team = this.options.team(run.teamId);
      const current = this.current(run.steps);
      const name = (step: WorkflowStep) => team?.members.find((member) => member.id === step.memberId)?.name ?? step.role ?? null;
      if (!current) {
        const open = run.doneCriteria.filter((criterion) => criterion.state !== "met").length;
        if (open) list.person.push({ runId: run.id, stepId: null, workId: run.workId, title: run.title, member: null, kind: "person", line: `완료 기준 ${run.doneCriteria.length}개 중 ${open}개가 아직 충족으로 표시되지 않았습니다. 확인하거나 「여기까지」로 끝내 주세요.`, since: run.updatedAt });
        continue;
      }
      const waiting = current.waiting;
      const base = { runId: run.id, stepId: current.id, workId: run.workId, title: run.title, member: name(current) };
      if (current.state === "waiting_person" && waiting?.kind === "person") list.person.push({ ...base, kind: "person", line: waiting.question, ...(waiting.choices?.length ? { choices: waiting.choices } : {}), since: waiting.askedAt });
      else if (current.state === "waiting_tool" && waiting?.kind === "tool") list.check.push({ ...base, kind: "check", line: waiting.for, since: waiting.since });
      else if (current.state === "waiting_external" && waiting?.kind === "external") list.external.push({ ...base, kind: "external", line: waiting.for, since: waiting.since });
      else if (current.state === "needs_check" || current.state === "failed") list.check.push({ ...base, kind: "check", line: current.problem ?? (current.state === "failed" ? "단계가 실패했습니다." : "결과를 확인하지 못했습니다."), since: current.endedAt ?? run.updatedAt });
    }
    return list;
  }

  /** The step a person acts on: the first not finished, past a work step whose review step comes next. */
  private current(steps: readonly WorkflowStep[]): WorkflowStep | null {
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index]!;
      if (FINAL.has(step.state)) continue;
      if (step.state === "turn_done" && step.kind === "work" && isReviewer(steps[index + 1])) continue;
      return step;
    }
    return null;
  }

  private derive(run: WorkflowRun): RunState {
    if (ENDED.has(run.state)) return run.state;
    const current = this.current(run.steps);
    if (!current) return "waiting_person";
    switch (current.state) {
      case "waiting_person": return "waiting_person";
      case "waiting_tool": return "waiting_tool";
      case "waiting_external": return "waiting_external";
      case "needs_check": return "needs_check";
      case "failed": return "failed";
      // 0.5.8 B1: the person is doing the step — work going on (theirs); not a stop, so not 「사람 기다림」.
      case "taken_over": return "running";
      default:
        if (run.steps.every((step) => step.startedAt === null)) return "planned";
        return current.kind === "work" ? "running" : "verifying";
    }
  }

  // ── 0.5.8 55a (B3): an approved amended plan applied to the live run ───────────────────────

  /**
   * ONE recorded transition in the run's chain: finished steps untouched (their records byte for byte), in-flight steps the
   * person let finish untouched, stopped ones set aside (`replaced`) into the new step that takes their place, the rest
   * replaced by the revision's; the run's goal, criteria (a criterion with the same words keeps its state), 쓰임, proposal
   * and revision follow; `build.tx` adds the team / grant / record / journal in the same transaction. Only after the
   * commit are cards closed and stopped turns interrupted (their ends are no longer read), then the run goes on — unless
   * it is paused (it stays paused). `make` answers null to leave the run as it is.
   */
  amendRun(runId: string, make: (run: WorkflowRun) => AmendBuild | null): Promise<WorkflowRun | null> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      if (ENDED.has(run.state)) return null;
      const build = make(run);
      if (!build) return null;
      const at = this.now();
      const steps: WorkflowStep[] = [];
      for (const entry of build.plan.list) {
        if ("keep" in entry) { steps.push(entry.keep); continue; }
        if (entry.reuse) { steps.push(entry.reuse.seq === entry.seq ? entry.reuse : { ...entry.reuse, seq: entry.seq }); continue; }
        const member = memberForRole(build.team, entry.make.role);
        let step = plannedStep(run.id, entry.make, member, entry.seq);
        if (entry.replaces) {
          // The stopped attempt is kept as it was (files by hash), and the loop count starts afresh from here.
          const attempts = this.setAside(run, entry.replaces, "replaced", build.why);
          step = { ...step, attempt: entry.replaces.attempt + 1, loopBase: entry.replaces.attempt, attempts };
          if (build.reframed && build.reframed.stepId === entry.replaces.id) step = { ...step, reframed: { at, goal: build.reframed.goal } };
        }
        steps.push(step);
      }
      const before = new Map(run.doneCriteria.map((entry) => [entry.text.replace(/\s+/g, " ").trim(), entry]));
      const doneCriteria: DoneCriterion[] = build.revision.doneCriteria.map((text, index) => {
        const opens = build.revision.criteriaOpen?.find((entry) => entry.n === index + 1)?.open ?? null;
        const kept = before.get(text.replace(/\s+/g, " ").trim());
        return { ...(kept ? { ...kept } : { text, state: "open" as const, evidence: [], checkedBy: null }), id: `c${index + 1}`, ...(opens ? { opens } : {}) };
      });
      const known = new Set((run.answers ?? []).map((entry) => entry.question));
      const answers = [...(run.answers ?? []), ...build.revision.openQuestions.filter((question) => question.answer && question.answeredBy === "person" && !known.has(question.text)).map((question) => ({ question: question.text, answer: question.answer!, from: "plan" as const, at }))];
      const { steps: _old, ...record } = run;
      const next: WorkflowRun = {
        ...record, steps, title: build.revision.title, goal: build.revision.goal, doneCriteria, proposalId: build.proposalId, revisionHash: build.revision.hash,
        ...(answers.length ? { answers } : {}), use: build.revision.use ?? null,
        amendments: [...(run.amendments ?? []), { proposalId: build.proposalId, from: run.revisionHash ?? "", to: build.revision.hash, at, place: build.place, lines: build.lines }],
        updatedAt: at,
      };
      this.store.transaction(() => {
        const ids = new Set(steps.map((step) => step.id));
        const had = new Set(run.steps.map((step) => step.id));
        for (const old of run.steps) if (!ids.has(old.id)) this.store.removeStep(old.id);
        for (const step of steps) {
          if (!had.has(step.id)) this.store.insertStep(step);
          else if (run.steps.find((old) => old.id === step.id) !== step) this.store.saveStep(step);
        }
        this.store.retarget(run.id, build.revision.hash);
        this.store.saveRun({ ...next, state: this.derive(next) });
        build.tx(this.run(run.id));
      });
      // After the commit: the stopped steps' cards close, their turns stop (the record no longer points at them).
      for (const old of build.plan.stopped) {
        await this.releaseCard(old, "남은 계획을 고친 새 판으로 바뀌어 닫혔습니다");
        if (IN_FLIGHT.has(old.state) && old.sessionId) await this.interruptSession(old.sessionId);
      }
      const fresh = this.run(run.id);
      this.changed(fresh);
      this.report(fresh);
      this.kick(run.id);
      return fresh;
    });
  }

  /** 0.5.8 55a: the journal of a project gets entries another unit wrote (projected into the note as the run's are). */
  addEntries(workId: string, entries: { entry: JournalEntry; key: string }[]) {
    for (const { entry, key } of entries) this.store.addEntry(entry, key);
    this.project(workId);
  }

  // ── B3's hook: the run of an approved plan ─────────────────────────────────────────────────

  /**
   * `ProvisionHooks.startRun`: the run of `revision` for `team`, made once — the same (team, revision hash) answers the
   * same run (a restart in the middle of provisioning calls it again). Its first step is sent right after.
   */
  startRun(team: Team, revision: ProposalRevision, request?: NonNullable<WorkflowRun["request"]>, proposalId = team.proposalId): string {
    // 0.5.8 55b (E1): a run the person asked for with one request line is its own run of the same approved revision,
    // made once per request (key `<hash>#<request id>`); without a request, the 0.5.7 run made once per revision.
    const key = request ? `${revision.hash}#${request.id}` : revision.hash;
    const existing = this.store.runOf(team.id, key);
    if (existing) { this.kick(existing.id); return existing.id; }
    const at = this.now();
    const runId = randomUUID();
    const steps: WorkflowStep[] = [...revision.steps].sort((a, b) => a.seq - b.seq).map((planned) => plannedStep(runId, planned, memberForRole(team, planned.role), planned.seq));
    const criteria: DoneCriterion[] = revision.doneCriteria.map((text, index) => {
      // 0.5.8 53c hook (C2): what to open to know the criterion, when the plan named it.
      const opens = revision.criteriaOpen?.find((entry) => entry.n === index + 1)?.open ?? null;
      return { id: `c${index + 1}`, text, state: "open", evidence: [], checkedBy: null, ...(opens ? { opens } : {}) };
    });
    // 0.5.8 Z2 (rule 10): what the person answered in the plan is the record the run reads before asking again.
    const answers = revision.openQuestions.filter((question) => question.answer && question.answeredBy === "person").map((question) => ({ question: question.text, answer: question.answer!, from: "plan" as const, at }));
    const run: WorkflowRun = { id: runId, workId: team.workId, teamId: team.id, proposalId, title: revision.title, goal: revision.goal, doneCriteria: criteria,
      state: "planned", steps, createdAt: at, updatedAt: at, endedAt: null, revisionHash: revision.hash, endedBy: null, journalProblem: null, ...(answers.length ? { answers } : {}),
      ...(revision.use ? { use: revision.use } : {}), // 0.5.8 53c hook (Z4): the plan's 쓰임
      ...(request ? { request } : {}) }; // 0.5.8 55b hook (E1): the person's request line
    try {
      this.store.addRun(run, request ? key : undefined);
    } catch (error) {
      // Made meanwhile by another call for the same pair (UNIQUE): that one is the run.
      const again = this.store.runOf(team.id, key);
      if (again) return again.id;
      throw error;
    }
    this.journal(run, null, { kind: "run_started", title: run.title, steps: steps.length, criteria: criteria.length, team: "프로젝트 팀" }, [], { kind: "team", runId, stepId: steps[0]?.id ?? "-" }, `run:${runId}:started`);
    this.changed(run);
    this.report(run);
    this.kick(runId);
    return runId;
  }

  /** Advances a run soon (not inside the caller's transaction). */
  private kick(runId: string) {
    const timer = setTimeout(() => { if (!this.closed) void this.serial(runId, () => this.advance(runId)).catch(() => undefined); }, 0);
    timer.unref?.();
  }

  /** At the gateway's start: steps that were in flight are `needs_check` (never sent again); dated waits are looked at; the journal catches up. */
  async resumeAll(): Promise<void> {
    for (const run of this.store.live()) {
      await this.serial(run.id, async () => {
        const now = this.run(run.id);
        for (const saved of now.steps) {
          const current = this.run(run.id);
          const step = this.step(current, saved.id);
          const pendingVerdict = step.state === "turn_done" && step.declared?.kind === "verdict";
          if (step.pausedNudge || (!IN_FLIGHT.has(step.state) && step.state !== "needs_check" && !pendingVerdict)) continue;
          if (step.sessionId && step.declared && step.declared.requestId === step.requestId) {
            const items = this.options.items(step.sessionId);
            const end = items.findLast((item): item is Extract<TranscriptItem, { kind: "turnEnd" }> =>
              item.kind === "turnEnd" && endsStep(step, item, items));
            if (end?.status === "completed" && end.cause !== "restart" && (!step.problem || step.problem === RESTART_PROBLEM || IN_FLIGHT.has(step.state))) {
              // Record a missed result without launching the next member on opening an upgraded gateway.
              if (!current.paused && (step.seq < current.steps.length || step.declared.verdict === "rework")) {
                this.store.saveRun({ ...current, paused: { at: this.now(), place: "pc", recovered: true }, updatedAt: this.now() });
              }
              if (pendingVerdict) await this.applyVerdict(this.run(run.id), step, step.declared, { kind: "item", sessionId: step.sessionId, itemId: end.id });
              else await this.turnEnded(this.run(run.id), step, end);
              continue;
            }
          }
          if (IN_FLIGHT.has(step.state)) this.apply(current, step, "restart");
        }
        await this.advance(run.id);
      });
    }
    await this.tick();
    for (const workId of this.store.pendingWorks()) this.project(workId);
  }

  // ── the machine applied ──────────────────────────────────────────────────────────────────────

  /** Applies `event` to a step (the machine's answer recorded), or throws the refusal. */
  private apply(run: WorkflowRun, step: WorkflowStep, event: StepEvent, facts?: TurnFacts, patch: Partial<WorkflowStep> = {}): WorkflowStep {
    const move = moveStep(step.state, event, facts);
    if (!move.ok) throw new HttpError(409, "step_state", move.refusal);
    const at = this.now();
    const next: WorkflowStep = { ...step, ...patch, state: move.state, attempt: move.attempt === "next" ? step.attempt + 1 : step.attempt };
    if (move.state === "needs_check" || move.state === "failed" || FINAL.has(move.state) || move.state === "turn_done") next.endedAt = at;
    if (move.problem && !patch.problem) next.problem = move.problem === "restart" ? RESTART_PROBLEM
      : move.problem === "lost" ? "보낸 요청의 결과를 받지 못했습니다."
      : move.problem === "no_done" ? "턴이 끝났지만 끝났다는 알림(done)이 없었습니다."
      : move.problem === "check" ? "원본 확인 턴이 끝났지만 끝났다는 알림이 없었습니다."
      : "선언한 결과물을 확인하지 못했습니다.";
    if (move.state !== "needs_check" && move.state !== "failed" && patch.problem === undefined) next.problem = null;
    this.store.transaction(() => {
      this.store.saveStep(next);
      const fresh = this.run(run.id);
      this.store.saveRun({ ...fresh, state: this.derive(fresh), updatedAt: at });
    });
    if (move.state === "needs_check" && move.problem === "restart") {
      this.journal(run, next, { kind: "needs_check", role: next.role ?? "팀원", seq: next.seq, cause: "restart", missing: [] }, [], null, `check:${next.id}:${next.requestId ?? next.attempt}:restart`);
    }
    this.changed(run);
    this.report(run);
    return next;
  }

  private saveStep(run: WorkflowRun, step: WorkflowStep) {
    this.store.transaction(() => {
      this.store.saveStep(step);
      const fresh = this.run(run.id);
      this.store.saveRun({ ...fresh, state: this.derive(fresh), updatedAt: this.now() });
    });
    this.changed(run);
    this.report(run);
  }

  // ── the grant's budget (B2's broker decides; this unit reports and asks) ─────────────────────

  private grantOf(run: Pick<WorkflowRun, "teamId">): string | null {
    return this.options.team(run.teamId)?.grantId ?? null;
  }

  /**
   * The grant's use now. `runsToday`: step requests dispatched under this grant since local midnight — a step's first
   * request, a rework, 다시 실행, a 원본 확인 턴, a resume after a wait (not the nudge, an answer, a hold's choice), kept in
   * `workflow_budget`. `concurrent`: steps of this grant's runs in flight now (dispatched / running). `steps`: steps of this
   * grant's runs that are verified or skipped.
   */
  usage(grantId: string): GrantUsage {
    const runs = this.store.runs().filter((run) => this.grantOf(run) === grantId);
    let concurrent = 0, steps = 0;
    for (const run of runs) for (const step of run.steps) {
      if (!ENDED.has(run.state) && IN_FLIGHT.has(step.state)) concurrent += 1;
      if (FINAL.has(step.state)) steps += 1;
    }
    return { runsToday: this.store.dispatches(grantId, dayOf(this.now())), concurrent, steps };
  }

  /** Reports the grant's use when it changed since the last report (a team without a grant: nothing is called). */
  private report(run: Pick<WorkflowRun, "teamId">) {
    const grantId = this.grantOf(run);
    if (!grantId || !this.hooks.reportUsage) return;
    const usage = this.usage(grantId);
    const key = JSON.stringify(usage);
    if (this.reported.get(grantId) === key) return;
    this.reported.set(grantId, key);
    try { this.hooks.reportUsage(grantId, usage); } catch { this.reported.delete(grantId); }
  }

  /** The budget refused: nothing is sent; the step waits for the person with ONE card (이어서 하기 / 여기까지). */
  private budgetHold(run: WorkflowRun, step: WorkflowStep, line_: string, budget: Omit<BudgetHold, "line">): WorkflowStep {
    const at = this.now();
    const shown = line(line_, 300);
    const cause = budget.cause ?? "budget";
    const cardItemId = `wf-card:${step.id}:${step.attempt}:${cause}:${at}`;
    const question = `${CARD_HEAD[cause]}: ${shown}`;
    const next = this.apply(run, step, "budget", undefined, { waiting: { kind: "person", question, choices: [...BUDGET_CHOICES], askedAt: at, cardItemId, budget: { ...budget, line: shown } } });
    // 0.5.8 D-1 (Z2): a usage wait asks nothing — it goes on by itself at the reset (a passage on 지금), so the conversation says it in one plain line.
    if (step.sessionId) this.options.upsertItem(step.sessionId, cause === "usage" ? { kind: "notice", id: cardItemId, level: "info", text: `「${line(step.role ?? "팀원", 40)}」의 ${step.seq}단계 요청은 사용 한도로 기다립니다: ${shown} 그때 저절로 이어 갑니다.`, at } : { kind: "notice", id: cardItemId, level: "info", text: `사람 기다림 · 「${line(step.role ?? "팀원", 40)}」의 ${step.seq}단계 요청을 보내지 않았습니다(${CARD_HEAD[cause]}): ${shown} (보기: 이어서 하기 / 여기까지)`, at, ask: "open" });
    this.journal(run, next, { kind: "budget", role: step.role ?? "팀원", seq: step.seq, line: shown, ...(cause !== "budget" ? { cause } : {}) }, [], null, `budget:${cardItemId}`);
    return next;
  }

  /**
   * 0.5.7 F1: the limits before a step's request goes, in order — the grant's budget (every gated request, as B5 did);
   * then, only for a request nobody asked for at this moment (`person` false): the member engine's 5-hour usage, a
   * step sent back for rework more than REWORK_ALLOWED times, the same request text REPEAT_ALLOWED times in the window.
   */
  private limitHold(run: WorkflowRun, step: WorkflowStep, sessionId: string, why: Gated, text: string | undefined, person: boolean): LimitHold | null {
    const grantId = this.grantOf(run);
    if (grantId && this.hooks.budgetRefusal) {
      const refusal = this.hooks.budgetRefusal(grantId);
      if (refusal) return { line: refusal, cause: "budget", until: null };
    }
    if (person) return null;
    const full = this.hooks.usageFull?.(sessionId) ?? null;
    if (full) return { line: full.line, cause: "usage", until: full.until };
    // 0.5.8 55a: a step an approved amended plan put in place of an in-flight one counts its rounds afresh (`loopBase`).
    const rounds = step.attempt - 1 - (step.loopBase ?? 0);
    if (why === "rework" && rounds > REWORK_ALLOWED) {
      const reviewer = run.steps.filter((entry) => entry.seq > step.seq && entry.declared?.verdict === "rework").at(-1)?.role ?? "검토";
      return { line: REWORK_LINE(reviewer, step.role ?? "팀원", rounds), cause: "repeat", until: null };
    }
    if (text !== undefined) {
      const earlier: Earlier[] = this.options.items(sessionId).flatMap((item) => item.kind === "user" ? [{ text: item.text, at: item.at, person: !item.actor || item.actor.kind === "person" || item.actor.kind === "messenger" }] : []);
      if (repeats(earlier, text, this.now()) >= REPEAT_ALLOWED) return { line: TEAM_REPEAT_LINE, cause: "repeat", until: null };
    }
    return null;
  }

  /** The gateway's rule: what comes next, one step at a time. */
  private async advance(runId: string): Promise<void> {
    for (let guard = 0; guard < 200; guard += 1) {
      let run = this.run(runId);
      if (ENDED.has(run.state)) return;
      const team = this.options.team(run.teamId);
      if (!team || team.state === "disbanded") {
        const at = this.now();
        this.store.saveRun({ ...run, state: "cancelled", endedAt: at, updatedAt: at });
        this.report(run);
        this.journal(run, null, { kind: "disbanded" }, [], null, `run:${run.id}:disbanded`);
        this.changed(run);
        return;
      }
      // 0.5.8 B5: paused — nothing is handed over and no request goes until 이어 가기 (the state word still follows the steps).
      if (run.paused) {
        const state = this.derive(run);
        if (state !== run.state) { this.store.saveRun({ ...run, state, updatedAt: this.now() }); this.changed(run); }
        return;
      }
      const current = this.current(run.steps);
      if (!current) {
        const met = run.doneCriteria.filter((criterion) => criterion.state === "met").length;
        const last = run.steps.at(-1);
        if (met === run.doneCriteria.length && (!last || last.state === "verified")) {
          const at = this.now();
          this.store.saveRun({ ...run, state: "done", endedAt: at, updatedAt: at, endedBy: "rule" });
          this.report(run);
          this.journal(run, null, { kind: "ended", by: "rule", met, total: run.doneCriteria.length, lastVerified: true }, [], null, `run:${run.id}:ended`);
          this.ended(run.id);
        } else if (run.state !== "waiting_person") this.store.saveRun({ ...run, state: "waiting_person", updatedAt: this.now() });
        this.changed(run);
        return;
      }
      if (current.state === "turn_done") {
        // A review / verify step whose verdict was not applied yet (a restart in between): applied now.
        if (current.kind !== "work" && current.declared?.kind === "verdict") {
          await this.applyVerdict(run, current, current.declared, { kind: "item", sessionId: current.sessionId ?? "", itemId: `user:${current.declared.requestId}` });
          return;
        }
        // A work step with no review step after it: done + outputs found is all the plan asks.
        this.apply(run, current, "pass");
        continue;
      }
      if (current.state === "pending" || current.state === "rework") {
        await this.dispatch(run, current, current.state === "rework" ? "rework" : "first");
        run = this.run(runId);
        return;
      }
      const state = this.derive(run);
      if (state !== run.state) { this.store.saveRun({ ...run, state, updatedAt: this.now() }); this.changed(run); }
      return;
    }
  }

  private member(run: WorkflowRun, step: WorkflowStep) {
    const team = this.options.team(run.teamId);
    const member = team?.members.find((entry) => entry.id === step.memberId) ?? null;
    return { team, member, sessionId: member?.sessionId ?? step.sessionId };
  }

  private workOf(run: WorkflowRun): Work {
    const work = this.options.works().get(run.workId);
    if (!work) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
    return work;
  }

  /** The hand-over documents a step reads: the previous step's (a review: the reviewed step's), and what it reviews. */
  private material(run: WorkflowRun, step: WorkflowStep): { handovers: HandoverRef[]; reviewed: { role: string; outputs: string[] } | null; reworkNote: string | null } {
    const before = run.steps.filter((entry) => entry.seq < step.seq);
    const handoverOf = (entry: WorkflowStep): HandoverRef | null => {
      const output = entry.outputs.find((out) => out.handover && out.path);
      const edits = entry.handoverEdits ?? [];
      return output ? { path: output.path!, sha256: output.sha256, from: entry.role ?? "팀원", summary: entry.summary, revision: output.revision ?? null, by: entry.by ?? "member", edited: edits.length ? { from: edits[0]!.from } : null } : null;
    };
    let reviewed: { role: string; outputs: string[] } | null = null;
    const handovers: HandoverRef[] = [];
    if (isReviewer(step)) {
      const target = [...before].reverse().find((entry) => entry.kind === "work" && entry.state !== "skipped");
      if (target) {
        reviewed = { role: target.role ?? "팀원", outputs: target.outputs.filter((out) => out.path && !out.handover).map((out) => out.path!) };
        const handover = handoverOf(target);
        if (handover) handovers.push(handover);
      }
    } else {
      const previous = [...before].reverse().find((entry) => entry.state !== "skipped" && entry.outputs.some((out) => out.handover));
      const handover = previous ? handoverOf(previous) : null;
      if (handover) handovers.push(handover);
    }
    const after = run.steps.filter((entry) => entry.seq > step.seq && entry.declared?.verdict === "rework");
    const reworkNote = step.state === "rework" || step.attempt > 1 ? after.at(-1)?.declared?.note ?? null : null;
    return { handovers, reviewed, reworkNote };
  }

  /**
   * Sends a request of the step and records it BEFORE sending (a crash after the send is seen as in flight →
   * needs_check). `why`: the step's request (first / retry / rework), or another request of the same attempt.
   */
  private async dispatch(run: WorkflowRun, step: WorkflowStep, why: "first" | "retry" | "rework" | "nudge" | "answer" | "resume" | "check" | "hold" | "again", text?: string,
    extra: { permissionRetry?: { refused(requestId?: string): void; expect(requestId: string): void }; checking?: { requestId: string; readOnly: boolean } | null; /** F1 D: the person let it go past a limit, once. */ overrule?: boolean; /** F1: the person asked for it now. */ person?: boolean; /** 0.5.8: where the person decided. */ place?: CardPlace | null } = {}): Promise<WorkflowStep> {
    // 0.5.8 B5: a paused run sends nothing (the callers check first; this is the last guard).
    if (this.store.run(run.id)?.paused) throw new HttpError(409, "run_paused", PAUSED_LINE);
    // 0.5.8 53c hook (E5, HC-18): a rule step is done here by the gateway — nothing is sent to any conversation.
    if (step.rule) return this.ruleDispatch(run, step, why, extra.place ?? null);
    const { member, sessionId } = this.member(run, step);
    const work = this.workOf(run);
    if (!sessionId) {
      const failed = this.apply(run, step, step.state === "pending" || step.state === "rework" ? "start" : "answer", undefined, { problem: "이 단계를 맡을 팀원 대화가 없습니다." });
      return this.apply(run, failed, "rejected", undefined, { problem: "이 단계를 맡을 팀원 대화가 없습니다." });
    }
    // The grant's budget, asked before anything is recorded or sent (B2). A team without a grant is never asked.
    // (F1) Then the engine's usage and the loop guards. The person's 이어서 하기 on such a card lets ONE request past.
    const gated = why === "first" || why === "rework" || why === "retry" || why === "check" || why === "resume" || why === "again";
    const grantId = gated ? this.grantOf(run) : null;
    // 0.5.8 B4: 「이 단계 다시」 asked the grant's budget itself before changing anything (redo()); it is counted here.
    if (gated && why !== "again" && !extra.overrule) {
      const person = extra.person ?? (why === "retry" || why === "check");
      const held = this.limitHold(run, step, sessionId, why, text, person);
      if (held) return this.budgetHold(run, step, held.line, { why, from: step.state, text: text ?? null, checking: extra.checking ?? null, ...(held.cause !== "budget" ? { cause: held.cause, until: held.until } : {}) });
    }
    if (grantId) this.store.countDispatch(grantId, dayOf(this.now()));
    const event: StepEvent = why === "first" || why === "rework" ? "start" : why === "retry" ? "retry" : why === "again" ? "again" : why === "check" ? "check_turn" : why === "nudge" ? "turn_completed" : why === "resume" ? (step.state === "waiting_tool" ? "retry_tool" : "signal") : "answer";
    const fresh = why === "first" || why === "rework" || why === "retry" || why === "again";
    const attempt = why === "retry" || why === "again" ? step.attempt + 1 : step.attempt;
    // 0.5.8 B4: the person's sentence goes with 「이 단계 다시」 (and a 다시 실행 of that attempt); any other fresh request drops it.
    const personNote = why === "again" || why === "retry" ? step.personNote ?? null : null;
    const commandId = commandOf(run.id, step.id, attempt);
    const sent = fresh ? 1 : (step.sent ?? 0) + 1;
    const requestId = sent === 1 ? commandId : `${commandId}.${sent}`;
    const body = text ?? stepRequest({
      projectTitle: work.title, runTitle: run.title, goal: run.goal, step: { ...step, attempt, sessionId }, stepsTotal: run.steps.length,
      browser: browserOn(this.options.sessions().get(sessionId)),
      reviewedRole: member?.reviewedRole, commonInstructions: member?.commonInstructions, memberInstructions: member?.startSettings?.instructions,
      ...this.material(run, step), criteria: run.doneCriteria, scrub: (value) => this.scrub(value), use: run.use ?? null, personNote: fresh ? personNote?.text ?? null : null,
      request: run.request?.text ?? null, // 0.5.8 55b hook (E1)
    });
    const at = this.now();
    let next: WorkflowStep;
    if (why === "nudge") {
      next = { ...step, state: "dispatched", requestId, sent, nudged: true, declared: null };
      this.saveStep(run, next);
    } else {
      next = this.apply(run, step, event, undefined, {
        sessionId, commandId, requestId, sent, declared: null, waiting: null,
        ...(fresh ? { nudged: false, outputs: [], summary: null, verdict: null, startedAt: at, endedAt: null, checking: null, problem: null, answeredAgain: null, by: "member" as const, personNote, handoverEdits: [], handoverStale: null, takenOver: null } : {}),
        ...(extra.checking !== undefined ? { checking: extra.checking } : {}),
      });
    }
    let receipt: CommandReceipt | null = null;
    // 0.5.8 53a: behind a turn the person's hands stopped in this conversation, never into its held queue.
    await this.afterStop(sessionId);
    extra.permissionRetry?.expect(requestId);
    try {
      receipt = await this.options.submit({ sessionId, commandId: requestId, text: body }, { kind: "team", runId: run.id, stepId: step.id });
    } catch (error) {
      receipt = { commandId: requestId, targetRunId: "", sessionId, payloadHash: "", status: error instanceof HttpError && error.status < 500 ? "rejected" : "outcome_unknown", resultRef: null, detail: error instanceof Error ? error.message : String(error), createdAt: at, updatedAt: at };
    }
    const now = this.store.step(step.id)!;
    const sameRequest = now.requestId === requestId;
    let delivery: Delivery;
    if (receipt.status === "outcome_unknown" || receipt.status === "accepted" || receipt.status === "running") {
      delivery = "unknown";
      if (sameRequest && IN_FLIGHT.has(now.state)) this.apply(this.run(run.id), now, "lost");
    } else if (receipt.status === "rejected") {
      extra.permissionRetry?.refused(requestId);
      delivery = "refused";
      if (sameRequest && now.state === "dispatched") this.apply(this.run(run.id), now, "rejected", undefined, { problem: line(receipt.detail ?? "요청이 대화에 들어가지 못했습니다.", 300) });
    } else {
      const items = this.options.items(sessionId);
      delivery = items.some((item) => item.id === `user:${requestId}`) || now.state !== "dispatched" || !sameRequest ? "turn" : "queued";
    }
    const role = step.role ?? "팀원";
    const key = `dispatch:${requestId}`;
    if (why === "first" || why === "retry" || why === "rework" || why === "check") {
      if (why === "retry" || why === "check") this.journal(run, next, { kind: "person", action: why === "retry" ? "retry" : "check_turn", role, seq: step.seq, attempt, delivery }, [], { kind: "person" }, key, extra.place);
      else this.journal(run, next, { kind: "dispatched", role, seq: step.seq, stepKind: step.kind, attempt, delivery, why, line: delivery === "refused" ? receipt.detail : null }, [], { kind: "team", runId: run.id, stepId: step.id }, key);
    } else if (why !== "again" && (delivery === "unknown" || delivery === "refused")) {
      this.journal(run, next, delivery === "unknown" ? { kind: "needs_check", role, seq: step.seq, cause: "lost", missing: [] } : { kind: "failed", role, seq: step.seq, engineLine: receipt.detail, refused: true }, [], null, key);
    }
    return this.store.step(step.id)!;
  }

  /**
   * 0.5.8 53c (E5, HC-18): a rule step — the gateway makes the form itself (RunHooks.ruleStep); no request, no turn, no
   * card when it works. The same machine as a member's step: dispatched → running → turn_done (its outputs found and
   * hashed by the hook) → verified by the usual rule. A refusal of the converter is `needs_check` with the tool's words —
   * never done. 다시 실행 makes it again (a new revision of the same document); there is no 원본 확인 턴.
   */
  private async ruleDispatch(run: WorkflowRun, step: WorkflowStep, why: string, place: CardPlace | null): Promise<WorkflowStep> {
    if (why !== "first" && why !== "rework" && why !== "retry") throw new HttpError(409, "rule_step", "규칙 단계는 Workbench가 하는 단계라 팀원 대화가 없습니다. 「다시 실행」이나 「건너뛰기」를 골라 주세요.");
    const role = step.role ?? "팀원";
    const attempt = why === "retry" ? step.attempt + 1 : step.attempt;
    const at = this.now();
    let current = this.apply(run, step, why === "retry" ? "retry" : "start", undefined, {
      commandId: null, requestId: null, sent: 0, nudged: false, outputs: [], summary: null, verdict: null, startedAt: at, endedAt: null, checking: null, problem: null, declared: null, waiting: null,
    });
    if (why === "retry") this.journal(run, current, { kind: "person", action: "retry", role, seq: step.seq, attempt, delivery: null }, [], { kind: "person" }, `rule-retry:${step.id}:${attempt}`, place);
    current = this.apply(this.run(run.id), current, "turn_started");
    let outcome: RuleOutcome;
    try { outcome = this.hooks.ruleStep ? await this.hooks.ruleStep(this.run(run.id), current) : { ok: false, line: "이 단계를 할 변환 도구가 이 Workbench에 연결되어 있지 않습니다.", tool: null }; }
    catch (error) { outcome = { ok: false, line: error instanceof Error ? error.message : String(error), tool: null }; }
    const form = step.rule!.form;
    if (!outcome.ok) {
      const problem = line(outcome.line, 600);
      const checked = this.apply(this.run(run.id), this.step(this.run(run.id), step.id), "lost", undefined, { problem });
      this.journal(run, checked, { kind: "converted", role, seq: step.seq, form, ok: false, line: problem, tool: outcome.tool, made: [] }, [], null, `rule:${step.id}:${attempt}:failed`);
      this.kick(run.id);
      return checked;
    }
    const done = this.apply(this.run(run.id), this.step(this.run(run.id), step.id), "turn_completed", { declared: true, outputsOk: true, nudged: false, checking: false }, {
      outputs: outcome.outputs, summary: line(outcome.summary, RUN_LIMITS.summary), converted: outcome.converted.at(-1) ?? null,
      declared: { kind: "done", at: this.now(), requestId: `rule.${step.id}.${attempt}` },
    });
    const evidence: EvidenceRef[] = outcome.converted.flatMap((made) => [
      ...(made.source.artifactId ? [{ kind: "document" as const, artifactId: made.source.artifactId, revision: made.source.revision }] : []),
      ...(made.output.artifactId ? [{ kind: "document" as const, artifactId: made.output.artifactId, revision: made.output.revision }] : [{ kind: "file" as const, path: made.output.path, sha256: made.output.sha256 }]),
    ]);
    this.journal(run, done, { kind: "converted", role, seq: step.seq, form, ok: true, line: null, tool: outcome.converted[0] ? `${outcome.converted[0].tool} ${outcome.converted[0].version}` : null,
      made: outcome.converted.map((made) => ({ from: made.source.path, fromRevision: made.source.revision, to: made.output.path, toRevision: made.output.revision, warnings: made.warnings.length })) }, evidence, null, `rule:${step.id}:${attempt}:made`);
    this.kick(run.id);
    return done;
  }

  // ── what the gateway observes ──────────────────────────────────────────────────────────────

  private observe(event: WorkbenchEvent) {
    if (this.closed || event.type !== "item.upserted") return;
    const { item, sessionId } = event;
    const started = userOf(item);
    const ended = item.kind === "turnEnd" && item.requestId?.startsWith("wf.") ? item.requestId : null;
    const requestId = started ?? ended;
    if (!requestId) return;
    const matches = (step: WorkflowStep) => step.requestId === requestId ||
      (item.kind === "turnEnd" && endsStep(step, item, this.options.items(sessionId)));
    const found = this.store.stepsOf(sessionId, ["dispatched", "running", "needs_check", "waiting_person", "waiting_tool", "waiting_external"]).find(matches);
    if (!found) return;
    void this.serial(found.runId, async () => {
      const run = this.run(found.runId);
      const step = this.step(run, found.id);
      if (ENDED.has(run.state) || !matches(step)) return;
      if (started) {
        if (step.state === "dispatched" || step.state === "needs_check") this.apply(run, step, "turn_started");
        return;
      }
      if (item.kind !== "turnEnd") return;
      await this.turnEnded(run, step, item);
    }).catch(() => undefined);
  }

  private engineLine(sessionId: string, requestId: string): string | null {
    const items = this.options.items(sessionId);
    const from = items.findIndex((entry) => entry.id === `user:${requestId}`);
    const after = from >= 0 ? items.slice(from) : items.slice(-20);
    const error = after.findLast((entry) => entry.kind === "notice" && entry.level === "error");
    return error?.kind === "notice" ? line(error.text, 300, (text) => this.scrub(text)) : null;
  }

  private async turnEnded(run: WorkflowRun, step: WorkflowStep, end: Extract<TranscriptItem, { kind: "turnEnd" }>) {
    const sessionId = step.sessionId!;
    const role = step.role ?? "팀원";
    const itemRef: EvidenceRef = { kind: "item", sessionId, itemId: end.id };
    if (end.cause === "restart") {
      if (IN_FLIGHT.has(step.state)) this.apply(run, step, "restart");
      return;
    }
    if (end.status !== "completed") {
      if (step.state === "waiting_person" || step.state === "waiting_tool" || step.state === "waiting_external") return;
      const engineLine = this.engineLine(sessionId, step.requestId!) ?? (end.cause === "stop" ? "사람이 멈췄습니다." : end.cause === "crash" ? "엔진이 멈췄습니다." : null);
      const failed = this.apply(run, step, "turn_failed", undefined, { problem: engineLine ?? "턴이 끝나지 못했습니다.", checking: null });
      this.journal(run, failed, { kind: "failed", role, seq: step.seq, engineLine, refused: false }, [itemRef], null, `failed:${step.requestId}`);
      await this.advance(run.id);
      return;
    }
    if (step.state === "waiting_person" || step.state === "waiting_tool" || step.state === "waiting_external") return;
    const declared = step.declared && step.declared.requestId === step.requestId ? step.declared : null;
    // Outputs looked at again now: what the member declared must still be there, and its hash is taken at the end.
    const work = this.workOf(run);
    const outputs: StepOutput[] = [];
    const facts: OutputFact[] = [];
    // The turn end looks at what `done` declared (≤ its own budget) within one call's budget (security round, finding 2).
    const turnBudget = byteBudget(RUN_FILE_BYTES.perCall, "턴 끝 확인");
    if (declared?.kind === "done") {
      for (const output of step.outputs) {
        if (!output.path) { outputs.push(output); continue; }
        const checked = await checkFile(work.cwd, output.path, [turnBudget]);
        if (checked.ok) {
          const document = this.options.documentAt?.(run.workId, checked.abs) ?? null;
          outputs.push({ ...output, sha256: checked.sha256, artifactId: document?.artifactId ?? output.artifactId, revision: document?.revision ?? output.revision ?? null });
          facts.push({ path: checked.path, sha256: checked.sha256, problem: null });
        } else {
          outputs.push({ ...output, sha256: null });
          facts.push({ path: output.path, sha256: null, problem: checked.line });
        }
      }
    }
    const outputsOk = declared?.kind === "verdict" || (Boolean(declared) && facts.every((fact) => !fact.problem));
    const checking = Boolean(step.checking);
    const move = moveStep(step.state, "turn_completed", { declared: Boolean(declared), outputsOk, nudged: Boolean(step.nudged), checking });
    if (!move.ok) return;
    if (move.ok && move.nudge) {
      // 0.5.8 B5: paused — the one nudge waits for 이어 가기 (the turn is over; nothing is in flight).
      if (this.run(run.id).paused) { this.saveStep(run, { ...step, pausedNudge: true }); return; }
      await this.dispatch(run, step, "nudge", nudgeRequest(step));
      return;
    }
    const after = this.apply(run, step, "turn_completed", { declared: Boolean(declared), outputsOk, nudged: Boolean(step.nudged), checking }, { outputs: declared?.kind === "done" ? outputs : step.outputs, checking: null });
    if (after.state === "needs_check") {
      const cause = !declared ? (checking ? "check" : "no_done") : "outputs";
      this.journal(run, after, { kind: "needs_check", role, seq: step.seq, cause, missing: facts.filter((fact) => fact.problem) }, [itemRef], null, `check:${step.requestId}`);
      await this.advance(run.id);
      return;
    }
    if (after.state !== "turn_done") return;
    const index = run.steps.findIndex((entry) => entry.id === step.id);
    const following = run.steps[index + 1];
    const nextRole = run.steps.slice(index + 1).find((entry) => !FINAL.has(entry.state))?.role ?? null;
    if (declared?.kind === "done") {
      const evidence: EvidenceRef[] = [...outputs.filter((output) => output.path && output.sha256).map((output) => ({ kind: "file" as const, path: output.path!, sha256: output.sha256! })),
        ...outputs.filter((output) => output.artifactId).map((output) => ({ kind: "document" as const, artifactId: output.artifactId!, revision: output.revision ?? null })), itemRef];
      this.journal(run, after, { kind: "done", role, seq: step.seq, outputs: facts, summary: after.summary, reviewer: step.kind === "work" && isReviewer(following) ? following!.role ?? "검토" : null, nextRole, last: index === run.steps.length - 1, basis: basisLine(after.basis) }, evidence, { kind: "team", runId: run.id, stepId: step.id }, `done:${step.requestId}`);
      await this.advance(run.id);
      return;
    }
    if (declared?.kind === "verdict") await this.applyVerdict(this.run(run.id), this.step(this.run(run.id), step.id), declared, itemRef);
  }

  /** A review / verify step's verdict, at the end of its turn: the reviewed step passes or goes back; criteria marked. */
  private async applyVerdict(run: WorkflowRun, step: WorkflowStep, declared: NonNullable<WorkflowStep["declared"]>, itemRef: EvidenceRef) {
    const index = run.steps.findIndex((entry) => entry.id === step.id);
    const target = [...run.steps.slice(0, index)].reverse().find((entry) => entry.kind === "work" && entry.state !== "skipped") ?? null;
    const verdict = declared.verdict ?? "passed";
    const at = this.now();
    const fileRefs = (declared.evidence ?? []).filter((ref) => ref.kind === "file");
    const met: { n: number; evidence: string[] }[] = [];
    const criteria = run.doneCriteria.map((criterion, position) => {
      const n = position + 1;
      if (step.kind === "verify" && declared.met?.includes(n)) { met.push({ n, evidence: fileRefs.map((ref) => (ref.kind === "file" ? ref.path : "")) }); return { ...criterion, state: "met" as const, evidence: [...fileRefs, itemRef], checkedBy: "verify" as const }; }
      if (step.kind === "verify" && declared.unmet?.includes(n)) return { ...criterion, state: "unmet" as const, evidence: [itemRef], checkedBy: "verify" as const };
      return criterion;
    });
    this.store.saveRun({ ...this.run(run.id), doneCriteria: criteria, updatedAt: at });
    let reworkAttempt = target?.attempt ?? 1;
    if (verdict === "passed") {
      this.apply(this.run(run.id), step, "pass", undefined, { verdict: "passed", summary: declared.note ?? null });
      if (target && target.state === "turn_done") this.apply(this.run(run.id), this.step(this.run(run.id), target.id), "pass", undefined, { verdict: "passed" });
    } else if (target) {
      const reworked = this.apply(this.run(run.id), this.step(this.run(run.id), target.id), "rework", undefined, { verdict: "rework" });
      reworkAttempt = reworked.attempt;
      // Every step after the reworked one up to this verdict waits for its turn again.
      for (const between of this.run(run.id).steps.filter((entry) => entry.seq > target.seq && entry.seq <= step.seq)) {
        if (between.state === "turn_done" || between.state === "verified") this.apply(this.run(run.id), between, "reset", undefined, between.id === step.id ? { verdict: "rework", summary: declared.note ?? null } : {});
      }
    } else {
      this.apply(this.run(run.id), step, "pass", undefined, { verdict, summary: declared.note ?? null });
    }
    const nextRole = run.steps.slice(index + 1).find((entry) => !FINAL.has(entry.state))?.role ?? null;
    this.journal(run, step, { kind: "verdict", role: step.role ?? "검토", seq: step.seq, reviewedRole: target?.role ?? "앞 단계", verdict, note: declared.note ?? null, met, unmet: step.kind === "verify" ? declared.unmet ?? [] : [], nextRole, attempt: reworkAttempt, last: index === run.steps.length - 1 },
      [...fileRefs, itemRef], { kind: "team", runId: run.id, stepId: step.id }, `verdict:${step.requestId}`);
    await this.advance(run.id);
  }

  // ── the member's tool (team-tool.ts parses; these decide) ──────────────────────────────────

  /** The member's run and its step in flight (or its last step, for `status`). */
  private mine(sessionId: string): { run: WorkflowRun; step: WorkflowStep } | null {
    const steps = this.store.stepsOf(sessionId, ["dispatched", "running", "waiting_person", "waiting_tool", "waiting_external", "needs_check", "turn_done", "failed", "rework", "pending", "verified", "skipped", "taken_over"]);
    const live = steps.map((step) => ({ step, run: this.store.run(step.runId) })).filter((entry) => entry.run && !ENDED.has(entry.run.state)) as { step: WorkflowStep; run: WorkflowRun }[];
    const inFlight = live.find((entry) => IN_FLIGHT.has(entry.step.state));
    return inFlight ?? live.find((entry) => entry.step.state === "waiting_tool" || entry.step.state === "waiting_person" || entry.step.state === "waiting_external") ?? live.at(-1) ?? null;
  }

  private inFlight(sessionId: string): { run: WorkflowRun; step: WorkflowStep } {
    const found = this.mine(sessionId);
    if (found?.step.state === "waiting_tool") throw new ToolRefusal("도구 복구 대기 중입니다. 사용자가 도구 다시 시도를 누르면 이어 갑니다.");
    if (found?.step.state === "taken_over") throw new ToolRefusal(TAKEN_LINE);
    if (!found || !IN_FLIGHT.has(found.step.state)) throw new ToolRefusal(found && (found.step.state === "waiting_person" || found.step.state === "waiting_external") ? "이 단계는 지금 기다리는 중입니다. 답이나 회신이 오면 Workbench가 요청을 보냅니다." : "지금 맡은 단계가 없습니다. Workbench가 단계 요청을 보낸 뒤에 쓸 수 있습니다.");
    return found;
  }

  /** `workbench-team status`. */
  status(sessionId: string): string {
    const found = this.mine(sessionId);
    if (!found) return "지금 맡은 단계가 없습니다.";
    const { run, step } = found;
    const { handovers, reviewed } = this.material(run, step);
    const lines = [
      `목표: ${line(run.goal, 600)}`,
      `내 단계: ${step.seq}단계(${run.steps.length}단계 중) · ${step.kind === "work" ? "작업" : step.kind === "review" ? "검토" : "확인"} · 시도 ${step.attempt} · 상태: ${STEP_STATE_LABEL[step.state]}`,
      `할 일: ${line(step.instruction, 600)}`,
      `넘길 것: ${step.handsOver.length ? step.handsOver.map((entry) => line(entry, 200)).join(", ") : "따로 정한 것 없음"}`,
      ...(step.kind === "work" ? [`인계 문서 자리: ${handoverPath(step)}`] : []),
      `넘겨받은 인계 문서: ${handovers.length ? handovers.map((entry) => entry.path).join(", ") : "없음"}`,
      ...(reviewed ? [`검토할 결과물: ${reviewed.outputs.length ? reviewed.outputs.join(", ") : "(없음)"}`] : []),
      ...(step.kind === "verify" ? run.doneCriteria.map((criterion, index) => `완료 기준 ${index + 1}: ${line(criterion.text, 300)} (${criterion.state === "met" ? "충족" : criterion.state === "unmet" ? "미충족" : "아직"})`) : []),
      ...(step.waiting?.kind === "person" ? [`사람의 답을 기다림: ${line(step.waiting.question, 300)}`] : step.waiting?.kind === "tool" ? [`도구 복구 대기: ${line(step.waiting.for, 300)}`] : step.waiting?.kind === "external" ? [`회신을 기다림: ${line(step.waiting.for, 300)}`] : []),
      ...(step.declared ? [`이번 요청에서 알린 것: ${step.declared.kind === "done" ? "done" : `verdict ${step.declared.verdict === "passed" ? "--pass" : "--rework"}`} (턴이 끝나면 Workbench가 확인합니다)`] : []),
    ];
    return lines.join("\n");
  }

  /** Bytes a step's current request may still have hashed (its tool calls together), forgotten oldest first. */
  private readonly requestBytes = new Map<string, ByteBudget>();

  /** One call's budget and the step request's (security round, finding 2). */
  private fileBudgets(step: WorkflowStep): ByteBudget[] {
    const key = step.requestId ?? step.id;
    let request = this.requestBytes.get(key);
    if (!request) {
      request = byteBudget(RUN_FILE_BYTES.perRequest, "이 단계 요청");
      this.requestBytes.set(key, request);
      if (this.requestBytes.size > 1_000) this.requestBytes.delete(this.requestBytes.keys().next().value!);
    }
    return [byteBudget(RUN_FILE_BYTES.perCall, "이번 요청"), request];
  }

  /** `workbench-team done`: outputs checked and hashed now (and again when the turn ends). */
  async done(sessionId: string, input: { summary: string; outputs: string[]; handover: string | null; lesson?: string | null }): Promise<string> {
    const { run } = this.inFlight(sessionId);
    return this.serial(run.id, async () => {
      const { run: now, step } = this.inFlight(sessionId);
      if (step.kind !== "work") throw new ToolRefusal("검토 · 확인 단계는 workbench-team verdict 로 끝냅니다.");
      const budgets = this.fileBudgets(step);
      const summary = line(input.summary, RUN_LIMITS.summary, (text) => this.scrub(text));
      if (!summary) throw new ToolRefusal("--summary 에 한두 문장으로 무엇을 했는지 적어 주세요.");
      if (input.outputs.length > RUN_LIMITS.outputs) throw new ToolRefusal(`결과물은 ${RUN_LIMITS.outputs}개까지 알릴 수 있습니다.`);
      const work = this.workOf(now);
      let handover = input.handover;
      if (!handover && step.handsOver.length) {
        const fallback = await checkFile(work.cwd, handoverPath(step), budgets);
        if (fallback.ok) handover = fallback.path;
        else throw new ToolRefusal(`이 단계는 넘길 것이 있어 인계 문서가 필요합니다. ${handoverPath(step)} 에 Markdown으로 쓰고 --handover 로 알려 주세요.`);
      }
      if (!handover && !input.outputs.length) throw new ToolRefusal("결과물이 하나도 없습니다. --output <경로> 로 프로젝트 안의 결과 파일을 알려 주세요.");
      const problems: string[] = [];
      const outputs: StepOutput[] = [];
      // Repeats dropped before anything is read (security round, finding 2).
      const all = [...input.outputs.map((path) => ({ path, handover: false })), ...(handover ? [{ path: handover, handover: true }] : [])]
        .filter((entry, index, list) => list.findIndex((other) => other.path.trim() === entry.path.trim() && other.handover === entry.handover) === index);
      for (const entry of all) {
        const checked = await checkFile(work.cwd, entry.path, budgets);
        if (!checked.ok) { problems.push(`${line(checked.path, 200)}: ${checked.line}`); continue; }
        if (entry.handover && !/\.md$/i.test(checked.path)) { problems.push(`${checked.path}: 인계 문서는 Markdown(.md) 파일이어야 합니다.`); continue; }
        if (outputs.some((output) => output.path === checked.path)) { if (entry.handover) outputs.find((output) => output.path === checked.path)!.handover = true; continue; }
        const document = this.options.documentAt?.(now.workId, checked.abs) ?? null;
        outputs.push({ path: checked.path, artifactId: document?.artifactId ?? null, sha256: checked.sha256, handover: entry.handover, revision: document?.revision ?? null });
      }
      if (problems.length) throw new ToolRefusal(`결과물을 확인하지 못해 받지 않았습니다.\n${problems.map((entry) => `- ${entry}`).join("\n")}`);
      // 0.5.8 53c hook (A2 by Z4): the hand-over's basis, as much as the run's 쓰임 asks (result-basis.ts); none without a 쓰임.
      const handed = outputs.find((output) => output.handover && output.path);
      const basis = handed && now.use ? checkBasis(await readFile(resolve(work.cwd, handed.path!), "utf8"), now.use, upstreamUnknowns(now, step)) : null;
      if (basis && !basis.ok) throw new ToolRefusal(basis.line);
      const lesson = input.lesson ? line(input.lesson, DONE_LESSON, (text) => this.scrub(text)) || null : null;
      this.apply(now, step, "declare", undefined, { outputs, summary, declared: { kind: "done", at: this.now(), requestId: step.requestId!, ...(lesson ? { lesson } : {}) }, ...(basis?.ok ? { basis: basis.basis } : {}) });
      return `받았습니다: 결과물 ${outputs.length}개(${outputs.map((output) => `${output.path}${output.handover ? " · 인계" : ""}`).join(", ")}).\n이 턴이 끝나면 Workbench가 파일을 다시 확인합니다. 끝난 것으로 표시하는 것은 그 뒤${run.steps.some((entry) => entry.seq > step.seq && isReviewer(entry)) ? "이고, 다음 검토 단계의 의견도 필요합니다" : "입니다"}.`;
    });
  }

  /** `workbench-team verdict` (review / verify steps). */
  async verdict(sessionId: string, input: { pass: boolean; note: string | null; met: number[]; unmet: number[]; evidence: string[] }): Promise<string> {
    const { run } = this.inFlight(sessionId);
    return this.serial(run.id, async () => {
      const { run: now, step } = this.inFlight(sessionId);
      if (step.kind === "work") throw new ToolRefusal("작업 단계는 workbench-team done 으로 끝냅니다. verdict 는 검토 · 확인 단계만 씁니다.");
      const note = input.note ? line(input.note, RUN_LIMITS.note, (text) => this.scrub(text)) : null;
      if (!input.pass && !note) throw new ToolRefusal("--rework 에는 --note 로 고칠 점을 적어 주세요.");
      if ((input.met.length || input.unmet.length) && step.kind !== "verify") throw new ToolRefusal("완료 기준 표시(--met / --unmet)는 확인 단계만 할 수 있습니다.");
      const total = now.doneCriteria.length;
      for (const n of [...input.met, ...input.unmet]) if (!Number.isInteger(n) || n < 1 || n > total) throw new ToolRefusal(`완료 기준 번호는 1부터 ${total}까지입니다.`);
      if (input.met.some((n) => input.unmet.includes(n))) throw new ToolRefusal("같은 기준을 충족과 미충족으로 함께 표시할 수 없습니다.");
      if (input.met.length && !input.evidence.length) throw new ToolRefusal("충족으로 표시하려면 근거 파일이 필요합니다: --evidence <경로>. 읽지 못한 것은 충족으로 표시하지 마세요.");
      if (input.evidence.length > RUN_LIMITS.evidence) throw new ToolRefusal(`근거는 ${RUN_LIMITS.evidence}개까지입니다.`);
      const work = this.workOf(now);
      const evidence: EvidenceRef[] = [];
      const problems: string[] = [];
      const budgets = this.fileBudgets(step);
      for (const path of [...new Set(input.evidence.map((entry) => entry.trim()))]) {
        const checked = await checkFile(work.cwd, path, budgets);
        if (checked.ok) evidence.push({ kind: "file", path: checked.path, sha256: checked.sha256 });
        else problems.push(`${line(checked.path, 200)}: ${checked.line}`);
      }
      if (problems.length) throw new ToolRefusal(`근거 파일을 확인하지 못해 받지 않았습니다.\n${problems.map((entry) => `- ${entry}`).join("\n")}`);
      this.apply(now, step, "declare", undefined, { declared: { kind: "verdict", at: this.now(), requestId: step.requestId!, verdict: input.pass ? "passed" : "rework", note, met: input.met, unmet: input.unmet, evidence } });
      return `받았습니다: ${input.pass ? "통과" : "다시 작업"} 의견.${input.met.length ? ` 충족 표시: ${input.met.join(", ")}번.` : ""}${input.unmet.length ? ` 미충족 표시: ${input.unmet.join(", ")}번.` : ""}\n이 턴이 끝나면 Workbench가 반영합니다.`;
    });
  }

  /** `workbench-team ask`: the step waits for the person; one card. */
  async ask(sessionId: string, input: { question: string; choices: string[] }): Promise<string> {
    const { run } = this.inFlight(sessionId);
    return this.serial(run.id, () => {
      const { run: now, step } = this.inFlight(sessionId);
      const question = line(input.question, RUN_LIMITS.question, (text) => this.scrub(text));
      if (!question) throw new ToolRefusal("--question 에 물을 것을 적어 주세요.");
      if (input.choices.length > RUN_LIMITS.choices) throw new ToolRefusal(`보기는 ${RUN_LIMITS.choices}개까지입니다.`);
      const choices = input.choices.map((choice) => line(choice, RUN_LIMITS.choice, (text) => this.scrub(text))).filter(Boolean);
      // 0.5.8 Z2 (rule 10, HC-17): the person already answered this very question in this run (or in the plan) — it is
      // answered from that record, never asked again. The step goes on; the journal and a passage say so.
      const before = this.answeredBefore(now, question);
      if (before) {
        const at = this.now();
        this.saveStep(now, { ...step, answeredAgain: { question, answer: before.answer, from: before.from, at } });
        this.journal(now, step, { kind: "answered_again", role: step.role ?? "팀원", seq: step.seq, question, answer: before.answer, from: before.from }, [], null, `again:${step.id}:${step.requestId}:${questionKey(question)}`);
        return `이 질문에는 사람이 이미 답했습니다${before.from === "plan" ? "(작전지도의 정할 것)" : ""}: ${before.answer}\n그 답대로 이어 가세요. 같은 것을 다시 묻지 마세요. 다른 것이 필요하면 무엇이 다른지 적어 다시 물으세요.`;
      }
      const waited = this.waitPerson(now, step, question, choices, undefined);
      this.journal(now, waited, { kind: "asked", role: step.role ?? "팀원", seq: step.seq, question, choices: choices.length }, [], { kind: "team", runId: now.id, stepId: step.id }, `ask:${waited.waiting?.kind === "person" ? waited.waiting.cardItemId : step.id}`);
      return "물었습니다. 사람의 답이 오면 Workbench가 이 대화로 보냅니다. 이 턴은 여기서 마치세요.";
    });
  }

  /** 0.5.8 Z2 (rule 10): the person's earlier answer to the same question in this run, newest first; null when none. */
  private answeredBefore(run: WorkflowRun, question: string): { answer: string; from: "run" | "plan" } | null {
    const key = questionKey(question);
    if (!key) return null;
    const found = [...(run.answers ?? [])].reverse().find((entry) => questionKey(entry.question) === key);
    return found ? { answer: found.answer, from: found.from } : null;
  }

  private waitPerson(run: WorkflowRun, step: WorkflowStep, question: string, choices: string[], hold: Extract<NonNullable<WorkflowStep["waiting"]>, { kind: "person" }>["hold"], event: StepEvent = "ask"): WorkflowStep {
    const at = this.now();
    const cardItemId = `wf-card:${step.id}:${step.attempt}:${(step.sent ?? 0)}:${at}`;
    const next = this.apply(run, step, event, undefined, { waiting: { kind: "person", question, ...(choices.length ? { choices } : {}), askedAt: at, cardItemId, ...(hold ? { hold } : {}) } });
    const who = step.role ?? "팀원";
    this.options.upsertItem(step.sessionId!, { kind: "notice", id: cardItemId, level: "info", text: `사람 기다림 · 「${line(who, 40)}」${hold ? "의 요청이 허락 범위 밖입니다" : "의 질문"}: ${question}${choices.length ? ` (보기: ${choices.join(" / ")})` : ""}`, at, ask: "open" });
    return next;
  }

  /** `workbench-team wait`: quietly waits for something outside. */
  async wait(sessionId: string, input: { for: string; tool?: boolean; until: string | null; key: string | null; folder: string | null }): Promise<string> {
    const { run } = this.inFlight(sessionId);
    return this.serial(run.id, () => {
      const { run: now, step } = this.inFlight(sessionId);
      const awaited = line(input.for, RUN_LIMITS.awaited, (text) => this.scrub(text));
      if (!awaited) throw new ToolRefusal("--for 에 무엇을 기다리는지 적어 주세요.");
      if (input.tool) {
        if (this.requestHold(step)) throw new ToolRefusal("이 요청은 이미 권한 결정을 기다립니다. 기존 권한 카드에서 결정해 주세요.");
        if (input.until || input.key || input.folder) throw new ToolRefusal("도구 복구 대기에는 날짜, 회신 열쇠, 폴더를 지정할 수 없습니다.");
        const next = this.apply(now, step, "wait_tool", undefined, { waiting: { kind: "tool", for: awaited, since: this.now() } });
        this.journal(now, next, { kind: "waits", tool: true, role: step.role ?? "팀원", seq: step.seq, awaited, until: null, key: false, folder: null }, [], { kind: "team", runId: now.id, stepId: step.id }, `wait:${step.requestId}`);
        return "도구 복구 대기로 기록했습니다. 사용자가 도구 다시 시도를 누르면 이어 갑니다. 이 턴은 여기서 마치세요.";
      }
      let until: number | null = null;
      if (input.until) {
        const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(input.until.trim());
        const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), match[4] ? Number(match[4]) : 9, match[5] ? Number(match[5]) : 0) : null;
        if (!date || Number.isNaN(date.getTime()) || date.getMonth() !== Number(match![2]) - 1) throw new ToolRefusal("--until 은 YYYY-MM-DD (또는 YYYY-MM-DD HH:MM) 입니다.");
        until = date.getTime();
        if (until <= this.now()) throw new ToolRefusal("--until 이 이미 지난 날짜입니다.");
        if (until > this.now() + RUN_LIMITS.waitDays * 86_400_000) throw new ToolRefusal(`--until 은 ${RUN_LIMITS.waitDays}일 안이어야 합니다.`);
      }
      const key = input.key?.trim() || null;
      if (key && !/^[\w.:@-]{1,120}$/.test(key)) throw new ToolRefusal("--key 는 120자 안의 글자 · 숫자 · . : @ - _ 입니다.");
      let folder: string | null = null;
      if (input.folder) {
        const work = this.workOf(now);
        const probe = input.folder.replace(/\/+$/, "");
        if (!insideFolder(work.cwd, ".", probe.startsWith("/") ? probe : `${work.cwd}/${probe}`)) throw new ToolRefusal("--folder 는 프로젝트 폴더 안이어야 합니다.");
        folder = probe;
      }
      const next = this.apply(now, step, "wait", undefined, { waiting: { kind: "external", for: awaited, until, signal: null, since: this.now(), key, folder } });
      this.journal(now, next, { kind: "waits", role: step.role ?? "팀원", seq: step.seq, awaited, until, key: Boolean(key), folder }, [], { kind: "team", runId: now.id, stepId: step.id }, `wait:${step.requestId}`);
      return `기다리기로 했습니다: ${awaited}${until ? ` (${input.until}까지)` : ""}. 회신이 오면 Workbench가 이 대화로 한 번 알려 줍니다. 이 턴은 여기서 마치세요.`;
    });
  }

  // ── 0.5.8 53b: a draft of something that goes outside (초안은 AI, 보내는 것은 나) ──────────────────
  // The draft itself, its card and the hand-off are bots/outward-service.ts. Here only the step: it waits on the person's
  // card (waiting_external with `outward`, which 「회신 옴」, a date, a key or a folder never ends), and goes on when the
  // person decided — with the person's own words, never anything that says the member or Workbench sent something.

  /**
   * `workbench-team draft` (through the outward service): `make` stores the draft for this step (inside the run's
   * serial section) and names it; the step then waits for the person's card. Refused when no step is in flight here.
   */
  async awaitOutward(sessionId: string, make: (run: WorkflowRun, step: WorkflowStep) => { draftId: string; revision: number; fact: Extract<JournalFact, { kind: "drafted" }> }): Promise<{ runId: string; stepId: string }> {
    const { run } = this.inFlight(sessionId);
    return this.serial(run.id, () => {
      const { run: now, step } = this.inFlight(sessionId);
      const made = make(now, step);
      const next = this.apply(now, step, "wait", undefined, { waiting: { kind: "external", for: line(`사람이 초안(판 ${made.revision})을 읽고 보내기`, RUN_LIMITS.awaited), until: null, signal: null, since: this.now(), key: null, folder: null, outward: { draftId: made.draftId, revision: made.revision } } });
      this.journal(now, next, made.fact, [], { kind: "team", runId: now.id, stepId: step.id }, `drafted:${made.draftId}:${made.revision}`);
      return { runId: now.id, stepId: step.id };
    });
  }

  /** 53b (review F6): refused unless this conversation's step is in flight (checked before a draft's files are copied). */
  assertInFlight(sessionId: string): void { this.inFlight(sessionId); }

  /** The step that waits on this draft revision (null: none — the card is stale). */
  outwardWaiting(runId: string, stepId: string, draftId: string, revision: number): WorkflowStep | null {
    const run = this.store.run(runId);
    const step = run?.steps.find((entry) => entry.id === stepId) ?? null;
    if (!run || run.state === "done" || run.state === "cancelled" || !step || step.state !== "waiting_external" || step.waiting?.kind !== "external") return null;
    const outward = step.waiting.outward;
    return outward && outward.draftId === draftId && outward.revision === revision ? step : null;
  }

  /**
   * The person decided on the draft (the outward service calls it after recording the draft's state), bound to the
   * revision the step waits on. `handed` only journals (the step keeps waiting for 「보냈음」); `sent` journals
   * "사람이 보냄" and either waits for the answer (`reply`: 회신 대기, 「회신 옴」 ends it) or lets the member go on;
   * `declined` / `rewrite` let the member go on with the person's words (`text`, the request).
   */
  outwardDecided(runId: string, stepId: string, draftId: string, revision: number, outcome: { action: "handed" | "sent" | "declined" | "rewrite"; text: string | null; reply: boolean; awaited: string; fact: Extract<JournalFact, { kind: "outward" }> }, place: CardPlace | null): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      if (run.paused && outcome.action !== "handed") throw new HttpError(409, "run_paused", PAUSED_LINE);
      const step = this.outwardWaiting(runId, stepId, draftId, revision);
      if (!step || step.waiting?.kind !== "external") throw new HttpError(409, "card_changed", "바뀌었습니다. 다시 확인해 주세요.");
      const key = `outward:${draftId}:${revision}:${outcome.action}`;
      if (outcome.action === "handed") {
        this.journal(run, step, outcome.fact, [], { kind: "person" }, key, place);
        return this.view(runId);
      }
      if (outcome.action === "sent" && outcome.reply) {
        // 회신 대기: the same step waits for the answer, as a member's `wait` would (「회신 옴」 ends it).
        const next: WorkflowStep = { ...step, waiting: { kind: "external", for: line(outcome.awaited, RUN_LIMITS.awaited), until: null, signal: null, since: this.now(), key: null, folder: null, outward: null } };
        this.saveStep(run, next);
        this.journal(run, next, outcome.fact, [], { kind: "person" }, key, place);
        return this.view(runId);
      }
      const marked: WorkflowStep = { ...step, waiting: { ...step.waiting, signal: "person" } };
      const sent = await this.dispatch(run, marked, "resume", outcome.text ?? undefined, { person: true, place });
      this.journal(run, sent, { ...outcome.fact, delivery: this.deliveryOf(sent) }, [], { kind: "person" }, key, place);
      return this.view(runId);
    });
  }

  /** `workbench-team lesson`. */
  async lesson(sessionId: string, input: { text: string }): Promise<string> {
    const found = this.mine(sessionId);
    if (!found) throw new ToolRefusal("지금 맡은 단계가 없습니다.");
    return this.serial(found.run.id, async () => {
      const run = this.run(found.run.id);
      const step = this.step(run, found.step.id);
      const text = line(input.text, RUN_LIMITS.lesson, (value) => this.scrub(value));
      if (!text) throw new ToolRefusal("--text 에 교훈을 적어 주세요.");
      const { member } = this.member(run, step);
      const evidence: EvidenceRef[] = step.requestId ? [{ kind: "item", sessionId, itemId: `user:${step.requestId}` }] : [];
      // 0.5.7 D2: a lent expert's lesson no longer goes to its memory from an unverified step. It is kept on the step like
      // anyone's; only `done --lesson` of a step that is verified when the run ends done is offered (bots/offer-lend.ts).
      const lessons = step.lessons ?? [];
      if (lessons.length >= RUN_LIMITS.lessons) throw new ToolRefusal(`한 단계에 교훈은 ${RUN_LIMITS.lessons}개까지입니다.`);
      this.saveStep(run, { ...step, lessons: [...lessons, text] });
      this.journal(run, step, { kind: "lesson", role: step.role ?? "팀원", seq: step.seq, text, expert: null }, evidence, { kind: "team", runId: run.id, stepId: step.id }, null);
      return member?.expertId
        ? "교훈을 단계에 남겼습니다(업무일지에 보입니다). 전문가의 기억 후보로는 workbench-team done --lesson 으로 적은 교훈만, 일감이 끝나고 이 단계가 확인된 뒤에 올라갑니다."
        : "교훈 후보를 단계에 남겼습니다(업무일지에 보입니다).";
    });
  }

  // ── B2: the broker's hold, and "unattended" ─────────────────────────────────────────────────

  /**
   * The approval broker held a request of this conversation (outside the grant): the step in flight waits for the
   * person with ONE card (이번만 허용 / 범위에 추가 / 거절). Null: no team step is in flight here (the broker shows its
   * usual card).
   */
  async held(sessionId: string, holdId: string, request: PermissionRequest, decision: Extract<PolicyDecision, { decision: "hold" }>): Promise<{ runId: string; stepId: string } | null> {
    const found = this.mine(sessionId);
    if (!found || (!IN_FLIGHT.has(found.step.state) && found.step.state !== "waiting_tool")) return null;
    return this.serial(found.run.id, () => {
      const run = this.run(found.run.id);
      const step = this.store.step(found.step.id);
      if (!step || (!IN_FLIGHT.has(step.state) && step.state !== "waiting_tool")) return null;
      if (step.state === "waiting_tool" && holdId !== `${sessionId}|${step.requestId}`) return null;
      // What was asked, by its kind and target (the engine's own prompt — "이 명령을 실행할까요?" — names nothing).
      const target = request.targets.join(", ");
      const title = line(target ? `${HOLD_KIND[request.kind] ?? HOLD_KIND.other} — ${target}` : request.title || HOLD_KIND.other, 200, (text) => this.scrub(text));
      const waited = this.waitPerson(run, step, `허락 범위 밖 요청: ${title}`, [...HOLD_CHOICES], { id: holdId, grantId: decision.grantId, rule: decision.rule, message: line(decision.message, 300), request }, "hold");
      this.journal(run, waited, { kind: "held", role: step.role ?? "팀원", seq: step.seq, title }, [], null, `held:${holdId}`);
      return { runId: run.id, stepId: step.id };
    });
  }

  /** For the broker: a team step's request is in flight here and no person is looking at this conversation. */
  unattended(sessionId: string): boolean {
    const found = this.mine(sessionId);
    return Boolean(found && IN_FLIGHT.has(found.step.state) && !this.hooks.present?.(sessionId));
  }

  // ── a person's actions (routes) ─────────────────────────────────────────────────────────────

  private closeCard(step: WorkflowStep, said: string) {
    if (step.waiting?.kind !== "person" || !step.waiting.cardItemId || !step.sessionId) return;
    this.options.upsertItem(step.sessionId, { kind: "notice", id: step.waiting.cardItemId, level: "info", text: `${said}: ${step.waiting.question}`, at: step.waiting.askedAt, ask: "answered" });
  }

  /** The person's answer to the step's card (a question, or a held request's three choices). */
  answer(runId: string, stepId: string, input: { answer?: unknown; choice?: unknown }, place: CardPlace | null = null): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      const step = this.step(run, stepId);
      if (run.paused) throw new HttpError(409, "run_paused", PAUSED_LINE);
      if (step.state !== "waiting_person" || step.waiting?.kind !== "person") throw new HttpError(409, "step_state", "이 단계는 지금 답을 기다리지 않습니다.");
      const waiting = step.waiting;
      let answer = typeof input.answer === "string" ? input.answer : "";
      if (typeof input.choice === "number" && waiting.choices?.[input.choice] !== undefined) answer = waiting.choices[input.choice]!;
      if (typeof input.choice === "string" && (waiting.choices?.includes(input.choice) || (waiting.hold && input.choice === "현재 팀 권한으로 다시 시도"))) answer = input.choice;
      answer = answer.trim();
      if (!answer) throw new HttpError(400, "answer_empty", "답을 적거나 보기를 골라 주세요.");
      if (answer.length > RUN_LIMITS.answer) throw new HttpError(400, "answer_long", `답은 ${RUN_LIMITS.answer}자까지입니다.`);
      const role = step.role ?? "팀원";
      if (waiting.budget) {
        const budget = waiting.budget;
        if (answer === "여기까지") { this.endNow(run, place); return this.view(runId); }
        if (answer !== "이어서 하기") throw new HttpError(400, "budget_choice", "「이어서 하기」 또는 「여기까지」를 골라 주세요.");
        // (F1 D) Still held by the same kind of limit: the PERSON overrules it for this one request (the grant is not
        // changed; the next request is asked again). Freed meanwhile: it goes as before.
        const { sessionId: memberSession } = this.member(run, step);
        const still = memberSession ? this.limitHold(run, { ...step, state: budget.from }, memberSession, budget.why, budget.text ?? undefined, false) : null;
        const overrule = Boolean(still);
        this.closeCard(step, overrule ? `사람이 「이어서 하기」를 골랐습니다(${OVERRULE_DECISION})` : "사람이 「이어서 하기」를 골랐습니다");
        const restored: WorkflowStep = { ...step, state: budget.from, waiting: null };
        this.saveStep(run, restored);
        const sent = await this.dispatch(this.run(runId), restored, budget.why, budget.text ?? undefined, { ...(budget.checking ? { checking: budget.checking } : {}), overrule });
        this.journal(run, sent, overrule ? { kind: "budget_overrule", role, seq: step.seq, delivery: this.deliveryOf(sent), line: line(still!.line, 300), cause: still!.cause } : { kind: "budget_continue", role, seq: step.seq, delivery: this.deliveryOf(sent) }, [], { kind: "person" }, `answer:${waiting.cardItemId ?? step.id}`, place);
        return this.view(runId);
      }
      if (waiting.hold) {
        if (waiting.recoverTool && answer === "기존 요청 거절 후 도구 다시 시도") {
          const blocked = this.store.step(step.id);
          if (blocked?.state !== "waiting_tool" || blocked.waiting?.kind !== "tool" || !this.hooks.answerHold) throw new HttpError(409, "card_changed", CARD_CHANGED);
          await this.hooks.answerHold(waiting.hold.id, "deny");
          this.closeCard(step, answer);
          const sent = await this.dispatch(run, blocked, "resume", retryToolRequest(blocked, blocked.waiting.for, value => this.scrub(value)), { person: true, place });
          this.journal(run, sent, { kind: "answered", role, seq: step.seq, answer, hold: "deny", delivery: this.deliveryOf(sent) }, [], { kind: "person" }, `answer:${waiting.cardItemId}`, place);
          return this.view(runId);
        }
        const permissionRetry = this.hooks.permissionRetryRecorder?.(waiting.hold.id);
        if (answer === "현재 팀 권한으로 다시 시도") {
          const { team, member } = this.member(run, step);
          if (!team?.localAccess || !member || memberAccess(member) === "plan" || !this.hooks.clearHold) throw new HttpError(409, "team_access", "PC에서 팀 접근 방식을 먼저 정해 주세요.");
          if (this.hooks.canRetryHold && !this.hooks.canRetryHold(waiting.hold.id)) {
            permissionRetry?.refused();
            throw new HttpError(409, "hold_still_outside", "현재 팀 권한으로는 이 요청을 실행할 수 없습니다. 실행할 요청을 확인하고 ‘이번만 허용’을 선택하세요.");
          }
          this.hooks.clearHold(waiting.hold.id);
          this.closeCard(step, answer);
          const sent = await this.dispatch(run, step, "hold", "현재 팀 권한으로 같은 단계를 이어 가세요. 필요한 명령과 도구를 다시 요청하면 각각 현재 권한으로 판정합니다.", { permissionRetry });
          this.journal(run, sent, { kind: "answered", role, seq: step.seq, answer, hold: null, delivery: this.deliveryOf(sent) }, [], { kind: "person" }, `answer:${waiting.cardItemId ?? step.id}`, place);
          return this.view(runId);
        }
        const choice = HOLD_VALUE[answer as keyof typeof HOLD_VALUE];
        if (!choice) throw new HttpError(400, "hold_choice", "「이번만 허용」, 「범위에 추가」, 「거절」 중 하나를 골라 주세요.");
        const answered = this.hooks.answerHold ? await this.hooks.answerHold(waiting.hold.id, choice) : "request";
        const how = typeof answered === "string" ? answered : answered.how;
        // 범위에 추가: what could not be added is said on the card, with why (the broker's words).
        const notAdded = typeof answered === "string" ? [] : answered.notAdded ?? [];
        this.closeCard(step, `사람이 「${answer}」을 골랐습니다${notAdded.length ? ` (범위에 넣지 못함 — ${notAdded.map((entry) => line(entry, 200, (text) => this.scrub(text))).join("; ")})` : ""}`);
        if (how === "turn") {
          const resumed = this.apply(run, step, "answer", undefined, { waiting: null });
          this.saveStep(run, { ...resumed, state: "running" });
          this.journal(run, resumed, { kind: "answered", role, seq: step.seq, answer, hold: choice, delivery: "turn_continues" }, [], { kind: "person" }, `answer:${waiting.cardItemId ?? step.id}`, place);
        } else {
          const sent = await this.dispatch(run, step, "hold", holdRequest(step, waiting.hold.request.title, choice), { permissionRetry: choice === "deny" ? undefined : permissionRetry });
          this.journal(run, sent, { kind: "answered", role, seq: step.seq, answer, hold: choice, delivery: this.deliveryOf(sent) }, [], { kind: "person" }, `answer:${waiting.cardItemId ?? step.id}`, place);
        }
      } else {
        this.closeCard(step, "사람이 답했습니다");
        // 0.5.8 Z2 (rule 10): the answer becomes the record the next question of this run is compared with.
        const fresh = this.run(runId);
        this.store.saveRun({ ...fresh, answers: [...(fresh.answers ?? []), { question: waiting.question, answer: line(answer, RUN_LIMITS.answer, (text) => this.scrub(text)), from: "run" as const, at: this.now() }].slice(-50), updatedAt: fresh.updatedAt });
        const sent = await this.dispatch(this.run(runId), step, "answer", answerRequest(step, waiting.question, answer, (text) => this.scrub(text)));
        this.journal(run, sent, { kind: "answered", role, seq: step.seq, answer: line(answer, 600, (text) => this.scrub(text)), hold: null, delivery: this.deliveryOf(sent) }, [], { kind: "person" }, `answer:${waiting.cardItemId ?? step.id}`, place);
      }
      return this.view(runId);
    });
  }

  /** What the journal can say about a request just sent (by its step as it is now). */
  private deliveryOf(step: WorkflowStep): Delivery {
    if (step.state === "needs_check") return "unknown";
    if (step.state === "failed") return "refused";
    if (step.state !== "dispatched") return "turn";
    return this.options.items(step.sessionId!).some((item) => item.id === `user:${step.requestId}`) ? "turn" : "queued";
  }

  /** 「회신 옴」 (the person), with an optional note and a file of the project. */
  arrived(runId: string, stepId: string, input: { note?: unknown; file?: unknown }, place: CardPlace | null = null): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      const step = this.step(run, stepId);
      if (run.paused) throw new HttpError(409, "run_paused", PAUSED_LINE);
      if (step.state !== "waiting_external") throw new HttpError(409, "step_state", "이 단계는 지금 회신을 기다리지 않습니다.");
      // 0.5.8 53b: a draft waiting on the person's card is answered there (내가 보낸다 / 고쳐서 다시 / 보내지 않기), not here.
      if (step.waiting?.kind === "external" && step.waiting.outward) throw new HttpError(409, "step_outward", "이 단계는 보낼 초안을 기다립니다. 초안 카드에서 정해 주세요.");
      const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, RUN_LIMITS.arrivedNote) : null;
      let file: string | null = null;
      const evidence: EvidenceRef[] = [];
      if (typeof input.file === "string" && input.file.trim()) {
        const checked = await checkFile(this.workOf(run).cwd, input.file, [byteBudget(RUN_FILE_BYTES.perCall, "이번 요청")]);
        if (!checked.ok) throw new HttpError(400, "arrived_file", `${checked.path}: ${checked.line}`);
        file = checked.path;
        evidence.push({ kind: "file", path: checked.path, sha256: checked.sha256 });
      }
      await this.resume(run, step, { signal: "person", note, file, key: null }, evidence, place);
      return this.view(runId);
    });
  }

  /** Ends a wait once: the step's request says what arrived; a second signal finds the step no longer waiting. */
  private async resume(run: WorkflowRun, step: WorkflowStep, arrival: Arrival, evidence: EvidenceRef[] = [], place: CardPlace | null = null): Promise<boolean> {
    if (step.state !== "waiting_external" || step.waiting?.kind !== "external") return false;
    const waiting = step.waiting;
    // 0.5.8 B5: paused — what arrived is kept on the wait (once); 이어 가기 ends the wait with it. Nothing is sent now.
    if (this.run(run.id).paused) {
      if (waiting.arrived) return false;
      this.saveStep(run, { ...step, waiting: { ...waiting, arrived: { signal: arrival.signal, note: arrival.note, file: arrival.file, key: arrival.key, evidence, at: this.now() } } });
      return true;
    }
    const marked: WorkflowStep = { ...step, waiting: { ...waiting, signal: arrival.signal } };
    const sent = await this.dispatch(run, marked, "resume", resumeRequest(marked, waiting.for, arrival, (text) => this.scrub(text)), { person: arrival.signal === "person" });
    // The budget held it (nothing sent): its card and entry say so; 이어서 하기 sends this same request.
    if (sent.waiting?.kind === "person" && sent.waiting.budget) return true;
    this.journal(run, sent, { kind: "resumed", role: step.role ?? "팀원", seq: step.seq, signal: arrival.signal, until: waiting.until, file: arrival.file, note: arrival.note, delivery: this.deliveryOf(sent) },
      evidence, arrival.signal === "person" ? { kind: "person" } : null, `resume:${step.id}:${step.attempt}:${waiting.since}`, place);
    return true;
  }

  /** A hub delivery with a key: every wait that named that key ends (once). Answers how many resumed. */
  async hubDelivered(key: string, note: string | null = null): Promise<number> {
    let count = 0;
    for (const run of this.store.live()) {
      for (const step of run.steps) {
        if (step.state !== "waiting_external" || step.waiting?.kind !== "external" || !step.waiting.key || step.waiting.key !== key) continue;
        const done = await this.serial(run.id, () => this.resume(this.run(run.id), this.step(this.run(run.id), step.id), { signal: "hub", note, file: null, key }));
        if (done) count += 1;
      }
    }
    return count;
  }

  /** 0.5.7 F3: the folders (absolute) that steps of live runs wait on (`wait --folder`), for the folder watcher. */
  watchedFolders(): string[] {
    const out = new Set<string>();
    for (const run of this.store.live()) {
      const work = this.options.works().get(run.workId);
      if (!work) continue;
      for (const step of run.steps) {
        if (step.state !== "waiting_external" || step.waiting?.kind !== "external" || !step.waiting.folder) continue;
        const folder = step.waiting.folder;
        out.add(folder.startsWith("/") ? folder : `${work.cwd.replace(/\/+$/, "")}/${folder.replace(/^\.\/+/, "")}`);
      }
    }
    return [...out];
  }

  /** The folder watcher's hook (0.5.7 F3, watch-service.ts): a file appeared at `absPath`; every wait watching its folder ends (once). */
  async fileAppeared(absPath: string): Promise<number> {
    let count = 0;
    for (const run of this.store.live()) {
      const work = this.options.works().get(run.workId);
      if (!work) continue;
      for (const step of run.steps) {
        if (step.state !== "waiting_external" || step.waiting?.kind !== "external" || !step.waiting.folder) continue;
        if (!insideFolder(work.cwd, step.waiting.folder, absPath)) continue;
        const checked = await checkFile(work.cwd, absPath, [byteBudget(RUN_FILE_BYTES.perCall, "폴더 신호")]);
        const done = await this.serial(run.id, () => this.resume(this.run(run.id), this.step(this.run(run.id), step.id), { signal: "folder", note: null, file: checked.ok ? checked.path : absPath, key: null },
          checked.ok ? [{ kind: "file", path: checked.path, sha256: checked.sha256 }] : []));
        if (done) count += 1;
      }
    }
    return count;
  }

  /** Waits with a date that has come end (once); also run at start (a date passed while the app was closed). */
  async tick(): Promise<number> {
    let count = 0;
    const now = this.now();
    for (const run of this.store.live()) {
      // 0.5.8 B5: a paused run is not woken by a date or a freed usage (이어 가기 looks again).
      if (run.paused) continue;
      for (const step of run.steps) {
        // (F1) A step held for the engine's usage goes on by itself once the usage frees (looked at from `until` on).
        if (step.state === "waiting_person" && step.waiting?.kind === "person" && step.waiting.budget?.cause === "usage" && (step.waiting.budget.until ?? 0) <= now) {
          const done = await this.serial(run.id, () => this.usageFreed(run.id, step.id)).catch(() => false);
          if (done) count += 1;
          continue;
        }
        if (step.state !== "waiting_external" || step.waiting?.kind !== "external" || step.waiting.until === null || step.waiting.until > now) continue;
        const done = await this.serial(run.id, () => this.resume(this.run(run.id), this.step(this.run(run.id), step.id), { signal: "time", note: null, file: null, key: null })).catch(() => false);
        if (done) count += 1;
      }
    }
    return count;
  }

  /** (F1) The usage that held this step frees: its request goes now (asked through the limits again), once. */
  private async usageFreed(runId: string, stepId: string): Promise<boolean> {
    const run = this.run(runId);
    const step = this.step(run, stepId);
    const budget = step.waiting?.kind === "person" ? step.waiting.budget : undefined;
    if (step.state !== "waiting_person" || !budget || budget.cause !== "usage") return false;
    const sessionId = this.member(run, step).sessionId;
    if (!sessionId || this.hooks.usageFull?.(sessionId)) return false;
    this.closeCard(step, "사용 한도가 풀려 이어 갑니다");
    const restored: WorkflowStep = { ...step, state: budget.from, waiting: null };
    this.saveStep(run, restored);
    const sent = await this.dispatch(this.run(runId), restored, budget.why, budget.text ?? undefined, budget.checking ? { checking: budget.checking } : {});
    if (sent.waiting?.kind === "person" && sent.waiting.budget) return true;
    this.journal(run, sent, { kind: "usage_freed", role: step.role ?? "팀원", seq: step.seq, delivery: this.deliveryOf(sent) }, [], null, `usage-freed:${budget.until ?? 0}:${step.id}`);
    return true;
  }

  /** The three actions of `needs_check` (and retry / skip of a failed step). */
  checkTurn(runId: string, stepId: string, place: CardPlace | null = null): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      const step = this.currentOnly(run, stepId);
      if (run.paused) throw new HttpError(409, "run_paused", PAUSED_LINE);
      if (step.state !== "needs_check") throw new HttpError(409, "step_state", "이 단계는 결과 확인이 필요한 상태가 아닙니다.");
      if (step.checking) throw new HttpError(409, "step_state", "원본 확인 턴을 이미 보냈습니다.");
      const { team } = this.member(run, step);
      const commandId = commandOf(run.id, step.id, step.attempt);
      const requestId = `${commandId}.${(step.sent ?? 0) + 1}`;
      let readOnly = false;
      if (this.hooks.readOnlyTurn && step.sessionId) {
        try { readOnly = await this.hooks.readOnlyTurn({ sessionId: step.sessionId, requestId, workId: run.workId, subject: { teamId: team?.id ?? run.teamId } }); } catch { readOnly = false; }
      }
      await this.dispatch(run, step, "check", checkRequest(step, readOnly), { checking: { requestId, readOnly }, place });
      return this.view(runId);
    });
  }

  retry(runId: string, stepId: string, place: CardPlace | null = null): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      const step = this.currentOnly(run, stepId);
      if (run.paused) throw new HttpError(409, "run_paused", PAUSED_LINE);
      if (step.state === "waiting_tool" && step.waiting?.kind === "tool") {
        if (this.requestHold(step)) throw new HttpError(409, "grant_hold", "기존 권한 카드에서 먼저 결정해 주세요.");
        const text = retryToolRequest(step, step.waiting.for, value => this.scrub(value));
        const sent = await this.dispatch(run, step, "resume", text, { person: true, place });
        if (sent.waiting?.kind !== "person") this.journal(run, sent, { kind: "person", action: "retry", role: step.role ?? "팀원", seq: step.seq, attempt: step.attempt, delivery: this.deliveryOf(sent) }, [], { kind: "person" }, `tool-retry:${step.id}:${step.requestId}`, place);
        return this.view(runId);
      }
      const move = moveStep(step.state, "retry");
      if (!move.ok) throw new HttpError(409, "step_state", move.refusal);
      this.closeCard(step, "다시 실행으로 닫혔습니다");
      await this.dispatch(run, step, "retry", undefined, { place });
      return this.view(runId);
    });
  }

  skip(runId: string, stepId: string, place: CardPlace | null = null): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      const step = this.currentOnly(run, stepId);
      const skipped = this.apply(run, step, "skip", undefined, { waiting: null, checking: null, takenOver: null });
      this.closeCard(step, "건너뛰기로 닫혔습니다");
      this.journal(run, skipped, { kind: "person", action: "skip", role: step.role ?? "팀원", seq: step.seq, attempt: step.attempt, delivery: null }, [], { kind: "person" }, `skip:${step.id}:${step.attempt}`, place);
      await this.advance(runId);
      return this.view(runId);
    });
  }

  // ── 0.5.8 B5: 멈춤 / 이어 가기 ───────────────────────────────────────────────────────────────

  /**
   * 멈춤: no new request goes to any step of the run (a turn already running may finish; its result is kept and recorded,
   * but nothing is handed over); dates, deliveries and watched folders do not wake it — what arrives is kept on the wait.
   * Survives a restart (it is in the run's record). Pausing a paused run answers the same.
   */
  pause(runId: string, place: CardPlace = "pc"): Promise<RunView> {
    return this.serial(runId, () => {
      const run = this.run(runId);
      if (ENDED.has(run.state)) throw new HttpError(409, "run_ended", "이 일감은 끝났습니다.");
      if (run.paused) return this.view(runId);
      const at = this.now();
      const paused: WorkflowRun = { ...run, paused: { at, place }, updatedAt: at };
      this.store.saveRun(paused);
      this.journal(run, null, { kind: "paused", line: this.pauseLineOf(paused) }, [], { kind: "person" }, `pause:${run.id}:${at}`, place);
      this.options.publish({ type: "bots.changed", proposalId: run.proposalId, workId: run.workId, teamId: run.teamId, runId: run.id, paused: true, cards: true });
      return this.view(runId);
    });
  }

  /**
   * 이어 가기: the run goes on from where it stands — what a turn finished while paused is handed over now, a wait whose
   * answer arrived meanwhile ends with it, the one nudge that waited is sent. A step whose outcome became unknown (a
   * restart while paused) stays 「결과 확인 필요」: nothing unknown is sent again.
   */
  resumeRun(runId: string, place: CardPlace = "pc"): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      if (!run.paused) return this.view(runId);
      const at = this.now();
      this.store.saveRun({ ...run, paused: null, updatedAt: at });
      this.journal(run, null, { kind: "unpaused", since: run.paused.at }, [], { kind: "person" }, `unpause:${run.id}:${at}`, place);
      this.options.publish({ type: "bots.changed", proposalId: run.proposalId, workId: run.workId, teamId: run.teamId, runId: run.id, paused: false, cards: true });
      for (const step of this.run(runId).steps) {
        if (step.pausedNudge) {
          const now = this.run(runId);
          const fresh = this.step(now, step.id);
          this.saveStep(now, { ...fresh, pausedNudge: false });
          await this.dispatch(this.run(runId), { ...fresh, pausedNudge: false }, "nudge", nudgeRequest(fresh));
        } else if (step.state === "waiting_external" && step.waiting?.kind === "external" && step.waiting.arrived) {
          const { arrived, ...waiting } = step.waiting;
          const cleared: WorkflowStep = { ...step, waiting: { ...waiting, arrived: null } };
          this.saveStep(this.run(runId), cleared);
          await this.resume(this.run(runId), cleared, { signal: arrived.signal, note: arrived.note, file: arrived.file, key: arrived.key }, arrived.evidence);
        }
      }
      await this.advance(runId);
      return this.view(runId);
    }).then(async (view) => { await this.tick(); return this.view(view.run.id); });
  }

  /** Only the step a person acts on now (one step at a time). */
  private currentOnly(run: WorkflowRun, stepId: string): WorkflowStep {
    if (ENDED.has(run.state)) throw new HttpError(409, "run_ended", "이 일감은 끝났습니다.");
    const step = this.step(run, stepId);
    const current = this.current(run.steps);
    if (!current || current.id !== step.id) throw new HttpError(409, "step_not_current", "지금 차례인 단계에서만 할 수 있습니다.");
    return step;
  }

  /** A person marks a done criterion (met / unmet / open again), with an optional evidence file of the project. */
  tickCriterion(runId: string, criterionId: string, input: { state?: unknown; evidence?: unknown }, place: CardPlace | null = null): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      if (ENDED.has(run.state)) throw new HttpError(409, "run_ended", "이 일감은 끝났습니다.");
      const index = run.doneCriteria.findIndex((criterion) => criterion.id === criterionId);
      if (index < 0) throw new HttpError(404, "criterion_missing", "완료 기준을 찾지 못했습니다.");
      const state: DoneCriterion["state"] | null = input.state === "met" || input.state === "unmet" || input.state === "open" ? input.state : null;
      if (!state) throw new HttpError(400, "criterion_state", "state 는 met, unmet, open 중 하나입니다.");
      let evidence: EvidenceRef[] = [];
      if (typeof input.evidence === "string" && input.evidence.trim()) {
        const checked = await checkFile(this.workOf(run).cwd, input.evidence, [byteBudget(RUN_FILE_BYTES.perCall, "이번 요청")]);
        if (!checked.ok) throw new HttpError(400, "criterion_evidence", `${checked.path}: ${checked.line}`);
        evidence = [{ kind: "file", path: checked.path, sha256: checked.sha256 }];
      }
      const criteria: DoneCriterion[] = run.doneCriteria.map((criterion, position) => (position === index ? { ...criterion, state, evidence: state === "open" ? [] : evidence, checkedBy: state === "open" ? null : ("person" as const) } : criterion));
      const at = this.now();
      this.store.saveRun({ ...run, doneCriteria: criteria, updatedAt: at });
      if (state !== "open") this.journal(run, null, { kind: "tick", n: index + 1, text: run.doneCriteria[index]!.text, state, evidence: evidence[0]?.kind === "file" ? evidence[0].path : null }, evidence, { kind: "person" }, null, place);
      this.changed(run);
      await this.advance(runId);
      return this.view(runId);
    });
  }

  /** 「여기까지」: the person ends the run (not while a step's request is in flight). */
  end(runId: string, place: CardPlace | null = "pc"): Promise<RunView> {
    return this.serial(runId, () => { this.endNow(this.run(runId), place); return this.view(runId); });
  }

  /** 「여기까지」 inside the run's chain (the route, and a budget card's 여기까지). */
  private endNow(run: WorkflowRun, place: CardPlace | null = null) {
    if (ENDED.has(run.state)) return;
    const busy = run.steps.find((step) => IN_FLIGHT.has(step.state));
    if (busy) throw new HttpError(409, "step_busy", `${busy.seq}단계가 일하는 중입니다. 그 턴이 끝난 뒤에 끝내 주세요.`);
    for (const step of run.steps) this.closeCard(step, "일감이 끝나 닫혔습니다");
    const at = this.now();
    const met = run.doneCriteria.filter((criterion) => criterion.state === "met").length;
    this.store.saveRun({ ...this.run(run.id), state: "done", endedAt: at, updatedAt: at, endedBy: "person", paused: null });
    this.journal(run, null, { kind: "ended", by: "person", met, total: run.doneCriteria.length, lastVerified: run.steps.at(-1)?.state === "verified" }, [], { kind: "person" }, `run:${run.id}:ended`, place);
    this.changed(run);
    this.report(run);
    this.ended(run.id);
  }

  /** 0.5.7 D2: a run ended `done` — the hook (lessons of lent experts) is told after the record and its journal entry. */
  private ended(runId: string) {
    const run = this.store.run(runId);
    if (!run || run.state !== "done" || !this.hooks.ended) return;
    try { void Promise.resolve(this.hooks.ended(run)).catch(() => undefined); } catch { /* a hook's failure never touches the run */ }
  }

  // ── 0.5.8 53a: the person's hands (B1 이 단계는 내가 · B2 인계 문서 고치기 · B4 이 단계 다시) ──────────────
  //
  // Each is the person's initiative (never a card). The record is changed FIRST (the step no longer points at the member's
  // request), then a turn in flight is interrupted, then — when the step is to run again — the new request is sent: so a
  // turn's end can never be read as the step's result, and nothing unknown is sent again. What a step had made is kept as
  // an earlier attempt (files by hash in `kept`), never overwritten.

  private readonly memoryKept = new MemoryKept();
  /** The budget line the last redo went past (handoverChoice says it in its entry). */
  private lastOverLimit: string | null = null;
  private get kept(): Kept { return this.options.kept ?? this.memoryKept; }

  private handEvent(step: WorkflowStep, kind: HandKind, place: CardPlace, why: string | null, attempt: number, extra: Partial<HandEvent> = {}): HandEvent[] {
    return [...(step.hands ?? []), { kind, at: this.now(), place, why, attempt, ...extra }].slice(-100);
  }

  /**
   * Started, never awaited inside the run's chain: stopping an engine's turn can take as long as the engine takes, and the
   * record already moved on (a turn that still ends is not read) — the person's next act must not wait behind it.
   */
  private async interruptSession(sessionId: string) {
    try {
      const stopping = this.hooks.interrupt?.(sessionId);
      const settled = (stopping instanceof Promise ? stopping : Promise.resolve(stopping)).then(() => undefined, () => undefined);
      this.stopping.set(sessionId, { promise: settled, at: this.now() });
    } catch { /* the record already moved on; a turn that still ends is not read */ }
  }

  /**
   * A conversation whose turn the person's hands stopped: the next request to IT waits until that turn has really ended
   * (bounded) — a stop holds what is queued behind the stopped turn (sessions.ts 「멈췄기 때문에 … 보내지 않았습니다」), and
   * a team request held there would leave its step 「전달됨」 for ever. Other conversations never wait.
   */
  private readonly stopping = new Map<string, { promise: Promise<void>; at: number }>();
  private async afterStop(sessionId: string) {
    const stop = this.stopping.get(sessionId);
    if (!stop) return;
    const end = Date.now() + STOP_WAIT_MS;
    await Promise.race([stop.promise, new Promise((done) => { const timer = setTimeout(done, STOP_WAIT_MS); timer.unref?.(); })]);
    while (Date.now() < end) {
      const status = this.options.sessions().get(sessionId)?.status;
      if (!status || status === "idle" || status === "error") break;
      await new Promise((done) => { const timer = setTimeout(done, 100); timer.unref?.(); });
    }
    this.stopping.delete(sessionId);
  }

  /** A card the step showed is closed (a held request is refused at the broker: it is not run). */
  private async releaseCard(step: WorkflowStep, said: string) {
    if (step.waiting?.kind !== "person") return;
    this.closeCard(step, said);
    const hold = step.waiting.hold;
    if (hold && this.hooks.answerHold) { try { await this.hooks.answerHold(hold.id, "deny"); } catch { /* the broker's own expiry ends it */ } }
  }

  /** The files a step has made so far (declared outputs, and a work step's hand-over at its own place), checked and kept. */
  private async draftOf(run: WorkflowRun, step: WorkflowStep): Promise<StepOutput[]> {
    const work = this.workOf(run);
    const budgets = [byteBudget(RUN_FILE_BYTES.perCall, "넘겨받기")];
    const wanted = step.outputs.filter((output) => output.path).map((output) => ({ path: output.path!, handover: output.handover }));
    if (step.kind === "work" && !wanted.some((entry) => entry.handover)) wanted.push({ path: handoverPath(step), handover: true });
    const found: StepOutput[] = [];
    for (const entry of wanted) {
      const checked = await checkFile(work.cwd, entry.path, budgets);
      if (!checked.ok || found.some((output) => output.path === checked.path)) continue;
      this.kept.put(checked.abs, checked.sha256);
      const document = this.documentOf(run.workId, work.cwd, checked.path, checked.abs);
      found.push({ path: checked.path, artifactId: document?.artifactId ?? null, sha256: checked.sha256, handover: entry.handover, revision: document?.revision ?? null });
    }
    return found;
  }

  private documentOf(workId: string, cwd: string, rel: string, real: string | null = null) {
    return this.options.documentAt?.(workId, resolve(cwd, rel)) ?? (real ? this.options.documentAt?.(workId, real) ?? null : null);
  }

  /** An attempt set aside: its files kept by hash, its record added (a step that never ran adds nothing). */
  private setAside(run: WorkflowRun, step: WorkflowStep, ended: StepAttempt["ended"], why: string | null): StepAttempt[] {
    const attempts = step.attempts ?? [];
    if (step.startedAt === null && !step.outputs.length) return attempts;
    const work = this.options.works().get(run.workId);
    if (work) for (const output of step.outputs) if (output.path && output.sha256) this.kept.put(resolve(work.cwd, output.path), output.sha256);
    const record: StepAttempt = { attempt: step.attempt, by: step.by ?? "member", ended, state: step.state, outputs: step.outputs, summary: step.summary, note: step.personNote?.text ?? null, why, at: this.now() };
    return [...attempts.filter((entry) => entry.attempt !== step.attempt), record].slice(-20);
  }

  /**
   * The later steps an earlier step's redo sets back to wait for their turn again. Refused when a later WORK step already
   * finished (rule 3: a finished result is kept — the person acts on that step instead) or a later step is with the person.
   */
  private laterSteps(run: WorkflowRun, step: WorkflowStep): WorkflowStep[] {
    const back: WorkflowStep[] = [];
    for (const entry of run.steps.filter((other) => other.seq > step.seq)) {
      if (entry.state === "pending" || entry.state === "skipped") continue;
      // 53a × 53c: a finished RULE step is not a result to protect from this — Workbench makes it again from the new result
      // by the same rule (its file stays as an earlier attempt), and the person has no other way to act on it.
      if (entry.state === "verified" && entry.kind === "work" && !entry.rule) throw new HttpError(409, "later_done", `뒤 단계(${entry.seq}단계 「${line(entry.role ?? "팀원", 40)}」)가 이미 끝났습니다. 끝난 단계의 결과는 지키므로 앞 단계를 다시 하지 않습니다. 그 단계에서 하거나 「남은 계획 고치기」를 써 주세요.`);
      if (entry.state === "taken_over") throw new HttpError(409, "later_taken", `뒤 단계(${entry.seq}단계)를 사람이 하는 중입니다. 먼저 그 단계를 끝내거나 팀원에게 다시 맡겨 주세요.`);
      back.push(entry);
    }
    return back;
  }

  private async setBackSteps(run: WorkflowRun, steps: WorkflowStep[], place: CardPlace, why: string | null, interrupt: string[]): Promise<number[]> {
    const seqs: number[] = [];
    for (const entry of steps) {
      const fresh = this.step(this.run(run.id), entry.id);
      const attempts = this.setAside(run, fresh, "set_back", why);
      await this.releaseCard(fresh, "앞 단계를 다시 하기로 해 닫혔습니다");
      if (IN_FLIGHT.has(fresh.state) && fresh.sessionId) interrupt.push(fresh.sessionId);
      this.apply(this.run(run.id), fresh, "set_back", undefined, { requestId: null, declared: null, waiting: null, checking: null, outputs: [], summary: null, verdict: null, attempts, takenOver: null,
        personNote: null, handoverEdits: [], handoverStale: null, pausedNudge: false, hands: this.handEvent(fresh, "set_back", place, why, fresh.attempt + 1) });
      seqs.push(fresh.seq);
    }
    return seqs;
  }

  /** B1 inside the run's chain: the step is the person's; the member's turn (if any) interrupted after the record moved. */
  private async takeOverNow(run: WorkflowRun, step: WorkflowStep, why: string | null, place: CardPlace): Promise<WorkflowStep> {
    const move = moveStep(step.state, "take_over");
    if (!move.ok) throw new HttpError(409, "step_state", move.refusal);
    const inFlight = IN_FLIGHT.has(step.state);
    const work = this.workOf(run);
    const draft = await this.draftOf(run, step);
    // The member's draft as a document revision of its own (the person opens it in its tab and starts from it).
    for (const output of draft) {
      if (!output.path || !/\.md$/i.test(output.path)) continue;
      const document = this.options.touchDocument?.(run.workId, resolve(work.cwd, output.path), "member", step.sessionId, "팀원의 초안(사람이 넘겨받기 전)") ?? null;
      if (document) { output.artifactId = document.artifactId; output.revision = document.revision; }
    }
    const attempts = this.setAside(run, { ...step, outputs: draft.length ? draft : step.outputs }, "interrupted", why);
    await this.releaseCard(step, "사람이 이 단계를 직접 하기로 해 닫혔습니다");
    const at = this.now();
    const next = this.apply(run, this.step(this.run(run.id), step.id), "take_over", undefined, {
      requestId: null, declared: null, waiting: null, checking: null, nudged: false, pausedNudge: false, attempts, takenOver: { at, place, why, from: step.state, draft },
      outputs: draft, summary: null, verdict: null, by: "person", personNote: null, handoverEdits: [], handoverStale: null, hands: this.handEvent(step, "took_over", place, why, step.attempt + 1),
    });
    this.journal(run, next, { kind: "taken_over", role: step.role ?? "팀원", seq: step.seq, interrupted: inFlight, draft: draft.map((output) => output.path!), attempt: next.attempt, why }, [], { kind: "person" }, `take:${step.id}:${next.attempt}`, place);
    if (inFlight && step.sessionId) await this.interruptSession(step.sessionId);
    return next;
  }

  /** B1 「이 단계는 내가」: from a step running, waiting or failed (the step a person acts on now). */
  takeOver(runId: string, stepId: string, input: TakeOverInput = {}, place: CardPlace = "pc"): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      const step = this.currentOnly(run, stepId);
      await this.takeOverNow(run, step, whyOf(input.why), place);
      return this.view(runId);
    });
  }

  /**
   * B1 「결과 넣기」: the person's result becomes the step's result, checked as a member's `done` (the files exist inside the
   * project, hashed by the gateway); the next step receives it as it would a member's. A step not yet taken over is taken
   * over first (the messenger's 「내가」 + text in one message). `files`: files the MESSENGER adapter downloaded (never from
   * a route) — a Markdown file becomes a work step's hand-over, others go to 「사람/<n>단계/」 in the project.
   */
  handIn(runId: string, stepId: string, input: HandInInput = {}, place: CardPlace = "pc", files: { name: string; path: string }[] = []): Promise<RunView> {
    return this.serial(runId, async () => {
      let run = this.run(runId);
      let step = this.currentOnly(run, stepId);
      const why = whyOf(input.why);
      const text = typeof input.text === "string" ? input.text.replace(/\r\n?/g, "\n").trim() : "";
      if (text.length > HAND_TEXT_MAX) throw new HttpError(400, "hand_text_long", `글은 ${HAND_TEXT_MAX}자까지입니다.`);
      const named = Array.isArray(input.outputs) ? input.outputs.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "").map((entry) => entry.trim()) : [];
      if (named.length > HAND_OUTPUTS_MAX) throw new HttpError(400, "hand_outputs", `결과 파일은 ${HAND_OUTPUTS_MAX}개까지 넣을 수 있습니다.`);
      let handover = typeof input.handover === "string" && input.handover.trim() ? input.handover.trim() : null;
      const verdict = input.verdict === "pass" || input.verdict === "rework" ? input.verdict : null;
      const note = typeof input.note === "string" && input.note.trim() ? line(input.note, RUN_LIMITS.note, (value) => this.scrub(value)) : null;
      if (step.kind !== "work") {
        if (!verdict) throw new HttpError(400, "hand_verdict", "검토 · 확인 단계는 「통과」 또는 「다시 작업」을 골라 주세요.");
        if (verdict === "rework" && !note && !text) throw new HttpError(400, "hand_note", "「다시 작업」에는 고칠 점을 한 줄 적어 주세요.");
      } else if (!text && !handover && !named.length && !files.length && step.state !== "taken_over") {
        throw new HttpError(400, "hand_empty", "결과가 없습니다. 글을 적거나 결과 파일을 골라 주세요.");
      }
      if (step.state !== "taken_over") { step = await this.takeOverNow(run, step, why, place); run = this.run(runId); }
      const role = step.role ?? "팀원";
      const index = run.steps.findIndex((entry) => entry.id === step.id);
      const following = run.steps[index + 1];
      const nextRole = run.steps.slice(index + 1).find((entry) => !FINAL.has(entry.state))?.role ?? null;
      if (step.kind !== "work") {
        const said = note ?? (text ? line(text, RUN_LIMITS.note, (value) => this.scrub(value)) : null);
        this.store.transaction(() => this.personVerdict(run, step, verdict!, said, why, place));
        this.journal(run, this.step(this.run(runId), step.id), { kind: "handed_in", role, seq: step.seq, outputs: [], summary: said, verdict: verdict === "pass" ? "passed" : "rework", reviewer: null, nextRole, last: index === run.steps.length - 1 }, [], { kind: "person" }, `handin:${step.id}:${step.attempt}`, place);
        await this.advance(runId);
        return this.view(runId);
      }
      const work = this.workOf(run);
      const written: string[] = [];
      const extra: string[] = [];
      for (const file of files) {
        const markdown = /\.md$/i.test(file.name);
        const rel = markdown && !handover ? handoverPath(step) : `사람/${step.seq}단계/${safeName(file.name)}`;
        let data: Buffer;
        try { data = readFileSync(file.path); } catch { throw new HttpError(400, "hand_file", `${safeName(file.name)}: 받은 파일을 읽지 못했습니다.`); }
        const done = writeInProject(work.cwd, rel, data);
        if (!done.ok) throw new HttpError(400, "hand_file", done.line);
        written.push(rel);
        if (markdown && !handover) handover = rel; else extra.push(rel);
      }
      if (text && !handover) {
        const rel = handoverPath(step);
        const done = writeInProject(work.cwd, rel, `${text}\n`);
        if (!done.ok) throw new HttpError(400, "hand_file", done.line);
        written.push(rel);
        handover = rel;
      }
      // Nothing named: the draft as the person left it (e.g. the member's hand-over corrected in its tab).
      if (!handover && !named.length && !extra.length) {
        handover = step.outputs.find((output) => output.handover && output.path)?.path ?? null;
        named.push(...step.outputs.filter((output) => !output.handover && output.path).map((output) => output.path!));
      }
      if (!handover && !named.length && !extra.length) throw new HttpError(400, "hand_empty", "결과가 없습니다. 글을 적거나 결과 파일을 골라 주세요.");
      for (const rel of written) this.options.touchDocument?.(run.workId, resolve(work.cwd, rel), "person", null, "사람이 직접 한 결과");
      const budgets = [byteBudget(RUN_FILE_BYTES.perCall, "사람의 결과")];
      const outputs: StepOutput[] = [];
      const facts: OutputFact[] = [];
      const problems: string[] = [];
      const all = [...named.map((path) => ({ path, handover: false })), ...extra.map((path) => ({ path, handover: false })), ...(handover ? [{ path: handover, handover: true }] : [])];
      for (const entry of all) {
        const checked = await checkFile(work.cwd, entry.path, budgets);
        if (!checked.ok) { problems.push(`${line(checked.path, 200)}: ${checked.line}`); continue; }
        if (entry.handover && !/\.md$/i.test(checked.path)) { problems.push(`${checked.path}: 인계 문서는 Markdown(.md) 파일이어야 합니다.`); continue; }
        const same = outputs.find((output) => output.path === checked.path);
        if (same) { if (entry.handover) same.handover = true; continue; }
        this.kept.put(checked.abs, checked.sha256);
        const document = this.documentOf(run.workId, work.cwd, checked.path, checked.abs);
        outputs.push({ path: checked.path, artifactId: document?.artifactId ?? null, sha256: checked.sha256, handover: entry.handover, revision: document?.revision ?? null });
        facts.push({ path: checked.path, sha256: checked.sha256, problem: null });
      }
      if (problems.length) throw new HttpError(400, "hand_files", `결과물을 확인하지 못해 받지 않았습니다. 이 단계는 그대로 사람에게 있습니다.\n${problems.map((entry) => `- ${entry}`).join("\n")}`);
      // The first line of the person's text (a Markdown heading mark dropped) is the summary the next step reads.
      const first = text.split("\n").map((entry) => entry.replace(/^\s*#+\s*/, "").trim()).find(Boolean);
      const summary = line(first ?? (handover ? `인계 문서 ${handover}` : "사람이 직접 한 결과"), RUN_LIMITS.summary, (value) => this.scrub(value));
      const after = this.apply(run, this.step(this.run(runId), step.id), "hand_in", undefined, { outputs, summary, by: "person", takenOver: null, declared: null, verdict: null, handoverEdits: [], hands: this.handEvent(step, "handed_in", place, why, step.attempt) });
      const evidence: EvidenceRef[] = [...outputs.filter((output) => output.sha256).map((output) => ({ kind: "file" as const, path: output.path!, sha256: output.sha256! })),
        ...outputs.filter((output) => output.artifactId).map((output) => ({ kind: "document" as const, artifactId: output.artifactId!, revision: output.revision ?? null }))];
      this.journal(run, after, { kind: "handed_in", role, seq: step.seq, outputs: facts, summary, verdict: null, reviewer: isReviewer(following) ? following!.role ?? "검토" : null, nextRole, last: index === run.steps.length - 1 }, evidence, { kind: "person" }, `handin:${step.id}:${after.attempt}`, place);
      await this.advance(runId);
      return this.view(runId);
    });
  }

  /** A review / verify step the person did: pass or rework, applied at once (one transaction with the hand-in). */
  private personVerdict(run: WorkflowRun, step: WorkflowStep, verdict: "pass" | "rework", note: string | null, why: string | null, place: CardPlace) {
    const index = run.steps.findIndex((entry) => entry.id === step.id);
    const target = [...run.steps.slice(0, index)].reverse().find((entry) => entry.kind === "work" && entry.state !== "skipped") ?? null;
    const at = this.now();
    const handed = this.apply(this.run(run.id), this.step(this.run(run.id), step.id), "hand_in", undefined, { outputs: [], summary: note, by: "person", takenOver: null, verdict: verdict === "pass" ? "passed" : "rework",
      declared: { kind: "verdict", at, requestId: `person:${step.id}:${step.attempt}`, verdict: verdict === "pass" ? "passed" : "rework", note }, hands: this.handEvent(step, "handed_in", place, why, step.attempt) });
    if (verdict === "pass" || !target) {
      this.apply(this.run(run.id), handed, "pass");
      const reviewed = target ? this.step(this.run(run.id), target.id) : null;
      if (reviewed && reviewed.state === "turn_done") this.apply(this.run(run.id), reviewed, "pass", undefined, { verdict: "passed" });
      return;
    }
    this.apply(this.run(run.id), this.step(this.run(run.id), target.id), "rework", undefined, { verdict: "rework" });
    for (const between of this.run(run.id).steps.filter((entry) => entry.seq > target.seq && entry.seq <= step.seq)) {
      if (between.state === "turn_done" || between.state === "verified") this.apply(this.run(run.id), between, "reset", undefined, between.id === step.id ? { verdict: "rework", summary: note } : {});
    }
  }

  /** B1 「팀원에게 다시 맡기기」: before it is finished; what the person had made stays as an earlier attempt. */
  giveBack(runId: string, stepId: string, input: GiveBackInput = {}, place: CardPlace = "pc"): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      const step = this.currentOnly(run, stepId);
      const move = moveStep(step.state, "give_back");
      if (!move.ok) throw new HttpError(409, "step_state", move.refusal);
      const why = whyOf(input.why);
      const draft = await this.draftOf(run, step);
      const attempts = this.setAside(run, { ...step, outputs: draft, startedAt: step.startedAt ?? step.takenOver?.at ?? this.now() }, "given_back", why);
      const next = this.apply(run, step, "give_back", undefined, { takenOver: null, outputs: [], summary: null, by: "member", attempts, hands: this.handEvent(step, "given_back", place, why, step.attempt + 1) });
      this.journal(run, next, { kind: "given_back", role: step.role ?? "팀원", seq: step.seq, attempt: next.attempt, why }, [], { kind: "person" }, `giveback:${step.id}:${next.attempt}`, place);
      await this.advance(runId);
      return this.view(runId);
    });
  }

  /** B4 「이 단계 다시」 with the person's one sentence (the step a person acts on, or an earlier one whose later steps may wait again). */
  again(runId: string, stepId: string, input: AgainInput, place: CardPlace = "pc"): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      if (ENDED.has(run.state)) throw new HttpError(409, "run_ended", "이 일감은 끝났습니다.");
      if (run.paused) throw new HttpError(409, "run_paused", PAUSED_LINE);
      const step = this.step(run, stepId);
      // 53a × 53c: a rule step has no member to hand a sentence to (its 「다시 실행」, or redoing the step before it, converts again).
      if (step.rule) throw new HttpError(409, "again_rule", AGAIN_RULE_LINE);
      const note = typeof input?.note === "string" ? line(input.note, AGAIN_NOTE_MAX, (value) => this.scrub(value)) : "";
      if (!note) throw new HttpError(400, "again_note", "한 문장을 적어 주세요. 그 말을 붙여 이 단계를 다시 합니다.");
      await this.redo(run, step, { note, why: whyOf(input.why), place, kind: "again" });
      return this.view(runId);
    });
  }

  private async redo(run: WorkflowRun, step: WorkflowStep, opts: { note: string | null; why: string | null; place: CardPlace; kind: "again" | "handover_again" }): Promise<WorkflowStep> {
    const move = moveStep(step.state, "again");
    if (!move.ok) throw new HttpError(409, "step_state", move.refusal);
    const back = this.laterSteps(run, step);
    const grantId = this.grantOf(run);
    // The person asked for this one request: past the grant's budget it goes once as the person's decision (as 이어서 하기
    // on a budget card does), the grant unchanged — said in the journal. Nothing here waits for a second press.
    const refusal = grantId && this.hooks.budgetRefusal ? this.hooks.budgetRefusal(grantId) : null;
    const overLimit = refusal ? line(refusal, 300) : null;
    const interrupt: string[] = [];
    const setBack = await this.setBackSteps(run, back, opts.place, opts.why, interrupt);
    const fresh = this.step(this.run(run.id), step.id);
    const inFlight = IN_FLIGHT.has(fresh.state);
    const attempts = this.setAside(run, fresh, "replaced", opts.why);
    await this.releaseCard(fresh, "사람이 이 단계를 다시 하기로 해 닫혔습니다");
    const personNote = opts.note ? { text: opts.note, why: opts.why, at: this.now(), place: opts.place } : null;
    const prepared: WorkflowStep = { ...fresh, requestId: null, declared: null, attempts, personNote, handoverStale: null, pausedNudge: false,
      hands: this.handEvent(fresh, opts.kind, opts.place, opts.why, fresh.attempt + 1, opts.note ? { note: opts.note } : {}) };
    this.saveStep(this.run(run.id), prepared);
    if (inFlight && fresh.sessionId) interrupt.push(fresh.sessionId);
    for (const sessionId of new Set(interrupt)) await this.interruptSession(sessionId);
    const sent = await this.dispatch(this.run(run.id), prepared, "again", undefined, { overrule: true, person: true, place: opts.place });
    if (opts.kind === "again") this.journal(run, sent, { kind: "again", role: step.role ?? "팀원", seq: step.seq, attempt: sent.attempt, note: opts.note ?? "", why: opts.why, delivery: this.deliveryOf(sent), setBack, overLimit }, [], { kind: "person" }, `again:${step.id}:${sent.attempt}`, opts.place);
    this.lastOverLimit = overLimit;
    return sent;
  }

  /** B4 「이전 결과로 되돌리기」: an earlier attempt's result (its files put back from what was kept) becomes the step's result. */
  restore(runId: string, stepId: string, input: RestoreInput, place: CardPlace = "pc"): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      if (ENDED.has(run.state)) throw new HttpError(409, "run_ended", "이 일감은 끝났습니다.");
      const step = this.step(run, stepId);
      if (step.kind !== "work") throw new HttpError(409, "restore_review", "검토 · 확인 단계는 되돌리지 않습니다. 「이 단계 다시」를 써 주세요.");
      const n = Number(input?.attempt);
      const record = (step.attempts ?? []).find((entry) => entry.attempt === n);
      if (!record) throw new HttpError(404, "attempt_missing", "그 시도를 찾지 못했습니다.");
      if (!record.outputs.some((output) => output.path && output.sha256)) throw new HttpError(409, "attempt_empty", `시도 ${n}에는 되돌릴 결과물이 없습니다.`);
      const move = moveStep(step.state, "restore");
      if (!move.ok) throw new HttpError(409, "step_state", move.refusal);
      const back = this.laterSteps(run, step);
      const work = this.workOf(run);
      const budgets = [byteBudget(RUN_FILE_BYTES.perCall, "되돌리기")];
      // Every file of that attempt can be put back — checked before anything changes.
      const writes: { rel: string; data: Buffer }[] = [];
      for (const output of record.outputs) {
        if (!output.path || !output.sha256) continue;
        const now = await checkFile(work.cwd, output.path, budgets);
        if (now.ok && now.sha256 === output.sha256) continue;
        const data = this.kept.get(output.sha256);
        if (!data) throw new HttpError(409, "restore_missing", `시도 ${n}의 ${line(output.path, 200)}를 다시 만들 수 없습니다(따로 남긴 사본이 없습니다). 아무것도 바꾸지 않았습니다.`);
        if (now.ok) this.kept.put(now.abs, now.sha256);
        writes.push({ rel: output.path, data });
      }
      const why = whyOf(input.why);
      const interrupt: string[] = [];
      const setBack = await this.setBackSteps(run, back, place, why, interrupt);
      const fresh = this.step(this.run(runId), stepId);
      const attempts = this.setAside(run, fresh, "replaced", why);
      await this.releaseCard(fresh, "이전 결과로 되돌려 닫혔습니다");
      this.saveStep(this.run(runId), { ...fresh, requestId: null, declared: null });
      if (IN_FLIGHT.has(fresh.state) && fresh.sessionId) interrupt.push(fresh.sessionId);
      for (const sessionId of new Set(interrupt)) await this.interruptSession(sessionId);
      for (const entry of writes) {
        const done = writeInProject(work.cwd, entry.rel, entry.data);
        if (!done.ok) throw new HttpError(409, "restore_write", done.line);
        this.options.touchDocument?.(run.workId, done.abs, record.by, null, `시도 ${n}의 결과로 되돌림`);
      }
      const outputs = record.outputs.map((output) => {
        const document = output.path ? this.documentOf(run.workId, work.cwd, output.path) : null;
        return document ? { ...output, artifactId: document.artifactId, revision: document.revision } : output;
      });
      const after = this.apply(this.run(runId), this.step(this.run(runId), stepId), "restore", undefined, { outputs, summary: record.summary, by: record.by, takenOver: null, requestId: null, declared: null, waiting: null, checking: null,
        personNote: null, verdict: null, attempts, handoverEdits: [], handoverStale: null, hands: this.handEvent(fresh, "restored", place, why, fresh.attempt + 1, { from: n }) });
      this.journal(run, after, { kind: "restored", role: step.role ?? "팀원", seq: step.seq, restored: n, attempt: after.attempt, why, setBack }, [], { kind: "person" }, `restore:${step.id}:${after.attempt}`, place);
      await this.advance(runId);
      return this.view(runId);
    });
  }

  /** Whether a step started (in its current attempt) with what it reads — a corrected hand-over then asks the person. */
  private startedWith(step: WorkflowStep) {
    return step.startedAt !== null && AGAINABLE.has(step.state) && step.state !== "rework";
  }

  /** The hand-over document a step left (pure: nothing is recorded). */
  private handoverInfo(run: WorkflowRun, step: WorkflowStep): HandoverDoc | null {
    const output = step.outputs.find((entry) => entry.handover && entry.path);
    if (!output || step.state === "taken_over") return null;
    const work = this.options.works().get(run.workId);
    const document = work ? this.documentOf(run.workId, work.cwd, output.path!) : null;
    const index = run.steps.findIndex((entry) => entry.id === step.id);
    const next = run.steps.slice(index + 1).find((entry) => entry.state !== "skipped") ?? null;
    return { runId: run.id, stepId: step.id, seq: step.seq, role: step.role ?? "팀원", path: output.path!, artifactId: document?.artifactId ?? output.artifactId, revision: output.revision ?? null,
      current: document?.revision ?? null, sha256: output.sha256, by: step.by ?? "member", next: next ? { stepId: next.id, seq: next.seq, role: next.role ?? "팀원", started: this.startedWith(next) } : null };
  }

  /**
   * B2 「인계 문서 고치기」: the hand-over as a document the person can open in its tab. The revision the next step reads is
   * recorded first (a file that was not a document yet becomes one, its bytes kept), so the person's save is a NEW revision.
   */
  openHandover(runId: string, stepId: string): Promise<HandoverDoc> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      const step = this.step(run, stepId);
      const info = this.handoverInfo(run, step);
      if (!info) throw new HttpError(404, "handover_missing", "이 단계에는 넘긴 인계 문서가 없습니다.");
      const work = this.workOf(run);
      const checked = await checkFile(work.cwd, info.path, [byteBudget(RUN_FILE_BYTES.perCall, "인계 문서")]);
      if (checked.ok && checked.sha256 === info.sha256) this.kept.put(checked.abs, checked.sha256);
      if (checked.ok && (info.revision === null || !info.artifactId)) {
        const document = this.options.touchDocument?.(run.workId, resolve(work.cwd, info.path), step.by ?? "member", step.sessionId, "인계 문서(사람이 고치기 전)") ?? null;
        if (document && checked.sha256 === info.sha256) {
          const outputs = step.outputs.map((output) => (output.handover && output.path === info.path ? { ...output, artifactId: document.artifactId, revision: document.revision } : output));
          this.saveStep(run, { ...step, outputs });
        }
      }
      return this.handoverInfo(this.run(runId), this.step(this.run(runId), stepId))!;
    });
  }

  /** B2's bar in a document tab: the live hand-overs this document is (none: no bar). */
  handoverOf(artifactId: string): HandoverDoc[] {
    const found: HandoverDoc[] = [];
    for (const run of this.store.live()) for (const step of run.steps) {
      const info = this.handoverInfo(run, step);
      if (info && info.artifactId === artifactId && info.next && (step.state === "turn_done" || step.state === "verified")) found.push(info);
    }
    return found;
  }

  /** B2 「고친 판을 넘기기」: the revision the person saved (and saw) becomes what the next step reads. */
  editHandover(runId: string, stepId: string, input: HandoverInput, place: CardPlace = "pc"): Promise<RunView> {
    return this.serial(runId, async () => {
      await this.editHandoverNow(this.run(runId), stepId, Number(input?.revision), whyOf(input?.why), place);
      return this.view(runId);
    });
  }

  /**
   * B2 from the messenger: the WHOLE corrected file (never a free-text instruction) written at the hand-over's place as a
   * new revision, bound to the revision the notice showed (`shown`): a hand-over that moved meanwhile answers 「바뀌었습니다」.
   */
  editHandoverWith(runId: string, stepId: string, input: { data: Buffer; shown: number | typeof NOT_A_DOCUMENT | null; why?: string | null;
    shownHash?: string | null; attachments?: { name: string; path: string }[]; source?: { path: string; sha256: string } | null }, place: CardPlace): Promise<RunView> {
    return this.serial(runId, async () => {
      // 0.5.8 54c (review F1): every refusal is decided BEFORE a byte is written or a revision recorded — the same rules
      // editHandoverNow applies afterwards (run not ended, the step's state, a next step to hand to), the revision shown
      // (F2: a number = the revision the gateway has now; NOT_A_DOCUMENT = "it had no revision", accepted only while that
      // is still true; null = the messenger's notice, which named none), an empty or unchanged file.
      const run = this.run(runId);
      if (ENDED.has(run.state)) throw new HttpError(409, "run_ended", "이 일감은 끝났습니다.");
      const step = this.step(run, stepId);
      if (step.state !== "turn_done" && step.state !== "verified") throw new HttpError(409, "step_state", "이 단계의 결과가 아직 없어 인계 문서를 고칠 수 없습니다.");
      const info = this.handoverInfo(run, step);
      if (!info) throw new HttpError(404, "handover_missing", "이 단계에는 넘긴 인계 문서가 없습니다.");
      if (!info.next) throw new HttpError(409, "handover_last", "다음 단계가 없어 넘길 곳이 없습니다.");
      if (input.shown === NOT_A_DOCUMENT ? info.revision !== null : input.shown !== null && (info.revision ?? null) !== input.shown) throw new HttpError(409, "card_changed", CARD_CHANGED);
      if (input.shownHash && info.sha256 !== input.shownHash) throw new HttpError(409, "card_changed", CARD_CHANGED);
      const source = input.source;
      if (source && !step.outputs.some((output) => output.path === source.path && output.sha256 === source.sha256)) throw new HttpError(409, "card_changed", CARD_CHANGED);
      const files = input.attachments ?? [];
      if (files.length > 5 || (!input.data.length && !files.length)) throw new HttpError(400, "handover_empty", "글이나 고친 파일을 보내 주세요.");
      const work = this.workOf(run);
      const current = await checkFile(work.cwd, info.path, [byteBudget(RUN_FILE_BYTES.perCall, "인계 문서")]);
      if (!current.ok) throw new HttpError(409, "handover_file", `${current.path}: ${current.line}`);
      // The bytes the next step reads now: kept, and put back if anything after the write refuses.
      this.kept.put(current.abs, current.sha256);
      const before = readFileSync(current.abs);
      const replacements: StepOutput[] = [];
      const links: string[] = [];
      let budget = RUN_FILE_BYTES.perCall;
      for (const file of files) {
        const size = statSync(file.path).size;
        if (!size || size > budget) throw new HttpError(400, "hand_file_large", "수정 파일의 크기를 확인해 주세요.");
        budget -= size;
        const bytes = readFileSync(file.path);
        const sha256 = sha256Of(bytes);
        const name = safeName(file.name);
        const path = `사람/${run.id}/${step.seq}단계/${sha256}/${name}`;
        const saved = writeInProject(work.cwd, path, bytes);
        if (!saved.ok) throw new HttpError(400, "hand_file", saved.line);
        replacements.push({ path, sha256, artifactId: null, handover: false });
        links.push(`- ${path} (SHA-256 ${sha256})`);
      }
      const data = links.length ? Buffer.from([input.data.length ? input.data.toString("utf8") : before.toString("utf8"), "사람이 제출한 수정 파일", ...links].join("\n\n")) : input.data;
      if (sha256Of(data) === current.sha256) throw new HttpError(409, "handover_same", "보낸 파일이 지금 인계 문서와 같습니다. 고친 파일을 보내 주세요.");
      if (info.revision === null || !info.artifactId) this.options.touchDocument?.(run.workId, resolve(work.cwd, info.path), step.by ?? "member", step.sessionId, "인계 문서(사람이 고치기 전)");
      const written = writeInProject(work.cwd, info.path, data);
      if (!written.ok) throw new HttpError(400, "handover_write", written.line);
      try {
        const document = this.options.touchDocument?.(run.workId, written.abs, "person", null, "사람이 고친 인계 문서") ?? null;
        await this.editHandoverNow(this.run(runId), stepId, document?.revision ?? Number.NaN, whyOf(input.why), place, document ? null : sha256Of(data), replacements, source?.path ?? null);
      } catch (error) {
        writeInProject(work.cwd, info.path, before);
        throw error;
      }
      return this.view(runId);
    });
  }

  private async editHandoverNow(run: WorkflowRun, stepId: string, revision: number, why: string | null, place: CardPlace, plainSha: string | null = null, replacements: StepOutput[] = [], replacedPath: string | null = null) {
    if (ENDED.has(run.state)) throw new HttpError(409, "run_ended", "이 일감은 끝났습니다.");
    const step = this.step(run, stepId);
    if (step.state !== "turn_done" && step.state !== "verified") throw new HttpError(409, "step_state", "이 단계의 결과가 아직 없어 인계 문서를 고칠 수 없습니다.");
    const info = this.handoverInfo(run, step);
    if (!info) throw new HttpError(404, "handover_missing", "이 단계에는 넘긴 인계 문서가 없습니다.");
    if (!info.next) throw new HttpError(409, "handover_last", "다음 단계가 없어 넘길 곳이 없습니다.");
    const work = this.workOf(run);
    const checked = await checkFile(work.cwd, info.path, [byteBudget(RUN_FILE_BYTES.perCall, "인계 문서")]);
    if (!checked.ok) throw new HttpError(409, "handover_file", `${checked.path}: ${checked.line}`);
    const document = this.documentOf(run.workId, work.cwd, info.path, checked.abs);
    if (!plainSha) {
      if (!document) throw new HttpError(409, "handover_document", "인계 문서가 아직 문서로 열리지 않았습니다. 「인계 문서 고치기」로 연 뒤 저장해 주세요.");
      if (!Number.isSafeInteger(revision) || document.revision !== revision) throw new HttpError(409, "card_changed", CARD_CHANGED);
    } else if (checked.sha256 !== plainSha) throw new HttpError(409, "card_changed", CARD_CHANGED);
    if (checked.sha256 === info.sha256) throw new HttpError(409, "handover_same", "고친 것이 없습니다. 문서를 고쳐 저장한 뒤 넘겨 주세요.");
    this.kept.put(checked.abs, checked.sha256);
    const to = document?.revision ?? (info.revision ?? 0) + 1;
    const from = info.revision;
    const at = this.now();
    const outputs = step.outputs.filter((output) => output.handover || !replacements.length || (output.path !== replacedPath && !replacements.some((replacement) => replacement.path === output.path))).map((output) => (output.handover && output.path === info.path ? { ...output, sha256: checked.sha256, artifactId: document?.artifactId ?? output.artifactId, revision: to } : output));
    outputs.push(...replacements);
    const next = this.step(run, info.next.stepId);
    const started = this.startedWith(next);
    this.store.transaction(() => {
      this.saveStep(run, { ...step, outputs, handoverEdits: [...(step.handoverEdits ?? []), { path: info.path, artifactId: document?.artifactId ?? null, from, to, sha256: checked.sha256, at, place, why }],
        hands: this.handEvent(step, "handover_edited", place, why, step.attempt, { from, to }) });
      if (started) this.saveStep(this.run(run.id), { ...this.step(this.run(run.id), next.id), handoverStale: { fromStepId: step.id, fromSeq: step.seq, path: info.path, from, to, at } });
    });
    const evidence: EvidenceRef[] = [{ kind: "file", path: info.path, sha256: checked.sha256 },
      ...replacements.map((file) => ({ kind: "file" as const, path: file.path!, sha256: file.sha256! })), ...(document ? [{ kind: "document" as const, artifactId: document.artifactId, revision: to }] : [])];
    this.journal(run, step, { kind: "handover_edited", role: step.role ?? "팀원", seq: step.seq, path: info.path, from, to, why, nextRole: next.role ?? null, nextStarted: started }, evidence, { kind: "person" }, `handover:${step.id}:${to}:${checked.sha256.slice(0, 16)}`, place);
  }

  /** B2: the next step had started with the earlier revision — 「고친 판으로 이 단계 다시」 or 「그대로 두기」 (never a silent replay). */
  handoverChoice(runId: string, stepId: string, input: HandoverChoiceInput, place: CardPlace = "pc"): Promise<RunView> {
    return this.serial(runId, async () => {
      const run = this.run(runId);
      if (ENDED.has(run.state)) throw new HttpError(409, "run_ended", "이 일감은 끝났습니다.");
      const step = this.step(run, stepId);
      const stale = step.handoverStale;
      if (!stale) throw new HttpError(409, "handover_choice", "고를 것이 없습니다(이미 골랐습니다).");
      const role = step.role ?? "팀원";
      if (input?.choice === "keep") {
        this.saveStep(run, { ...step, handoverStale: null, hands: this.handEvent(step, "handover_kept", place, null, step.attempt, { from: stale.from, to: stale.to }) });
        this.journal(run, step, { kind: "handover_choice", role, seq: step.seq, choice: "keep", path: stale.path, to: stale.to, delivery: null }, [], { kind: "person" }, `handover-choice:${step.id}:${stale.at}`, place);
        return this.view(runId);
      }
      if (input?.choice !== "again") throw new HttpError(400, "handover_choice", "「고친 판으로 이 단계 다시」 또는 「그대로 두기」를 골라 주세요.");
      if (run.paused) throw new HttpError(409, "run_paused", PAUSED_LINE);
      const sent = await this.redo(run, step, { note: null, why: null, place, kind: "handover_again" });
      this.journal(run, sent, { kind: "handover_choice", role, seq: step.seq, choice: "again", path: stale.path, to: stale.to, delivery: this.deliveryOf(sent), overLimit: this.lastOverLimit }, [], { kind: "person" }, `handover-choice:${step.id}:${stale.at}`, place);
      return this.view(runId);
    });
  }

  /** What the person's hands may do on each step now (the screens offer only these). */
  private handsOf(run: WorkflowRun, current: WorkflowStep | null): StepHands[] {
    const ended = ENDED.has(run.state);
    return run.steps.map((step) => {
      const actions: HandAction[] = [];
      const handover = this.handoverInfo(run, step);
      if (!ended) {
        let laterOk = true;
        try { this.laterSteps(run, step); } catch { laterOk = false; }
        if (current?.id === step.id && TAKEABLE.has(step.state)) actions.push("take_over");
        if (step.state === "taken_over") actions.push("hand_in", "give_back");
        if (AGAINABLE.has(step.state) && step.startedAt !== null && laterOk && !run.paused && !step.rule) actions.push("again");
        if (step.kind === "work" && step.state !== "skipped" && laterOk && (step.attempts ?? []).some((entry) => entry.outputs.some((output) => output.path && output.sha256))) actions.push("restore");
        if (handover?.next && (step.state === "turn_done" || step.state === "verified")) actions.push("edit_handover");
        if (step.handoverStale) actions.push("handover_again", "handover_keep");
      }
      return { stepId: step.id, actions, handover, attempts: step.attempts ?? [], stale: step.handoverStale ?? null, by: step.startedAt !== null || step.state === "taken_over" ? step.by ?? "member" : null };
    });
  }

  /** E3: the person's reasons beside the results of a run (only where a why was given), with the condition by rule. */
  reasons(runId: string): HandReason[] {
    const run = this.run(runId);
    const out: HandReason[] = [];
    for (const step of run.steps) for (const event of step.hands ?? []) {
      if (!event.why) continue;
      const attempt = (step.attempts ?? []).find((entry) => entry.attempt === event.attempt - 1);
      const condition = event.kind === "took_over" ? (step.takenOver?.draft.length || attempt?.outputs.length ? `팀원의 초안 ${(attempt?.outputs.length ?? step.takenOver?.draft.length) ?? 0}개에서 시작` : "빈 데서 시작")
        : event.kind === "handover_edited" ? `인계 문서 ${event.from ?? "?"}판 → ${event.to ?? "?"}판`
        : event.kind === "again" ? `사람의 말: ${event.note ?? ""}`
        : event.kind === "restored" ? `시도 ${event.from ?? "?"}의 결과로`
        : event.kind === "given_back" ? "팀원에게 돌려줌"
        : event.kind === "set_back" ? "앞 단계를 다시 해서 차례를 다시 기다림" : "";
      out.push({ runId, stepId: step.id, seq: step.seq, role: step.role ?? "팀원", kind: event.kind, why: event.why, condition, attempt: event.attempt, place: event.place, at: event.at });
    }
    return out.sort((a, b) => a.at - b.at);
  }

  // ── journal ─────────────────────────────────────────────────────────────────────────────────

  private journal(run: Pick<WorkflowRun, "id" | "workId">, step: WorkflowStep | null, fact: JournalFact, evidence: EvidenceRef[], actor: RequestActor | null, key: string | null, place: CardPlace | null = null): JournalEntry {
    const base = journalText(fact);
    // 0.5.8 (rule 16 ③): where the person decided, when the call named it (the cards' one function always does).
    const text = place && base.decision ? { ...base, decision: `${base.decision}${placeSuffix(place)}` } : base;
    const entry: JournalEntry = { id: randomUUID(), workId: run.workId, runId: run.id, stepId: step?.id ?? null, ...text, actor, evidence, place, ...(step ? { attempt: step.attempt } : {}), at: this.now() };
    const { entry: kept, added } = this.store.addEntry(entry, key);
    if (added) this.project(run.workId);
    return kept;
  }

  /** The journal's projection into the note (one at a time per project); a conflict with the person's editing retries later. */
  project(workId: string): Promise<void> {
    const before = this.notes.get(workId) ?? Promise.resolve();
    const next = before.then(() => this.projectNow(workId)).catch(() => undefined);
    this.notes.set(workId, next);
    void next.then(() => { if (this.notes.get(workId) === next) this.notes.delete(workId); });
    return next;
  }

  private setJournalProblem(workId: string, problem: string | null) {
    for (const run of this.store.runs(workId)) {
      if ((run.journalProblem ?? null) === problem) continue;
      this.store.saveRun({ ...run, journalProblem: problem, updatedAt: run.updatedAt });
      this.changed(run);
    }
  }

  private later(workId: string) {
    if (this.closed) return;
    const previous = this.retries.get(workId);
    if (previous) clearTimeout(previous.timer);
    const delay = Math.min(previous ? previous.delay * 2 : this.options.retryMs ?? 5_000, 60_000);
    const timer = setTimeout(() => { this.retries.delete(workId); void this.project(workId); }, delay);
    timer.unref?.();
    this.retries.set(workId, { timer, delay });
  }

  private projectNow(workId: string) {
    if (this.closed) return;
    const entries = this.store.unprojected(workId);
    if (!entries.length) return;
    const work = this.options.works().get(workId);
    if (!work) return;
    try {
      const note = this.options.notes.read(work);
      if (note.problem) { this.setJournalProblem(workId, `프로젝트 노트를 읽지 못해 업무일지를 넣지 못했습니다: ${note.problem}`); return; }
      const place = placeEntries(note.source ?? "", entries, this.options.names);
      if (place.kind === "foreign") { this.setJournalProblem(workId, FOREIGN_JOURNAL); return; }
      if (place.kind === "same") { this.store.markProjected(place.present); this.setJournalProblem(workId, null); return; }
      let written: string[] = [];
      this.options.notes.write(workId, "업무일지 덧붙임", (text) => {
        const now = placeEntries(text, entries, this.options.names);
        if (now.kind !== "write") return null;
        written = [...now.written, ...now.present];
        return now.span;
      }, note.exists ? note.revision : null);
      this.store.markProjected(written.length ? written : place.written);
      this.setJournalProblem(workId, null);
      const timer = this.retries.get(workId);
      if (timer) { clearTimeout(timer.timer); this.retries.delete(workId); }
    } catch (error) {
      if (error instanceof HttpError && (error.code === "note_changed" || error.code === "editor_busy")) {
        this.setJournalProblem(workId, "노트를 고치는 중이라 업무일지를 나중에 덧붙입니다. 덮어쓰지 않습니다.");
        this.later(workId);
        return;
      }
      this.setJournalProblem(workId, `업무일지를 노트에 넣지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** 「일지 다시 쓰기」: the note's `## 업무일지` section rebuilt from the table (nothing else in the note touched). */
  async rebuildJournal(workId: string): Promise<{ entries: number }> {
    const work = this.options.works().get(workId);
    if (!work) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
    await (this.notes.get(workId) ?? Promise.resolve());
    const entries = this.store.journal(workId);
    const note = this.options.notes.read(work);
    if (note.problem) throw new HttpError(409, "note_unreadable", `프로젝트 노트를 읽지 못했습니다: ${note.problem}`);
    const place = rebuildSpan(note.source ?? "", entries, this.options.names);
    if (place.kind === "foreign") throw new HttpError(409, "journal_foreign", FOREIGN_JOURNAL);
    this.options.notes.write(workId, "업무일지 다시 씀", (text) => { const now = rebuildSpan(text, entries, this.options.names); return now.kind === "write" ? now.span : null; }, note.exists ? note.revision : null);
    this.store.markProjected(entries.map((entry) => entry.id));
    this.setJournalProblem(workId, null);
    return { entries: entries.length };
  }
}

/** 0.5.8 53a: what a member's tool call hears once the person took its step over. */
/** 0.5.8 54c (review F2): a hand-over edit made while the hand-over had no document revision says so by this value. */
export const NOT_A_DOCUMENT = "not_a_document" as const;
export const TAKEN_LINE = "사람이 이 단계를 넘겨받아 직접 하고 있습니다. 이 단계에서 더 하지 말고 이 턴을 마치세요.";

export const FOREIGN_JOURNAL = "노트에 사람이 쓴 「## 업무일지」 절이 있어 그 안에 쓰지 않았습니다. 그 절의 제목을 바꾸면 Workbench가 따로 업무일지를 덧붙입니다.";
