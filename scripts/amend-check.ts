// 남은 계획 고치기 · 다음에는 더 짧게 · 도구가 바뀌면 다시 묻기, end to end (0.5.8 unit 55a, ux/briefs/amend-058-brief.md):
//   A. a project whose note says 「시험: 0.5.8 · 시험: 넓히기」: 팀 꾸리기 (the stand-in creator writes its plan), approved on its
//      card; the stand-in member hands in step 1 and step 2 waits for a reply (in flight).
//   B. 「남은 계획 고치기」 with a line (the phone's route, from the PC: place pc) → the creator called back (amend) writes a
//      revision that changes step 2 and allows one command more → ONE card 「고친 계획 승인」 with 바뀌는 것 (step 1 그대로)
//      and, apart, 「허락 범위가 넓어집니다」 + the line; nothing changed yet; the 0.5.7 route without the grant revision the
//      screen showed is refused (409). Screen: the card on 지금 and the plan panel's preview (light, dark).
//   K. approved on its card with the gateway dying right after the approval is recorded (WORKBENCH_AMEND_FAULT=approved:
//      SIGKILL) → restarted on the same data → the approval is applied at start: the in-flight step 2 is asked about in ONE
//      card; the run is still the old plan, whole (step 1's record byte for byte).
//   C. the in-flight card decided from "telegram" (the rig route stands in for the messenger) 「멈추고 새 계획대로」 → the
//      run runs the new revision: step 1's record unchanged, step 2 the new instruction (sent anew, attempt + 1), the grant
//      a new revision with `pandoc --version`, the journal saying 「텔레그램에서 정함」 and what changed. Screen: the run card.
//   Z6. a member's model changed → the team page's first open shows the tools sheet once (why · last caught); 그대로 둔다;
//      the next open shows nothing. Screen: the sheet.
//   Z5. a 「더 짧게」 suggestion (its record copied into the gateway's table, as the ledger rule would leave it) → on 지금
//      with its record and 빼기 · 합치기 · 도구 · 스킬로 · 그대로; nothing changes. Screen: the card.
// Real parts: the built gateway (apps/host/dist) and its routes, the built UI (apps/web/dist) in Chromium (headless shell).
// Stand-ins: the engines (fake-claude.mjs with fake-creator.mjs and fake-team.mjs), the keyring. No network.
// Usage (through ux/run-isolated.sh after the web and host builds; through ux/rig-wait.sh): node scripts/amend-check.ts <out> [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "playwright-core";
import type { AmendPreview, ApprovalGrant, CardsList, JournalEntry, PersonCard, ProjectPage, ProjectWrite, RunView, Session, Snapshot, Team } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-amend-check")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const dataDir = mkdtempSync(join(tmpdir(), "wb-amend-"));
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(250); }
  return false;
};

