import { describe, expect, it } from "vitest";
import {
  STOP_KIND_LIST,
  type Case, type MemoryCandidate, type PermissionRequest, type PersonCard, type ProposalRevision, type StepState, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";
import { caseCard, grantLineWord, memoryCard, placeWord, planCard, runCards, widenCard, withdrawCard } from "./card-build.ts";
import { outwardCard } from "./outward-text.ts";
import { amendCard, inflightCard, shortenCard } from "./amend-cards.ts";

// 0.5.8 unit 51f: the basis says each thing ONCE (plan § 4 rule 4; the owner: "숫자를 줄이겠다고 판단할 일을 한꺼번에
// 쏟아붓는 것은 이 식의 조건을 어기는 것이다"). Generated over every stop kind and the shapes a run can take: no basis line
// repeats another basis line, the headline or a sentence of the four lines (normalised); no line carries a bracketed internal
// code or a tool's own name; an absolute path inside the project never appears (only the request verbatim may hold one,
// because what the engine would run is what is judged); no counters row repeats 「끝난 것」.

const ROOT = "/var/tmp/wb-run-x/works/339e2578-9f02";
const OUT = "/home/someone/공유/업체";
const scrub = (text: string) => text;
const AT = 1_000_000;

function step(seq: number, over: Partial<WorkflowStep> = {}): WorkflowStep {
  return { id: `s${seq}`, runId: "r1", seq, memberId: `m${seq}`, kind: "work", instruction: `${seq}단계 할 일: 회신과 요청표를 대조한다`, handsOver: [], state: "pending", attempt: 1, commandId: null, sessionId: `sess${seq}`,
    waiting: null, outputs: [], summary: null, verdict: null, startedAt: null, endedAt: null, role: seq === 1 ? "자료 점검" : seq === 2 ? "정리" : "검토", requestId: null, sent: 0, ...over };
}

function run(current: Partial<WorkflowStep> | null, over: Partial<WorkflowRun> = {}): WorkflowRun {
  const first = step(1, { state: "verified", outputs: [{ path: `${ROOT}/인계/1단계.md`, artifactId: null, sha256: "a".repeat(64), handover: true }, { path: `${ROOT}/대조표.md`, artifactId: null, sha256: "b".repeat(64), handover: false }] });
  const second = current ? step(2, { outputs: [{ path: `${ROOT}/대조표.md`, artifactId: null, sha256: "c".repeat(64), handover: false }], ...current }) : step(2, { state: "verified" });
  const third = current ? step(3) : step(3, { state: "verified" });
  return { id: "r1", workId: "w1", teamId: "t1", proposalId: "p1", title: "회신 대조", goal: "요청서를 완성한다", state: "running",
    doneCriteria: [{ id: "c1", text: "요청표 3개 항목이 대조됨", state: current ? "open" : "unmet", evidence: [], checkedBy: current ? null : "verify" }, { id: "c2", text: "업체에 보낼 글", state: "met", evidence: [], checkedBy: "person" }],
    steps: [first, second, third], createdAt: AT, updatedAt: AT + 10, endedAt: null, ...over };
}

const LONG = `업체가 보낸 회신에서 ${"항목 이름이 요청표와 다르게 적힌 줄이 여럿 있습니다. ".repeat(6)}어느 쪽 이름으로 맞출까요?`;
const command = (line: string, cwd = ROOT): PermissionRequest => ({ kind: "command", targets: [line], title: line.split(" ")[0]!, detail: null, cwd, tool: "Bash" });
const person = (extra: Record<string, unknown> = {}) => ({ kind: "person" as const, question: "빠진 항목을 넣을까요?", askedAt: AT + 5, cardItemId: "card-1", ...extra });
const hold = (requests: PermissionRequest[], message: string) => person({ question: "허락 범위 밖", choices: ["이번만 허용", "범위에 추가", "거절"], hold: { id: `h${requests.length}`, grantId: "g1", rule: "outside:command", message, request: requests[0]! } });
const budget = (cause: "budget" | "repeat", line: string) => person({ question: "한도", choices: ["이어서 하기", "여기까지"], budget: { line, why: "rework", from: "pending" as StepState, text: null, checking: null, ...(cause !== "budget" ? { cause, until: AT + 99 } : {}) } });

/** Every shape of a run that makes a card: (label, current step or null = all done, held requests of the turn). */
const RUNS: [string, Partial<WorkflowStep> | null, PermissionRequest[] | null][] = [
  ["a hold of one command in the project folder", { state: "waiting_person", waiting: hold([command("make deploy")], "허락 범위에 없는 요청입니다: make deploy") }, [command("make deploy")]],
  ["a hold whose detail is the command again (as the Claude adapter sends it)", { state: "waiting_person", waiting: hold([{ ...command("make deploy"), detail: "make deploy" }], "허락 범위에 없는 요청입니다: make deploy") }, [{ ...command("make deploy"), detail: "make deploy" }]],
  ["a hold whose detail says more", { state: "waiting_person", waiting: hold([{ ...command("make deploy"), detail: "배포 전 시험" }], "허락 범위에 없는 요청입니다: make deploy") }, [{ ...command("make deploy"), detail: "배포 전 시험" }]],
  ["a hold of a command in a sub-folder", { state: "waiting_person", waiting: hold([command("make report", `${ROOT}/자료`)], "허락 범위에 없는 요청입니다: make report") }, [command("make report", `${ROOT}/자료`)]],
  ["a hold whose command names a project path", { state: "waiting_person", waiting: hold([command(`cat ${ROOT}/대조표.md`)], `허락 범위에 없는 요청입니다: cat ${ROOT}/대조표.md`) }, [command(`cat ${ROOT}/대조표.md`)]],
  ["a hold of several requests (inside and outside)", { state: "waiting_person", waiting: hold([command("make deploy")], "허락 범위에 없는 요청입니다: make deploy 외 2건") },
    [command("make deploy"), { kind: "edit", targets: [`${ROOT}/out/요청표.md`], title: "write", detail: null, tool: "Edit" }, { kind: "edit", targets: [`${OUT}/보낼글.md`], title: "write", detail: null, tool: "Edit" }]],
  ["a hold of a file outside the project", { state: "waiting_person", waiting: hold([{ kind: "edit", targets: [`${OUT}/보낼글.md`], title: "write", detail: null, tool: "Edit" }], `허락 범위에 없는 요청입니다: ${OUT}/보낼글.md`) }, null],
  ["a short question with picks", { state: "waiting_person", waiting: person({ choices: ["넣기", "빼기"] }) }, null],
  ["a long question", { state: "waiting_person", waiting: person({ question: LONG }) }, null],
  ["the grant's budget", { state: "waiting_person", waiting: budget("budget", "오늘 팀원에게 보낼 수 있는 요청 수(5번)를 다 썼습니다.") }, null],
  ["a repeat", { state: "waiting_person", waiting: budget("repeat", "같은 요청이 세 번 되풀이되었습니다. 고리처럼 도는 것 같아 보내지 않았습니다.") }, null],
  ["needs_check", { state: "needs_check", problem: "앱이 다시 시작될 때 진행 중이었습니다.", endedAt: AT + 7, requestId: "wf.r1.s2.1" }, null],
  ["needs_check with a long problem in the project folder", { state: "needs_check", problem: `${ROOT}/대조표.md 를 쓰다 멈췄습니다. ${"결과를 받지 못했습니다. ".repeat(12)}`, checking: { requestId: "x", readOnly: true }, endedAt: AT + 7 }, null],
  ["failed", { state: "failed", problem: "엔진이 멈췄습니다.", endedAt: AT + 7 }, null],
  ["failed three times", { state: "failed", problem: "엔진이 멈췄습니다.", attempt: 3, endedAt: AT + 7 }, null],
  ["every step done, a criterion open", null, null],
];

const REVISION: ProposalRevision = {
  hash: "h".repeat(64), at: AT, by: { kind: "person" }, kind: "team_in_project", targetWorkId: "w1", title: "HNMR 팀", why: "재도전", understanding: [], goal: "요청서", doneCriteria: ["대조됨"], properties: {},
  roles: [{ name: "자료 점검", provider: "claude", duty: "", reads: "", skills: [], leaves: "", when: "", humanDecides: "", linksTo: "" }],
  steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [] }],
  grant: { files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } },
  readiness: [], openQuestions: [{ id: "a", text: "범위?", recommended: "좁게" }],
};
const CASE: Case = { id: "k1", identity: "i", title: "학회 마감 변경", summary: "마감이 12월 20일로 당겨졌습니다", impact: "high", deadline: AT + 86_400_000,
  sources: [{ kind: "url", ref: "https://example.org/cfp", version: "v2", readAt: AT }, { kind: "document", ref: "학회 안내.md", version: "3", readAt: AT }],
  discoveries: [{ expertId: "e1", sessionId: "x", itemId: null, at: AT }], state: "open", workId: null, proposalId: null, snoozedUntil: null, offeredVersions: [], createdAt: AT, updatedAt: AT, closedAt: null, filings: 2 };

