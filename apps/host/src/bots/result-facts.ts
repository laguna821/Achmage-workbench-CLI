import { createHash } from "node:crypto";
import {
  CARD_PLACE_LABEL, convertedToolWords, HAND_OVER_JUDGEMENT, HAND_OVER_LABEL, HAND_OVER_PREVENTS, OPENED_HOW_LABEL, RESULT_FACT_KINDS, RESULT_FACT_LABEL,
  type CriterionView, type HandOverCard, type HandOverMark, type OpenedFact, type ResultFact, type RunResult, type RunResults, type StepOutput, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";
import { canonicalJson } from "./hash.ts";

// The four facts beside a result (0.5.8 53c, plan § 5 C2, rules 6 and 8, HC-05), made by RULE from the run's records —
// side by side, never merged into one "checked" mark:
//   팀원이 끝났다고 함        the member's `done` (its words; nothing more)
//   Workbench가 파일을 확인함   the gateway found the file inside the project and hashed it (its existence, not its content)
//   검토 단계가 봄             a review / verify step after it gave its opinion (another engine's opinion)
//   내가 열어 봄               the person opened THAT revision in a tab (or saved a copy): a fact with a time — never "확인"
// A file Workbench made in a rule step says so in place of the member's claim; what the review step looked at is said of
// the file it looked at only.

export type FactsDeps = {
  opened: (artifactId: string, revision: number) => OpenedFact | null;
  openings: (artifactId: string) => OpenedFact[];
  handed: (runId: string, path: string, revision: number | null) => HandOverMark | null;
  /** A document of the project at a path relative to the project (its name and current revision). */
  documentAt: (workId: string, path: string) => { artifactId: string; name: string; revision: number } | null;
};

const pad = (value: number) => String(value).padStart(2, "0");
/** 12-03 14:10 (local time), as the journal writes days. */
export const when = (at: number) => { const date = new Date(at); return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`; };
const nameOf = (path: string) => path.split("/").at(-1) ?? path;
const fact = (kind: ResultFact["kind"], state: ResultFact["state"], at: number | null, line: string): ResultFact => ({ kind, state, at, line });

/** The review / verify step that looked at a step's result: the first one after it, before the next work step. */
function reviewerOf(run: WorkflowRun, step: WorkflowStep): WorkflowStep | null {
  for (const entry of run.steps.filter((other) => other.seq > step.seq)) {
    if (entry.kind === "work") return null;
    if (entry.state !== "skipped") return entry;
  }
  return null;
}

function reviewFact(run: WorkflowRun, step: WorkflowStep): ResultFact {
  const reviewer = reviewerOf(run, step);
  if (!reviewer) {
    const source = step.rule ? run.steps.filter((entry) => entry.seq < step.seq && entry.kind === "work" && !entry.rule && entry.state !== "skipped").at(-1) : null;
    const sourceReviewer = source ? reviewerOf(run, source) : null;
    return fact("review", "none", null, sourceReviewer ? `검토 단계(「${sourceReviewer.role ?? "검토"}」)가 본 것은 원본 Markdown입니다. 이 파일은 보지 않았습니다.` : "검토 단계 없음");
  }
  const said = reviewer.declared?.kind === "verdict" ? reviewer.declared : null;
  if ((reviewer.state === "verified" || reviewer.state === "turn_done") && said) return fact("review", "yes", reviewer.endedAt, `「${reviewer.role ?? "검토"}」의 ${said.verdict === "rework" ? "다시 작업" : "통과"} 의견 · ${when(reviewer.endedAt ?? said.at)}`);
  if (reviewer.verdict) return fact("review", "yes", reviewer.endedAt, `「${reviewer.role ?? "검토"}」의 ${reviewer.verdict === "rework" ? "다시 작업" : "통과"} 의견${reviewer.endedAt ? ` · ${when(reviewer.endedAt)}` : ""}`);
  return fact("review", "no", null, `아직 — 「${reviewer.role ?? "검토"}」 차례`);
}

function openedFact(deps: FactsDeps, output: StepOutput): ResultFact {
  if (!output.artifactId || !output.revision) return fact("opened", "no", null, "프로젝트 문서로 잡히지 않아 열어 본 기록이 없습니다");
  const seen = deps.opened(output.artifactId, output.revision);
  if (seen) return fact("opened", "yes", seen.at, `${when(seen.at)} · ${output.revision}판 · ${CARD_PLACE_LABEL[seen.place]} ${OPENED_HOW_LABEL[seen.how]}`);
  const earlier = deps.openings(output.artifactId).filter((entry) => entry.revision < output.revision!).at(-1);
  return fact("opened", "no", null, earlier ? `${output.revision}판은 아직 — ${earlier.revision}판을 ${when(earlier.at)}에 엶` : "아직 없음");
}

/** The four facts of one output of a step, in RESULT_FACT_KINDS order. */
export function factsOf(run: WorkflowRun, step: WorkflowStep, output: StepOutput, deps: FactsDeps): ResultFact[] {
  const converted = step.converted && step.converted.output.path === output.path ? step.converted : null;
  // 53a × 53c: a result the person put in themselves (B1) is nobody's claim — say whose it is.
  const claimed = step.by === "person"
    ? fact("claimed", "none", null, `팀원의 말이 아니라 사람이 직접 넣은 결과입니다${step.endedAt ? ` · ${when(step.endedAt)}` : ""}`)
    : step.rule
    ? fact("claimed", "none", null, converted ? `팀원이 아니라 Workbench가 바꾼 파일입니다: 「${nameOf(converted.source.path)}」${converted.source.revision ? ` ${converted.source.revision}판` : ""}에서` : "팀원이 아니라 Workbench가 바꾼 파일입니다")
    : step.declared?.kind === "done" ? fact("claimed", "yes", step.declared.at, `${when(step.declared.at)} · 「${step.role ?? "팀원"}」`)
    : fact("claimed", "no", null, "아직");
  const file = output.sha256
    ? fact("file", "yes", step.endedAt, converted ? `${convertedToolWords(converted)}로 만든 파일이 있음${output.revision ? ` · ${output.revision}판` : ""}` : `프로젝트 폴더에 있음${output.revision ? ` · ${output.revision}판` : ""}${step.endedAt ? ` · ${when(step.endedAt)}` : ""}`)
    : fact("file", "no", null, "확인하지 못함");
  const facts = [claimed, file, reviewFact(run, step), openedFact(deps, output)];
  return RESULT_FACT_KINDS.map((kind) => facts.find((entry) => entry.kind === kind)!);
}

/**
 * The steps whose results leave the run: the last step (by order) that produced files and was not skipped — and when the
 * run ends with rule steps (the receiver's forms), every rule step after the last member's step that produced.
 */
export function finalStepsOf(run: WorkflowRun): Set<string> {
  const producing = [...run.steps].sort((a, b) => a.seq - b.seq).filter((step) => step.kind === "work" && step.state !== "skipped" && step.outputs.some((output) => output.path && !output.handover));
  const last = producing.at(-1);
  if (!last) return new Set();
  if (!last.rule) return new Set([last.id]);
  const member = producing.filter((step) => !step.rule).at(-1);
  return new Set(producing.filter((step) => step.rule && (!member || step.seq > member.seq)).map((step) => step.id));
}

/** The card's identity: the result, its revision and hash, and every fact line shown (a press binds to it). */
export const handOverRevision = (result: Pick<RunResult, "path" | "revision" | "sha256" | "facts">) =>
  createHash("sha256").update(canonicalJson({ path: result.path, revision: result.revision, sha256: result.sha256, facts: result.facts.map((entry) => [entry.kind, entry.state, entry.line]) })).digest("hex");

/** 「이 결과로 넘긴다」 — the four lines (rule 4), by rule. */
export function handOverCard(result: Omit<RunResult, "handOver">, marked: HandOverMark | null): HandOverCard {
  const shown = `「${result.name}」${result.revision ? ` ${result.revision}판` : ""}`;
  const facts = result.facts.map((entry) => `${RESULT_FACT_LABEL[entry.kind]}: ${entry.line}`);
  return {
    kind: "hand_over",
    revision: handOverRevision(result),
    headline: marked ? `${shown}은 넘길 결과로 표시했습니다` : `${shown}을 내 이름으로 넘길지 정할 차례입니다`,
    judgement: HAND_OVER_JUDGEMENT,
    prevents: HAND_OVER_PREVENTS,
    done: `${result.seq}단계 「${result.role}」의 결과 ${shown}. 이 판에 대한 네 가지 사실은 따로 적혀 있습니다(하나로 합치지 않습니다).`,
    facts,
    stopped: marked ? `표시함 · ${when(marked.at)} · ${CARD_PLACE_LABEL[marked.place]}에서` : "일감은 멈추지 않습니다. 이 결과에 넘긴다는 표시가 아직 없습니다.",
    effect: `「${HAND_OVER_LABEL}」: 이 판(${result.revision ? `${result.revision}판` : "지금 파일"})에 내 이름의 표시가 남고 업무일지에 적힙니다. 보내는 일은 하지 않습니다. 파일이 바뀌면 표시는 그 판에만 남습니다.`,
    kept: "누르지 않으면 결과 파일은 그대로 있고, 넘긴다는 표시만 없습니다.",
    marked,
  };
}

/** `GET /api/bots/runs/:id/results`: every result with its four facts, the criteria with what to open, the basis counts. */
export function runResults(run: WorkflowRun, deps: FactsDeps): RunResults {
  const finals = finalStepsOf(run);
  const results: RunResult[] = [];
  for (const step of [...run.steps].sort((a, b) => a.seq - b.seq)) {
    if (step.kind !== "work" || step.state === "skipped") continue;
    for (const output of step.outputs) {
      if (!output.path || output.handover) continue;
      const converted = step.converted && step.converted.output.path === output.path ? step.converted : null;
      const base: Omit<RunResult, "handOver"> = {
        stepId: step.id, seq: step.seq, role: step.role ?? "팀원", path: output.path, name: nameOf(output.path),
        artifactId: output.artifactId, revision: output.revision ?? null, sha256: output.sha256, converted,
        facts: factsOf(run, step, output, deps), final: finals.has(step.id),
      };
      const offered = run.use === "handed" && base.final;
      results.push({ ...base, handOver: offered ? handOverCard(base, deps.handed(run.id, output.path, output.revision ?? null)) : null });
    }
  }
  const criteria: CriterionView[] = run.doneCriteria.map((criterion, index) => {
    const found = criterion.opens ? deps.documentAt(run.workId, criterion.opens) : null;
    return { id: criterion.id, n: index + 1, text: criterion.text, state: criterion.state,
      opens: criterion.opens ? { path: criterion.opens, name: found?.name ?? nameOf(criterion.opens), artifactId: found?.artifactId ?? null, revision: found?.revision ?? null } : null };
  });
  const basis = run.steps.filter((step) => step.basis).map((step) => ({ stepId: step.id, seq: step.seq, role: step.role ?? "팀원", counts: step.basis!.counts, shape: step.basis!.shape }));
  return { runId: run.id, use: run.use ?? null, results, criteria, basis };
}


/**
 * The hand-over card as plain text (a messenger's message, rule 16: the full basis travels with it). The four facts keep
 * their own labels; nothing here says 확인 of the person's opening.
 */
export function handOverCardText(card: HandOverCard): string {
  return [
    `[결과 넘김] ${card.headline}`,
    `판단: ${card.judgement} (막으려는 것: ${card.prevents})`,
    `끝난 것: ${card.done}`,
    ...card.facts.map((fact) => `  · ${fact}`),
    `지금 멈춘 것: ${card.stopped}`,
    `고르면: ${card.effect}`,
    `그만두면: ${card.kept}`,
  ].join("\n");
}