const TOKEN = randomBytes(18).toString("base64url");
let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
async function startGateway(fault = false) {
  child = spawn(process.execPath, ["apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), WORKBENCH_CARDS_RIG: "1", WORKBENCH_TOKEN: TOKEN,
      ...(fault ? { WORKBENCH_AMEND_FAULT: "approved" } : { WORKBENCH_AMEND_FAULT: "" }),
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
  console.log(`gateway pid ${running.pid} on ${new URL(ready.url).host}${fault ? " (dies after an approval)" : ""}`);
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
  return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
};
const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
  const result = await call(path, method, body);
  if (result.status >= 300) throw new Error(`${method} ${path}: ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
  return result.body as T;
};
const cards = () => api<CardsList>("/api/bots/cards");
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });
const view = (runId: string) => api<RunView>(`/api/bots/runs/${runId}`);
const states = async (runId: string) => (await view(runId)).run.steps.map((step) => `${step.seq}:${step.state}/${step.attempt}`).join(" ");
const cardOf = async (kind: string, proposalId?: string) => (await cards()).cards.find((card) => card.kind === kind && (!proposalId || card.subject.proposalId === proposalId)) ?? null;

let page = null as unknown as Page;
const shotNames: string[] = [];
const shot = async (name: string) => { if (!shots) return; await page.screenshot({ path: join(out, `${name}.png`) }); shotNames.push(name); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);
async function load() { await page.goto(`${ready!.url}/?token=${ready!.token}`); await page.locator(".nav-rail").waitFor({ timeout: 60_000 }); }
async function openProject(title: string) {
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  if (await page.locator(".nav-project-name:visible", { hasText: title }).count()) return;
  if (await page.locator(".nav-back:visible").count()) await shown(".nav-back").click();
  await shown(".side-row", title).click();
  await shown(".nav-project-name", title).waitFor({ timeout: 30_000 });
}
async function openNote(title: string) { await openProject(title); await shown(".nav-note").click(); await shown(".pn-figures").waitFor({ timeout: 30_000 }); }
async function scrollToRun() {
  const ready = await wait(async () => {
    await shown(".team-run").scrollIntoViewIfNeeded({ timeout: 1500 });
    return true;
  }, 25_000);
  if (!ready) throw new Error("The project run card did not become ready for inspection");
}
async function openNow() {
  await page.locator(".rail-places button", { hasText: "지금" }).first().click();
  await shown(".now-home").waitFor({ timeout: 30_000 });
  await wait(async () => (await page.locator("[data-now-cards]:visible").count()) > 0, 20_000);
  if (await page.locator("[data-now-cards=\"folded\"]:visible").count()) await shown("[data-now-cards=\"folded\"]").click();
}
async function openCard(kind: string) {
  await openNow();
  const card = `.person-card[data-card-kind="${kind}"]`;
  await visible(card, undefined, 30_000);
  if (await visible(`${card} .person-card-basis:not([open]) > summary`, undefined, 2_000)) await shown(`${card} .person-card-basis > summary`).click();
  await shown(card).scrollIntoViewIfNeeded();
  return card;
}

const TITLE = "학과 회의 결정";
let browser: import("playwright-core").Browser | null = null;

try {
  await startGateway(true);
  await prefs("light");
  // ── A. a team running, step 2 in flight ──
  const work = await api<{ id: string }>("/api/works", "POST", { title: TITLE, cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title: TITLE });
  const notePage = await api<ProjectPage>(`/api/projects/${work.id}`);
  await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${TITLE}\n\n목표: 매주 학과 회의 보고서를 발표한다.\n\n시험: 0.5.8\n시험: 넓히기\n`, baseRevision: notePage.note.revision });
  const started = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  // The plan's card may move while the creator still writes (a new revision, readiness): decided on the revision read now.
  const plan = await wait(async () => {
    const found = await cardOf("plan_approval", started.proposal.id);
    if (!found) return false;
    return (await call(`/api/bots/cards/${encodeURIComponent(found.id)}/decide`, "POST", { choiceId: "approve", revision: found.revision })).status === 200;
  });
  await wait(async () => (await api<{ id: string }[]>(`/api/bots/runs?workId=${work.id}`)).length > 0);
  const runId = (await api<{ id: string }[]>(`/api/bots/runs?workId=${work.id}`))[0]!.id;
  const inFlight = await wait(async () => (await view(runId)).run.steps[1]?.state === "waiting_external", 180_000);
  check("A: the team runs; step 1 handed in, step 2 waits for a reply (in flight)", plan && inFlight, await states(runId));
  const before = await view(runId);
  const firstStep = JSON.stringify(before.run.steps[0]);
  const grantBefore = (await api<{ grants: ApprovalGrant[] }>(`/api/grants?workId=${work.id}`)).grants[0]!;

  // ── B. 남은 계획 고치기 → one card with 바뀌는 것 and the widening apart ──
  const asked = await api<{ line: string }>(`/api/bots/runs/${runId}/amend`, "POST", { line: "2단계는 사흘만 기다리고, 안 오면 메모를 그대로 보내 주세요" });
  check("B: 「남은 계획 고치기」 with a line calls the creator back (the line says where, and that nothing changes before approval)", asked.line.includes("크리에이터를 다시 불렀습니다") && asked.line.includes("승인해야 바뀝니다"), asked.line);
  const amendId = await (async () => { let id = ""; await wait(async () => { const found = await cardOf("amend_approval"); id = found?.subject.proposalId ?? ""; return Boolean(found); }, 120_000); return id; })();
  const approval = (await cardOf("amend_approval", amendId))!;
  writeFileSync(join(out, "amend-card.json"), JSON.stringify(approval, null, 1));
  check("B: ONE card 「고친 계획 승인」: the change of step 2, step 1 그대로, and apart 「허락 범위가 넓어집니다」 + the line", Boolean(approval)
    && approval.basis.lines.some((line) => line.startsWith("- 지시: 2단계")) && approval.basis.lines.some((line) => line.startsWith("- 1단계") && line.includes("그대로"))
    && approval.basis.lines.includes("허락 범위가 넓어집니다:") && approval.basis.lines.includes("+ 묻지 않는 명령: pandoc --version") && approval.headline.includes("허락 범위가 넓어집니다"));
  check("B: …nothing changed yet (the run, its revision, the grant)", JSON.stringify((await view(runId)).run.steps) === JSON.stringify(before.run.steps) && (await view(runId)).run.revisionHash === before.run.revisionHash
    && (await api<{ grants: ApprovalGrant[] }>(`/api/grants?workId=${work.id}`)).grants[0]!.revision === grantBefore.revision);
  const route = await call(`/api/bots/proposals/${amendId}/approve`, "POST", { hash: (await api<AmendPreview>(`/api/bots/amend/proposals/${amendId}`)).hash, proceed: true });
  check("B: the 0.5.7 route without the grant revision the screen showed is refused (the widening lines must be on what is approved)", route.status === 409 && JSON.stringify(route.body).includes("grant_changed"), JSON.stringify(route.body).slice(0, 160));

  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), work.id);
  await load();
  const amendCard = await openCard("amend_approval");
  check("B (screen): 지금 shows the card with the widening said apart", await visible(`${amendCard} .person-card-headline`, "허락 범위가 넓어집니다") && await visible(`${amendCard} .person-card-basis-lines`, "pandoc --version"));
  await shot("01-지금-고친-계획-승인");
  await openProject(TITLE);
  await shown(".side-row", "남은 계획 고치기").click();
  check("B (screen): the plan panel shows 바뀌는 것 (step 1 그대로) and the widening box", await visible("[data-amend-preview] .amend-changes", "그대로") && await visible("[data-amend-widens]", "pandoc --version") && await visible(".team-plan-foot[data-plan-reentry=\"amend\"]", /승인하면|고르면/));
  await shown("[data-amend-preview]").scrollIntoViewIfNeeded();
  await shot("02-작전지도-바뀌는-것");
  if (shots) {
    await prefs("dark"); await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openCard("amend_approval"); await shot("11-어두운-지금-고친-계획-승인");
    await openProject(TITLE); await shown(".side-row", "남은 계획 고치기").click(); await visible("[data-amend-preview]"); await shown("[data-amend-preview]").scrollIntoViewIfNeeded(); await shot("12-어두운-작전지도-바뀌는-것");
    await prefs("light");
  }

  // ── K. approved, then the gateway dies before applying → applied at the next start ──
  const fresh = (await cardOf("amend_approval", amendId))!;
  const died = await call(`/api/bots/cards/${encodeURIComponent(fresh.id)}/decide`, "POST", { choiceId: "approve", revision: fresh.revision }).then(() => false, () => true);
  const exited = await wait(() => child!.exitCode !== null || child!.signalCode !== null, 30_000);
  check("K: approved on its card; the gateway died right after the approval was recorded (SIGKILL)", died && exited, `signal ${child!.signalCode}`);
  await startGateway(false);
  const choosing = await wait(async () => (await api<AmendPreview>(`/api/bots/amend/proposals/${amendId}`)).state === "choosing", 60_000);
  const afterRestart = await view(runId);
  check("K: restarted → the approval taken up at start: ONE card asks about the in-flight step 2; the run is the old plan, whole", choosing && Boolean(await cardOf("amend_inflight", amendId))
    && afterRestart.run.revisionHash === before.run.revisionHash && JSON.stringify(afterRestart.run.steps[0]) === firstStep, await states(runId));
  await load();
  await openCard("amend_inflight");
  await shot("03-지금-하던-단계");

  // ── C. decided from Telegram: stop and follow the new plan ──
  const inflight = (await cardOf("amend_inflight", amendId))!;
  const decided = await call("/api/bots/cards/rig/decide", "POST", { place: "telegram", cardId: inflight.id, choiceId: "stop", revision: inflight.revision });
  const applied = await wait(async () => (await view(runId)).run.revisionHash !== before.run.revisionHash, 60_000);
  const after = await view(runId);
  const grantAfter = (await api<{ grants: ApprovalGrant[] }>(`/api/grants?workId=${work.id}`)).grants[0]!;
  const journal = await api<JournalEntry[]>(`/api/bots/journal/${work.id}`);
  check("C: decided from Telegram → applied as one transition: the run runs the new revision", decided.status === 200 && applied && after.run.proposalId === amendId, JSON.stringify(decided.body).slice(0, 160));
  check("C: …step 1's record byte for byte; step 2 is the new instruction, a new attempt (the old one kept as replaced)", JSON.stringify(after.run.steps[0]) === firstStep
    && (after.run.steps[1]?.instruction ?? "").includes("사흘 안에") && (after.run.steps[1]?.attempt ?? 0) === (before.run.steps[1]?.attempt ?? 0) + 1 && after.run.steps[1]?.attempts?.at(-1)?.ended === "replaced", await states(runId));
  check("C: …the grant is a new revision with exactly the widened line", grantAfter.revision === grantBefore.revision + 1 && grantAfter.commands.allow.includes("pandoc --version"));
  check("C: …the journal says who decided where and what changed", journal.some((entry) => (entry.decision ?? "") === "새 판을 승인함(사람) · PC에서 정함") && journal.some((entry) => (entry.decision ?? "").startsWith("멈추고 새 계획대로(사람) · 텔레그램에서 정함"))
    && journal.some((entry) => entry.checked.startsWith("지시: 2단계")) && journal.some((entry) => entry.checked === "허락 범위 넓어짐: 묻지 않는 명령: pandoc --version"));
  const resent = await wait(async () => ["waiting_external", "dispatched", "running"].includes((await view(runId)).run.steps[1]?.state ?? ""), 60_000);
  check("C: …the new step 2 was sent anew (nothing unknown sent again)", resent, await states(runId));
  await openNote(TITLE);
  await scrollToRun();
  check("C (screen): the run card shows step 2 as its new attempt", await visible(".team-run .team-run-step", "(2번째)"));
  await shot("04-고친-뒤-일감");

  // ── Z6. a member's model changed → the sheet once ──
  const team = (await api<Team[]>(`/api/bots/teams?workId=${work.id}`))[0]!;
  const member = team.members.find((entry) => entry.state === "active")!;
  await api(`/api/sessions/${member.sessionId}`, "PATCH", { model: "claude-opus-4-1" });
  await load();
  // The project page may already be on screen after the reload (its last place): the sheet then opens by itself.
  if (!(await visible("[data-tools-sheet]", undefined, 10_000))) await openNote(TITLE);
  check("Z6: the team page's first open after the change shows the sheet: why and last caught per step and check", await visible("[data-tools-sheet]", "모델") && await visible("[data-tools-sheet] .tools-table", "한 번도 걸린 적 없음"));
  await shot("05-도구가-바뀌었습니다");
  const stepsBefore = JSON.stringify((await view(runId)).run.steps.map((step) => [step.id, step.instruction]));
  await shown("[data-tools-sheet] .button", "그대로 둔다").click();
  await load();
  await openNote(TITLE);
  check("Z6: …shown once (the next open shows nothing); nothing changed", !(await visible("[data-tools-sheet]", undefined, 5_000)) && JSON.stringify((await view(runId)).run.steps.map((step) => [step.id, step.instruction])) === stepsBefore);

  // ── Z5. 다음에는 더 짧게 on 지금 ──
  {
    const db = new DatabaseSync(join(dataDir, "state.sqlite"));
    db.exec("PRAGMA busy_timeout = 5000");
    const at = Date.now();
    const offer = { id: "rig-offer", runId, workId: work.id, teamId: team.id, planHash: after.run.revisionHash, state: "open", createdAt: at, updatedAt: at, proposalId: null,
      items: [{ key: "untouched:정리|work|이번 주 정할 것을 결정 메모 초안 한 장으로 묶습니다", source: "untouched", seq: 1, role: "정리", what: "1단계 「정리」 — 이번 주 정할 것을 결정 메모 초안 한 장으로 묶습니다", record: "지난 3번 모두 손대지 않고 지나감" }] };
    db.prepare("INSERT INTO amend_shorten (id, run_id, work_id, state, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(offer.id, offer.runId, offer.workId, offer.state, JSON.stringify(offer), at, at);
    db.close();
  }
  // Written into the table directly (no event): the list sees it at once; the screen after a reload.
  const listed = await wait(async () => Boolean(await cardOf("shorten_suggestion")), 30_000);
  await load();
  const shortenCard = await openCard("shorten_suggestion");
  check("Z5: 지금 shows 「다음에는 더 짧게」 (one card in the one list) with the record and 빼기 · 합치기 · 도구 · 스킬로 · 그대로; nothing changed", listed && await visible(`${shortenCard} .person-card-headline`, "다음에는 더 짧게") && await visible(`${shortenCard} .person-card-basis-lines`, "지난 3번 모두 손대지 않고 지나감")
    && await visible(`${shortenCard} [data-choice="remove"]`) && await visible(`${shortenCard} [data-choice="keep"]`) && JSON.stringify((await view(runId)).run.steps.map((step) => [step.id, step.instruction])) === stepsBefore);
  await shot("06-지금-더-짧게");
  if (shots) {
    await prefs("dark"); await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openCard("shorten_suggestion"); await shot("13-어두운-지금-더-짧게");
    await openNote(TITLE); await scrollToRun(); await shot("14-어두운-고친-뒤-일감");
    await prefs("light");
  }
  writeFileSync(join(out, "run-end.json"), JSON.stringify(await view(runId), null, 1));
  writeFileSync(join(out, "shots.json"), JSON.stringify(shotNames));
  void ({} as PersonCard | Snapshot);
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.message.split("\n")[0]! : String(error));
  if (shots) await page?.screenshot({ path: join(out, "zz-failed.png") }).catch(() => undefined);
} finally {
  await browser?.close().catch(() => undefined);
  await stopGateway();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
