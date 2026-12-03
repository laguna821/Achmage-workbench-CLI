import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CANNOT_MAKE_LINE, RESULT_CONVERTERS, RESULT_FORMS, type WorkflowStep } from "@workbench/contracts";
import { importOptionsOf, readDocument } from "../hangul-convert.ts";
import { IeumOffice } from "../ieumoffice.ts";
import { CardService } from "./card-service.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { REPORT_MD } from "./result-fixture.ts";
import { exportMaker, resultRuleStep, ruleOf } from "./result-convert.ts";
import { pdfPages, resultPdf } from "./result-pdf.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";
import type { RunHooks } from "./run-service.ts";

// 받는 쪽의 꼴 (0.5.8 53c, E5, HC-18): a converter step of the plan is done by the GATEWAY with the bundled converters —
// real runs of kordoc (HWPX), kordoc + rhwp (HWP) and, where this machine has it, the IeumOffice command line (DOCX). No
// mock of a converter. The member engines are played by the test (run-kit.ts): every request "sent" is in `t.sent`.

const kits: RunRig[] = [];
afterEach(async () => {
  for (const kit of kits.splice(0)) kit.runs.close();
  await cleanProvisionRigs();
});
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const write = (cwd: string, path: string, data: string | Buffer) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), data); };
const step = (t: RunRig, runId: string, seq: number): WorkflowStep => t.runs.run(runId).steps.find((entry) => entry.seq === seq)!;
/** A real 4×4 PNG. */
const png = () => Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEklEQVR4nGP4z8DwHwyBDAYGAEbmB/mJ5gNBAAAAAElFTkSuQmCC", "base64");


const RULE_PLAN = (form: string) => ({
  steps: [
    { seq: 1, role: "자료 점검", kind: "work", instruction: "수정 요청서를 Markdown으로 씁니다", handsOver: [] },
    { seq: 2, role: "자료 점검", kind: "work", instruction: "받는 쪽의 꼴로 바꿉니다", handsOver: [], nature: "rule", why: "업체는 한글 파일만 받습니다", tool: { kind: "converter", name: form } },
  ],
});

function kitWithRule(office: () => Pick<IeumOffice, "run"> | null = () => null): RunRig {
  const hooks: RunHooks = {};
  const t = runRig(newDir(), { hooks });
  kits.push(t);
  hooks.ruleStep = resultRuleStep({
    root: (workId) => t.manager.view.works.get(workId)!.cwd,
    make: exportMaker((text, source, root, options) => t.manager.hangulConvert.exportBytes(text, source, root, options), office),
    documents: t.manager.documents,
    now: () => t.clock.now,
  });
  return t;
}

/** Step 1 hands in the fixture report; its turn ends. Answers the run's id and the project folder. */
async function reportDone(t: RunRig, form: string) {
  const started = await startedRun(t, RULE_PLAN(form));
  const worker = started.member("자료 점검");
  write(started.cwd, "그림/장치.png", png());
  write(started.cwd, "보고서.md", REPORT_MD);
  await t.runs.done(worker, { summary: "수정 요청서를 썼습니다.", outputs: ["보고서.md"], handover: null });
  await t.end(worker, t.sent.at(-1)!.commandId);
  await t.settle();
  return { ...started, worker };
}

