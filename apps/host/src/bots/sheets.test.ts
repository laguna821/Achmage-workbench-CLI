import { describe, expect, it } from "vitest";
import {
  NO_RECORD, WEEKLY_INNER_DEFAULT, WEEKLY_QUESTIONS_DEFAULT, WEEKLY_TEMPLATE_DEFAULT,
  type JournalEntry, type LedgerItem, type PersonCard, type PersonLedger, type ProposalRevision, type RunResults, type Sheet, type Talk, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";
import { handoverSheet, keptWeeklyNote, showcaseSheet, weeklySheet, type RunRecords, type WeeklyRecords } from "./sheet-build.ts";
import { inert, parseTemplate, sheetInertQuote, unInert } from "./sheet-text.ts";

// 0.5.8 55c: the three pages by rule on GENERATED records. Every line of a page is either one of the page's own fixed
// lines or carries sources, and every source id names a record the generator made (the side map is checked against the
// records, not against the page). Times are fixed numbers; nothing here reads today's date.

const T0 = new Date(2030, 0, 7, 9, 0, 0, 0).getTime(); // a fixed local moment
const H = 3_600_000, D = 24 * H;

type Gen = { records: RunRecords; ids: Set<string> };

const WEIRD = "[[원본 노트]] #태그 ![[그림.png]] <b>굵게</b> https://example.org %%숨김%%";

function makeRun(n: number, variant: number): Gen {
  const ids = new Set<string>();
  const runId = `run-${n}`, proposalId = `prop-${n}`, hash = `hash-${n}`;
  ids.add(runId);
  const states: WorkflowStep["state"][] = ["verified", "skipped", "running", "pending", "waiting_external", "taken_over", "needs_check", "failed"];
  const steps: WorkflowStep[] = Array.from({ length: 2 + (variant % 4) }, (_, index) => {
    const id = `${runId}-s${index + 1}`;
    ids.add(id);
    const state = states[(variant + index) % states.length]!;
    return {
      id, runId, seq: index + 1, memberId: `m${index}`, kind: index === 2 ? "review" : "work", instruction: "할 일", handsOver: [], state, attempt: 1, commandId: null, sessionId: null,
      waiting: state === "waiting_external" ? { kind: "external", for: "학과 회신", until: null, signal: null, since: T0 } : null,
      outputs: [], summary: null, verdict: null, startedAt: T0, endedAt: state === "verified" || state === "skipped" ? T0 + (index + 1) * H : null,
      role: variant % 5 === 0 ? `역할 ${WEIRD}` : `역할${index + 1}`,
      ...(variant % 3 === 0 ? { basis: { shape: "full" as const, counts: { record: 1, interpretation: 0, unknown: 1 }, claims: [{ kind: "record" as const, text: "읽음", read: ["a.md"] }, { kind: "unknown" as const, text: `수율 근거 ${WEIRD}`, read: [] }] } } : {}),
      ...(variant % 4 === 1 ? { hands: [{ kind: "took_over" as const, at: T0 + 2 * H, place: "telegram" as const, why: "직접 쓰는 편이 빠름", attempt: 2 }] } : {}),
    } as WorkflowStep;
  });
  const runStates: WorkflowRun["state"][] = ["running", "done", "waiting_person", "cancelled", "needs_check", "failed"];
  const state = runStates[variant % runStates.length]!;
  const ended = state === "done" || state === "cancelled" || state === "failed";
  const run: WorkflowRun = {
    id: runId, workId: `work-${n}`, teamId: `team-${n}`, proposalId: variant % 7 === 6 ? null : proposalId, title: variant % 5 === 0 ? `일감 ${WEIRD}` : `일감 ${n}`, goal: "목표",
    doneCriteria: [], state, steps, createdAt: T0 + n * H, updatedAt: T0 + n * H + 5 * H, endedAt: ended ? T0 + 2 * D + n * H : null, revisionHash: hash,
    endedBy: state === "done" ? (variant % 2 ? "person" : "rule") : null, ...(variant % 6 === 2 ? { paused: { at: T0 + 3 * H, place: "pc" as const } } : {}),
  };
  const journal: JournalEntry[] = [];
  const entry = (kind: JournalEntry["kind"], title: string, at: number, stepId: string | null, decision: string | null = null): JournalEntry => {
    const made: JournalEntry = { id: `${runId}-j${journal.length + 1}`, workId: run.workId, runId, stepId, kind, actor: null, who: "사람", title, checked: "확인 줄", judgement: null, decision, next: null, evidence: [], at };
    journal.push(made); ids.add(made.id); return made;
  };
  for (const step of steps) {
    if (step.state === "verified") entry("verified", `${step.seq}단계 · 확인됨`, step.endedAt!, step.id);
    if (step.state === "skipped") entry("decided", `${step.seq}단계 · 사람의 결정`, step.endedAt!, step.id, "건너뛰기로 함");
    if (step.state === "failed") entry("failed", `${step.seq}단계 · 실패`, T0 + 4 * H, step.id);
    if (step.state === "needs_check") entry("needs_check", `${step.seq}단계 · 결과 확인 필요`, T0 + 4 * H, step.id);
  }
  const decidedAt = T0 + 6 * H;
  if (variant % 2 === 0) entry("decided", "1단계 · 사람의 선택", decidedAt, steps[0]!.id, "이번만 허용(사람이 고름)");
  if (ended) entry("ended", "일감 끝남", run.endedAt!, null);
  const today = variant % 3 === 0 ? ["자료를 찾는다", "표를 만든다", `메일을 쓴다 ${WEIRD}`] : variant % 3 === 1 ? "unknown" as const : undefined;
  const revision = run.proposalId ? {
    hash, at: T0, by: { kind: "person" }, kind: "team_in_project", targetWorkId: run.workId, title: run.title, why: "", understanding: [], goal: "목표", doneCriteria: [], properties: {},
    roles: [], steps: [], grant: {} as ProposalRevision["grant"], readiness: [],
    openQuestions: [{ id: "q1", text: `어느 학과로? ${WEIRD}`, answer: "국문과", answeredBy: "person" }, { id: "q2", text: "마감은?", recommended: "금요일" }],
    ...(today !== undefined ? { today } : {}), ...(variant % 2 ? { removed: [{ what: "메일 다시 쓰기", how: "removed" as const, why: "규칙으로 합침" }] } : {}),
  } as unknown as ProposalRevision : null;
  const items: LedgerItem[] = [
    { unit: "decided_card", kind: "plan_approval", label: "작전지도 승인", at: T0 + H, place: "pc", stepSeq: null, waitedMs: 60_000 },
    { unit: "answered_question", kind: "plan", label: "작전지도의 정할 것에 답함", at: T0, place: "pc", stepSeq: null, waitedMs: null },
    { unit: "passed", kind: "allowed_in_scope", label: "허락 범위 안이라 묻지 않음", at: T0 + 2 * H, place: null, stepSeq: null, waitedMs: null },
    ...(variant % 2 === 0 ? [{ unit: "decided_card" as const, kind: "hold", label: "1단계 허락 범위 밖 요청 「make deploy」 → 이번만 허용", at: decidedAt, place: "slack" as const, stepSeq: 1, waitedMs: 1000 }] : []),
    ...(variant % 4 === 1 ? [{ unit: "took_over" as const, kind: "took_over", label: "1단계를 넘겨받아 직접 함", at: T0 + 2 * H, place: "telegram" as const, stepSeq: 1, waitedMs: null }] : []),
  ];
  items.forEach((_, index) => ids.add(`${runId}:${index}`));
  ids.add(`${runId}:line`);
  const ledger: PersonLedger | null = variant % 8 === 7 ? null : {
    version: 1, runId, workId: run.workId, title: run.title, state, ended, endedAt: run.endedAt, counts: { answered_question: 1, decided_card: 1, edited: 0, took_over: 0, chose: 0, passed: 1, system_first: 0 },
    steps: items.filter((item) => item.unit !== "passed").length, stepsAtLeast: false, outsideUnknown: variant % 2 === 0, waitedMs: 0,
    outside: { state: "none", line: null, at: null, place: null }, baseline: { today: today === undefined ? undefined : today === "unknown" ? null : today.length, plan: 1, unmarked: 0, noTeam: false },
    items, line: `지금 내가 하던 것 3가지 → 계획은 1가지 → 이번에 실제로 한 것 ${items.length - 1}가지`, unknown: variant % 3 === 2 ? ["작전지도를 언제 어디서 승인했는지 기록이 없습니다."] : [],
  };
  const results: RunResults | null = variant % 2 ? {
    runId, use: "handed", criteria: [], basis: [],
    results: [{ stepId: steps[0]!.id, seq: 1, role: "작성", path: `결과/요청서-${n}.md`, name: `요청서-${n}.md`, artifactId: `art-${n}`, revision: 2, sha256: "x", converted: null, final: true, handOver: null,
      facts: [{ kind: "claimed", state: "yes", at: T0, line: "" }, { kind: "file", state: variant % 4 === 3 ? "no" : "yes", at: T0, line: "" }, { kind: "review", state: "none", at: null, line: "" }, { kind: "opened", state: variant % 4 === 1 ? "yes" : "no", at: null, line: "" }] }],
  } : null;
  const cards: PersonCard[] = variant % 3 === 1 ? [{ id: `card-${n}`, kind: "hold", headline: `「make deploy」을 허락할지 ${WEIRD}`, subject: { workId: run.workId, work: "w", runId }, revision: "r", judgement: "", prevents: "", done: "", stopped: "", kept: "", basis: { request: null, places: [], rule: null, documents: [], counts: [], lines: [] }, choices: [], systemInitiated: false, createdAt: T0 } as PersonCard] : [];
  cards.forEach((card) => ids.add(card.id));
  return { records: { run, workTitle: `프로젝트 ${n}`, journal, revision, revisionNumber: revision ? 2 : null, proposalId: run.proposalId, ledger, results, cards }, ids };
}

/** Every source id must name a generated record (or a part of one: plan / question / result / basis / hand). */
function sourceKnown(id: string, kind: string, gens: Gen[]): boolean {
  if (gens.some((gen) => gen.ids.has(id))) return true;
  for (const { records } of gens) {
    const { run } = records;
    if ((kind === "plan" || kind === "question") && id.startsWith(`${records.proposalId ?? run.id}:${records.revision?.hash ?? "-"}:`)) {
      const part = id.split(":").slice(2).join(":");
      if (kind === "question") return records.revision?.openQuestions.some((question) => question.id === part) ?? false;
      if (/^today(:\d+)?$/.test(part)) { const i = Number(part.split(":")[1] ?? 0); return records.revision?.today !== undefined && (records.revision.today === "unknown" || i < records.revision.today.length); }
      if (/^removed:\d+$/.test(part)) return Number(part.split(":")[1]) < (records.revision?.removed?.length ?? 0);
      return ["plan_approval", "plan", "today"].includes(part);
    }
    if (kind === "result" && records.results?.results.some((result) => id === `${run.id}:${result.path}:${result.revision ?? "-"}`)) return true;
    if (kind === "basis") { const step = run.steps.find((entry) => id.startsWith(`${entry.id}:basis:`)); if (step && Number(id.split(":").at(-1)) < (step.basis?.claims.length ?? 0)) return true; }
    if (kind === "hand") { const step = run.steps.find((entry) => id.startsWith(`${entry.id}:hand:`)); if (step && Number(id.split(":").at(-1)) < (step.hands?.length ?? 0)) return true; }
  }
  return false;
}

const FIXED = [/^#{1,3} /, /^> /, /^- 기록에 없음/, /^- 없음$/, /기준 · 이 프로젝트에는 아직 일감이 없습니다/, /^사람의 장부: 기록에 없음$/, /^이번 주에 시스템이 먼저 꺼낸 말은 0개/, /^아래 칸은 비워 두었습니다/, /^원하는 질문에만 내 말로 답합니다/];

function checkMap(sheet: Sheet, gens: Gen[]) {
  const lines = sheet.markdown.split("\n");
  const mapped = new Map(sheet.lines.map((line) => [line.line, line]));
  lines.forEach((text, index) => {
    if (!text.trim()) return;
    const entry = mapped.get(index + 1);
    expect(entry, `line ${index + 1} not in the side map: ${text}`).toBeTruthy();
    expect(entry!.text).toBe(text);
    if (entry!.fixed) { expect(FIXED.some((pattern) => pattern.test(text)), `fixed line not one of the page's own: ${text}`).toBe(true); return; }
    expect(entry!.sources.length, `no source: ${text}`).toBeGreaterThan(0);
    for (const source of entry!.sources) expect(sourceKnown(source.id, source.kind, gens), `unknown source ${source.kind} ${source.id} on: ${text}`).toBe(true);
  });
}

/** No tag, link, embed or HTML created by record text. */
function checkInert(markdown: string) {
  for (const line of markdown.split("\n")) {
    if (/^#{1,6} /.test(line)) continue;
    expect(line, "wiki link / embed").not.toMatch(/(^|[^\\])\[\[/);
    expect(line, "tag").not.toMatch(/(^|[\s(])#[^\s#\\]/);
    expect(line, "html").not.toMatch(/(^|[^\\])<[a-zA-Z/]/);
    expect(line, "bare link").not.toMatch(/https?:\/\//);
    expect(line, "comment").not.toMatch(/(^|[^\\])%%/);
  }
}

const NO_SCORE = /%|퍼센트|절약|아낀|아꼈|saved|점수|순위/;

const GENS = Array.from({ length: 48 }, (_, variant) => makeRun(variant, variant));

describe("넘겨주는 글 (B6) by rule", () => {
  it.each(GENS.map((gen, index) => [index, gen] as const))("case %i: every line traced, three parts and 이어서 하려면, inert", (_index, gen) => {
    const sheet = handoverSheet({ scope: { kind: "run", workId: gen.records.run.workId, runId: gen.records.run.id }, workTitle: gen.records.workTitle, runs: [gen.records], now: T0 + 10 * D });
    checkMap(sheet, [gen]);
    checkInert(sheet.markdown);
    const headings = sheet.markdown.split("\n").filter((line) => line.startsWith("## "));
    expect(headings).toEqual(["## 끝난 것", "## 정한 것", "## 아직 안 정한 것", "## 이어서 하려면"]);
    // conclusion first: the line after the title is about the run's state.
    expect(sheet.markdown.split("\n")[2]).toMatch(/^\d\d-\d\d \d\d:\d\d 기준, 일감 「.*」은 .*(니다)\. 단계 \d+개 중 \d+개가 끝났고/);
    expect(sheet.markdown).not.toMatch(/run-\d|hash-|prop-|card-\d|art-\d/); // no ids or hashes
    // each open card is under 아직 안 정한 것 and is where to press first
    for (const card of gen.records.cards) expect(sheet.lines.some((line) => line.sources.some((source) => source.id === card.id) && line.text.includes("먼저 「지금」"))).toBe(true);
    // results: four facts in one line
    for (const result of gen.records.results?.results ?? []) expect(sheet.markdown).toMatch(new RegExp(`${result.name.replace(".", "\\.")}」 2판 \\(프로젝트 폴더\\) — 팀원이 끝났다고 함: .* · Workbench가 파일을 확인함: .* · 검토 단계가 봄: .* · 내가 열어 봄: `));
  });

  it("empty parts say 기록에 없음 (a project with no run)", () => {
    const sheet = handoverSheet({ scope: { kind: "work", workId: "w" }, workTitle: "빈 프로젝트", runs: [], now: T0 });
    expect(sheet.markdown.match(new RegExp(`- ${NO_RECORD}`, "g"))?.length).toBe(4);
    checkMap(sheet, []);
  });

  it("a project page names each run on its lines", () => {
    const gens = GENS.slice(0, 4);
    const sheet = handoverSheet({ scope: { kind: "work", workId: "w" }, workTitle: "프로젝트", runs: gens.map((gen) => gen.records), now: T0 });
    checkMap(sheet, gens);
    expect(sheet.markdown).toContain("「일감 1」 · ");
  });
});

describe("보여 줄 한 장 (E4) by rule", () => {
  it.each(GENS.map((gen, index) => [index, gen] as const))("case %i: four parts, numbers only from the ledger, 모름 stays 모름", (_index, gen) => {
    const sheet = showcaseSheet({ scope: { kind: "run", workId: gen.records.run.workId, runId: gen.records.run.id }, runs: [gen.records], now: T0 });
    checkMap(sheet, [gen]);
    checkInert(sheet.markdown);
    expect(sheet.markdown.split("\n").filter((line) => line.startsWith("## "))).toEqual(["## 전에 내가 하던 단계", "## 지금 내가 하는 단계", "## 내가 여전히 판단하는 곳", "## 남은 문제"]);
    expect(sheet.markdown.replace(/\\%/g, "")).not.toMatch(NO_SCORE);
    const today = gen.records.revision?.today;
    const before = sheet.markdown.split("## 전에 내가 하던 단계")[1]!.split("## ")[0]!;
    if (today === "unknown") expect(before).toContain("- 모름");
    else if (Array.isArray(today)) today.forEach((line, index) => expect(before).toContain(`${index + 1}. ${inert(line, 200)}`));
    else expect(before).toContain(`- ${NO_RECORD}`);
    // the conclusion is the ledger's own line, verbatim
    if (gen.records.ledger) expect(sheet.markdown.split("\n")[2]).toBe(inert(gen.records.ledger.line, 400));
    // every judgement place carries the registry's judgement sentence
    if (gen.records.ledger?.items.some((item) => item.kind === "hold")) expect(sheet.markdown).toContain("허락 범위 밖 요청 — 허락 범위 밖의 이 요청을");
  });

  it("keeps unlike outcomes separate and follows exact journal ids even when two decisions share a timestamp", () => {
    const original = GENS[0]!.records;
    const entry = original.journal[0]!;
    const journal = [{ ...entry, id: "also-at-that-time" }, { ...entry, id: "picked-record" }];
    const ledger = { ...original.ledger!, items: [{ ...original.ledger!.items[0]!, kind: "amend_inflight", unit: "decided_card" as const, journalId: "picked-record", at: entry.at, place: "phone" as const, label: "하던 단계 · 그대로 둠" }] };
    const part = { ...original, ledger, journal };
    const single = showcaseSheet({ scope: { kind: "run", workId: original.run.workId, runId: original.run.id }, runs: [part], now: T0 });
    const line = single.lines.find((line) => line.text.includes("하던 단계 · 그대로 둠"))!;
    expect(line.sources.some((source) => source.kind === "journal" && source.id === "picked-record")).toBe(true);
    expect(line.sources.some((source) => source.id === "also-at-that-time")).toBe(false);
    const other = { ...part, run: { ...part.run, id: "another", goal: "다른 목적" } };
    const sheet = showcaseSheet({ scope: { kind: "plan", workId: original.run.workId, planKey: "same-title", runIds: [part.run.id, other.run.id] }, runs: [part, other], now: T0 });
    expect(sheet.markdown).toContain("비교할 수 없음");
  });
  it("a repeated plan: one line per run from its ledger", () => {
    const gens = [GENS[0]!, GENS[6]!];
    const sheet = showcaseSheet({ scope: { kind: "plan", workId: "w", planKey: "k", runIds: gens.map((gen) => gen.records.run.id) }, runs: gens.map((gen) => gen.records), now: T0 });
    checkMap(sheet, gens);
    expect(sheet.title).toMatch(/되풀이하는 일/);
    expect(sheet.markdown.match(/일감: 지금 내가 하던 것/g)?.length).toBe(2);
  });
});

function weeklyRecords(gens: Gen[], extra: Partial<WeeklyRecords> = {}): WeeklyRecords {
  return {
    from: T0, until: T0 + 7 * D, now: T0 + 7 * D + H, questions: [...WEEKLY_QUESTIONS_DEFAULT], inner: [...WEEKLY_INNER_DEFAULT], templateProblem: null,
    runs: gens.map((gen) => gen.records), opened: [], handed: [], talks: [], shortened: [], openQuestions: [], cards: gens.flatMap((gen) => gen.records.cards), said: [], daily: 3, ...extra,
  };
}

const talk = (id: string, proposalId: string | null): Talk => ({ id, expertId: "e", topicId: null, subject: `이야기 ${id}`, sessionId: `s-${id}`, provider: "claude", state: "closed", openedVia: "pc", bindingId: null, threadFile: "x.md", summary: null, kept: [`/vault/Inbox/${id}.md`], proposalId, createdAt: T0, updatedAt: T0 });

describe("주간 돌아보기 (D7) by rule", () => {
  it("work records precede the manual’s four unanswered prompts; attention and evidence stay in the work section", () => {
    const gens = GENS.slice(0, 12);
    const said = [{ kind: "talk_invitation" as const, ref: "t1", at: T0 + D }, { kind: "weekly_page" as const, ref: "p0", at: T0 + 2 * D }];
    const sheet = weeklySheet(weeklyRecords(gens, { said }));
    const extraIds = new Set(said.map((row) => `${row.kind}:${row.ref}`));
    checkMap(sheet, [...gens, { records: gens[0]!.records, ids: extraIds }]);
    checkInert(sheet.markdown);
    expect(sheet.markdown).toContain("이번 주에 시스템이 먼저 꺼낸 말은 2개입니다 (이야깃거리 1 · 주간 한 장 1). 내가 정한 수는 하루 3개입니다.");
    for (const [index, question] of WEEKLY_QUESTIONS_DEFAULT.entries()) expect(sheet.markdown).toContain(`## ${"①②③④"[index]} ${question}`);
    // the three empty lines: a heading each, nothing under it
    expect(sheet.markdown).toContain("## 이번 주 업무 기록");
    expect(sheet.reflection?.answers).toEqual([]);
    const inner = sheet.markdown.split("## 나의 돌아보기")[1]!;
    for (const heading of WEEKLY_INNER_DEFAULT) expect(inner).toContain(`### ${inert(heading, 200)}\n\n\n`);
    expect(inner.replace(/^###.*$/gm, "").replace(/^> 질문 출처 · .*$/gm, "").replace("원하는 질문에만 내 말로 답합니다.", "").trim()).toBe("");
  });

  it("HC-13 GENERATED: a talk, a kept note or an invitation without a run never appears under 써 본 것", () => {
    for (let variant = 0; variant < 40; variant += 1) {
      const gens = GENS.slice(variant % 8, variant % 8 + 3);
      const runProposal = gens[0]!.records.run.proposalId;
      const talks = [talk(`a${variant}`, null), talk(`b${variant}`, variant % 2 ? "nowhere" : null), ...(variant % 3 === 0 && runProposal ? [talk(`c${variant}`, runProposal)] : [])];
      // invitations and kept notes alone are said-first rows / talk files — never a run
      const said = variant % 2 ? [{ kind: "talk_invitation" as const, ref: `inv${variant}`, at: T0 + D }] : [];
      const sheet = weeklySheet(weeklyRecords(gens, { talks, said }));
      const tried = sheet.markdown.split(/^### ② .*$/m)[1]!.split(/^### ③/m)[0]!;
      expect(tried).not.toContain(`이야기 a${variant}`);
      expect(tried).not.toContain(`이야기 b${variant}`);
      expect(tried).not.toMatch(/Inbox|남긴 노트|이야깃거리/);
      // every line there names a real run among its sources
      for (const line of sheet.lines.filter((entry) => tried.includes(entry.text) && entry.text.startsWith("- ") && !entry.fixed)) {
        expect(line.sources.some((source) => source.kind === "run" && gens.some((gen) => gen.records.run.id === source.id))).toBe(true);
      }
      const withRun = talks.find((entry) => entry.proposalId === runProposal && runProposal);
      if (withRun && !["done", "cancelled", "failed"].includes(gens[0]!.records.run.state)) expect(tried).toContain(`커피챗 「이야기 ${withRun.id}」에서 「해 보자」`);
    }
  });

  it("③ 덜 하게 된 것 comes from the plans and the ledger; 「없음」 when nothing", () => {
    const empty = weeklySheet(weeklyRecords([]));
    expect(empty.markdown).toMatch(/## ③ 이번 주에 내가 덜 하게 된 것\n- 없음\n/);
    expect(empty.markdown).toMatch(/## ④ 다음 주로 넘어가는 것\n- 기록에 없음\n/);
    expect(empty.markdown).toMatch(/## ① 이번 주에 끝난 것\n- 기록에 없음\n/);
    const done = GENS.find((gen) => gen.records.run.state === "done" && gen.records.revision?.removed?.length)!;
    const sheet = weeklySheet(weeklyRecords([done], { from: T0, until: T0 + 7 * D }));
    expect(sheet.markdown).toContain("「메일 다시 쓰기」 — 없앰");
    expect(sheet.markdown.replace(/\\%/g, "")).not.toMatch(NO_SCORE);
  });

  it("the template's edited words are used; a broken template falls back with a plain line", () => {
    const edited = WEEKLY_TEMPLATE_DEFAULT.replace("1. 이번 주에 끝난 것", "1. 이번 주에 마무리한 일").replace(`- ${WEEKLY_INNER_DEFAULT[0]}`, "- 나에게 던진 물음");
    const parsed = parseTemplate(edited);
    expect(parsed.problem).toBeNull();
    expect(parsed.questions[0]).toBe("이번 주에 마무리한 일");
    expect(parsed.inner[0]).toBe("나에게 던진 물음");
    const sheet = weeklySheet(weeklyRecords([], { questions: parsed.questions, inner: parsed.inner }));
    expect(sheet.markdown).toContain("## ① 이번 주에 마무리한 일");
    expect(sheet.markdown).toContain("### 나에게 던진 물음");
    for (const broken of ["", "## 네 질문\n1. 하나\n2. 둘\n", "## 네 질문\n1. a\n2. b\n3. c\n4. d\n5. e\n", "## 네 질문\n1. a\n1. b\n2. c\n3. d\n4. e\n", "아무 말"]) {
      const fell = parseTemplate(broken);
      expect(fell.problem).toBeTruthy();
      expect(fell.questions).toEqual([...WEEKLY_QUESTIONS_DEFAULT]);
      const page = weeklySheet(weeklyRecords([], { templateProblem: fell.problem }));
      expect(page.markdown).toContain("> 양식을 그대로 쓰지 못해 기본 질문으로 만들었습니다");
      expect(page.notes[0]).toMatch(/^양식을 그대로 쓰지 못해/);
    }
    expect(parseTemplate(WEEKLY_TEMPLATE_DEFAULT).problem).toBeNull();
  });

  it("the kept note: front matter without tags, rule-made blocks quoted and inert through sheetInertQuote, empty inner lines", () => {
    const gens = GENS.slice(0, 10);
    const sheet = weeklySheet(weeklyRecords(gens));
    const note = keptWeeklyNote(sheet, T0 + 8 * D, (text) => text.replace(/sk-[A-Za-z0-9]+/g, "[가림]"));
    expect(note.startsWith("---\ntitle: \"주간 돌아보기")).toBe(true);
    expect(note).not.toMatch(/^tags:/m);
    const body = note.split("\n---\n")[1]!;
    const head = body.split("## 나의 돌아보기")[0]!;
    for (const line of head.split("\n")) {
      if (!line.trim() || /^#{1,6} /.test(line)) continue;
      expect(line.startsWith(">"), `not quoted: ${line}`).toBe(true);
      expect(line).not.toMatch(/(^|[^\\])\[\[|(^|[^\\])!\[|<[a-z]|https?:\/\/|(^|\s)#[^\s#\\]/);
    }
    expect(head).toContain("Workbench가 업무일지와 프로젝트 기록에서 모았습니다");
    for (const heading of WEEKLY_INNER_DEFAULT) expect(body).toContain(`### ${inert(heading, 200)}\n\n\n`);
  });

  it("sheetInertQuote: quoted, hidden characters removed, structure escaped, entities, scrubbed", () => {
    const out = sheetInertQuote("가[[링크]] #태그 ![[그림]] `코드` <b>&\n\n둘째​줄 sk-abc", (text) => text.replace("sk-abc", "[가림]"));
    expect(out.split("\n")).toEqual(["> 가\\[\\[링크\\]\\] \\#태그 \\!\\[\\[그림\\]\\] \\`코드\\` &lt;b&gt;&amp;", ">", "> 둘째줄 \\[가림\\]"]); // merged: the shared helper removes a hidden character (it does not write it out)
    expect(unInert(inert(WEIRD))).toBe(WEIRD);
  });
});
