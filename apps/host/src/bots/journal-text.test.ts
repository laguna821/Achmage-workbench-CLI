import { describe, expect, it } from "vitest";
import { journalText, type Delivery, type JournalFact, type OutputFact } from "./journal-text.ts";

// The journal's sentences (0.5.7 B7, AC-18): a table from (kind, state facts) to sentence, generated over every
// combination of the facts that change a sentence, and checked so that these never happen:
//   "준비했다" → "보냈다"; "업체가 끝났다고 했다" → "검증했다"; "읽지 못했다" → "문제없다"; "봇이 제안했다" → "사람이 정했다".

const DELIVERIES: Delivery[] = ["turn", "queued", "unknown", "refused"];
const OK: OutputFact = { path: "인계/1-자료 점검.md", sha256: "a".repeat(64), problem: null };
const MISSING: OutputFact = { path: "대조표.md", sha256: null, problem: "파일이 없습니다." };
const OUTSIDE: OutputFact = { path: "../밖.md", sha256: null, problem: "프로젝트 폴더 밖입니다." };
const ROLES = ["자료 점검", "검토"];

function facts(): { fact: JournalFact; person: boolean; delivery: Delivery | null }[] {
  const out: { fact: JournalFact; person: boolean; delivery: Delivery | null }[] = [];
  const add = (fact: JournalFact, person = false, delivery: Delivery | null = null) => out.push({ fact, person, delivery });
  add({ kind: "run_started", title: "HNMR 수정 요청서", steps: 3, criteria: 2, team: "프로젝트 팀" });
  add({ kind: "run_started", title: "빈 일감", steps: 0, criteria: 0, team: "프로젝트 팀" });
  for (const role of ROLES) for (const stepKind of ["work", "review", "verify"] as const) for (const delivery of DELIVERIES) for (const why of ["first", "retry", "rework", "check"] as const) {
    add({ kind: "dispatched", role, seq: 1, stepKind, attempt: 2, delivery, why, line: delivery === "refused" ? "이 대화는 자동 요청을 받지 않습니다." : null }, false, delivery);
  }
  for (const outputs of [[OK], [OK, MISSING], [MISSING], [OUTSIDE], [], [OK, OK]]) for (const reviewer of [null, "검토"]) for (const last of [false, true]) for (const summary of [null, "요청표 3개 항목을 대조했습니다."]) {
    add({ kind: "done", role: "자료 점검", seq: 1, outputs, summary, reviewer, nextRole: "검토", last });
  }
  for (const verdict of ["passed", "rework"] as const) for (const met of [[], [{ n: 1, evidence: ["대조표.md"] }]]) for (const unmet of [[], [2]]) for (const last of [false, true]) {
    add({ kind: "verdict", role: "검토", seq: 2, reviewedRole: "자료 점검", verdict, note: verdict === "rework" ? "근거 줄이 빠졌습니다" : null, met, unmet, nextRole: "확인", attempt: 2, last });
  }
  add({ kind: "asked", role: "자료 점검", seq: 1, question: "빠진 항목을 넣을까요?", choices: 2 });
  add({ kind: "asked", role: "검토", seq: 2, question: "업체에 다시 물을까요?", choices: 0 });
  add({ kind: "held", role: "자료 점검", seq: 1, title: "curl https://example.org" });
  for (const until of [null, Date.UTC(2026, 11, 20)]) for (const key of [false, true]) for (const folder of [null, "회신"]) add({ kind: "waits", role: "자료 점검", seq: 1, awaited: "M2PI의 수정 회신", until, key, folder });
  for (const delivery of [...DELIVERIES, "turn_continues"] as const) for (const hold of [null, "once", "add", "deny"] as const) {
    add({ kind: "answered", role: "자료 점검", seq: 1, answer: "넣어 주세요", hold, delivery }, true, delivery === "turn_continues" ? null : delivery);
  }
  for (const signal of ["person", "time", "hub", "folder"] as const) for (const delivery of DELIVERIES) for (const note of [null, "수정했습니다라고 왔습니다"]) {
    add({ kind: "resumed", role: "자료 점검", seq: 1, signal, until: Date.UTC(2026, 11, 20), file: signal === "folder" ? "회신/답장.pdf" : null, note, delivery }, signal === "person", delivery);
  }
  for (const cause of ["lost", "restart", "no_done", "outputs", "check"] as const) add({ kind: "needs_check", role: "자료 점검", seq: 1, cause, missing: cause === "outputs" ? [MISSING] : [] });
  for (const refused of [false, true]) for (const engineLine of [null, "엔진이 멈췄습니다."]) add({ kind: "failed", role: "자료 점검", seq: 1, engineLine, refused });
  for (const action of ["retry", "skip", "check_turn"] as const) for (const delivery of action === "skip" ? [null] : DELIVERIES) add({ kind: "person", action, role: "자료 점검", seq: 1, attempt: 2, delivery }, true, delivery);
  for (const state of ["met", "unmet"] as const) for (const evidence of [null, "대조표.md"]) add({ kind: "tick", n: 1, text: "요청표의 모든 항목에 근거가 붙어 있다", state, evidence }, true);
  for (const expert of [null, "MFT 연구"]) add({ kind: "lesson", role: "자료 점검", seq: 1, text: "웹페이지와 PDF 확인을 나눠 관리한다", expert });
  for (const by of ["rule", "person"] as const) for (const lastVerified of [false, true]) add({ kind: "ended", by, met: by === "rule" ? 2 : 1, total: 2, lastVerified }, by === "person");
  add({ kind: "disbanded" });
  add({ kind: "budget", role: "자료 점검", seq: 1, line: "오늘 실행 횟수(5번)를 다 썼습니다." });
  for (const delivery of DELIVERIES) add({ kind: "budget_continue", role: "자료 점검", seq: 1, delivery }, true, delivery);
  // 0.5.7 F1: the other limits, the person's overrule, the usage freeing by itself.
  for (const cause of ["usage", "repeat"] as const) add({ kind: "budget", role: "자료 점검", seq: 1, line: "사용 한도가 거의 찼습니다(5시간 사용량 95%). 12시 30분에 풀립니다.", cause });
  for (const cause of ["budget", "usage", "repeat"] as const) for (const delivery of DELIVERIES) add({ kind: "budget_overrule", role: "자료 점검", seq: 1, delivery, line: "오늘 실행 횟수(5번)를 다 썼습니다.", cause }, true, delivery);
  for (const delivery of DELIVERIES) add({ kind: "usage_freed", role: "자료 점검", seq: 1, delivery }, false, delivery);
  return out;
}

