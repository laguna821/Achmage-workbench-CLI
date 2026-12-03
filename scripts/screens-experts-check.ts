// What a person sees of experts, end to end in the built UI (0.5.7 C4, ux/briefs/experts-screens-057-brief.md):
// the list column's 전문가 place → + → the sheet → the 「연구」 starter → the creator's conversation opens with the live
// 전문가 계획 beside it (1판 = the starter, then the stand-in creator's plan) → the person answers its question from the
// plan's side (a new revision) → 「이 판으로 전문가 만들기」 sends THAT revision's hash → the making, step by step → the
// expert appears in the list → its page shows the role note and the mission → 지금 한 번 살펴보기 → the stand-in files a
// case and offers a memory candidate → the list row counts them, 지금 shows the case card → take the candidate → the
// memory line is there → snooze the case → pause the expert → the state word changes → retire → the confirm says what
// stays.
// 0.5.8 (unit 51f): 지금's 0.5.7 case card and memory line, the 제안 cards of proposals that have a plan card, and the
// member's 0.5.7 question card are THE person's cards now (apps/web/src/cards): the same steps press the card's choices
// (or its 「작전지도 열기」 / 「전문가 보기」), with the same assertions about the outcome. The plan's approval goes through
// its card; the hash it bound is checked on the proposal.
//
// Real parts: the built gateway (apps/host/dist) and its routes, the built UI (apps/web/dist) in Chromium (headless
// shell); with --webkit the same state in WebKitGTK (scripts/webkit-design-shots.py, off screen). Stand-ins: the engine
// (fake-claude.mjs with fake-creator.mjs's expert creator and fake-cases.mjs's expert), the keyring (fake-secret.mjs).
// No network; no seeded screen data. Every wait is on a condition.
//
// Usage (through ux/run-isolated.sh, after the web and host builds):
//   node scripts/screens-experts-check.ts <out-dir> [--shots] [--webkit]
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright-core";
import type { ApprovalGrant, Case, ExpertView, Mission, MissionView, ProposalSummary, ProposalView, ProvisionOperation, Schedule, Snapshot, Team, WorkflowRun } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-screens-experts")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const webkit = process.argv.includes("--webkit");
const dataDir = mkdtempSync(join(tmpdir(), "wb-screens-experts-"));
// The folder the expert's mission watches (outside the data folder; no spaces, so the stand-in's lines stay plain).
const watched = join(mkdtempSync(join(tmpdir(), "wb-experts-watch-")), "mft-papers");
mkdirSync(watched, { recursive: true });
writeFileSync(join(watched, "kim2026.md"), "# Kim 2026\n\nK-MFQ 타당도 재검토: 기존 노트의 비교와 다른 결과.\n");
// The follow-up's material: more files the stand-in expert files cases from (a merge candidate shares kim2026.md).
for (const name of ["b.md", "c.md", "d.md", "e.md", "f.md", "g.md"]) writeFileSync(join(watched, name), `# ${name}\n\n자료 ${name}\n`);
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 90_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(200); }
  return false;
};

let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;

async function startGateway() {
  child = spawn(process.execPath, [process.env.SCREENS_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_EXPERT_WATCH: watched, FAKE_TEAM_ASK: "1", WORKBENCH_MISSIONS_RIG: "1", FAKE_TEAM_SLOW_MS: "1000", FAKE_TEAM_AFTER_WAIT_MS: "0",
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
  console.log(`gateway pid ${running.pid} on ${new URL(ready.url).host}`);
}

async function stopGateway() {
  const running = child;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill("SIGTERM");
  await exited;
  console.log(`gateway ${running.pid} stopped`);
}

const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  if (response.status >= 300) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
};
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });

let page = null as unknown as Page;
const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(out, `${name}.png`) }); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);
/** To the top level of the list column (전문가 is a section there). */
const toList = async () => {
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  if (await page.locator(".nav-back:visible").count()) await shown(".nav-back").click();
  await shown("[data-experts-list]").waitFor({ timeout: 30_000 });
};

const PRELUDE = "const $ = (s, t) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length > 0 && (!t || e.textContent.includes(t)))[0]; const click = (s, t) => { const e = $(s, t); if (e) e.click(); return Boolean(e); }";
type WebkitScreen = { name: string; steps: Record<string, unknown>[]; viewport?: { width: number; height: number }; settle?: number };
const toListJs = [{ js: "click('.rail-places button', '프로젝트')", pause: 600 }, { js: "if ($('.nav-back')) $('.nav-back').click()", wait: "$('[data-experts-list]')" }];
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

