// HC-16, measured (0.5.8 unit 51e, ux/briefs/ledger-058-brief.md): ONE scripted stand-in job run on a gateway, with a
// driver that does ONLY what a person must do to get the job finished and counts its own actions. Run it twice, on the
// released 0.5.7 tree and on the 0.5.8 tree, and compare the counts in the same unit (one answer, one press).
//   the job: a team plan with one 「정할 것」 still open at approval (and one the person answers); the Codex member's step
//   hits the engine's 5-hour usage (FAKE_CODEX_RATE_USED=95, resets FAKE_CODEX_RATE_RESET_AT); the member asks the very
//   question the person answered in the plan; one command outside the grant (`make deploy`, held); a finished run (the
//   last step checks both criteria → ended by rule).
//   the driver: polls what the person would see (0.5.7: the proposal and 「지금 · 사람」 = GET /api/bots/runs/waiting;
//   0.5.8: the one list GET /api/bots/cards) and acts only on what waits for the person and cannot go on without them.
//   A usage hold that goes on by itself is waited out (no press, in both trees: 0.5.7 shows it as a card, 0.5.8 as a passage).
// On 0.5.8 it also checks that the ledger's own count equals the driver's (the ledger does not flatter itself), that the
// judgement stops (plan approval, the hold) are still there with their four lines, and that the note got 「## 사람의 장부」.
// Usage (through ux/run-isolated.sh, after `npm run build -w @workbench/host` in the tree whose gateway runs):
//   node scripts/ledger-check.ts 058 <out-dir>
//   LEDGER_HOST_ENTRY=<0.5.7 worktree>/apps/host/dist/host.mjs node scripts/ledger-check.ts 057 <out-dir>
// The stand-in engines are always this tree's (scripts/fixtures/fake-ledger.mjs): the same job on both gateways.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { CardsList, JournalEntry, PersonCard, PersonLedger, ProjectPage, ProjectWrite, ProposalView, RunView, RunWaitingList, Session, Snapshot, TranscriptItem, WorkLedger } from "@workbench/contracts";

const tree = process.argv[2] === "057" ? "057" : "058";
const out = resolve(process.argv[3] ?? join(tmpdir(), `wb-ledger-check-${tree}`)); mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "wb-ledger-"));
const results: boolean[] = [];
const log: string[] = [];
const say = (line: string) => { const stamped = `${new Date().toISOString().slice(11, 19)} ${line}`; log.push(stamped); console.log(stamped); };
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); say(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(250); }
  return false;
};

// ── the driver's own count ───────────────────────────────────────────────────────────────────────
type Unit = "request" | "answered_question" | "decided_card";
const actions: { n: number; unit: Unit; what: string; at: string }[] = [];
async function act<T>(unit: Unit, what: string, work: () => Promise<T>): Promise<T> {
  actions.push({ n: actions.length + 1, unit, what, at: new Date().toISOString() });
  say(`ACTION ${actions.length} [${unit}] ${what}`);
  return work();
}
const observed: string[] = [];
const observe = (line: string) => { if (!observed.includes(line)) { observed.push(line); say(`SEEN ${line}`); } };

// ── the gateway ──────────────────────────────────────────────────────────────────────────────────
let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
const resetAt = Math.floor(Date.now() / 1000) + Number(process.env.LEDGER_RESET_S ?? 100);

