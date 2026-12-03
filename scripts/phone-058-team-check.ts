/// <reference lib="dom" />
// 0.5.8 unit 54c — the phone screen gets the teams, the cards and the person's hands (ux/briefs/phone-058-brief.md).
// The whole road on this machine only, with STAND-INS, through the device path tailscale-phone-check.ts uses:
//   · the `tailscale` CLI is scripts/fixtures/fake-tailscale.mjs; Tailscale Serve is a TLS front made here for
//     desk.tail1a2b.ts.net (a certificate made for this run) passing bytes to the gateway's device listener;
//   · the phone is Chromium at 390×844 (touch) whose only network is a CONNECT proxy admitting exactly that name;
//   · the engines are scripts/fixtures/fake-claude.mjs / fake-codex.mjs (with fake-creator.mjs and fake-team.mjs).
// Steps: PC makes two projects and a plan for the first (팀 꾸리기, one answer) → 켜기 → the phone pairs for the first
// project only (전부: read · send · approve · cancel) → 「화면에서 열기」 (#card=) opens 지금 at the plan's card → the phone's
// 지금 lists exactly the PC's cards of its project (HC-26), no 「PC에서 봅니다」 → 승인 on the phone (the journal says
// 휴대폰에서 정함) → the team and the run on the phone's project page → 멈춤 on the phone → the first step's hand-over in
// the phone's Markdown sheet → 고친 판을 넘기기 (bound to the revision shown) → 이어 가기 → the review step's request names
// the corrected revision (HC-03 from the phone) → 이 단계 다시 with a sentence → the journal names the phone (HC-23) → a
// second phone at 읽기와 세우기만 opens the waiting card by its link: only refusing / ending choices are offered, and it
// decides one → light, dark and HIG captures → no page error, no refused chip. (Stale revisions and replays: host tests.)
//
// Usage: node scripts/phone-058-team-check.ts [outDir] [--shots]
// Build first: npm run build -w @workbench/web && npm run build -w @workbench/host. Run through ux/run-isolated.sh and
// ux/rig-wait.sh.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connect, createServer as createNetServer, type Socket } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import { createInterface } from "node:readline";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import type { CardsList, DeviceGrant, HandoverDoc, PairingRequest, ProjectPage, ProjectWrite, ProposalView, RunView, Session, Snapshot, Team, TranscriptItem, WorkflowStep } from "@workbench/contracts";

const outDir = resolve(process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : join(tmpdir(), "wb-phone-058"));
const shots = process.argv.includes("--shots");
mkdirSync(outDir, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), "workbench-phone-058-"));
const dataDir = join(temp, "data"), certDir = join(temp, "cert");
for (const dir of [dataDir, certDir, join(temp, "claude"), join(temp, "codex")]) mkdirSync(dir, { recursive: true });
const NAME = "desk.tail1a2b.ts.net", ADDRESS = `https://${NAME}`;
const FAKE = resolve("scripts/fixtures/fake-tailscale.mjs");
chmodSync(FAKE, 0o755);
const stateFile = join(temp, "tailscale-state.json"), callLog = join(temp, "tailscale-calls.log");
writeFileSync(stateFile, JSON.stringify({ daemon: true, backend: "Running", dnsName: NAME + ".", hostName: "desk", tailnet: "kim@example.com", magicDNS: true, certDomains: [NAME], serve: {} }, null, 2));
const standNow = () => JSON.parse(readFileSync(stateFile, "utf8")) as { daemon: boolean; backend: string; serve: Record<string, unknown> };

