import { describe, expect, it } from "vitest";
import {
  BASIS_LABEL, CARD_PLACES, HAND_OVER_JUDGEMENT, OPENED_HOW_LABEL, RESULT_FACT_KINDS, RESULT_FACT_LABEL,
  type HandOverMark, type OpenedFact, type StepConverted, type StepOutput, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";
import { journalText, type JournalFact } from "./journal-text.ts";
import { readEntry } from "./ledger-read.ts";
import { checkBasis, readBasis, basisInstruction } from "./result-basis.ts";
import { factsOf, handOverCard, handOverCardText, runResults, type FactsDeps } from "./result-facts.ts";

// C2 · HC-05 · A2 by rule: the four facts beside a result, generated over every state they can be in; the hand-over card;
// the basis shape by 쓰임. No model, no clock of today (fixed times only).

const AT = 1_764_740_000_000;
const step = (over: Partial<WorkflowStep>): WorkflowStep => ({
  id: "s1", runId: "r", seq: 1, memberId: "m", kind: "work", instruction: "쓰기", handsOver: [], state: "verified", attempt: 1, commandId: null, sessionId: null,
  waiting: null, outputs: [], summary: null, verdict: null, startedAt: AT, endedAt: AT + 60_000, role: "작성", ...over,
});
const run = (steps: WorkflowStep[], over: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id: "r", workId: "w", teamId: "t", proposalId: null, title: "보고서", goal: "보고서", doneCriteria: [], state: "running", steps, createdAt: AT, updatedAt: AT, endedAt: null, ...over,
});
const output = (over: Partial<StepOutput> = {}): StepOutput => ({ path: "결과/보고서.md", artifactId: "doc", sha256: "a".repeat(64), handover: false, revision: 2, ...over });
const converted: StepConverted = { source: { path: "결과/보고서.md", artifactId: "doc", revision: 2, sha256: "a".repeat(64) }, output: { path: "결과/보고서.hwpx", artifactId: "hx", revision: 1, sha256: "b".repeat(64) }, tool: "kordoc", version: "4.18.13", warnings: [], at: AT };
const deps = (opened: OpenedFact[] = [], marks: HandOverMark[] = []): FactsDeps => ({
  opened: (artifactId, revision) => opened.find((entry) => entry.artifactId === artifactId && entry.revision === revision) ?? null,
  openings: (artifactId) => opened.filter((entry) => entry.artifactId === artifactId),
  handed: (_run, path, revision) => marks.find((mark) => mark.path === path && mark.revision === revision) ?? null,
  documentAt: (_workId, path) => (path === "결과/보고서.hwpx" ? { artifactId: "hx", name: "보고서.hwpx", revision: 1 } : null),
});

/** Every situation a result's facts can be in (generated: member / converted × claimed × file × review × opened). */
function situations() {
  const cases: { name: string; run: WorkflowRun; step: WorkflowStep; output: StepOutput; deps: FactsDeps }[] = [];
  const claims: Partial<WorkflowStep>[] = [{ declared: { kind: "done", at: AT, requestId: "q" } }, { declared: null, state: "running" }, { declared: null, by: "person" }];
  const files = [output(), output({ sha256: null })];
  const reviews: (WorkflowStep | null)[] = [
    null,
    step({ id: "s2", seq: 2, kind: "review", role: "검토", state: "verified", verdict: "passed", declared: { kind: "verdict", at: AT, requestId: "v", verdict: "passed" } }),
    step({ id: "s2", seq: 2, kind: "review", role: "검토", state: "pending", verdict: null }),
    step({ id: "s2", seq: 2, kind: "verify", role: "검토", state: "turn_done", verdict: null, declared: { kind: "verdict", at: AT, requestId: "v", verdict: "rework" } }),
  ];
  const openings: OpenedFact[][] = [[], ...CARD_PLACES.flatMap((place) => (["tab", "copy"] as const).map((how) => [{ artifactId: "doc", revision: 2, at: AT + 1, place, how }])), [{ artifactId: "doc", revision: 1, at: AT, place: "pc", how: "tab" }]];
  for (const claim of claims) for (const file of [...files, output({ artifactId: null, revision: null })]) for (const review of reviews) for (const opened of openings) {
    const work = step({ ...claim, outputs: [file] });
    cases.push({ name: `member ${claim.declared ? "done" : "not"} ${file.sha256 ? "file" : "nofile"} ${review?.state ?? "noreview"} ${opened.length}`, run: run([work, ...(review ? [review] : [])]), step: work, output: file, deps: deps(opened) });
    // The same around a file Workbench made from it (a rule step after the work step).
    const rule = step({ id: "s3", seq: 3, rule: { form: "hwpx" }, converted, outputs: [output({ path: "결과/보고서.hwpx", artifactId: "hx", revision: 1, sha256: file.sha256 })] });
    const ruleOpened = opened.map((entry) => ({ ...entry, artifactId: "hx", revision: entry.revision === 2 ? 1 : 0 }));
    cases.push({ name: `converted ${file.sha256 ? "file" : "nofile"} ${review?.state ?? "noreview"} ${opened.length}`, run: run([work, ...(review ? [review] : []), rule]), step: rule, output: rule.outputs[0]!, deps: deps(ruleOpened) });
  }
  return cases;
}

