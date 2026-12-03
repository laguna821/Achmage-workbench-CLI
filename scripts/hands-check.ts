// The person's hands on a running job, end to end (0.5.8 unit 53a, ux/briefs/hands-058-brief.md), with the built gateway
// and the stand-in engines (fake-claude.mjs / fake-codex.mjs with fake-creator.mjs and fake-team.mjs; no network):
//
// --part gateway (HTTP only):
//   G1. a project whose folder holds `.fake-team-slow`: the first step's member writes a draft and works slowly; the person
//       takes the step over while it runs (with a why) → 「사람이 하는 중」, the draft kept as attempt 1 (bytes kept by hash);
//   G2. the gateway is KILLED (SIGKILL) and started again: the step is still the person's, nothing was sent;
//   G3. the person's text is handed in → the hand-over is the person's file; the review step's request names it as the
//       person's (HC-02); the review (the stand-in sends a first attempt back) works on it exactly as on a member's;
//   G4. 「이 단계 다시」 on the finished review with one sentence → the review's request carries it as the person's
//       instruction; the stand-in says it followed it; the journal says where and why;
//   G5. a second project paused at once: step 1's hand-over corrected as a document (a new revision) and handed with
//       「고친 판을 넘기기」 bound to that revision (a stale revision → 바뀌었습니다); 이어 가기 → the review's request names
//       the corrected revision (HC-03);
//   G6. the ledger counts 넘겨받은 것 and 내가 고친 것 (units 51e reserved).
// --part screen (Chromium, the built UI): the same hands on the PC — the run card's quiet keys 「이 단계는 내가」 → the panel
//   「내가 하는 중」 (the draft, the text, the why) → 「결과 넣기」; 「이 단계 다시」 with its sentence; 「인계 문서 고치기」 opens the
//   document in its tab with the bar, edited and saved there → 「고친 판을 넘기기」; the keys in the member's conversation.
// Usage (through ux/run-isolated.sh, after the web and host builds): node scripts/hands-check.ts <out-dir> [--part gateway|screen] [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright-core";
import type { Artifact, CardDecision, CardsList, HandoverDoc, PersonLedger, ProjectPage, ProjectWrite, ProposalView, RunView, Session, Snapshot, Team, TranscriptItem, WorkflowStep } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-hands-check")); mkdirSync(out, { recursive: true });
const partAt = process.argv.indexOf("--part");
const part = partAt > 0 ? process.argv[partAt + 1] ?? "all" : "all";
const shots = process.argv.includes("--shots");
const dataDir = mkdtempSync(join(tmpdir(), "wb-hands-"));
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Waits for the condition, bounded generously (a slow, shared machine). */
const wait = async (what: () => boolean | Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(250); }
  return false;
};

