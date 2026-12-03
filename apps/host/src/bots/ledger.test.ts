import { describe, expect, it } from "vitest";
import {
  CARD_PLACE_LABEL, LEDGER_STEP_UNITS, LEDGER_UNITS, LEDGER_VERSION, durationLine,
  type CardPlace, type JournalEntry, type LedgerOutside, type ProposalRevision, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";
import { journalText, type JournalFact } from "./journal-text.ts";
import { formatOnlySteps, personLedger, planFacts, planKey, sameAnswers, untouchedSteps, type LedgerInput, type LedgerRunFacts } from "./ledger-count.ts";
import { ledgerSection, placeLedger } from "./ledger-note.ts";
import { readEntry, type LedgerEvent } from "./ledger-read.ts";

// The person's ledger, pure parts (0.5.8 unit 51e): the unit list pinned (version 1), the journal read back by rule from
// every sentence pattern the gateway writes, the count of a recorded fixture run, 「건너뜀」 is not zero, the baseline is
// never invented, waits come only from recorded times, the facts over runs, the note section.

// A fixed time (no clock is read anywhere here).
const T0 = new Date(2026, 10, 20, 9, 0).getTime();
const MIN = 60_000;
let serial = 0;

/** A journal entry as run-service.ts writes it: the sentences of the fact, the place suffix when a place is named. */
function entry(fact: JournalFact, at: number, stepId: string | null, place: CardPlace | null = null): JournalEntry {
  const text = journalText(fact);
  const decision = place && text.decision ? `${text.decision} · ${CARD_PLACE_LABEL[place]}에서 정함` : text.decision;
  serial += 1;
  return { id: `e${serial}`, workId: "w1", runId: "r1", stepId, ...text, decision, actor: null, evidence: [], at };
}

describe("LEDGER_UNITS — version 1 is pinned", () => {
  it("the list, its order, classes and reserved units do not change (a later version may only add at the end)", () => {
    expect(LEDGER_VERSION).toBe(1);
    expect(LEDGER_UNITS.map((unit) => [unit.id, unit.label, unit.class, unit.reserved, unit.since])).toEqual([
      ["answered_question", "내가 답한 질문", "step", null, 1],
      ["decided_card", "내가 정한 카드", "step", null, 1],
      ["edited", "내가 고친 것", "step", "B2", 1],
      ["took_over", "넘겨받은 것", "step", "B1", 1],
      ["chose", "내가 골라서 한 것", "chosen", null, 1],
      ["waited_on_me", "나를 기다린 시간", "duration", null, 1],
      ["passed", "묻지 않고 지나간 것", "passage", null, 1],
      ["system_first", "시스템이 먼저 꺼낸 말", "system", null, 1],
      ["outside", "밖에서 한 일", "outside", null, 1],
    ]);
    expect(LEDGER_STEP_UNITS).toEqual(["answered_question", "decided_card", "edited", "took_over"]);
  });
  it("durations in plain words", () => {
    expect([0, 59_000, 40 * MIN, 65 * MIN, 120 * MIN, 51 * 60 * MIN].map(durationLine)).toEqual(["1분 미만", "1분 미만", "40분", "1시간 5분", "2시간", "2일 3시간"]);
  });
});

describe("the journal read back by rule (every fact kind, generated)", () => {
  const role = "자료 점검";
  const table: [string, JournalFact, CardPlace | null, LedgerEvent][] = [
    ["asked", { kind: "asked", role, seq: 1, question: "마감은 언제로 할까요?", choices: 2 }, null, { e: "raise", card: "question", target: "마감은 언제로 할까요?" }],
    ["held", { kind: "held", role, seq: 3, title: "make deploy" }, null, { e: "raise", card: "hold", target: "make deploy" }],
    ["budget (grant)", { kind: "budget", role, seq: 2, line: "오늘 20번" }, null, { e: "raise", card: "limit_budget", target: null }],
    ["budget (usage)", { kind: "budget", role, seq: 2, line: "95%", cause: "usage" }, null, { e: "raise", card: "limit_usage", target: null }],
    ["budget (repeat)", { kind: "budget", role, seq: 2, line: "같은 요청", cause: "repeat" }, null, { e: "raise", card: "limit_repeat", target: null }],
    ["needs_check", { kind: "needs_check", role, seq: 2, cause: "restart", missing: [] }, null, { e: "raise", card: "needs_check", target: null }],
    ["failed", { kind: "failed", role, seq: 2, engineLine: null, refused: false }, null, { e: "raise", card: "step_failed", target: null }],
    ...(["pc", "telegram", "slack", "phone", null] as (CardPlace | null)[]).flatMap((place): [string, JournalFact, CardPlace | null, LedgerEvent][] => [
      [`answered (${place})`, { kind: "answered", role, seq: 1, answer: "12월 20일", hold: null, delivery: "turn" }, place, { e: "answer", answer: "12월 20일", place: place ?? "pc" }],
      [`hold once (${place})`, { kind: "answered", role, seq: 3, answer: "이번만 허용", hold: "once", delivery: "turn_continues" }, place, { e: "hold_choice", choice: "once", place: place ?? "pc" }],
      [`hold add (${place})`, { kind: "answered", role, seq: 3, answer: "범위에 추가", hold: "add", delivery: "turn" }, place, { e: "hold_choice", choice: "add", place: place ?? "pc" }],
      [`hold deny (${place})`, { kind: "answered", role, seq: 3, answer: "거절", hold: "deny", delivery: "turn" }, place, { e: "hold_choice", choice: "deny", place: place ?? "pc" }],
      [`budget_continue (${place})`, { kind: "budget_continue", role, seq: 2, delivery: "turn" }, place, { e: "continue", overrule: false, place: place ?? "pc" }],
      [`budget_overrule (${place})`, { kind: "budget_overrule", role, seq: 2, delivery: "turn", line: "95%", cause: "usage" }, place, { e: "continue", overrule: true, place: place ?? "pc" }],
      [`retry (${place})`, { kind: "person", action: "retry", role, seq: 2, attempt: 2, delivery: "turn" }, place, { e: "person_step", action: "retry", place: place ?? "pc" }],
      [`skip (${place})`, { kind: "person", action: "skip", role, seq: 2, attempt: 1, delivery: null }, place, { e: "person_step", action: "skip", place: place ?? "pc" }],
      [`check_turn (${place})`, { kind: "person", action: "check_turn", role, seq: 2, attempt: 1, delivery: "turn" }, place, { e: "person_step", action: "check_turn", place: place ?? "pc" }],
      [`tick (${place})`, { kind: "tick", n: 1, text: "근거", state: "met", evidence: null }, place, { e: "tick", place: place ?? "pc" }],
      [`ended by person (${place})`, { kind: "ended", by: "person", met: 1, total: 2, lastVerified: false }, place, { e: "end_person", place: place ?? "pc" }],
      [`paused (${place})`, { kind: "paused", line: "멈춘 동안 …" }, place, { e: "paused", place: place ?? "pc" }],
      [`unpaused (${place})`, { kind: "unpaused", since: T0 }, place, { e: "unpaused", place: place ?? "pc" }],
      [`회신 옴 (${place})`, { kind: "resumed", role, seq: 3, signal: "person", until: null, file: null, note: "왔음", delivery: "turn" }, place, { e: "arrived", place: place ?? "pc" }],
    ]),
    ["usage_freed", { kind: "usage_freed", role, seq: 2, delivery: "turn" }, null, { e: "usage_freed" }],
    ["answered_again", { kind: "answered_again", role, seq: 1, question: "마감은 언제로 할까요?", answer: "12월 20일", from: "plan" }, null, { e: "answered_again", question: "마감은 언제로 할까요?" }],
    ["resumed by time", { kind: "resumed", role, seq: 3, signal: "time", until: T0, file: null, note: null, delivery: "turn" }, null, { e: "signal" }],
    ["resumed by hub", { kind: "resumed", role, seq: 3, signal: "hub", until: null, file: null, note: null, delivery: "turn" }, null, { e: "signal" }],
    ["resumed by folder", { kind: "resumed", role, seq: 3, signal: "folder", until: null, file: "회신/a.md", note: null, delivery: "turn" }, null, { e: "signal" }],
    ["ended by rule", { kind: "ended", by: "rule", met: 2, total: 2, lastVerified: true }, null, { e: "end_rule" }],
    ["run_started", { kind: "run_started", title: "팀", steps: 3, criteria: 2, team: "프로젝트 팀" }, null, { e: "other" }],
    ["dispatched", { kind: "dispatched", role, seq: 1, stepKind: "work", attempt: 1, delivery: "turn", why: "first" }, null, { e: "other" }],
    ["done", { kind: "done", role, seq: 1, outputs: [], summary: "끝", reviewer: null, nextRole: null, last: false }, null, { e: "other" }],
    ["verdict", { kind: "verdict", role, seq: 2, reviewedRole: role, verdict: "passed", note: null, met: [], unmet: [], nextRole: null, attempt: 1, last: false }, null, { e: "other" }],
    ["waits", { kind: "waits", role, seq: 3, awaited: "회신", until: null, key: false, folder: null }, null, { e: "other" }],
    ["lesson", { kind: "lesson", role, seq: 1, text: "배운 것", expert: null }, null, { e: "other" }],
    ["disbanded", { kind: "disbanded" }, null, { e: "other" }],
  ];
  for (const [name, fact, place, expected] of table) {
    it(name, () => { expect(readEntry(entry(fact, T0, "s1", place))).toEqual(expected); });
  }
});

// ── a recorded fixture run (the HC-16 job's shape) ──────────────────────────────────────────────

const Q1 = "대조할 회신은 최신 것 하나면 되나요?";
function revision(over: Partial<ProposalRevision> = {}): ProposalRevision {
  return {
    hash: "a".repeat(64), at: T0, by: { kind: "person" } as ProposalRevision["by"], kind: "team_in_project", targetWorkId: "w1", title: "HNMR 요청서 팀", why: "", understanding: [],
    goal: "요청서를 완성한다", doneCriteria: ["근거", "요청안"], properties: {}, roles: [], grant: {} as ProposalRevision["grant"], readiness: [],
    steps: [
      { seq: 1, role: "자료 점검", kind: "work", instruction: "회신과 요청표를 대조합니다", handsOver: [], nature: "criteria", why: "빠진 항목을 막으려고" },
      { seq: 2, role: "검토", kind: "review", instruction: "대조표의 근거를 확인합니다", handsOver: [], nature: "judgement", why: "근거 없는 주장을 막으려고" },
      { seq: 3, role: "자료 점검", kind: "work", instruction: "요청안을 업체 양식으로 옮깁니다", handsOver: [], nature: "rule", why: "앞 단계 결과를 업체 양식으로 맞추려고" },
    ],
    openQuestions: [
      { id: "q1", text: Q1, recommended: "최신 것 하나", answer: "최신 것 하나", answeredBy: "person" },
      { id: "q2", text: "결과물 이름은?", recommended: "요청안" },
    ],
    today: ["메일을 연다", "회신을 내려받는다", "요청표를 연다", "한 줄씩 대조한다", "요청서를 쓴다"],
    use: "repeated",
    ...over,
  } as ProposalRevision;
}
const stepOf = (seq: number, role: string, kind: WorkflowStep["kind"], instruction: string): WorkflowStep =>
  ({ id: `s${seq}`, runId: "r1", seq, memberId: `m-${role}`, kind, instruction, handsOver: [], state: "verified", attempt: 1, commandId: null, sessionId: null, waiting: null, outputs: [], summary: null, verdict: null, startedAt: null, endedAt: null, role });
function run(over: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: "r1", workId: "w1", teamId: "t1", proposalId: "p1", title: "HNMR 요청서 팀", goal: "요청서를 완성한다", doneCriteria: [], state: "done",
    steps: [stepOf(1, "자료 점검", "work", "회신과 요청표를 대조합니다"), stepOf(2, "검토", "review", "대조표의 근거를 확인합니다"), stepOf(3, "자료 점검", "work", "요청안을 업체 양식으로 옮깁니다")],
    createdAt: T0 + 5 * MIN, updatedAt: T0 + 90 * MIN, endedAt: T0 + 90 * MIN, revisionHash: "a".repeat(64), endedBy: "rule", ...over,
  };
}
const role = "자료 점검";
const fixtureJournal = (): JournalEntry[] => [
  entry({ kind: "run_started", title: "HNMR 요청서 팀", steps: 3, criteria: 2, team: "프로젝트 팀" }, T0 + 5 * MIN, "s1"),
  entry({ kind: "dispatched", role, seq: 1, stepKind: "work", attempt: 1, delivery: "turn", why: "first" }, T0 + 6 * MIN, "s1"),
  entry({ kind: "answered_again", role, seq: 1, question: Q1, answer: "최신 것 하나", from: "plan" }, T0 + 7 * MIN, "s1"),
  entry({ kind: "done", role, seq: 1, outputs: [], summary: "대조함", reviewer: "검토", nextRole: "검토", last: false }, T0 + 8 * MIN, "s1"),
  entry({ kind: "budget", role: "검토", seq: 2, line: "95%", cause: "usage" }, T0 + 9 * MIN, "s2"),
  entry({ kind: "usage_freed", role: "검토", seq: 2, delivery: "turn" }, T0 + 40 * MIN, "s2"),
  entry({ kind: "verdict", role: "검토", seq: 2, reviewedRole: role, verdict: "passed", note: null, met: [], unmet: [], nextRole: role, attempt: 1, last: false }, T0 + 42 * MIN, "s2"),
  entry({ kind: "held", role, seq: 3, title: "make deploy" }, T0 + 43 * MIN, "s3"),
  entry({ kind: "answered", role, seq: 3, answer: "이번만 허용", hold: "once", delivery: "turn_continues" }, T0 + 83 * MIN, "s3", "telegram"),
  entry({ kind: "asked", role, seq: 3, question: "마감은 언제로 할까요?", choices: 0 }, T0 + 84 * MIN, "s3"),
  entry({ kind: "answered", role, seq: 3, answer: "12월 20일", hold: null, delivery: "turn" }, T0 + 86 * MIN, "s3"),
  entry({ kind: "done", role, seq: 3, outputs: [], summary: "옮김", reviewer: null, nextRole: null, last: true }, T0 + 89 * MIN, "s3"),
  entry({ kind: "ended", by: "rule", met: 2, total: 2, lastVerified: true }, T0 + 90 * MIN, null),
];
const outside = (state: LedgerOutside["state"], line: string | null = null): LedgerOutside => ({ state, line, at: state === "open" || state === "not_asked" ? null : T0 + 95 * MIN, place: state === "none" || state === "some" || state === "skipped" ? "pc" : null });
const input = (over: Partial<LedgerInput> = {}): LedgerInput => ({
  run: run(), journal: fixtureJournal(), revision: revision(), approval: { at: T0 + 3 * MIN, place: "pc" }, todayAskedHere: true, allowed: 5, system: [], outside: outside("skipped"), ...over,
});

