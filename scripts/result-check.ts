// The result where it will be used, end to end (0.5.8 unit 53c, ux/briefs/result-058-brief.md; plan § 5 C2 · E5 · A2,
// HC-05, HC-18), on the scripted job of scripts/fixtures/fake-result.mjs (「시험: 결과」, 쓰임 남에게 넘김):
//   G. the gateway: the plan approved through its card; step 1's request asks the basis (넘김) and its hand-over carries it;
//      the two RULE steps (HWPX, DOCX) are done by the gateway — no request of theirs reached any engine (the stand-in's
//      log and the member conversations), the converted files are documents of the project, the journal names the tool
//      and the revision it came from; the HWPX reads back with the product's reader (headings, table, Korean, picture);
//   S. the screen (Chromium, the built UI): the run card's results with the four facts side by side (their own labels and
//      marks), the criterion's 「열어 볼 것」, no 「내가 봄」 button; opening the HWPX from the card opens its tab and the
//      gateway records 「내가 열어 봄」 (once per revision, never 확인); the hand-over card 「이 결과로 넘긴다」 with its four
//      lines, pressed → marked, the journal says so; the criterion ticked → the run ends by rule.
// Real parts: the built gateway (apps/host/dist) and its routes, the bundled kordoc, the built UI (apps/web/dist) with the
// installed office bundle copied in, Chromium (headless shell). Stand-ins: the engines (fake-claude.mjs / fake-codex.mjs with
// fake-result.mjs), the keyring. No network.
// Usage (through ux/run-isolated.sh, after the web and host builds; behind ux/rig-wait.sh): node scripts/result-check.ts <out-dir> [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright-core";
import {
  HAND_OVER_LABEL, RESULT_FACT_LABEL,
  type CardsList, type ProjectPage, type ProjectWrite, type ProposalView, type RunResults, type RunView, type Session, type Snapshot, type TranscriptItem,
} from "@workbench/contracts";

/**
 * The HWPX read back by the product's reader: the bundled kordoc core (the one the gateway's 불러오기 runs), offline, one
 * request on stdin (the gateway's own module is not imported: it pulls the office converters' TypeScript in).
 */