const TOKEN = randomBytes(18).toString("base64url");
let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
async function startGateway(label: string) {
  child = spawn(process.execPath, [process.env.HANDS_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), WORKBENCH_TOKEN: TOKEN, FAKE_TEAM_HANDS_SLOW_MS: process.env.FAKE_TEAM_HANDS_SLOW_MS ?? "25000",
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
async function stopGateway(signal: NodeJS.Signals = "SIGTERM") {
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
const snapshot = () => api<Snapshot>("/api/snapshot");
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
const idleAfter = (id: string, count: number) => wait(async () => (await items(id)).filter((item) => item.kind === "turnEnd").length >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle");
const cards = () => api<CardsList>("/api/bots/cards");
const view = (runId: string) => api<RunView>(`/api/bots/runs/${runId}`);
const stepOf = async (runId: string, seq: number): Promise<WorkflowStep> => (await view(runId)).run.steps.find((step) => step.seq === seq)!;
const states = async (runId: string) => (await view(runId)).run.steps.map((step) => `${step.seq}:${step.state}/${step.attempt}`).join(" ");
const requestsTo = async (sessionId: string) => (await items(sessionId)).filter((item) => item.kind === "user" && item.text.includes("[프로젝트 팀 단계 요청")).map((item) => (item.kind === "user" ? item.text : ""));
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });

async function makeProject(title: string, marker: string | null) {
  const work = await api<{ id: string }>("/api/works", "POST", { title, cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title });
  let notePage = await api<ProjectPage>(`/api/projects/${work.id}`);
  notePage = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${title}\n\n목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.\n`, baseRevision: notePage.note.revision })).page;
  const cwd = (await snapshot()).works.find((entry) => entry.id === work.id)!.cwd;
  mkdirSync(cwd, { recursive: true });
  if (marker) writeFileSync(join(cwd, marker), "");
  return { workId: work.id, cwd };
}
/** 팀 꾸리기 → the person answers the one question → the plan's card approved → the run (its id and the team). */
async function startTeam(workId: string, pauseAtOnce = false) {
  const started = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId, activate: true });
  await idleAfter(started.session.id, 1);
  const first = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  await api(`/api/bots/proposals/${started.proposal.id}/answers`, "POST", { questionId: "end", answer: "요청서 준비까지", hash: first.proposal.revisions.at(-1)!.hash });
  await idleAfter(started.session.id, 2);
  await wait(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === started.proposal.id));
  const plan = (await cards()).cards.find((card) => card.kind === "plan_approval" && card.subject.proposalId === started.proposal.id)!;
  await api<CardDecision>(`/api/bots/cards/${encodeURIComponent(plan.id)}/decide`, "POST", { choiceId: "approve", revision: plan.revision });
  await wait(async () => (await api<{ id: string }[]>(`/api/bots/runs?workId=${workId}`)).length > 0);
  const runId = (await api<{ id: string }[]>(`/api/bots/runs?workId=${workId}`))[0]!.id;
  if (pauseAtOnce) await api(`/api/bots/runs/${runId}/pause`, "POST", {});
  const team = (await api<Team[]>(`/api/bots/teams?workId=${workId}`))[0]!;
  const member = (name: string) => team.members.find((entry) => entry.name === name)!.sessionId!;
  return { runId, member };
}
const keptAt = (sha: string) => join(dataDir, "runs", "kept", sha.slice(0, 2), sha);
const decisions = async (workId: string) => (await api<{ title: string; decision: string | null }[]>(`/api/bots/journal/${workId}`)).filter((entry) => entry.decision);

async function gatewayPart() {
  await startGateway("first");
  // ── G1. take the running step over ──
  const a = await makeProject("손대기 — 넘겨받기", ".fake-team-slow");
  const { runId, member } = await startTeam(a.workId);
  const draftShown = await wait(async () => existsSync(join(a.cwd, "인계/1-자료 점검.md")) && readFileSync(join(a.cwd, "인계/1-자료 점검.md"), "utf8").includes("쓰는 중") && ["dispatched", "running"].includes((await stepOf(runId, 1)).state));
  check("G1: the member's first attempt is running with a draft in the project", draftShown, await states(runId));
  const taken = await api<RunView>(`/api/bots/runs/${runId}/steps/${(await stepOf(runId, 1)).id}/take-over`, "POST", { why: "업체 담당자 사정을 내가 안다" });
  const one = taken.run.steps[0]!;
  writeFileSync(join(out, "g1-taken.json"), JSON.stringify(one, null, 1));
  check("G1: taken over — 「사람이 하는 중」, the draft named, attempt 1 kept as the member's (interrupted)",
    one.state === "taken_over" && one.attempt === 2 && (one.takenOver?.draft ?? []).some((output) => output.path === "인계/1-자료 점검.md") && one.attempts?.[0]?.by === "member" && one.attempts?.[0]?.ended === "interrupted",
    `${one.state} · draft ${(one.takenOver?.draft ?? []).map((output) => output.path).join(", ")}`);
  const draftSha = one.attempts?.[0]?.outputs.find((output) => output.handover)?.sha256 ?? "";
  check("G1: …the draft's bytes are kept by hash in the gateway's folder (never overwritten)", Boolean(draftSha) && existsSync(keptAt(draftSha)) && readFileSync(keptAt(draftSha), "utf8").includes("쓰는 중"));
  check("G1: …the member's turn was interrupted (its conversation is idle again, not left running)", await wait(async () => (await snapshot()).sessions.find((session) => session.id === member("자료 점검"))?.status === "idle", 60_000));
  // ── G2. killed between the take-over and the next step ──
  const reviewerBefore = (await requestsTo(member("검토"))).length;
  await stopGateway("SIGKILL");
  await startGateway("second");
  await sleep(3_000);
  check("G2: after SIGKILL and a new start the step is still the person's; nothing was sent to anyone",
    (await stepOf(runId, 1)).state === "taken_over" && (await requestsTo(member("검토"))).length === reviewerBefore, await states(runId));
  // ── G3. the person's result → the next step gets it as it would a member's (HC-02) ──
  const text = "# 인계: 자료 점검 (사람이 직접 씀)\n\n## 주장\n- 요청표 3개 항목 모두 회신 근거가 있다\n\n## 근거\n- 회신 3쪽, 4쪽\n";
  await api<RunView>(`/api/bots/runs/${runId}/steps/${(await stepOf(runId, 1)).id}/hand-in`, "POST", { text, why: "회신 4쪽은 사람만 읽었다" });
  const reviewSent = await wait(async () => (await requestsTo(member("검토"))).length > reviewerBefore, 60_000);
  const reviewRequest = (await requestsTo(member("검토"))).at(-1) ?? "";
  writeFileSync(join(out, "g3-review-request.txt"), reviewRequest);
  check("G3 / HC-02: the review step's request names the person's hand-over as the person's", reviewSent && reviewRequest.includes("인계/1-자료 점검.md") && reviewRequest.includes("사람이 이 단계를 직접 하고 남긴 것"), reviewRequest.split("\n").find((line) => line.startsWith("읽을 인계 문서")) ?? "");
  check("G3: …the hand-over file is the person's text (the stopped member did not write over it)", readFileSync(join(a.cwd, "인계/1-자료 점검.md"), "utf8") === `${text.trim()}\n`);
  const doneAll = await wait(async () => (await stepOf(runId, 2)).state === "verified", 240_000);
  check("G3: …the review worked on it as on a member's result (sent back once, then passed)", doneAll, await states(runId));
  // ── G4. 「이 단계 다시」 with one sentence ──
  const reviewBefore = (await requestsTo(member("검토"))).length;
  await api<RunView>(`/api/bots/runs/${runId}/steps/${(await stepOf(runId, 2)).id}/again`, "POST", { note: "2항의 쪽수까지 확인해 주세요", why: "업체가 쪽수를 물었다" });
  const againSent = await wait(async () => (await requestsTo(member("검토"))).length > reviewBefore, 60_000);
  const againRequest = (await requestsTo(member("검토"))).at(-1) ?? "";
  check("G4: the review's new request carries the sentence as the person's instruction", againSent && againRequest.includes("사람의 지시(이번 시도에 사람이 붙인 말): 2항의 쪽수까지 확인해 주세요"), againRequest.split("\n").find((line) => line.startsWith("사람의 지시")) ?? "");
  const followed = await wait(async () => (await api<{ judgement: string | null }[]>(`/api/bots/journal/${a.workId}`)).some((entry) => (entry.judgement ?? "").includes("사람의 지시대로 다시 봄: 2항의 쪽수까지 확인해 주세요")), 120_000);
  check("G4: …the stand-in reviewer followed it (its verdict note in the journal)", followed);
  const said = await decisions(a.workId);
  writeFileSync(join(out, "g-journal.json"), JSON.stringify(await api(`/api/bots/journal/${a.workId}`), null, 1));
  check("G1–G4: the journal says what the person did, where and why",
    said.some((entry) => entry.title === "1단계 · 사람이 직접 함" && entry.decision === "사람이 이 단계를 직접 함 — 왜: 업체 담당자 사정을 내가 안다 · PC에서 정함")
      && said.some((entry) => entry.title === "1단계 결과(사람)" && entry.decision!.startsWith("사람이 직접 한 결과를 넣음"))
      && said.some((entry) => entry.title === "2단계 · 사람의 말로 다시" && entry.decision === "이 단계 다시(사람): 2항의 쪽수까지 확인해 주세요 — 왜: 업체가 쪽수를 물었다 · PC에서 정함"),
    said.map((entry) => entry.decision).join(" | ").slice(0, 400));
  // ── G5. the hand-over corrected before the next step starts (HC-03) ──
  const b = await makeProject("손대기 — 인계 고치기", null);
  const second = await startTeam(b.workId, true);
  check("G5: paused at once — step 1 finishes its turn and is not handed over", await wait(async () => (await stepOf(second.runId, 1)).state === "turn_done", 120_000), await states(second.runId));
  const step1 = await stepOf(second.runId, 1);
  const doc = await api<HandoverDoc>(`/api/bots/runs/${second.runId}/steps/${step1.id}/handover`);
  check("G5: 인계 문서 고치기 — the hand-over is a document with the revision the next step would read", Boolean(doc.artifactId) && doc.revision !== null && doc.next?.seq === 2 && !doc.next.started, JSON.stringify(doc).slice(0, 200));
  const corrected = `${readFileSync(join(b.cwd, doc.path), "utf8")}\n## 사람이 고침\n- 2항의 단위는 kg이다\n`;
  const saved = await api<Artifact>(`/api/artifacts/${doc.artifactId}/text`, "PUT", { expectedRevision: doc.current, text: corrected });
  const stale = await call(`/api/bots/runs/${second.runId}/steps/${step1.id}/handover`, "POST", { revision: saved.revision - 1 });
  check("G5: …handed with a revision other than the saved one → 바뀌었습니다, nothing changed", stale.status === 409 && JSON.stringify(stale.body).includes("바뀌었습니다"));
  await api<RunView>(`/api/bots/runs/${second.runId}/steps/${step1.id}/handover`, "POST", { revision: saved.revision, why: "단위가 틀렸다" });
  await api(`/api/bots/runs/${second.runId}/resume`, "POST", {});
  const named = await wait(async () => (await requestsTo(second.member("검토"))).some((entry) => entry.includes(`(${saved.revision}판 — 사람이 고친 판`)), 120_000);
  const namedRequest = (await requestsTo(second.member("검토"))).at(-1) ?? "";
  writeFileSync(join(out, "g5-review-request.txt"), namedRequest);
  check("G5 / HC-03: the review's request names the corrected revision", named, namedRequest.split("\n").find((line) => line.startsWith("읽을 인계 문서")) ?? "");
  check("G5: …the journal says 「사람이 고침(N판 → M판)」", (await decisions(b.workId)).some((entry) => entry.decision === `사람이 고침(${doc.revision}판 → ${saved.revision}판) — 왜: 단위가 틀렸다 · PC에서 정함`));
  // ── G6. the ledger ──
  const ledgerA = await api<PersonLedger>(`/api/bots/runs/${runId}/ledger`);
  const ledgerB = await api<PersonLedger>(`/api/bots/runs/${second.runId}/ledger`);
  writeFileSync(join(out, "g6-ledger.json"), JSON.stringify({ a: ledgerA, b: ledgerB }, null, 1));
  check("G6: the ledger counts 넘겨받은 것 1 and 내가 고친 것 1 (again) on the first run, 내가 고친 것 1 (the hand-over) on the second",
    ledgerA.counts.took_over === 1 && ledgerA.counts.edited === 1 && ledgerB.counts.edited === 1 && ledgerB.counts.took_over === 0, `${JSON.stringify(ledgerA.counts)} · ${JSON.stringify(ledgerB.counts)}`);
  const reasons = await api<{ kind: string; why: string; condition: string }[]>(`/api/bots/runs/${runId}/reasons`);
  check("G6: the reasons beside the results (E3) carry the why and the condition", reasons.some((entry) => entry.kind === "took_over" && entry.why === "업체 담당자 사정을 내가 안다" && entry.condition.startsWith("팀원의 초안")), JSON.stringify(reasons).slice(0, 300));
  await stopGateway();
}

let page = null as unknown as Page;
const shotNames: string[] = [];
const shot = async (name: string) => { if (!shots) return; await page.screenshot({ path: join(out, `${name}.png`) }); shotNames.push(name); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);
async function openProject(title: string) {
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  if (await page.locator(".nav-project-name:visible", { hasText: title }).count()) return;
  if (await page.locator(".nav-back:visible").count()) await shown(".nav-back").click();
  await shown(".side-row", title).click();
  await shown(".nav-project-name", title).waitFor({ timeout: 30_000 });
}
async function openNote(title: string) { await openProject(title); await shown(".nav-note").click(); await shown(".pn-figures").waitFor({ timeout: 30_000 }); }
async function openMember(title: string, name: string) { await openProject(title); await shown(".nav-inside-team .team-row", name).click(); }
let browser: import("playwright-core").Browser | null = null;

async function screenPart() {
  await startGateway("screen");
  await prefs("light");
  const TITLE = "HNMR 재도전 준비";
  const TITLE_B = "학회 발표 준비";
  const a = await makeProject(TITLE, ".fake-team-slow");
  const b = await makeProject(TITLE_B, null);
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), a.workId);
  await page.goto(`${ready!.url}/?token=${ready!.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
  const { runId, member } = await startTeam(a.workId);
  await wait(async () => existsSync(join(a.cwd, "인계/1-자료 점검.md")) && ["dispatched", "running"].includes((await stepOf(runId, 1)).state));
  // ── S1. 이 단계는 내가 on the run card ──
  await openNote(TITLE);
  const takeKey = "[data-hands-step] [data-hand=\"take_over\"]";
  check("S1: the run card offers 「이 단계는 내가」 as a quiet key (not a card) with what it does in its title",
    await visible(takeKey, "이 단계는 내가") && (await shown(takeKey).getAttribute("title") ?? "").includes("팀원의 턴을 멈추고") && (await page.locator(".team-run .hands .person-card:visible").count()) === 0);
  await shown(".team-run [data-hands]").scrollIntoViewIfNeeded();
  await shot("01-일감-카드-이-단계는-내가");
  await shown(takeKey).click();
  check("S1: …pressed → 「내가 하는 중」 with the member's draft to start from", await visible("[data-hands-taken]", "내가 하는 중") && await visible("[data-hands-taken] [data-hand-draft]", "인계/1-자료 점검.md"));
  check("S1: …the step is the person's at the gateway", (await stepOf(runId, 1)).state === "taken_over", await states(runId));
  await shown("[data-hands-taken] .hands-text").fill("# 인계: 자료 점검 (사람이 직접 씀)\n\n- 요청표 3개 항목 모두 회신 근거가 있다");
  await shown("[data-hands-taken] .hands-why").fill("업체 담당자 사정을 내가 안다");
  await shown("[data-hands-taken]").scrollIntoViewIfNeeded();
  await shot("02-내가-하는-중");
  const reviewBefore = (await requestsTo(member("검토"))).length;
  await shown("[data-hands-taken] [data-hand=\"hand_in\"]").click();
  check("S1: 「결과 넣기」 → the step's result is the person's and the review step receives it",
    await wait(async () => (await stepOf(runId, 1)).by === "person" && (await requestsTo(member("검토"))).length > reviewBefore, 60_000) && ((await requestsTo(member("검토"))).at(-1) ?? "").includes("사람이 이 단계를 직접 하고 남긴 것"), await states(runId));
  check("S1: …the panel closes and the line says what happened", await visible("[data-hands-line]", "다음 단계가 내 결과를 받습니다", 20_000) && (await page.locator("[data-hands-taken]:visible").count()) === 0);
  await shot("03-결과-넣은-뒤");
  // ── S2. the keys in the member's conversation (once the review is finished: 「이 단계 다시」 for its own step) ──
  check("S2: the review works on the person's result to its end (sent back once, then passed)", await wait(async () => (await stepOf(runId, 2)).state === "verified", 240_000), await states(runId));
  await openMember(TITLE, "검토");
  check("S2: the member's conversation offers the hand keys for its own step", await visible(".team-member-cards [data-hands-step] [data-hand=\"again\"]", "이 단계 다시", 30_000));
  await shown(".team-member-cards [data-hands]").scrollIntoViewIfNeeded().catch(() => undefined);
  await shot("06-팀원-대화-손대기");
  // ── S3. 이 단계 다시 with one sentence ──
  await openNote(TITLE);
  const step2 = (await stepOf(runId, 2)).id;
  const againKey = `[data-hands-step="${step2}"] [data-hand="again"]`;
  check("S3: the finished review offers 「이 단계 다시」", await visible(againKey, "이 단계 다시", 30_000), await states(runId));
  await shown(againKey).click();
  await shown("[data-hands-again] .hands-note").fill("2항의 쪽수까지 확인해 주세요");
  await shown("[data-hands-again] .hands-why").fill("업체가 쪽수를 물었다");
  await shown("[data-hands-again]").scrollIntoViewIfNeeded();
  await shot("05-이-단계-다시");
  const before = (await requestsTo(member("검토"))).length;
  await shown("[data-hands-again] [data-hand=\"again-send\"]").click();
  check("S3: …sent: the review's request carries the sentence as the person's instruction",
    await wait(async () => (await requestsTo(member("검토"))).length > before, 60_000) && ((await requestsTo(member("검토"))).at(-1) ?? "").includes("사람의 지시(이번 시도에 사람이 붙인 말): 2항의 쪽수까지 확인해 주세요"));
  // ── S4. 인계 문서 고치기 → the document's tab and its bar ──
  const second = await startTeam(b.workId, true);
  await wait(async () => (await stepOf(second.runId, 1)).state === "turn_done", 120_000);
  await openNote(TITLE_B);
  const editKey = "[data-hand=\"edit_handover\"]";
  check("S4: the run card offers 「인계 문서 고치기」 for the finished step's hand-over", await visible(editKey, "인계 문서 고치기", 30_000));
  await shown(editKey).click();
  check("S4: …the document opens in its tab with one quiet line saying whose hand-over it is", await visible(".document-view [data-handover-bar=\"quiet\"]", "2단계 「검토」가 받을 인계 문서", 30_000));
  await shot("04a-인계-문서-탭");
  const step1 = await stepOf(second.runId, 1);
  const docBefore = await api<HandoverDoc>(`/api/bots/runs/${second.runId}/steps/${step1.id}/handover`);
  // The person edits in the tab and saves (Ctrl+S); if the editor did not save here, the same save through the route.
  // (The tab's 「편집」 is the office editor bundle, not in a rig's fresh web build; 「원문」 is the same document's text editor.)
  let savedInTab = false;
  const revisionNow = async () => (await api<HandoverDoc>(`/api/bots/runs/${second.runId}/steps/${step1.id}/handover`)).current ?? 0;
  if (await page.locator(".document-view .doc-header button:visible", { hasText: "원문" }).count()) await shown(".document-view .doc-header button", "원문").click();
  if (await visible(".document-view .cm-content[contenteditable=\"true\"]", undefined, 15_000)) {
    await shown(".document-view .cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("\n- 사람이 고침: 2항의 단위는 kg이다");
    await page.keyboard.press("Control+s");
    savedInTab = await wait(async () => (await revisionNow()) > (docBefore.current ?? 0), 20_000);
  }
  if (!savedInTab) {
    // The same save through the route (the tab's lease closed first: it holds the document).
    await shown(".document-view .doc-back").click().catch(() => undefined);
    const text = `${readFileSync(join(b.cwd, docBefore.path), "utf8")}\n- 사람이 고침: 2항의 단위는 kg이다\n`;
    await wait(async () => (await call(`/api/artifacts/${docBefore.artifactId}/text`, "PUT", { expectedRevision: docBefore.current, text })).status === 200, 60_000);
    await openNote(TITLE_B);
    await shown(editKey).click();
  }
  console.log(`(S4 saved ${savedInTab ? "in the tab with Ctrl+S" : "through the save route"})`);
  check("S4: …saved past it → the bar 「고친 판을 넘기기」 with the two revisions", await visible(".document-view [data-handover-bar=\"corrected\"]", /\d+판 → \d+판/, 30_000));
  await shown(".document-view [data-handover-bar=\"corrected\"] .hands-why").fill("단위가 틀렸다");
  await shot("04b-고친-판을-넘기기");
  await shown(".document-view [data-hand=\"handover-save\"]").click();
  check("S4: …pressed → 「넘겼습니다」 and the step's hand-over is the corrected revision",
    await visible(".document-view [data-handover-bar]", "넘겼습니다", 20_000) && await wait(async () => ((await stepOf(second.runId, 1)).handoverEdits ?? []).length === 1, 20_000));
  await shot("04c-넘긴-뒤");
  await api(`/api/bots/runs/${second.runId}/resume`, "POST", {});
  check("S4 / HC-03: the review's request names the corrected revision", await wait(async () => (await requestsTo(second.member("검토"))).some((entry) => entry.includes("판 — 사람이 고친 판")), 120_000));
  if (shots) {
    await prefs("dark");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await visible(".document-view [data-handover-bar]", undefined, 30_000);
    await shot("07-어두운-인계-문서-탭");
    await prefs("light");
  }
  writeFileSync(join(out, "shots.json"), JSON.stringify(shotNames));
}

try {
  if (part === "gateway" || part === "all") await gatewayPart();
  if (part === "screen" || part === "all") await screenPart();
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.message.split("\n")[0]! : String(error));
  if (shots) await page?.screenshot({ path: join(out, "zz-failed.png") }).catch(() => undefined);
} finally {
  await (browser as import("playwright-core").Browser | null)?.close().catch(() => undefined);
  await stopGateway();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
