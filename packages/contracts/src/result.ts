import type { CardPlace } from "./cards.ts";
import type { ProposalStep } from "./bots.ts";
import type { PlanUse, StepTool } from "./plan-shape.ts";

// The result where it will be used (0.5.8 unit 53c, plan § 5 C2 · E5 · A2 scaled by Z4; rules 5, 6, 8, 13; HC-05, HC-18).
//
//   E5  받는 쪽의 꼴: the team works in Markdown; the form the receiver needs (HWPX, DOCX …) is made at the end by a `rule`
//       step the GATEWAY runs with the bundled converters — no engine turn, no card. A form with no bundled converter is
//       said plainly (CANNOT_MAKE_LINE). The converted file is a document of the project: a new revision each time.
//   C2  결과를 쓰일 자리에서 본다: each result carries four facts side by side, never merged — the member said it is done /
//       Workbench found the file / a review step looked / I opened it (a fact with a time, recorded when the person opened
//       that revision in a tab or saved a copy; never "확인"). Only for a run whose 쓰임 is 남에게 넘김 · 바깥으로: one
//       deliberate mark per final result, 「이 결과로 넘긴다」.
//   A2  근거는 쓰임만큼: a hand-over document carries its basis — per claim (되풀이 · 넘김) or a counts line (한 번 쓰고 끝).

// ── E5: the receiver's form ──────────────────────────────────────────────────────────────────────

export type ResultForm = "hwpx" | "hwp" | "docx" | "pdf" | "pptx" | "xlsx";
export const RESULT_FORMS: readonly ResultForm[] = ["hwpx", "hwp", "docx", "pdf", "pptx", "xlsx"];
export const RESULT_FORM_LABEL: Record<ResultForm, string> = { hwpx: "HWPX(한글)", hwp: "HWP(한글)", docx: "DOCX(워드)", pdf: "PDF", pptx: "PPTX(파워포인트)", xlsx: "XLSX(엑셀)" };

/**
 * What makes each form from Markdown on the gateway today (ux/reports/result-058-report.md § 1): the bundled kordoc core
 * (HWPX), that HWPX saved by the one rhwp engine (HWP), the bundled IeumOffice command line (DOCX and full PDF). null: nothing bundled
 * makes it from Markdown without an engine turn.
 */
export const RESULT_CONVERTERS: Record<ResultForm, { tool: string; label: string } | null> = {
  hwpx: { tool: "kordoc", label: "kordoc(한글 문서 만들기)" },
  hwp: { tool: "kordoc + rhwp", label: "kordoc로 HWPX를 만든 뒤 rhwp로 HWP 저장" },
  docx: { tool: "ieumoffice", label: "이음오피스 변환(md → docx)" },
  pdf: { tool: "ieumoffice", label: "이음오피스 전체 PDF 내보내기" }, pptx: null, xlsx: null,
};

/** Readiness and the plan, for a form nothing bundled makes. */
export const CANNOT_MAKE_LINE = "이 꼴은 Workbench가 만들지 못합니다 — 팀원이 만들거나 사람이 바꿉니다";

/** The form a converter step names (`tool: { kind: "converter", name }`), case and a leading dot ignored; null: not a form. */
export function formOfTool(tool: StepTool | undefined | null): ResultForm | null {
  if (!tool || tool.kind !== "converter") return null;
  const name = tool.name.trim().toLowerCase().replace(/^\./, "");
  return (RESULT_FORMS as readonly string[]).includes(name) ? (name as ResultForm) : null;
}
export const canMake = (form: ResultForm) => RESULT_CONVERTERS[form] !== null;
/** The tool a person reads (「kordoc 4.18.13」, 「이음오피스」) — never a hash or an id. */
export const convertedToolWords = (converted: { tool: string; version: string }) => (converted.tool === "ieumoffice" ? "이음오피스" : `${converted.tool} ${converted.version}`.trim());

