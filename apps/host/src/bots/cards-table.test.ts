import { describe, expect, it } from "vitest";
import {
  PASSAGE_KINDS, STOP_KINDS, STOP_KIND_LIST,
  type Case, type MemoryCandidate, type PermissionRequest, type PersonCard, type ProposalRevision, type StepState, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";
import { caseCard, currentStep, memoryCard, planCard, runCards, widenCard, withdrawCard } from "./card-build.ts";

// HC-15 (every stop says what is judged there and what it prevents; a stop outside the registry fails) and HC-01 (every
// remaining card carries the four lines, an effect per choice and the basis the plan names) — generated from tables of
// kinds × states, not listed case by case. Pure: the builders read only what is passed.

const MARK = "SCRUBME"; // stands for a stored secret: the scrubber passed in must take it out of every line.
const scrub = (text: string) => text.split(MARK).join("[가림]");
const AT = 1_000_000;

function step(seq: number, over: Partial<WorkflowStep> = {}): WorkflowStep {
  return { id: `s${seq}`, runId: "r1", seq, memberId: `m${seq}`, kind: "work", instruction: `${seq}단계 할 일`, handsOver: [], state: "pending", attempt: 1, commandId: null, sessionId: `sess${seq}`,
    waiting: null, outputs: [], summary: null, verdict: null, startedAt: null, endedAt: null, role: seq === 1 ? "자료 점검" : seq === 2 ? "정리" : "검토", requestId: null, sent: 0, ...over };
}

function run(current: Partial<WorkflowStep> | null, over: Partial<WorkflowRun> = {}): WorkflowRun {
  const first = step(1, { state: "verified", outputs: [{ path: "인계/1단계.md", artifactId: null, sha256: "a".repeat(64), handover: true }] });
  const second = current ? step(2, current) : step(2, { state: "verified" });
  const third = current ? step(3) : step(3, { state: "verified" });
  return { id: "r1", workId: "w1", teamId: "t1", proposalId: "p1", title: "회신 대조", goal: "요청서를 완성한다", state: "running",
    doneCriteria: [{ id: "c1", text: "요청표 3개 항목이 대조됨", state: current ? "open" : "unmet", evidence: [], checkedBy: current ? null : "verify" }, { id: "c2", text: "업체에 보낼 글", state: "met", evidence: [], checkedBy: "person" }],
    steps: [first, second, third], createdAt: AT, updatedAt: AT + 10, endedAt: null, ...over };
}

const HOLD_REQUEST: PermissionRequest = { kind: "command", targets: [`curl -H 'x: ${MARK}' https://example.org/a b.json`], title: "curl", detail: null, cwd: "/work/HNMR", tool: "Bash" };
const person = (extra: Record<string, unknown> = {}) => ({ kind: "person" as const, question: `빠진 항목을 넣을까요? ${MARK}`, askedAt: AT + 5, cardItemId: "card-1", ...extra });
const budget = (cause: "budget" | "usage" | "repeat") => person({ question: "한도", choices: ["이어서 하기", "여기까지"], budget: { line: cause === "usage" ? "사용 한도가 거의 찼습니다(5시간 사용량 95%). 12시 30분에 풀립니다." : "오늘 팀원에게 보낼 수 있는 요청 수(5번)를 다 썼습니다.", why: "first", from: "pending" as StepState, text: null, checking: null, ...(cause !== "budget" ? { cause, until: AT + 99 } : {}) } });

/** The generated states: (label, the current step or null = every step done, what must come out). */
const RUN_STATES: [string, Partial<WorkflowStep> | null, Partial<WorkflowRun>, string | null][] = [
  ["pending", { state: "pending" }, {}, null],
  ["dispatched", { state: "dispatched" }, {}, null],
  ["running", { state: "running" }, {}, null],
  ["rework", { state: "rework", attempt: 2 }, {}, null],
  ["a question with picks", { state: "waiting_person", waiting: person({ choices: ["넣기", "빼기"] }) }, {}, "question"],
  ["a question without picks", { state: "waiting_person", waiting: person() }, {}, "question"],
  ["a hold", { state: "waiting_person", waiting: person({ question: "허락 범위 밖", choices: ["이번만 허용", "범위에 추가", "거절"], hold: { id: "sess2|req", grantId: "g1", rule: "outside:command", message: "허락 범위에 없는 요청입니다", request: HOLD_REQUEST } }) }, {}, "hold"],
  ["the grant's budget", { state: "waiting_person", waiting: budget("budget") }, {}, "limit_budget"],
  ["a repeat", { state: "waiting_person", waiting: budget("repeat") }, {}, "limit_repeat"],
  ["usage (goes on by itself)", { state: "waiting_person", waiting: budget("usage") }, {}, "usage_wait"],
  ["a wait for a tool", { state: "waiting_tool", waiting: { kind: "tool", for: "슬라이드 미리보기", since: AT } }, {}, "waiting_tool"],
  ["a wait for a reply", { state: "waiting_external", waiting: { kind: "external", for: "업체 회신", until: null, signal: null, since: AT + 3 } }, {}, "waiting_external"],
  ["needs_check", { state: "needs_check", problem: "앱이 다시 시작될 때 진행 중이었습니다.", endedAt: AT + 7, requestId: "wf.r1.s2.1" }, {}, "needs_check"],
  ["needs_check while checking", { state: "needs_check", problem: "결과를 받지 못했습니다.", checking: { requestId: "x", readOnly: true }, endedAt: AT + 7 }, {}, "needs_check"],
  ["failed", { state: "failed", problem: "엔진이 멈췄습니다.", endedAt: AT + 7 }, {}, "step_failed"],
  ["every step done, a criterion open", null, {}, "run_end"],
  ["paused", { state: "running" }, { paused: { at: AT + 8, place: "telegram" } }, "paused"],
  ["answered again", { state: "running", answeredAgain: { question: "빠진 항목?", answer: "넣기", from: "run", at: AT + 9 } }, {}, "answered_again"],
];


function assertCard(card: PersonCard) {
  const def = STOP_KINDS[card.kind];
  expect(def, `registry has ${card.kind}`).toBeDefined();
  expect(card.judgement).toBe(def.judgement);
  expect(card.prevents).toBe(def.prevents);
  for (const field of ["headline", "done", "stopped", "kept"] as const) expect(card[field].trim().length, `${card.kind}.${field}`).toBeGreaterThan(10);
  expect(card.choices.length).toBeGreaterThan(0);
  for (const choice of card.choices) {
    expect(choice.effect.trim().length, `${card.kind}/${choice.id} effect`).toBeGreaterThan(10);
    expect(typeof choice.widens).toBe("boolean");
    expect(typeof choice.outward).toBe("boolean");
  }
  expect(card.revision).toMatch(/^[a-f0-9]{32}$/);
  // 51f: the basis says each thing once — it may be only the request, the place and the rule (no counters row)
  expect(Boolean(card.basis.request) || card.basis.rule !== null || card.basis.places.length + card.basis.documents.length + card.basis.lines.length > 0).toBe(true);
  expect(JSON.stringify(card)).not.toContain(MARK);
}

describe("HC-15: the registry", () => {
  it("every surviving stop kind says what is judged there and what it prevents, with its choices", () => {
    // 0.5.8 53b added `outward` (a member's draft; none of its choices sends anything).
    // 0.5.8 55a added amend_approval, amend_inflight, shorten_suggestion.
    expect(STOP_KIND_LIST.length).toBe(16);
    for (const kind of STOP_KIND_LIST) {
      const def = STOP_KINDS[kind];
      expect(def.kind).toBe(kind);
      expect(def.judgement, kind).toMatch(/정한다|가른다/);
      expect(def.judgement.length, kind).toBeGreaterThan(15);
      expect(def.prevents.length, kind).toBeGreaterThan(10);
      expect(def.choices.length, kind).toBeGreaterThan(0);
      expect(new Set(def.choices.map((choice) => choice.id)).size).toBe(def.choices.length);
    }
    for (const [kind, def] of Object.entries(PASSAGE_KINDS)) expect(def.why.length, kind).toBeGreaterThan(10);
    // Only choices that widen a grant say so; nothing in 0.5.8 acts outward from a card.
    const widening = STOP_KIND_LIST.flatMap((kind) => STOP_KINDS[kind].choices.filter((choice) => choice.widens).map((choice) => `${kind}/${choice.id}`));
    expect(widening.sort()).toEqual(["amend_approval/approve", "hold/add", "plan_approval/approve", "widen_suggestion/add"]);
    expect(STOP_KIND_LIST.flatMap((kind) => STOP_KINDS[kind].choices.filter((choice) => choice.outward))).toEqual([]);
  });

  it.each(RUN_STATES)("a run's step %s → %s; every stop the gateway raises is in the registry or a passage", (_label, current, over, expected) => {
    const made = runCards({ run: run(current, over), work: "HNMR 재도전 준비", member: () => null, scrub });
    const all = [...made.cards, ...made.passages];
    for (const card of made.cards) expect(STOP_KINDS[card.kind], card.kind).toBeDefined();
    for (const entry of made.passages) expect(PASSAGE_KINDS[entry.kind], entry.kind).toBeDefined();
    // The 0.5.7 stops (a step waiting for a person, a result to check, a failure, a run waiting to end) never go unlisted.
    const r = run(current, over);
    const now = currentStep(r.steps);
    const stop057 = !r.paused && (now ? ["waiting_person", "needs_check", "failed"].includes(now.state) : r.doneCriteria.some((criterion) => criterion.state !== "met"));
    if (stop057) expect(all.length, "a 0.5.7 stop must be a card or a passage").toBeGreaterThan(0);
    expect(all.map((entry) => entry.kind)).toEqual(expected ? [expected] : []);
  });
});

describe("HC-01: every card × state carries the four lines, an effect per choice and its basis", () => {
  it.each(RUN_STATES.filter(([, , , kind]) => kind && kind in STOP_KINDS))("%s", (_label, current, over) => {
    const made = runCards({ run: run(current, over), work: "HNMR 재도전 준비", member: () => null, scrub, document: (path) => (path === "인계/1단계.md" ? { name: "1단계 인계", revision: 3 } : null) });
    expect(made.cards).toHaveLength(1);
    const card = made.cards[0]!;
    assertCard(card);
    expect(card.subject).toMatchObject({ workId: "w1", work: "HNMR 재도전 준비", runId: "r1", run: "회신 대조" });
    expect(card.done).toContain("1단계 「자료 점검」 확인됨");
    expect(card.kept).toContain("끝난 단계");
    expect(card.basis.documents).toContainEqual({ name: "1단계 인계", revision: 3 });
    if (card.kind === "hold") {
      // The requested command line verbatim (secrets scrubbed), the place it runs in, the rule that held it.
      // (51f: the place once in `places`, the rule in plain words without its code, no tool name)
      expect(card.basis.request).toEqual({ kind: "command", text: "curl -H 'x: [가림]' https://example.org/a b.json", cwd: null, tool: null });
      expect(card.basis.places).toContain("/work/HNMR");
      expect(card.basis.rule).toBe("허락 범위 밖 — 승인한 허락 범위에 이 명령 줄이 없습니다.");
      expect(card.choices.map((choice) => choice.id)).toEqual(["once", "add", "deny"]);
      expect(card.choices.find((choice) => choice.id === "add")!.widens).toBe(true);
    }
    // (51f: a short question is the headline's; the basis adds what the headline does not say)
    if (card.kind === "question") { expect(card.headline).toContain("빠진 항목을 넣을까요?"); expect(card.basis.lines).toEqual(["단계의 할 일: 2단계 할 일"]); }
    if (card.kind === "needs_check") expect(card.choices.map((choice) => choice.id)).toEqual(current?.checking ? ["retry", "skip"] : ["check", "retry", "skip"]);
    if (card.kind === "run_end") expect(card.basis.lines).toEqual(["완료 기준 1: 요청표 3개 항목이 대조됨 — 미충족(확인 단계가 표시)", "완료 기준 2: 업체에 보낼 글 — 충족(사람이 표시)"]);
  });

  it("a hold lists every request of the held turn, verbatim", () => {
    const current = RUN_STATES.find(([label]) => label === "a hold")![1];
    const more: PermissionRequest = { kind: "edit", targets: ["/work/HNMR/out/요청표.md"], title: "write", detail: null };
    const card = runCards({ run: run(current), work: null, member: () => null, scrub, heldRequests: (id) => (id === "sess2|req" ? [HOLD_REQUEST, more] : null) }).cards[0]!;
    expect(card.basis.lines).toEqual(["같은 턴에 함께 멈춘 요청 1건:", "2. 파일 변경: /work/HNMR/out/요청표.md"]);
    expect(card.choices[0]!.effect).toContain("이 요청 2건");
  });

  const revision = (over: Partial<ProposalRevision> = {}): ProposalRevision => ({
    hash: "h".repeat(64), at: AT, by: { kind: "person" }, kind: "team_in_project", targetWorkId: "w1", title: "HNMR 팀", why: "재도전", understanding: [], goal: "요청서", doneCriteria: ["대조됨"], properties: {},
    roles: [{ name: "자료 점검", provider: "claude", duty: "", reads: "", skills: [], leaves: "", when: "", humanDecides: "", linksTo: "" }],
    steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [] }],
    grant: { files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } },
    readiness: [], openQuestions: [], ...over,
  });
  const PLANS: [string, Partial<ProposalRevision>, { ok: boolean }[]][] = [
    ["no open question, ready", {}, [{ ok: true }]],
    ["two open questions (D1: one choice, not 승인 then 그대로 진행)", { openQuestions: [{ id: "a", text: "범위?", recommended: "좁게" }, { id: "b", text: "마감?" }] }, [{ ok: true }]],
    ["not ready", {}, [{ ok: false }, { ok: true }]],
  ];
  it.each(PLANS)("plan approval: %s", (label, over, ready) => {
    const plan = `# 작전지도\n\n## 목표\n요청서 ${MARK}\n## 단계\n1. 대조`;
    const card = planCard({ proposalId: "p1", workId: "w1", work: "HNMR", number: 2, revision: revision(over), plan, readiness: ready.map((item, index) => ({ id: `r${index}`, label: "엔진", detail: null, fix: null, ...item })), at: AT, scrub });
    assertCard(card);
    expect(card.basis.lines).toContain("요청서 [가림]");
    expect(card.basis.documents).toEqual([{ name: "작전지도", revision: 2 }]);
    const approve = card.choices.find((choice) => choice.id === "approve")!;
    if (label.startsWith("two")) { expect(approve.label).toBe("그대로 승인(정할 것 2개는 추천대로)"); expect(approve.effect).toContain("정할 것 2개는 추천대로"); }
    else expect(approve.label).toBe("승인");
    // The revision binds the proposal's hash: another hash with the same text is another revision.
    const other = planCard({ proposalId: "p1", workId: "w1", work: "HNMR", number: 2, revision: revision({ ...over, hash: "k".repeat(64) }), plan, readiness: ready.map((item, index) => ({ id: `r${index}`, label: "엔진", detail: null, fix: null, ...item })), at: AT, scrub });
    expect(other.revision).not.toBe(card.revision);
  });

  const CASE: Case = { id: "k1", identity: "i", title: `학회 마감 변경 ${MARK}`, summary: "마감이 12월 20일로", impact: "high", deadline: AT + 86_400_000, sources: [{ kind: "url", ref: "https://example.org/cfp", version: "v2", readAt: AT }],
    discoveries: [{ expertId: "e1", sessionId: "x", itemId: null, at: AT }], state: "open", workId: null, proposalId: null, snoozedUntil: null, offeredVersions: [], createdAt: AT, updatedAt: AT, closedAt: null, filings: 2 };
  it.each([[true], [false]])("a case (프로젝트로 offered: %s)", (canPropose) => {
    const card = caseCard({ entry: CASE, experts: () => "학술 비서", canPropose, at: AT, scrub });
    assertCard(card);
    expect(card.choices.map((choice) => choice.id)).toEqual(canPropose ? ["propose", "snooze", "dismiss"] : ["snooze", "dismiss"]);
    expect(card.basis.lines).toContain("출처(주소): https://example.org/cfp · v2");
    expect(card.done).toContain("2번");
  });

  it("memory candidates of one expert: one card, every line in full", () => {
    const candidates: MemoryCandidate[] = [1, 2, 3].map((n) => ({ id: `c${n}`, expertId: "e1", text: `배운 줄 ${n} ${MARK}`, evidence: [], by: { kind: "person" }, state: n === 3 ? "dropped" : "offered", at: AT + n, decidedAt: null }));
    const card = memoryCard({ expertId: "e1", expert: "MFT 연구", candidates, scrub });
    assertCard(card);
    expect(card.basis.lines).toEqual(["1. 배운 줄 1 [가림]", "2. 배운 줄 2 [가림]"]);
    expect(card.headline).toContain("2개");
  });

  it("widen / withdraw suggestions are system-initiated and carry their records", () => {
    const records = [5, 4, 3, 2, 1].map((n) => ({ at: AT + n, line: `기록 ${n}` }));
    const widen = widenCard({ grantId: "g1", key: "k", work: "HNMR", workId: "w1", request: HOLD_REQUEST, records, scrub });
    assertCard(widen);
    expect(widen.systemInitiated).toBe(true);
    expect(widen.headline).toBe("이 요청은 지난 5번 모두 이번만 허용이었습니다 — 범위에 넣을까요?");
    expect(widen.basis.lines).toEqual(records.map((record) => record.line));
    const withdraw = withdrawCard({ grantId: "g1", key: "k2", work: "HNMR", workId: "w1", field: "commands", entry: "exact:[.] make report", since: AT, lastUsed: null, days: 30, scrub });
    assertCard(withdraw);
    expect(withdraw.systemInitiated).toBe(true);
    expect(withdraw.headline).toContain("거둘까요?");
  });
});

describe("revisions", () => {
  it("the same state makes the same revision; anything shown that changes makes another", () => {
    const current = RUN_STATES.find(([label]) => label === "a question with picks")![1];
    const a = runCards({ run: run(current), work: "HNMR", member: () => null, scrub }).cards[0]!;
    const b = runCards({ run: run(current), work: "HNMR", member: () => null, scrub }).cards[0]!;
    expect(a.revision).toBe(b.revision);
    const moved = run(current);
    moved.doneCriteria[1] = { ...moved.doneCriteria[1]!, state: "open" };
    expect(runCards({ run: moved, work: "HNMR", member: () => null, scrub }).cards[0]!.revision).not.toBe(a.revision);
  });
});
