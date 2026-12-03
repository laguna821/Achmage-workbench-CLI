// The person's ledger on screen, end to end in the built UI (0.5.8 unit 51h, ux/briefs/ledger-web-058-brief.md), on the
// scripted job of scripts/ledger-check.ts (the same stand-in creator and team: 「시험: 장부」, fake-ledger.mjs):
//   the job is driven over the routes exactly as ledger-check drives it (answer the plan's 정할 것 and 「지금은 어떻게」,
//   approve the plan's card, let the usage wait go by itself, allow the held `make deploy` once) — the subject here is
//   what the screen shows of it, not the driving;
//   A. while the run goes: the project page's run card shows the ledger's line so far, marked 진행 중, equal to the
//      gateway's line of the moment;
//   B. once it ended: the run card's line equals the line the gateway wrote into the project note's 「## 사람의 장부」 (the
//      same bytes), no 진행 중; it opens to the list (one sentence per fact, with where it was decided);
//   C. the outside row 「Workbench 밖에서 손으로 고친 것이 있었나요?」 is on the ended run's card, never a card in the one list
//      and never on 지금; the project page's table has one row for the run, the plan beside what happened;
//   D. nothing in the ledger's places reads as a score (no %, no chart / bar / meter, no badge);
//   E. the person answers 「있음」 with one line on the card → the row goes, the line on screen changes (「…이상」, 「밖에서 손으로
//      한 일 있음」) and still equals the note's line; the table says 있음. Light and dark captures with --shots.
// Real parts: the built gateway (apps/host/dist) and its routes, the built UI (apps/web/dist) in Chromium (headless shell).
// Stand-ins: the engines (fake-claude.mjs / fake-codex.mjs with fake-ledger.mjs), the keyring. No network.
// Usage (through ux/run-isolated.sh, after the web and host builds): node scripts/ledger-web-check.ts <out-dir> [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright-core";
import { OUTSIDE_QUESTION, type CardsList, type PersonLedger, type ProjectPage, type ProjectWrite, type ProposalView, type RunView, type Session, type Snapshot, type TranscriptItem } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-ledger-web")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const dataDir = mkdtempSync(join(tmpdir(), "wb-ledger-web-"));
const results: boolean[] = [];
const log: string[] = [];
const say = (line: string) => { const stamped = `${new Date().toISOString().slice(11, 19)} ${line}`; log.push(stamped); console.log(stamped); };
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); say(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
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
const RESET_S = Number(process.env.LEDGER_RESET_S ?? 100);
const resetAt = Math.floor(Date.now() / 1000) + RESET_S;
async function startGateway() {
  child = spawn(process.execPath, [process.env.LEDGER_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_CODEX_RATE_USED: "95", FAKE_CODEX_RATE_RESET_AT: String(resetAt), FAKE_CODEX_UNIQUE_ITEMS: "1",
      WORKBENCH_TOKEN: TOKEN,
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
  say(`gateway pid ${running.pid} on ${new URL(ready.url).host}, usage resets at +${RESET_S} s`);
}
async function stopGateway() {
  const running = child;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill("SIGTERM");
  await exited;
  say(`gateway ${running.pid} stopped`);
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
const snapshot = () => api<Snapshot>("/api/snapshot");
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
const idleAfter = (id: string, count: number) => wait(async () => (await items(id)).filter((item) => item.kind === "turnEnd").length >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle");
const cards = () => api<CardsList>("/api/bots/cards");
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });

let page = null as unknown as Page;
const shotNames: string[] = [];
const shot = async (name: string) => { if (!shots) return; await page.screenshot({ path: join(out, `${name}.png`) }); shotNames.push(name); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);
const textOf = async (selector: string) => ((await page.locator(`${selector}:visible`).count()) ? (await shown(selector).textContent()) ?? "" : null);

const TITLE = "HNMR 재도전 준비";
async function openNote() {
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  if (!(await page.locator(".nav-project-name:visible", { hasText: TITLE }).count())) {
    if (await page.locator(".nav-back:visible").count()) await shown(".nav-back").click();
    await shown(".side-row", TITLE).click();
    await shown(".nav-project-name", TITLE).waitFor({ timeout: 30_000 });
  }
  await shown(".nav-note").click();
  await shown(".pn-figures").waitFor({ timeout: 30_000 });
}
async function openNow() {
  await page.locator(".rail-places button", { hasText: "지금" }).first().click();
  await shown(".now-home").waitFor({ timeout: 30_000 });
}
/** The note's line for the run: the first `- ` line under its 「### … 끝난 일감 · title」 heading in 「## 사람의 장부」. */
function noteLine(body: string, title: string): string | null {
  const section = body.slice(body.indexOf("## 사람의 장부"));
  const lines = section.split(/\r?\n/);
  const head = lines.findIndex((line) => line.startsWith("### ") && line.endsWith(`끝난 일감 · ${title}`));
  return head >= 0 && lines[head + 1]?.startsWith("- ") ? lines[head + 1]!.slice(2) : null;
}
const SCORE = /%|퍼센트|순위|연속|절약|아낀|아꼈|평균|합계/;

const TODAY = "메일에서 회신을 찾는다 / 회신을 내려받는다 / 요청표를 연다 / 항목마다 대조한다 / 요청서를 다시 쓴다";
const ANSWERS: Record<string, string> = { latest: "최신 것 하나", today: TODAY };
const OUTSIDE_LINE = "요청서 표 서식을 한글에서 손으로 고침";
let browser: import("playwright-core").Browser | null = null;

try {
  await startGateway();
  await prefs("light");
  const work = await api<{ id: string }>("/api/works", "POST", { title: TITLE, cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title: TITLE }); // the person's title (a conversation's auto-title does not replace it)
  const notePage = await api<ProjectPage>(`/api/projects/${work.id}`);
  await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${TITLE}\n\n목표: HNMR 측정 재신청 요청서를 완성한다.\n\n시험: 장부\n`, baseRevision: notePage.note.revision });
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), work.id);
  await page.goto(`${ready!.url}/?token=${ready!.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });

  // ── the job (as ledger-check drives it) ──
  const started = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  let turns = 1;
  await idleAfter(started.session.id, turns);
  const proposal = started.proposal.id;
  const current = async () => (await api<ProposalView>(`/api/bots/proposals/${proposal}`)).proposal.revisions.at(-1)!;
  for (;;) {
    const revision = await current();
    const open = revision.openQuestions.filter((question) => !question.answer && ANSWERS[question.id] !== undefined);
    if (!open.length) break;
    await api(`/api/bots/proposals/${proposal}/answers`, "POST", { questionId: open[0]!.id, answer: ANSWERS[open[0]!.id], hash: revision.hash });
    turns += 1;
    if (!(await idleAfter(started.session.id, turns))) break;
  }
  await wait(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === proposal));
  const plan = (await cards()).cards.find((card) => card.kind === "plan_approval" && card.subject.proposalId === proposal)!;
  await api(`/api/bots/cards/${encodeURIComponent(plan.id)}/decide`, "POST", { choiceId: "approve", revision: plan.revision });
  await wait(async () => Boolean((await snapshot()).runs?.some((run) => run.workId === work.id)));
  const runId = (await snapshot()).runs!.find((run) => run.workId === work.id)!.id;
  const view = () => api<RunView>(`/api/bots/runs/${runId}`);
  const ledgerNow = () => api<PersonLedger>(`/api/bots/runs/${runId}/ledger`);
  say(`run ${runId.slice(0, 8)} started`);

  // ── A. while the run goes ──
  await openNote();
  const liveSeen = await wait(async () => {
    const state = (await view()).run.state;
    if (state === "done" || state === "cancelled") return false;
    const [screenLine, live, gateway] = [await textOf("[data-ledger-run] [data-ledger-line]"), await textOf("[data-ledger-run] [data-ledger-live]"), (await ledgerNow()).line];
    return live === "진행 중" && screenLine === gateway;
  }, 90_000);
  const liveLine = await textOf("[data-ledger-run] [data-ledger-line]");
  check("A: while the run goes, the run card shows the ledger's line so far, marked 진행 중, equal to the gateway's line", liveSeen && Boolean(liveLine?.includes("지금까지 한 것")), liveLine ?? "(none)");
  if (liveSeen) { await shown("[data-ledger-run]").scrollIntoViewIfNeeded(); await shot("01-진행-중-한-줄"); }

  // the rest of the job: allow the held command once; the usage wait goes by itself.
  const deadline = Date.now() + 8 * 60_000;
  while (Date.now() < deadline) {
    const now = await view();
    if (now.run.state === "done" || now.run.state === "cancelled") break;
    for (const card of (await cards()).cards.filter((entry) => entry.subject.runId === runId)) {
      if (card.kind === "hold") await api(`/api/bots/cards/${encodeURIComponent(card.id)}/decide`, "POST", { choiceId: "once", revision: card.revision });
      else if (card.kind === "question") await api(`/api/bots/cards/${encodeURIComponent(card.id)}/decide`, "POST", { choiceId: "answer", revision: card.revision, text: "최신 것 하나" });
    }
    await sleep(500);
  }
  const final = await view();
  check("the scripted job ended (by rule)", final.run.state === "done", `${final.run.state} · ${final.run.endedBy}`);

  // ── B. ended: the run card's line equals the note's line ──
  const ended = await ledgerNow();
  const noteBody = async () => (await api<ProjectPage>(`/api/projects/${work.id}`)).note.body ?? "";
  const noted = await wait(async () => noteLine(await noteBody(), ended.title) === ended.line, 60_000);
  const lineInNote = noteLine(await noteBody(), ended.title);
  const same = await wait(async () => (await textOf("[data-ledger-run] [data-ledger-line]")) === lineInNote && (await page.locator("[data-ledger-run] [data-ledger-live]:visible").count()) === 0, 60_000);
  const screenEnded = await textOf("[data-ledger-run] [data-ledger-line]");
  check("B: once ended, the run card's line equals the note's line (same characters), no 진행 중", noted && same && screenEnded === lineInNote, `screen 「${screenEnded}」 · note 「${lineInNote}」`);
  await shown("[data-ledger-run]").scrollIntoViewIfNeeded();
  await shot("02-끝난-일감-한-줄");
  await shown("[data-ledger-run] summary").click();
  const listText = (await shown("[data-ledger-run] [data-ledger-list]").textContent()) ?? "";
  check("B: …it opens to the list: what I answered, what I decided and where, what passed without asking, what the system said first",
    ["내가 답한 질문 2", "내가 정한 카드 2", "작전지도 승인 · PC에서 정함", "이번만 허용 · PC에서 정함", "묻지 않고 지나간 것 8", "사용 한도가 풀려 저절로 이어 감", "시스템이 먼저 꺼낸 말 0", "밖에서 손으로 한 일", "아직 답 없음"].every((part) => listText.includes(part)), listText.slice(0, 400));
  await shown("[data-ledger-run] [data-ledger-list]").scrollIntoViewIfNeeded();
  await shot("03-한-줄을-펼친-목록");

  // ── C. the outside row: on the card, never a card, never on 지금; the table ──
  check("C: the outside row is on the ended run's card with its three choices",
    await visible(`[data-ledger-outside="${runId}"]`, OUTSIDE_QUESTION) && (await page.locator(`[data-ledger-outside="${runId}"] button:visible`).allTextContents()).join("/") === "없음/있음/건너뛰기");
  const list = await cards();
  check("C: …it is not a card in the one list (정할 것 does not count it)", !list.cards.some((card) => card.subject.runId === runId) && !JSON.stringify(list).includes(OUTSIDE_QUESTION), `cards ${list.cards.length}, passages ${list.passages.length}`);
  const tableRow = `[data-ledger-work] tr[data-ledger-row="${runId}"]`;
  const cell = async (id: string) => (await page.locator(`${tableRow} td[data-ledger-col="${id}"]`).textContent()) ?? "";
  await visible(tableRow);
  const tableOk = (await page.locator("[data-ledger-work] tbody tr[data-ledger-row]").count()) === 1
    && (await cell("today")) === `${ended.baseline.today}가지` && (await cell("plan")) === `${ended.baseline.plan}가지` && (await cell("steps")) === `${ended.steps}가지`
    && (await cell("answered_question")) === String(ended.counts.answered_question) && (await cell("decided_card")) === String(ended.counts.decided_card)
    && (await cell("passed")) === String(ended.counts.passed) && (await cell("outside")) === "아직 답 없음";
  check("C: the project page's table: one row for the ended run, the plan beside what happened, the same counts", tableOk,
    (await page.locator(`${tableRow} td`).allTextContents()).join(" | "));
  await shown("[data-ledger-outside]").scrollIntoViewIfNeeded();
  await shot("04-밖에서-고친-것-묻는-줄");
  await shown("[data-ledger-work]").scrollIntoViewIfNeeded();
  await shot("05-프로젝트-장부-표");

  // ── D. a record, not a score ──
  const places = await page.locator("[data-ledger-run], [data-ledger-work]").allTextContents();
  const marks = await page.locator("[data-ledger-run] :is(svg, canvas, progress, meter, img), [data-ledger-work] :is(svg, canvas, progress, meter, img), [data-ledger-run] [class*=badge], [data-ledger-work] [class*=badge]").count();
  check("D: no percentage, ranking or saving word, no chart / bar / meter / badge in the ledger's places", places.length === 2 && !places.some((text) => SCORE.test(text.replaceAll("점수가 아니어서", ""))) && marks === 0, `marks ${marks}`);

  await openNow();
  const nowText = (await shown(".now-home").textContent()) ?? "";
  check("C: 지금 does not carry the outside row (nothing visible on it says the question)", !nowText.includes(OUTSIDE_QUESTION) && (await page.locator(".now-home [data-ledger-outside]:visible").count()) === 0, nowText.slice(0, 160));
  await shot("08-지금-묻는-줄-없음");
  await openNote();

  // ── E. answered 있음 on the card → the line changes and still equals the note's ──
  await shown("[data-ledger-outside] [data-outside=open-some]").click();
  await shown("[data-ledger-outside] .ledger-outside-field").fill(OUTSIDE_LINE);
  await shown("[data-ledger-outside]").scrollIntoViewIfNeeded();
  await shot("06-있음-한-줄-적는-중");
  await shown("[data-ledger-outside] [data-outside=some]").click();
  const gone = await wait(async () => (await page.locator("[data-ledger-outside]:visible").count()) === 0, 30_000);
  const answered = await ledgerNow();
  const changed = await wait(async () => (await textOf("[data-ledger-run] [data-ledger-line]")) === answered.line, 30_000);
  const afterScreen = await textOf("[data-ledger-run] [data-ledger-line]");
  check("E: 「있음」 with one line → the row goes and the line on screen changes (「…이상」, 「밖에서 손으로 한 일 있음」)",
    gone && changed && afterScreen !== screenEnded && Boolean(afterScreen?.includes("이상")) && Boolean(afterScreen?.includes("밖에서 손으로 한 일 있음")) && answered.outside.state === "some" && answered.outside.line === OUTSIDE_LINE, `「${afterScreen}」`);
  const notedAfter = await wait(async () => noteLine(await noteBody(), answered.title) === afterScreen, 60_000);
  check("E: …and still equals the note's line; the note keeps the person's line", notedAfter && (await noteBody()).includes(`있음 — 「${OUTSIDE_LINE}」`), noteLine(await noteBody(), answered.title) ?? "");
  check("E: …the table says 있음, the steps 「…이상」; the gateway offers no row again",
    await wait(async () => (await cell("outside")) === "있음" && (await cell("steps")) === `${answered.steps}가지 이상`, 30_000)
    && !(await api<{ runId: string }[]>("/api/bots/ledger/outside")).some((row) => row.runId === runId));
  await shown("[data-ledger-run]").scrollIntoViewIfNeeded();
  await shot("07-있음-답한-뒤-한-줄");

  if (shots) {
    // Dark: the same places.
    await prefs("dark");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNote();
    await visible("[data-ledger-run] [data-ledger-line]");
    await shown("[data-ledger-run] summary").click();
    await shown("[data-ledger-run]").scrollIntoViewIfNeeded();
    await shot("11-어두운-한-줄을-펼친-목록");
    await shown(`${tableRow} .ledger-row-key`).click();
    await shown("[data-ledger-work]").scrollIntoViewIfNeeded();
    await shot("12-어두운-프로젝트-장부-표");
    await prefs("light");
  }
  writeFileSync(join(out, "ledger-end.json"), JSON.stringify(await ledgerNow(), null, 1));
  const body = await noteBody();
  writeFileSync(join(out, "note-ledger-section.md"), body.slice(body.indexOf("## 사람의 장부")));
  writeFileSync(join(out, "shots.json"), JSON.stringify(shotNames));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.message.split("\n")[0]! : String(error));
  if (shots) await page?.screenshot({ path: join(out, "zz-failed.png") }).catch(() => undefined);
} finally {
  await browser?.close().catch(() => undefined);
  await stopGateway();
}
const failed = results.filter((ok) => !ok).length;
say(`${results.length - failed}/${results.length} passed`);
writeFileSync(join(out, "rig-output.txt"), `${log.join("\n")}\n`);
process.exit(failed ? 1 : 0);