/** Every card the builders make, labelled; together they cover every stop kind of the registry. */
function everyCard(): [string, PersonCard][] {
  const out: [string, PersonCard][] = [];
  for (const [label, current, held] of RUNS) {
    const made = runCards({ run: run(current), work: "HNMR 재도전 준비", member: () => null, scrub, folder: ROOT,
      heldRequests: () => held, document: (path) => (path === `${ROOT}/대조표.md` ? { name: "대조표.md", revision: 2 } : path === `${ROOT}/인계/1단계.md` ? { name: "1-자료 점검.md", revision: 2 } : null) });
    for (const card of made.cards) out.push([label, card]);
  }
  out.push(["plan", planCard({ proposalId: "p1", workId: "w1", work: "HNMR", number: 2, revision: REVISION, plan: "# 작전지도\n\n## 목표\n요청서\n## 단계\n1. 대조", readiness: [{ id: "r", label: "엔진", detail: null, fix: null, ok: false }], at: AT, scrub })]);
  out.push(["case", caseCard({ entry: CASE, experts: () => "학술 비서", canPropose: true, at: AT, scrub })]);
  const candidates: MemoryCandidate[] = [1, 2].map((n) => ({ id: `c${n}`, expertId: "e1", text: `배운 줄 ${n}`, evidence: [], by: { kind: "person" }, state: "offered", at: AT + n, decidedAt: null }));
  out.push(["memory", memoryCard({ expertId: "e1", expert: "MFT 연구", candidates, scrub })]);
  out.push(["widen", widenCard({ grantId: "g1", key: "k", work: "HNMR", workId: "w1", request: command("make deploy"), records: [5, 4, 3, 2, 1].map((n) => ({ at: AT + n, line: `12월 ${n}일 오후 3:0${n} 이번만 허용(사람)` })), scrub, folder: ROOT })]);
  out.push(["withdraw a command", withdrawCard({ grantId: "g1", key: "k2", work: "HNMR", workId: "w1", field: "commands", entry: "exact:[자료] make a", since: AT, lastUsed: null, days: 30, scrub, folder: ROOT })]);
  out.push(["withdraw a path", withdrawCard({ grantId: "g1", key: "k3", work: "HNMR", workId: "w1", field: "write", entry: `tree:${ROOT}/out`, since: AT, lastUsed: AT + 3 * 86_400_000, days: 31, scrub, folder: ROOT })]);
  // 0.5.8 53b: a member's draft, open and handed over.
  const draft = { id: "od-1", revision: 2, hash: "h".repeat(32), runId: "r1", stepId: "s2", workId: "w1", sessionId: "sess2", madeBy: { role: "정리", seq: 2 }, kind: "mail" as const,
    to: ["vendor@example.org", "담당자 김"], subject: "견적 요청", body: "안녕하세요.\n견적을 부탁드립니다.\n첨부를 보세요.", format: "markdown" as const,
    attachments: [{ name: "견적.md", path: "자료/견적.md", sha256: "d".repeat(64), bytes: 120, revision: 3 }], reply: true, state: "open" as const, at: AT, handed: null, later: 0 };
  out.push(["outward open", outwardCard({ draft, phase: "open", work: "HNMR", run: "회신 대조", step: "2단계 「정리」", earlier: 1, files: [], scrub })]);
  out.push(["outward handed", outwardCard({ draft: { ...draft, state: "handed", handed: { place: "telegram", at: AT + 1 } }, phase: "handed", work: "HNMR", run: "회신 대조", step: "2단계 「정리」", earlier: 1, files: [], scrub })]);
  // 0.5.8 55a: the amended plan's approval, the in-flight choice, 「더 짧게」.
  const preview = { proposalId: "p2", entrance: "amend" as const, hash: "h".repeat(64), runId: "r1", teamId: "t1", grantRevision: 1, state: "open" as const, line: "승인하면 남은 단계가 바뀝니다.", inFlight: [], membersAdded: [], membersRemoved: [],
    changes: [{ kind: "finished" as const, seq: 1, newSeq: 1, role: "자료 점검", old: "대조", new: "대조", line: "1단계 「자료 점검」: 그대로(끝난 단계는 다시 돌지 않습니다)" }, { kind: "instruction" as const, seq: 2, newSeq: 2, role: "검토", old: "근거 확인", new: "근거와 빠진 항목 확인", line: "지시: 2단계 「검토」 \"근거 확인\" → \"근거와 빠진 항목 확인\"" }],
    plan: ["완료 기준 추가: 빠진 항목이 없다"], grant: { widening: ["묻지 않는 명령: pandoc --version"], narrowing: [] } };
  out.push(["amend approval", amendCard({ proposalId: "p2", workId: "w1", work: "HNMR", runTitle: "회신 대조", number: 2, revision: REVISION, plan: "# 작전지도\n\n## 목표\n요청서\n## 단계\n1. 대조", preview, paused: false, at: AT, scrub, folder: ROOT })]);
  const stepAt = { id: "s2", runId: "r1", seq: 2, memberId: "m2", kind: "review" as const, instruction: "근거 확인", handsOver: [], state: "running" as const, attempt: 1, commandId: "wf.r1.s2.1", sessionId: "sess2", waiting: null, outputs: [], summary: null, verdict: null, startedAt: AT, endedAt: null, role: "검토" };
  out.push(["amend in flight", inflightCard({ proposalId: "p2", workId: "w1", work: "HNMR", runId: "r1", runTitle: "회신 대조", number: 2, revisionTitle: "HNMR 팀", steps: [{ step: stepAt, line: preview.changes[1]!.line }], at: AT, scrub, folder: ROOT })]);
  out.push(["shorten", shortenCard({ offer: { id: "o1", runId: "r1", workId: "w1", teamId: "t1", planHash: "h", state: "open", createdAt: AT, updatedAt: AT, proposalId: null, items: [{ key: "untouched:x", source: "untouched", seq: 2, role: "검토", what: "2단계 「검토」 — 근거 확인", record: "지난 3번 모두 손대지 않고 지나감" }, { key: "format:y", source: "format_only", seq: 3, role: "정리", what: "3단계 「정리」 — 표 맞추기", record: "앞 단계(「대조」)의 꼴만 고치는 단계입니다(왜 있는가: 서식을 맞춘다)" }] }, work: "HNMR", runTitle: "회신 대조", scrub, folder: ROOT })]);
  return out;
}