/** The plan's line for a step that names the receiver's form (under the step). */
export function resultFormLine(step: ProposalStep, steps: readonly ProposalStep[]): string | null {
  const form = step.resultForm;
  if (form) {
    if (!RESULT_CONVERTERS[form]) return `받는 쪽의 꼴: ${RESULT_FORM_LABEL[form]} — ${CANNOT_MAKE_LINE}.`;
    const rule = steps.find((other) => other.seq > step.seq && formOfTool(other.tool) === form);
    return rule ? `받는 쪽의 꼴: ${RESULT_FORM_LABEL[form]} — ${rule.seq}단계에서 Workbench가 바꿉니다(엔진 턴 없음).` : `받는 쪽의 꼴: ${RESULT_FORM_LABEL[form]} — 바꾸는 규칙 단계가 아직 없습니다.`;
  }
  const made = formOfTool(step.tool);
  if (step.nature === "rule" && step.tool?.kind === "converter") {
    if (!made) return null;
    const converter = RESULT_CONVERTERS[made];
    return converter ? `바꿀 꼴: ${RESULT_FORM_LABEL[made]} — Workbench가 ${converter.label}로 합니다. 엔진에 요청하지 않습니다.` : `바꿀 꼴: ${RESULT_FORM_LABEL[made]} — ${CANNOT_MAKE_LINE}.`;
  }
  return null;
}

/** A run step the gateway does itself (optional on `WorkflowStep`): turn the Markdown result of the step before into `form`. */
export type StepRule = { form: ResultForm };

/** What the gateway made in a rule step (optional on `WorkflowStep`; the last success). */
export type StepConverted = {
  /** The Markdown it read: the document of the project and the revision. */
  source: { path: string; artifactId: string | null; revision: number | null; sha256: string };
  /** The output (relative to the project) and its revision as a document of the project. */
  output: { path: string; artifactId: string | null; revision: number | null; sha256: string };
  tool: string;
  version: string;
  warnings: string[];
  at: number;
};

// ── C2: the four facts beside a result ───────────────────────────────────────────────────────────

export type ResultFactKind = "claimed" | "file" | "review" | "opened";
export const RESULT_FACT_KINDS: readonly ResultFactKind[] = ["claimed", "file", "review", "opened"];
/** The four labels — never merged, never the same word: what an AI / the gateway did is not what I did (rule 6, HC-05). */
export const RESULT_FACT_LABEL: Record<ResultFactKind, string> = {
  claimed: "팀원이 끝났다고 함",
  file: "Workbench가 파일을 확인함",
  review: "검토 단계가 봄",
  opened: "내가 열어 봄",
};
/**
 * `yes`: it happened (with a time); `no`: not (yet); `none`: does not apply here (no review step, a file Workbench made).
 * Each state has its own mark on screens; the opened fact's marks are its own (never the marks of the others).
 */
export type ResultFactState = "yes" | "no" | "none";
export type ResultFact = { kind: ResultFactKind; state: ResultFactState; at: number | null; line: string };

/** One revision a person opened (or saved a copy of): a fact with a time, once per revision. */
export type OpenedFact = { artifactId: string; revision: number; at: number; place: CardPlace; how: "tab" | "copy" };
export const OPENED_HOW_LABEL: Record<OpenedFact["how"], string> = { tab: "탭에서 엶", copy: "사본으로 저장" };

/** 「이 결과로 넘긴다」 — a person's mark on one final result of a run whose 쓰임 is 남에게 넘김 · 바깥으로. */
export type HandOverMark = { runId: string; stepId: string; path: string; artifactId: string | null; revision: number | null; sha256: string | null; at: number; place: CardPlace };
export const HAND_OVER_LABEL = "이 결과로 넘긴다";
export const HAND_OVER_JUDGEMENT = "이 결과를 내 이름으로 넘겨도 되는지";
export const HAND_OVER_PREVENTS = "열어 보지 않았거나 다른 판의 결과가 내 이름으로 남에게 가는 것";

