import { createHash } from "node:crypto";
import type { PriorResultReview, ProposalRevision, StepOutput, WorkflowRun } from "@workbench/contracts";
import { finished, pairSteps } from "./amend-plan.ts";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const ref = (value: string) => value.trim().replace(/^\[\[(.*)\]\]$/, "$1").replace(/^\.\//, "");
const identifies = (source: string, output: StepOutput) =>
  [output.path, output.sha256, output.artifactId].some((key) => key && ref(source) === ref(key));

/** Compare recorded dependencies, including explicitly pinned converter inputs. No textual similarity or inference from step order. */
export function priorResults(run: WorkflowRun, next: ProposalRevision, revisionOf: (hash: string) => ProposalRevision | null): PriorResultReview[] {
  const pairs = pairSteps(run, next);
  const results: PriorResultReview[] = [];
  const dependents = new Map<string, string[]>();
  for (const { old: step, next: planned, same: sameStep } of pairs) {
    if (!step || !finished(step) || !step.outputs.length) continue;
    // An amended live run may contain results completed under different plans.
    const amendments = run.amendments ?? [];
    const following = step.endedAt == null ? null : amendments.find((entry) => entry.at >= step.endedAt!);
    const planHash = following?.from ?? (amendments.length && step.endedAt == null ? null : run.revisionHash ?? null);
    const base = planHash ? revisionOf(planHash) : null;
    const roleBefore = base?.roles.find((role) => role.name === step.role);
    const roleAfter = next.roles.find((role) => role.name === planned?.role);
    const criteria = (base?.doneCriteria ?? []).map((text, index) => ({ text, opens: base?.criteriaOpen?.find((row) => row.n === index + 1)?.open }));
    const newCriteria = next.doneCriteria.map((text, index) => ({ text, opens: next.criteriaOpen?.find((row) => row.n === index + 1)?.open }));
    const changedCriteria = criteria.filter((old) => !newCriteria.some((current) => same(old, current)));
    const addedCriteria = newCriteria.filter((current) => !criteria.some((old) => same(old, current)));
    const criteriaChanged = changedCriteria.length > 0 || addedCriteria.length > 0;
    const changedFacts = (base?.understanding ?? []).filter((fact) => !next.understanding.some((current) => same(fact, current)));
    const keys = new Set([...Object.keys(base?.properties ?? {}), ...Object.keys(next.properties)]);
    const changedProperties = [...keys].filter((key) => !same(base?.properties[key], next.properties[key]));
    const answers = (rev: ProposalRevision | null) => (rev?.openQuestions ?? []).filter((q) => q.answer).map((q) => [q.text, q.answer!]).sort(([a], [b]) => a!.localeCompare(b!));
    const knownAnswers = answers(base), newAnswers = answers(next);
    const changedAnswers = [...knownAnswers, ...newAnswers].filter((row) => !(knownAnswers.some((old) => same(old, row)) && newAnswers.some((current) => same(current, row))));
    const premisesChanged = !base || base.goal !== next.goal || !same(base.understanding, next.understanding) || criteriaChanged
      || changedProperties.length > 0 || changedAnswers.length > 0;
    const reads = (step.basis?.claims ?? []).flatMap((claim) => claim.read.map(ref));
    const inputHash = step.converted?.source.sha256;
    for (const output of step.outputs) {
      const reasons: string[] = [];
      if (!sameStep || !planned) reasons.push("이 결과를 만든 단계의 지시·역할 또는 인계 대상이 바뀌었습니다.");
      if (roleBefore && roleAfter && roleBefore.reads !== roleAfter.reads) reasons.push(`이 역할이 읽는 자료가 바뀌었습니다 · ${roleBefore.reads} → ${roleAfter.reads}`);
      const planStep = base?.steps.find((planned) => planned.seq === step.seq && planned.role === step.role);
      if (planned && planStep && (!same(planned.tool, planStep.tool) || planned.resultForm !== planStep.resultForm || planned.stance !== planStep.stance)) reasons.push("이 단계의 도구·결과 형식 또는 검토 방식이 바뀌었습니다.");
      for (const key of changedProperties) {
        if ([key, ...(base?.properties[key] ?? [])].some((word) => reads.includes(ref(word)))) reasons.push(`근거에서 참조한 속성이 바뀌었습니다 · ${key}`);
      }
      for (const [question, answer] of changedAnswers) {
        if (reads.includes(ref(question!)) || reads.includes(ref(answer!))) reasons.push(`참조한 질문과 답이 바뀌었습니다 · ${question}`);
      }
      for (const criterion of addedCriteria) {
        if (criterion.opens && identifies(criterion.opens, output)) reasons.push(`새 완료 기준이 참조하는 결과 · ${criterion.text}`);
      }
      for (const criterion of changedCriteria) {
        const recorded = run.doneCriteria.find((item) => item.text === criterion.text);
        if (criterion.opens && identifies(criterion.opens, output) || recorded?.evidence.some((e) =>
          e.kind === "document" && e.artifactId === output.artifactId && (e.revision === null || e.revision === output.revision)
          || e.kind === "file" && !!output.sha256 && e.sha256 === output.sha256) || reads.includes(ref(criterion.text))) {
          reasons.push(`이전 완료 기준이 참조한 결과 · ${criterion.text}`);
        }
      }
      for (const fact of changedFacts) {
        if (reads.includes(ref(fact.text)) || fact.evidence.some((e) =>
          e.kind === "file" ? reads.includes(ref(e.path)) || reads.includes(e.sha256) : e.kind === "document" ? reads.includes(e.artifactId) : e.kind === "url" && reads.includes(e.url))) {
          reasons.push(`인계 문서가 참조한 전제가 바뀌었습니다 · ${fact.text}`);
        }
      }
      const id = createHash("sha256").update(JSON.stringify([run.id, step.id, step.attempt, output.path, output.artifactId, output.sha256, output.revision])).digest("hex");
      const state = reasons.length ? "affected" : premisesChanged ? "unknown" : "unchanged";
      results.push({ id, runId: run.id, stepId: step.id, seq: step.seq, attempt: step.attempt, path: output.path, artifactId: output.artifactId, revision: output.revision ?? null,
        sha256: output.sha256, planHash, state, reasons: reasons.length ? reasons : [state === "unknown" ? "바뀐 전제와 이 결과를 잇는 기록이 없습니다." : "이 단계의 지시와 기록된 전제에서 바뀐 곳이 없습니다."] });
      dependents.set(id, [...reads, ...(inputHash ? [inputHash] : [])]);
    }
  }
  // A converter can be several steps downstream. Only traverse an exact recorded input within this run.
  let advanced: boolean;
  do {
    advanced = false;
    for (const result of results) {
      if (result.state === "affected") continue;
      const input = results.find((candidate) => candidate.state === "affected" && dependents.get(result.id)?.some((read) =>
        (candidate.sha256 && read === candidate.sha256) || (candidate.path && read === ref(candidate.path)) || (candidate.artifactId && read === candidate.artifactId)));
      if (input) {
        result.state = "affected";
        result.reasons = [`다시 볼 결과를 입력으로 사용했습니다 · ${input.path ?? input.sha256 ?? input.seq + "단계"}`];
        advanced = true;
      }
    }
  } while (advanced);
  return results;
}