describe("the count of a recorded fixture run (pinned)", () => {
  it("uses the same four required-step units for each observed profile and leaves the other person's work unknown", () => {
    expect(personLedger(input({ profileRole: "creator" })).people).toEqual({ creator: 5, recipient: null });
    expect(personLedger(input({ profileRole: "recipient" })).people).toEqual({ creator: null, recipient: 5 });
    expect(personLedger(input()).people).toEqual({ creator: null, recipient: null });
  });

  it("counts, items, waits and the line", () => {
    const ledger = personLedger(input());
    expect(ledger.counts).toEqual({ answered_question: 3, decided_card: 2, edited: 0, took_over: 0, chose: 0, passed: 7, system_first: 0 });
    expect(ledger.steps).toBe(5);
    expect(ledger.waitedMs).toBe((3 + 40 + 2) * MIN);
    expect(ledger.items.filter((item) => item.unit !== "passed").map((item) => [item.unit, item.kind, item.place, item.stepSeq, item.waitedMs === null ? null : item.waitedMs / MIN])).toEqual([
      ["answered_question", "plan", null, null, null],
      ["answered_question", "today", null, null, null],
      ["decided_card", "plan_approval", "pc", null, 3],
      ["decided_card", "hold", "telegram", 3, 40],
      ["answered_question", "member", "pc", 3, 2],
    ]);
    expect(ledger.items.filter((item) => item.unit === "passed").map((item) => item.label)).toEqual([
      `1단계 앞서 한 답으로 이어 감: 「${Q1}」`,
      "2단계 사용 한도가 풀려 저절로 이어 감",
      "허락 범위 안이라 묻지 않음 5",
    ]);
    expect(ledger.line).toBe("지금 내가 하던 것 5가지 → 계획은 1가지 → 이번에 실제로 한 것 5가지(정한 카드 2, 답한 질문 3) · 밖에서 한 일은 모름 · 나를 기다린 시간 45분 · 묻지 않고 지나간 것 7");
    expect(ledger.unknown).toEqual([]);
  });

  it("「건너뜀」 is unknown, never zero; 없음 is zero; 있음 makes the count 「이상」", () => {
    for (const state of ["skipped", "open", "expired", "not_asked"] as const) {
      const ledger = personLedger(input({ outside: outside(state) }));
      expect(ledger.outsideUnknown).toBe(true);
      expect(ledger.stepsAtLeast).toBe(false);
      expect(ledger.line).toContain("밖에서 한 일은 모름");
    }
    const none = personLedger(input({ outside: outside("none") }));
    expect([none.outsideUnknown, none.stepsAtLeast, none.steps]).toEqual([false, false, 5]);
    expect(none.line).toContain("· 밖에서 한 일 없음 ·");
    const some = personLedger(input({ outside: outside("some", "업체 양식의 표 칸을 손으로 맞춤") }));
    expect([some.outsideUnknown, some.stepsAtLeast]).toEqual([false, true]);
    expect(some.line).toContain("이번에 실제로 한 것 5가지 이상(");
  });

  it("the baseline is never invented: 모름, not written, a plan without natures", () => {
    expect(personLedger(input({ revision: revision({ today: "unknown" }) })).line).toMatch(/^지금 내가 하던 것: 모름 → 계획은 1가지 → /);
    expect(personLedger(input({ revision: revision({ today: undefined }) })).line).toMatch(/^지금 내가 하던 것: 적힌 것 없음 → /);
    const plain = revision({ today: undefined, steps: revision().steps.map(({ nature: _n, why: _w, ...rest }) => rest) });
    expect(personLedger(input({ revision: plain })).line).toMatch(/^지금 내가 하던 것: 적힌 것 없음 → 계획: 적힌 것 없음 → /);
    const lost = personLedger(input({ revision: null, approval: null }));
    expect(lost.unknown).toEqual(["승인한 작전지도를 찾지 못해 정할 것과 승인은 세지 못했습니다."]);
    expect(lost.line).toMatch(/^지금 내가 하던 것: 적힌 것 없음 → 계획: 적힌 것 없음 → 이번에 실제로 한 것 2가지\(정한 카드 1, 답한 질문 1\)/);
    expect(JSON.stringify(personLedger(input()))).not.toMatch(/%|절약|아꼈|saved/);
  });

  it("「지금은 어떻게」 asked in an earlier plan is not counted again (it is read from the record); a question filled by rule is a passage", () => {
    const ledger = personLedger(input({ todayAskedHere: false, revision: revision({ openQuestions: [{ id: "q1", text: Q1, answer: "최신 것 하나", answeredBy: "record" }] }) }));
    expect(ledger.counts.answered_question).toBe(1);
    expect(ledger.counts.passed).toBe(9);
  });

  it("「지금은 어떻게」 asked as one of the 정할 것 counts once (not again as the plan's today)", () => {
    const asked = revision({ openQuestions: [...revision().openQuestions, { id: "today", text: "지금은 이 일을 어떻게 하시나요?", answer: "메일을 연다 / 표를 고친다", answeredBy: "person" }] });
    const ledger = personLedger(input({ revision: asked }));
    expect(ledger.counts.answered_question).toBe(3);
    expect(ledger.items.filter((item) => item.kind === "today").map((item) => item.label)).toEqual(["「지금은 이 일을 어떻게 하시나요」에 답함 → 메일을 연다 / 표를 고친다"]);
  });

  it("waits come only from the recorded times; the same records give the same ledger", () => {
    const a = personLedger(input());
    const b = personLedger(input({ journal: fixtureJournal().map((row) => ({ ...row })) }));
    expect(b.counts).toEqual(a.counts);
    expect(b.waitedMs).toBe(a.waitedMs);
    const shifted = personLedger(input({ journal: fixtureJournal().map((row) => ({ ...row, at: row.at + 7 * MIN })), approval: { at: T0 + 10 * MIN, place: "pc" } }));
    expect(shifted.waitedMs).toBe((10 + 40 + 2) * MIN);
  });

  it("a usage hold pressed through is the person's choice, not a step; a budget card pressed is a step; chosen things are not in the steps", () => {
    const journal = [
      entry({ kind: "budget", role, seq: 2, line: "95%", cause: "usage" }, T0 + 9 * MIN, "s2"),
      entry({ kind: "budget_overrule", role, seq: 2, delivery: "turn", line: "95%", cause: "usage" }, T0 + 12 * MIN, "s2", "pc"),
      entry({ kind: "budget", role, seq: 3, line: "오늘 20번" }, T0 + 20 * MIN, "s3"),
      entry({ kind: "budget_continue", role, seq: 3, delivery: "turn" }, T0 + 30 * MIN, "s3"),
      entry({ kind: "paused", line: "멈춤" }, T0 + 31 * MIN, null, "telegram"),
      entry({ kind: "unpaused", since: T0 + 31 * MIN }, T0 + 32 * MIN, null, "telegram"),
    ];
    const ledger = personLedger(input({ journal, revision: null, approval: null, allowed: 0 }));
    expect(ledger.counts).toMatchObject({ decided_card: 1, chose: 3, answered_question: 0 });
    expect(ledger.steps).toBe(1);
    expect(ledger.items.find((item) => item.kind === "limit_budget")?.waitedMs).toBe(10 * MIN);
  });
});