/** The hand-over card (its own kind, rule 4's four lines), made by rule from the result and its facts. */
export type HandOverCard = {
  kind: "hand_over";
  /** Bound to what was shown: the result's path, revision and hash, and its four facts. A press on another answers 409. */
  revision: string;
  headline: string;
  judgement: string;
  prevents: string;
  /** 끝난 것 · 지금 멈춘 것 · 고르면 일어날 일 · 그만두면 지켜지는 것. */
  done: string;
  /** The four facts of that revision, each with its own label (the screen shows them above the card; a message carries them). */
  facts: string[];
  stopped: string;
  effect: string;
  kept: string;
  marked: HandOverMark | null;
};

/** Local conversion of this exact result revision for the requester’s messenger. Delivery is recorded separately. */
export type ResultPdfState =
  | { state: "pending" }
  | { state: "ready" | "original"; pages: number; sha256: string }
  | { state: "failed"; reason: string };

export type RunResult = {
  mobilePdf?: ResultPdfState;
  stepId: string;
  seq: number;
  role: string;
  /** Relative to the project. */
  path: string;
  name: string;
  artifactId: string | null;
  revision: number | null;
  sha256: string | null;
  /** Made by a rule step (the converter and the Markdown it came from), or null: the member's own file. */
  converted: StepConverted | null;
  /** The four facts, always in RESULT_FACT_KINDS order. */
  facts: ResultFact[];
  /** A result of the run's last producing step (or a conversion after it): what leaves the run. */
  final: boolean;
  /** Only for final results of a run whose 쓰임 is `handed`. */
  handOver: HandOverCard | null;
};

/** A done criterion with what to open to know it (C2). */
export type CriterionView = { id: string; n: number; text: string; state: "open" | "met" | "unmet"; opens: { path: string; name: string; artifactId: string | null; revision: number | null } | null };

/** `GET /api/bots/runs/:id/results`. */
export type RunResults = {
  runId: string;
  deliveryHeld?: boolean;
  use: PlanUse | null;
  results: RunResult[];
  criteria: CriterionView[];
  /** The basis counts the hand-over documents of the run carry ("확인 3 · 해석 2 · 아직 모름 1"), per step. */
  basis: { stepId: string; seq: number; role: string; counts: BasisCounts; shape: BasisShape }[];
};

/** A criterion's optional link (on `ProposalRevision`): the n-th criterion is known by opening this file of the project. */
export type CriterionOpen = { n: number; open: string };

// ── A2 by Z4: the basis of a hand-over document ──────────────────────────────────────────────────

export type BasisKind = "record" | "interpretation" | "unknown";
export const BASIS_KINDS: readonly BasisKind[] = ["record", "interpretation", "unknown"];
export const BASIS_LABEL: Record<BasisKind, string> = { record: "기록에서 확인", interpretation: "해석", unknown: "아직 모름" };
/** The heading of the basis section in a hand-over document (`## 근거`). */
export const BASIS_HEADING = "근거";
/** `full`: per claim with what was read (되풀이 · 넘김); `counts`: one counts line (한 번 쓰고 끝). */
export type BasisShape = "full" | "counts";
export const basisShapeOf = (use: PlanUse | null | undefined): BasisShape | null => (use === "once" ? "counts" : use === "repeated" || use === "handed" ? "full" : null);
export type BasisClaim = { kind: BasisKind; text: string; read: string[] };
export type BasisCounts = { record: number; interpretation: number; unknown: number };
/** 「확인 3 · 해석 2 · 아직 모름 1」. */
export const basisCountLine = (counts: BasisCounts) => `확인 ${counts.record} · 해석 ${counts.interpretation} · 아직 모름 ${counts.unknown}`;
/** What a step's hand-over document's basis was, as the gateway read it (optional on `WorkflowStep`). */
export type StepBasis = { shape: BasisShape; counts: BasisCounts; claims: BasisClaim[] };

export const RESULT_ROUTES = {
  results: "GET /api/bots/runs/:id/results",
  handOver: "POST /api/bots/runs/:id/results/hand-over { stepId, path, revision }",
} as const;