describe("the conversion table (what the bundled tools make from Markdown)", () => {
  it("HWPX, HWP, DOCX and PDF have a bundled converter; PPTX and XLSX do not, and the plan says so in one plain line", () => {
    expect(RESULT_FORMS.filter((form) => RESULT_CONVERTERS[form])).toEqual(["hwpx", "hwp", "docx", "pdf"]);
    expect(RESULT_FORMS.filter((form) => !RESULT_CONVERTERS[form])).toEqual(["pptx", "xlsx"]);
    expect(CANNOT_MAKE_LINE).toBe("이 꼴은 Workbench가 만들지 못합니다 — 팀원이 만들거나 사람이 바꿉니다");
    expect(ruleOf({ nature: "rule", tool: { kind: "converter", name: "HWPX" } })).toEqual({ rule: { form: "hwpx" } });
    expect(ruleOf({ nature: "rule", tool: { kind: "converter", name: "pandoc" } })).toEqual({});
    expect(ruleOf({ nature: "criteria", tool: { kind: "converter", name: "hwpx" } })).toEqual({});
    expect(ruleOf({ nature: "rule", tool: { kind: "command", line: "make hwpx" } })).toEqual({});
  });

  it("HWPX (kordoc): the fixture's headings, table, Korean and picture come back through the product's own reader", async () => {
    const t = kitWithRule();
    const dir = join(newDir(), "p");
    write(dir, "그림/장치.png", png());
    write(dir, "보고서.md", REPORT_MD);
    const made = await exportMaker((text, source, root, options) => t.manager.hangulConvert.exportBytes(text, source, root, options))("hwpx", REPORT_MD, join(dir, "보고서.md"), dir);
    expect(made.converter.converter).toBe("kordoc");
    expect(made.bytes.subarray(0, 2).toString()).toBe("PK");
    write(dir, "out.hwpx", made.bytes);
    const read = await readDocument(join(dir, "out.hwpx"), importOptionsOf({}));
    for (const text of ["HNMR 수정 요청서", "요청 배경", "한글 문장과 숫자 3.5 mm", "298 K", "CDCl₃", "요청표 3판", "첫째 목록"]) expect(read.markdown).toContain(text);
    expect(read.markdown).toMatch(/\|\s*온도\s*\|\s*298 K\s*\|/);
    expect(read.markdown).not.toContain("title: 수정 요청서");
    expect(read.images.length).toBe(1);
  }, 120_000);

  it("HWP (kordoc + rhwp save checks): read back by the product's reader with the same text", async () => {
    const t = kitWithRule();
    const dir = join(newDir(), "p");
    write(dir, "그림/장치.png", png());
    const made = await exportMaker((text, source, root, options) => t.manager.hangulConvert.exportBytes(text, source, root, options))("hwp", REPORT_MD, join(dir, "보고서.md"), dir);
    expect(made.converter.preset).toContain("HWP(rhwp)");
    expect(made.check).toEqual({ structure: "checked", text: "checked" });
    write(dir, "out.hwp", made.bytes);
    const read = await readDocument(join(dir, "out.hwp"), importOptionsOf({}));
    for (const text of ["HNMR 수정 요청서", "298 K", "요청표 3판"]) expect(read.markdown).toContain(text);
  }, 120_000);

  const ieum = new IeumOffice();
  it.runIf(ieum.available)("DOCX (the bundled IeumOffice command line): read back by the product's Word reader", async () => {
    const hooks: RunHooks = {};
    const t = runRig(newDir(), { hooks });
    kits.push(t);
    const dir = join(newDir(), "p");
    write(dir, "그림/장치.png", png());
    write(dir, "보고서.md", REPORT_MD);
    const convert = new (await import("../hangul-convert.ts")).HangulConvert({ documents: t.manager.documents, projectFolder: () => dir, dataDir: dir,
      ieumConvert: async (input, out, roots) => { await ieum.run(["convert", input, "--to", "docx", "--out", out], roots); } });
    const made = await exportMaker((text, source, root, options) => convert.exportBytes(text, source, root, options))("docx", REPORT_MD, join(dir, "보고서.md"), dir);
    write(dir, "out.docx", made.bytes);
    const text = await ieum.textView(join(dir, "out.docx"), "docx");
    for (const word of ["HNMR 수정 요청서", "298 K", "요청표 3판", "첫째 목록"]) expect(text).toContain(word);
  }, 180_000);

  it("DOCX without the bundled IeumOffice: the converter's own refusal, never a file", async () => {
    const t = kitWithRule();
    const dir = join(newDir(), "p");
    write(dir, "보고서.md", REPORT_MD);
    await expect(exportMaker((text, source, root, options) => t.manager.hangulConvert.exportBytes(text, source, root, options))("docx", REPORT_MD, join(dir, "보고서.md"), dir)).rejects.toThrow(/이음오피스/);
  });
});