describe("HC-05 (generated): what an AI / the gateway did and what I opened never share words or a mark", () => {
  const cases = situations();
  it(`over ${cases.length} generated situations: four facts in order, the opened fact never says 확인, the others never say 열어 / 내가`, () => {
    expect(cases.length).toBeGreaterThan(200);
    for (const entry of cases) {
      const facts = factsOf(entry.run, entry.step, entry.output, entry.deps);
      expect(facts.map((fact) => fact.kind)).toEqual([...RESULT_FACT_KINDS]);
      const opened = facts.find((fact) => fact.kind === "opened")!;
      expect(`${RESULT_FACT_LABEL.opened} ${opened.line}`, entry.name).not.toMatch(/확인/);
      for (const fact of facts.filter((other) => other.kind !== "opened")) {
        expect(`${RESULT_FACT_LABEL[fact.kind]} ${fact.line}`, entry.name).not.toMatch(/열어|내가|엶/);
      }
      // Never merged: no two facts read the same.
      expect(new Set(facts.map((fact) => `${RESULT_FACT_LABEL[fact.kind]} ${fact.line}`)).size).toBe(4);
      // 열어 봄 is "yes" only when THAT revision was opened.
      if (opened.state === "yes") expect(entry.deps.opened(entry.output.artifactId!, entry.output.revision!)).not.toBeNull();
    }
  });

  it("the four labels: distinct words; only 「내가 열어 봄」 is the person's; no label is 「확인함」 for the person", () => {
    expect(RESULT_FACT_LABEL).toEqual({ claimed: "팀원이 끝났다고 함", file: "Workbench가 파일을 확인함", review: "검토 단계가 봄", opened: "내가 열어 봄" });
    expect(Object.values(RESULT_FACT_LABEL).filter((label) => /내가|열어/.test(label))).toEqual(["내가 열어 봄"]);
    expect(Object.values(OPENED_HOW_LABEL).join(" ")).not.toMatch(/확인/);
  });

  it("every journal sentence (all facts generated): a line written for an AI or the gateway never says 열어 봄; the person's mark never says 확인", () => {
    const facts: JournalFact[] = [
      { kind: "done", role: "작성", seq: 1, outputs: [{ path: "보고서.md", sha256: "a", problem: null }], summary: "썼습니다", reviewer: "검토", nextRole: null, last: false, basis: "근거: 확인 1 · 해석 0 · 아직 모름 1" },
      { kind: "verdict", role: "검토", seq: 2, reviewedRole: "작성", verdict: "passed", note: null, met: [{ n: 1, evidence: ["보고서.md"] }], unmet: [], nextRole: null, attempt: 1, last: true },
      { kind: "converted", role: "작성", seq: 3, form: "hwpx", ok: true, line: null, tool: "kordoc 4.18.13", made: [{ from: "보고서.md", fromRevision: 2, to: "보고서.hwpx", toRevision: 1, warnings: 0 }] },
      { kind: "converted", role: "작성", seq: 3, form: "pdf", ok: false, line: "이 꼴은 Workbench가 만들지 못합니다", tool: null, made: [] },
      { kind: "handed", seq: 3, role: "작성", name: "보고서.hwpx", revision: 1 },
    ];
    for (const fact of facts) {
      const text = journalText(fact);
      const all = [text.title, text.checked, text.judgement, text.decision, text.next].filter(Boolean).join(" ");
      if (fact.kind === "handed") { expect(all).not.toMatch(/확인/); expect(text.who).toBe("사람"); }
      else expect(all).not.toMatch(/열어 봄|내가 열/);
    }
    // The converted line says nobody looked at the content.
    expect(journalText(facts[2]!).checked).toContain("누가 내용을 본 것은 아닙니다");
    // The ledger reads the new entries without counting them as cards (the mark is counted through its own source).
    expect(readEntry(journalText(facts[2]!))).toEqual({ e: "other" });
    expect(readEntry(journalText(facts[3]!))).toEqual({ e: "raise", card: "needs_check", target: null });
    expect(readEntry(journalText(facts[4]!))).toEqual({ e: "other" });
  });

  it("the hand-over card and its messenger text keep the four facts apart; the opened fact is never 확인 there either", () => {
    for (const entry of situations().slice(0, 80)) {
      const facts = factsOf(entry.run, entry.step, entry.output, entry.deps);
      const base = { stepId: entry.step.id, seq: entry.step.seq, role: "작성", path: entry.output.path!, name: "보고서", artifactId: entry.output.artifactId, revision: entry.output.revision ?? null, sha256: entry.output.sha256, converted: null, facts, final: true };
      const card = handOverCard(base, null);
      const text = handOverCardText(card);
      const openedPart = text.split(`${RESULT_FACT_LABEL.opened}:`)[1]!.split(/[/\n]/)[0]!;
      expect(openedPart).not.toMatch(/확인/);
      expect(card.judgement).toBe(HAND_OVER_JUDGEMENT);
      for (const part of [card.done, card.stopped, card.effect, card.kept]) expect(part.length).toBeGreaterThan(5);
    }
  });
});