async function startGateway() {
  const entry = process.env.LEDGER_HOST_ENTRY ?? "apps/host/dist/host.mjs";
  say(`tree ${tree}, gateway ${entry}, usage resets at +${Number(process.env.LEDGER_RESET_S ?? 100)} s`);
  child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_CODEX_RATE_USED: "95", FAKE_CODEX_RATE_RESET_AT: String(resetAt), FAKE_CODEX_UNIQUE_ITEMS: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const running = child;
  running.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("gateway start timeout")), 60_000);
    running.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway exited: ${code}`)); });
    createInterface({ input: running.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
}
async function stopGateway() {
  const running = child;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill("SIGTERM");
  await exited;
}
const call = async (path: string, method = "GET", body?: unknown) => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  let parsed: unknown = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: response.status, body: parsed };
};
const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
  const result = await call(path, method, body);
  if (result.status >= 300) throw new Error(`${method} ${path}: ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
  return result.body as T;
};
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
const snapshot = () => api<Snapshot>("/api/snapshot");
const turnsEnded = async (id: string) => (await items(id)).filter((item) => item.kind === "turnEnd").length;
const idleAfter = (id: string, count: number) => wait(async () => (await turnsEnded(id)) >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle");
const fourLines = (card: PersonCard) => [card.done, card.stopped, card.kept, card.headline].every((line) => line.trim().length > 10) && card.choices.every((choice) => choice.effect.trim().length > 10) && card.judgement.length > 10 && card.prevents.length > 10;

const TODAY = "메일에서 회신을 찾는다 / 회신을 내려받는다 / 요청표를 연다 / 항목마다 대조한다 / 요청서를 다시 쓴다";
const ANSWERS: Record<string, string> = { latest: "최신 것 하나", today: TODAY };

try {
  await startGateway();
  // The job as the person sets it up (the same words on both trees; making the project is not counted: it is the job).
  const work = await api<{ id: string }>("/api/works", "POST", { title: "HNMR 재도전 준비", cwd: null });
  const page = await api<ProjectPage>(`/api/projects/${work.id}`);
  await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: "# HNMR 재도전 준비\n\n목표: HNMR 측정 재신청 요청서를 완성한다.\n\n시험: 장부\n", baseRevision: page.note.revision });

  // 1. The person asks for a team (one press, the same on both trees; the ledger counts steps inside the job, not the request).
  const started = await act("request", "팀 꾸리기", () => api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true }));
  const creator = started.session.id;
  let turns = 1;
  check("the creator wrote the plan", await idleAfter(creator, turns));
  const proposal = started.proposal.id;
  const current = async () => (await api<ProposalView>(`/api/bots/proposals/${proposal}`)).proposal.revisions.at(-1)!;

  // 2. The 정할 것 the person answers (the creator asks; one stays open: 「결과물 파일 이름」 has a fine recommendation).
  for (;;) {
    const revision = await current();
    const open = revision.openQuestions.filter((question) => !question.answer && ANSWERS[question.id] !== undefined);
    if (!open.length) break;
    const question = open[0]!;
    await act("answered_question", `정할 것에 답함: 「${question.text}」`, () => api(`/api/bots/proposals/${proposal}/answers`, "POST", { questionId: question.id, answer: ANSWERS[question.id], hash: revision.hash }));
    turns += 1;
    if (!(await idleAfter(creator, turns))) { check(`the creator took the answer to 「${question.text}」`, false); break; }
  }
  const approvedRevision = await current();
  writeFileSync(join(out, "plan.json"), JSON.stringify(approvedRevision, null, 2));
  check("one 정할 것 is still open at approval", approvedRevision.openQuestions.filter((question) => !question.answer).length === 1, approvedRevision.openQuestions.map((question) => `${question.id}:${question.answer ?? "(열림)"}`).join(" "));

  // 3. Approval — a judgement stop on both trees.
  if (tree === "057") {
    const first = await act("decided_card", "승인", () => call(`/api/bots/proposals/${proposal}/approve`, "POST", { hash: approvedRevision.hash }));
    check("0.5.7: approving with an open 정할 것 asks again (「답하지 않은 질문이 1개 있습니다…」)", first.status === 409 && JSON.stringify(first.body).includes("답하지 않은 질문이 1개"), JSON.stringify(first.body).slice(0, 200));
    const second = await act("decided_card", "그대로 진행", () => call(`/api/bots/proposals/${proposal}/approve`, "POST", { hash: approvedRevision.hash, proceed: true }));
    check("…「그대로 진행」 approves", second.status === 200, JSON.stringify(second.body).slice(0, 200));
  } else {
    const came = await wait(async () => (await api<CardsList>("/api/bots/cards")).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === proposal));
    const card = (await api<CardsList>("/api/bots/cards")).cards.find((entry) => entry.kind === "plan_approval" && entry.subject.proposalId === proposal)!;
    writeFileSync(join(out, "card-plan.json"), JSON.stringify(card, null, 2));
    check("0.5.8: the plan's approval is still a stop (a card with the four lines); no run before it is decided", came && fourLines(card) && !(await snapshot()).runs?.some((run) => run.workId === work.id), card ? `${card.headline} · ${card.choices.map((choice) => choice.label).join(" / ")}` : "");
    const decided = await act("decided_card", `작전지도 승인(카드: ${card.choices[0]!.label})`, () => call(`/api/bots/cards/${encodeURIComponent(card.id)}/decide`, "POST", { choiceId: "approve", revision: card.revision }));
    check("…one press approves (no second 「그대로 진행」)", decided.status === 200, JSON.stringify(decided.body).slice(0, 200));
  }
  check("a run started", await wait(async () => Boolean((await snapshot()).runs?.some((run) => run.workId === work.id)), 120_000));
  const runId = (await snapshot()).runs!.find((run) => run.workId === work.id)!.id;
  const view = () => api<RunView>(`/api/bots/runs/${runId}`);
  const states = async () => (await view()).run.steps.map((step) => `${step.seq}:${step.state}/${step.attempt}`).join(" ");

  // 4. Until the run is done: act only on what waits for the person and cannot go on without them.
  let holdSeen = false, holdKept = false, usageSeen = false, usageAsCard = false, usageAsPassage = false;
  const deadline = Date.now() + 8 * 60_000;
  while (Date.now() < deadline) {
    const now = await view();
    if (now.run.state === "done" || now.run.state === "cancelled") break;
    for (const step of now.run.steps) if (step.waiting?.kind === "person" && step.waiting.budget?.cause === "usage") { usageSeen = true; observe(`${step.seq}단계 사용 한도로 미뤄짐: ${step.waiting.budget.line}`); }
    if (tree === "057") {
      const waiting = await api<RunWaitingList>(`/api/bots/runs/waiting?workId=${work.id}`);
      for (const item of waiting.person.filter((entry) => entry.runId === runId)) {
        const step = now.run.steps.find((entry) => entry.id === item.stepId);
        if (step?.waiting?.kind === "person" && step.waiting.budget?.cause === "usage") { usageAsCard = true; observe(`0.5.7 「지금 · 사람」에 사용 한도 카드: ${item.line} (보기: ${item.choices?.join(" / ")}) — 저절로 이어 가므로 누르지 않고 기다림`); continue; }
        if (step?.waiting?.kind === "person" && step.waiting.hold) {
          holdSeen = true;
          holdKept ||= step.state === "waiting_person" && step.waiting.hold.request.targets.join(" ") === "make deploy";
          await act("decided_card", `허락 범위 밖 요청 「${step.waiting.hold.request.targets.join(" ")}」 → 이번만 허용`, () => api(`/api/bots/runs/${runId}/steps/${step.id}/answer`, "POST", { choice: "이번만 허용" }));
        } else if (step?.waiting?.kind === "person" && !step.waiting.budget) {
          await act("answered_question", `팀원의 질문에 답함: 「${step.waiting.question}」 → 최신 것 하나`, () => api(`/api/bots/runs/${runId}/steps/${step.id}/answer`, "POST", { answer: "최신 것 하나" }));
        } else observe(`기다리는 것: ${item.kind} ${item.line}`);
        await sleep(500);
      }
      for (const item of [...waiting.check].filter((entry) => entry.runId === runId)) observe(`결과 확인 필요: ${item.line}`);
    } else {
      const list = await api<CardsList>("/api/bots/cards");
      for (const passage of list.passages.filter((entry) => entry.subject.runId === runId)) {
        if (passage.kind === "usage_wait") usageAsPassage = true;
        observe(`0.5.8 통로 ${passage.kind}: ${passage.line}`);
      }
      for (const card of list.cards.filter((entry) => entry.subject.runId === runId)) {
        if (card.kind === "hold") {
          const step = now.run.steps.find((entry) => entry.id === card.subject.stepId);
          holdSeen = true;
          holdKept ||= step?.state === "waiting_person" && fourLines(card) && card.basis.request?.text === "make deploy";
          writeFileSync(join(out, `card-hold-${actions.length + 1}.json`), JSON.stringify(card, null, 2));
          await act("decided_card", `허락 범위 밖 요청 「${card.basis.request?.text ?? ""}」 → 이번만 허용(카드)`, () => api(`/api/bots/cards/${encodeURIComponent(card.id)}/decide`, "POST", { choiceId: "once", revision: card.revision }));
        } else if (card.kind === "question") {
          await act("answered_question", `팀원의 질문에 답함(카드): ${card.headline}`, () => api(`/api/bots/cards/${encodeURIComponent(card.id)}/decide`, "POST", { choiceId: "answer", revision: card.revision, text: "최신 것 하나" }));
        } else observe(`카드 ${card.kind}: ${card.headline}`);
        await sleep(500);
      }
    }
    await sleep(400);
  }
  const final = await view();
  writeFileSync(join(out, "run.json"), JSON.stringify(final, null, 2));
  check("the run finished (ended by rule: both criteria met, last step checked)", final.run.state === "done" && final.run.endedBy === "rule", `${final.run.state} · ${await states()}`);
  check("the Codex step waited for the engine's usage and went on by itself (no press)", usageSeen && final.journal.some((entry) => entry.title.endsWith("· 사용 한도 풀림")), tree === "057" ? `shown as a card in 지금 · 사람: ${usageAsCard}` : `shown as a passage: ${usageAsPassage}`);
  check("the out-of-scope command was held for the person (a judgement stop kept)", holdSeen && holdKept);
  const again = final.journal.some((entry) => entry.title.endsWith("· 앞서 한 답으로 이어 감"));
  check(tree === "057" ? "0.5.7: the member's question the person had answered in the plan was asked again" : "0.5.8: the member's question was answered from the plan's answer (not asked again)",
    tree === "057" ? actions.some((entry) => entry.what.startsWith("팀원의 질문")) : again && !actions.some((entry) => entry.what.startsWith("팀원의 질문")));
  writeFileSync(join(out, "journal.json"), JSON.stringify(await api<JournalEntry[]>(`/api/bots/journal/${work.id}`), null, 2));

  // 5. The count.
  const byUnit = (unit: Unit) => actions.filter((entry) => entry.unit === unit).length;
  const steps = byUnit("answered_question") + byUnit("decided_card");
  say(`COUNT tree ${tree}: driver actions ${actions.length} = request ${byUnit("request")} + answered_question ${byUnit("answered_question")} + decided_card ${byUnit("decided_card")} → steps inside the job (ledger units) ${steps}`);
  const summary: Record<string, unknown> = { tree, actions, byUnit: { request: byUnit("request"), answered_question: byUnit("answered_question"), decided_card: byUnit("decided_card") }, steps, observed, usageSeen, usageAsCard, usageAsPassage };

  if (tree === "058") {
    const ledger = await api<PersonLedger>(`/api/bots/runs/${runId}/ledger`);
    writeFileSync(join(out, "ledger.json"), JSON.stringify(ledger, null, 2));
    say(`LEDGER ${ledger.line}`);
    summary.ledger = { counts: ledger.counts, steps: ledger.steps, waitedMs: ledger.waitedMs, line: ledger.line };
    check("the ledger's own count equals the driver's (answered questions, decided cards, steps)",
      ledger.counts.answered_question === byUnit("answered_question") && ledger.counts.decided_card === byUnit("decided_card") && ledger.steps === steps,
      `ledger ${ledger.counts.answered_question}+${ledger.counts.decided_card}=${ledger.steps} · driver ${byUnit("answered_question")}+${byUnit("decided_card")}=${steps}`);
    check("…what passed without asking is counted apart (the usage wait, the answer from the record)", ledger.items.some((item) => item.kind === "usage_wait") && ledger.items.some((item) => item.kind === "answered_again"), ledger.items.filter((item) => item.unit === "passed").map((item) => item.label).join(" | "));
    const rows = await api<{ runId: string; question: string }[]>("/api/bots/ledger/outside");
    check("the quiet outside row is offered once for the ended run (a passage, not a card)", rows.filter((row) => row.runId === runId).length === 1 && !(await api<CardsList>("/api/bots/cards")).cards.some((card) => card.subject.runId === runId), rows.map((row) => row.question).join(""));
    const notePath = () => api<ProjectPage>(`/api/projects/${work.id}`);
    check("the note got 「## 사람의 장부」 with the run's line", await wait(async () => (await notePath()).note.body?.includes(ledger.line) ?? false, 30_000));
    // After the measurement (not a step the job needed): the person answers the row; the note is rewritten.
    const answered = await api<PersonLedger>(`/api/bots/runs/${runId}/ledger/outside`, "POST", { answer: "none" });
    check("…answered 「없음」 afterwards: the note says it; the row is not offered again", answered.outside.state === "none" && await wait(async () => (await notePath()).note.body?.includes("- **밖에서 손으로 한 일** 없음") ?? false, 30_000) && !(await api<{ runId: string }[]>("/api/bots/ledger/outside")).some((row) => row.runId === runId));
    const body = (await notePath()).note.body ?? "";
    writeFileSync(join(out, "note-ledger-section.md"), body.slice(body.indexOf("## 사람의 장부")));
    writeFileSync(join(out, "work-ledger.json"), JSON.stringify(await api<WorkLedger>(`/api/bots/works/${work.id}/ledger`), null, 2));
  }
  writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  await stopGateway();
  writeFileSync(join(out, "rig-output.txt"), `${log.join("\n")}\n`);
}
const failed = results.filter((ok) => !ok).length;
say(`${results.length - failed}/${results.length} passed`);
writeFileSync(join(out, "rig-output.txt"), `${log.join("\n")}\n`);
process.exit(failed ? 1 : 0);