describe("a rule step in a run (HC-18): the gateway converts, no engine turn, no card", () => {
  it("retries only a failed local PDF rule and registers the resulting document", async () => {
    let ready = false;
    const pdf = await resultPdf(null, png(), "fixture.png");
    const t = kitWithRule(() => ready ? { run: async args => {
      expect(readFileSync(args[1]!, "utf8")).toContain("HNMR 수정 요청서");
      writeFileSync(args[5]!, pdf.bytes);
      return { status: "ok" };
    } } : null);
    const { run, cwd } = await reportDone(t, "pdf");
    const ruled = step(t, run.id, 2);
    expect(ruled).toMatchObject({ state: "needs_check", outputs: [] });
    expect(ruled.problem).toContain("이음오피스");
    ready = true;
    await t.runs.retry(run.id, ruled.id); await t.settle();
    const finished = step(t, run.id, 2);
    expect(finished).toMatchObject({ state: "verified", attempt: 2, converted: { source: { path: "보고서.md" }, output: { path: "보고서.pdf" } } });
    expect(await pdfPages(readFileSync(join(cwd, "보고서.pdf")))).toBe(1);
    expect(readFileSync(join(cwd, "보고서.md"), "utf8")).toBe(REPORT_MD);
    expect(t.sent).toHaveLength(1);
  });

  it("HWPX: step 2 is done by Workbench — no request is sent for it; the HWPX is a document of the project with its source's revision; the journal names the tool", async () => {
    const t = kitWithRule();
    const { run, worker, cwd } = await reportDone(t, "hwpx");
    // Only step 1's request went to any conversation (the stand-in's log).
    expect(t.sent.map((entry) => entry.commandId)).toEqual([`wf.${run.id}.${run.steps[0]!.id}.1`]);
    expect(t.sent.every((entry) => entry.sessionId === worker)).toBe(true);
    const ruled = step(t, run.id, 2);
    expect(ruled.rule).toEqual({ form: "hwpx" });
    expect(ruled.state).toBe("verified");
    expect(ruled.commandId).toBeNull();
    expect(ruled.outputs).toHaveLength(1);
    const output = ruled.outputs[0]!;
    expect(output.path).toBe("보고서.hwpx");
    expect(output.sha256).toBe(sha(readFileSync(join(cwd, "보고서.hwpx"))));
    expect(output.artifactId).toBeTruthy();
    expect(output.revision).toBe(1);
    const document = t.manager.documents.get(output.artifactId!);
    expect(document.format).toBe("hwpx");
    const revision = t.manager.documents.revisions(output.artifactId!).at(-1)!;
    expect(revision.convertedFrom?.converter).toBe("kordoc");
    expect(ruled.converted).toMatchObject({ tool: "kordoc", source: { path: "보고서.md" }, output: { path: "보고서.hwpx", revision: 1 } });
    // The journal: which tool made it from which file, and that no engine was asked.
    const entry = t.runs.entries(run.workId).find((item) => item.title === "2단계 · HWPX로 바꿈")!;
    expect(entry.who).toBe("Workbench");
    expect(entry.kind).toBe("step_done");
    expect(entry.checked).toMatch(/kordoc [\d.]+를 써서 「보고서\.md」 → 「보고서\.hwpx」 1판/);
    expect(entry.checked).toContain("엔진에 요청하지 않았습니다");
    // No card: nothing waits for the person on step 2.
    expect(t.runs.waiting(run.workId).person.filter((item) => item.stepId === ruled.id)).toEqual([]);
    expect(t.runs.waiting(run.workId).check).toEqual([]);
    // And the file opens with the product's reader.
    const read = await readDocument(join(cwd, "보고서.hwpx"), importOptionsOf({}));
    expect(read.markdown).toContain("HNMR 수정 요청서");
  }, 120_000);

  it("a form nothing bundled makes (PPTX): needs checking with the plain line, never done; no 원본 확인 턴; 다시 실행 tries again; 건너뛰기 goes on", async () => {
    const t = kitWithRule();
    const { run } = await reportDone(t, "pptx");
    const ruled = step(t, run.id, 2);
    expect(ruled.state).toBe("needs_check");
    expect(ruled.problem).toContain(CANNOT_MAKE_LINE);
    expect(ruled.outputs).toEqual([]);
    expect(t.sent).toHaveLength(1);
    const view = t.runs.view(run.id);
    expect(view.current?.actions).toEqual(["skip", "retry"]);
    const failed = t.runs.entries(run.workId).find((item) => item.title === "2단계 · PPTX로 바꾸지 못함")!;
    expect(failed.kind).toBe("needs_check");
    expect(failed.checked).toContain(CANNOT_MAKE_LINE);
    await expect(t.runs.checkTurn(run.id, ruled.id)).rejects.toThrow(/규칙 단계/);
    // the card offers what can be done: no 원본 확인 턴 (nobody to ask), and 다시 실행 says nothing is sent
    const card = (await new CardService({ store: t.store.cards, runs: t.runs, team: (id) => t.store.bots.provisions.team(id), works: () => t.manager.view.works, scrub: (text) => text, publish: (event) => t.bus.publish(event), now: () => t.clock.now }).list()).cards.find((entry) => entry.kind === "needs_check")!;
    expect(card.choices.map((choice) => choice.id)).toEqual(["retry", "skip"]);
    expect(card.choices[0]!.effect).toContain("팀원에게 요청을 보내지 않습니다");
    await t.runs.retry(run.id, ruled.id);
    await t.settle();
    expect(step(t, run.id, 2)).toMatchObject({ state: "needs_check", attempt: 2 });
    expect(t.runs.entries(run.workId).some((item) => item.decision?.includes("2단계를 다시 실행하기로 함") && item.checked.includes("규칙 단계라 팀원에게 보내지 않고"))).toBe(true);
    await t.runs.skip(run.id, ruled.id);
    expect(step(t, run.id, 2).state).toBe("skipped");
    expect(t.sent).toHaveLength(1);
  }, 60_000);

  it("the converter's refusal (a cover-date template is not used; a source that changed after done) is needs_check with the reason", async () => {
    const t = kitWithRule();
    const started = await startedRun(t, RULE_PLAN("hwpx"));
    const worker = started.member("자료 점검");
    write(started.cwd, "보고서.md", REPORT_MD);
    await t.runs.done(worker, { summary: "썼습니다.", outputs: ["보고서.md"], handover: null });
    // The person (or anyone) edits the file after the member handed it in: that is another result.
    write(started.cwd, "보고서.md", `${REPORT_MD}\n덧붙인 줄\n`);
    await t.end(worker, t.sent.at(-1)!.commandId);
    await t.settle();
    // The turn end hashes the file again (0.5.7): the step is done with the NEW hash, so the rule converts what was checked.
    const ruled = step(t, started.run.id, 2);
    expect(ruled.state).toBe("verified");
    // Now change it after the turn end, and run the step again (rework through a retry is not possible on verified):
    write(started.cwd, "보고서.md", `${REPORT_MD}\n또 바뀐 줄\n`);
    const again = await resultRuleStep({ root: () => started.cwd, make: async () => { throw new Error("불리면 안 됩니다"); }, documents: t.manager.documents })(t.runs.run(started.run.id), ruled);
    expect(again).toMatchObject({ ok: false });
    expect(again.ok ? "" : again.line).toContain("넘겨받은 뒤에 바뀌었습니다");
  }, 120_000);

  it("made again: the same document gets a new revision while the file is still Workbench's; a file someone changed is never written over", async () => {
    const t = kitWithRule();
    const { run, cwd } = await reportDone(t, "hwpx");
    const ruled = step(t, run.id, 2);
    const hook = resultRuleStep({ root: () => cwd, make: exportMaker((text, source, root, options) => t.manager.hangulConvert.exportBytes(text, source, root, options)), documents: t.manager.documents });
    // The same source again (a rework would do this): same path, same bytes → the same revision (nothing new to record).
    const second = await hook(t.runs.run(run.id), ruled);
    expect(second.ok && second.outputs[0]!.path).toBe("보고서.hwpx");
    // The person changes the HWPX (opened it in its tab and saved): the next conversion goes to a new name.
    writeFileSync(join(cwd, "보고서.hwpx"), Buffer.concat([readFileSync(join(cwd, "보고서.hwpx")), Buffer.from("x")]));
    const third = await hook(t.runs.run(run.id), ruled);
    expect(third.ok && third.outputs[0]!.path).toBe("보고서 (1).hwpx");
    expect(readdirSync(cwd).filter((name) => name.endsWith(".hwpx")).sort()).toEqual(["보고서 (1).hwpx", "보고서.hwpx"]);
  }, 180_000);

  it("no Markdown to convert: needs checking with a line naming the step, nothing sent", async () => {
    const t = kitWithRule();
    const started = await startedRun(t, RULE_PLAN("hwpx"));
    const worker = started.member("자료 점검");
    write(started.cwd, "표.csv", "a,b\n");
    await t.runs.done(worker, { summary: "표만 만들었습니다.", outputs: ["표.csv"], handover: null });
    await t.end(worker, t.sent.at(-1)!.commandId);
    await t.settle();
    const ruled = step(t, started.run.id, 2);
    expect(ruled.state).toBe("needs_check");
    expect(ruled.problem).toContain("Markdown(.md) 파일이 없어");
    expect(t.sent).toHaveLength(1);
  }, 60_000);
});
