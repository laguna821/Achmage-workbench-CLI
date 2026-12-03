import type { EvidenceRef, JournalKind } from "@workbench/contracts";
import { OVERRULE_DECISION } from "./limit-rules.ts";
import { line } from "./run-text.ts";

// The work journal's sentences (0.5.7 B7, plan § 2.5 / § 3.9). `checked` (확인한 내용) and `next` (다음 단계) are
// written by the GATEWAY from state with the fixed patterns below — a table from (kind, state facts) to sentence, no
// model — so a sentence never says more than the state proves (AC-18):
//   - "준비했다" never becomes "보냈다": 「전달했습니다」 only for a request the conversation took as a turn; a queued one
//     says it waits; a lost answer says the result is unknown; nothing here ever says 보냈다 (no outside effect is made);
//   - "업체가 끝났다고 했다" never becomes "검증했다": the member's `done` is 「끝났다고 알렸습니다」, a reply after a wait is
//     what arrived, a review's verdict is that reviewer's opinion; the word 검증 is never used;
//   - "읽지 못했다" never becomes "문제없다": a missing output says 「확인하지 못했습니다」 and the step is not complete;
//   - "봇이 제안했다" never becomes "사람이 정했다": `decision` (사람의 결정) only for what a PERSON did here.
// `judgement` (판단) is the member's own words (`done --summary`, `verdict --note`, its question, its lesson), marked so.

export type Delivery = "turn" | "queued" | "unknown" | "refused";
export type OutputFact = { path: string; sha256: string | null; problem: string | null };

export type JournalFact =
  | { kind: "run_started"; title: string; steps: number; criteria: number; team: string }
  | { kind: "dispatched"; role: string; seq: number; stepKind: "work" | "review" | "verify"; attempt: number; delivery: Delivery; why: "first" | "retry" | "rework" | "check"; line?: string | null }
  | { kind: "done"; role: string; seq: number; outputs: OutputFact[]; summary: string | null; reviewer: string | null; nextRole: string | null; last: boolean;
      /** 0.5.8 53c (A2): the hand-over's basis counts line (「근거: 확인 3 · 해석 2 · 아직 모름 1」), when the run has a 쓰임. */ basis?: string | null }
  | { kind: "verdict"; role: string; seq: number; reviewedRole: string; verdict: "passed" | "rework"; note: string | null; met: { n: number; evidence: string[] }[]; unmet: number[]; nextRole: string | null; attempt: number; last: boolean }
  | { kind: "asked"; role: string; seq: number; question: string; choices: number }
  | { kind: "held"; role: string; seq: number; title: string }
  | { kind: "waits"; tool?: boolean; role: string; seq: number; awaited: string; until: number | null; key: boolean; folder: string | null }
  | { kind: "answered"; role: string; seq: number; answer: string; hold: "once" | "add" | "deny" | null; delivery: Delivery | "turn_continues" }
  | { kind: "resumed"; role: string; seq: number; signal: "person" | "time" | "hub" | "folder"; until: number | null; file: string | null; note: string | null; delivery: Delivery }
  | { kind: "needs_check"; role: string; seq: number; cause: "lost" | "restart" | "no_done" | "outputs" | "check"; missing: OutputFact[] }
  | { kind: "failed"; role: string; seq: number; engineLine: string | null; refused: boolean }
  | { kind: "person"; action: "retry" | "skip" | "check_turn"; role: string; seq: number; attempt: number; delivery: Delivery | null }
  | { kind: "tick"; n: number; text: string; state: "met" | "unmet"; evidence: string | null }
  | { kind: "lesson"; role: string; seq: number; text: string; expert: string | null }
  | { kind: "ended"; by: "rule" | "person"; met: number; total: number; lastVerified: boolean }
  | { kind: "disbanded" }
  /** 0.5.7 B5: the grant's budget refused a step's request; nothing was sent. */
  | { kind: "budget"; role: string; seq: number; line: string; /** 0.5.7 F1: another limit held it (absent: the budget). */ cause?: "usage" | "repeat" }
  /** The person pressed 이어서 하기 after the budget allowed it again. */
  | { kind: "budget_continue"; role: string; seq: number; delivery: Delivery }
  /** 0.5.7 F1: the person pressed 이어서 하기 while the limit still held: that one request went past it. */
  | { kind: "budget_overrule"; role: string; seq: number; delivery: Delivery; line: string; cause: "budget" | "usage" | "repeat" }
  /** 0.5.7 F1: the engine's usage freed and the held request went by itself. */
  | { kind: "usage_freed"; role: string; seq: number; delivery: Delivery }
  /** 0.5.8 Z2 (rule 10): a member asked what the person had already answered; answered from that record (nothing asked). */
  | { kind: "answered_again"; role: string; seq: number; question: string; answer: string; from: "run" | "plan" }
  /** 0.5.8 B5: the person paused the run (멈춤) — the line says what stays as it is. */
  | { kind: "paused"; line: string }
  /** 0.5.8 B5: the person let the paused run go on (이어 가기). */
  | { kind: "unpaused"; since: number }
  /**
   * 0.5.8 53c (E5): a rule step — Workbench made the receiver's form itself with a bundled converter (no engine turn), or
   * the converter refused (`line`, its own words; the step needs checking, it is never done).
   */
  | { kind: "converted"; role: string; seq: number; form: string; ok: boolean; line: string | null; tool: string | null;
      made: { from: string; fromRevision: number | null; to: string; toRevision: number | null; warnings: number }[] }
  /** 0.5.8 53c (C2): the person marked a final result 「이 결과로 넘긴다」 (a run whose 쓰임 is 남에게 넘김 · 바깥으로). */
  | { kind: "handed"; seq: number; role: string; name: string; revision: number | null }
  /** 0.5.8 B1 (53a): the person took the step over; `interrupted`: the member's turn was stopped; `draft`: what it had made. */
  | { kind: "taken_over"; role: string; seq: number; interrupted: boolean; draft: string[]; attempt: number; why: string | null }
  /** 0.5.8 B1: the person's result became the step's result (a work step's files, or a review's opinion). */
  | { kind: "handed_in"; role: string; seq: number; outputs: OutputFact[]; summary: string | null; verdict: "passed" | "rework" | null; reviewer: string | null; nextRole: string | null; last: boolean }
  /** 0.5.8 B1: the person gave the taken-over step back to its member. */
  | { kind: "given_back"; role: string; seq: number; attempt: number; why: string | null }
  /** 0.5.8 B2: the person corrected the hand-over document this step left (revision from → to). */
  | { kind: "handover_edited"; role: string; seq: number; path: string; from: number | null; to: number; why: string | null; nextRole: string | null; nextStarted: boolean }
  /** 0.5.8 B2: the next step had started with the earlier revision — the person's choice. */
  | { kind: "handover_choice"; role: string; seq: number; choice: "again" | "keep"; path: string; to: number; delivery: Delivery | null; /** The grant's budget line it went past (the person's decision). */ overLimit?: string | null }
  /** 0.5.8 B4: the same step again with the person's sentence. `setBack`: later steps set back to wait (their results kept). */
  | { kind: "again"; role: string; seq: number; attempt: number; note: string; why: string | null; delivery: Delivery; setBack: number[]; /** The grant's budget line it went past (the person's decision). */ overLimit?: string | null }
  /** 0.5.8 B4: an earlier attempt's result restored as the step's result. */
  | { kind: "restored"; role: string; seq: number; restored: number; attempt: number; why: string | null; setBack: number[] }
  /** 0.5.8 53b: a member put up a draft of something that goes outside (Workbench sent nothing). */
  | { kind: "drafted"; role: string; seq: number; what: string; to: string; subject: string; revision: number; /** Review F1 / F4 / F5: the card's warning lines. */ warnings?: string[] }
  /**
   * 0.5.8 53b: the person's decision on a draft. `handed`: 「내가 보낸다」 — handed to the person's own channel, not yet sent;
   * `sent`: 「보냈음」 — the PERSON says they sent it; `declined`: 「보내지 않기」; `rewrite`: 「고쳐서 다시」 with one line.
   */
  | { kind: "outward"; action: "handed" | "sent" | "declined" | "rewrite"; role: string; seq: number; what: string; to: string; subject: string; revision: number; line: string | null; reply: boolean; delivery: Delivery | null };

