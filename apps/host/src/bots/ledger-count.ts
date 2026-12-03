import {
  FORMAT_FIX_WORDS, LEDGER_KIND_LABEL, TODAY_QUESTION, LEDGER_LAST_RUNS, LEDGER_UNITS, LEDGER_VERSION, durationLine, planLedger,
  type CardPlace, type JournalEntry, type LedgerBaseline, type LedgerCardKind, type LedgerCounts, type LedgerFormatOnly, type LedgerItem,
  type LedgerOutside, type LedgerPlanFacts, type LedgerQuestionKind, type LedgerSameAnswer, type LedgerStepRef, type LedgerUntouched,
  type PersonLedger, type ProposalRevision, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";
import { questionKey } from "./limit-rules.ts";
import { readEntry, seqOf, type RaiseKind } from "./ledger-read.ts";

// The person's ledger for one run, BY RULE (0.5.8 unit 51e; LEDGER_UNITS version 1). Pure: the service hands in what is
// recorded (the run, its journal, the approved revision, the approval, the grant's allowed requests, what the system said
// first, the outside answer) and gets the counts, the items and the before / after line. Nothing here reads a clock: every
// time is a recorded `at`. The same records always give the same ledger (a paused run or a restart adds no count: the
// journal keeps one entry per transition key).

/** What the system said first, as a source reports it (rule 14; the attention number itself is unit 52a's). */
export type LedgerSystemItem = { kind: string; at: number; answered: boolean; label: string };
/** Steps a later unit counts (B1 넘겨받기 / B2 고치기) — handed in as items so the unit list does not change. */
export type LedgerExtraItem = { unit: "edited" | "took_over" | /** 0.5.8 53c: 「이 결과로 넘긴다」 (result-service.ts) */ "decided_card"; label: string; at: number; place: CardPlace | null; stepSeq: number | null };

export type LedgerInput = {
  run: WorkflowRun;
  journal: readonly JournalEntry[];
  /** The approved revision the run runs (null: not found — said in `unknown`). */
  revision: ProposalRevision | null;
  approval: { at: number; place: CardPlace | null } | null;
  /** The project's 「지금은 어떻게」 was first written in THIS proposal (asked here; later plans took it from the record). */
  todayAskedHere: boolean;
  /** False when an earlier run has already counted this plan approval and interview. */
  countSetup?: boolean;
  profileRole?: "creator" | "recipient" | null;
  /** Requests the grant let through without asking, in this run's conversations and time. */
  allowed: number;
  system: readonly LedgerSystemItem[];
  extra?: readonly LedgerExtraItem[];
  outside: LedgerOutside;
};

const ENDED = new Set(["done", "cancelled"]);
const one = (text: string, max = 120) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const HOLD_LABEL = { once: "이번만 허용", add: "범위에 추가", deny: "거절" } as const;
const ACTION_LABEL = { retry: "다시 실행", skip: "건너뛰기", check_turn: "원본 확인 턴" } as const;

export function emptyCounts(): LedgerCounts {
  return { answered_question: 0, decided_card: 0, edited: 0, took_over: 0, chose: 0, passed: 0, system_first: 0 };
}

export function baselineOf(revision: ProposalRevision | null): LedgerBaseline {
  if (!revision) return { today: undefined, plan: null, unmarked: 0, noTeam: false };
  const plan = planLedger(revision);
  const marked = revision.steps.length - plan.unmarked;
  return { today: plan.today, plan: marked > 0 ? plan.withTeam : null, unmarked: plan.unmarked, noTeam: plan.noTeam };
}

/** The ledger of one run. */
export function personLedger(input: LedgerInput): PersonLedger {
  const { run, revision } = input;
  const items: LedgerItem[] = [];
  const counts = emptyCounts();
  const unknown: string[] = [];
  const add = (item: LedgerItem, by = 1) => { items.push(item); if (item.unit !== "waited_on_me" && item.unit !== "outside") counts[item.unit] += by; };
  const item = (unit: LedgerItem["unit"], kind: LedgerItem["kind"], label: string, at: number, extra: Partial<LedgerItem> = {}): LedgerItem =>
    ({ unit, kind, label, at, place: null, stepSeq: null, waitedMs: null, ...extra });

  // ── the plan: its questions, 지금은 어떻게, its approval ──────────────────────────────────────
  if (!revision) unknown.push("승인한 작전지도를 찾지 못해 정할 것과 승인은 세지 못했습니다.");
  else if (input.countSetup !== false) {
    // 「지금은 어떻게」 may come as one of the 정할 것 (then it is that question, counted once) or only as the plan's `today`.
    let todaySeen = false;
    for (const question of revision.openQuestions) {
      if (!question.answer) continue;
      const today = questionKey(question.text) === questionKey(TODAY_QUESTION);
      todaySeen ||= today;
      if (question.answeredBy === "record") add(item("passed", "answered_from_record", `${LEDGER_KIND_LABEL.answered_from_record}: 「${one(question.text)}」`, revision.at, { target: question.text, answer: question.answer }));
      else add(item("answered_question", today ? "today" : "plan", `${today ? `「${LEDGER_KIND_LABEL.today}」` : LEDGER_KIND_LABEL.plan}에 답함${today ? "" : `: 「${one(question.text)}」`} → ${one(question.answer, 80)}`, revision.at,
        { place: question.answeredBy === "person" ? question.answerPlace ?? null : null, ...(today ? {} : { target: question.text }), answer: question.answer }));
    }
    if (revision.today !== undefined && !todaySeen) {
      const said = revision.today === "unknown" ? "모름" : revision.today.join(" / ");
      if (input.todayAskedHere) add(item("answered_question", "today", `「${LEDGER_KIND_LABEL.today}」에 답함: ${one(said, 100)}`, revision.at));
      else add(item("passed", "answered_from_record", `「${LEDGER_KIND_LABEL.today}」는 앞서 한 답을 씀`, revision.at));
    }
  }
  if (input.approval) add(item("decided_card", "plan_approval", LEDGER_KIND_LABEL.plan_approval, input.approval.at,
    { place: input.approval.place, waitedMs: revision ? Math.max(0, input.approval.at - revision.at) : null }));
  else if (revision && input.countSetup !== false) unknown.push("작전지도를 언제 어디서 승인했는지 기록이 없습니다.");

  for (const entry of items) entry.phase = "setup";

  // ── the run's journal ────────────────────────────────────────────────────────────────────────
  const open = new Map<string, { card: RaiseKind; at: number; target: string | null }>();
  let lastOther: number | null = null;
  for (const entry of input.journal) {
    const start = items.length;
    const event = readEntry(entry);
    const seq = seqOf(entry.title);
    const stepKey = entry.stepId ?? "-";
    const raised = open.get(stepKey) ?? null;
    const waited = raised ? Math.max(0, entry.at - raised.at) : null;
    const close = () => open.delete(stepKey);
    switch (event.e) {
      case "amend_approval": case "amend_inflight": case "shorten_answer": case "shorten_offer": case "review_result": {
        const unit = event.e === "shorten_offer" ? "system_first" : event.e === "shorten_answer" ? "chose" : "decided_card";
        add(item(unit, event.e, entry.decision ? `${entry.title} · ${entry.decision.split(" · ")[0]}` : entry.title, entry.at, { place: event.place,
          stepSeq: entry.stepAttempts?.length === 1 ? entry.stepAttempts[0]!.seq : seq }));
        break;
      }
      case "raise":
        open.set(stepKey, { card: event.card, at: entry.at, target: event.target });
        break;
      case "answer":
        add(item("answered_question", "member", `${seq ?? "?"}단계 ${LEDGER_KIND_LABEL.member}에 답함${raised?.target ? `: 「${one(raised.target)}」` : ""}`, entry.at,
          { place: event.place, stepSeq: seq, waitedMs: waited, target: raised?.target ?? undefined, answer: event.answer }));
        close();
        break;
      case "hold_choice":
        add(item("decided_card", "hold", `${seq ?? "?"}단계 ${LEDGER_KIND_LABEL.hold}${raised?.target ? ` 「${one(raised.target, 80)}」` : ""} → ${HOLD_LABEL[event.choice]}`, entry.at,
          { place: event.place, stepSeq: seq, waitedMs: waited, target: raised?.target ?? undefined, answer: HOLD_LABEL[event.choice] }));
        close();
        break;
      case "continue": {
        const card = raised?.card === "limit_usage" || raised?.card === "limit_repeat" ? raised.card : "limit_budget";
        // The usage frees by itself: 「지금 보내기」 on it is the person's choice, not a step the work needed.
        if (card === "limit_usage") add(item("chose", "usage_now", `${seq ?? "?"}단계 ${LEDGER_KIND_LABEL.usage_now}`, entry.at, { place: event.place, stepSeq: seq }));
        else add(item("decided_card", card, `${seq ?? "?"}단계 ${LEDGER_KIND_LABEL[card]} → 이어서 하기`, entry.at, { place: event.place, stepSeq: seq, waitedMs: waited, target: card, answer: "이어서 하기" }));
        close();
        break;
      }
      case "person_step": {
        const card: LedgerCardKind = raised?.card === "step_failed" ? "step_failed" : "needs_check";
        add(item("decided_card", card, `${seq ?? "?"}단계 ${LEDGER_KIND_LABEL[card]} → ${ACTION_LABEL[event.action]}`, entry.at,
          { place: event.place, stepSeq: seq, waitedMs: waited, target: card, answer: ACTION_LABEL[event.action] }));
        close();
        break;
      }
      case "tick":
        add(item("decided_card", "criterion", entry.title, entry.at, { place: event.place }));
        break;
      case "end_person":
        add(item("decided_card", "run_end", "여기까지(일감을 끝냄)", entry.at, { place: event.place, waitedMs: lastOther !== null ? Math.max(0, entry.at - lastOther) : null }));
        break;
      case "usage_freed":
        add(item("passed", "usage_wait", `${seq ?? "?"}단계 ${LEDGER_KIND_LABEL.usage_wait}`, entry.at, { stepSeq: seq }));
        close();
        break;
      case "answered_again":
        add(item("passed", "answered_again", `${seq ?? "?"}단계 ${LEDGER_KIND_LABEL.answered_again}${event.question ? `: 「${one(event.question)}」` : ""}`, entry.at, { stepSeq: seq }));
        break;
      case "signal":
        add(item("passed", "external_signal", `${seq ?? "?"}단계 ${LEDGER_KIND_LABEL.external_signal}`, entry.at, { stepSeq: seq }));
        break;
      case "arrived":
        add(item("chose", "arrived", `${seq ?? "?"}단계 ${LEDGER_KIND_LABEL.arrived}`, entry.at, { place: event.place, stepSeq: seq }));
        break;
      case "outward":
        add(item("decided_card", "outward", `${seq ?? "?"}단계 바깥으로 보낼 초안 → ${event.choice}`, entry.at, { place: event.place, stepSeq: seq }));
        break;
      case "paused": case "unpaused":
        add(item("chose", event.e, LEDGER_KIND_LABEL[event.e], entry.at, { place: event.place }));
        break;
      default: break;
    }
    for (const counted of items.slice(start)) {
      counted.journalId = entry.id;
      counted.phase = "run";
      if (entry.attempt !== undefined) counted.attempt = entry.attempt;
      if (entry.place !== undefined && counted.place !== null) counted.place = entry.place;
    }
    if (entry.who !== "사람") lastOther = entry.at;
  }
  // A raise still open on a run that ended: the card went away undecided (the run ended around it) — not a step.

  if (input.allowed > 0) {
    items.push(item("passed", "allowed_in_scope", `${LEDGER_KIND_LABEL.allowed_in_scope} ${input.allowed}`, run.endedAt ?? run.updatedAt));
    counts.passed += input.allowed;
  }
  for (const spoken of input.system) {
    add(item("system_first", spoken.kind, spoken.label, spoken.at));
    if (spoken.answered) add(item("chose", "suggestion", `${LEDGER_KIND_LABEL.suggestion}: ${spoken.label}`, spoken.at));
  }
  for (const extra of input.extra ?? []) add(item(extra.unit, extra.unit, extra.label, extra.at, { place: extra.place, stepSeq: extra.stepSeq }));

  items.sort((a, b) => a.at - b.at);
  const steps = LEDGER_UNITS.filter((unit) => unit.class === "step").reduce((sum, unit) => sum + counts[unit.id as keyof LedgerCounts], 0);
  const waitedMs = items.reduce((sum, entry) => sum + (entry.unit !== "chose" && entry.waitedMs ? entry.waitedMs : 0), 0);
  const ended = ENDED.has(run.state);
  const baseline = baselineOf(revision);
  const outside = input.outside;
  const ledger: PersonLedger = {
    version: LEDGER_VERSION, runId: run.id, workId: run.workId, title: run.title, state: run.state, ended, endedAt: run.endedAt,
    counts, steps, stepsAtLeast: outside.state === "some", outsideUnknown: !["none", "some"].includes(outside.state),
    waitedMs, outside, baseline, items, line: "", unknown,
    waitIncomplete: items.some((entry) => entry.unit === "decided_card" && entry.waitedMs === null),
    people: { creator: input.profileRole === "creator" ? steps : null, recipient: input.profileRole === "recipient" ? steps : null },
    // 0.5.8 55a: the closing entry the amend unit writes for a run that ended well (read back, never counted).
    ...(() => { const found = input.journal.find((entry) => entry.title === "일감 끝 · 잘 끝난 조건"); return found ? { conditions: found.checked } : {}; })(),
  };
  ledger.line = ledgerLine(ledger);
  return ledger;
}

/**
 * 「지금 내가 하던 것 5가지 → 계획은 1가지 → 이번에 실제로 한 것 2가지(정한 카드 1, 답한 질문 1) · 나를 기다린 시간 40분 ·
 * 묻지 않고 지나간 것 7」. A missing baseline is said, never invented; no percentages, no "saved", no ranking.
 */
export function ledgerLine(ledger: Pick<PersonLedger, "baseline" | "counts" | "steps" | "stepsAtLeast" | "outside" | "waitedMs" | "ended" | "waitIncomplete">): string {
  const { baseline, counts } = ledger;
  const today = baseline.today === undefined ? "지금 내가 하던 것: 적힌 것 없음" : baseline.today === null ? "지금 내가 하던 것: 모름" : `지금 내가 하던 것 ${baseline.today}가지`;
  const plan = baseline.plan === null ? "계획: 적힌 것 없음" : `계획은 ${baseline.plan}가지${baseline.unmarked ? `(성격이 안 적힌 단계 ${baseline.unmarked}개는 세지 않음)` : ""}`;
  const parts = ([["decided_card", "정한 카드"], ["answered_question", "답한 질문"], ["edited", "고친 것"], ["took_over", "넘겨받은 것"]] as const)
    .filter(([id]) => counts[id] > 0).map(([id, label]) => `${label} ${counts[id]}`);
  const did = `${ledger.ended ? "이번에 실제로 한 것" : "지금까지 한 것"} ${ledger.steps}가지${ledger.stepsAtLeast ? " 이상" : ""}${parts.length ? `(${parts.join(", ")})` : ""}`;
  const outside = ledger.outside.state === "none" ? "밖에서 한 일 없음" : ledger.outside.state === "some" ? "밖에서 손으로 한 일 있음" : ledger.ended ? "밖에서 한 일은 모름" : null;
  const waited = ledger.waitedMs > 0 ? `나를 기다린 시간 ${durationLine(ledger.waitedMs)}${ledger.waitIncomplete ? " 이상 (일부 모름)" : ""}` : ledger.waitIncomplete ? "나를 기다린 시간 모름" : "나를 기다린 시간 없음";
  return [`${today} → ${plan} → ${did}`, ...(outside ? [outside] : []), waited, `묻지 않고 지나간 것 ${counts.passed}`].join(" · ");
}

// ── over runs of the same plan ──────────────────────────────────────────────────────────────────

const norm = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
export const stepRef = (step: Pick<WorkflowStep, "seq" | "role" | "kind" | "instruction">): LedgerStepRef =>
  ({ key: `${norm(step.role ?? "")}|${step.kind}|${norm(step.instruction)}`, seq: step.seq, role: step.role ?? "팀원", kind: step.kind, instruction: one(step.instruction, 200) });

/** Runs that are the same plan: the same title and the same shape of steps (role and kind in order), by rule. */
export const planKey = (run: Pick<WorkflowRun, "title" | "steps">) => `${norm(run.title)}#${run.steps.map((step) => `${norm(step.role ?? "")}:${step.kind}`).join(",")}`;

export type LedgerRunFacts = { run: WorkflowRun; ledger: PersonLedger; revision: ProposalRevision | null };

/** Steps the person never touched in each of the last `last` ended runs (newest first in `runs`). */
export function untouchedSteps(runs: readonly LedgerRunFacts[], last = LEDGER_LAST_RUNS): { lastRuns: number; steps: LedgerUntouched[] } {
  const considered = runs.filter((entry) => entry.ledger.ended).slice(0, Math.max(1, last));
  if (!considered.length) return { lastRuns: 0, steps: [] };
  const touched = (entry: LedgerRunFacts) => new Set(entry.ledger.items.filter((item) => (item.unit === "answered_question" || item.unit === "decided_card" || item.unit === "edited" || item.unit === "took_over" || item.unit === "chose") && item.stepSeq !== null).map((item) => item.stepSeq));
  const first = considered[0]!;
  const steps: LedgerUntouched[] = [];
  for (const step of first.run.steps) {
    const ref = stepRef(step);
    const everywhere = considered.every((entry) => {
      const same = entry.run.steps.find((candidate) => stepRef(candidate).key === ref.key);
      return same !== undefined && !touched(entry).has(same.seq);
    });
    if (everywhere) steps.push({ ...ref, runs: considered.length });
  }
  return { lastRuns: considered.length, steps };
}

/** Cards of the same kind and target answered the same way every time (at least twice, over the given runs). */
export function sameAnswers(runs: readonly LedgerRunFacts[]): LedgerSameAnswer[] {
  const groups = new Map<string, { step: LedgerStepRef | null; kind: LedgerCardKind | LedgerQuestionKind; target: string; answers: string[]; runs: Set<string> }>();
  for (const entry of runs) {
    for (const item of entry.ledger.items) {
      if ((item.unit !== "decided_card" && item.unit !== "answered_question") || !item.target || item.answer === undefined) continue;
      const step = item.stepSeq !== null ? entry.run.steps.find((candidate) => candidate.seq === item.stepSeq) : undefined;
      const ref = step ? stepRef(step) : null;
      const target = item.kind === "plan" || item.kind === "member" ? questionKey(item.target) : norm(item.target);
      const key = `${ref?.key ?? "-"}#${item.kind}#${target}`;
      const group = groups.get(key) ?? { step: ref, kind: item.kind as LedgerCardKind | LedgerQuestionKind, target: one(item.target, 200), answers: [], runs: new Set<string>() };
      group.answers.push(norm(item.answer));
      group.runs.add(entry.run.id);
      groups.set(key, group);
    }
  }
  return [...groups.values()].filter((group) => group.answers.length >= 2 && group.answers.every((answer) => answer === group.answers[0]))
    .map((group) => ({ step: group.step, kind: group.kind, target: group.target, answer: group.answers[0]!, times: group.answers.length, runs: group.runs.size }));
}

/** Steps whose only recorded purpose is a format fix of the previous step: nature rule / criteria, `why` with a format word. */
export function formatOnlySteps(revision: ProposalRevision | null): LedgerFormatOnly[] {
  if (!revision) return [];
  const found: LedgerFormatOnly[] = [];
  const steps = [...revision.steps].sort((a, b) => a.seq - b.seq);
  steps.forEach((step, index) => {
    if (index === 0 || (step.nature !== "rule" && step.nature !== "criteria") || !step.why) return;
    const word = FORMAT_FIX_WORDS.find((candidate) => step.why!.includes(candidate));
    if (!word) return;
    found.push({ ...stepRef(step), why: one(step.why, 200), word, previous: one(steps[index - 1]!.instruction, 200) });
  });
  return found;
}

/** The facts over runs of one plan (newest first). */
export function planFacts(runs: readonly LedgerRunFacts[], last = LEDGER_LAST_RUNS): LedgerPlanFacts {
  const untouched = untouchedSteps(runs, last);
  return {
    title: runs[0]?.run.title ?? "",
    runs: runs.length,
    lastRuns: untouched.lastRuns,
    untouched: untouched.steps,
    sameAnswer: sameAnswers(runs),
    formatOnly: formatOnlySteps(runs[0]?.revision ?? null),
  };
}