function readBack(input: string): Promise<{ markdown: string; images: number }> {
  return new Promise((done, fail) => {
    const work = mkdtempSync(join(tmpdir(), "wb-result-read-"));
    const runner = spawn(process.execPath, [resolve("third_party/skills/hallym-kordoc/core/scripts/run.mjs")], { cwd: work, env: { ...process.env, KORDOC_OFFLINE: "1" }, stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    runner.stdout!.on("data", (chunk: Buffer) => chunks.push(chunk));
    runner.once("error", fail);
    runner.once("close", () => {
      try {
        const answer = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { data?: { markdown?: string; images?: unknown[] }; files?: { path: string }[] };
        done({ markdown: answer.data?.markdown ?? "", images: answer.data?.images?.length ?? (answer.files ?? []).filter((file) => /\.(png|jpe?g|gif|bmp)$/i.test(file.path)).length });
      } catch (error) { fail(error); }
    });
    runner.stdin!.end(JSON.stringify({ schemaVersion: 1, mode: "read", input, options: { layoutTables: "visual" }, outputDir: join(work, "out") }));
  });
}

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-result-check")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const dataDir = mkdtempSync(join(tmpdir(), "wb-result-check-"));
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
const STAND_IN_LOG = join(dataDir, "fake-result.log");
let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
async function startGateway() {
  child = spawn(process.execPath, ["apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_RESULT_LOG: STAND_IN_LOG,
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
  say(`gateway pid ${running.pid} on ${new URL(ready.url).host}`);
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
const cards = () => api<CardsList>("/api/bots/cards");
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });
const standIn = () => (existsSync(STAND_IN_LOG) ? readFileSync(STAND_IN_LOG, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { seq: number; instruction: string; basisAsked: boolean }) : []);

let page = null as unknown as Page;
const shotNames: string[] = [];
const shot = async (name: string) => { if (!shots) return; await page.screenshot({ path: join(out, `${name}.png`) }); shotNames.push(name); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);

const TITLE = "HNMR 요청서 보내기";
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
/** Back to the project page through its tab (a document tab hides the side panel). */
async function backToNote() {
  const tab = page.getByRole("tab", { name: new RegExp(`^프로젝트, ${TITLE}`) }).first();
  if (await tab.count()) { await tab.click({ timeout: 10_000 }).catch(() => undefined); await shown(".pn-figures").waitFor({ timeout: 15_000 }).catch(() => undefined); }
  if (!(await page.locator(".pn-figures:visible").count())) await openNote();
}
let browser: import("playwright-core").Browser | null = null;

try {
  await startGateway();
  await prefs("light");
  const work = await api<{ id: string; cwd: string }>("/api/works", "POST", { title: TITLE, cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title: TITLE });
  const notePage = await api<ProjectPage>(`/api/projects/${work.id}`);
  await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${TITLE}\n\n목표: 업체에 HNMR 수정 요청서를 한글 파일로 보낸다.\n\n시험: 결과\n`, baseRevision: notePage.note.revision });
  const cwd = (await snapshot()).works.find((entry) => entry.id === work.id)!.cwd;

  // ── G. the job over the routes ──
  const started = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  const proposal = started.proposal.id;
  await wait(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === proposal), 120_000);
  const planView = await api<ProposalView>(`/api/bots/proposals/${proposal}`);
  check("G: the plan says the receiver's form, that Workbench makes it in the rule steps, and what to open for the criterion",
    (planView.plan ?? "").includes("받는 쪽의 꼴: HWPX(한글) — 3단계에서 Workbench가 바꿉니다(엔진 턴 없음).") && (planView.plan ?? "").includes("바꿀 꼴: DOCX(워드) — Workbench가") && (planView.plan ?? "").includes("열어 볼 것: `요청서.hwpx`"),
    (planView.plan ?? "").split("\n").filter((line) => /꼴|열어 볼 것/.test(line)).join(" / "));
  const plan = (await cards()).cards.find((card) => card.kind === "plan_approval" && card.subject.proposalId === proposal)!;
  await api(`/api/bots/cards/${encodeURIComponent(plan.id)}/decide`, "POST", { choiceId: "approve", revision: plan.revision });
  await wait(async () => Boolean((await snapshot()).runs?.some((run) => run.workId === work.id)));
  const runId = (await snapshot()).runs!.find((run) => run.workId === work.id)!.id;
  const view = () => api<RunView>(`/api/bots/runs/${runId}`);
  const resultsNow = () => api<RunResults>(`/api/bots/runs/${runId}/results`);
  say(`run ${runId.slice(0, 8)} started`);
  const ruled = await wait(async () => { const steps = (await view()).run.steps; return steps.length === 4 && ["verified", "needs_check", "skipped"].includes(steps[2]!.state) && ["verified", "needs_check", "skipped"].includes(steps[3]!.state); }, 6 * 60_000);
  const run = (await view()).run;
  check("G: the run is handed on (쓰임) and both rule steps ended without a member", ruled && run.use === "handed", run.steps.map((step) => `${step.seq}:${step.state}`).join(" "));
  const log1 = standIn();
  check("G: step 1's request asked the basis shape of 남에게 넘김; its hand-over's basis is on the step (확인 1 · 해석 1 · 아직 모름 1)",
    log1.some((entry) => entry.seq === 1 && entry.basisAsked) && JSON.stringify(run.steps[0]!.basis?.counts) === JSON.stringify({ record: 1, interpretation: 1, unknown: 1 }));
  const members = new Set(run.steps.map((step) => step.sessionId).filter((id): id is string => Boolean(id)));
  const ruleIds = run.steps.filter((step) => step.rule).map((step) => step.id);
  let leaked = 0;
  for (const id of members) leaked += (await items(id)).filter((item) => item.kind === "user" && ruleIds.some((stepId) => item.id.includes(stepId))).length;
  check("G (HC-18): no request of a rule step reached any engine — the stand-in's log has steps 1 and 2 only, no member conversation has a rule step's request",
    log1.every((entry) => entry.seq === 1 || entry.seq === 2) && log1.some((entry) => entry.seq === 2) && leaked === 0 && run.steps.filter((step) => step.rule).every((step) => step.commandId === null),
    `stand-in steps ${log1.map((entry) => entry.seq).join(",")} · leaked ${leaked}`);
  const hwpxStep = run.steps[2]!, docxStep = run.steps[3]!;
  check("G: HWPX made by the gateway — a document of the project, its revision, the source's revision named", hwpxStep.state === "verified" && hwpxStep.outputs[0]?.path === "요청서.hwpx" && Boolean(hwpxStep.outputs[0]?.artifactId) && hwpxStep.converted?.tool === "kordoc" && hwpxStep.converted.source.path === "요청서.md",
    `${hwpxStep.state} ${JSON.stringify(hwpxStep.converted?.source)} → ${JSON.stringify(hwpxStep.outputs[0])}`);
  const journal = (await view()).journal;
  const made = journal.find((entry) => entry.title === "3단계 · HWPX로 바꿈");
  check("G: the journal says Workbench made it with which tool from which file, and that no engine was asked", Boolean(made && made.who === "Workbench" && /kordoc [\d.]+를 써서 「요청서\.md」/.test(made.checked) && made.checked.includes("엔진에 요청하지 않았습니다")), made?.checked ?? "(none)");
  const docxLine = docxStep.state === "verified" ? `made ${docxStep.outputs[0]?.path}` : `needs_check: ${docxStep.problem}`;
  check("G: DOCX — made by the bundled IeumOffice command line, or (without it) needs checking with the tool's own words, never done", docxStep.state === "verified" ? docxStep.outputs[0]?.path === "요청서.docx" && docxStep.converted?.tool === "ieumoffice" : docxStep.state === "needs_check" && Boolean(docxStep.problem?.includes("이음오피스")), docxLine);
  const read = await readBack(join(cwd, "요청서.hwpx"));
  check("G: the HWPX reads back with the product's reader: headings, the table, Korean, the picture", ["HNMR 수정 요청서", "요청 배경", "298 K", "CDCl₃", "한글 문장과 숫자 3.5 mm"].every((part) => read.markdown.includes(part)) && /\|\s*온도\s*\|\s*298 K\s*\|/.test(read.markdown) && read.images === 1, `${read.markdown.length} chars, ${read.images} picture(s)`);
  writeFileSync(join(out, "hwpx-read-back.md"), read.markdown);
  let facts = await resultsNow();
  const hwpx = facts.results.find((entry) => entry.name === "요청서.hwpx")!;
  check("G: results — the HWPX's four facts: not a member's claim (Workbench made it) / file checked / the review saw the Markdown / not opened yet",
    hwpx.facts.map((fact) => `${fact.kind}:${fact.state}`).join(" ") === "claimed:none file:yes review:none opened:no" && hwpx.facts[2]!.line.includes("원본 Markdown") && hwpx.final && Boolean(hwpx.handOver),
    hwpx.facts.map((fact) => `${RESULT_FACT_LABEL[fact.kind]}=${fact.line}`).join(" | "));

  // ── S. the screen ──
  const office = existsSync(resolve("apps/web/dist/office/hwp.html"));
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), work.id);
  await page.goto(`${ready!.url}/?token=${ready!.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
  await openNote();
  const block = `[data-results-run="${runId}"]`;
  const rowOf = (name: string) => `${block} [data-result="${name}"]`;
  await visible(rowOf("요청서.hwpx"), undefined, 60_000);
  const labels = await page.locator(`${rowOf("요청서.hwpx")} .result-facts dt`).allTextContents();
  const marks = await page.locator(`${rowOf("요청서.hwpx")} .result-mark`).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-mark-kind")));
  check("S: the run card shows each result with its four facts side by side — own labels, own marks", labels.join("/") === "팀원이 끝났다고 함/Workbench가 파일을 확인함/검토 단계가 봄/내가 열어 봄" && marks.join("/") === "claimed/file/review/opened", `${labels.join("/")} · ${marks.join("/")}`);
  const before = (await page.locator(`${rowOf("요청서.hwpx")} dd[data-fact="opened"]`).textContent()) ?? "";
  check("S (HC-05): no 「내가 봄」 / 「확인함」 button anywhere on the card; 내가 열어 봄 reads 「아직 없음」", before === "아직 없음" && (await page.locator(`${block} button`, { hasText: /내가 봄|확인함|확인했/ }).count()) === 0, before);
  check("S: the criterion says what to open — 「열어 볼 것: 요청서.hwpx」", await visible("[data-criterion-open]", "열어 볼 것: 요청서.hwpx"));
  check("S: the basis counts line of step 1's hand-over", await visible(`${block} [data-result-basis="1"]`, "1단계 「작성」 인계 문서의 근거: 확인 1 · 해석 1 · 아직 모름 1"));
  check("S: the hand-over card on the final HWPX: 「이 결과로 넘긴다」 with its judgement and four lines (only on final results)",
    await visible(`${rowOf("요청서.hwpx")} [data-handover]`, "이 결과를 내 이름으로 넘겨도 되는지") && (await page.locator(`${rowOf("요청서.hwpx")} [data-handover] dt`).allTextContents()).join("/") === "끝난 것/지금 멈춘 것/고르면/그만두면" && (await page.locator(`${rowOf("요청서.md")} [data-handover]`).count()) === 0);
  await shown(block).scrollIntoViewIfNeeded();
  await shot("01-결과-네-가지-사실");

  // Open the HWPX where it will be used: its own tab.
  await shown(`${rowOf("요청서.hwpx")} [data-result-open]`).click();
  const tabbed = await wait(async () => (await page.locator(`iframe.office-frame[title$="· 요청서.hwpx"]:visible`).count()) > 0 || (await page.locator(".document-view:visible").count()) > 0, 60_000);
  const recorded = await wait(async () => (await resultsNow()).results.find((entry) => entry.name === "요청서.hwpx")!.facts[3]!.state === "yes", 60_000);
  check("S: the file name opens the HWPX in its tab and the gateway records 「내가 열어 봄」 for that revision", tabbed && recorded);
  // The HWPX's tab as Workbench shows it (its page view first), then the DOCX's.
  await wait(async () => (await page.locator(".document-view:visible :is(svg, img, canvas, iframe)").count()) > 0, 60_000);
  await sleep(2500);
  await shot("02-HWPX-탭");
  if (docxStep.state === "verified") {
    await backToNote();
    await shown(`${rowOf("요청서.docx")} [data-result-open]`).click();
    await wait(async () => (await page.locator(".document-view:visible").count()) > 0 && (await page.getByRole("tab", { name: /요청서\.docx/ }).count()) > 0, 60_000);
    await wait(async () => (await page.locator(".document-view:visible :is(svg, img, canvas, iframe)").count()) > 0, 60_000);
    await sleep(4000);
    await shot("03-DOCX-탭");
  }
  say(`office bundle copied in: ${office}`);
  await backToNote();
  await wait(async () => ((await page.locator(`${rowOf("요청서.hwpx")} dd[data-fact="opened"]`).textContent()) ?? "").includes("PC 탭에서 엶"), 60_000);
  const after = (await page.locator(`${rowOf("요청서.hwpx")} dd[data-fact="opened"]`).textContent()) ?? "";
  facts = await resultsNow();
  check("S (HC-05): the card now reads 내가 열어 봄 「… 1판 · PC 탭에서 엶」 — a fact with a time, not 확인", /^\d\d-\d\d \d\d:\d\d · 1판 · PC 탭에서 엶$/.test(after) && !after.includes("확인"), after);
  // The tab's heartbeats did not record it again (once per revision): asked through a second view of the same revision.
  await api(`/api/artifacts/${hwpx.artifactId}/views`, "POST", { viewId: "view-rig", windowId: "window-rig", revision: 1 });
  check("S: opening the same revision again changes nothing (once per revision)", JSON.stringify((await resultsNow()).results.find((entry) => entry.name === "요청서.hwpx")!.facts[3]) === JSON.stringify(facts.results.find((entry) => entry.name === "요청서.hwpx")!.facts[3]));
  await shown(`${rowOf("요청서.hwpx")}`).scrollIntoViewIfNeeded();
  await shot("04-열어-본-뒤-사실");

  // The hand-over mark.
  await shown(`${rowOf("요청서.hwpx")} [data-handover]`).scrollIntoViewIfNeeded();
  await shot("05-이-결과로-넘긴다-카드");
  await shown(`${rowOf("요청서.hwpx")} [data-hand-over]`).click();
  const marked = await wait(async () => (await page.locator(`${rowOf("요청서.hwpx")} [data-handover][data-handover-marked="yes"]:visible`).count()) > 0, 30_000);
  const entry = (await view()).journal.find((item) => item.title === "결과 넘김 · 「요청서.hwpx」");
  check("S: 「이 결과로 넘긴다」 pressed → marked on the card, the journal says 「이 결과로 넘긴다(사람): 「요청서.hwpx」 1판 · PC에서 정함」", marked && entry?.decision === "이 결과로 넘긴다(사람): 「요청서.hwpx」 1판 · PC에서 정함" && (await page.locator(`${rowOf("요청서.hwpx")} button`, { hasText: HAND_OVER_LABEL }).count()) === 0, entry?.decision ?? "(none)");
  await shot("06-넘긴다고-표시한-뒤");

  // Without the bundled IeumOffice the DOCX step needs checking: the person skips it (the HWPX is what the receiver needs).
  if ((await view()).run.steps[3]!.state === "needs_check") await api(`/api/bots/runs/${runId}/steps/${docxStep.id}/skip`, "POST", {});
  // The criterion, ticked by the person: the run ends by rule.
  await shown(".team-criterion input[type=checkbox]").click();
  const ended = await wait(async () => (await view()).run.state === "done", 60_000);
  check("S: the criterion ticked after opening the file → the run ends by rule", ended, (await view()).run.state);
  if (shots) {
    await prefs("dark");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNote();
    await visible(rowOf("요청서.hwpx"));
    await shown(block).scrollIntoViewIfNeeded();
    await shot("11-어두운-결과-네-가지-사실");
    await prefs("light");
  }
  writeFileSync(join(out, "results.json"), JSON.stringify(await resultsNow(), null, 1));
  writeFileSync(join(out, "journal.json"), JSON.stringify((await view()).journal.map((item) => ({ who: item.who, title: item.title, checked: item.checked, decision: item.decision })), null, 1));
  writeFileSync(join(out, "stand-in-log.json"), JSON.stringify(standIn(), null, 1));
  writeFileSync(join(out, "shots.json"), JSON.stringify(shotNames));
  // The converted files, kept for the captures (opened and looked at by a person).
  for (const name of ["요청서.md", "요청서.hwpx", "요청서.docx"]) if (existsSync(join(cwd, name))) writeFileSync(join(out, name), readFileSync(join(cwd, name)));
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
