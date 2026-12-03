import {
  WEEKLY_SOURCE, type WeeklyAnswer, type WeeklyFormat,
  CARD_PLACE_LABEL, HAND_OVER_JUDGEMENT, LEDGER_UNITS, NOTHING_LESS, RESULT_FACT_LABEL, RUN_STATE_LABEL, SAID_FIRST_LABEL, STEP_STATE_LABEL, STOP_KINDS,
  type CardPlace, type HandOverMark, type JournalEntry, type LedgerItem, type PersonCard, type PersonLedger, type ProposalQuestion, type ProposalRevision,
  type ResultFactState, type RunResults, type SaidFirstKind, type Sheet, type SheetScope, type SheetSource, type StopKind, type Talk, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";
import { inert, isoDay, PageWriter, RULE_MADE, sheetInertQuote, templateFellBack, unInert, WEEKLY_EMPTY_HEAD, WEEKLY_FACTS, WEEKLY_RULE_MADE, when, day } from "./sheet-text.ts";

import { quoteVerbatim } from "./talk-text.ts";

// The three pages, BY RULE from plain records (0.5.8 unit 55c). Pure functions: the service (sheet-service.ts) gathers
// the records; nothing here reads a store, a file, the clock or a model. Every line names its records (`SheetSource`):
// the page is the projection of what is recorded and says 「기록에 없음」 where nothing is.

/** What the builders read about one run. */
export type RunRecords = {
  run: WorkflowRun;
  workTitle: string;
  journal: readonly JournalEntry[];
  /** The approved revision the run runs, and its number (N판) among the proposal's revisions. */
  revision: ProposalRevision | null;
  revisionNumber: number | null;
  proposalId: string | null;
  ledger: PersonLedger | null;
  results: RunResults | null;
  /** The person's open cards about this run (the one list's). */
  cards: readonly PersonCard[];
};

type Entry = { text: string; sources: SheetSource[] };

// ── sources ──────────────────────────────────────────────────────────────────────────────────────

const src = {
  run: (run: WorkflowRun): SheetSource => ({ kind: "run", id: run.id, label: `일감 「${run.title}」`, open: { kind: "run", workId: run.workId, runId: run.id } }),
  step: (run: WorkflowRun, step: WorkflowStep): SheetSource => ({ kind: "step", id: step.id, label: `${step.seq}단계 「${step.role ?? step.memberId}」`, open: { kind: "run", workId: run.workId, runId: run.id, stepId: step.id } }),
  journal: (run: WorkflowRun, entry: JournalEntry): SheetSource => ({ kind: "journal", id: entry.id, label: `업무일지 ${when(entry.at)} · ${entry.title}`, open: { kind: "run", workId: run.workId, runId: run.id, stepId: entry.stepId } }),
  plan: (run: WorkflowRun, records: RunRecords, part: string): SheetSource => ({ kind: "plan", id: `${records.proposalId ?? run.id}:${records.revision?.hash ?? "-"}:${part}`, label: `작전지도 ${records.revisionNumber ?? "?"}판`, open: { kind: "run", workId: run.workId, runId: run.id } }),
  question: (run: WorkflowRun, records: RunRecords, question: ProposalQuestion): SheetSource => ({ kind: "question", id: `${records.proposalId ?? run.id}:${records.revision?.hash ?? "-"}:${question.id}`, label: `작전지도 ${records.revisionNumber ?? "?"}판 · 정할 것`, open: { kind: "run", workId: run.workId, runId: run.id } }),
  card: (card: PersonCard): SheetSource => ({ kind: "card", id: card.id, label: `카드 「${STOP_KINDS[card.kind]?.title ?? card.kind}」`, open: { kind: "card", cardId: card.id } }),
  ledger: (run: WorkflowRun, index: number | null): SheetSource => ({ kind: "ledger", id: index === null ? `${run.id}:line` : `${run.id}:${index}`, label: "사람의 장부", open: { kind: "run", workId: run.workId, runId: run.id } }),
  result: (run: WorkflowRun, path: string, revision: number | null, artifactId: string | null): SheetSource => ({ kind: "result", id: `${run.id}:${path}:${revision ?? "-"}`, label: `결과 「${path.split("/").at(-1)}」${revision ? ` ${revision}판` : ""}`, open: { kind: "document", workId: run.workId, artifactId, path } }),
  basis: (run: WorkflowRun, step: WorkflowStep, index: number): SheetSource => ({ kind: "basis", id: `${step.id}:basis:${index}`, label: `${step.seq}단계 인계 문서의 근거`, open: { kind: "run", workId: run.workId, runId: run.id, stepId: step.id } }),
  hand: (run: WorkflowRun, step: WorkflowStep, index: number): SheetSource => ({ kind: "hand", id: `${step.id}:hand:${index}`, label: `${step.seq}단계 손댄 기록`, open: { kind: "run", workId: run.workId, runId: run.id, stepId: step.id } }),
};

const placeWords = (place: CardPlace | null) => (place ? `${CARD_PLACE_LABEL[place]}에서` : "곳은 기록에 없음");
const stepName = (step: WorkflowStep) => `${step.seq}단계 「${inert(step.role ?? step.memberId, 60)}」`;
const FACT_WORD: Record<ResultFactState, string> = { yes: "예", no: "아직", none: "해당 없음" };
const ENDED = new Set<WorkflowRun["state"]>(["done", "cancelled", "failed"]);
/** The run's state as a sentence's end (「일감 「…」은 끝났습니다」). */
const STATE_SENTENCE: Record<WorkflowRun["state"], string> = {
  planned: "아직 시작 전입니다", running: "진행 중입니다", waiting_person: "내 결정을 기다립니다", waiting_external: "회신을 기다립니다", waiting_tool: "도구 복구를 기다립니다", verifying: "확인 중입니다",
  done: "끝났습니다", failed: "실패로 끝났습니다", cancelled: "취소되었습니다", needs_check: "결과 확인이 필요합니다",
};
const STEP_UNITS = new Set(LEDGER_UNITS.filter((unit) => unit.class === "step").map((unit) => unit.id));
const PERSON_ACTS = new Set(["took_over", "handover_edited", "again", "restored", "handover_again", "handover_kept", "given_back", "handed_in"]);

/** The journal entry a ledger item was read from (same run, same moment), when there is one. */
function entryOf(records: RunRecords, item: LedgerItem): JournalEntry | null {
  const candidates = records.journal.filter((entry) => entry.at === item.at && (item.stepSeq === null || entry.title.startsWith(`${item.stepSeq}단계`)));
  return candidates.length === 1 ? candidates[0]! : null;
}

/** A ledger item's sources: the ledger, and the record it was read from (journal entry, step, plan, result). */
function itemSources(records: RunRecords, item: LedgerItem, index: number): SheetSource[] {
  const run = records.run;
  const sources = [src.ledger(run, index)];
  const entry = item.journalId ? records.journal.find((entry) => entry.id === item.journalId) : entryOf(records, item);
  if (entry) sources.push(src.journal(run, entry));
  else if (item.kind === "plan_approval" || item.kind === "plan" || item.kind === "today") sources.push(src.plan(run, records, item.kind));
  const step = item.stepSeq !== null ? run.steps.find((entry_) => entry_.seq === item.stepSeq) : null;
  if (step && !entry) sources.push(src.step(run, step));
  return sources;
}

/** The step a journal entry is about. */
const stepOfEntry = (run: WorkflowRun, entry: JournalEntry) => (entry.stepId ? run.steps.find((step) => step.id === entry.stepId) ?? null : null);
const lastEntry = (records: RunRecords, step: WorkflowStep, kinds: readonly JournalEntry["kind"][]) =>
  [...records.journal].reverse().find((entry) => entry.stepId === step.id && kinds.includes(entry.kind)) ?? null;

// ── B6 넘겨주는 글 ───────────────────────────────────────────────────────────────────────────────

type HandoverParts = { done: Entry[]; decided: Entry[]; open: Entry[]; next: Entry[]; head: Entry };

function handoverParts(records: RunRecords, now: number, prefix: string): HandoverParts {
  const { run } = records;
  const done: Entry[] = [], decided: Entry[] = [], open: Entry[] = [], next: Entry[] = [];

  // 끝난 것: finished and skipped steps, then the results with their four facts.
  for (const step of run.steps) {
    if (step.state === "verified" || step.state === "skipped") {
      const entry = lastEntry(records, step, step.state === "verified" ? ["verified", "step_done"] : ["decided", "step_done"]);
      const at = entry?.at ?? step.endedAt;
      done.push({ text: `- ${prefix}${stepName(step)} ${step.state === "verified" ? "끝남" : "건너뜀"}${at ? ` · ${when(at)}` : ""}${step.by === "person" ? " · 내가 직접 함" : ""}`, sources: [src.step(run, step), ...(entry ? [src.journal(run, entry)] : [])] });
    }
  }
  for (const result of records.results?.results ?? []) {
    const facts = result.facts.map((fact) => `${RESULT_FACT_LABEL[fact.kind]}: ${FACT_WORD[fact.state]}`).join(" · ");
    done.push({ text: `- ${prefix}결과 「${inert(result.path, 160)}」${result.revision ? ` ${result.revision}판` : ""} (프로젝트 폴더) — ${facts}`, sources: [src.result(run, result.path, result.revision, result.artifactId)] });
  }

  // 정한 것: the person's decisions (the ledger's step units, with when and where), the 왜 lines, the plan's answered 정할 것.
  (records.ledger?.items ?? []).forEach((item, index) => {
    if (!STEP_UNITS.has(item.unit)) return;
    if (item.kind === "plan" || item.kind === "today") return; // written below with the question itself
    decided.push({ text: `- ${prefix}${when(item.at)} · ${inert(item.label, 200)} · ${placeWords(item.place)} 정함`, sources: itemSources(records, item, index) });
  });
  for (const step of run.steps) {
    (step.hands ?? []).forEach((event, index) => {
      if (!event.why || !PERSON_ACTS.has(event.kind)) return;
      decided.push({ text: `- ${prefix}${when(event.at)} · ${stepName(step)} — 왜: 「${inert(event.why, 200)}」`, sources: [src.hand(run, step, index), src.step(run, step)] });
    });
  }
  for (const question of records.revision?.openQuestions ?? []) {
    if (!question.answer) continue;
    const by = question.answeredBy === "person" ? "내가 답함" : question.answeredBy === "creator" ? "대화에서 한 말을 크리에이터가 받아 적음" : question.answeredBy === "record" ? "앞서 한 답에서 채움" : "누가 답했는지 기록에 없음";
    decided.push({ text: `- ${prefix}작전지도 ${records.revisionNumber ?? "?"}판 · 정할 것 「${inert(question.text, 160)}」 → 「${inert(question.answer, 160)}」 (${by})`, sources: [src.question(run, records, question)] });
  }

  // 아직 안 정한 것: open cards, open 정할 것, steps not started, 아직 모름 lines, results not yet opened by the person.
  for (const card of records.cards) open.push({ text: `- ${prefix}카드 「${STOP_KINDS[card.kind]?.title ?? card.kind}」 — ${inert(card.headline, 200)}`, sources: [src.card(card), src.run(run)] });
  if (!ENDED.has(run.state)) {
    for (const question of records.revision?.openQuestions ?? []) {
      if (question.answer) continue;
      open.push({ text: `- ${prefix}작전지도 ${records.revisionNumber ?? "?"}판 · 정할 것 「${inert(question.text, 160)}」 — 답하지 않고 승인함${question.recommended ? `(추천: 「${inert(question.recommended, 120)}」)` : ""}`, sources: [src.question(run, records, question)] });
    }
  }
  for (const step of run.steps) {
    if (step.state === "pending") open.push({ text: `- ${prefix}${stepName(step)} — ${ENDED.has(run.state) ? "하지 않고 끝남" : "아직 시작 전"}`, sources: [src.step(run, step)] });
  }
  for (const step of run.steps) {
    (step.basis?.claims ?? []).forEach((claim, index) => {
      if (claim.kind !== "unknown") return;
      open.push({ text: `- ${prefix}${stepName(step)} 인계 문서의 아직 모름: 「${inert(claim.text, 200)}」`, sources: [src.basis(run, step, index), src.step(run, step)] });
    });
  }
  for (const result of records.results?.results ?? []) {
    const opened = result.facts.find((fact) => fact.kind === "opened");
    if (opened && opened.state !== "yes") open.push({ text: `- ${prefix}결과 「${inert(result.path, 160)}」${result.revision ? ` ${result.revision}판` : ""} — 내가 아직 열어 보지 않음`, sources: [src.result(run, result.path, result.revision, result.artifactId)] });
  }

  // 이어서 하려면: where to press first, by rule.
  const current = run.steps.find((step) => !["verified", "skipped", "pending"].includes(step.state)) ?? null;
  const firstCard = records.cards[0] ?? null;
  const unopened = (records.results?.results ?? []).find((result) => result.facts.find((fact) => fact.kind === "opened")?.state !== "yes") ?? null;
  if (firstCard) next.push({ text: `- ${prefix}먼저 「지금」(메신저의 「지금 판」도 같은 목록)에서 카드 「${STOP_KINDS[firstCard.kind]?.title ?? firstCard.kind}」를 정하세요: ${inert(firstCard.headline, 200)}`, sources: [src.card(firstCard)] });
  else if (run.paused) next.push({ text: `- ${prefix}${when(run.paused.at)}에 멈춘 일감입니다. 일감 카드의 「이어 가기」를 누르면 ${current ? `${current.seq}단계부터` : "남은 단계부터"} 이어 갑니다.`, sources: [src.run(run)] });
  else if (ENDED.has(run.state)) {
    if (unopened) next.push({ text: `- ${prefix}일감은 ${STATE_SENTENCE[run.state]}. 결과 「${inert(unopened.path, 160)}」부터 열어 보세요 — 프로젝트 페이지의 일감 카드 「결과」에 있습니다.`, sources: [src.run(run), src.result(run, unopened.path, unopened.revision, unopened.artifactId)] });
    else next.push({ text: `- ${prefix}일감은 ${STATE_SENTENCE[run.state]}. 같은 일을 다시 하려면 프로젝트 페이지의 「팀 꾸리기」에서 시작합니다.`, sources: [src.run(run)] });
  } else if (current?.state === "taken_over") next.push({ text: `- ${prefix}${stepName(current)}는 내가 넘겨받아 하는 중입니다. 일감 카드의 「결과 넣기」로 이어 갑니다.`, sources: [src.step(run, current)] });
  else if (current?.state === "waiting_tool" && current.waiting?.kind === "tool") next.push({ text: `- ${prefix}${stepName(current)}의 작업이 도구에서 멈췄습니다. ${inert(current.waiting.for, 120)}. 복구되면 「도구 다시 시도」로 이어 갑니다.`, sources: [src.step(run, current)] });
  else if (current?.state === "waiting_external" && current.waiting?.kind === "external") next.push({ text: `- ${prefix}${stepName(current)}가 「${inert(current.waiting.for, 120)}」을 기다립니다. 오면 일감 카드의 「회신 옴」을 누르거나, 날짜 · 폴더로 저절로 이어 갑니다.`, sources: [src.step(run, current)] });
  else if (current) next.push({ text: `- ${prefix}지금은 ${stepName(current)}가 ${STEP_STATE_LABEL[current.state]}입니다. 누를 것은 없습니다 — 일감 카드에서 지켜보면 됩니다.`, sources: [src.step(run, current)] });
  else next.push({ text: `- ${prefix}일감 「${inert(run.title, 120)}」은 ${STATE_SENTENCE[run.state]}.`, sources: [src.run(run)] });

  const finished = run.steps.filter((step) => step.state === "verified" || step.state === "skipped").length;
  const head: Entry = { text: `${prefix}${when(now)} 기준, 일감 「${inert(run.title, 120)}」은 ${STATE_SENTENCE[run.state]}. 단계 ${run.steps.length}개 중 ${finished}개가 끝났고, 내가 정한 것 ${decided.length}개 · 아직 안 정한 것 ${open.length}개가 아래에 있습니다.`, sources: [src.run(run)] };
  return { done, decided, open, next, head };
}

/** B6 for a run, or for a project (every run of it, newest first, each line named by its run). */
export function handoverSheet(input: { scope: SheetScope; workTitle: string; runs: readonly RunRecords[]; now: number }): Sheet {
  const page = new PageWriter();
  const many = input.scope.kind !== "run";
  const title = many ? `넘겨주는 글 — 프로젝트 「${inert(input.workTitle, 120)}」` : `넘겨주는 글 — 일감 「${inert(input.runs[0]?.run.title ?? "", 120)}」`;
  page.heading(1, title).blank();
  const parts = input.runs.map((records) => handoverParts(records, input.now, many ? `「${inert(records.run.title, 60)}」 · ` : ""));
  if (!parts.length) page.fixed(`${when(input.now)} 기준 · 이 프로젝트에는 아직 일감이 없습니다.`);
  for (const part of parts) page.line(part.head.text, part.head.sources);
  page.blank().fixed(RULE_MADE).blank();
  page.heading(2, "끝난 것").part(parts.flatMap((part) => part.done)).blank();
  page.heading(2, "정한 것").part(parts.flatMap((part) => part.decided)).blank();
  page.heading(2, "아직 안 정한 것").part(parts.flatMap((part) => part.open)).blank();
  page.heading(2, "이어서 하려면").part(parts.flatMap((part) => part.next));
  const built = page.build();
  return { kind: "handover", scope: input.scope, title: title.replace(/\\/g, ""), madeAt: input.now, markdown: built.markdown, lines: built.lines, notes: [] };
}

// ── E4 보여 줄 한 장 ─────────────────────────────────────────────────────────────────────────────

/** The stop kind a ledger item was a decision on (its judgement line comes from the registry). */
function stopOf(item: LedgerItem): { title: string; judgement: string } | null {
  const fromRegistry = (kind: StopKind) => ({ title: STOP_KINDS[kind].title, judgement: STOP_KINDS[kind].judgement });
  switch (item.kind) {
    case "plan": case "today": return { title: "작전지도의 정할 것", judgement: "계획을 바꾸는 갈림길에서 어느 쪽으로 갈지 정한다." };
    case "member": return fromRegistry("question");
    case "plan_approval": case "hold": case "limit_budget": case "limit_repeat": case "needs_check": case "step_failed": case "run_end": case "outward": return fromRegistry(item.kind);
    case "amend_approval": return fromRegistry("amend_approval");
    case "amend_inflight": return fromRegistry("amend_inflight");
    case "review_result": return { title: "개정 뒤 결과 재검토", judgement: "끝난 결과를 그대로 쓸지 고칠지 정한다." };
    case "criterion": return { title: "완료 기준 표시", judgement: "마지막 결과가 이 완료 기준을 채웠는지 정한다." };
    case "took_over": return { title: "넘겨받은 단계", judgement: "그 단계의 결과를 내가 직접 정한다." };
    case "edited": return { title: "내가 고친 것", judgement: "고친 판(또는 붙인 말)이 무엇인지 내가 정한다." };
    case "decided_card": return item.label.startsWith("결과 넘김") ? { title: "결과 넘김", judgement: `${HAND_OVER_JUDGEMENT} 정한다.` } : null;
    default: return null;
  }
}

/** E4 for one run, or for the runs of one repeated plan (newest first). Numbers only from the ledger. */
export function showcaseSheet(input: { scope: SheetScope; runs: readonly RunRecords[]; now: number }): Sheet {
  const page = new PageWriter();
  const runs = input.runs;
  const latest = runs[0] ?? null;
  const many = runs.length > 1 || input.scope.kind === "plan";
  const name = latest ? inert(latest.run.title, 120) : "";
  const title = many ? `보여 줄 한 장 — 되풀이하는 일 「${name}」 (일감 ${runs.length}번)` : `보여 줄 한 장 — 일감 「${name}」`;
  page.heading(1, title).blank();

  // The conclusion: the ledger's own before / after line (the same characters as the note's 사람의 장부).
  const comparable = runs.every(({ run, ledger }) => run.goal.trim() !== "" && run.goal === latest?.run.goal && ledger?.version === latest?.ledger?.version);
  if (latest?.ledger && comparable) page.line(`${many ? `가장 최근 일감(${day(latest.run.createdAt)}): ` : ""}${inert(latest.ledger.line, 400)}`, [src.ledger(latest.run, null)]);
  else page.fixed(latest?.ledger ? "일감의 목적 또는 단위가 달라 앞뒤 합계를 비교할 수 없습니다." : "사람의 장부: 기록에 없음");
  page.blank().fixed(RULE_MADE).fixed("> 숫자는 모두 사람의 장부에서 옵니다. 세는 단위는 판이 바뀌어도 같습니다. 단계 수와 기다린 시간은 합치지 않습니다.").blank();

  // 전에 내가 하던 단계: the plan's `today` of the earliest run, in the person's own words; 모름 stays 모름.
  page.heading(2, "전에 내가 하던 단계");
  // A repeated title can hide a changed purpose. Only compare the same explicit goal and counting unit.
  const first = comparable ? [...runs].reverse().find((records) => records.revision?.today !== undefined) ?? null : null;
  if (!comparable) page.fixed("- 비교할 수 없음 · 목적이나 장부의 단위가 서로 다르거나 기록에 없습니다.");
  else if (!first || first.revision?.today === undefined) page.fixed("- 기록에 없음");
  else if (first.revision.today === "unknown") page.line("- 모름 (작전지도에 「모름」으로 적혀 있습니다)", [src.plan(first.run, first, "today")]);
  else if (!first.revision.today.length) page.fixed("- 기록에 없음");
  else first.revision.today.forEach((line, index) => page.line(`${index + 1}. ${inert(line, 200)}`, [src.plan(first.run, first, `today:${index}`)]));
  page.blank();

  // 지금 내가 하는 단계: the ledger, same unit.
  page.heading(2, "지금 내가 하는 단계");
  const now: Entry[] = [];
  for (const records of runs) {
    if (!records.ledger) continue;
    if (many) { now.push({ text: `- ${day(records.run.createdAt)} 일감: ${inert(records.ledger.line, 400)}`, sources: [src.ledger(records.run, null)] }); continue; }
    now.push({ text: `- 이번 일감에서 내가 한 단계: ${records.ledger.steps}가지${records.ledger.stepsAtLeast ? " 이상" : ""}${records.ledger.outsideUnknown ? " (Workbench 밖에서 한 일은 모름)" : ""}`, sources: [src.ledger(records.run, null)] });
    if (records.ledger.people) now.push({ text: `- 이 프로필에서 기록한 필수 단계 · 제작자 ${records.ledger.people.creator ?? "모름"} · 수신자 ${records.ledger.people.recipient ?? "모름"}`, sources: [src.ledger(records.run, null)] });
    if (records.ledger.items.some((item) => item.phase)) {
      const setup = records.ledger.items.filter((item) => item.phase === "setup" && STEP_UNITS.has(item.unit)).length;
      now.push({ text: `- 방법을 준비할 때의 필수 단계 ${setup}개 · 이번 실행의 필수 단계 ${records.ledger.steps - setup}개 (실제 사람의 신원은 기록에 없음)`, sources: [src.ledger(records.run, null)] });
    }
    records.ledger.items.forEach((item, index) => {
      if (!STEP_UNITS.has(item.unit) && item.kind !== "shorten_offer" && item.kind !== "shorten_answer") return;
      now.push({ text: `  - ${inert(item.label, 200)} · ${placeWords(item.place)}`, sources: itemSources(records, item, index) });
    });
  }
  page.part(now).blank();

  // 내가 여전히 판단하는 곳: the stop kinds that occurred, each with its judgement line.
  page.heading(2, "내가 여전히 판단하는 곳");
  const kinds = new Map<string, { title: string; judgement: string; times: number; sources: SheetSource[] }>();
  for (const records of runs) {
    (records.ledger?.items ?? []).forEach((item, index) => {
      if (!STEP_UNITS.has(item.unit)) return;
      const stop = stopOf(item);
      if (!stop) return;
      const found = kinds.get(stop.title) ?? { ...stop, times: 0, sources: [] };
      found.times += 1;
      found.sources.push(...itemSources(records, item, index).slice(0, 2));
      kinds.set(stop.title, found);
    });
  }
  page.part([...kinds.values()].map((kind) => ({ text: `- ${kind.title} — ${kind.judgement} (${kind.times}번)`, sources: kind.sources })), "기록에 없음 — 이 일감에서 내가 판단한 자리가 기록되지 않았습니다").blank();

  // 남은 문제: failures, 아직 모름, skipped steps, what could not be checked.
  page.heading(2, "남은 문제");
  const problems: Entry[] = [];
  for (const records of runs) {
    const { run } = records;
    const prefix = many ? `${day(run.createdAt)} 일감 · ` : "";
    for (const entry of records.journal) {
      if (entry.kind !== "failed" && entry.kind !== "needs_check") continue;
      const step = stepOfEntry(run, entry);
      problems.push({ text: `- ${prefix}${when(entry.at)} · ${inert(entry.title, 120)}: ${inert(entry.checked, 200)}`, sources: [src.journal(run, entry), ...(step ? [src.step(run, step)] : [])] });
    }
    for (const step of run.steps) {
      if (step.state === "skipped") problems.push({ text: `- ${prefix}${stepName(step)}를 건너뜀 — 그 단계의 결과는 없습니다`, sources: [src.step(run, step)] });
      (step.basis?.claims ?? []).forEach((claim, index) => {
        if (claim.kind === "unknown") problems.push({ text: `- ${prefix}${stepName(step)} 인계 문서의 아직 모름: 「${inert(claim.text, 200)}」`, sources: [src.basis(run, step, index)] });
      });
    }
    for (const result of records.results?.results ?? []) {
      const file = result.facts.find((fact) => fact.kind === "file");
      if (file && file.state === "no") problems.push({ text: `- ${prefix}결과 「${inert(result.path, 160)}」 — Workbench가 파일을 확인하지 못함`, sources: [src.result(run, result.path, result.revision, result.artifactId)] });
    }
    (records.ledger?.unknown ?? []).forEach((line) => problems.push({ text: `- ${prefix}확인하지 못한 것: ${inert(line, 300)}`, sources: [src.ledger(run, null)] }));
  }
  page.part(problems);
  const built = page.build();
  return { kind: "showcase", scope: input.scope, title: title.replace(/\\/g, ""), madeAt: input.now, markdown: built.markdown, lines: built.lines, notes: [] };
}

// ── D7 주간 돌아보기 ─────────────────────────────────────────────────────────────────────────────

export type WeeklyRecords = {
  format?: WeeklyFormat;
  custom?: boolean;
  from: number;
  until: number;
  now: number;
  questions: string[];
  inner: string[];
  templateProblem: string | null;
  /** Every run the gateway has (with its records). */
  runs: readonly RunRecords[];
  /** Result revisions the person opened (tab / copy), with the document's names. */
  opened: readonly { artifactId: string; revision: number; at: number; place: CardPlace; how: "tab" | "copy"; name: string; workId: string; path: string }[];
  /** 「이 결과로 넘긴다」 marks. */
  handed: readonly HandOverMark[];
  /** Talks (커피챗) — only those whose 해 보자 led to a real run are ever written (HC-13). */
  talks: readonly Talk[];
  /** Approved 「다음에는 더 짧게」 plans (re-entry `shorten`). */
  shortened: readonly { proposalId: string; workId: string | null; approvedAt: number; revision: ProposalRevision; number: number; title: string }[];
  /** Open proposals' unanswered 정할 것. */
  openQuestions: readonly { proposalId: string; title: string; question: ProposalQuestion }[];
  /** The open cards (all). */
  cards: readonly PersonCard[];
  /** What the system said first (admitted) in the week, and the person's daily number. */
  said: readonly { kind: SaidFirstKind; ref: string; at: number }[];
  daily: number;
};

const inWeek = (records: WeeklyRecords, at: number | null | undefined) => typeof at === "number" && at >= records.from && at < records.until;

export function weeklySheet(records: WeeklyRecords): Sheet {
  const page = new PageWriter();
  const title = `주간 돌아보기 — ${day(records.from)} ~ ${day(records.until - 1)}`;
  page.heading(1, title).blank();

  const format = records.format ?? "dikm";
  const level = format === "dikm" ? 3 : 2;
  if (format === "dikm") page.heading(2, "이번 주 업무 기록").blank();

  // Addition ①: what the system said first this week, against the person's number.
  const byKind = new Map<SaidFirstKind, number>();
  for (const said of records.said) byKind.set(said.kind, (byKind.get(said.kind) ?? 0) + 1);
  const saidSources: SheetSource[] = records.said.map((said) => ({ kind: "said_first", id: `${said.kind}:${said.ref}`, label: `먼저 꺼낸 말 · ${SAID_FIRST_LABEL[said.kind]} ${when(said.at)}`, open: null }));
  const saidLine = `이번 주에 시스템이 먼저 꺼낸 말은 ${records.said.length}개입니다${records.said.length ? ` (${[...byKind].map(([kind, count]) => `${SAID_FIRST_LABEL[kind]} ${count}`).join(" · ")})` : ""}. 내가 정한 수는 하루 ${records.daily}개입니다.`;
  if (saidSources.length) page.line(saidLine, saidSources);
  else page.fixed(saidLine);
  page.blank().fixed(format === "dikm" ? WEEKLY_FACTS : WEEKLY_RULE_MADE);
  if (records.templateProblem) page.fixed(`> ${templateFellBack(records.templateProblem).replace(/[[\]#<]/g, "")}`);
  page.blank();

  const [q1, q2, q3, q4] = records.questions;
  // ① 이번 주에 끝난 것: ended runs, results the person opened, hand-overs marked.
  const ended: Entry[] = [];
  for (const entry of records.runs) {
    const { run } = entry;
    if (!ENDED.has(run.state) || !inWeek(records, run.endedAt)) continue;
    const endEntry = [...entry.journal].reverse().find((journal) => journal.kind === "ended") ?? null;
    const how = run.state === "done" ? (run.endedBy === "person" ? "내가 끝냄" : "완료 기준대로 끝남") : RUN_STATE_LABEL[run.state];
    ended.push({ text: `- 일감 「${inert(run.title, 120)}」 · ${when(run.endedAt!)} · ${how}`, sources: [src.run(run), ...(endEntry ? [src.journal(run, endEntry)] : [])] });
  }
  for (const opened of records.opened) {
    if (!inWeek(records, opened.at)) continue;
    ended.push({ text: `- 「${inert(opened.name, 160)}」 ${opened.revision}판을 열어 봄 · ${when(opened.at)} · ${CARD_PLACE_LABEL[opened.place]} ${opened.how === "tab" ? "탭에서" : "사본으로 저장"}`, sources: [{ kind: "document", id: `${opened.artifactId}:${opened.revision}`, label: `문서 「${opened.name}」 ${opened.revision}판`, open: { kind: "document", workId: opened.workId, artifactId: opened.artifactId, path: opened.path } }] });
  }
  for (const mark of records.handed) {
    if (!inWeek(records, mark.at)) continue;
    const run = records.runs.find((entry) => entry.run.id === mark.runId)?.run;
    ended.push({ text: `- 「${inert(mark.path.split("/").at(-1) ?? mark.path, 160)}」${mark.revision ? ` ${mark.revision}판` : ""}을 넘길 결과로 표시함 · ${when(mark.at)}${run ? ` · 일감 「${inert(run.title, 80)}」` : ""}`, sources: run ? [src.result(run, mark.path, mark.revision, mark.artifactId), src.run(run)] : [{ kind: "result", id: `${mark.runId}:${mark.path}:${mark.revision ?? "-"}`, label: "결과 넘김 표시", open: null }] });
  }
  page.heading(level, `① ${inert(q1!, 200)}`).part(ended).blank();

  // ② 써 본 것: only what the person PRACTISED in a real run (HC-13): the person's own steps in a run this week, and a
  // talk's 해 보자 only when it became a run. A talk alone, a kept note alone or an invitation alone is never here.
  const tried: Entry[] = [];
  for (const entry of records.runs) {
    const items = (entry.ledger?.items ?? []).map((item, index) => ({ item, index })).filter(({ item }) => STEP_UNITS.has(item.unit) && inWeek(records, item.at));
    if (!items.length) continue;
    const count = (unit: string) => items.filter(({ item }) => item.unit === unit).length;
    const parts = LEDGER_UNITS.filter((unit) => unit.class === "step" && count(unit.id)).map((unit) => `${unit.label} ${count(unit.id)}`);
    tried.push({ text: `- 일감 「${inert(entry.run.title, 120)}」에서 내가 한 단계 ${items.length}가지 (${parts.join(" · ")})`, sources: [src.run(entry.run), ...items.slice(0, 12).map(({ index }) => src.ledger(entry.run, index))] });
  }
  for (const talk of records.talks) {
    if (!talk.proposalId) continue;
    const run = records.runs.find((entry) => entry.run.proposalId === talk.proposalId && (inWeek(records, entry.run.createdAt) || inWeek(records, entry.run.endedAt) || entry.ledger?.items.some((item) => STEP_UNITS.has(item.unit) && inWeek(records, item.at))))?.run;
    if (!run) continue;
    tried.push({ text: `- 커피챗 「${inert(talk.subject, 120)}」에서 「해 보자」 → 일감 「${inert(run.title, 120)}」`, sources: [{ kind: "talk", id: talk.id, label: `커피챗 「${talk.subject}」`, open: { kind: "talk", sessionId: talk.sessionId } }, src.run(run)] });
  }
  page.heading(level, `② ${inert(q2!, 200)}`).part(tried).blank();

  // ③ 이번 주에 내가 덜 하게 된 것 (addition ②): from the ledger and the plans, by rule. 「없음」 is a valid line.
  const less: Entry[] = [];
  for (const entry of records.runs) {
    const { run, ledger, revision } = entry;
    if (!ENDED.has(run.state) || !inWeek(records, run.endedAt) || !revision) continue;
    (revision.removed ?? []).forEach((removed, index) => {
      less.push({ text: `- 「${inert(removed.what, 160)}」 — ${removed.how === "merged" ? `합침${removed.into ? `(「${inert(removed.into, 80)}」에)` : ""}` : "없앰"} · 일감 「${inert(run.title, 80)}」 · ${inert(removed.why, 160)}`, sources: [src.plan(run, entry, `removed:${index}`), src.run(run)] });
    });
    const today = ledger?.baseline.today;
    // A lower bound (밖에서 한 일 있음 → 「…이상」) cannot say less; unknown outside work is said as unknown.
    if (ledger && typeof today === "number" && today > 0 && !ledger.stepsAtLeast && ledger.steps < today) {
      less.push({ text: `- 일감 「${inert(run.title, 80)}」: 전에 내가 하던 단계 ${today}가지, 이번에 내가 한 단계 ${ledger.steps}가지${ledger.outsideUnknown ? " (Workbench 밖에서 한 일은 모름)" : ""} — 사람의 장부`, sources: [src.ledger(run, null), src.plan(run, entry, "today")] });
    }
  }
  for (const plan of records.shortened) {
    if (!inWeek(records, plan.approvedAt)) continue;
    (plan.revision.removed ?? []).forEach((removed, index) => {
      less.push({ text: `- 「다음에는 더 짧게」로 뺀 것: 「${inert(removed.what, 160)}」 · 작전지도 ${plan.number}판 승인 ${when(plan.approvedAt)}`, sources: [{ kind: "proposal", id: `${plan.proposalId}:${plan.revision.hash}:removed:${index}`, label: `작전지도 ${plan.number}판 「${plan.title}」`, open: plan.workId ? { kind: "work", workId: plan.workId } : null }] });
    });
  }
  page.heading(level, `③ ${inert(q3!, 200)}`).part(less, NOTHING_LESS).blank();

  // ④ 다음 주로 넘어가는 것: open cards, paused runs, runs still going, open 정할 것.
  const carry: Entry[] = [];
  for (const card of records.cards) carry.push({ text: `- 카드 「${STOP_KINDS[card.kind]?.title ?? card.kind}」 — ${inert(card.headline, 200)}`, sources: [src.card(card)] });
  for (const entry of records.runs) {
    const { run } = entry;
    if (ENDED.has(run.state) || run.createdAt >= records.until) continue;
    if (run.paused) carry.push({ text: `- 일감 「${inert(run.title, 120)}」 — ${when(run.paused.at)}부터 멈춤`, sources: [src.run(run)] });
    else {
      const current = run.steps.find((step) => !["verified", "skipped", "pending"].includes(step.state)) ?? run.steps.find((step) => step.state === "pending") ?? null;
      carry.push({ text: `- 일감 「${inert(run.title, 120)}」 — ${RUN_STATE_LABEL[run.state]}${current ? ` · ${stepName(current)} ${STEP_STATE_LABEL[current.state]}` : ""}`, sources: [src.run(run), ...(current ? [src.step(run, current)] : [])] });
    }
  }
  for (const open of records.openQuestions) carry.push({ text: `- 작전지도 「${inert(open.title, 120)}」 · 정할 것 「${inert(open.question.text, 160)}」 — 아직 답하지 않음`, sources: [{ kind: "question", id: `${open.proposalId}:${open.question.id}`, label: `작전지도 「${open.title}」 · 정할 것`, open: null }] });
  page.heading(level, `④ ${inert(q4!, 200)}`).part(carry).blank();

  page.heading(2, format === "dikm" ? "나의 돌아보기" : "내면 질문").blank();
  if (format === "dikm") {
    page.fixed(`> 질문 출처 · ${WEEKLY_SOURCE} · Workbench 양식 0.5.9${records.custom ? " · 내가 편집한 양식" : ""}`).blank();
  }
  page.fixed(format === "dikm" ? "원하는 질문에만 내 말로 답합니다." : WEEKLY_EMPTY_HEAD).blank();
  const questions = records.inner.map((question) => {
    page.heading(3, inert(question, 200));
    const headingLine = page.lineNumber;
    page.blank().blank();
    return { question, headingLine };
  });
  const built = page.build();
  return { kind: "weekly", scope: { kind: "week", from: records.from, until: records.until }, title, madeAt: records.now, markdown: built.markdown, lines: built.lines, reflection: { format, questions, answers: [] }, notes: records.templateProblem ? [templateFellBack(records.templateProblem)] : [] };
}

/** Attach only the answers the person submitted to this frozen page. Evidence always refers to its original work record. */
export function withWeeklyAnswers(sheet: Sheet, pageId: string, answers: WeeklyAnswer[]): Sheet {
  if (!answers.length || !sheet.reflection) return sheet;
  const reflection = sheet.reflection;
  const rows = new Map(sheet.lines.map((line) => [line.line, line]));
  const prompts = new Map(reflection.questions.map((question, index) => [question.headingLine, index]));
  const questions = reflection.questions.map((question) => ({ ...question }));
  const lines: Sheet["lines"] = [];
  const output: string[] = [];
  const add = (text: string, origin?: Omit<Sheet["lines"][number], "text" | "line">) => {
    output.push(text);
    if (origin) lines.push({ ...origin, text, line: output.length });
  };
  for (const [index, text] of sheet.markdown.replace(/\n$/, "").split("\n").entries()) {
    const number = index + 1;
    add(text, rows.get(number));
    const prompt = prompts.get(number);
    if (prompt === undefined) continue;
    questions[prompt]!.headingLine = output.length;
    const answer = answers.find((entry) => entry.prompt === prompt);
    if (!answer) continue;
    add("");
    const source: SheetSource = { kind: "reflection", id: `${pageId}:${prompt}`, label: "내가 쓴 응답", open: null };
    for (const quote of quoteVerbatim(answer.text).split("\n")) add(quote, { author: "person", sources: [source] });
    const fact = answer.evidenceLine ? rows.get(answer.evidenceLine) : undefined;
    if (fact) {
      add("");
      add(`> 내가 고른 근거 · ${fact.text.replace(/^- /, "")}`, { sources: fact.sources });
    }
  }
  return { ...sheet, markdown: output.join("\n") + "\n", lines, reflection: { ...reflection, questions, answers } };
}

/** The kept note's front matter (no tags, no stage — the vault's own conventions are the person's). */
export function keptFrontMatter(sheet: Sheet, at: number): string {
  const quoted = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/[\r\n]+/g, " ")}"`;
  const source = sheet.reflection?.format === "dikm" ? "Workbench 0.5.9 주간 업무 기록 · 나의 돌아보기는 본인 작성" : "Workbench 주간 돌아보기 · 네 질문은 기록에서 규칙으로 채움";
  return `---\ntitle: ${quoted(sheet.title)}\ncreated: ${isoDay(at)}\nsource: ${quoted(source)}\n---\n\n`;
}

