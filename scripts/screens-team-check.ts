// What a person sees of a project team, end to end in the built UI (0.5.7 B8, ux/briefs/screens-team-057-brief.md):
// a project with a note the person wrote → the list column's quiet 「팀 꾸리기」 row → the creator's conversation opens
// with the live 작전지도 beside it → the person answers the plan's question from the plan's side (the plan changes: 2판,
// four steps) → 「이 판(2판)으로 팀 만들기」 sends THAT revision's hash → the making of the team, step by step → the
// members in the list column's 팀 with one state word each → a step waits for the vendor: 지금 lists it under 회신 and
// the project page's run card offers 회신 옴 → pressed there → the run ends by rule → the note renders 작전지도 and
// 업무일지 (four parts as list items). Then (follow-up, 2026-12-02) the held requests end to end: a member tries
// commands outside the 허락 범위 (fake-team 「시험 실행:」) → ONE card in its conversation, on the run card and under
// 지금 → 이번만 허용 / 범위에 추가 (a new grant revision; the same command not held again) / 거절; the gateway killed during
// a resumed turn → 결과 확인 필요 → 원본 확인 턴, 다시 실행; 회신 옴 from 지금; 일지 다시 쓰기; entrance C; a second
// project whose grant allows 2 requests a day: the 409 path, the budget card (이어서 하기 / 여기까지), 건너뛰기,
// 허락 범위 일시 멈춤 / 다시 켜기 / 거두기, 팀 해산.
// 0.5.8 (unit 51f): the 0.5.7 rows and step keys this rig pressed (지금's 사람 / 회신 rows, the run card's 정하기 / 회신 옴 /
// 원본 확인 턴 / 다시 실행, the member's 0.5.7 cards) are THE person's cards now (apps/web/src/cards): the same steps press
// the card's choices and the passages' actions, with the same assertions about the outcome (who is told, what the step
// does, what the grant holds). The plan's approval goes through its card (one press); the hash bound is checked on the
// proposal it approved.
//
// Real parts: the built gateway (apps/host/dist) and its routes, the built UI (apps/web/dist) in Chromium (headless
// shell). Stand-ins: the engines (fake-claude.mjs / fake-codex.mjs with fake-creator.mjs and fake-team.mjs), the
// keyring (fake-secret.mjs). No network; no seeded screen data. The gateway is stopped by its PID.
//
// Usage (through ux/run-isolated.sh, after the web and host builds):
//   node scripts/screens-team-check.ts <out-dir> [--shots]
// One PASS/FAIL line per check; exits 1 when any failed. With --shots: Chromium PNGs of every surface (light 1440×900,
// narrow 1000×800, and dark), named for the owner's page.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright-core";
import type { ApprovalGrant, ProjectPage, ProjectWrite, ProposalView, RunView, Session, Snapshot, Team, TranscriptItem, WorkflowStep } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-screens-team")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
// --webkit: the same real state captured in WebKitGTK (the engine the Linux app runs on), off screen, through
// scripts/webkit-design-shots.py, twice: while a step waits for the vendor, and at the end.
const webkit = process.argv.includes("--webkit");
const dataDir = mkdtempSync(join(tmpdir(), "wb-screens-team-"));
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const note = (line: string) => console.log(`NOTE ${line}`);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Waits for the condition, bounded generously (a slow, shared machine). */
const wait = async (what: () => boolean | Promise<boolean>, ms = 90_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(200); }
  return false;
};

const TITLE = "HNMR 재도전 준비";
const GOAL = "HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.";

let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;

// One token and, after the first start, one port: a restarted gateway is the same address for the open page.
const TOKEN = randomBytes(18).toString("base64url");
let port = 0;
async function startGateway() {
  child = spawn(process.execPath, [process.env.SCREENS_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_TEAM_SLOW_MS: "9000", FAKE_TEAM_AFTER_WAIT_MS: "0", WORKBENCH_TOKEN: TOKEN, ...(port ? { WORKBENCH_PORT: String(port) } : {}),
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
  port = Number(new URL(ready.url).port);
  console.log(`gateway pid ${running.pid} on ${new URL(ready.url).host}`);
}

async function stopGateway(signal: NodeJS.Signals = "SIGTERM") {
  const running = child;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill(signal);
  await exited;
  console.log(`gateway ${running.pid} stopped`);
}

const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
  // A refused connection right after a browser pass is retried briefly (the gateway is the same; the line says if not).
  let response: Response | null = null;
  for (let attempt = 0; attempt < 5 && !response; attempt += 1) {
    try { response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
    catch (error) { if (attempt === 4) throw new Error(`${method} ${path}: ${error instanceof Error ? error.message : String(error)} (gateway ${child?.exitCode ?? child?.signalCode ?? "running"})`); await sleep(1_000); }
  }
  if (!response) throw new Error("unreachable");
  const text = await response.text();
  if (response.status >= 300) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
};
const snapshot = () => api<Snapshot>("/api/snapshot");

let page = null as unknown as Page;
const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(out, `${name}.png`) }); };
/** Only what is shown: a tab behind keeps its pane mounted, hidden. */
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string) => wait(async () => (await page.locator(text ? `${selector}:visible` : `${selector}:visible`, text ? { hasText: text } : {}).count()) > 0, 60_000);