describe("a result the person put in themselves (53a × 53c)", () => {
  it("is nobody's claim: the first fact says whose it is, and does not apply as a member's word", () => {
    const mine = step({ declared: null, by: "person" });
    const [claimed] = factsOf(run([mine]), mine, output(), deps());
    expect(claimed).toMatchObject({ kind: "claimed", state: "none" });
    expect(claimed!.line).toContain("사람이 직접 넣은 결과");
  });
});

describe("results of a run (C2)", () => {
  it("final results get the hand-over card only when the run's 쓰임 is 남에게 넘김; the card is bound to the facts it showed", () => {
    const work = step({ outputs: [output()], declared: { kind: "done", at: AT, requestId: "q" } });
    const rule = step({ id: "s3", seq: 2, rule: { form: "hwpx" }, converted, outputs: [output({ path: "결과/보고서.hwpx", artifactId: "hx", revision: 1, sha256: "b".repeat(64) })] });
    const handed = runResults(run([work, rule], { use: "handed", doneCriteria: [{ id: "c1", text: "한글 파일이 열린다", state: "open", evidence: [], checkedBy: null, opens: "결과/보고서.hwpx" }] }), deps());
    expect(handed.results.map((result) => [result.name, result.final, Boolean(result.handOver)])).toEqual([["보고서.md", false, false], ["보고서.hwpx", true, true]]);
    expect(handed.criteria[0]!.opens).toEqual({ path: "결과/보고서.hwpx", name: "보고서.hwpx", artifactId: "hx", revision: 1 });
    const before = handed.results[1]!.handOver!.revision;
    const opened = runResults(run([work, rule], { use: "handed" }), deps([{ artifactId: "hx", revision: 1, at: AT, place: "pc", how: "tab" }]));
    expect(opened.results[1]!.handOver!.revision).not.toBe(before);
    for (const use of ["once", "repeated", undefined] as const) expect(runResults(run([work, rule], { use }), deps()).results.every((result) => result.handOver === null)).toBe(true);
    // A converted file's claim is Workbench's, not a member's; its review fact says the review looked at the Markdown.
    const reviewed = runResults(run([work, step({ id: "rv", seq: 2, kind: "review", role: "검토", verdict: "passed", declared: { kind: "verdict", at: AT, requestId: "v", verdict: "passed" } }), { ...rule, seq: 3 }]), deps());
    const hwpx = reviewed.results.find((result) => result.name === "보고서.hwpx")!;
    expect(hwpx.facts[0]).toMatchObject({ state: "none" });
    expect(hwpx.facts[0]!.line).toContain("Workbench가 바꾼 파일");
    expect(hwpx.facts[2]!.line).toBe("검토 단계(「검토」)가 본 것은 원본 Markdown입니다. 이 파일은 보지 않았습니다.");
    expect(hwpx.facts[3]).toMatchObject({ state: "no", line: "아직 없음" });
  });
});