let browser: import("playwright-core").Browser | null = null;
let LENT_TITLE = "";
try {
  await startGateway();
  // A project of the person's (the creator's material lists it; the 전문가 place stands apart from it).
  const work = await api<{ id: string }>("/api/works", "POST", { title: "논문 리뷰 메모", cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title: "논문 리뷰 메모" });
  await prefs("light");
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  const approvals: { hash?: string }[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && (request.url().includes("/approve") || /\/api\/bots\/cards\/plan[^/]*\/decide/.test(request.url()))) approvals.push(request.postDataJSON()); });
  await page.goto(`${ready!.url}/?token=${ready!.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });

  // 1. The list column: 전문가 between 메신저 and the projects, empty, with +.
  await toList();
  check("the list column has the 전문가 place with + (variant A)", await visible("[data-experts-list=\"column\"] .nav-folders-title", "전문가") && await visible("[data-experts-add]"));
  const order = await page.evaluate(() => { const list = document.querySelector("[data-experts-list]"); const folders = [...document.querySelectorAll(".nav-folders-title")].find((element) => element.textContent === "폴더"); return Boolean(list && folders && list.compareDocumentPosition(folders) & Node.DOCUMENT_POSITION_FOLLOWING); });
  check("…above the projects' folders", order);
  await shot("01-목록칸-전문가-빈");
  await shown("[data-experts-add]").click();
  check("+ opens the sheet: describe, six starters, promote a role", await visible(".experts-sheet [data-starter]", "연구") && (await page.locator(".experts-sheet [data-starter]:visible").count()) === 6 && await visible(".experts-sheet .text-button", "기존 역할을 전문가로 올리기"));
  await shot("02-전문가만들기-시트");

  // 2. The 연구 starter → the creator's conversation with the 전문가 계획 beside it.
  await shown(".experts-sheet [data-starter=\"research\"]").click();
  check("the creator's conversation opened with the 전문가 계획 beside it", await visible(".beside[data-over=\"chat\"] .team-plan[data-plan-kind=\"expert\"]") && await visible(".team-plan-title", "전문가 계획"));
  const proposal = await (async () => { let found: ProposalSummary | undefined; await wait(async () => { found = (await api<ProposalSummary[]>("/api/bots/proposals")).find((entry) => entry.entrance === "expert"); return Boolean(found); }); return found!; })();
  check("…the starter is 1판 at once; the stand-in creator writes 2판", await wait(async () => (await api<ProposalView>(`/api/bots/proposals/${proposal.id}`)).proposal.revisions.length >= 2) && await visible(".team-plan-head .team-badge", "2판"));
  check("…the plan shows the expert's mission and the role note preview", await visible("[data-plan-section=\"상시 임무\"]", "MFT 문헌") && await visible("[data-plan-section=\"역할 노트 미리보기\"]", "하지 않는 일"));
  check("…the creator place is not a stray project (no 「전문가 만들기」 project row)", (await page.locator(".nav-project:visible", { hasText: "전문가 만들기" }).count()) === 0);
  await shot("03-크리에이터-전문가계획-2판");

  // 3. The question answered from the plan's side: a new revision.
  await shown(".team-choice", "새 연구 질문 찾기").click();
  await page.getByRole("button", { name: "이렇게 답하기" }).click();
  check("the answer made a new revision, shown", await wait(async () => (await api<ProposalView>(`/api/bots/proposals/${proposal.id}`)).proposal.revisions.length >= 3) && await visible(".team-plan-head .team-badge", /^[3-9]판$/) && await visible("[data-plan-section=\"맡는 일\"]", "새 연구 질문 후보를 먼저"));
  await shot("04-크리에이터-답한뒤");
  await page.setViewportSize({ width: 1000, height: 800 });
  check("narrow (1000 px): the 대화 | 전문가 계획 switch, one at a time", await wait(async () => (await page.locator(".beside[data-narrow=\"one\"] .beside-switch:visible").count()) === 1));
  await shown(".beside-switch-key", "전문가 계획").click().catch(() => undefined);
  await shot("05-크리에이터-좁은창-계획");
  await page.setViewportSize({ width: 1440, height: 900 });

  // 4. Approve the shown revision.
  const view = await api<ProposalView>(`/api/bots/proposals/${proposal.id}`);
  const key = shown(".team-plan-foot .button.primary");
  const shownHash = await key.getAttribute("data-hash");
  check("the key names the shown revision and the expert", (await key.textContent())?.trim() === `이 판(${view.proposal.revisions.length}판)으로 전문가 만들기` && shownHash === view.proposal.revisions.at(-1)!.hash);
  await key.click();
  check("approve bound the shown revision's hash (the plan's card or the approve route)", await wait(() => approvals.length > 0) && await wait(async () => (await api<ProposalView>(`/api/bots/proposals/${proposal.id}`)).proposal.approvedHash === shownHash), JSON.stringify(approvals[0]));
  check("the making is shown step by step, then done", await visible(".team-provision .team-sub", "전문가를 만들었습니다"));
  const operation = await api<ProvisionOperation>(`/api/bots/provisions/${(await api<ProposalView>(`/api/bots/proposals/${proposal.id}`)).proposal.provisionId}`);
  check("…one expert, its mission, its schedule off", operation.state === "completed" && operation.steps.map((step) => step.name).join(",") === "expert,missions");
  await shot("06-전문가-만든뒤");

  // 5. The expert in the list; its page.
  const experts = await api<{ experts: { id: string; name: string; homeWorkId: string }[] }>("/api/experts");
  const expert = experts.experts[0]!;
  check("exactly one expert was made", experts.experts.length === 1, expert?.name);
  const schedules = (await api<{ schedules: { enabled: boolean; mission?: { missionId: string } }[] }>("/api/snapshot")).schedules.filter((entry) => entry.mission);
  check("…its mission's schedule exists and is off", schedules.length === 1 && !schedules[0]!.enabled);
  await toList();
  const row = () => shown(`[data-expert-row="${expert.id}"]`);
  check("the expert's row in 전문가 with one state word (쉬는 중)", await wait(async () => (await row().getAttribute("data-state-word")) === "쉬는 중"));
  await shot("07-목록칸-전문가-쉬는중");
  await row().click();
  check("its page: head, the role note, the mission", await visible(".expert-page .note-title", expert.name) && await visible("section[aria-label=\"역할 노트\"]", "MFT 연구 전문가") && await visible(".expert-mission", "새로 나온 MFT 문헌"));
  check("…the expert's place is the list's current level (its conversations), no team there", await visible(".nav-back") && (await page.locator(".nav-inside-team:visible").count()) === 0);
  await shot("08-전문가화면");

  // 6. 지금 한 번 살펴보기 → a case and a memory candidate.
  await shown(".expert-mission .button", "지금 한 번 살펴보기").click();
  const filed = await wait(async () => (await api<{ cases: Case[] }>("/api/bots/cases")).cases.length > 0 && (await api<ExpertView>(`/api/experts/${expert.id}`)).candidates.some((entry) => entry.state === "offered"), 120_000);
  check("the stand-in expert filed a case and offered a memory candidate", filed);
  check("…the page shows the case and the candidate", await visible(".expert-case", "K-MFQ") && await visible(".expert-candidate", "2019년 판"));
  check("…the mission's last run says it filed a case", await visible(".expert-runs", "사안 1건"));
  await shot("09-전문가화면-사안-후보");
  await shown(".expert-section[aria-label=\"사안\"]").scrollIntoViewIfNeeded();
  await shot("10-전문가화면-사안");
  // The mission's conversation: the request names who sent it; the conversation carries the 전문가 badge in the list.
  await shown(".expert-mission .text-button", "임무 대화").click();
  check("the mission's request says 「MFT 연구 전문가」 전문가가 보냄 · 상시 임무", await visible(".request-sender", "「MFT 연구 전문가」 전문가가 보냄 · 상시 임무"));
  check("…its conversation row carries the 전문가 badge", await visible(".side-row .team-badge", "전문가"));
  await shot("10b-임무대화-보낸이");

  // 7. The list row counts them; 지금 shows the case card.
  await toList();
  check("the list row: 알릴 것 있음 and the count 2", await wait(async () => (await row().getAttribute("data-state-word")) === "알릴 것 있음" && (await row().locator(".nav-pill").textContent())?.trim() === "2"));
  await shot("11-목록칸-알릴것있음");
  await page.getByRole("button", { name: /^지금/ }).first().click();
  const caseOffered = await wait(async () => (await api<{ cases: Case[] }>("/api/bots/cases")).cases.some((entry) => entry.state === "offered"), 60_000);
  if (await wait(async () => (await page.locator("[data-now-cards=\"folded\"]:visible").count()) > 0, 3_000)) await shown("[data-now-cards=\"folded\"]").click();
  check("지금: the case card and the one memory card", caseOffered && await visible(".cards-now .person-card[data-card-kind=\"case\"]", "K-MFQ") && await visible(".cards-now .person-card[data-card-kind=\"memory\"] .person-card-headline", "기억 후보 1개"));
  await shot("12-지금-사안카드");

  // 8. Take the candidate → the memory line.
  await shown(".cards-now .person-card[data-card-kind=\"memory\"] .person-card-aside .text-button", "전문가 보기").click();
  await shown(".expert-candidate .button", "반영").click();
  check("taking the candidate writes the memory line", await visible(".expert-memory li", "K-MFQ는 2019년 판을 기준으로 비교한다") && await wait(async () => !(await api<ExpertView>(`/api/experts/${expert.id}`)).candidates.some((entry) => entry.state === "offered")));
  check("…and offers 되돌리기", await visible("[data-undo]"));
  await shot("13-기억-반영");

  // ── Follow-up: press what the rigs never pressed, the 제안 cards, a lent expert on a team, 기록 ──────────────────
  const casesAll = async () => (await api<{ cases: Case[] }>("/api/bots/cases?all=1")).cases;
  // The gateway keeps the matter key normalised (case-rules.ts: runs of - _ · . and spaces → one space).
  const keyOf = (key: string) => key.normalize("NFKC").toLowerCase().replace(/[\s_\-·.]+/g, " ").trim();
  const caseBy = async (key: string) => (await casesAll()).find((entry) => entry.matterKey === keyOf(key));
  const openPage = async () => {
    await toList();
    await row().click();
    if (!(await wait(async () => (await page.locator(".expert-page:visible").count()) > 0, 4_000))) await shown(".nav-note").click();
    await shown(".expert-page").waitFor({ timeout: 60_000 });
  };

  // 책상 대화 열기 → the desk conversation, its composer naming the expert.
  await openPage();
  await shown(".expert-head .button", "책상 대화 열기").click();
  check("책상 대화 열기: the desk conversation opens, its composer names the expert", await wait(async () => (await page.locator("textarea[placeholder*=\"「MFT 연구 전문가」 전문가에게 이어서 말하기\"]:visible").count()) > 0));

  // 역할 노트 고치기 with a conflict: the file is changed outside while the person edits.
  await openPage();
  const role = await api<{ text: string; revision: number; path: string }>(`/api/experts/${expert.id}/role`);
  await shown("section[aria-label=\"역할 노트\"] .text-button", "고치기").click();
  await shown("textarea[aria-label=\"역할 노트 고치기\"]").fill("# MFT 연구 전문가\n\n사람이 화면에서 고친 글.\n");
  writeFileSync(role.path, `${readFileSync(role.path, "utf8")}\n밖에서 고친 한 줄.\n`);
  await shown("section[aria-label=\"역할 노트\"] .button.primary", "저장").click();
  check("role note 고치기 with a conflict: the line says it changed, the person's words stay", await visible("section[aria-label=\"역할 노트\"] .team-line", "그사이 바뀌었습니다") && (await shown("textarea[aria-label=\"역할 노트 고치기\"]").inputValue()).includes("사람이 화면에서 고친 글"));
  await shown("section[aria-label=\"역할 노트\"] .link", "새 판 위에 내 글로 저장").click();
  await shown("section[aria-label=\"역할 노트\"] .button.primary", "저장").click();
  check("…saved over the new revision", await wait(async () => (await api<{ text: string }>(`/api/experts/${expert.id}/role`)).text.includes("사람이 화면에서 고친 글")));

  // A memory line 고치기 and 되돌리기.
  const memoryLine = shown(".expert-memory li", "K-MFQ는 2019년 판");
  await memoryLine.hover();
  await memoryLine.locator(".text-button", { hasText: "고치기" }).click();
  const field = shown("input[aria-label=\"기억 한 줄 고치기\"]");
  await field.fill(`${await field.inputValue()} (사람이 고침)`);
  await shown(".expert-memory .button", "저장").click();
  check("memory line 고치기: the line is the person's words", await wait(async () => (await api<ExpertView>(`/api/experts/${expert.id}`)).memory.lines.some((line) => line.includes("(사람이 고침)"))));
  await shown("[data-undo]").click();
  check("…되돌리기 takes it back", await wait(async () => !(await api<ExpertView>(`/api/experts/${expert.id}`)).memory.lines.some((line) => line.includes("(사람이 고침)"))));

  // A mission's schedule box, then 고치기 (more of the stand-in's directives in the person's purpose).
  const missionId = (await api<{ missions: Mission[] }>(`/api/experts/${expert.id}/missions`)).missions[0]!.id;
  const scheduleOn = async () => ((await api<Snapshot>("/api/snapshot")).schedules ?? []).find((entry: Schedule) => entry.mission?.missionId === missionId)?.enabled;
  // The box follows the gateway's answer (a controlled input): press, then wait for the record and the box.
  await shown(".expert-schedule input").click();
  check("the schedule box turns the mission's schedule on", await wait(async () => (await scheduleOn()) === true && await shown(".expert-schedule input").isChecked()), (await page.locator(".expert-mission .team-line:visible").textContent().catch(() => null)) ?? "");
  await shown(".expert-schedule input").click();
  check("…and off again", await wait(async () => (await scheduleOn()) === false && !(await shown(".expert-schedule input").isChecked())));
  const more = (key: string, title: string, files: string[]) => ` [[case-file --key ${key} --title '${title}' --summary '같은 일인지 사람이 볼 자료입니다' --impact medium${files.map((file) => ` --source ${watched}/${file}`).join("")}]]`;
  const purpose = (await api<{ missions: Mission[] }>(`/api/experts/${expert.id}/missions`)).missions[0]!.purpose
    + more("k-b", "같은 논문의 다른 읽기", ["b.md", "kim2026.md"]) + more("k-c", "같은 논문의 세 번째 읽기", ["c.md", "kim2026.md"])
    + more("k-d", "지난 학기 논문 정리", ["d.md"]) + more("k-e", "새 학회 발표 모음", ["e.md"]) + more("k-f", "다음 달 읽을 거리", ["f.md"]) + more("k-g", "읽을 필요 없는 소식", ["g.md"])
    + " [[remember 두 번째 교훈은 표본 수를 먼저 본다]]";
  await shown(".expert-mission .text-button", "고치기").click();
  await shown(".expert-mission-form textarea").fill(purpose);
  await shown(".expert-mission-form .button.primary", "저장").click();
  check("a mission's 고치기 saves the person's words", await wait(async () => (await api<{ missions: Mission[] }>(`/api/experts/${expert.id}/missions`)).missions[0]!.purpose.includes("k-g")));

  // Look again: six more cases and two candidates → 모두 반영.
  await shown(".expert-mission .button", "지금 한 번 살펴보기").click();
  check("the second look files six more cases and offers two candidates", await wait(async () => (await casesAll()).length >= 7 && (await api<ExpertView>(`/api/experts/${expert.id}`)).candidates.filter((entry) => entry.state === "offered").length >= 2, 150_000));
  await shown(".expert-candidates .text-button", "모두 반영").click();
  check("모두 반영: every candidate is in the memory", await wait(async () => { const view = await api<ExpertView>(`/api/experts/${expert.id}`); return !view.candidates.some((entry) => entry.state === "offered") && view.memory.lines.some((line) => line.includes("표본 수를 먼저")); }));

  // Merge candidates side by side: 같은 일로 합치기 (b), 다른 일 (c).
  const [A, B, C, D, E, F, G] = await Promise.all(["k-mfq-2026", "k-b", "k-c", "k-d", "k-e", "k-f", "k-g"].map((key) => caseBy(key)));
  const cardOf = (entry: Case | undefined) => shown(`.expert-case[data-case="${entry!.id}"]`);
  await page.reload();
  await shown(".expert-page").waitFor({ timeout: 60_000 });
  check("A's card shows its merge candidates side by side", await wait(async () => (await cardOf(A).locator(".expert-merge-pair").count()) >= 2));
  await cardOf(A).locator(".expert-merge-pair", { hasText: "다른 읽기" }).locator(".button", { hasText: "같은 일로 합치기" }).click();
  // A merged case is no longer listed; the target records what it brought (split can take exactly that back).
  check("같은 일로 합치기: b is merged into A", await wait(async () => Boolean((await caseBy("k-mfq-2026"))?.merged?.some((entry) => entry.caseId === B!.id))));
  await cardOf(A).locator(".expert-merge-pair", { hasText: "세 번째 읽기" }).locator(".text-button", { hasText: "다른 일" }).click();
  check("다른 일: c stays apart and is never shown as a candidate again", await wait(async () => Boolean((await caseBy("k-c"))?.notSame?.includes(A!.id) || (await caseBy("k-mfq-2026"))?.notSame?.includes(C!.id))));

  // 끝남 (d), 넘기기 (g), 나중에 (f).
  await cardOf(D).locator(".text-button", { hasText: "끝남" }).click();
  check("끝남: the case is resolved", await wait(async () => (await caseBy("k-d"))?.state === "resolved"));
  await cardOf(G).locator("[data-case-key=\"dismiss\"]").click();
  check("넘기기: the case is dismissed", await wait(async () => (await caseBy("k-g"))?.state === "dismissed"));
  await cardOf(F).locator("[data-case-key=\"snooze\"]").click();
  check("나중에: the case is snoozed", await wait(async () => (await caseBy("k-f"))?.state === "snoozed") && await visible(`.expert-case[data-case="${F!.id}"][data-state-word="나중에"]`));

  // 기존 프로젝트에 넣기 (A → 논문 리뷰 메모) and 프로젝트로 (C, E) over the real propose route: the creator opens.
  const proposalOf = async (caseId: string) => (await api<ProposalSummary[]>("/api/bots/proposals")).find((entry) => entry.caseId === caseId);
  await openPage();
  await cardOf(A).locator(".button", { hasText: "기존 프로젝트에 넣기" }).click();
  await shown(`.expert-case[data-case="${A!.id}"] select`).selectOption({ label: "논문 리뷰 메모" });
  check("기존 프로젝트에 넣기: a proposal for 논문 리뷰 메모 from the case, its creator opened", await wait(async () => (await proposalOf(A!.id))?.workId === work.id) && await visible(".beside .team-plan"));
  for (const entry of [C, E]) {
    await openPage();
    await cardOf(entry).locator("[data-case-key=\"propose\"]").click();
    check(`프로젝트로 (${entry!.title}): a new-project proposal from the case, the creator's plan beside it`, await wait(async () => Boolean(await proposalOf(entry!.id))) && await visible(".beside .team-plan"));
  }
  check("the stand-in creator wrote C's plan with the finder lent", await wait(async () => { const found = await proposalOf(C!.id); if (!found) return false; const view = await api<ProposalView>(`/api/bots/proposals/${found.id}`); return Boolean(view.proposal.revisions.at(-1)?.roles.some((role) => role.expertId === expert.id)); }, 120_000));

  // 지금: the 제안 cards — the whole grant, the lent expert, where the message went; 그대로 진행, 보류.
  await page.getByRole("button", { name: /^지금/ }).first().click();
  const cProposal = (await proposalOf(C!.id))!, eProposal = (await proposalOf(E!.id))!, aProposal = (await proposalOf(A!.id))!;
  // 0.5.8: a proposal whose plan has a card (「작전지도 승인」) is that card on 지금; one without stays a 제안 card.
  const either = (id: string) => `[data-offer="${id}"]:visible, .person-card[data-card="plan:${id}"]:visible`;
  const offerCard = (id: string) => page.locator(either(id)).first();
  const isPlanCard = async (id: string) => (await page.locator(`.person-card[data-card="plan:${id}"]:visible`).count()) > 0;
  const unfold = async () => { if (await page.locator("[data-now-cards=\"folded\"]:visible, .experts-now .team-now-band:visible").count()) await page.locator("[data-now-cards=\"folded\"]:visible, .experts-now .team-now-band:visible").first().click().catch(() => undefined); };
  const allThree = async () => { for (const entry of [cProposal, eProposal, aProposal]) if (!(await page.locator(either(entry.id)).count())) return false; return true; };
  check("지금: one card per open proposal from a case (its plan card, or its 제안 card)", await wait(allThree, 30_000) || await (async () => { await unfold(); return wait(allThree); })());
  check("…C's card names the lent expert and the whole grant", await wait(async () => { const text = (await offerCard(cProposal.id).textContent()) ?? ""; return text.includes("MFT 연구 전문가") && text.includes("구매") && text.includes("읽기"); }), ((await offerCard(cProposal.id).textContent()) ?? "").slice(0, 200));
  await shot("20-지금-제안카드");
  if (!(await isPlanCard(eProposal.id))) {
    const sendKey = offerCard(eProposal.id).locator("[data-offer-key=\"send\"]");
    if (await wait(async () => (await sendKey.count()) > 0, 30_000)) {
      await sendKey.click();
      check("그대로 진행 → 메신저로 보내기: the route answered (no messenger paired: nothing sent, no error)", await wait(async () => (await offerCard(eProposal.id).locator("[role=status]").count()) > 0 && (await offerCard(eProposal.id).locator("[role=alert]").count()) === 0));
    } else check("그대로 진행 → 메신저로 보내기 offered on E's card", false, `offer state ${await offerCard(eProposal.id).getAttribute("data-offer-state")}`);
  } else {
    // E's plan is a card: every choice of the PC is on it (the messenger receives the same card from the gateway).
    check("E's plan card on 지금 offers 승인 · 나중에 · 하지 않기, each with its effect", await visible(`.person-card[data-card="plan:${eProposal.id}"] [data-choice="approve"] .person-card-effect`) && await visible(`.person-card[data-card="plan:${eProposal.id}"] [data-choice="snooze"]`) && await visible(`.person-card[data-card="plan:${eProposal.id}"] [data-choice="decline"]`));
  }
  if (await isPlanCard(aProposal.id)) await page.locator(`.person-card[data-card="plan:${aProposal.id}"]:visible [data-choice="snooze"] .button`).first().click();
  else await offerCard(aProposal.id).locator("[data-offer-key=\"snooze\"]").click();
  check("보류: A's proposal is put off (its card leaves)", await wait(async () => Boolean((await api<ProposalSummary[]>("/api/bots/proposals")).find((entry) => entry.id === aProposal.id)?.snoozedUntil)));

  // 계획 보기 on C → approve in the plan panel (the revision on screen) → a project with a team; the expert is lent.
  if (await isPlanCard(cProposal.id)) await page.locator(`.person-card[data-card="plan:${cProposal.id}"]:visible .person-card-aside .text-button`, { hasText: "작전지도 열기" }).first().click();
  else await offerCard(cProposal.id).locator("[data-offer-key=\"plan\"]").click();
  await shown(".beside .team-plan-foot .button.primary").waitFor({ timeout: 60_000 });
  await shown(".beside .team-plan-foot .button.primary").click();
  if (await page.locator(".team-plan-foot .button:visible", { hasText: "그대로 진행" }).count()) await shown(".team-plan-foot .button", "그대로 진행").click();
  check("approved in the plan panel: the team is made", await visible(".team-provision .team-sub", "팀을 만들었습니다", 120_000));
  const team = (await api<Team[]>("/api/bots/teams")).find((entry) => entry.members.some((member) => member.expertId === expert.id))!;
  const teamWork = (await api<Snapshot>("/api/snapshot")).works.find((entry) => entry.id === team.workId)!;
  LENT_TITLE = teamWork.title;
  check("…one member is the lent expert", Boolean(team) && team.members.filter((member) => member.expertId === expert.id).length === 1);
  await toList();
  await shown(".nav-project", teamWork.title).click();
  check("the team's member row names the lent expert", await visible(`.team-row [data-lent-expert="${expert.id}"]`));
  await shown(".nav-note").click();
  check("the project page's team tile names it too", await visible(`.team-tile [data-lent-expert="${expert.id}"]`));
  await shot("21-프로젝트화면-빌려온전문가");

  // The question card: the stand-in member asks once; answered in its conversation.
  const runOf = async () => (await api<WorkflowRun[]>(`/api/bots/runs?workId=${team.workId}`))[0];
  check("a step asks the person (the question card)", await wait(async () => (await runOf())?.steps.some((step) => step.state === "waiting_person") ?? false, 150_000));
  await shown(".team-row", "자료 점검").click();
  await shown(".team-member-cards .person-card[data-card-kind=\"question\"]").waitFor({ timeout: 60_000 });
  await shot("22-팀원-질문카드");
  await shown(".team-member-cards .person-card[data-card-kind=\"question\"] .person-card-choice .button", "최신 것 하나").click();
  check("…answered with a choice: the step goes on", await wait(async () => !((await runOf())?.steps.some((step) => step.state === "waiting_person") ?? true), 60_000));

  // 여기까지 on the run card; 기록 from the project page's 허락 범위.
  await shown(".nav-note").click();
  await shown(".team-run .text-button", "여기까지").click();
  check("여기까지: the run ends by the person", await wait(async () => { const run = await runOf(); return run?.state === "done" && run.endedBy === "person"; }, 60_000));
  await shown("[data-grant-record]").click();
  check("기록 from the project's 허락 범위: the record opens (newest first, plain words)", await visible("[data-audit] table") || await visible("[data-audit] .team-quiet-line", "아직 기록이 없습니다"));
  await shot("23-기록-프로젝트팀");
  await shown("[data-audit] .button", "닫기").click();

  // The expert's page: 참여 프로젝트 lists the team with the step's state; 기록 보기; 허락 범위 일시 멈춤 / 거두기.
  await shown(`.team-tile [data-lent-expert="${expert.id}"]`).click();
  check("the lent badge opens the expert's page; 참여 프로젝트 lists the team", await visible(`[data-lent-team="${team.id}"]`, teamWork.title));
  await shown(".expert-section[aria-label=\"허락 범위\"] [data-grant-record]").click();
  check("기록 보기 on the expert's 허락 범위: the stand-in's refused command is a line", await visible("[data-audit] tr[data-audit-decision]"));
  await shot("24-기록-전문가");
  await shown("[data-audit] .button", "닫기").click();
  const grantState = async () => (await api<{ grants: ApprovalGrant[] }>(`/api/grants?workId=${expert.homeWorkId}`)).grants.filter((grant) => "expertId" in grant.subject).map((grant) => grant.state);
  await shown(".expert-grant .text-button", "일시 멈춤").click();
  check("허락 범위 일시 멈춤", await wait(async () => (await grantState()).includes("paused")));
  await shown(".expert-grant .text-button", "거두기").click();
  check("허락 범위 거두기", await wait(async () => (await grantState()).includes("revoked")));

  // 「+ 상시 임무」: the expert creator opens with the sentence naming this expert.
  await shown(".expert-section[aria-label=\"상시 임무\"] .text-button", "상시 임무").click();
  check("「+ 상시 임무」 opens the expert creator with its plan beside it", await visible(".beside .team-plan[data-plan-kind=\"expert\"]"));

  // 「기존 역할을 전문가로 올리기」: an ordinary role becomes an expert; an owned role is marked.
  await api("/api/agent-profiles", "POST", { name: "자료 조사 역할", provider: "claude", model: null, effort: null, access: null, instructions: "자료를 조사해 정리합니다." });
  await toList();
  await shown("[data-experts-add]").click();
  await shown(".experts-sheet .text-button", "기존 역할을 전문가로 올리기").click();
  check("…the sheet marks the role an expert owns", await visible(".experts-roles .team-badge", "전문가 「MFT 연구 전문가」의 역할"));
  await shown(".experts-roles li", "자료 조사 역할").locator(".button", { hasText: "전문가로 올리기" }).click();
  check("전문가로 올리기: a second expert from the role", await wait(async () => (await api<{ experts: { name: string }[] }>("/api/experts")).experts.some((entry) => entry.name === "자료 조사 역할")));

  // The ⋯ menu's switch 「전문가의 제안을 메신저로 받기」 (Snapshot.offers.messenger follows).
  await toList();
  await shown("[data-experts-more]").click();
  const box = shown("[data-offers-switch] input");
  await wait(async () => !(await box.isDisabled()));
  const before = await box.isChecked();
  await box.click();
  check("the ⋯ switch writes 전문가의 제안을 메신저로 받기", await wait(async () => (await api<{ messenger: boolean }>("/api/bots/offers/settings")).messenger === !before));
  await box.click();
  await wait(async () => (await api<{ messenger: boolean }>("/api/bots/offers/settings")).messenger === before);

  // Limits (0.5.7 F1): a second mission's schedule ticks spend the day's number (24 for a read-only mission); the next
  // tick is refused, and the page says so in the gateway's words; the person's own look still goes and says how many.
  const tight = await api<Mission>(`/api/experts/${expert.id}/missions`, "POST", { purpose: "새 논문 목록을 살핀다", wakeOn: ["schedule", "asked"], precheck: "none" });
  await api(`/api/experts/${expert.id}/missions/${tight.id}/schedules`, "POST", { when: { kind: "every", hours: 6 } });
  const viewOf = () => api<MissionView>(`/api/experts/${expert.id}/missions/${tight.id}`);
  const quietNow = async () => { const view = await viewOf(); return !view.limits?.pending && (await api<Snapshot>("/api/snapshot")).sessions.every((session) => session.workId !== expert.homeWorkId || session.status === "idle"); };
  let ticks = 0;
  for (let index = 0; index < 30; index += 1) {
    await wait(quietNow, 60_000);
    const before = (await viewOf()).limits?.today ?? 0;
    const after = await api<MissionView>(`/api/experts/${expert.id}/missions/${tight.id}/rig-tick`, "POST");
    ticks += 1;
    if (after.runs[0]?.status === "refused") break;
    await wait(async () => ((await viewOf()).limits?.today ?? 0) > before, 60_000);
  }
  const refused = (await viewOf()).runs.find((run) => run.status === "refused");
  check("limits: the tick past the day's number is refused with the gateway's line", refused?.why === "오늘 한도를 다 써서 깨우지 않았습니다 (24번)." && refused?.limit?.kind === "budget", `${ticks} ticks · ${refused?.why ?? "none"}`);
  await openPage();
  const tightCard = shown(`[data-mission="${tight.id}"]`);
  check("…the mission card says 오늘 24번 / 하루 24번 and the refusal", await wait(async () => ((await tightCard.locator("[data-mission-today]").textContent()) ?? "").includes("오늘 24번 / 하루 24번") && ((await tightCard.locator("[data-mission-refusal]").textContent()) ?? "").includes("오늘 한도를 다 써서 깨우지 않았습니다 (24번).")));
  check("…its run row says 오늘 한도, not 작업 중", await visible(`[data-mission="${tight.id}"] [data-run-limit="budget"]`, "오늘 한도"));
  await tightCard.scrollIntoViewIfNeeded();
  await shot("25-상시임무-오늘한도");
  await tightCard.locator(".button", { hasText: "지금 한 번 살펴보기" }).click();
  check("…the person's own look still goes and says it is the 25th today", await wait(async () => (await viewOf()).runs.some((run) => run.status === "sent" && (run.today ?? 0) >= 25)) && await visible(`[data-mission="${tight.id}"] .expert-runs`, "25번째"));

  // A mission's 끝내기 (the confirm says what stays).
  await openPage();
  await shown(`[data-mission="${missionId}"] .text-button`, "끝내기").click();
  check("끝내기: the confirm says the conversation and runs stay", await visible(".nav-dialog", "임무 대화와 지난 실행 기록은 그대로 남습니다"));
  await shown(".nav-dialog .button.danger", "끝내기").click();
  check("…the mission is ended", await wait(async () => (await api<{ missions: Mission[] }>(`/api/experts/${expert.id}/missions`)).missions.find((entry) => entry.id === missionId)?.state === "ended"));

  // 10. Pause → 멈춤; retire → the confirm says what stays.
  await shown(".expert-head .button", "일시 멈춤").click();
  await shown(".nav-dialog .button.primary", "일시 멈춤").click();
  check("paused: the page's state word is 멈춤", await wait(async () => (await page.locator(".expert-page:visible").getAttribute("data-state-word")) === "멈춤"));
  await shot("14-전문가화면-멈춤");
  await shown(".expert-head .text-button", "퇴역").click();
  check("retire: the confirm says what stays", await visible(".nav-dialog", "역할 노트, 기억, 지난 대화, 참여한 프로젝트의 기록은 그대로 남습니다"));
  await shot("15-퇴역-확인");
  await shown(".nav-dialog .button.danger", "퇴역").click();
  check("retired: 퇴역, with 다시 부르기", await wait(async () => (await page.locator(".expert-page:visible").getAttribute("data-state-word")) === "퇴역") && await visible(".expert-head .button", "다시 부르기"));
  await shown(".expert-head .button", "다시 부르기").click();
  check("다시 부르기: back to work (the schedules stay off)", await wait(async () => ["쉬는 중", "알릴 것 있음", "살펴보는 중"].includes((await page.locator(".expert-page:visible").getAttribute("data-state-word")) ?? "")));

  // 11. Dark and narrow frames of the page and the list.
  if (shots) {
    await prefs("dark");
    await page.reload();
    await shown(".expert-page").waitFor({ timeout: 60_000 });
    await shot("16-전문가화면-어두운");
    await toList();
    await shot("17-목록칸-어두운");
    await prefs("light");
    await page.reload();
    await page.setViewportSize({ width: 1000, height: 800 });
    await toList();
    await row().click();
    await shown(".expert-page").waitFor({ timeout: 60_000 });
    await shot("18-전문가화면-1000");
    await page.setViewportSize({ width: 760, height: 800 });
    await sleep(400);
    await shot("19-전문가화면-좁은창-760");
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  webkitPass("experts", ["light", "dark"], [
    { name: "list", steps: [...toListJs, { js: "1", wait: "$('[data-experts-list]')" }], settle: 600 },
    { name: "page", steps: [...toListJs, { js: `click('[data-expert-row="${expert.id}"]')`, pause: 600 }, { js: "if (!$('.expert-page')) click('.nav-note')", wait: "$('.expert-page .expert-head')" }], settle: 800 },
    { name: "page-1000", viewport: { width: 1000, height: 800 }, steps: [...toListJs, { js: `click('[data-expert-row="${expert.id}"]')`, pause: 600 }, { js: "if (!$('.expert-page')) click('.nav-note')", wait: "$('.expert-page .expert-head')" }], settle: 800 },
    { name: "now", steps: [{ js: "click('.rail-places button', '지금')", pause: 600 }, { js: "if ($('[data-now-cards=\"folded\"]')) $('[data-now-cards=\"folded\"]').click()", pause: 400 }], settle: 600 },
    { name: "now-offer", steps: [{ js: "click('.rail-places button', '지금')", pause: 600 }, { js: "if ($('[data-now-cards=\"folded\"]')) $('[data-now-cards=\"folded\"]').click()", wait: "$('[data-offer]') || $('.person-card[data-card-kind=\"plan_approval\"]')" }, { js: "($('[data-offer]') || $('.person-card[data-card-kind=\"plan_approval\"]')).scrollIntoView({ block: 'start' })", pause: 300 }], settle: 600 },
    { name: "project-lent", steps: [...toListJs, { js: `click('.nav-project', ${JSON.stringify(LENT_TITLE)})`, pause: 600 }, { js: "click('.nav-note')", wait: "$('.team-tile [data-lent-expert]')" }, { js: "$('.team-page').scrollIntoView({ block: 'start' })", pause: 300 }], settle: 800 },
  ]);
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
