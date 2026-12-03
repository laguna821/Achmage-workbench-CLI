// The person's cards end to end (0.5.8 unit 51a, ux/briefs/stops-058-brief.md) with the built gateway and the stand-in
// engines (fake-claude.mjs / fake-codex.mjs with fake-creator.mjs and fake-team.mjs; no network, no browser):
//   1. a project whose note asks the stand-in creator for steps that run commands outside the grant (「시험: 범위 밖 실행」);
//      팀 꾸리기 → the person answers → the plan's approval is a card in GET /api/bots/cards and is approved through it;
//   2. the Codex stand-in reports its 5-hour usage at 95 %: the review step is held for the usage — a PASSAGE (it goes on
//      by itself), never a card; 「지금 보내기」 on the passage lets it go (a removed stop no longer waits);
//   3. a step runs `make deploy` outside the grant → the hold card from /api/bots/cards carries the command verbatim and
//      the four lines; a stale revision answers 409 「바뀌었습니다. 다시 확인해 주세요.」; decided from "telegram" (the rig
//      route stands in for the messenger adapter's decideFrom call) → the journal says where; the same revision again is
//      the same result;
//   4. 멈춤 right after: the running turn finishes, nothing is handed over; the gateway is killed (SIGKILL) while paused →
//      started again: still paused, nothing sent; 이어 가기 → the next step goes.
// Usage (through ux/run-isolated.sh, after `npm run build -w @workbench/host`):
//   node scripts/stops-check.ts <out-dir>
// One PASS/FAIL line per check; exits 1 when any failed. Writes cards-*.json, journal.json, host logs.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { CardDecision, CardsList, JournalEntry, PersonCard, ProjectPage, ProjectWrite, ProposalView, RunView, Session, Snapshot, TranscriptItem, WorkflowStep } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-stops-check")); mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "wb-stops-"));
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Waits for the condition, bounded generously (a slow, shared machine). */
const wait = async (what: () => boolean | Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await what()) return true; await sleep(200); }
  return false;
};

let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;

