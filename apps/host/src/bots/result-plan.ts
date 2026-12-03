import { isAbsolute } from "node:path";
import {
  CANNOT_MAKE_LINE, RESULT_CONVERTERS, RESULT_FORMS, RESULT_FORM_LABEL, formOfTool,
  type CriterionOpen, type ProposalRevision, type ReadinessItem, type ResultForm,
} from "@workbench/contracts";
export { resultFormLine } from "@workbench/contracts";

// The plan's fields of the result unit (0.5.8 53c), as `workbench-bot propose` hands them in — each optional, so a draft
// without them keeps its content and its hash:
//   roles[].skillWhy      「쓸 방법」: one line on why these skills were chosen (A2)
//   steps[].resultForm    the form the receiver needs for this step's result (E5) — made at the end by a converter step
//   criteriaOpen          [{ n, open }]: the n-th done criterion is known by opening this file of the project (C2)
// and what the plan says about them (plan-markdown.ts) and what readiness says (by rule).

export const RESULT_PLAN_LIMITS = { skillWhy: 300, open: 400, criteriaOpen: 20 } as const;

type Raw = Record<string, unknown>;
type Helpers = {
  text: (value: unknown, path: string, limit: number, required?: boolean) => string | undefined;
  fail: (path: string, message: string) => void;
  isObject: (value: unknown) => value is Raw;
  list?: (value: unknown, path: string, limit: number, required?: boolean) => unknown[] | undefined;
};

const FORM_WORDS = `${RESULT_FORMS.join(", ")} 중 하나여야 합니다.`;

export function readSkillWhy(entry: Raw, path: string, h: Helpers): { skillWhy?: string } {
  if (entry.skillWhy === undefined || entry.skillWhy === null) return {};
  const why = h.text(entry.skillWhy, `${path}.skillWhy`, RESULT_PLAN_LIMITS.skillWhy, false);
  return why ? { skillWhy: why } : {};
}

export function readResultForm(entry: Raw, path: string, h: Helpers): { resultForm?: ResultForm } {
  if (entry.resultForm === undefined || entry.resultForm === null) return {};
  const form = typeof entry.resultForm === "string" ? entry.resultForm.trim().toLowerCase().replace(/^\./, "") : "";
  if (!(RESULT_FORMS as readonly string[]).includes(form)) { h.fail(`${path}.resultForm`, FORM_WORDS); return {}; }
  return { resultForm: form as ResultForm };
}

/** A path inside the project (relative, no `..`), as the plan names a file to open. */
const insidePath = (value: string) => !isAbsolute(value) && !/^[a-z]:[\\/]/i.test(value) && !value.split(/[\\/]/).includes("..");

export function readCriteriaOpen(input: Raw, criteria: number, h: Helpers): { criteriaOpen?: CriterionOpen[] } {
  if (input.criteriaOpen === undefined || input.criteriaOpen === null) return {};
  const entries = h.list?.(input.criteriaOpen, "criteriaOpen", RESULT_PLAN_LIMITS.criteriaOpen) ?? [];
  const kept: CriterionOpen[] = [];
  entries.forEach((entry, index) => {
    const path = `criteriaOpen[${index}]`;
    if (!h.isObject(entry)) return h.fail(path, "{ \"n\": 완료 기준 번호, \"open\": \"프로젝트 안의 파일 경로\" } 모양이어야 합니다.");
    const n = entry.n;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > criteria) return h.fail(`${path}.n`, `완료 기준 번호(1~${criteria})여야 합니다.`);
    if (kept.some((other) => other.n === n)) return h.fail(`${path}.n`, `${n}번 기준이 두 번 나옵니다.`);
    const open = h.text(entry.open, `${path}.open`, RESULT_PLAN_LIMITS.open);
    if (open === undefined) return;
    if (!insidePath(open)) return h.fail(`${path}.open`, "프로젝트 폴더 안의 상대 경로여야 합니다(.. 나 절대 경로는 안 됩니다).");
    kept.push({ n: n as number, open });
  });
  return Array.isArray(input.criteriaOpen) ? { criteriaOpen: kept } : {};
}

/**
 * Readiness by rule (only for plans that use these fields): a form nothing bundled makes is said plainly, a receiver's
 * form with no converter step after it is a question; never a refusal of approval.
 */
export function resultReadiness(revision: Pick<ProposalRevision, "steps">): ReadinessItem[] {
  const items: ReadinessItem[] = [];
  for (const step of revision.steps) {
    // A converter step naming something that is not a form stays as 51d left it (the member's engine does it).
    const form = step.resultForm ?? (step.nature === "rule" ? formOfTool(step.tool) : null);
    if (!form) continue;
    if (!RESULT_CONVERTERS[form]) {
      items.push({ id: `result-form:${step.seq}`, label: `${step.seq}단계 결과의 꼴`, ok: false, detail: `${RESULT_FORM_LABEL[form]}: ${CANNOT_MAKE_LINE}`, fix: "계획에서 그 꼴을 빼거나, 팀원이 만들도록 단계를 고쳐 달라고 크리에이터에게 말해 주세요." });
      continue;
    }
    if (step.resultForm && !revision.steps.some((other) => other.seq > step.seq && formOfTool(other.tool) === form)) {
      items.push({ id: `result-rule:${step.seq}`, label: `${step.seq}단계 결과의 꼴`, ok: false, detail: `${RESULT_FORM_LABEL[form]}로 바꾸는 규칙 단계가 계획에 없습니다`, fix: `크리에이터에게 「${RESULT_FORM_LABEL[form]}로 바꾸는 규칙 단계(도구: 변환기 ${form})」를 넣어 달라고 해 주세요. 그 단계는 Workbench가 엔진 턴 없이 합니다.` });
    }
  }
  return items;
}
