// The person's cards on the PC, end to end in the built UI (0.5.8 unit 51b, ux/briefs/cards-web-058-brief.md):
//   A. a project's plan with one open 정할 것: the plan panel offers ONE key 「그대로 승인(정할 것 1개는 추천대로)」; one press
//      decides the plan's card (no 0.5.7 /approve, no 「그대로 진행」) and the team's run starts;
//   B. the Codex stand-in reports its 5-hour usage at 95 %: the review step waits for the usage — on 지금 a quiet row
//      「사용 한도로 기다림 — 저절로 이어 감」, no card, and no open card in the member's conversation (D-1);
//   C. a second project whose steps run commands outside the grant: the held `make deploy` is a card on 지금 with the
//      command verbatim and its four lines; 「이번만 허용」 pressed on 지금 → the member's conversation shows it settled
//      (「정함: 이번만 허용 · PC에서 · …」); the next held command decided from "telegram" (the rig route stands in for the
//      messenger adapter) while the member's conversation is open → it settles there, saying 텔레그램에서;
//   D. 멈춤 on the run card → the run is paused, the card says what stays; 지금 shows 「멈춤」 with 「이어 가기」 → pressed → runs.
//   E. a widen suggestion: the record of the held `make deploy` answered 「이번만 허용」 is copied four more times
//      into the stand-in's audit table (as if it had been asked five times) → 지금 shows 「범위에 넣을까요」 with its records
//      and 「누르기 전에는 아무것도 바뀌지 않습니다」; nothing pressed, the grant does not change. Light and dark captures.
//   F. (51f) a no-team answer (the stand-in creator's 「시험: 0.5.8 도구」): the plan panel offers 「이대로 받기」, never a
//      team-making key; pressed → the line is in the project note, no team is made.
//   R. (51f) a project whose reviews always send the work back: the repeat guard's card on 지금 offers 「질문을 바꾼다」 →
//      the creator is called back for that step (entrance reframe) and its conversation opens; the run card's 「남은 계획
//      고치기」 → the creator for the running team (amend), its plan saying what approving does (55a: it applies it).
//   G. (51f) the geometry of the hold card on 지금 in a 1440 × 900 window, nothing scrolled: the choices come before the four
//      lines and the basis, and every choice key is on screen and not covered (the point under its centre is the key);
//      the request is said once (the headline holds `make deploy` whole, so no second request block).
// Real parts: the built gateway (apps/host/dist) and its routes, the built UI (apps/web/dist) in Chromium (headless shell).
// Stand-ins: the engines (fake-claude.mjs / fake-codex.mjs with fake-creator.mjs and fake-team.mjs), the keyring, and (E only)
// four copied audit rows. No network. The gateway is stopped by its PID.
// Usage (through ux/run-isolated.sh, after the web and host builds): node scripts/cards-web-check.ts <out-dir> [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import type { Page, Request } from "playwright-core";
import type { ApprovalGrant, CardDecision, CardsList, PersonCard, ProjectPage, ProjectWrite, ProposalView, RunView, Session, Snapshot, Team, TranscriptItem } from "@workbench/contracts";
// (51f parts F and R use the stand-ins' 「시험: 0.5.8 도구」 creator and the `.fake-team-rework-always` marker.)

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-cards-web")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const dataDir = mkdtempSync(join(tmpdir(), "wb-cards-web-"));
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
async function startGateway() {
  child = spawn(process.execPath, [process.env.CARDS_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_CODEX_RATE_USED: "95", WORKBENCH_CARDS_RIG: "1", WORKBENCH_TOKEN: TOKEN,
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
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });
const view = (runId: string) => api<RunView>(`/api/bots/runs/${runId}`);
const states = async (runId: string) => (await view(runId)).run.steps.map((step) => `${step.seq}:${step.state}/${step.attempt}`).join(" ");

let page = null as unknown as Page;
const shotNames: string[] = [];
const shot = async (name: string) => { if (!shots) return; await page.screenshot({ path: join(out, `${name}.png`) }); shotNames.push(name); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);

async function makeProject(title: string, extra: string) {
  const work = await api<{ id: string }>("/api/works", "POST", { title, cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title });
  let notePage = await api<ProjectPage>(`/api/projects/${work.id}`);
  notePage = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${title}\n\n목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.\n\n${extra}\n`, baseRevision: notePage.note.revision })).page;
  await api<ProjectWrite>(`/api/projects/${work.id}/entries`, "POST", { section: "decision", text: "이번에는 요청서 준비까지만 한다", baseRevision: notePage.note.revision });
  return work.id;
}
async function openProject(title: string) {
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  if (await page.locator(".nav-project-name:visible", { hasText: title }).count()) return;
  if (await page.locator(".nav-back:visible").count()) await shown(".nav-back").click();
  await shown(".side-row", title).click();
  await shown(".nav-project-name", title).waitFor({ timeout: 30_000 });
}
async function openNote(title: string) { await openProject(title); await shown(".nav-note").click(); await shown(".pn-figures").waitFor({ timeout: 30_000 }); }
async function openMember(title: string, name: string) { await openProject(title); await shown(".nav-inside-team .team-row", name).click(); }
async function openNow() {
  await page.locator(".rail-places button", { hasText: "지금" }).first().click();
  await shown(".now-home").waitFor({ timeout: 30_000 });
  await wait(async () => (await page.locator("[data-now-cards]:visible").count()) > 0, 20_000);
  if (await page.locator("[data-now-cards=\"folded\"]:visible").count()) await shown("[data-now-cards=\"folded\"]").click();
}

const TITLE_A = "학회 발표 준비";
const TITLE_B = "HNMR 재도전 준비";
const DEPLOY = "시험 실행: make deploy";
let browser: import("playwright-core").Browser | null = null;
const posts: string[] = [];

try {
  await startGateway();
  await prefs("light");
  const workA = await makeProject(TITLE_A, "업체 담당자는 화요일에만 답한다.");
  const workB = await makeProject(TITLE_B, "시험: 범위 밖 실행");
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  page.on("request", (request: Request) => { if (request.method() === "POST") posts.push(new URL(request.url()).pathname); });
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), workA);
  await page.goto(`${ready!.url}/?token=${ready!.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });

  // ── A. one press: 「그대로 승인(정할 것 1개는 추천대로)」 ──
  const startedA = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: workA, activate: true });
  await idleAfter(startedA.session.id, 1);
  check("A: the plan with one open 정할 것 is a card in the one list", await wait(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === startedA.proposal.id)));
  await openProject(TITLE_A);
  await shown(".team-quiet .team-row", "팀 꾸리기").click();
  const onePress = "그대로 승인(정할 것 1개는 추천대로)";
  check("A: the plan panel offers ONE key 「그대로 승인(정할 것 1개는 추천대로)」 with what it does", await visible(".team-plan-foot .button.primary", onePress) && await visible(".team-plan-foot [data-plan-effect]", "추천대로") && (await page.locator(".team-plan-foot .button:visible", { hasText: "그대로 진행" }).count()) === 0);
  await shot("01-한번에-승인-누르기전");
  const before = posts.length;
  await shown(".team-plan-foot .button.primary", onePress).click();
  const made = await wait(async () => (await api<Team[]>(`/api/bots/teams?workId=${workA}`)).length > 0, 120_000);
  const pressed = posts.slice(before);
  check("A: one press approved it through the card (one decide, no /approve, no second question) and the team was made", made && pressed.filter((path) => path.endsWith("/decide")).length === 1 && !pressed.some((path) => path.endsWith("/approve")), pressed.join(" "));
  check("A: …the panel shows the making of the team", await visible(".team-provision", undefined, 60_000));
  await shot("02-한번에-승인-누른뒤");
  const runA = (await api<{ id: string }[]>(`/api/bots/runs?workId=${workA}`))[0]?.id ?? "";

  // ── B. the usage wait is a quiet row, never a card ──
  const usageA = await wait(async () => (await cards()).passages.some((passage) => passage.kind === "usage_wait" && passage.subject.runId === runA), 180_000);
  const listA = await cards();
  check("B: the review held for the usage is a passage, no card waits for the person", usageA && !listA.cards.some((card) => card.subject.runId === runA), await states(runA));
  const teamA = (await api<Team[]>(`/api/bots/teams?workId=${workA}`))[0]!;
  const reviewer = teamA.members.find((member) => member.name === "검토")!.sessionId!;
  const reviewerNotices = (await items(reviewer)).filter((item) => item.kind === "notice");
  check("B: …the member's conversation says it in one plain line, no open card (D-1)", reviewerNotices.some((item) => item.kind === "notice" && item.text.includes("사용 한도로 기다립니다")) && !reviewerNotices.some((item) => item.kind === "notice" && item.ask === "open"), reviewerNotices.map((item) => (item.kind === "notice" ? item.text : "")).join(" | ").slice(0, 300));
  await openNow();
  check("B: 지금 shows it as a quiet row 「사용 한도로 기다림 — 저절로 이어 감」 (no card)", await visible(".passage-row[data-passage=\"usage_wait\"]", "사용 한도로 기다림 — 저절로 이어 감") && (await page.locator(`.person-card:visible`).count()) === 0);

  // ── C. a held command: decided on 지금, settled in the member's conversation; decided from Telegram, settled there ──
  const startedB = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: workB, activate: true });
  await idleAfter(startedB.session.id, 1);
  const firstB = await api<ProposalView>(`/api/bots/proposals/${startedB.proposal.id}`);
  await api(`/api/bots/proposals/${startedB.proposal.id}/answers`, "POST", { questionId: "end", answer: "수정 완료 확인까지", hash: firstB.proposal.revisions.at(-1)!.hash });
  await idleAfter(startedB.session.id, 2);
  await wait(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === startedB.proposal.id && card.basis.lines.some((line) => line.includes(DEPLOY))));
  const planB = (await cards()).cards.find((card) => card.kind === "plan_approval" && card.subject.proposalId === startedB.proposal.id)!;
  await api<CardDecision>(`/api/bots/cards/${encodeURIComponent(planB.id)}/decide`, "POST", { choiceId: "approve", revision: planB.revision });
  await wait(async () => (await api<{ id: string }[]>(`/api/bots/runs?workId=${workB}`)).length > 0);
  const runB = (await api<{ id: string }[]>(`/api/bots/runs?workId=${workB}`))[0]!.id;
  /** Lets the usage-held review of project B go (「지금 보내기」 on its passage) until a held command waits. */
  const heldCard = async (command: string): Promise<PersonCard | null> => {
    let found: PersonCard | null = null;
    await wait(async () => {
      const list = await cards();
      found = list.cards.find((card) => card.kind === "hold" && card.subject.runId === runB && card.basis.request?.text === command) ?? null;
      if (found) return true;
      const usage = list.passages.find((passage) => passage.kind === "usage_wait" && passage.subject.runId === runB);
      if (usage) await call(`/api/bots/cards/${encodeURIComponent(usage.id)}/decide`, "POST", { choiceId: "now", revision: usage.revision });
      return false;
    }, 240_000);
    return found;
  };
  const deploy = await heldCard("make deploy");
  check("C: the held `make deploy` is a card in the one list", Boolean(deploy), await states(runB));
  await openNow();
  const card = `.person-card[data-card="${deploy?.id ?? ""}"]`;
  if (deploy) writeFileSync(join(out, "hold-card.json"), JSON.stringify(deploy, null, 1));
  // ── G. geometry: on a normal window with one card open in 지금, the choices are on screen without scrolling ──
  await visible(card);
  const geometry = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    if (!root) return { ok: false, why: "no card" };
    const order = [".person-card-headline", ".person-card-judgement", ".person-card-choices", ".person-card-lines", ".person-card-basis"].map((part) => root.querySelector(part));
    const inOrder = order.every(Boolean) && order.every((node, index) => index === 0 || Boolean(order[index - 1]!.compareDocumentPosition(node!) & Node.DOCUMENT_POSITION_FOLLOWING));
    let scrolled = 0;
    for (let node: Element | null = root; node; node = node.parentElement) scrolled += node.scrollTop;
    scrolled += window.scrollY;
    const keys = [...root.querySelectorAll(".person-card-choices .button")].map((key) => {
      const rect = key.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { label: key.textContent, top: Math.round(rect.top), bottom: Math.round(rect.bottom), uncovered: Boolean(hit && (hit === key || key.contains(hit))) };
    });
    const onScreen = keys.length > 0 && keys.every((key) => key.top >= 0 && key.bottom <= window.innerHeight && key.uncovered);
    return { ok: inOrder && scrolled === 0 && onScreen, inOrder, scrolled, height: window.innerHeight, width: window.innerWidth, keys };
  }, card);
  writeFileSync(join(out, "geometry.json"), JSON.stringify(geometry, null, 1));
  check("G: 1440 × 900, nothing scrolled: headline → judgement → choices → four lines → basis, every choice key on screen and uncovered", geometry.ok === true, JSON.stringify(geometry));
  check("G: the request is said once — the headline holds `make deploy` whole, no second request block", await visible(`${card} .person-card-headline`, /: make deploy$/) && (await page.locator(`${card} .person-card-request:visible`).count()) === 0);
  await shot("03-지금-허락범위밖-카드");
  // A long basis folds (never cut) — opened here with its own key.
  if (await visible(`${card} .person-card-basis:not([open]) > summary`, undefined, 2_000)) await shown(`${card} .person-card-basis > summary`).click();
  check("C: 지금 shows the hold card with the command and its four lines", await visible(card) && await visible(`${card} .person-card-headline`, "make deploy")
    && await visible(`${card} [data-line="done"]`, "끝난 것") && await visible(`${card} [data-line="stopped"]`, "지금 멈춘 것") && await visible(`${card} [data-line="kept"]`, "그만두면 지켜지는 것")
    && await visible(`${card} [data-choice="add"]`, "허락 범위가 넓어집니다"));
  check("C: …and the usage wait of the first project stays a quiet row beside it", await visible(".passage-row[data-passage=\"usage_wait\"]"));
  check("C: no ids or hashes on the card", !(await shown(card).textContent() ?? "").includes(deploy?.revision ?? "@@") && !(await shown(card).textContent() ?? "").includes(runB));
  await shown(".passage-rows").scrollIntoViewIfNeeded();
  await shot("03b-지금-저절로-가는-것");
  await shown(card).scrollIntoViewIfNeeded();
  await shown(`${card} [data-choice="once"] .button`).click();
  check("C: 「이번만 허용」 on 지금 → the card folds to 「정함: 이번만 허용 · PC에서 · …」", await visible(".person-card-decided", /정함: 이번만 허용 · PC에서 · (오전|오후) \d+:\d\d/));
  await openMember(TITLE_B, "자료 점검");
  check("C: the member's conversation shows the same card settled (one id)", await visible(".team-member-cards .person-card-decided", /정함: 이번만 허용 · PC에서/) && (await page.locator(`.team-member-cards ${card}:visible`).count()) === 0);
  await shown(".team-member-cards .person-card-decided").scrollIntoViewIfNeeded();
  await shot("04-팀원대화-정한카드");
  const release = await heldCard("make release");
  const releaseCard = `.team-member-cards .person-card[data-card="${release?.id ?? ""}"]`;
  check("C: the next held command (make release) is a card in the open member's conversation", Boolean(release) && await visible(releaseCard, undefined, 90_000), await states(runB));
  const telegram = await call("/api/bots/cards/rig/decide", "POST", { place: "telegram", cardId: release!.id, choiceId: "once", revision: release!.revision });
  check("C: decided from Telegram → it settles in the open conversation, saying 텔레그램에서", telegram.status === 200 && await visible(".team-member-cards .person-card-decided", /정함: 이번만 허용 · 텔레그램에서/) && (await page.locator(`${releaseCard}:visible`).count()) === 0, JSON.stringify(telegram.body).slice(0, 160));
  await shown(".team-member-cards .person-card-decided", "텔레그램에서").scrollIntoViewIfNeeded();
  await shot("05-팀원대화-텔레그램에서-정함");

  // ── D. 멈춤 / 이어 가기 ──
  await openNote(TITLE_B);
  await shown("[data-run-pause]").click();
  check("D: 멈춤 on the run card → the run is paused; the card says what stays as it is", await wait(async () => Boolean((await view(runB)).run.paused)) && await visible(".run-pause-line", "멈춘 동안: 끝난 단계"));
  check("D: …the team section offers 「이어 가기」 with the same line", await visible("[data-team-pause=\"paused\"] .team-pause-key", "이어 가기"));
  await shown(".team-page").scrollIntoViewIfNeeded();
  await shot("06-멈춘-일감-프로젝트화면");
  await openNow();
  check("D: 지금 shows 「멈춤」 as a quiet row with 「이어 가기」, and no card of that run", await visible(".passage-row[data-passage=\"paused\"]", "멈춘 동안") && !(await cards()).cards.some((entry) => entry.subject.runId === runB));
  await shot("07-지금-멈춤");
  await shown(".passage-row[data-passage=\"paused\"] .button", "이어 가기").click();
  check("D: 「이어 가기」 on 지금 → the run goes on", await wait(async () => !(await view(runB)).run.paused), await states(runB));

  // ── E. a widen suggestion by the record (the stand-in's record copied: as if asked five times) ──
  {
    const db = new DatabaseSync(join(dataDir, "state.sqlite"));
    db.exec("PRAGMA busy_timeout = 5000");
    type Row = { id: number; at: number; session_id: string; request_id: string | null; actor: string | null; request: string; decision: string; rule: string | null; grant_id: string | null; grant_revision: number | null };
    const rows = db.prepare("SELECT * FROM policy_audit ORDER BY id").all() as Row[];
    const hold = rows.find((row) => row.decision === "hold" && row.request.includes("make deploy"));
    const answer = hold ? rows.find((row) => row.session_id === hold.session_id && row.request_id === hold.request_id && row.rule === "person:once" && row.id > hold.id) : undefined;
    const insert = db.prepare("INSERT INTO policy_audit (at, session_id, request_id, actor, request, decision, rule, grant_id, grant_revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    if (hold && answer) for (let n = 1; n <= 4; n += 1) {
      const id = `${hold.request_id ?? "r"}-rig-${n}`;
      insert.run(hold.at - n * 3_600_000, hold.session_id, id, hold.actor, hold.request, hold.decision, hold.rule, hold.grant_id, hold.grant_revision);
      insert.run(answer.at - n * 3_600_000, answer.session_id, id, answer.actor, answer.request, answer.decision, answer.rule, answer.grant_id, answer.grant_revision);
    }
    db.close();
    const grantBefore = (await api<{ grants: ApprovalGrant[] }>(`/api/grants?workId=${workB}`)).grants[0]?.revision ?? 0;
    const widen = await wait(async () => (await cards()).cards.some((entry) => entry.kind === "widen_suggestion"), 30_000);
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNow();
    const widenCard = ".person-card[data-card-kind=\"widen_suggestion\"]";
    if (await visible(`${widenCard} .person-card-basis > summary`)) await shown(`${widenCard} .person-card-basis > summary`).click();
    check("E: a widen suggestion by the record: its records as basis, 「누르기 전에는 아무것도 바뀌지 않습니다」", Boolean(hold && answer) && widen && await visible(".person-card[data-card-kind=\"widen_suggestion\"] [data-nothing-until-pressed]") && await visible(".person-card[data-card-kind=\"widen_suggestion\"] .person-card-basis-lines", "이번만 허용(사람)"));
    check("E: …nothing pressed, the grant is unchanged", ((await api<{ grants: ApprovalGrant[] }>(`/api/grants?workId=${workB}`)).grants[0]?.revision ?? 0) === grantBefore);
    await shown(".person-card[data-card-kind=\"widen_suggestion\"]").scrollIntoViewIfNeeded();
    await shot("08-지금-범위에-넣을까요");
  }
  // ── F. a no-team answer: 「이대로 받기」 ──
  {
    const TITLE_C = "강의계획서 변환";
    const workC = await makeProject(TITLE_C, "시험: 0.5.8 도구");
    const startedC = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: workC, activate: true });
    await idleAfter(startedC.session.id, 1);
    await openProject(TITLE_C);
    await shown(".team-quiet .team-row", "팀 꾸리기").click();
    check("F: a no-team answer: the plan panel offers 「이대로 받기」 with what it does, no team-making key", await visible(".team-plan-foot [data-plan-accept]", "이대로 받기") && await visible(".team-plan-foot [data-plan-effect]", "팀을 만들지 않고")
      && (await page.locator(".team-plan-foot .button:visible", { hasText: "팀 만들기" }).count()) === 0);
    await shot("15-팀-없이-받기");
    await shown(".team-plan-foot [data-plan-accept]").click();
    check("F: …pressed: the line is in the project note, no team made", await visible(".team-plan-foot", "프로젝트 노트에 남겼습니다")
      && await wait(async () => ((await api<ProjectPage>(`/api/projects/${workC}`)).note.source ?? "").includes("이 일은 팀 없이:"), 30_000)
      && (await api<Team[]>(`/api/bots/teams?workId=${workC}`)).length === 0);
  }

  // ── R. the repeat guard → 「질문을 바꾼다」; a running team → 「남은 계획 고치기」 ──
  {
    const TITLE_D = "회신 대조 되풀이";
    const workD = await makeProject(TITLE_D, "업체 담당자는 화요일에만 답한다.");
    const cwdD = (await snapshot()).works.find((entry) => entry.id === workD)!.cwd;
    mkdirSync(cwdD, { recursive: true });
    writeFileSync(join(cwdD, ".fake-team-rework-always"), "");
    const startedD = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: workD, activate: true });
    await idleAfter(startedD.session.id, 1);
    const found: { plan: PersonCard | null; repeat: PersonCard | null } = { plan: null, repeat: null };
    await wait(async () => { found.plan = (await cards()).cards.find((card) => card.kind === "plan_approval" && card.subject.proposalId === startedD.proposal.id) ?? null; return Boolean(found.plan); });
    await api<CardDecision>(`/api/bots/cards/${encodeURIComponent(found.plan!.id)}/decide`, "POST", { choiceId: "approve", revision: found.plan!.revision });
    await wait(async () => (await api<{ id: string }[]>(`/api/bots/runs?workId=${workD}`)).length > 0);
    const runD = (await api<{ id: string }[]>(`/api/bots/runs?workId=${workD}`))[0]!.id;
    await wait(async () => {
      const list = await cards();
      found.repeat = list.cards.find((card) => card.kind === "limit_repeat" && card.subject.runId === runD) ?? null;
      if (found.repeat) return true;
      const usage = list.passages.find((passage) => passage.kind === "usage_wait" && passage.subject.runId === runD);
      if (usage) await call(`/api/bots/cards/${encodeURIComponent(usage.id)}/decide`, "POST", { choiceId: "now", revision: usage.revision });
      return false;
    }, 300_000);
    const repeat = found.repeat as PersonCard | null;
    check("R: work sent back again and again: the repeat guard's card waits", Boolean(repeat), await states(runD));
    await openNow();
    const repeatCard = `.person-card[data-card="${repeat?.id ?? ""}"]`;
    check("R: …on 지금 it offers 「질문을 바꾼다」 beside 이어서 하기 / 여기까지, with what it does", await visible(`${repeatCard} [data-reframe] .button`, "질문을 바꾼다") && await visible(`${repeatCard} [data-reframe] .person-card-effect`, "다른 길")
      && await visible(`${repeatCard} [data-choice="continue"] .button`, "이어서 하기") && await visible(`${repeatCard} [data-choice="end"] .button`, "여기까지"));
    await shown(repeatCard).scrollIntoViewIfNeeded();
    await shot("16-질문을-바꾼다");
    await shown(`${repeatCard} [data-reframe] .button`).click();
    check("R: 「질문을 바꾼다」 → the creator is called back for that step (reframe) and its conversation opens; the card keeps waiting",
      await wait(async () => (await api<{ entrance: string | null }[]>(`/api/bots/proposals?workId=${workD}`)).some((entry) => entry.entrance === "reframe"), 30_000)
      && await visible(".beside .team-plan") && (await cards()).cards.some((card) => card.id === repeat?.id));
    await openNote(TITLE_D);
    await shown("[data-run-amend]").click();
    // 0.5.8 55a (B3): approving it now applies it to the running team — the plan's foot says what approving does.
    check("R: 「남은 계획 고치기」 → the creator for the running team (amend); its plan says what approving does to the run",
      await wait(async () => (await api<{ entrance: string | null }[]>(`/api/bots/proposals?workId=${workD}`)).some((entry) => entry.entrance === "amend"), 30_000)
      && await visible(".team-plan-foot[data-plan-reentry=\"amend\"]", /승인하면|고르면/));
    await shot("17-남은-계획-고치기");
  }

  if (shots) {
    // Dark: the same places.
    await prefs("dark");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNow();
    await shot("11-어두운-지금");
    await shown(".person-card[data-card-kind=\"widen_suggestion\"]").scrollIntoViewIfNeeded().catch(() => undefined);
    await shot("12-어두운-지금-범위에-넣을까요");
    await openMember(TITLE_B, "자료 점검");
    await visible(".team-member-cards .person-card-decided", undefined, 20_000);
    await shown(".team-member-cards .person-card-decided").scrollIntoViewIfNeeded().catch(() => undefined);
    await shot("13-어두운-팀원대화-정한카드");
    await openNote(TITLE_B);
    await shown("[data-run-pause]").click();
    await visible(".run-pause-line", "멈춘 동안", 30_000);
    await shown(".team-page").scrollIntoViewIfNeeded();
    await shot("14-어두운-멈춘-일감");
    await shown("[data-run-resume]").click().catch(() => undefined);
    await prefs("light");
  }
  writeFileSync(join(out, "cards-end.json"), JSON.stringify(await cards(), null, 1));
  writeFileSync(join(out, "shots.json"), JSON.stringify(shotNames));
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