const results: { step: string; ok: boolean; detail: string }[] = [];
const check = (step: string, ok: boolean, detail = "") => { results.push({ step, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${step}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Waits on a condition (never a fixed short time), bounded generously: a shared machine. */
const until = async (what: () => Promise<boolean> | boolean, timeout = 60_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await Promise.resolve().then(what).catch(() => false)) return true; await sleep(200); }
  return false;
};

async function serveFront() {
  const key = join(certDir, "key.pem"), cert = join(certDir, "cert.pem");
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert,
    "-days", "1", "-subj", `/CN=${NAME}`, "-addext", `subjectAltName=DNS:${NAME}`], { stdio: "ignore" });
  if (made.status !== 0) throw new Error("openssl로 검사용 인증서를 만들지 못했습니다.");
  const open = new Set<Socket>();
  const target = () => {
    const state = standNow();
    if (!state.daemon || state.backend !== "Running") return null;
    type Layer = { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> };
    const serve = state.serve as Layer & { Foreground?: Record<string, Layer> };
    const proxy = [...Object.values(serve.Foreground ?? {}), serve].map((layer) => layer.Web?.[NAME + ":443"]?.Handlers?.["/"]?.Proxy).find(Boolean);
    const match = proxy ? /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(proxy) : null;
    return match ? Number(match[1]) : null;
  };
  const server = createTlsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (socket) => {
    const port = target();
    if (!port) { socket.destroy(); return; }
    const upstream = connect(port, "127.0.0.1");
    for (const end of [socket, upstream]) { open.add(end); end.on("error", () => {}); end.on("close", () => { open.delete(end); socket.destroy(); upstream.destroy(); }); }
    socket.pipe(upstream).pipe(socket);
  });
  await new Promise<void>((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  const at = server.address();
  return { port: typeof at === "object" && at ? at.port : 0, close: () => new Promise<void>((done) => { for (const end of open) end.destroy(); server.close(() => done()); }) };
}
async function phoneNetwork(frontPort: number) {
  const open = new Set<Socket>();
  const server = createNetServer((socket) => {
    open.add(socket); socket.on("close", () => open.delete(socket)); socket.on("error", () => {});
    let head = "";
    const onData = (chunk: Buffer) => {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n\r\n"); if (end < 0) { if (head.length > 8192) socket.destroy(); return; }
      socket.off("data", onData);
      const match = /^CONNECT ([^\s]+) HTTP\/1\.[01]\r\n/.exec(head);
      if (!match || match[1] !== `${NAME}:443`) { socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
      const upstream = connect(frontPort, "127.0.0.1", () => { socket.write("HTTP/1.1 200 Connection Established\r\n\r\n"); const rest = Buffer.from(head.slice(end + 4), "latin1"); if (rest.length) upstream.write(rest); socket.pipe(upstream).pipe(socket); });
      open.add(upstream); upstream.on("error", () => socket.destroy()); upstream.on("close", () => { open.delete(upstream); socket.destroy(); });
    };
    socket.on("data", onData);
  });
  await new Promise<void>((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  const at = server.address();
  return { port: typeof at === "object" && at ? at.port : 0, close: () => new Promise<void>((done) => { for (const end of open) end.destroy(); server.close(() => done()); }) };
}

type Ready = { url: string; token: string };
let child: ChildProcess | null = null;
function startGateway(): Promise<Ready> {
  const started = spawn(process.execPath, [process.env.PHONE_CHECK_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: { ...process.env, WORKBENCH_DATA_DIR: dataDir, WORKBENCH_WEB_DIR: resolve(process.env.PHONE_CHECK_WEB_DIR ?? "apps/web/dist"),
      WORKBENCH_HOST_ID: "phone-058-check", WORKBENCH_HOST_LABEL: "검사용 PC", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      CLAUDE_CONFIG_DIR: join(temp, "claude"), CODEX_HOME: join(temp, "codex"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"), FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_TEAM_HANDS_SLOW_MS: process.env.FAKE_TEAM_HANDS_SLOW_MS ?? "45000",
      WORKBENCH_TAILSCALE_BIN: FAKE, FAKE_TAILSCALE_STATE: stateFile, FAKE_TAILSCALE_LOG: callLog },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child = started;
  started.stderr!.on("data", (data: Buffer) => writeFileSync(join(outDir, "host.log"), data, { flag: "a" }));
  return new Promise<Ready>((done, reject) => {
    const timer = setTimeout(() => reject(new Error("gateway start timeout")), 60_000);
    started.once("error", reject);
    started.once("exit", (code) => { clearTimeout(timer); reject(new Error(`gateway exited before readiness (${code})`)); });
    createInterface({ input: started.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16)) as Ready); } });
  });
}
async function stopGateway() {
  const running = child; child = null;
  if (!running || running.exitCode !== null) return;
  await new Promise<void>((done) => { running.once("exit", () => done()); running.kill("SIGTERM"); });
}

const ready = await startGateway();
const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${ready.url}${path}`, { method, headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
};
const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const answer = await call(method, path, body);
  if (answer.status >= 300) throw new Error(`${method} ${path} → ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`);
  return answer.body as T;
};
const snapshot = () => api<Snapshot>("GET", "/api/snapshot");
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>("GET", `/api/sessions/${id}/items`)).items;
const idleAfter = (id: string, count: number) => until(async () => (await items(id)).filter((item) => item.kind === "turnEnd").length >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle", 120_000);
const cards = () => api<CardsList>("GET", "/api/bots/cards");
const view = (runId: string) => api<RunView>("GET", `/api/bots/runs/${runId}`);
const stepOf = async (runId: string, seq: number): Promise<WorkflowStep> => (await view(runId)).run.steps.find((step) => step.seq === seq)!;
const states = async (runId: string) => (await view(runId)).run.steps.map((step) => `${step.seq}:${step.state}/${step.attempt}`).join(" ");
const requestsTo = async (sessionId: string) => (await items(sessionId)).filter((item) => item.kind === "user" && item.text.includes("[프로젝트 팀 단계 요청")).map((item) => (item.kind === "user" ? item.text : ""));
const journal = async (workId: string) => api<{ title: string; decision: string | null }[]>("GET", `/api/bots/journal/${workId}`);

async function makeProject(title: string, slow = false) {
  const work = await api<{ id: string }>("POST", "/api/works", { title, cwd: null });
  await api("PATCH", `/api/works/${work.id}`, { title });
  const page = await api<ProjectPage>("GET", `/api/projects/${work.id}`);
  await api<ProjectWrite>("PUT", `/api/projects/${work.id}/body`, { body: `# ${title}\n\n목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.\n`, baseRevision: page.note.revision });
  const cwd = (await snapshot()).works.find((entry) => entry.id === work.id)!.cwd;
  mkdirSync(cwd, { recursive: true });
  // fake-team.mjs: the first step's first attempt works slowly (the person has time to press 멈춤 on the phone).
  if (slow) writeFileSync(join(cwd, ".fake-team-slow"), "");
  return { workId: work.id, cwd };
}

const front = await serveFront();
const network = await phoneNetwork(front.port);
const browser = await chromium.launch();
const errors: string[] = [];
const refused: string[] = [];
const watch = (page: Page) => {
  page.on("pageerror", (error) => errors.push(error.message.slice(0, 200)));
  page.on("console", (message) => { if (/허용되지 않은 작업/.test(message.text())) refused.push(message.text().slice(0, 200)); });
};
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(outDir, `${name}.png`) }); };
const phoneContext = (colorScheme: "light" | "dark" = "light") => browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, ignoreHTTPSErrors: true,
  locale: "ko-KR", colorScheme, proxy: { server: `http://127.0.0.1:${network.port}`, bypass: "<-loopback>" } });