// ── over runs of the same plan ───────────────────────────────────────────────────────────────────

describe("facts over runs (generated)", () => {
  /** n runs of the same plan; each: step 1 holds `make deploy` answered `choice`, step 2 untouched, step 3 asked in run 0 only. */
  function runs(choices: ("once" | "add")[]): LedgerRunFacts[] {
    return choices.map((choice, index) => {
      const id = `r${index}`;
      const at = T0 + index * 1440 * MIN;
      const journal = [
        { ...entry({ kind: "held", role, seq: 1, title: "make deploy" }, at, "s1"), runId: id },
        { ...entry({ kind: "answered", role, seq: 1, answer: choice, hold: choice, delivery: "turn" }, at + MIN, "s1"), runId: id },
        ...(index === 0 ? [
          { ...entry({ kind: "asked", role, seq: 3, question: "마감은?", choices: 0 }, at + 2 * MIN, "s3"), runId: id },
          { ...entry({ kind: "answered", role, seq: 3, answer: "금요일", hold: null, delivery: "turn" }, at + 3 * MIN, "s3"), runId: id },
        ] : []),
      ];
      const r = run({ id, createdAt: at, endedAt: at + 10 * MIN, updatedAt: at + 10 * MIN });
      return { run: r, revision: revision(), ledger: personLedger({ ...input(), run: r, journal, outside: outside("none") }) };
    }).reverse();
  }

  it("steps never touched in the last N runs; a step touched once is not", () => {
    const facts = runs(["once", "once", "once"]);
    expect(untouchedSteps(facts, 3)).toEqual({ lastRuns: 3, steps: [expect.objectContaining({ seq: 2, role: "검토", kind: "review", runs: 3 })] });
    // In the last 2 runs (the newest), step 3 was not touched either.
    expect(untouchedSteps(facts, 2).steps.map((step) => step.seq)).toEqual([2, 3]);
    expect(planKey(facts[0]!.run)).toBe(planKey(facts[2]!.run));
  });

  it("the same card answered the same way every time; a different answer once breaks it", () => {
    expect(sameAnswers(runs(["once", "once", "once"])).filter((found) => found.kind === "hold")).toEqual([expect.objectContaining({ kind: "hold", target: "make deploy", answer: "이번만 허용", times: 3, runs: 3, step: expect.objectContaining({ seq: 1 }) })]);
    expect(sameAnswers(runs(["once", "add", "once"])).filter((found) => found.kind === "hold")).toEqual([]);
    // The plan's question answered the same in every run counts too (target: the question).
    expect(sameAnswers(runs(["once", "once"])).map((found) => found.kind).sort()).toEqual(["hold", "plan"]);
  });

  it("a rule step whose recorded why is a format fix of the previous step", () => {
    expect(formatOnlySteps(revision())).toEqual([expect.objectContaining({ seq: 3, word: "양식", previous: "대조표의 근거를 확인합니다" })]);
    expect(formatOnlySteps(revision({ steps: revision().steps.map((step) => (step.seq === 3 ? { ...step, nature: "judgement" as const } : step)) }))).toEqual([]);
    const facts = planFacts(runs(["once", "once", "once"]));
    expect([facts.runs, facts.lastRuns, facts.untouched.length, facts.sameAnswer.length, facts.formatOnly.length]).toEqual([3, 3, 1, 2, 1]);
  });
});