async function startGateway(label: string) {
  child = spawn(process.execPath, [process.env.STOPS_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_CODEX_RATE_USED: "95", WORKBENCH_CARDS_RIG: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const running = child;
  running.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, `host-${label}.log`), data, { flag: "a" }));
  ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("gateway start timeout")), 60_000);
    running.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway exited: ${code}`)); });
    createInterface({ input: running.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  console.log(`gateway (${label}) pid ${running.pid} on ${new URL(ready.url).host}`);
}

async function stopGateway(signal: NodeJS.Signals) {
  const running = child;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill(signal);
  await exited;
  console.log(`gateway ${running.pid} stopped (${signal})`);
}

const call = async (path: string, method = "GET", body?: unknown) => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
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
const cards = () => api<CardsList>("/api/bots/cards");
const fourLines = (card: PersonCard) => [card.done, card.stopped, card.kept, card.headline].every((line) => line.trim().length > 10) && card.choices.every((choice) => choice.effect.trim().length > 10) && card.judgement.length > 10 && card.prevents.length > 10;

let runId = "";
const view = () => api<RunView>(`/api/bots/runs/${runId}`);
const stepBy = async (instruction: string): Promise<WorkflowStep | undefined> => (await view()).run.steps.find((step) => step.instruction === instruction);
const states = async () => (await view()).run.steps.map((step) => `${step.seq}:${step.state}/${step.attempt}`).join(" ");
const DEPLOY = "시험 실행: make deploy";

try {
  await startGateway("first");

  // 1. A project; 팀 꾸리기; the person answers; the approval is a card.
  const work = await api<{ id: string }>("/api/works", "POST", { title: "HNMR 재도전 준비", cwd: null });
  let page = await api<ProjectPage>(`/api/projects/${work.id}`);
  page = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: "# HNMR 재도전 준비\n\n목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.\n\n시험: 범위 밖 실행\n", baseRevision: page.note.revision })).page;
  const started = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  await idleAfter(started.session.id, 1);
  const first = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  await api(`/api/bots/proposals/${started.proposal.id}/answers`, "POST", { questionId: "end", answer: "수정 완료 확인까지", hash: first.proposal.revisions.at(-1)!.hash });
  await idleAfter(started.session.id, 2);
  const planCard = await wait(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.basis.lines.some((line) => line.includes(DEPLOY))));
  const plan = (await cards()).cards.find((card) => card.kind === "plan_approval")!;
  writeFileSync(join(out, "cards-plan.json"), JSON.stringify(plan, null, 2));
  check("the plan's approval is a card with the four lines and the whole plan as its basis", planCard && fourLines(plan) && plan.choices.map((choice) => choice.id).join() === "approve,snooze,decline" && plan.choices[0]!.label === "승인", plan.headline);
  const approved = await api<CardDecision>(`/api/bots/cards/${encodeURIComponent(plan.id)}/decide`, "POST", { choiceId: "approve", revision: plan.revision });
  check("…approved through the card from the PC", approved.place === "pc" && approved.line.includes("승인했습니다"), approved.line);
  check("a run started", await wait(async () => Boolean((await snapshot()).runs?.some((run) => run.workId === work.id))));
  runId = (await snapshot()).runs!.find((run) => run.workId === work.id)!.id;

  // 2. The Codex review step is held for the usage: a passage, not a card; 지금 보내기 lets it go.
  for (let round = 1; round <= 2; round += 1) {
    const held = await wait(async () => (await cards()).passages.some((entry) => entry.kind === "usage_wait" && entry.subject.runId === runId));
    const list = await cards();
    if (round === 1) writeFileSync(join(out, "cards-usage.json"), JSON.stringify(list, null, 2));
    const passage = list.passages.find((entry) => entry.kind === "usage_wait")!;
    check(`usage (round ${round}): the held review is a passage that goes on by itself, no card waits for the person`, held && !list.cards.some((card) => card.subject.runId === runId) && passage.line.includes("저절로 이어 갑니다"), `${await states()} · ${passage?.line ?? ""}`);
    const now = await call(`/api/bots/cards/${encodeURIComponent(passage.id)}/decide`, "POST", { choiceId: "now", revision: passage.revision });
    check(`…「지금 보내기」 sends it now (round ${round})`, now.status === 200, JSON.stringify(now.body).slice(0, 200));
  }

  // 3. The out-of-scope command is held: the card carries it verbatim; stale → 409; decided from Telegram.
  const holdCame = await wait(async () => (await cards()).cards.some((card) => card.kind === "hold" && card.subject.runId === runId), 180_000);
  const listed = await cards();
  writeFileSync(join(out, "cards-hold.json"), JSON.stringify(listed, null, 2));
  const hold = listed.cards.find((card) => card.kind === "hold")!;
  check("the held command is a card from /api/bots/cards with the command verbatim", holdCame && hold.basis.request?.text === "make deploy" && hold.basis.rule?.includes("허락 범위 밖") === true, `${await states()} · ${JSON.stringify(hold?.basis.request)}`);
  check("…and the four lines, an effect per choice", Boolean(hold) && fourLines(hold) && hold.choices.map((choice) => choice.id).join() === "once,add,deny", hold ? `${hold.done} / ${hold.stopped} / ${hold.kept}` : "");
  const stale = await call("/api/bots/cards/rig/decide", "POST", { place: "telegram", cardId: hold.id, choiceId: "once", revision: "0".repeat(32) });
  check("a stale revision answers 409 「바뀌었습니다. 다시 확인해 주세요.」", stale.status === 409 && JSON.stringify(stale.body).includes("바뀌었습니다. 다시 확인해 주세요."), JSON.stringify(stale.body));
  const decided = await call("/api/bots/cards/rig/decide", "POST", { place: "telegram", cardId: hold.id, choiceId: "once", revision: hold.revision });
  const twice = await call("/api/bots/cards/rig/decide", "POST", { place: "telegram", cardId: hold.id, choiceId: "deny", revision: hold.revision });
  check("decided from Telegram; the same revision again is the same result", decided.status === 200 && (decided.body as CardDecision).place === "telegram" && twice.status === 200 && (twice.body as CardDecision).again === true && (twice.body as CardDecision).choiceId === "once", JSON.stringify(twice.body).slice(0, 200));

  // 4. 멈춤 right after: the turn that runs finishes, nothing more is sent; killed while paused; 이어 가기.
  const paused = await api<RunView>(`/api/bots/runs/${runId}/pause`, "POST", {});
  check("멈춤: the run says what stays as it is", Boolean(paused.pause?.line.startsWith("멈춘 동안: 끝난 단계")), paused.pause?.line ?? "");
  const journal = await api<JournalEntry[]>(`/api/bots/journal/${work.id}`);
  writeFileSync(join(out, "journal.json"), JSON.stringify(journal, null, 2));
  check("the journal's 사람의 결정 says the choice and where it was made", journal.some((entry) => entry.decision === "이번만 허용(사람이 고름) · 텔레그램에서 정함"), journal.filter((entry) => entry.decision).map((entry) => entry.decision).join(" | "));
  check("…and the pause, from the PC", journal.some((entry) => entry.decision === "멈춤(사람) · PC에서 정함"));
  const deploy = await stepBy(DEPLOY);
  const finished = await wait(async () => { const step = await stepBy(DEPLOY); return step?.state === "turn_done" || step?.state === "verified"; });
  const after = (await view()).run.steps.filter((step) => step.seq > (deploy?.seq ?? 0) && step.state !== "pending" && step.instruction !== DEPLOY);
  check("paused: the running turn finished and its result is kept; nothing after it was started", finished && (await stepBy(DEPLOY))?.state === "turn_done" && after.length === 0, await states());
  const listedPaused = await cards();
  check("…the run shows one passage 「멈춤」 and no card", listedPaused.passages.some((entry) => entry.kind === "paused" && entry.subject.runId === runId) && !listedPaused.cards.some((card) => card.subject.runId === runId));
  await stopGateway("SIGKILL");
  await startGateway("second");
  await sleep(1_500);
  const again = await view();
  check("killed while paused → started again: still paused, nothing handed over", Boolean(again.run.paused) && (await stepBy(DEPLOY))?.state === "turn_done", await states());
  const resumed = await api<RunView>(`/api/bots/runs/${runId}/resume`, "POST", {});
  const moved = await wait(async () => (await view()).run.steps.some((step) => step.seq > (deploy?.seq ?? 0) && step.instruction !== DEPLOY && step.state !== "pending"));
  check("이어 가기: the kept result is handed over and the next step goes", !resumed.run.paused && moved && (await stepBy(DEPLOY))?.state === "verified", await states());
  writeFileSync(join(out, "run.json"), JSON.stringify(await view(), null, 2));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  await stopGateway("SIGTERM");
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