describe("근거는 쓰임만큼 (A2 by Z4)", () => {
  const FULL = [
    "# 인계", "", "## 근거",
    "- 기록에서 확인: 온도는 298 K로 정했다 — 읽은 것: 업체 회신.pdf 2판, 요청표.md",
    "- 해석: 용매를 바꿔도 비용은 같다 — 읽은 것: 견적서.md",
    "- 아직 모름: 첨부 PDF의 서명이 유효한지",
    "", "## 다음",
    "- 기록에서 확인: 이 줄은 근거 절 밖이라 세지 않는다",
  ].join("\n");

  it("reads the section per claim (with what was read) and the counts line", () => {
    const read = readBasis(FULL);
    expect(read.claims).toEqual([
      { kind: "record", text: "온도는 298 K로 정했다", read: ["업체 회신.pdf 2판", "요청표.md"] },
      { kind: "interpretation", text: "용매를 바꿔도 비용은 같다", read: ["견적서.md"] },
      { kind: "unknown", text: "첨부 PDF의 서명이 유효한지", read: [] },
    ]);
    expect(readBasis("요약\n근거: 확인 3 · 해석 2 · 아직 모름 1\n").counts).toEqual({ record: 3, interpretation: 2, unknown: 1 });
  });

  it("되풀이 · 넘김: the fixed shape is required; 기록에서 확인 needs what was read; once: only the counts line; no 쓰임: not asked", () => {
    for (const use of ["repeated", "handed"] as const) {
      expect(checkBasis(FULL, use)).toMatchObject({ ok: true, basis: { shape: "full", counts: { record: 1, interpretation: 1, unknown: 1 } } });
      const missing = checkBasis("# 인계\n근거: 확인 3 · 해석 2 · 아직 모름 1\n", use);
      expect(missing).toMatchObject({ ok: false });
      expect(missing!.ok ? "" : missing!.line).toContain("「## 근거」 절이 없습니다");
      const unread = checkBasis("## 근거\n- 기록에서 확인: 온도는 298 K\n", use);
      expect(unread!.ok ? "" : unread!.line).toContain("읽은 것(문서와 판, 파일)이 있어야 합니다");
    }
    expect(checkBasis("근거: 확인 3 · 해석 2 · 아직 모름 1", "once")).toMatchObject({ ok: true, basis: { shape: "counts", counts: { record: 3, interpretation: 2, unknown: 1 } } });
    // Once: a missing counts line is not refused (Z4 asks the least) and records nothing.
    expect(checkBasis("근거 없이 끝", "once")).toBeNull();
    expect(checkBasis("근거 없이 끝", "once", ["첨부 PDF의 서명이 유효한지"])).toMatchObject({ ok: false });
    expect(checkBasis("아무거나", undefined)).toBeNull();
    expect(checkBasis("아무거나", null)).toBeNull();
    expect(basisInstruction(undefined)).toEqual([]);
    expect(basisInstruction("once").join("\n")).toContain("근거: 확인 N · 해석 N · 아직 모름 N");
    expect(basisInstruction("handed").join("\n")).toContain(BASIS_LABEL.unknown);
  });

  it("an 아직 모름 received can never be dropped, reworded or turned into 문제없음 downstream", () => {
    const upstream = ["첨부 PDF의 서명이 유효한지"];
    const carried = "## 근거\n- 아직 모름: 첨부 PDF의 서명이 유효한지\n- 기록에서 확인: 요청서를 썼다 — 읽은 것: 요청서.md 1판\n";
    expect(checkBasis(carried, "handed", upstream)).toMatchObject({ ok: true });
    const resolved = "## 근거\n- 기록에서 확인: 첨부 PDF의 서명이 유효한지 — 읽은 것: 서명 확인서.pdf 1판\n";
    expect(checkBasis(resolved, "handed", upstream)).toMatchObject({ ok: true });
    const dropped = checkBasis("## 근거\n- 기록에서 확인: 요청서를 썼다 — 읽은 것: 요청서.md\n", "handed", upstream);
    expect(dropped!.ok ? "" : dropped!.line).toContain("빠졌습니다");
    const reworded = checkBasis("## 근거\n- 해석: 첨부 PDF의 서명은 문제없음\n", "handed", upstream);
    expect(reworded!.ok ? "" : reworded!.line).toMatch(/빠졌습니다/);
    expect(reworded!.ok ? "" : reworded!.line).toMatch(/문제없다고 적을 수 없습니다/);
    const asInterpretation = checkBasis("## 근거\n- 해석: 첨부 PDF의 서명이 유효한지 — 읽은 것: 메일\n", "handed", upstream);
    expect(asInterpretation!.ok ? "" : asInterpretation!.line).toContain("해석으로 바꾸지 말고");
    // Once: the counts line must still carry the unknowns it received.
    expect(checkBasis("근거: 확인 1 · 해석 0 · 아직 모름 0", "once", upstream)).toMatchObject({ ok: false });
    expect(checkBasis("근거: 확인 1 · 해석 0 · 아직 모름 1", "once", upstream)).toMatchObject({ ok: true });
  });
});