/** Normalised for comparison: NFC, spaces folded, closing marks and a short leading label ("단계의 할 일: ") removed. */
const norm = (text: string) => {
  const flat = text.normalize("NFC").replace(/\s+/g, " ").trim();
  const unlabelled = flat.replace(/^[^:]{1,14}:\s+/, "");
  return unlabelled.replace(/[\s.?!…。]+$/u, "").trim();
};
const sentences = (text: string) => text.split(/(?<=[.?!])\s+/).map(norm).filter(Boolean);

/** The basis as statements a person reads (each line of the screen once). The plan's lines are the 작전지도 itself. */
function statements(card: PersonCard): { what: string; text: string }[] {
  const { basis } = card;
  return [
    ...(basis.request ? [{ what: "request", text: basis.request.text }] : []),
    ...(basis.rule ? [{ what: "rule", text: basis.rule }] : []),
    ...basis.places.map((text) => ({ what: "place", text })),
    ...basis.documents.map((doc) => ({ what: "document", text: `${doc.name}${doc.revision !== null ? ` · ${doc.revision}판` : ""}` })),
    // 0.5.8 55a: the amended plan's card carries the 작전지도 too (after its 바뀌는 것 and grant lines).
    ...(card.kind === "plan_approval" ? [] : card.kind === "amend_approval" ? basis.lines.slice(0, basis.lines.indexOf("")).map((text) => ({ what: "line", text })) : basis.lines.map((text) => ({ what: "line", text }))),
  ];
}