const all = facts();
const parts = (text: ReturnType<typeof journalText>) => [text.checked, text.next ?? "", text.judgement ?? "", text.decision ?? "", text.title, text.who];

describe("journal sentences (AC-18)", () => {
  it("covers every kind", () => {
    const kinds = new Set(all.map(({ fact }) => fact.kind));
    expect([...kinds].sort()).toEqual(["answered", "asked", "budget", "budget_continue", "budget_overrule", "disbanded", "dispatched", "done", "ended", "failed", "held", "lesson", "needs_check", "person", "resumed", "run_started", "tick", "usage_freed", "verdict", "waits"].sort());
    expect(all.length).toBeGreaterThan(200);
  });

  it.each(all.map((entry, index) => [`${index} ${entry.fact.kind}`, entry] as const))("%s", (_name, { fact, person, delivery }) => {
    const text = journalText(fact);
    for (const part of parts(text)) {
      // Nothing here sends anything outside, verifies anything, or calls something without problems.
      expect(part).not.toMatch(/보냈/);
      expect(part).not.toMatch(/검증/);
      expect(part).not.toMatch(/문제\s?없/);
      expect(part).not.toMatch(/\n/);
    }
    // "준비했다" → "보냈다": a request is 전달 only when the conversation took it as a turn.
    if (/전달했습니다/.test(text.checked)) expect(delivery).toBe("turn");
    if (delivery === "queued") expect(text.checked).toMatch(/대기 줄에 넣었습니다\. 아직 전달되지 않았습니다/);
    if (delivery === "unknown") expect(text.checked).toMatch(/결과를 받지 못했습니다\. 다시 보내지 않았습니다/);
    // "봇이 제안했다" → "사람이 정했다": a decision only for what a person did; a member's words are marked as theirs.
    if (!person) expect(text.decision).toBeNull();
    else expect(text.decision).toMatch(/사람/);
    if (!person) expect(text.checked).not.toMatch(/사람이 (정했|골랐|답했|눌렀|표시했|끝냈)/);
    if (text.judgement !== null) expect(text.judgement.startsWith("(팀원의 말) ")).toBe(true);
    // "업체가 끝났다고 했다" → "검증했다": a reply, a date or a file is what arrived, not a finished check.
    if (fact.kind === "resumed") expect(text.checked).not.toMatch(/끝났습니다|완료|확인했습니다/);
    if (fact.kind === "resumed" && fact.signal === "time") expect(text.checked).toMatch(/회신이 왔는지는 확인하지 않았습니다/);
    if (fact.kind === "verdict") expect(text.checked).toMatch(/\(팀원의 의견입니다\)/);
    // "읽지 못했다" → "문제없다": a missing output is said, and the step is not complete.
    if (fact.kind === "done" && fact.outputs.some((output) => output.problem || !output.sha256)) {
      expect(text.checked).toMatch(/확인하지 못한 결과물: /);
      expect(text.next).toMatch(/원본 확인 턴/);
      expect(text.kind).not.toBe("verified");
    }
    if (fact.kind === "done" && fact.reviewer && !fact.outputs.some((output) => output.problem)) expect(text.next).toMatch(/확인됨으로 두지 않습니다/);
    if (fact.kind === "done") expect(text.checked).toMatch(/끝났다고 알렸습니다/);
    if (fact.kind === "needs_check") { expect(text.checked).toMatch(/(않았|못했)습니다/); expect(text.next).toMatch(/저절로 다시 보내지 않습니다/); }
    if (fact.kind === "ended" && fact.by === "person") expect(text.checked).toMatch(new RegExp(`${fact.total}개 중 ${fact.met}개`));
  });

  it("writes the plan's example kinds as fixed sentences", () => {
    expect(journalText({ kind: "done", role: "자료 점검", seq: 1, outputs: [OK, MISSING], summary: "웹페이지는 다시 확인했고 PDF는 못 읽었습니다.", reviewer: "검토", nextRole: "검토", last: false })).toEqual({
      kind: "step_done", who: "자료 점검(팀원)", title: "1단계 결과",
      checked: "「자료 점검」이 workbench-team done 으로 끝났다고 알렸습니다. 선언한 결과물 1개가 프로젝트 폴더에 있고 해시를 떴습니다: 인계/1-자료 점검.md. 확인하지 못한 결과물: 대조표.md.",
      judgement: "(팀원의 말) 웹페이지는 다시 확인했고 PDF는 못 읽었습니다.", decision: null,
      next: "사람이 「원본 확인 턴」, 「다시 실행」, 「건너뛰기」 중 하나를 고릅니다. 저절로 다시 보내지 않습니다.",
    });
    expect(journalText({ kind: "verdict", role: "검토", seq: 2, reviewedRole: "자료 점검", verdict: "passed", note: null, met: [], unmet: [], nextRole: null, attempt: 1, last: true }).checked)
      .toBe("「검토」가 「자료 점검」의 결과물을 보고 통과 의견을 냈습니다(팀원의 의견입니다).");
  });
});