/** DOM steps for the WebKitGTK pass: only what is shown (a tab behind keeps its pane mounted, hidden). */
const PRELUDE = "const $ = (s, t) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length > 0 && (!t || e.textContent.includes(t)))[0]; const click = (s, t) => { const e = $(s, t); if (e) e.click(); return Boolean(e); }";
type WebkitScreen = { name: string; steps: Record<string, unknown>[]; viewport?: { width: number; height: number }; settle?: number };
const into = (title: string) => [
  { js: "click('.rail-places button', '프로젝트')", pause: 400 },
  { js: `if (!$('.nav-back')) {} else if (!$('.nav-project-name', ${JSON.stringify(title)})) click('.nav-back')`, pause: 400 },
  { js: `if (!$('.nav-project-name', ${JSON.stringify(title)})) click('.side-row', ${JSON.stringify(title)})`, pause: 500 },
  { wait: "$('.nav-inside-team .team-row') || $('.team-quiet')" },
];
const intoProject = into(TITLE);
function webkitPass(label: string, themes: string[], screens: WebkitScreen[]) {
  if (!webkit) return;
  const dir = join(out, "webkit", label); mkdirSync(dir, { recursive: true });
  const scenario = { outDir: dir, base: ready!.url, token: ready!.token, url: `${ready!.url}/?token=${ready!.token}`, appReady: "document.querySelector('.nav-rail') !== null",
    viewport: { width: 1440, height: 900 }, themes, prelude: PRELUDE, invariants: {}, screens };
  const file = join(dir, "scenario.json");
  writeFileSync(file, JSON.stringify(scenario, null, 1));
  const run = spawnSync("python3", ["scripts/webkit-design-shots.py", file], { encoding: "utf8", timeout: 600_000 });
  writeFileSync(join(dir, "webkit.log"), `${run.stdout ?? ""}\n${run.stderr ?? ""}`);
  for (const line of (run.stdout ?? "").split("\n").filter((entry) => /^(PASS|FAIL) WebKitGTK/.test(entry))) console.log(`  ${line}`);
  check(`WebKitGTK frames (${label})`, run.status === 0, run.status === 0 ? dir : (run.stderr ?? "").split("\n").slice(-3).join(" "));
}
/** The WebKitGTK window moved the shared layout: the open page offers to keep its own; keep it (the notice leaves). */
async function keepLayout() {
  if (!webkit) return;
  // The pass set its themes through the shared preferences: back to light for this page.
  await prefs("light");
  const keep = page.getByText("현재 배치로 저장", { exact: true });
  if (await wait(async () => (await keep.count()) > 0, 8_000)) await keep.first().click().catch(() => undefined);
}

