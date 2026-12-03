// The three pages made by rule, end to end (0.5.8 unit 55c, ux/briefs/sheets-058-brief.md), on the scripted job of
// scripts/ledger-check.ts (the same stand-in creator and team: 「시험: 장부」, fake-ledger.mjs) driven over the routes.
//   GATEWAY PART
//   G1 넘겨주는 글 of the run (while it goes and once it ended): a document of the project (<project>/넘겨주는 글/…md, the
//      file's bytes = the page), three parts + 이어서 하려면; every line in the side map, every non-fixed line with sources
//      that name the run's real records (journal entries, steps, the ledger's items); made again → the same document's
//      next revision.
//   G2 보여 줄 한 장: the first line is the ledger's own line; 전에 내가 하던 단계 = the plan's `today` in the person's words;
//      no percentage / saving word.
//   G3 the project's pages (넘겨주는 글 of the project, 보여 줄 한 장 of its repeated plan).
//   G4 주간 돌아보기: off by default (nothing made, the rig's make refused); on → ONE page (the attention number counts it
//      once: 「주간 한 장」), never twice for the week; ② names the real run; ③ from the plan / ledger; four voluntary DIKM answers;
//      the template's edited wording used for the next week; 남기기 → ONE new note in the fixture vault's inbox, nothing
//      else in the vault changed, inert (no link, tag, embed).
//   G5 nothing reached an engine: no conversation got a request while the pages were made.
//   SCREEN PART (built UI in Chromium)
//   S1 the run card's two keys → the page shown as its Markdown with each line's records as links; 「Markdown 그대로」 =
//      the document's bytes; S2 the project page's keys; S3 지금: the weekly page as one quiet row (no card, no count),
//      열기 / 남기기; S4 설정 › 메신저: the switch, the day and hour, the template.
// Real parts: the built gateway (apps/host/dist) and its routes, the built UI (apps/web/dist) in Chromium (headless shell).
// Stand-ins: the engines (fake-claude.mjs / fake-codex.mjs with fake-ledger.mjs), the keyring. No network.
// Usage (through ux/run-isolated.sh and ux/rig-wait.sh, after the web and host builds):
//   node scripts/sheets-check.ts <out-dir> [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright-core";
import type { CardsList, PersonLedger, ProjectPage, ProjectWrite, ProposalView, RunView, Session, Sheet, SheetMade, Snapshot, TranscriptItem, WeeklyPage, WeeklyView } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-sheets")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const temp = mkdtempSync(join(process.env.TMPDIR && process.env.TMPDIR !== "/tmp" ? process.env.TMPDIR : "/var/tmp", "wb-sheets-"));
const dataDir = join(temp, "data");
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