const INTERNAL = [/\((?:outside|budget|usage|repeat|engine|needs_check|grant)[^)]*\)/i, /\[(?:Bash|Edit|Write|Read|WebFetch|mcp[^\]]*)\]/, /\bBash\b/, /\bexact:\[/, /\btree:\//, /\bneeds_check\b/];

describe("the basis says each thing once (generated over every kind)", () => {
  const cards = everyCard();

  it("covers every stop kind of the registry", () => {
    expect([...new Set(cards.map(([, card]) => card.kind))].sort()).toEqual([...STOP_KIND_LIST].sort());
  });

  it.each(cards)("%s: no basis line repeats another, the headline or the four lines", (_label, card) => {
    const said = statements(card);
    const keys = said.map((entry) => entry.text.normalize("NFC").replace(/\s+/g, " ").trim().replace(/[\s.?!…]+$/u, ""));
    // 1. each basis statement once
    expect(new Set(keys).size, JSON.stringify(said)).toBe(keys.length);
    // 2. nothing the four lines already say (a sentence of 끝난 것 / 지금 멈춘 것 / 그만두면 지켜지는 것, or contained in one)
    const four = [card.done, card.stopped, card.kept].flatMap(sentences);
    for (const entry of said) {
      const key = norm(entry.text);
      for (const sentence of four) {
        expect(sentence === key, `${entry.what} 「${entry.text}」 = four-line 「${sentence}」`).toBe(false);
        if (key.length >= 8) expect(sentence.includes(key), `${entry.what} 「${entry.text}」 inside four-line 「${sentence}」`).toBe(false);
      }
      // the headline is the notification's first line: it may name the request (shown once on the PC: the web hides the
      // request block when the headline holds it whole); nothing else of the basis repeats it
      if (entry.what !== "request" && key.length >= 8) expect(norm(card.headline).includes(key), `${entry.what} 「${entry.text}」 inside the headline`).toBe(false);
    }
    // 3. the four lines do not say the same sentence twice among themselves
    expect(new Set(four).size, four.join(" | ")).toBe(four.length);
    // 4. no counters row: what 「끝난 것」 states is not counted again
    expect(card.basis.counts).toEqual([]);
  });

  it.each(cards)("%s: no bracketed internal code, no tool name, no absolute path inside the project", (_label, card) => {
    const { request, ...rest } = card.basis;
    const shown = JSON.stringify({ headline: card.headline, done: card.done, stopped: card.stopped, kept: card.kept, basis: { ...rest, request: request ? { ...request, text: null } : null }, choices: card.choices.map((choice) => [choice.label, choice.effect]) });
    for (const pattern of INTERNAL) expect(shown, `${pattern}`).not.toMatch(pattern);
    // the headline may quote the request verbatim (as the request field does); everything else is relative to the project
    const withoutRequest = request ? shown.split(request.text).join("") : shown;
    expect(withoutRequest).not.toContain(ROOT);
  });

  it("a place inside the project reads relative to it; an outside place in full; the request stays verbatim", () => {
    const byLabel = new Map(cards);
    const deploy = byLabel.get("a hold of one command in the project folder")!;
    expect(deploy.basis.request).toEqual({ kind: "command", text: "make deploy", cwd: null, tool: null });
    expect(deploy.basis.places).toEqual(["프로젝트 폴더"]);
    expect(deploy.basis.rule).toBe("허락 범위 밖 — 승인한 허락 범위에 이 명령 줄이 없습니다.");
    expect(deploy.basis.lines).toEqual([]);
    expect(deploy.basis.documents).toEqual([{ name: "1-자료 점검.md", revision: 2 }, { name: "대조표.md", revision: 2 }]);
    expect(byLabel.get("a hold of a command in a sub-folder")!.basis.places).toEqual(["프로젝트 폴더/자료"]);
    expect(byLabel.get("a hold whose detail is the command again (as the Claude adapter sends it)")!.basis.lines).toEqual([]);
    expect(byLabel.get("a hold whose detail says more")!.basis.lines).toEqual(["덧붙인 말: 배포 전 시험"]);
    // particles follow the role's last syllable (「자료 점검」이, 「정리」가)
    expect(deploy.headline).toMatch(/^2단계 「정리」가 허락 범위 밖의 명령 실행을 하려다 멈췄습니다: make deploy$/);
    expect(deploy.stopped.startsWith("2단계 「정리」와 그 뒤 단계가")).toBe(true);
    expect(byLabel.get("a hold whose command names a project path")!.basis.request!.text).toBe(`cat ${ROOT}/대조표.md`);
    // a file request IS its place: the request names it once (outside the project, in full); no second place line
    const outside = byLabel.get("a hold of a file outside the project")!;
    expect([outside.basis.request!.text, outside.basis.places]).toEqual([`${OUT}/보낼글.md`, []]);
    const several = byLabel.get("a hold of several requests (inside and outside)")!;
    expect(several.basis.lines).toEqual(["같은 턴에 함께 멈춘 요청 2건:", "2. 파일 변경: 프로젝트 폴더/out/요청표.md", `3. 파일 변경: ${OUT}/보낼글.md`]);
    expect(several.choices[0]!.effect).toContain("이 요청 3건");
    // a sibling folder that merely starts with the same letters is not the project
    expect(placeWord(`${ROOT}-old/a.md`, ROOT)).toBe(`${ROOT}-old/a.md`);
    expect(grantLineWord("commands", "exact:[.] make report")).toBe("make report (프로젝트 폴더에서, 이 줄 그대로)");
    expect(grantLineWord("write", `tree:${ROOT}/out`, ROOT)).toBe("프로젝트 폴더/out 아래 전부");
  });

  it("a long text the headline had to shorten is in the basis in full, once", () => {
    const long = new Map(cards).get("a long question")!;
    expect(long.headline.endsWith("…")).toBe(true);
    expect(long.basis.lines.filter((line) => line.includes("어느 쪽 이름으로 맞출까요?"))).toHaveLength(1);
    const short = new Map(cards).get("a short question with picks")!;
    expect(short.basis.lines.join("\n")).not.toContain("빠진 항목을 넣을까요?");
    expect(short.basis.lines.join("\n")).not.toContain("넣기 / 빼기");
  });
});