export type JournalText = { kind: JournalKind; who: string; title: string; checked: string; judgement: string | null; decision: string | null; next: string | null };

const PERSON = "사람";
/** Whether the last Hangul syllable of a word has a final consonant (이 / 가, 을 / 를). */
const batchim = (word: string) => { const code = word.trim().codePointAt(word.trim().length - 1) ?? 0; return code >= 0xac00 && code <= 0xd7a3 ? (code - 0xac00) % 28 !== 0 : false; };
/** 「역할」이 / 「검토」가 */
export const who = (role: string) => { const name = line(role, 40); return `「${name}」${batchim(name) ? "이" : "가"}`; };
const member = (role: string) => `${line(role, 40)}(팀원)`;
const pad = (value: number) => String(value).padStart(2, "0");
/** A date as the journal writes it (local time): 12-20. */
export const day = (at: number) => { const date = new Date(at); return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; };
const files = (outputs: readonly OutputFact[]) => outputs.map((output) => line(output.path, 200)).join(", ");
/** The member's own words, marked as theirs. */
const words = (text: string | null | undefined, limit = 600) => (text && text.trim() ? `(팀원의 말) ${line(text, limit)}` : null);

/** 0.5.8 53a: a person's own redo went past the grant's budget — once, as the person's decision; the grant unchanged. */
const overLimit = (text: string | null | undefined) => (text ? ` 허락 범위의 한도(「${line(text, 300)}」)를 넘겨 사람의 결정으로 한 번 보냈습니다(허락 범위는 그대로).` : "");

/** 0.5.8 53a: the person's optional one line of why, as a decision ends with it. */
const why = (text: string | null | undefined) => (text && text.trim() ? ` — 왜: ${line(text, 200)}` : "");

const deliveryLine = (delivery: Delivery, what: string, role: string) => {
  switch (delivery) {
    case "turn": return `${what}을 「${line(role, 40)}」 대화에 전달했습니다.`;
    case "queued": return `${what}을 「${line(role, 40)}」 대화의 대기 줄에 넣었습니다. 아직 전달되지 않았습니다.`;
    case "unknown": return `${what}을 전달했는지 결과를 받지 못했습니다. 다시 보내지 않았습니다.`;
    case "refused": return `${what}이 대화에 들어가지 못했습니다.`;
  }
};

/** The delivery of the request that lets the member go on, when there was one. */
const deliveryLineOrNull = (delivery: Delivery | null, role: string) => (delivery ? deliveryLine(delivery, "이어 가는 요청", role) : null);