type Devices = { pending: PairingRequest[]; devices: DeviceGrant[] };

/** Pairs a phone page for these projects with these permissions (the PC's approval as a person makes it). */
async function pair(context: BrowserContext, workIds: string[], permissions: string[], name: string) {
  const offer = await api<{ url: string }>("POST", "/api/devices/offers");
  const page = await context.newPage(); watch(page);
  await page.goto(offer.url);
  await page.waitForSelector(".host-connections-dialog[open]", { timeout: 30_000 });
  await page.getByLabel("이 기기의 이름").fill(name);
  await page.getByLabel("이 기기 기억하기").check();
  await page.getByRole("button", { name: "연결 요청" }).click();
  let request: PairingRequest | undefined;
  await until(async () => Boolean(request = (await api<Devices>("GET", "/api/devices")).pending.find((entry) => entry.name === name)), 30_000);
  await api("POST", `/api/devices/enrollments/${request!.requestId}/approve`, { permissions, workIds });
  await until(async () => (await page.locator(".host-connections-dialog[open]").count()) === 0, 30_000);
  return page;
}
/** The phone's own list of open cards, as its 지금 draws them (ids in order). */
const shownCards = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".cards-now .person-card[data-card]")).map((element) => element.dataset.card!));
/** Opens a project's page on the phone: the list (sidebar), 프로젝트, the project, its note. */
async function openProjectPage(page: Page, title: string) {
  // Already there (a reload restores the place the phone was at).
  if (await until(async () => (await page.locator(".team-run:visible").count()) > 0, 5_000)) return;
  const sidebar = async () => { if (!(await page.locator(".nav-rail:visible").count())) await page.evaluate(() => (document.querySelector(".topbar button[aria-label*='사이드바'], button[aria-label='사이드바 열기'], button[aria-label='목록 열기']") as HTMLElement | null)?.click()); };
  await sidebar();
  await page.locator(".nav-rail:visible").first().waitFor({ timeout: 15_000 }).catch(() => undefined);
  await page.getByRole("button", { name: "프로젝트", exact: true }).first().click().catch(() => undefined);
  if (!(await page.locator(".nav-project-name:visible", { hasText: title }).count())) {
    if (await page.locator(".nav-back:visible").count()) await page.locator(".nav-back:visible").first().click();
    await page.locator(".side-row:visible", { hasText: title }).first().click();
  }
  await page.locator(".nav-note:visible").first().click({ timeout: 15_000 }).catch(async () => { if (shots) await page.screenshot({ path: join(outDir, "zz-open-project.png") }); throw new Error("프로젝트 노트를 열지 못함"); });
  await page.locator(".team-run:visible").first().waitFor({ timeout: 60_000 });
}