let browser: import("playwright-core").Browser | null = null;
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
const userTexts = async (id: string) => (await items(id)).filter((item): item is Extract<TranscriptItem, { kind: "user" }> => item.kind === "user").map((item) => item.text);
async function openProject(title: string) {
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  if (await page.locator(".nav-project-name:visible", { hasText: title }).count()) return;
  if (await page.locator(".nav-back:visible").count()) await shown(".nav-back").click();
  await shown(".side-row", title).click();
  await shown(".nav-project-name", title).waitFor({ timeout: 30_000 });
}
async function openNote(title: string) { await openProject(title); await shown(".nav-note").click(); await shown(".pn-figures").waitFor({ timeout: 30_000 }); }
async function openNow() { await page.locator(".rail-places button", { hasText: "지금" }).first().click(); await shown(".now-home").waitFor({ timeout: 30_000 }); }
async function unfoldNow() {
  await wait(async () => (await page.locator("[data-now-cards]:visible").count()) > 0, 20_000);
  if (await page.locator("[data-now-cards=\"folded\"]:visible").count()) await shown("[data-now-cards=\"folded\"]").click();
}
/** A card that waits (not decided), by kind, inside a place. */
const openCard = (place: string, kind: string) => `${place} .person-card[data-card-kind="${kind}"]`;
const choiceKey = (place: string, kind: string, choice: string) => `${openCard(place, kind)} [data-choice="${choice}"] .button`;
async function openMember(title: string, name: string) { await openProject(title); await shown(".nav-inside-team .team-row", name).click(); }
async function makeProject(title: string, extra: string) {
  const work = await api<{ id: string }>("/api/works", "POST", { title, cwd: null });
  // Named by the person: the app's auto-naming leaves it alone.
  await api(`/api/works/${work.id}`, "PATCH", { title });
  let notePage = await api<ProjectPage>(`/api/projects/${work.id}`);
  notePage = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${title}\n\n목표: ${GOAL}\n\n업체 담당자는 화요일에만 답한다.\n\n${extra}\n`, baseRevision: notePage.note.revision })).page;
  await api<ProjectWrite>(`/api/projects/${work.id}/entries`, "POST", { section: "decision", text: "이번에는 요청서 준비까지만 한다", baseRevision: notePage.note.revision });
  return work.id;
}
let runId = "";
const view = (id = runId) => api<RunView>(`/api/bots/runs/${id}`);
const stepOf = async (seq: number, id = runId) => (await view(id)).run.steps.find((step) => step.seq === seq)!;
const steps = async (id = runId) => (await view(id)).run.steps.map((step) => `${step.seq}:${step.state}/${step.attempt}`).join(" ");
const heldAt = (seq: number, id = runId) => wait(async () => { const step = await stepOf(seq, id); return step.state === "waiting_person" && step.waiting?.kind === "person" && Boolean(step.waiting.hold); }, 150_000);
const holdOf = (step: WorkflowStep) => (step.waiting?.kind === "person" ? step.waiting.hold ?? null : null);

try {
  await startGateway();
  const workA = await makeProject(TITLE, "시험: 범위 밖 실행");
  await prefs("light");
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  const approvals: unknown[] = [];
  // 0.5.8: the approval goes through the plan's card (/decide, bound to the card's revision, which binds the plan's hash) or the 0.5.7 route.
  page.on("request", (request) => { if (request.method() === "POST" && (request.url().includes("/approve") || /\/api\/bots\/cards\/plan[^/]*\/decide/.test(request.url()))) approvals.push(request.postDataJSON()); });
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), workA);
  await page.goto(`${ready!.url}/?token=${ready!.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });

  // ── A. 팀 꾸리기 → the plan → approve → the team ──
  await openProject(TITLE);
  check("inside the project: one quiet row 「팀 꾸리기」", await visible(".team-quiet .team-row", "팀 꾸리기"));
  await shot("01-목록칸-팀없음");
  await shown(".team-quiet .team-row", "팀 꾸리기").click();
  check("the creator's conversation opened with the 작전지도 beside it", await visible(".beside[data-over=\"chat\"] .team-plan"));
  check("…the plan shows what was understood, with basis marks", await visible(".team-basis", "기록에서 확인") && await visible(".team-basis", "아직 모름"));
  const proposalId = (await api<{ id: string }[]>(`/api/bots/proposals?workId=${workA}`))[0]!.id;
  await shot("02-크리에이터-나란히-1판");
  await shown(".team-choice", "수정 완료 확인까지").click();
  await page.getByRole("button", { name: "이렇게 답하기" }).click();
  const grew = await wait(async () => (await page.locator(".team-steps:visible li").count()) === 7);
  // The creator is told of the answer in its conversation and may write one more revision: wait until it is done (its
  // conversation idle after a second turn) and the key carries the newest revision (a key pressed on a revision that is
  // being replaced is refused, as it should be — that is the 409 path tested on project B).
  const creatorSession = (await api<ProposalView>(`/api/bots/proposals/${proposalId}`)).proposal.creatorSessionId;
  if (creatorSession) await wait(async () => (await items(creatorSession)).filter((item) => item.kind === "turnEnd").length >= 2 && (await snapshot()).sessions.find((entry) => entry.id === creatorSession)?.status === "idle", 60_000);
  await wait(async () => (await shown(".team-plan-foot .button.primary").getAttribute("data-hash")) === (await api<ProposalView>(`/api/bots/proposals/${proposalId}`)).proposal.revisions.at(-1)!.hash, 30_000);
  const plan = await api<ProposalView>(`/api/bots/proposals/${proposalId}`);
  const shownHash = await shown(".team-plan-foot .button.primary").getAttribute("data-hash");
  check("the answer changed the plan: a new revision (seven steps with the trial commands), shown", grew && shownHash === plan.proposal.revisions.at(-1)!.hash, `${plan.proposal.revisions.length}판`);
  // The plan's card for that revision is in the list the panel reads (else the key is the 0.5.7 route; either binds the hash).
  await wait(async () => (await api<{ cards: { kind: string; subject: { proposalId?: string | null }; basis: { documents: { revision: unknown }[] } }[] }>("/api/bots/cards")).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === proposalId && card.basis.documents[0]?.revision === plan.proposal.revisions.length), 30_000);
  await shot("03-크리에이터-나란히-답한뒤");
  await page.setViewportSize({ width: 1000, height: 800 });
  check("narrow (1000 px): a 대화 | 작전지도 switch, the conversation in front", await wait(async () => (await page.locator(".beside[data-narrow=\"one\"] .beside-switch:visible").count()) === 1) && (await shown(".beside").getAttribute("data-front")) === "chat");
  await shot("04-크리에이터-좁은창-대화");
  await shown(".beside-switch-key", "작전지도").click();
  check("…the switch puts the 작전지도 in front", (await shown(".beside").getAttribute("data-front")) === "content");
  await shot("05-크리에이터-좁은창-작전지도");
  await page.setViewportSize({ width: 1440, height: 900 });
  await shown(".team-plan-foot .button.primary").click();
  check("approve bound the shown revision's hash (the plan's card or the approve route)", await wait(() => approvals.length > 0) && await wait(async () => (await api<ProposalView>(`/api/bots/proposals/${proposalId}`)).proposal.approvedHash === shownHash), `${JSON.stringify(approvals[0])}`);
  check("the making of the team is shown step by step, then done", await visible(".team-provision .team-sub", "팀을 만들었습니다"));
  await shot("06-팀만들기-진행");
  const team = (await api<Team[]>(`/api/bots/teams?workId=${workA}`))[0]!;
  const worker = team.members.find((member) => member.name === "자료 점검")!.sessionId!;
  check("팀 lists the members with their words, and the run line", await wait(async () => (await page.locator(".nav-inside-team .team-row").count()) === team.members.length) && await visible(".team-run-line", "일감"));
  check("members' conversations carry 팀원, the creator's 작전지도", await visible(".nav-inside-chats .team-badge", "팀원") && await visible(".nav-inside-chats .team-badge", "작전지도"));
  runId = (await api<{ id: string; teamId: string }[]>(`/api/bots/runs?workId=${workA}`)).find((run) => run.teamId === team.id)!.id;

  // ── A. held requests: 이번만 허용 / 범위에 추가 / 거절 ──
  check("step 3 (make deploy) is held: the step waits for the person", await heldAt(3), await steps());
  await openMember(TITLE, "자료 점검");
  check("…ONE card in the member's conversation", await wait(async () => (await page.locator(`${openCard(".team-member-cards:visible", "hold")}`).count()) === 1));
  check("…the card names the command and says it was not run", await visible(`${openCard(".team-member-cards", "hold")} .person-card-headline`, "make deploy") && await visible(`${openCard(".team-member-cards", "hold")} [data-line="stopped"]`, "실행되지 않았습니다"));
  await shown(openCard(".team-member-cards", "hold")).scrollIntoViewIfNeeded();
  await shot("16-허락범위밖-팀원대화-카드");
  await openNote(TITLE);
  check("…the run card says 사람 기다림 on that step, with the same card under the steps", await visible(".team-run-steps li[data-state=\"waiting_person\"]") && await visible(choiceKey(".team-run", "hold", "once"), "이번만 허용"));
  await shown(".team-page").scrollIntoViewIfNeeded();
  await shot("17-허락범위밖-프로젝트화면");
  await openNow(); await unfoldNow();
  check("…지금 lists it as a card with the three answers", await visible(openCard(".cards-now", "hold"), "허락 범위 밖 요청") && await visible(choiceKey(".cards-now", "hold", "once"), "이번만 허용") && await visible(choiceKey(".cards-now", "hold", "add"), "범위에 추가") && await visible(choiceKey(".cards-now", "hold", "deny"), "거절"));
  await shot("18-허락범위밖-지금");
  webkitPass("held", ["light", "dark"], [
    { name: "held-card-member", steps: [...intoProject, { js: "click('.nav-inside-team .team-row', '자료 점검')", wait: "$('.team-member-cards .person-card')" }, { js: "$('.team-member-cards .person-card').scrollIntoView({ block: 'center' })", pause: 300 }] },
    { name: "held-now", steps: [{ js: "click('.rail-places button', '지금')", wait: "$('[data-now-cards]')" }, { js: "if ($('[data-now-cards=\"folded\"]')) click('[data-now-cards=\"folded\"]')", wait: "$('.cards-now .person-card')" }] },
    { name: "held-project", steps: [...intoProject, { js: "click('.nav-note')", wait: "$('.team-run')" }, { js: "$('.team-page').scrollIntoView({ block: 'start' })", pause: 300 }] },
  ]);
  await keepLayout();
  await openMember(TITLE, "자료 점검");
  const before3 = (await userTexts(worker)).length;
  await shown(choiceKey(".team-member-cards", "hold", "once")).click();
  check("이번만 허용: the card says so", await visible(".team-member-cards .person-card-decided", "정함: 이번만 허용 · PC에서"));
  check("…the member is told in a new request", await wait(async () => (await userTexts(worker)).slice(before3).some((text) => text.includes("허락 범위 밖 요청") && text.includes("이번만 허용했습니다"))));
  check("…and the step goes on to its end", await wait(async () => (await stepOf(3)).state === "verified", 150_000), await steps());

  const grantId = team.grantId!;
  const revisionsBefore = (await api<{ revisions: unknown[] }>(`/api/grants/${grantId}`)).revisions.length;
  check("step 4 (make release) is held", await heldAt(4), await steps());
  await openMember(TITLE, "자료 점검");
  await shown(choiceKey(".team-member-cards", "hold", "add")).click();
  check("범위에 추가: the card names what was added", await visible(".team-member-cards .person-card-decided", "묻지 않고 쓰는 명령: make release"));
  await shown(".team-member-cards .person-card-decided", "make release").scrollIntoViewIfNeeded();
  await shot("19-범위에추가-카드");
  const grantNow = await api<{ grant: ApprovalGrant; revisions: unknown[] }>(`/api/grants/${grantId}`);
  check("…the grant has a new revision with the command", grantNow.revisions.length === revisionsBefore + 1 && grantNow.grant.commands.allow.some((entry) => entry.endsWith(" make release")), `${revisionsBefore} → ${grantNow.revisions.length}`);
  check("…the step goes on to its end", await wait(async () => (await stepOf(4)).state === "verified", 150_000), await steps());
  await openNote(TITLE);
  check("…the project page's 허락 범위 shows the added line", await visible(".team-grant li", "묻지 않고 쓰는 명령: make release") && await visible(".team-grant .ui-card-tags", "2판"));
  await shown(".team-grant").scrollIntoViewIfNeeded();
  await shot("20-허락범위-추가된줄");

  check("step 5: make release runs without asking; make deploy is held again", await heldAt(5), await steps());
  const five = holdOf(await stepOf(5));
  check("…the held one is make deploy, not make release", Boolean(five && five.request.targets.join(" ").includes("make deploy") && !five.request.targets.join(" ").includes("make release")), five?.request.targets.join(" ") ?? "");
  await openNow(); await unfoldNow();
  const before5 = (await userTexts(worker)).length;
  await shown(choiceKey(".cards-now", "hold", "deny")).click();
  check("거절 (from 지금): the line says so", await visible(".cards-now .person-card-decided", "정함: 거절 · PC에서"));
  check("…the member is told", await wait(async () => (await userTexts(worker)).slice(before5).some((text) => text.includes("거절했습니다"))));
  check("…and the step ends as the gateway decides (the member finished without it)", await wait(async () => (await stepOf(5)).state === "verified", 150_000), await steps());

  // ── A. 회신 옴 from 지금; killed during the resumed turn → 결과 확인 필요 → 원본 확인 턴, 다시 실행 ──
  check("step 6 waits for the vendor's reply", await wait(async () => (await stepOf(6)).state === "waiting_external", 150_000), await steps());
  await openNow(); await unfoldNow();
  check("지금: the reply as a quiet row 「회신 기다림」", await visible(".cards-now .passage-row[data-passage=\"waiting_external\"]", "M2PI의 수정 회신"));
  await shot("08-지금-기다리는것");
  await openNote(TITLE);
  check("project page: the run card offers 회신 옴 too", await visible(".team-run-steps li[data-state=\"waiting_external\"]") && await visible(".team-run .passage-row[data-passage=\"waiting_external\"] .button", "회신 옴"));
  await shot("09-프로젝트화면-팀-일감");
  // The vendor's reply, saved into the project (what a person would do before pressing 회신 옴).
  const cwdA = (await snapshot()).works.find((entry) => entry.id === workA)!.cwd;
  mkdirSync(join(cwdA, "회신"), { recursive: true });
  writeFileSync(join(cwdA, "회신", "답장.md"), "M2PI: 수정했습니다.\n");
  await openNow(); await unfoldNow();
  await shown(".cards-now .passage-row[data-passage=\"waiting_external\"] .button", "회신 옴").click();
  check("회신 옴 from 지금: the step's resumed turn runs", await wait(async () => (await stepOf(6)).state === "running", 60_000), await steps());
  await stopGateway("SIGKILL");
  await startGateway();
  check("killed during that turn, started again: 결과 확인 필요", await wait(async () => (await stepOf(6)).state === "needs_check", 60_000), await steps());
  await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
  await openNote(TITLE);
  check("…the run card offers 원본 확인 턴 and 다시 실행", await visible(".team-run-steps li[data-state=\"needs_check\"]") && await visible(choiceKey(".team-run", "needs_check", "check"), "원본 확인 턴") && await visible(choiceKey(".team-run", "needs_check", "retry"), "다시 실행"));
  await shown(".team-page").scrollIntoViewIfNeeded();
  await shot("21-결과확인필요-프로젝트화면");
  const beforeCheck = (await userTexts(worker)).length;
  await shown(choiceKey(".team-run", "needs_check", "check")).click();
  check("원본 확인 턴: a read-only request went to the member; the step still needs a check", await wait(async () => (await userTexts(worker)).slice(beforeCheck).some((text) => text.includes("원본 확인")) && (await stepOf(6)).state === "needs_check" && !(await stepOf(6)).checking, 90_000), await steps());
  // The card after the check turn (its 원본 확인 턴 is spent): 다시 실행 on the card that waits now.
  await wait(async () => (await page.locator(`${openCard(".team-run", "needs_check")}:visible [data-choice="retry"] .button:not([disabled])`).count()) > 0, 60_000);
  await shown(choiceKey(".team-run", "needs_check", "retry")).click();
  check("다시 실행: attempt 2 ends the step", await wait(async () => { const step = await stepOf(6); return step.state === "verified" && step.attempt === 2; }, 150_000), await steps());
  check("the run ends by rule", await wait(async () => (await view()).run.state === "done", 150_000), await steps());
  check("…the run card says 끝남 and every criterion is ticked", await visible(".team-run .ui-card-tags", "끝남") && await wait(async () => (await page.locator(".team-criteria:visible input:checked").count()) === (await view()).run.doneCriteria.length));
  await shot("12-프로젝트화면-일감끝");
  // 기록 (F2) from the project page's 허락 범위: the held commands, the person's three answers, newest first, in words.
  await shown("[data-grant-record]").click();
  check("기록 보기: the record lists what was held and the person's answers (이번만 허용, 범위에 추가, 거절)", await visible("[data-audit] tr[data-audit-decision=\"hold\"]") && await visible("[data-audit] td", "사람이 이번만 허용") && await visible("[data-audit] td", "사람이 범위에 추가") && await visible("[data-audit] td", "사람이 거절"));
  check("…no ids or hashes in the record", !/[0-9a-f]{12}/.test((await shown("[data-audit] table").textContent()) ?? ""));
  await shown("[data-audit] select[aria-label=\"결정으로 거르기\"]").selectOption("hold");
  check("…filtered by decision: only 보류 lines", await wait(async () => (await page.locator("[data-audit] tr[data-audit-decision]:visible").count()) > 0 && (await page.locator("[data-audit] tr[data-audit-decision]:not([data-audit-decision=\"hold\"]):visible").count()) === 0));
  await shot("12b-기록");
  await shown("[data-audit] .button", "닫기").click();

  // ── A. the note; 일지 다시 쓰기 ──
  await wait(async () => ((await api<ProjectPage>(`/api/projects/${workA}`)).note.source ?? "").includes("## 업무일지"));
  await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
  await openNote(TITLE);
  check("the note shows 작전지도 and 업무일지 as headings", await visible(".pn-body h2", "작전지도") && await visible(".pn-body h2", "업무일지"));
  check("…an entry's four parts are list items with bold labels", await visible(".pn-body li strong", "확인한 내용") && await visible(".pn-body li strong", "다음 단계"));
  const noteText = (await api<ProjectPage>(`/api/projects/${workA}`)).note.source ?? "";
  writeFileSync(join(out, "note-after.md"), noteText);
  const journalShown = noteText.slice(noteText.indexOf("## 업무일지")).replace(/<!--[\s\S]*?-->/g, "");
  check("…evidence names documents and conversations, no hashes or ids (hidden markers aside)", !/sha256|[0-9a-f]{8}/.test(journalShown), (/sha256 [0-9a-f]+|[0-9a-f]{8}/.exec(journalShown)?.[0]) ?? "");
  await shown(".pn-body h2", "작전지도").scrollIntoViewIfNeeded(); await shot("10-노트-작전지도");
  await shown(".pn-body h2", "업무일지").scrollIntoViewIfNeeded(); await shot("11-노트-업무일지");
  await shown(".pn-figures").scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "프로젝트 메뉴" }).first().click();
  await page.getByText("일지 다시 쓰기", { exact: true }).first().click();
  check("일지 다시 쓰기 (project ⋯ menu): the note's journal written again from the record", await visible(".top-notice, [role=\"status\"]", "업무일지를 기록에서 다시 썼습니다"));

  // ── A. entrance C: a finished ordinary conversation's ⋯ → 이 작업을 다음에도 맡기기 ──
  const plain = await api<Session>(`/api/works/${workA}/sessions`, "POST", { provider: "claude", purpose: "지난 신청 정리" });
  await api(`/api/sessions/${plain.id}/messages`, "POST", { requestId: `rig-${Date.now()}`, text: "지난 신청서의 지적 사항을 정리해 줘", refs: [], create: null, mode: "auto", attachments: [], plan: false });
  await wait(async () => (await snapshot()).sessions.find((session) => session.id === plain.id)?.status === "idle" && (await items(plain.id)).some((item) => item.kind === "turnEnd"));
  await openProject(TITLE);
  await shown(".nav-inside-chats .side-row", "지난 신청 정리").click();
  await shown(".note-head-more").click();
  check("entrance C: the finished conversation's ⋯ offers 이 작업을 다음에도 맡기기", await visible("[role=\"menuitem\"]", "이 작업을 다음에도 맡기기"));
  await shot("22-입구C-메뉴");
  await shown("[role=\"menuitem\"]", "이 작업을 다음에도 맡기기").click();
  check("…the creator opens with its plan beside it", await wait(async () => (await api<{ entrance: string | null }[]>(`/api/bots/proposals?workId=${workA}`)).some((entry) => entry.entrance === "repeat")) && await visible(".beside[data-over=\"chat\"] .team-plan"));

  // ── B. a project whose grant allows 2 requests a day: the 409 path, the budget card, 건너뛰기, grant keys, 팀 해산 ──
  const TITLE_B = "학회 발표 준비";
  const workB = await makeProject(TITLE_B, "시험: 하루 요청 2번");
  await openProject(TITLE_B);
  await shown(".team-quiet .team-row", "팀 꾸리기").click();
  await visible(".team-plan-head .team-badge", "1판");
  // Read the cards list now so the plan's 1판 card is the one this window holds when the key is pressed (the 409 path).
  await wait(async () => (await api<{ cards: { kind: string }[] }>("/api/bots/cards")).cards.some((card) => card.kind === "plan_approval"), 30_000);
  const proposalB = (await api<{ id: string; creatorSessionId: string }[]>(`/api/bots/proposals?workId=${workB}`)).find((entry) => entry.creatorSessionId)!;
  // The plan on screen is held back while the creator writes a new revision: the key still carries the old hash.
  let release: () => void = () => undefined;
  const released = new Promise<void>((done) => { release = done; });
  await page.route(`**/api/bots/proposals/${proposalB.id}`, async (route) => { await released; await route.continue().catch(() => undefined); });
  await api(`/api/sessions/${proposalB.creatorSessionId}/messages`, "POST", { requestId: `rig-${Date.now()}`, text: "질문에 답했습니다. 「이번 목표는 요청서 준비까지인가요, 업체의 수정 완료 확인까지인가요?」 → 요청서 준비까지", refs: [], create: null, mode: "auto", attachments: [], plan: false });
  await wait(async () => (await api<ProposalView>(`/api/bots/proposals/${proposalB.id}`)).proposal.revisions.length >= 2);
  await shown(".team-plan-foot .button.primary").click();
  if (await page.locator(".team-plan-foot .button:visible", { hasText: "그대로 진행" }).count()) await shown(".team-plan-foot .button", "그대로 진행").click();
  // (0.5.8: through the plan's card the stale key answers the card's line 「바뀌었습니다. 다시 확인해 주세요.」; through the
  // approve route 「제안이 바뀌었습니다」 — either way nothing is approved.)
  check("409: the key's revision was replaced meanwhile → 「…바뀌었습니다…」 in place, nothing approved", await wait(async () => /제안이 바뀌었습니다|바뀌었습니다\. 다시 확인해 주세요/.test((await shown(".team-plan-foot").textContent()) ?? ""), 60_000) && (await api<ProposalView>(`/api/bots/proposals/${proposalB.id}`)).proposal.state === "interviewing");
  await shot("23-409-제안이바뀜");
  release();
  await page.unroute(`**/api/bots/proposals/${proposalB.id}`);
  check("…the plan re-read shows the new revision on the key", await wait(async () => /이 판\([2-9]판\)|그대로 승인/.test((await shown(".team-plan-foot .button.primary").textContent()) ?? "") && (await shown(".team-plan-head .team-badge").textContent())?.trim() !== "1판"));
  // The key as it is now (the plan's card when listed for this revision, else the 0.5.7 route with its 그대로 진행).
  const approvedB = async () => ["approved", "provisioning", "active"].includes((await api<ProposalView>(`/api/bots/proposals/${proposalB.id}`)).proposal.state);
  let presses = 0;
  for (let attempt = 0; attempt < 3 && !(await approvedB()); attempt += 1) {
    presses += 1;
    await shown(".team-plan-foot .button.primary").click();
    await wait(async () => (await approvedB()) || (await page.locator(".team-plan-foot .button:visible", { hasText: "그대로 진행" }).count()) > 0, 15_000);
    if (await page.locator(".team-plan-foot .button:visible", { hasText: "그대로 진행" }).count()) await shown(".team-plan-foot .button", "그대로 진행").click();
    await wait(approvedB, 15_000);
  }
  check("B: the plan on screen approved (one key), the team made", await approvedB() && await visible(".team-provision .team-sub", "팀을 만들었습니다") && await wait(async () => (await api<Team[]>(`/api/bots/teams?workId=${workB}`)).some((entry) => entry.state !== "disbanded"), 60_000),
    `presses of the key: ${presses} · ${(await api<ProposalView>(`/api/bots/proposals/${proposalB.id}`)).proposal.state} · ${(await shown(".team-plan-foot").textContent().catch(() => "")) ?? ""}`);
  const teamB = (await api<Team[]>(`/api/bots/teams?workId=${workB}`)).find((entry) => entry.state !== "disbanded")!;
  const runB = (await api<{ id: string; teamId: string }[]>(`/api/bots/runs?workId=${workB}`)).find((run) => run.teamId === teamB.id)!.id;
  const budgetHeld = () => wait(async () => (await view(runB)).run.steps.some((step) => step.waiting?.kind === "person" && Boolean(step.waiting.budget)), 150_000);
  check("B: the third request is over the day's limit: a budget card", await budgetHeld(), await steps(runB));
  const limited = (await view(runB)).run.steps.find((step) => step.waiting?.kind === "person" && step.waiting.budget)!;
  const limitLine = limited.waiting?.kind === "person" ? limited.waiting.budget!.line : "";
  await openMember(TITLE_B, limited.role ?? "자료 점검");
  check("…the card names the limit in the gateway's words (headed by its kind)", await visible(openCard(".team-member-cards", "limit_budget"), limitLine) && await visible(`${openCard(".team-member-cards", "limit_budget")} .entry-who`, "허락 범위의 한도"), limitLine);
  check("…it is not 작업 중; no 'wait and press again' wording", !((await shown(openCard(".team-member-cards", "limit_budget")).textContent()) ?? "").includes("작업 중") && !((await shown(openCard(".team-member-cards", "limit_budget")).textContent()) ?? "").includes("한도가 풀린 뒤"));
  await shown(openCard(".team-member-cards", "limit_budget")).scrollIntoViewIfNeeded();
  await shot("24-한도-카드");
  webkitPass("budget", ["light"], [
    { name: "budget-card", steps: [...into(TITLE_B), { js: `click('.nav-inside-team .team-row', ${JSON.stringify(limited.role ?? "자료 점검")})`, wait: "$('.team-member-cards .person-card')" }, { js: "$('.team-member-cards .person-card').scrollIntoView({ block: 'center' })", pause: 300 }] },
  ]);
  await keepLayout();
  await openMember(TITLE_B, limited.role ?? "자료 점검");
  const limitedRequests = (await view(runB)).run.steps.find((step) => step.id === limited.id)!.sent ?? 0;
  await shown(choiceKey(".team-member-cards", "limit_budget", "continue")).click();
  check("이어서 하기 while still over the limit: sent ONCE past it (the person's decision); the card says so", await visible(".team-member-cards .person-card-decided", "정함: 이어서 하기 · PC에서") && await wait(async () => { const step = (await view(runB)).run.steps.find((entry) => entry.id === limited.id)!; return (step.sent ?? 0) > limitedRequests || step.state !== "waiting_person"; }), await steps(runB));
  await shot("24b-한도-넘겨보냄");
  check("…the next request meets the limit again (the grant is unchanged)", await budgetHeld(), await steps(runB));
  await openNote(TITLE_B);
  const skipKey = page.locator(".team-run-steps li[data-state=\"waiting_person\"] .text-button:visible", { hasText: "건너뛰기" });
  if (await skipKey.count()) {
    await skipKey.first().click();
    check("건너뛰기 (run card): the step is skipped", await wait(async () => (await view(runB)).run.steps.some((step) => step.state === "skipped")), await steps(runB));
  } else note("건너뛰기 is not offered on a step held by the budget (RunView.current.actions)");
  // 여기까지: on a budget card when a step is held again, else on the run card.
  const limitedNow = (await wait(async () => (await view(runB)).run.steps.some((step) => step.waiting?.kind === "person" && Boolean(step.waiting.budget)), 20_000)) ? (await view(runB)).run.steps.find((step) => step.waiting?.kind === "person" && step.waiting.budget) : undefined;
  if (limitedNow) { await openMember(TITLE_B, limitedNow.role ?? "자료 점검"); await shown(choiceKey(".team-member-cards", "limit_budget", "end")).click(); }
  else { await openNote(TITLE_B); await shown(".team-run .text-button", "여기까지").click(); }
  check(`여기까지 (${limitedNow ? "the budget card" : "the run card"}): the run ends, by the person`, await wait(async () => { const run = (await view(runB)).run; return run.state === "done" && run.endedBy === "person"; }), await steps(runB));
  await openNote(TITLE_B);
  await shown(".team-grant").scrollIntoViewIfNeeded();
  await shown(".team-grant .button", "일시 멈춤").click();
  check("허락 범위 일시 멈춤: the grant is paused", await visible(".team-grant .ui-card-tags", "멈춤") && (await api<{ grant: ApprovalGrant }>(`/api/grants/${teamB.grantId}`)).grant.state === "paused");
  await shown(".team-grant .button", "다시 켜기").click();
  check("…다시 켜기: on again", await visible(".team-grant .ui-card-tags", "켜짐"));
  await shown(".team-grant .text-button", "거두기").click();
  check("거두기 asks first, saying what stays", await visible("[role=\"dialog\"]", "팀원 대화와 일감, 업무일지는 그대로 남습니다"));
  await shown("[role=\"dialog\"] .button", "거두기").click();
  check("…then the grant is revoked", await wait(async () => (await api<{ grant: ApprovalGrant }>(`/api/grants/${teamB.grantId}`)).grant.state === "revoked") && await visible(".team-grant .ui-card-tags", "거둠"));
  await shown(".team-tile .text-button", "팀 해산").click();
  check("팀 해산 asks first, saying what stays", await visible("[role=\"dialog\"]", "프로젝트, 노트, 작전지도, 업무일지, 팀원 대화는 그대로 남습니다"));
  await sleep(500); // the dialog's entrance (360 ms) has ended
  await shot("25-팀해산-확인");
  await shown("[role=\"dialog\"] .button", "팀 해산").click();
  check("…then the team is disbanded and the page says what stays", await visible(".team-page .pn-empty", "해산했습니다") && (await api<Team[]>(`/api/bots/teams?workId=${workB}`)).every((entry) => entry.state === "disbanded"));
  await shot("26-팀해산-뒤");

  // ── WebKitGTK frames of the end state, light and dark ──
  webkitPass("end", ["light", "dark"], [
    { name: "project-team-run-done", steps: [...intoProject, { js: "click('.nav-note')", wait: "$('.team-run')" }, { js: "$('.team-page').scrollIntoView({ block: 'start' })", pause: 300 }] },
    { name: "note-journal", steps: [...intoProject, { js: "click('.nav-note')", wait: "$('.pn-body h2', '업무일지')" }, { js: "$('.pn-body h2', '업무일지').scrollIntoView({ block: 'start' })", pause: 300 }] },
    { name: "creator-plan", steps: [...intoProject, { js: "click('.nav-inside-chats .side-row', '팀 꾸리기')", wait: "$('.team-plan')" }], settle: 800 },
    { name: "creator-narrow", viewport: { width: 1000, height: 800 }, steps: [...intoProject, { js: "click('.nav-inside-chats .side-row', '팀 꾸리기')", wait: "$('.beside-switch')" }], settle: 800 },
    { name: "creator-narrow-plan", viewport: { width: 1000, height: 800 }, steps: [{ js: "click('.beside-switch-key', '작전지도')", wait: "$('.team-plan')" }], settle: 600 },
    { name: "list-narrow-760", viewport: { width: 760, height: 800 }, steps: [...intoProject, { js: "click('.nav-note')", wait: "$('.team-run')" }], settle: 800 },
  ]);
  await prefs("light");
  await keepLayout();
  if (shots) {
    await prefs("dark");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNote(TITLE); await shown(".team-page").scrollIntoViewIfNeeded();
    await shot("13-프로젝트화면-어두운");
    await prefs("light");
  }
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.message.split("\n")[0]! : String(error));
  if (shots) await page?.screenshot({ path: join(out, "zz-failed.png") }).catch(() => undefined);
  if (runId) writeFileSync(join(out, "run-at-failure.json"), JSON.stringify(await view().catch(() => null), null, 1));
} finally {
  await browser?.close().catch(() => undefined);
  await stopGateway();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