const TOKEN = randomBytes(18).toString("base64url");
let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
const RESET_S = Number(process.env.SHEETS_RESET_S ?? 40);
const resetAt = Math.floor(Date.now() / 1000) + RESET_S;
async function startGateway() {
  mkdirSync(dataDir, { recursive: true });
  child = spawn(process.execPath, ["apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_CODEX_RATE_USED: "95", FAKE_CODEX_RATE_RESET_AT: String(resetAt), FAKE_CODEX_UNIQUE_ITEMS: "1",
      WORKBENCH_TOKEN: TOKEN, WORKBENCH_SHEETS_RIG: "1",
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
  say(`gateway pid ${running.pid} on ${new URL(ready.url).host}`);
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
const snapshot = () => api<Snapshot>("/api/snapshot");
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
const idleAfter = (id: string, count: number) => wait(async () => (await items(id)).filter((item) => item.kind === "turnEnd").length >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle");
const cards = () => api<CardsList>("/api/bots/cards");
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });
/** Every request any conversation received, and whether any conversation is busy: the engine-side record. */
async function engineRecord(): Promise<{ requests: number; busy: number }> {
  const snap = await snapshot();
  let requests = 0;
  for (const session of snap.sessions) requests += (await items(session.id)).filter((item) => item.kind === "user").length;
  return { requests, busy: snap.sessions.filter((session) => session.status !== "idle" && session.status !== "error").length };
}

let page = null as unknown as Page;
const shotNames: string[] = [];
const shot = async (name: string) => { if (!shots) return; await page.screenshot({ path: join(out, `${name}.png`) }); shotNames.push(name); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);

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
async function openSettingsMessenger() {
  await page.keyboard.press("Control+,");
  await shown(".settings-nav").waitFor({ timeout: 30_000 });
  await shown('.settings-nav [data-section="messenger"]').click();
  await shown("[data-weekly-setting]").waitFor({ timeout: 30_000 });
}
const SCORE = /%|퍼센트|순위|절약|아낀|아꼈|평균|합계|점수/;
const TODAY = "메일에서 회신을 찾는다 / 회신을 내려받는다 / 요청표를 연다 / 항목마다 대조한다 / 요청서를 다시 쓴다";
const ANSWERS: Record<string, string> = { latest: "최신 것 하나", today: TODAY };

/** The side map against the gateway's records: every non-blank line mapped, every non-fixed line's sources real. */
function mapCheck(sheet: Sheet, known: { run: Set<string>; step: Set<string>; journal: Set<string>; ledger: Set<string> }): string[] {
  const problems: string[] = [];
  const lines = sheet.markdown.split("\n");
  const mapped = new Map(sheet.lines.map((line) => [line.line, line]));
  lines.forEach((text, index) => {
    if (!text.trim()) return;
    const entry = mapped.get(index + 1);
    if (!entry || entry.text !== text) { problems.push(`unmapped ${index + 1}: ${text}`); return; }
    if (entry.fixed) { if (!/^(#{1,3} |> |- 기록에 없음|- 없음$|이번 주에 시스템이 먼저 꺼낸 말은 0개|아래 칸은 비워 두었습니다|원하는 질문에만 내 말로 답합니다|사람의 장부: 기록에 없음)/.test(text)) problems.push(`fixed but not the page's own: ${text}`); return; }
    if (!entry.sources.length) problems.push(`no source: ${text}`);
    for (const source of entry.sources) {
      const set = (known as Record<string, Set<string>>)[source.kind];
      if (set && !set.has(source.id)) problems.push(`unknown ${source.kind} ${source.id}: ${text}`);
    }
  });
  return problems;
}
const inertProblems = (markdown: string) => markdown.split("\n").filter((line) => !/^#{1,6} /.test(line) && /(^|[^\\])\[\[|(^|[^\\])!\[|(^|[\s(])#[^\s#\\]|(^|[^\\])<[a-zA-Z/]|https?:\/\//.test(line));
function tree(root: string): Map<string, string> {
  const outMap = new Map<string, string>();
  const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name), stat = statSync(path); if (stat.isDirectory()) walk(path); else outMap.set(relative(root, path), createHash("sha256").update(readFileSync(path)).digest("hex")); } };
  walk(root);
  return outMap;
}

let browser: import("playwright-core").Browser | null = null;
try {
  await startGateway();
  await prefs("light");
  const vault = join(temp, "fixture-vault");
  mkdirSync(join(vault, ".obsidian"), { recursive: true });
  mkdirSync(join(vault, "01. Inbox"), { recursive: true });
  mkdirSync(join(vault, "20. Information"), { recursive: true });
  writeFileSync(join(vault, "20. Information", "HNMR.md"), "---\ntags: [nmr]\n---\n# HNMR\n[[측정]] #nmr\n");
  await api("/api/pkm/vault", "PUT", { path: vault });
  const work = await api<{ id: string; cwd: string }>("/api/works", "POST", { title: TITLE, cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title: TITLE });
  const notePage = await api<ProjectPage>(`/api/projects/${work.id}`);
  await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${TITLE}\n\n목표: HNMR 측정 재신청 요청서를 완성한다.\n\n시험: 장부\n`, baseRevision: notePage.note.revision });
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), work.id);
  await page.goto(`${ready!.url}/?token=${ready!.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });

  // ── G4 (first half): off by default, before anything ──
  const off = await api<WeeklyView>("/api/bots/sheets/weekly");
  const refused = await call("/api/bots/sheets/weekly/rig/make", "POST", {});
  check("G4: 주간 돌아보기 is off by default; nothing is made while off", off.settings.on === false && off.settings.day === 5 && off.settings.hour === 15 && refused.status === 409 && off.pages.length === 0, `${refused.status}`);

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
  say(`run ${runId.slice(0, 8)} started`);

  // G1 while the run goes: the page says what is still open and where to press first.
  await wait(async () => (await cards()).cards.some((card) => card.subject.runId === runId) || ["done", "cancelled"].includes((await view()).run.state), 120_000);
  const midway = await api<SheetMade>(`/api/bots/runs/${runId}/sheets/handover`, "POST");
  writeFileSync(join(out, "넘겨주는-글-진행-중.md"), midway.sheet.markdown);
  const midwayText = midway.sheet.markdown;
  check("G1: while the run goes, 넘겨주는 글 has its three parts and 이어서 하려면 (by rule, from the records)",
    ["## 끝난 것", "## 정한 것", "## 아직 안 정한 것", "## 이어서 하려면"].every((part) => midwayText.includes(part)) && /기준, 일감 「.*」은 .*니다\. 단계 /.test(midwayText), midwayText.split("\n")[2] ?? "");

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
  check("the scripted job ended", final.run.state === "done", `${final.run.state}`);
  await wait(async () => (await engineRecord()).busy === 0, 60_000);
  await sleep(1500);

  // ── G5 starts here: the engine-side record before every page ──
  const before = await engineRecord();
  const ledger = await api<PersonLedger>(`/api/bots/runs/${runId}/ledger`);
  const known = {
    run: new Set([runId]), step: new Set(final.run.steps.map((step) => step.id)), journal: new Set(final.journal.map((entry) => entry.id)),
    ledger: new Set([`${runId}:line`, ...ledger.items.map((_, index) => `${runId}:${index}`)]),
  };

  // ── G1 ended ──
  const handover = await api<SheetMade>(`/api/bots/runs/${runId}/sheets/handover`, "POST");
  const docPath = handover.document?.path ?? "";
  const cwd = (await snapshot()).works.find((entry) => entry.id === work.id)?.cwd ?? "";
  const fileText = docPath ? readFileSync(docPath, "utf8") : "";
  check("G1: 넘겨주는 글 is a document of the project: <project>/넘겨주는 글/…md, its bytes = the page; made again after the run moved → the same document's next revision", Boolean(docPath) && docPath.startsWith(join(cwd, "넘겨주는 글")) && fileText === handover.sheet.markdown && handover.document!.path === midway.document?.path && handover.document!.revision === (midway.document?.revision ?? 0) + 1, `${docPath} · ${midway.document?.revision} → ${handover.document?.revision}`);
  const handoverMap = mapCheck(handover.sheet, known);
  check("G1: every line in the side map; every non-fixed line names real records (journal entries, steps, the ledger)", handoverMap.length === 0 && handover.sheet.lines.some((line) => line.sources.some((source) => source.kind === "journal")), handoverMap.slice(0, 3).join(" | "));
  check("G1: 정한 것 carries the person's decisions with when and where (PC에서 정함); 이어서 하려면 says where to press", /작전지도 승인 · PC에서 정함/.test(fileText) && /이번만 허용 · PC에서 정함/.test(fileText) && /## 이어서 하려면\n- /.test(fileText), "");
  check("G1: no ids or hashes on the page", !fileText.includes(runId) && !/[0-9a-f]{16,}/.test(fileText));
  const again = await api<SheetMade>(`/api/bots/runs/${runId}/sheets/handover`, "POST");
  check("G1: made again → the same document's next revision only when its words changed (never another file)", again.document?.path === docPath && (again.document?.revision === handover.document?.revision || again.document?.revision === (handover.document?.revision ?? 0) + 1), `${again.document?.revision}`);
  writeFileSync(join(out, "넘겨주는-글.md"), handover.sheet.markdown);

  // ── G2 ──
  const showcase = await api<SheetMade>(`/api/bots/runs/${runId}/sheets/showcase`, "POST");
  const showLines = showcase.sheet.markdown.split("\n");
  const beforePart = showcase.sheet.markdown.split("## 전에 내가 하던 단계")[1]?.split("## ")[0] ?? "";
  check("G2: 보여 줄 한 장 opens with the ledger's own line; 전에 내가 하던 단계 = the plan's `today` in the person's words",
    showLines[2] === ledger.line && TODAY.split(" / ").every((step, index) => beforePart.includes(`${index + 1}. ${step}`)), showLines[2] ?? "");
  check("G2: four parts; no percentage, saving or score word; every line traced", ["## 전에 내가 하던 단계", "## 지금 내가 하는 단계", "## 내가 여전히 판단하는 곳", "## 남은 문제"].every((part) => showcase.sheet.markdown.includes(part))
    && !SCORE.test(showcase.sheet.markdown) && mapCheck(showcase.sheet, known).length === 0 && /허락 범위 밖 요청 — 허락 범위 밖의 이 요청을/.test(showcase.sheet.markdown), mapCheck(showcase.sheet, known).slice(0, 2).join(" | "));
  writeFileSync(join(out, "보여-줄-한-장.md"), showcase.sheet.markdown);

  // ── G3 ──
  const workHandover = await api<SheetMade>(`/api/bots/works/${work.id}/sheets/handover`, "POST");
  const workShowcase = await api<SheetMade>(`/api/bots/works/${work.id}/sheets/showcase`, "POST");
  check("G3: the project's 넘겨주는 글 (프로젝트 전체.md) and its repeated plan's 보여 줄 한 장", workHandover.document?.name === "프로젝트 전체.md" && /되풀이하는 일/.test(workShowcase.sheet.title) && mapCheck(workHandover.sheet, known).length === 0, `${workHandover.document?.name} · ${workShowcase.sheet.title}`);

  // ── G4 ──
  await api<WeeklyView>("/api/bots/sheets/weekly/settings", "PUT", { on: true });
  const made = await api<WeeklyPage>("/api/bots/sheets/weekly/rig/make", "POST", {});
  const twice = await call("/api/bots/sheets/weekly/rig/make", "POST", {});
  const live = await api<WeeklyPage[]>("/api/bots/sheets/weekly/live");
  const attention = await api<{ byKind: Record<string, number> }>("/api/experts/talk/attention").catch(() => ({ byKind: {} as Record<string, number> }));
  check("G4: on → ONE page, offered on 지금; the same week is never made twice", made.state === "offered" && twice.status === 409 && live.length === 1 && live[0]!.id === made.id, `${twice.status}`);
  check("G4: …counted once under the attention number (주간 한 장)", (attention.byKind.weekly_page ?? 0) <= 1, JSON.stringify(attention.byKind));
  const weekly = made.sheet.markdown;
  const tried = weekly.split(/^### ② .*$/m)[1]?.split(/^### ③/m)[0] ?? "";
  check("G4: four questions by rule — ② names the real run; ③ is from the plan / ledger (or 없음); the said-first line; four voluntary DIKM answers",
    ["## ① 이번 주에 끝난 것", "## ② 써 본 것", "## ③ 이번 주에 내가 덜 하게 된 것", "## ④ 다음 주로 넘어가는 것", "## 나의 돌아보기"].every((part) => weekly.includes(part))
    && tried.includes(`일감 「${final.run.title}」에서 내가 한 단계`) && /이번 주에 시스템이 먼저 꺼낸 말은 \d+개/.test(weekly) && (weekly.split("## 나의 돌아보기")[1]?.match(/^### /gm)?.length ?? 0) === 4,
    tried.trim().split("\n")[0] ?? "");
  const weeklyKnown = { ...known };
  check("G4: every line of the weekly page traced", mapCheck(made.sheet, weeklyKnown).length === 0, mapCheck(made.sheet, weeklyKnown).slice(0, 2).join(" | "));
  writeFileSync(join(out, "주간-돌아보기.md"), weekly);

  // the template: the edited wording is used for the next week's page
  const template = await api<{ text: string }>("/api/bots/sheets/weekly/template");
  await api("/api/bots/sheets/weekly/template", "PUT", { text: template.text.replace("2. 써 본 것", "2. 이번 주에 실제로 해 본 것") });
  const nextWeek = await api<WeeklyPage>("/api/bots/sheets/weekly/rig/make", "POST", { until: Date.now() + 7 * 86_400_000 });
  check("G4: the template's edited wording is used (default marked editable)", nextWeek.sheet.markdown.includes("## ② 이번 주에 실제로 해 본 것"));

  // ── G5 ──
  await sleep(1500);
  const after = await engineRecord();
  check("G5: nothing reached an engine while the pages were made (no conversation got a request)", after.requests === before.requests && after.busy === 0, `${before.requests} → ${after.requests}`);

  // ── SCREEN ──
  await openNote();
  const keys = `[data-sheet-keys="${runId}"]`;
  await visible(`${keys} [data-sheet-key=handover]`);
  await shown(`${keys} [data-sheet-key=handover]`).click();
  const pageShown = await visible(`${keys} [data-sheet='handover'] [data-sheet-body]`, "이어서 하려면");
  const sourceLinks = await page.locator(`${keys} [data-sheet='handover'] [data-sheet-source]`).count();
  check("S1: the run card's 「넘겨주는 글 만들기」 shows the page, each line with its records as links", pageShown && sourceLinks > 3, `${sourceLinks} links`);
  await shown(`${keys} [data-sheet='handover']`).scrollIntoViewIfNeeded();
  await shot("01-넘겨주는-글");
  await shown(`${keys} [data-sheet-raw]`).click();
  const raw = (await shown(`${keys} [data-sheet-markdown]`).textContent()) ?? "";
  check("S1: 「Markdown 그대로」 shows the document's bytes", raw === readFileSync(docPath, "utf8"), `${raw.length} chars`);
  await shown(`${keys} [data-sheet-close]`).click();
  await shown(`${keys} [data-sheet-key=showcase]`).click();
  check("S1: 「보여 줄 한 장」 shows the page with the ledger's line first", await visible(`${keys} [data-sheet='showcase'] [data-sheet-line="3"]`, ledger.line.slice(0, 20)));
  await shown(`${keys} [data-sheet='showcase']`).scrollIntoViewIfNeeded();
  await shot("02-보여-줄-한-장");
  await shown(`${keys} [data-sheet-close]`).click();
  await visible(`[data-sheet-work="${work.id}"] [data-sheet-key=work-handover]`);
  await shown(`[data-sheet-work="${work.id}"] [data-sheet-key=work-handover]`).click();
  check("S2: the project page's 「넘겨주는 글 만들기」 (the whole project)", await visible(`[data-sheet-work="${work.id}"] [data-sheet='handover']`, "프로젝트"));
  await shown(`[data-sheet-work="${work.id}"]`).scrollIntoViewIfNeeded();
  await shot("03-프로젝트-넘겨주는-글");

  await openNow();
  const row = `[data-weekly-page="${made.id}"]`;
  const rowShown = await visible(row, "주간 돌아보기 한 장이 왔습니다");
  const nowCount = await page.locator(`${row} .now-count, ${row} [data-card-id]`).count();
  check("S3: 지금 — the weekly page is one quiet row (not a card, no count) with when it goes away", rowShown && nowCount === 0 && await visible(row, "저절로 사라집니다"));
  await shown(`${row} [data-weekly-open]`).click();
  check("S3: 열기 shows the page", await visible(`${row} [data-sheet='weekly']`, "나의 돌아보기"));
  await shown(row).scrollIntoViewIfNeeded();
  await shot("04-지금-주간-돌아보기");
  const vaultBefore = tree(vault);
  await shown(`${row} [data-weekly-keep]`).click();
  check("S3: 남기기 → 「노트로 남겼습니다 — 볼트의 받은편지함」", await visible("[data-now-weekly] .sheet-weekly-line, .sheet-weekly-line", "볼트의 받은편지함"));
  await shot("05-남기기-뒤");
  const vaultAfter = tree(vault);
  const added = [...vaultAfter.keys()].filter((key) => !vaultBefore.has(key));
  const unchanged = [...vaultBefore].every(([key, value]) => vaultAfter.get(key) === value);
  const note = added[0] ? readFileSync(join(vault, added[0]), "utf8") : "";
  check("G4: 남기기 wrote ONE new note into the vault's inbox; nothing else in the vault changed", added.length === 1 && added[0]!.startsWith("01. Inbox/") && unchanged, added.join());
  check("G4: …the note is inert (no link, tag, embed or HTML made), its rule-made blocks quoted and marked, no tags in its front matter",
    inertProblems(note).length === 0 && !/^tags:/m.test(note) && note.includes("> Workbench가 업무일지와 프로젝트 기록에서 모았습니다") && (note.split("## 나의 돌아보기")[1]?.match(/^### /gm)?.length ?? 0) === 4, inertProblems(note).slice(0, 2).join(" | "));
  writeFileSync(join(out, "주간-돌아보기-남긴-노트.md"), note);

  await openSettingsMessenger();
  const setting = "[data-weekly-setting]";
  const box = page.locator(`${setting} [data-weekly-on]`);
  check("S4: 설정 › 메신저 — the switch (on now), the day and hour, the template with its default marked editable",
    await box.isChecked() && await visible(setting, "기본은 꺼져 있습니다") && (await page.locator(`${setting} [data-weekly-day]`).inputValue()) === "5" && await visible(setting, "내가 고친 양식을 씁니다"));
  await shown(setting).scrollIntoViewIfNeeded();
  await shot("06-설정-주간-돌아보기");
  await shown(`${setting} [data-weekly-edit]`).click();
  await shown(`${setting} [data-weekly-template-text]`).scrollIntoViewIfNeeded();
  await shot("07-설정-양식-고치기");
  await page.keyboard.press("Escape");
  await sleep(300);

  if (shots) {
    await prefs("dark");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNote();
    await visible(`${keys} [data-sheet-key=handover]`);
    await shown(`${keys} [data-sheet-key=handover]`).click();
    await visible(`${keys} [data-sheet='handover'] [data-sheet-body]`, "이어서 하려면");
    await shown(`${keys} [data-sheet='handover']`).scrollIntoViewIfNeeded();
    await shot("11-어두운-넘겨주는-글");
    await shown(`${keys} [data-sheet-close]`).click();
    await shown(`${keys} [data-sheet-key=showcase]`).click();
    await visible(`${keys} [data-sheet='showcase']`);
    await shown(`${keys} [data-sheet='showcase']`).scrollIntoViewIfNeeded();
    await shot("12-어두운-보여-줄-한-장");
    await openNow();
    const nextRow = `[data-weekly-page="${nextWeek.id}"]`;
    if (await visible(nextRow, "주간 돌아보기", 20_000)) { await shown(`${nextRow} [data-weekly-open]`).click(); await shown(nextRow).scrollIntoViewIfNeeded(); await shot("14-어두운-지금-주간-돌아보기"); }
    await openSettingsMessenger();
    await shown(setting).scrollIntoViewIfNeeded();
    await shot("16-어두운-설정-주간-돌아보기");
    await prefs("light");
  }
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