/**
 * The weekly page as a NOTE in the vault (남기기): front matter, the headings as they are, and every rule-made block
 * (the said-first line, the marked sentence, the lines under ①–④) through `sheetInertQuote` — quoted, inert, marked by
 * the sentence it starts with. Human answers retain their verbatim quoted text. Older pages retain their original headings.
 */
export function keptWeeklyNote(sheet: Sheet, at: number, scrub: (text: string) => string): string {
  const out: string[] = [];
  let block: string[] = [];
  const flush = () => { if (block.length) out.push(sheetInertQuote(block.join("\n"), scrub)); block = []; };
  const lines = sheet.markdown.replace(/\n$/, "").split("\n");
  const authored = new Set(sheet.lines.filter((line) => line.author === "person").map((line) => line.line));
  let inner = false;
  for (const [index, line] of lines.entries()) {
    if (authored.has(index + 1)) { flush(); out.push(line); continue; }
    if (inner) { out.push(line); continue; }
    if (!sheet.reflection && line === "## 내면 질문") { flush(); inner = true; out.push(line); continue; }
    if (/^#{1,6} /.test(line)) { flush(); out.push(line); continue; }
    if (!line.trim()) { flush(); out.push(""); continue; }
    block.push(unInert(line.replace(/^> /, "")));
  }
  flush();
  return `${keptFrontMatter(sheet, at)}${out.join("\n")}\n`;
}