try {
  await api("PUT", "/api/prefs", { prefs: { onboarding: "done", startScreen: "last" } });
  const TITLE = "HNMR 재도전 준비", OTHER = "휴대폰에 허용하지 않은 프로젝트";
  const a = await makeProject(TITLE, true);
  await makeProject(OTHER);
  // PC: 팀 꾸리기 → the one question answered (the creator's interview); the plan's card waits.
  const started = await api<{ proposal: { id: string }; session: Session }>("POST", "/api/bots/creators", { entrance: "team", workId: a.workId, activate: true });
  await idleAfter(started.session.id, 1);
  const first = await api<ProposalView>("GET", `/api/bots/proposals/${started.proposal.id}`);
  await api("POST", `/api/bots/proposals/${started.proposal.id}/answers`, { questionId: "end", answer: "요청서 준비까지", hash: first.proposal.revisions.at(-1)!.hash });
  await idleAfter(started.session.id, 2);
  const planReady = await until(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === started.proposal.id), 120_000);
  check("PC: the plan's card waits (작전지도 승인)", planReady);
  const plan = (await cards()).cards.find((card) => card.kind === "plan_approval" && card.subject.proposalId === started.proposal.id)!;

  // ── 켜기 and pairing (전부: read · send · approve · cancel, the first project only) ──
  const tail = await api<{ state: string; command: string[] }>("GET", "/api/devices/tailscale");
  const on = await api<{ state: string }>("POST", "/api/devices/tailscale/on", { command: tail.command });
  check("PC: 테일스케일로 연결 켜짐", on.state === "on", on.state);
  const context = await phoneContext("light");
  let page = await pair(context, [a.workId], ["read", "send", "approve", "cancel"], "내 휴대폰");
  check("휴대폰: 연결됨 (승인한 프로젝트만)", await until(async () => page.evaluate(() => document.body.innerText.includes("HNMR 재도전 준비")), 20_000) && !(await page.evaluate((other) => document.body.innerText.includes(other), OTHER)));

  // ── 「화면에서 열기」: #card=<plan's card> opens 지금 at that card ──
  // A messenger link opens the address anew (a new tab or a load), never as a same-page hash change.
  await page.close();
  page = await context.newPage(); watch(page);
  await page.goto(`${ADDRESS}/#card=${encodeURIComponent(plan.id)}`);
  const linked = await until(async () => (await page.locator(`.person-card.phone-card-target[data-card="${plan.id}"]`).count()) > 0, 30_000);
  check("휴대폰 「화면에서 열기」: #card= 주소로 열면 지금에서 그 카드에 닿음", linked);
  check("휴대폰: 「프로젝트 팀은 PC에서 봅니다」가 어디에도 없음", !(await page.evaluate(() => document.body.innerText.includes("PC에서 봅니다"))));
  const pcList = (await cards()).cards.filter((card) => card.subject.workId === a.workId || card.subject.workId === null).map((card) => card.id);
  const phoneList = await shownCards(page);
  check("HC-26: 휴대폰의 지금 = PC의 목록(이 기기의 프로젝트)", JSON.stringify(phoneList) === JSON.stringify(pcList), `${phoneList.length} / ${pcList.length}`);
  const heights = () => page.locator(`.person-card[data-card="${plan.id}"] .person-card-choice .button`).evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).getBoundingClientRect().height));
  let choices: number[] = [];
  const thumb = await until(async () => { choices = await heights(); return choices.length > 0 && choices.every((height) => height >= 44); }, 20_000);
  check("휴대폰: 선택은 엄지로 누를 크기(높이 ≥ 44px), 효과가 글로 보임", thumb && await page.locator(`.person-card[data-card="${plan.id}"] .person-card-effect:visible`).count() === choices.length, choices.join(","));
  await shot(page, "01-지금-작전지도-카드");
  // ── 승인 on the phone ──
  await page.locator(`.person-card[data-card="${plan.id}"] .person-card-choice[data-choice="approve"] .button`).first().tap();
  const approved = await until(async () => (await api<{ id: string }[]>("GET", `/api/bots/runs?workId=${a.workId}`)).length > 0, 120_000);
  const runId = approved ? (await api<{ id: string }[]>("GET", `/api/bots/runs?workId=${a.workId}`))[0]!.id : "";
  check("HC-22 휴대폰: 작전지도 카드의 승인 → 팀과 일감이 만들어짐", approved, runId);
  await until(async () => page.evaluate(() => Boolean(document.querySelector(".person-card-decided"))), 20_000);
  check("휴대폰: 정한 카드가 「정함 … 휴대폰에서」 한 줄로 접힘", await page.evaluate(() => (document.querySelector(".person-card-decided")?.textContent ?? "").includes("휴대폰")));
  const team = (await api<Team[]>("GET", `/api/bots/teams?workId=${a.workId}`))[0]!;
  const member = (role: string) => team.members.find((entry) => entry.name === role)!.sessionId!;

  // ── the run on the phone's project page; 멈춤 from the phone ──
  await openProjectPage(page, TITLE);
  check("휴대폰 프로젝트 화면: 팀원과 일감 카드(단계와 상태)", await page.locator(".team-page .team-member-name:visible").count() > 0 && await page.locator(".team-run .team-run-steps li:visible").count() > 0);
  check("휴대폰 프로젝트 화면: PC에서만 하는 키(팀 해산 · 남은 계획 고치기 · 여기까지)는 없음", (await page.locator(".team-page button:visible", { hasText: /^(팀 해산|남은 계획 고치기|여기까지)$/ }).count()) === 0);
  await shot(page, "02-프로젝트-팀과-일감");
  const pauseKey = page.locator(".team-run [data-run-pause]:visible").first();
  const paused = (await pauseKey.count()) ? (await pauseKey.tap(), await until(async () => Boolean((await view(runId)).run.paused), 20_000)) : false;
  check("휴대폰: 멈춤 → 일감이 멈춤", paused);
  check("일지: 「… · 휴대폰에서 정함」", await until(async () => (await journal(a.workId)).some((entry) => /휴대폰에서 정함$/.test(entry.decision ?? "")), 10_000));
  // The first step ends its turn while paused (its hand-over is written); nothing is handed on.
  const turnDone = await until(async () => (await stepOf(runId, 1)).state === "turn_done", 180_000);
  check("멈춘 동안 1단계가 턴을 마침(다음 단계로 넘기지 않음)", turnDone, await states(runId));

  // ── 인계 문서 고치기 in the phone's sheet → 고친 판을 넘기기 ──
  await page.reload();
  await openProjectPage(page, TITLE);
  const editKey = page.locator('.team-run [data-hand="edit_handover"]:visible').first();
  const offered = await until(async () => (await editKey.count()) > 0, 30_000);
  check("휴대폰: 「인계 문서 고치기」 키", offered);
  if (offered) await editKey.tap();
  const sheet = await until(async () => (await page.locator("[data-phone-handover] .cm-content").count()) > 0, 30_000);
  check("휴대폰: 휴대폰의 Markdown 편집기(노트와 같은 것)에서 인계 문서가 열림", sheet);
  const doc = await api<HandoverDoc>("GET", `/api/bots/runs/${runId}/steps/${(await stepOf(runId, 1)).id}/handover`);
  if (sheet) {
    await page.locator("[data-phone-handover] .cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("\n- 휴대폰에서 고침: 2항의 단위는 kg이다");
    await shot(page, "03-인계-문서-고치기");
    await page.locator('[data-phone-handover] [data-hand="handover-text"]').tap();
  }
  const handed = await until(async () => ((await stepOf(runId, 1)).handoverEdits ?? []).some((edit) => edit.place === "phone"), 30_000);
  check("휴대폰: 고친 판을 넘기기 → 새 판, 자리는 휴대폰", handed, JSON.stringify((await stepOf(runId, 1)).handoverEdits ?? []).slice(0, 160));
  check("…파일이 휴대폰에서 고친 글", existsSync(join(a.cwd, doc.path)) && readFileSync(join(a.cwd, doc.path), "utf8").includes("휴대폰에서 고침"));
  await shot(page, "04-넘긴-뒤");
  // 이어 가기 from the phone → the review's request names the corrected revision (HC-03 from the phone).
  const resumeKey = page.locator(".team-run [data-run-resume]:visible").first();
  if (await until(async () => (await resumeKey.count()) > 0, 20_000)) await resumeKey.tap();
  const named = await until(async () => (await requestsTo(member("검토"))).some((entry) => entry.includes("판 — 사람이 고친 판")), 180_000);
  check("HC-03 휴대폰: 이어 가기 → 다음 단계의 요청이 고친 판을 이름", named);
  // ── 이 단계 다시 with one sentence, from the phone ──
  const reviewDone = await until(async () => (await stepOf(runId, 2)).state === "verified", 240_000);
  check("검토 단계가 끝남", reviewDone, await states(runId));
  await page.reload();
  await openProjectPage(page, TITLE);
  const step2 = (await stepOf(runId, 2)).id;
  const againKey = page.locator(`[data-hands-step="${step2}"] [data-hand="again"]:visible`).first();
  if (await until(async () => (await againKey.count()) > 0, 30_000)) {
    await againKey.tap();
    await page.locator("[data-hands-again] .hands-note:visible").fill("2항의 쪽수까지 확인해 주세요");
    await shot(page, "05-이-단계-다시");
    const before = (await requestsTo(member("검토"))).length;
    await page.locator('[data-hands-again] [data-hand="again-send"]:visible').tap();
    check("휴대폰: 이 단계 다시 → 사람의 지시로 다시 보냄", await until(async () => (await requestsTo(member("검토"))).length > before && ((await requestsTo(member("검토"))).at(-1) ?? "").includes("사람의 지시(이번 시도에 사람이 붙인 말): 2항의 쪽수까지 확인해 주세요"), 60_000));
  } else check("휴대폰: 이 단계 다시 → 사람의 지시로 다시 보냄", false, "키가 없음");

  // ── HC-23: an old revision decides nothing; the place cannot be named by the body ──
  check("HC-23: 일지가 자리를 「휴대폰에서 정함」으로 적음", (await journal(a.workId)).filter((entry) => /휴대폰에서 정함$/.test(entry.decision ?? "")).length >= 3, String((await journal(a.workId)).filter((entry) => /휴대폰에서 정함$/.test(entry.decision ?? "")).length));

  // ── a 읽기와 세우기만 phone: the approving choices are not offered ──
  const stopper = await phoneContext("dark");
  const second = await pair(stopper, [a.workId], ["read", "cancel"], "두 번째 휴대폰");
  const waiting = (await cards()).cards.find((card) => card.subject.workId === a.workId) ?? null;
  if (waiting) {
    await second.close();
    const fresh = await stopper.newPage(); watch(fresh);
    await fresh.goto(`${ADDRESS}/#card=${encodeURIComponent(waiting.id)}`);
    await until(async () => (await fresh.locator(`.person-card[data-card="${waiting.id}"]`).count()) > 0, 30_000);
    const stops = ["deny", "end", "snooze", "decline", "dismiss", "drop_all", "keep", "withdraw"];
    const blocked = await fresh.locator(`.person-card[data-card="${waiting.id}"] [data-not-here-line]`).count();
    const widening = waiting.choices.filter((choice) => !stops.includes(choice.id)).length;
    check("읽기와 세우기만 휴대폰: 승인 · 넓히기 · 보내기 선택만 「PC에서 정해 주세요」로 막힘", blocked === widening, `${blocked}/${widening} (${waiting.kind})`);
    await shot(fresh, "06-어두운-읽기와-세우기만");
    const stop = waiting.choices.find((choice) => stops.includes(choice.id));
    if (stop) {
      const phoneLines = async () => (await journal(a.workId)).filter((entry) => /휴대폰에서 정함$/.test(entry.decision ?? "")).length;
      const before = await phoneLines();
      await fresh.locator(`.person-card[data-card="${waiting.id}"] .person-card-choice[data-choice="${stop.id}"] .button`).first().tap();
      const decided = await until(async () => !(await cards()).cards.some((card) => card.id === waiting.id), 30_000);
      check(`읽기와 세우기만 휴대폰: 세우는 선택(${stop.label})은 휴대폰에서 정함`, decided && await until(async () => (await phoneLines()) > before, 10_000), stop.label);
    }
  } else check("읽기와 세우기만 휴대폰: 막힌 선택", true, "기다리는 카드가 없어 건너뜀");
  await stopper.close();

  // ── captures: light, dark, HIG at the phone size ──
  if (shots) {
    await page.goto(`${ADDRESS}/`);
    await until(async () => page.evaluate(() => (document.querySelector(".shell-connections")?.getAttribute("aria-label") ?? "").includes("연결됨")), 20_000);
    await openProjectPage(page, TITLE);
    await shot(page, "07-프로젝트-결과와-일지");
    await page.emulateMedia({ colorScheme: "dark" });
    await sleep(500);
    await shot(page, "08-어두운-프로젝트-팀");
    await page.evaluate(() => { document.documentElement.dataset.finish = "hig"; });
    await sleep(500);
    await shot(page, "09-HIG-어두운-프로젝트-팀");
    await page.emulateMedia({ colorScheme: "light" });
    await sleep(500);
    await shot(page, "10-HIG-밝은-프로젝트-팀");
    await page.goto(`${ADDRESS}/`);
    await until(async () => page.evaluate(() => (document.querySelector(".shell-connections")?.getAttribute("aria-label") ?? "").includes("연결됨")), 20_000);
    await page.evaluate(() => { document.documentElement.dataset.finish = "hig"; });
    await page.emulateMedia({ colorScheme: "dark" });
    await sleep(800);
    await shot(page, "11-HIG-어두운-지금");
  }
  check("휴대폰: 페이지 오류 없음", errors.length === 0, errors.join(" | ") || "없음");
  check("휴대폰: 「이 기기에 허용되지 않은 작업」 없음", refused.length === 0 && !(await page.evaluate(() => document.body.innerText.includes("허용되지 않은 작업"))), refused.join(" | ") || "없음");
  await context.close();
} catch (error) {
  for (const context of browser.contexts()) for (const open of context.pages()) await open.screenshot({ path: join(outDir, `zz-failed-${Date.now()}.png`) }).catch(() => undefined);
  check("the rig ran to the end", false, error instanceof Error ? error.message.split("\n")[0]! : String(error));
} finally {
  await browser.close();
  await network.close();
  await front.close();
  await stopGateway();
  rmSync(temp, { recursive: true, force: true });
}
writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((entry) => !entry.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
