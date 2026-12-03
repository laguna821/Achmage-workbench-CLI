import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import {
  CANNOT_MAKE_LINE, RESULT_CONVERTERS, RESULT_FORM_LABEL, formOfTool,
  type Artifact, type ProposalStep, type ResultForm, type StepConverted, type StepOutput, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";
import { GENERAL_DEFAULT_TEMPLATE, exportPath, type ExportedDocument, type ExportOptions } from "../hangul-convert.ts";
import type { IeumOffice } from "../ieumoffice.ts";
import { resultPdf } from "./result-pdf.ts";
import { checkFile } from "./run-files.ts";

// 받는 쪽의 꼴 (0.5.8 53c, plan § 5 E5, HC-18): a plan step `{ nature: "rule", tool: { kind: "converter", name: "hwpx" } }`
// is done by the GATEWAY — no engine turn, no card. It reads the Markdown result of the work step before it (the
// revision that step handed in), makes the form with the bundled converters through the code that already calls them
// (`HangulConvert.exportBytes`: kordoc for HWPX, kordoc + rhwp for HWP, the IeumOffice command line for DOCX), writes it
// beside the Markdown and records it as a document of the project — a new revision each time it is made again. A form
// nothing bundled makes, a converter's refusal or a source that changed are a `needs_check` with the tool's own words.

/** The rule a planned step carries into its run step (startRun): only a converter step naming a form. */
export function ruleOf(planned: Pick<ProposalStep, "nature" | "tool">): { rule: { form: ResultForm } } | Record<string, never> {
  const form = planned.nature === "rule" ? formOfTool(planned.tool) : null;
  return form ? { rule: { form } } : {};
}

/** What the rule step answers the run: the outputs it made (as a member's `done` would have), or why not. */
export type RuleOutcome =
  | { ok: true; outputs: StepOutput[]; converted: StepConverted[]; summary: string }
  | { ok: false; line: string; tool: string | null };

/** The converter of one form, bytes in → bytes out (the gateway's existing export path). */
export type FormMaker = (form: ResultForm, markdown: string, sourceAbs: string, root: string) => Promise<ExportedDocument>;

export type RuleDeps = {
  /** The project folder of a run's project. */
  root: (workId: string) => string;
  /** `HangulConvert.exportBytes` (sessions.ts `hangulConvert`), the converters as 내보내기 runs them. */
  make: FormMaker;
  documents: {
    find(id: string): Artifact | undefined;
    revisionPath(id: string, revision: number): string;
    list(): Artifact[];
    track: (workId: string, cwd: string, path: string, author: "user", sessionId: null, note: string | null,
      derivedFrom?: { artifactId: string; revision: number }[] | null, provenance?: null, convertedFrom?: { converter: string; version: string; preset: string } | null) => { artifact: Artifact } | null;
  };
  now?: () => number;
};

const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const rel = (root: string, abs: string) => relative(root, abs).split(sep).join("/");

/** The Markdown results the rule step turns into its form: the nearest earlier work step that was not skipped. */
export function sourcesOf(run: WorkflowRun, step: WorkflowStep): { from: WorkflowStep | null; outputs: StepOutput[] } {
  const from = [...run.steps].filter((entry) => entry.seq < step.seq && entry.kind === "work" && entry.state !== "skipped" && !entry.rule).at(-1) ?? null;
  const outputs = (from?.outputs ?? []).filter((output) => output.path && !output.handover && /\.(md|markdown)$/i.test(output.path));
  return { from, outputs };
}

/** Builds the `RunHooks.ruleStep` hook over the gateway's documents and converters. */
export function resultRuleStep(deps: RuleDeps) {
  return async (run: WorkflowRun, step: WorkflowStep): Promise<RuleOutcome> => {
    const form = step.rule?.form;
    if (!form) return { ok: false, line: "규칙 단계가 아닙니다.", tool: null };
    const converter = RESULT_CONVERTERS[form];
    if (!converter) return { ok: false, line: `${RESULT_FORM_LABEL[form]}: ${CANNOT_MAKE_LINE}.`, tool: null };
    const { from, outputs: sources } = sourcesOf(run, step);
    if (!from) return { ok: false, line: "앞에 바꿀 결과를 낸 작업 단계가 없습니다.", tool: converter.tool };
    if (!sources.length) return { ok: false, line: `${from.seq}단계 「${from.role ?? "팀원"}」의 결과에 Markdown(.md) 파일이 없어 ${RESULT_FORM_LABEL[form]}로 바꿀 것이 없습니다.`, tool: converter.tool };
    const root = deps.root(run.workId);
    const made: StepOutput[] = [];
    const converted: StepConverted[] = [];
    for (const source of sources) {
      // The revision the work step handed in — never a later edit of the file (that would be another result).
      const recorded = source.artifactId && source.revision ? deps.documents.find(source.artifactId) : undefined;
      let text: string;
      let sourceAbs: string;
      if (recorded && source.revision) {
        sourceAbs = recorded.path;
        const bytes = readFileSync(deps.documents.revisionPath(recorded.id, source.revision));
        if (source.sha256 && sha(bytes) !== source.sha256) return { ok: false, line: `「${source.path}」 ${source.revision}판의 기록이 넘겨받은 파일과 다릅니다. 바꾸지 않았습니다.`, tool: converter.tool };
        // The DOCX converter reads the file itself: it must still be that revision.
        if (form === "docx" && (!existsSync(sourceAbs) || sha(readFileSync(sourceAbs)) !== sha(bytes))) return { ok: false, line: `「${source.path}」가 넘겨받은 뒤에 바뀌었습니다. 바뀐 파일은 다른 결과라 바꾸지 않았습니다.`, tool: converter.tool };
        text = bytes.toString("utf8");
      } else {
        const checked = await checkFile(root, source.path!);
        if (!checked.ok) return { ok: false, line: `「${source.path}」: ${checked.line}`, tool: converter.tool };
        if (source.sha256 && checked.sha256 !== source.sha256) return { ok: false, line: `「${source.path}」가 넘겨받은 뒤에 바뀌었습니다. 바뀐 파일은 다른 결과라 바꾸지 않았습니다. 「다시 실행」은 그 단계의 결과로 다시 합니다.`, tool: converter.tool };
        sourceAbs = checked.abs;
        text = readFileSync(checked.abs, "utf8");
      }
      let document: ExportedDocument;
      try { document = await deps.make(form, text, sourceAbs, root); }
      catch (error) { return { ok: false, line: `${converter.label}: ${error instanceof Error ? error.message : String(error)}`, tool: converter.tool }; }
      const target = outputPath(step, source.path!, sourceAbs, form);
      writeFileSync(target, document.bytes);
      const outSha = sha(document.bytes);
      const from_ = recorded && source.revision ? { artifactId: recorded.id, revision: source.revision } : null;
      const note = `규칙 단계 ${step.seq}: 「${basename(source.path!)}」${source.revision ? ` ${source.revision}판` : ""}에서 ${RESULT_FORM_LABEL[form]}로 바꿈 (${document.converter.converter} ${document.converter.version})`;
      const tracked = deps.documents.track(run.workId, root, target, "user", null, note, from_ ? [from_] : null, null, { converter: document.converter.converter, version: document.converter.version, preset: `${document.converter.preset} · 규칙 단계` });
      const artifact = tracked?.artifact ?? deps.documents.list().find((entry) => entry.workId === run.workId && entry.path === target) ?? null;
      const path = rel(root, target);
      made.push({ path, artifactId: artifact?.id ?? null, sha256: outSha, handover: false, revision: artifact?.revision ?? null });
      converted.push({
        source: { path: source.path!, artifactId: from_?.artifactId ?? null, revision: from_?.revision ?? null, sha256: source.sha256 ?? sha(Buffer.from(text)) },
        output: { path, artifactId: artifact?.id ?? null, revision: artifact?.revision ?? null, sha256: outSha },
        tool: document.converter.converter, version: document.converter.version, warnings: document.warnings.slice(0, 20), at: deps.now?.() ?? Date.now(),
      });
    }
    const summary = converted.map((entry) => `「${entry.source.path}」${entry.source.revision ? ` ${entry.source.revision}판` : ""} → 「${entry.output.path}」${entry.output.revision ? ` ${entry.output.revision}판` : ""}`).join(", ");
    return { ok: true, outputs: made, converted, summary: `Workbench가 ${RESULT_FORM_LABEL[form]}로 바꿈(${converter.label}): ${summary}` };
  };
}

/**
 * Where the form goes: the same file as this step's last conversion of that source when it is still the one Workbench
 * wrote (a new revision of the same document), else a free `{stem}.{ext}` beside the Markdown — a file someone changed
 * or made is never written over.
 */
function outputPath(step: WorkflowStep, sourcePath: string, sourceAbs: string, form: ResultForm): string {
  const folder = dirname(sourceAbs);
  const stem = basename(sourceAbs, extname(sourceAbs));
  const before = step.converted?.source.path === sourcePath ? step.converted.output : null;
  if (before) {
    const abs = join(folder, basename(before.path));
    if (existsSync(abs) && sha(readFileSync(abs)) === before.sha256) return abs;
  }
  const plain = join(folder, `${stem}.${form}`);
  if (!existsSync(plain)) return plain;
  return exportPath(folder, stem, form);
}

/** `HangulConvert.exportBytes` as a `FormMaker` (HWPX / HWP: the 기본 template; DOCX: the IeumOffice command line). */
export function exportMaker(exportBytes: (text: string, sourcePath: string, root: string, options: ExportOptions) => Promise<ExportedDocument>, office: () => Pick<IeumOffice, "run"> | null = () => null): FormMaker {
  return (form, markdown, sourceAbs, root) => {
    if (form === "pdf") {
      return resultPdf(office(), Buffer.from(markdown), sourceAbs).then(({ bytes, pages }) => ({
        bytes, warnings: [], template: "전체 PDF", converter: { converter: "ieumoffice", version: "md → pdf", preset: `전체 ${pages}쪽` },
      }));
    }
    if (form !== "hwpx" && form !== "hwp" && form !== "docx") return Promise.reject(new Error(CANNOT_MAKE_LINE));
    return exportBytes(markdown, sourceAbs, root, { format: form, template: GENERAL_DEFAULT_TEMPLATE });
  };
}