describe("the creator is told (rule 9: each rule says what it prevents)", async () => {
  const { CREATOR_RESULT_PART, CREATOR_RESULT_VERSION, creatorBrief } = await import("./creator.ts");
  it("five rules, each ending with 막으려는 것; part of every team creator's brief, not the expert's", () => {
    const rules = CREATOR_RESULT_PART.split("\n").slice(1);
    expect(CREATOR_RESULT_VERSION).toBe(1);
    expect(rules.map((rule) => rule.slice(0, 3))).toEqual(["R1.", "R2.", "R3.", "R4.", "R5."]);
    for (const rule of rules) expect(rule).toMatch(/\(막으려는 것: [^)]+\)$/);
    expect(CREATOR_RESULT_PART).toContain("\"kind\": \"converter\", \"name\": \"hwpx\"");
    expect(creatorBrief("team")).toContain(CREATOR_RESULT_PART);
    expect(creatorBrief("expert")).not.toContain(CREATOR_RESULT_PART);
  });
});

describe("which results are final", async () => {
  const { finalStepsOf } = await import("./result-facts.ts");
  it("the last member's step; or, when the run ends with rule steps, every rule step after it (HWPX and DOCX both leave)", () => {
    const made = (id: string, seq: number, rule = false) => step({ id, seq, outputs: [output({ path: `${id}.x` })], ...(rule ? { rule: { form: "hwpx" as const } } : {}) });
    expect([...finalStepsOf(run([made("a", 1), made("b", 2)]))]).toEqual(["b"]);
    expect([...finalStepsOf(run([made("a", 1), made("h", 2, true), made("d", 3, true)]))]).toEqual(["h", "d"]);
    expect([...finalStepsOf(run([made("h", 1, true), made("a", 2)]))]).toEqual(["a"]);
    expect([...finalStepsOf(run([]))]).toEqual([]);
  });
});