const CHECK_NEXT = "사람이 「원본 확인 턴」, 「다시 실행」, 「건너뛰기」 중 하나를 고릅니다. 저절로 다시 보내지 않습니다.";

/** The sentences of one journal entry from the facts of one transition. */
export function journalText(fact: JournalFact): JournalText {
  switch (fact.kind) {
    case "run_started":
      return { kind: "provisioned", who: line(fact.team, 60), title: `일감 시작 · ${line(fact.title, 80)}`,
        checked: `승인한 작전지도로 일감을 만들었습니다: 단계 ${fact.steps}개, 완료 기준 ${fact.criteria}개.`,
        judgement: null, decision: null, next: fact.steps ? "1단계 요청을 보냅니다." : "단계가 없어 시작할 것이 없습니다." };
    case "dispatched": {
      const what = fact.why === "check" ? `${fact.seq}단계 원본 확인 요청` : `${fact.seq}단계 요청(시도 ${fact.attempt})`;
      let checked = deliveryLine(fact.delivery, what, fact.role);
      if (fact.delivery === "turn" || fact.delivery === "queued") checked += " 일을 끝냈는지는 아직 모릅니다.";
      if (fact.delivery === "refused" && fact.line) checked += ` 남은 줄: 「${line(fact.line, 300)}」`;
      const next = fact.delivery === "unknown" ? CHECK_NEXT
        : fact.delivery === "refused" ? "사람이 다시 실행하거나 건너뛸 수 있습니다."
        : fact.why === "check" ? "팀원이 이미 한 일을 알려 오면 사람이 다음을 정합니다."
        : fact.stepKind === "work" ? "팀원이 workbench-team done 으로 알리면 Workbench가 결과물이 실제로 있는지 확인합니다."
        : "팀원이 workbench-team verdict 로 검토 의견을 내기를 기다립니다.";
      return { kind: fact.delivery === "refused" ? "failed" : fact.delivery === "unknown" ? "needs_check" : "step_started", who: member(fact.role),
        title: fact.why === "check" ? `${fact.seq}단계 원본 확인` : `${fact.seq}단계 시작`, checked, judgement: null, decision: null, next };
    }
    case "done": {
      const found = fact.outputs.filter((output) => output.sha256 && !output.problem);
      const missing = fact.outputs.filter((output) => !output.sha256 || output.problem);
      let checked = `${who(fact.role)} workbench-team done 으로 끝났다고 알렸습니다.`;
      checked += found.length ? ` 선언한 결과물 ${found.length}개가 프로젝트 폴더에 있고 해시를 떴습니다: ${files(found)}.` : " 선언한 결과물이 없습니다.";
      if (missing.length) checked += ` 확인하지 못한 결과물: ${files(missing)}.`;
      if (fact.basis) checked += ` 인계 문서의 ${line(fact.basis, 80)}.`;
      const next = missing.length ? CHECK_NEXT
        : fact.reviewer ? `${who(fact.reviewer)} 결과물을 검토합니다. 그 의견이 나오기 전에는 확인됨으로 두지 않습니다.`
        : fact.last ? "검토 단계가 없는 마지막 단계라 확인됨으로 둡니다. 완료 기준을 확인합니다."
        : `검토 단계가 없는 단계라 확인됨으로 두고, 다음 단계 「${line(fact.nextRole ?? "다음 팀원", 40)}」에 요청을 보냅니다.`;
      return { kind: "step_done", who: member(fact.role), title: `${fact.seq}단계 결과`, checked, judgement: words(fact.summary), decision: null, next };
    }
    case "verdict": {
      const said = fact.verdict === "passed" ? "통과 의견" : "다시 작업 의견";
      let checked = `${who(fact.role)} 「${line(fact.reviewedRole, 40)}」의 결과물을 보고 ${said}을 냈습니다(팀원의 의견입니다).`;
      for (const entry of fact.met) checked += ` 완료 기준 ${entry.n}번은 충족이라고 표시했습니다(근거: ${entry.evidence.length ? entry.evidence.map((path) => line(path, 200)).join(", ") : "없음"}).`;
      for (const n of fact.unmet) checked += ` 완료 기준 ${n}번은 미충족이라고 표시했습니다.`;
      const next = fact.verdict === "rework" ? `${who(fact.reviewedRole)} 다시 작업합니다(시도 ${fact.attempt}).`
        : fact.last ? "마지막 단계였습니다. 완료 기준이 모두 충족이면 일감이 끝나고, 아니면 사람이 정합니다."
        : `다음 단계 「${line(fact.nextRole ?? "다음 팀원", 40)}」에 요청을 보냅니다.`;
      return { kind: fact.verdict === "passed" ? "verified" : "step_done", who: member(fact.role), title: `${fact.seq}단계 검토 의견`, checked, judgement: words(fact.note), decision: null, next };
    }
    case "asked":
      return { kind: "waiting", who: member(fact.role), title: `${fact.seq}단계 · 사람에게 질문`,
        checked: `${who(fact.role)} 사람에게 질문을 남겼습니다${fact.choices ? `(보기 ${fact.choices}개)` : ""}. 답이 올 때까지 이 단계는 멈춰 있습니다.`,
        judgement: words(fact.question, 500), decision: null, next: "사람이 답하면 그 답을 팀원 대화에 보내고 같은 단계를 이어 갑니다." };
    case "held":
      return { kind: "held", who: member(fact.role), title: `${fact.seq}단계 · 허락 범위 밖`,
        checked: `「${line(fact.role, 40)}」의 요청 하나가 허락 범위 밖이라 실행하지 않았습니다: 「${line(fact.title, 200)}」.`,
        judgement: null, decision: null, next: "사람이 「이번만 허용」, 「범위에 추가」, 「거절」 중 하나를 고르면 이어 갑니다." };
    case "waits": {
      if (fact.tool) return { kind: "waiting", who: member(fact.role), title: `${fact.seq}단계 · 도구 복구 대기`,
        checked: line(fact.awaited, 300), judgement: null, decision: null, next: "도구가 복구되면 사용자가 같은 단계에서 다시 시도할 수 있습니다." };
      const until = fact.until ? ` ${day(fact.until)}까지 기다리고, 그날이 되면 회신이 없어도 한 번 이어 갑니다.` : "";
      const ends = ["사람이 「회신 옴」을 누름", ...(fact.until ? ["정한 날짜가 됨"] : []), ...(fact.key ? ["열쇠가 맞는 전달이 옴"] : []), ...(fact.folder ? ["지켜보는 폴더에 파일이 생김"] : [])];
      return { kind: "waiting", who: member(fact.role), title: `${fact.seq}단계 · 회신 기다림`,
        checked: `${who(fact.role)} 바깥 회신을 기다리겠다고 했습니다. 기다리는 것: 「${line(fact.awaited, 300)}」.${until}`,
        judgement: null, decision: null, next: `${ends.join(" · ")} 중 하나가 일어나면 한 번만 이어 갑니다.` };
    }
    case "answered": {
      const decision = fact.hold ? `${fact.hold === "once" ? "이번만 허용" : fact.hold === "add" ? "범위에 추가" : "거절"}(사람이 고름)` : `질문에 답함(사람): ${line(fact.answer, 600)}`;
      const checked = fact.delivery === "turn_continues" ? "사람의 선택을 승인 중개에 돌려주었습니다. 팀원의 턴이 이어집니다."
        : deliveryLine(fact.delivery, fact.hold ? "사람의 선택" : "사람의 답", fact.role);
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 사람의 ${fact.hold ? "선택" : "답"}`, checked, judgement: null, decision,
        next: fact.delivery === "unknown" ? CHECK_NEXT : `${who(fact.role)} 같은 단계를 이어 갑니다.` };
    }
    case "resumed": {
      const how = fact.signal === "person" ? "사람이 「회신 옴」을 눌렀습니다."
        : fact.signal === "time" ? `기다리기로 한 날짜(${fact.until ? day(fact.until) : "정한 날"})가 되었습니다. 회신이 왔는지는 확인하지 않았습니다.`
        : fact.signal === "hub" ? "외부 사건 수신함에 열쇠가 맞는 전달이 왔습니다. 그 내용은 아직 대조하지 않았습니다."
        : `지켜보던 폴더에 파일이 생겼습니다: ${line(fact.file ?? "", 200)}. 그 내용은 아직 대조하지 않았습니다.`;
      return { kind: "resumed", who: fact.signal === "person" ? PERSON : member(fact.role), title: `${fact.seq}단계 · 기다림 끝`,
        checked: `${how} ${deliveryLine(fact.delivery, "이어 가는 요청", fact.role)}`,
        judgement: null,
        decision: fact.signal === "person" ? `회신이 왔다고 표시함(사람)${fact.note ? `: ${line(fact.note, 400)}` : ""}` : null,
        next: fact.delivery === "unknown" ? CHECK_NEXT : "회신에 끝났다고 적혀 있어도, 요청한 항목과 실제 자료를 대조한 뒤에야 끝난 것으로 봅니다." };
    }
    case "needs_check": {
      const checked = fact.cause === "lost" ? `「${line(fact.role, 40)}」 대화에 보낸 ${fact.seq}단계 요청의 결과를 받지 못했습니다. 다시 보내지 않았습니다.`
        : fact.cause === "restart" ? `앱이 다시 시작될 때 ${fact.seq}단계가 진행 중이었습니다. 결과를 확인하지 못해 다시 보내지 않았습니다.`
        : fact.cause === "no_done" ? `${fact.seq}단계의 턴이 끝났지만 workbench-team 으로 끝났다는 알림이 없었습니다(한 번 되물었습니다). 끝난 것으로 표시하지 않았습니다.`
        : fact.cause === "check" ? `원본 확인 턴이 끝났지만 끝났다는 알림이 없었습니다. 끝난 것으로 표시하지 않았습니다.`
        : `${who(fact.role)} 끝났다고 알렸지만 확인하지 못한 결과물이 있습니다: ${files(fact.missing)}. 끝난 것으로 표시하지 않았습니다.`;
      return { kind: "needs_check", who: member(fact.role), title: `${fact.seq}단계 · 결과 확인 필요`, checked, judgement: null, decision: null, next: CHECK_NEXT };
    }
    case "failed":
      return { kind: "failed", who: member(fact.role), title: `${fact.seq}단계 · 실패`,
        checked: `${fact.refused ? `${fact.seq}단계 요청이 대화에 들어가지 못했습니다.` : `${fact.seq}단계의 턴이 끝나지 못했습니다.`}${fact.engineLine ? ` 남은 줄: 「${line(fact.engineLine, 300)}」` : ""}`,
        judgement: null, decision: null, next: "사람이 다시 실행하거나 건너뛸 수 있습니다." };
    case "person": {
      const decision = fact.action === "retry" ? `${fact.seq}단계를 다시 실행하기로 함(사람, 시도 ${fact.attempt})`
        : fact.action === "skip" ? `${fact.seq}단계를 건너뛰기로 함(사람)` : `${fact.seq}단계에 원본 확인 턴을 보내기로 함(사람)`;
      const checked = fact.delivery ? deliveryLine(fact.delivery, fact.action === "check_turn" ? "원본 확인 요청" : `${fact.seq}단계 요청(시도 ${fact.attempt})`, fact.role)
        : fact.action === "retry" ? `${fact.seq}단계는 규칙 단계라 팀원에게 보내지 않고 Workbench가 다시 합니다(시도 ${fact.attempt}).`
        : `${fact.seq}단계는 건너뜀으로 두었습니다. 그 단계의 결과물은 확인하지 않았습니다.`;
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 사람의 결정`, checked, judgement: null, decision,
        next: fact.delivery === "unknown" ? CHECK_NEXT : fact.action === "skip" ? "다음 단계로 넘어갑니다." : fact.action === "check_turn" ? "팀원이 이미 한 일을 알려 오면 사람이 다음을 정합니다." : "팀원이 끝났다고 알리면 결과물을 다시 확인합니다." };
    }
    case "tick":
      return { kind: "decided", who: PERSON, title: `완료 기준 ${fact.n}번`,
        checked: `사람이 완료 기준 ${fact.n}번(「${line(fact.text, 300)}」)을 ${fact.state === "met" ? "충족" : "미충족"}으로 표시했습니다.${fact.evidence ? ` 근거: ${line(fact.evidence, 200)}.` : ""}`,
        judgement: null, decision: `완료 기준 ${fact.n}번 ${fact.state === "met" ? "충족" : "미충족"}(사람)`, next: null };
    case "lesson":
      return { kind: "lesson", who: member(fact.role), title: `${fact.seq}단계 · 교훈 후보`,
        checked: fact.expert ? `${who(fact.role)} 교훈 후보를 남겨 전문가 「${line(fact.expert, 60)}」의 기억 후보로 올렸습니다. 사람이 반영을 눌러야 기억에 들어갑니다.`
          : `${who(fact.role)} 교훈 후보를 남겼습니다. 기억에 넣지는 않았습니다.`,
        judgement: words(fact.text, 500), decision: null, next: null };
    case "budget":
      if (fact.cause === "usage") return { kind: "held", who: member(fact.role), title: `${fact.seq}단계 · 사용 한도`,
        checked: `엔진의 사용 한도가 거의 차서 ${fact.seq}단계 요청을 보내지 않았습니다: 「${line(fact.line, 300)}」.`,
        judgement: null, decision: null, next: "사용 한도가 풀리면 그 요청을 저절로 한 번 보냅니다. 그 전에 사람이 「이어서 하기」를 누르면 한도를 넘겨 한 번 보내고, 「여기까지」를 누르면 일감을 끝냅니다." };
      if (fact.cause === "repeat") return { kind: "held", who: member(fact.role), title: `${fact.seq}단계 · 같은 요청 반복`,
        checked: `같은 일이 되풀이되어 ${fact.seq}단계 요청을 보내지 않았습니다: 「${line(fact.line, 300)}」.`,
        judgement: null, decision: null, next: "사람이 「이어서 하기」를 누르면 그 요청을 한 번 더 보냅니다. 「여기까지」를 누르면 일감을 끝냅니다." };
      return { kind: "held", who: member(fact.role), title: `${fact.seq}단계 · 허락 범위의 한도`,
        checked: `허락 범위의 한도에 걸려 ${fact.seq}단계 요청을 보내지 않았습니다: 「${line(fact.line, 300)}」.`,
        judgement: null, decision: null, next: "사람이 「이어서 하기」를 누르면 한도 안이면 그 요청을 한 번 보내고, 아직 한도에 걸려 있으면 사람의 결정으로 그 요청 하나만 한도를 넘겨 보냅니다(허락 범위는 그대로). 「여기까지」를 누르면 일감을 끝냅니다." };
    case "budget_overrule":
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 사람의 결정`,
        checked: `${fact.cause === "usage" ? "사용 한도" : fact.cause === "repeat" ? "같은 요청 반복" : "허락 범위의 한도"}(「${line(fact.line, 300)}」)에 걸린 요청을 사람이 한 번 더 보내도록 했습니다. ${deliveryLine(fact.delivery, `${fact.seq}단계 요청`, fact.role)}`,
        judgement: null, decision: `${OVERRULE_DECISION}(사람)`, next: `다음 요청은 한도를 다시 확인합니다.${fact.delivery === "unknown" ? ` ${CHECK_NEXT}` : ""}` };
    case "usage_freed":
      return { kind: "decided", who: "Workbench", title: `${fact.seq}단계 · 사용 한도 풀림`, checked: `사용 한도가 풀려 미뤄 둔 ${fact.seq}단계 요청을 이어 갑니다. ${deliveryLine(fact.delivery, `${fact.seq}단계 요청`, fact.role)}`,
        judgement: null, decision: null, next: fact.delivery === "unknown" ? CHECK_NEXT : `${who(fact.role)} 단계를 이어 갑니다.` };
    case "budget_continue":
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 사람의 결정`, checked: deliveryLine(fact.delivery, `${fact.seq}단계 요청`, fact.role),
        judgement: null, decision: "이어서 하기(사람)", next: fact.delivery === "unknown" ? CHECK_NEXT : `${who(fact.role)} 단계를 이어 갑니다.` };
    case "answered_again":
      return { kind: "decided", who: "Workbench", title: `${fact.seq}단계 · 앞서 한 답으로 이어 감`,
        checked: `${who(fact.role)} 사람이 이미 답한 것을 다시 물어, 그 답을 보냈습니다(${fact.from === "plan" ? "작전지도의 정할 것에 한 답" : "이 일감에서 한 답"}). 사람에게 다시 묻지 않았습니다.`,
        judgement: words(fact.question, 500), decision: null, next: `다른 답이 필요하면 「${line(fact.role, 40)}」 대화에 적거나 일감을 멈출 수 있습니다. 앞서 한 답: ${line(fact.answer, 400)}` };
    case "paused":
      return { kind: "decided", who: PERSON, title: "일감 멈춤", checked: line(fact.line, 400), judgement: null, decision: "멈춤(사람)", next: "「이어 가기」를 누르기 전에는 어느 단계에도 새 요청을 보내지 않습니다." };
    case "unpaused":
      return { kind: "decided", who: PERSON, title: "일감 이어 가기", checked: `${day(fact.since)}에 멈춘 일감을 이어 갑니다. 멈춘 동안 끝난 턴의 결과와 온 회신을 이제 넘깁니다. 결과를 모르는 단계는 다시 보내지 않습니다.`, judgement: null, decision: "이어 가기(사람)", next: null };
    case "converted": {
      const form = line(fact.form.toUpperCase(), 10);
      if (!fact.ok) return { kind: "needs_check", who: "Workbench", title: `${fact.seq}단계 · ${form}로 바꾸지 못함`,
        checked: `Workbench가 규칙 단계로 ${form}를 만들지 못했습니다${fact.tool ? `(${line(fact.tool, 60)})` : ""}: 「${line(fact.line ?? "", 400)}」 끝난 것으로 표시하지 않았습니다.`,
        judgement: null, decision: null, next: "사람이 「다시 실행」이나 「건너뛰기」를 고릅니다. 저절로 다시 하지 않습니다." };
      const made = fact.made.map((entry) => `「${line(entry.from, 120)}」${entry.fromRevision !== null ? ` ${entry.fromRevision}판` : ""} → 「${line(entry.to, 120)}」${entry.toRevision !== null ? ` ${entry.toRevision}판` : ""}${entry.warnings ? `(알림 ${entry.warnings}개)` : ""}`).join(", ");
      return { kind: "step_done", who: "Workbench", title: `${fact.seq}단계 · ${form}로 바꿈`,
        checked: `Workbench가 규칙 단계로 ${fact.tool ? `${line(fact.tool, 60)}를 써서 ` : ""}${made}를 만들었습니다. 엔진에 요청하지 않았습니다. 받는 쪽의 꼴로 바뀐 파일이지, 누가 내용을 본 것은 아닙니다.`,
        judgement: null, decision: null, next: "바뀐 파일은 프로젝트의 문서로 남고, 그 탭에서 열립니다." };
    }
    case "handed": {
      const shown = `「${line(fact.name, 120)}」${fact.revision !== null ? ` ${fact.revision}판` : ""}`;
      return { kind: "decided", who: PERSON, title: `결과 넘김 · 「${line(fact.name, 80)}」`,
        checked: `사람이 ${fact.seq}단계 「${line(fact.role, 40)}」의 결과 ${shown}을 내 이름으로 넘길 결과로 표시했습니다. Workbench는 보내는 일을 하지 않았습니다.`,
        judgement: null, decision: `이 결과로 넘긴다(사람): ${shown}`, next: null };
    }
    case "taken_over": {
      const draft = fact.draft.length ? ` 그때까지 팀원이 만든 것(${fact.draft.map((path) => line(path, 200)).join(", ")})은 이전 시도로 남겼고, 사람은 그것에서 시작할 수 있습니다.` : " 팀원이 만든 것은 없었습니다.";
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 사람이 직접 함`,
        checked: `사람이 「${line(fact.role, 40)}」의 ${fact.seq}단계를 넘겨받았습니다(시도 ${fact.attempt}).${fact.interrupted ? " 팀원의 턴을 멈췄습니다." : ""}${draft}`,
        judgement: null, decision: `사람이 이 단계를 직접 함${why(fact.why)}`, next: "사람이 결과를 넣으면 다음 단계가 그것을 받습니다. 끝내기 전에는 「팀원에게 다시 맡기기」로 돌려줄 수 있습니다." };
    }
    case "handed_in": {
      if (fact.verdict) {
        return { kind: fact.verdict === "passed" ? "verified" : "step_done", who: PERSON, title: `${fact.seq}단계 결과(사람)`,
          checked: `사람이 ${fact.seq}단계 「${line(fact.role, 40)}」를 직접 보고 ${fact.verdict === "passed" ? "통과" : "다시 작업"} 의견을 냈습니다(사람의 판단입니다).`,
          judgement: null, decision: `${fact.verdict === "passed" ? "통과" : "다시 작업"}(사람이 직접 봄)${fact.summary ? `: ${line(fact.summary, 400)}` : ""}`,
          next: fact.verdict === "rework" ? "앞 작업 단계를 다시 합니다." : fact.last ? "마지막 단계였습니다. 완료 기준이 모두 충족이면 일감이 끝나고, 아니면 사람이 정합니다." : `다음 단계 「${line(fact.nextRole ?? "다음 팀원", 40)}」에 요청을 보냅니다.` };
      }
      const found = fact.outputs.filter((output) => output.sha256 && !output.problem);
      const checked = `사람이 직접 한 결과를 ${fact.seq}단계의 결과로 넣었습니다. ${found.length ? `결과물 ${found.length}개가 프로젝트 폴더에 있고 해시를 떴습니다: ${files(found)}.` : "결과물이 없습니다."}`;
      const next = fact.reviewer ? `${who(fact.reviewer)} 이 결과를 검토합니다. 그 의견이 나오기 전에는 확인됨으로 두지 않습니다.`
        : fact.last ? "마지막 단계라 확인됨으로 둡니다. 완료 기준을 확인합니다."
        : `다음 단계 「${line(fact.nextRole ?? "다음 팀원", 40)}」가 사람의 결과를 받습니다.`;
      return { kind: "step_done", who: PERSON, title: `${fact.seq}단계 결과(사람)`, checked, judgement: null, decision: `사람이 직접 한 결과를 넣음${fact.summary ? `: ${line(fact.summary, 400)}` : ""}`, next };
    }
    case "given_back":
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 팀원에게 다시 맡김`,
        checked: `사람이 넘겨받았던 ${fact.seq}단계를 「${line(fact.role, 40)}」에게 돌려주었습니다(시도 ${fact.attempt}). 사람이 하던 것은 이전 시도로 남았습니다.`,
        judgement: null, decision: `팀원에게 다시 맡김(사람)${why(fact.why)}`, next: `${who(fact.role)} 이 단계를 새 시도로 다시 합니다.` };
    case "handover_edited": {
      const from = fact.from !== null ? `${fact.from}판 → ` : "→ ";
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 인계 문서 고침`,
        checked: `사람이 ${fact.seq}단계 「${line(fact.role, 40)}」의 인계 문서 ${line(fact.path, 200)}를 고쳐 ${fact.to}판으로 저장했습니다. 앞 판은 문서의 판 기록에 그대로 있습니다.`,
        judgement: null, decision: `사람이 고침(${from}${fact.to}판)${why(fact.why)}`,
        next: fact.nextStarted ? `다음 단계 「${line(fact.nextRole ?? "다음 팀원", 40)}」는 이미 앞 판으로 시작했습니다. 사람이 「고친 판으로 이 단계 다시」 또는 「그대로 두기」를 고릅니다. 저절로 다시 보내지 않습니다.`
          : `다음 단계 「${line(fact.nextRole ?? "다음 팀원", 40)}」의 요청이 ${fact.to}판을 가리킵니다.` };
    }
    case "handover_choice":
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 고친 인계 문서`,
        checked: fact.choice === "again" ? `${fact.seq}단계를 고친 인계 문서 ${line(fact.path, 200)}(${fact.to}판)로 다시 합니다. 앞 판으로 한 시도는 이전 시도로 남았습니다.${overLimit(fact.overLimit)}${fact.delivery ? ` ${deliveryLine(fact.delivery, `${fact.seq}단계 요청`, fact.role)}` : ""}`
          : `${fact.seq}단계는 앞 판으로 한 그대로 둡니다. 고친 ${fact.to}판은 문서에 남아 있습니다.`,
        judgement: null, decision: fact.choice === "again" ? `고친 판(${fact.to}판)으로 이 단계 다시(사람)` : "앞 판으로 한 그대로 둠(사람)",
        next: fact.delivery === "unknown" ? CHECK_NEXT : null };
    case "again": {
      const back = fact.setBack.length ? ` 뒤 단계(${fact.setBack.map((n) => `${n}단계`).join(", ")})는 다시 차례를 기다립니다(그 결과는 이전 시도로 남음).` : "";
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 사람의 말로 다시`,
        checked: `사람의 말을 붙여 ${fact.seq}단계를 다시 합니다(시도 ${fact.attempt}). 앞 시도의 결과는 이전 시도로 남았습니다.${back}${overLimit(fact.overLimit)} ${deliveryLine(fact.delivery, `${fact.seq}단계 요청(시도 ${fact.attempt})`, fact.role)}`,
        judgement: null, decision: `이 단계 다시(사람): ${line(fact.note, 400)}${why(fact.why)}`,
        next: fact.delivery === "unknown" ? CHECK_NEXT : "팀원이 끝났다고 알리면 결과물을 다시 확인합니다." };
    }
    case "restored": {
      const back = fact.setBack.length ? ` 뒤 단계(${fact.setBack.map((n) => `${n}단계`).join(", ")})는 다시 차례를 기다립니다(그 결과는 이전 시도로 남음).` : "";
      return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 이전 결과로 되돌림`,
        checked: `시도 ${fact.restored}의 결과를 ${fact.seq}단계의 결과로 되돌렸습니다(시도 ${fact.attempt}). 되돌리기 전의 결과도 이전 시도로 남았습니다.${back}`,
        judgement: null, decision: `시도 ${fact.restored}의 결과로 되돌림(사람)${why(fact.why)}`, next: "다음 단계가 되돌린 결과를 받습니다." };
    }
    case "drafted":
      return { kind: "waiting", who: member(fact.role), title: `${fact.seq}단계 · 보낼 초안`,
        checked: `${who(fact.role)} 바깥으로 보낼 ${fact.what} 초안을 올렸습니다(판 ${fact.revision}). 받는 사람: ${line(fact.to, 300) || "(적지 않음)"} · 제목: 「${line(fact.subject, 200)}」. Workbench는 아무것도 보내지 않았습니다.${fact.warnings?.length ? ` 주의: ${fact.warnings.map((entry) => line(entry, 300)).join(" / ")}` : ""}`,
        judgement: null, decision: null, next: "사람이 카드에서 읽고 「내가 보낸다」 · 「고쳐서 다시」 · 「보내지 않기」 중 하나를 고릅니다. 보내는 것은 사람이 자기 메일 · 메신저로 직접 합니다." };
    case "outward": {
      const what = `${fact.what}, 받는 사람 ${line(fact.to, 300) || "(적지 않음)"}`;
      const sentTo = deliveryLineOrNull(fact.delivery, fact.role);
      switch (fact.action) {
        case "handed":
          return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 보낼 초안`, checked: `사람이 초안(판 ${fact.revision}, 제목 「${line(fact.subject, 200)}」)을 자기 메일 · 메신저로 보내려고 넘겨받았습니다. 보냈는지는 아직 모릅니다. Workbench는 보내지 않습니다.`,
            judgement: null, decision: `내가 보낸다(사람이 고름): ${what}`, next: "사람이 「보냈음」을 누르기 전에는 보낸 것으로 적지 않습니다." };
        case "sent":
          return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 보낼 초안`, checked: `사람이 「보냈음」을 눌렀습니다: 초안 판 ${fact.revision}(제목 「${line(fact.subject, 200)}」)을 사람이 직접 보냈다고 알렸습니다. Workbench는 보내지 않았고, 보냈다는 것은 사람의 말입니다.${sentTo ? ` ${sentTo}` : ""}`,
            judgement: null, decision: `사람이 보냄(${what})`, next: fact.reply ? "회신을 기다립니다. 회신이 오면 사람이 「회신 옴」을 누릅니다." : `${who(fact.role)} 같은 단계를 이어 갑니다.` };
        case "declined":
          return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 보낼 초안`, checked: `사람이 초안(판 ${fact.revision})을 보내지 않기로 했습니다. 아무것도 보내지 않았습니다.${sentTo ? ` ${sentTo}` : ""}`,
            judgement: null, decision: `보내지 않기(사람이 고름): ${what}`, next: `${who(fact.role)} 보내지 않고 같은 단계를 이어 갑니다.` };
        case "rewrite":
          return { kind: "decided", who: PERSON, title: `${fact.seq}단계 · 보낼 초안`, checked: `사람이 초안(판 ${fact.revision})을 고쳐 달라고 했습니다. 아무것도 보내지 않았습니다.${sentTo ? ` ${sentTo}` : ""}`,
            judgement: null, decision: `고쳐서 다시(사람이 고름): ${line(fact.line ?? "", 400)}`, next: `${who(fact.role)} 고친 초안을 새 판으로 올리면 다시 카드로 묻습니다.` };
      }
    }
    case "disbanded":
      return { kind: "disbanded", who: "Workbench", title: "일감 멈춤", checked: "팀이 해산되어 일감을 멈췄습니다. 그때 진행 중이던 단계의 결과는 확인하지 않았습니다.", judgement: null, decision: null, next: null };
    case "ended": {
      const checked = fact.by === "rule"
        ? `완료 기준 ${fact.total}개가 모두 충족으로 표시되었고 마지막 단계가 확인됨입니다. 일감을 끝냈습니다.`
        : `사람이 「여기까지」로 일감을 끝냈습니다. 완료 기준 ${fact.total}개 중 ${fact.met}개가 충족으로 표시되어 있습니다.${fact.lastVerified ? "" : " 마지막 단계는 확인됨이 아닙니다."}`;
      return { kind: "ended", who: fact.by === "person" ? PERSON : "Workbench", title: "일감 끝", checked, judgement: null, decision: fact.by === "person" ? "여기까지(사람)" : null, next: null };
    }
  }
}

/** Names a person knows for what an entry points at (a document's title, a conversation's name); absent: none is shown. */
export type EvidenceNames = { document?: (artifactId: string) => string | null; session?: (sessionId: string) => string | null };

/**
 * The evidence line under an entry: what a person can open, by the name they know it by — never a hash or an id (those
 * stay in the entry's evidence in the table, where the gateway compares them).
 */
export function evidenceLine(evidence: readonly EvidenceRef[], names: EvidenceNames = {}): string | null {
  const named = (name: string | null | undefined) => (name && name.trim() ? ` 「${line(name, 60)}」` : "");
  const parts = evidence.map((ref) => {
    switch (ref.kind) {
      case "file": return `파일 \`${line(ref.path, 200).replace(/`/g, "'")}\``;
      case "document": return `문서${named(names.document?.(ref.artifactId))}${ref.revision !== null ? ` ${ref.revision}판` : ""}`;
      case "item": return `대화${named(names.session?.(ref.sessionId))}`;
      case "url": return `주소 ${line(ref.url, 200)}`;
      case "external": return `${line(ref.system, 40)} ${line(ref.ref, 120)}`;
    }
  });
  return parts.length ? [...new Set(parts)].join(" · ") : null;
}