// ── the note section ──────────────────────────────────────────────────────────────────────────────

describe("the note's 「## 사람의 장부」", () => {
  const note = "---\ntags:\n  - 연구\n---\n# HNMR\n\n목표: 요청서.\n\n## 업무일지\n<!-- workbench:journal -->\n\n### 11-20 09:05 · 팀 · 일감 시작\n- **확인한 내용** 시작\n";
  it("added once at the end; the same records again → the same bytes; the rest of the note untouched", () => {
    const ledger = personLedger(input());
    const first = placeLedger(note, [ledger]);
    expect(first.kind).toBe("write");
    if (first.kind !== "write") return;
    const written = note.slice(0, first.span.start) + first.span.replacement + note.slice(first.span.end);
    expect(written.startsWith(note)).toBe(true);
    expect(placeLedger(written, [ledger])).toEqual({ kind: "same" });
    const section = written.slice(note.length);
    expect(section).toContain("## 사람의 장부\n<!-- workbench:ledger -->\n세는 단위 1판.");
    expect(section).toContain(`- ${ledger.line}`);
    expect(section).toContain("- **정한 카드 2**: 작전지도 승인(PC) · 3단계 허락 범위 밖 요청 「make deploy」 → 이번만 허용(텔레그램)");
    expect(section).toContain("- **밖에서 손으로 한 일** 모름(건너뜀)");
    expect(section).not.toMatch(/r1|p1|s3|[0-9a-f]{16}/);
    // Rewritten when the outside answer changes: only our section changes.
    const after = personLedger(input({ outside: outside("some", "표 칸을 손으로 맞춤") }));
    const again = placeLedger(written, [after]);
    expect(again.kind).toBe("write");
    if (again.kind !== "write") return;
    const rewritten = written.slice(0, again.span.start) + again.span.replacement + written.slice(again.span.end);
    expect(rewritten.startsWith(note)).toBe(true);
    expect(rewritten).toContain("- **밖에서 손으로 한 일** 있음 — 「표 칸을 손으로 맞춤」");
    expect(rewritten).not.toContain("모름(건너뜀)");
    expect(placeLedger(rewritten, [after])).toEqual({ kind: "same" });
  });
  it("the person's own 「## 사람의 장부」 is never written into", () => {
    expect(placeLedger(`${note}\n## 사람의 장부\n내가 적은 것\n`, [personLedger(input())])).toMatchObject({ kind: "foreign" });
  });
  it("a section in the middle (the person wrote after it) is replaced in place", () => {
    const ledger = personLedger(input());
    const text = `${note}\n${ledgerSection([ledger])}\n## 내 메모\n그대로\n`;
    const changed = personLedger(input({ outside: outside("none") }));
    const place = placeLedger(text, [changed]);
    expect(place.kind).toBe("write");
    if (place.kind !== "write") return;
    const out = text.slice(0, place.span.start) + place.span.replacement + text.slice(place.span.end);
    expect(out.endsWith("\n## 내 메모\n그대로\n")).toBe(true);
    expect(out.startsWith(note)).toBe(true);
    expect(out).toContain("- **밖에서 손으로 한 일** 없음");
  });
});
