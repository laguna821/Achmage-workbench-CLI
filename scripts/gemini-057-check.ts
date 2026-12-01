/// <reference lib="dom" />
// 0.5.7 unit A — Gemini where Claude and Codex already are (ux/briefs/gemini-057-brief.md), end to end on the built
// UI and gateway with stand-ins only: scripts/fixtures/fake-agy.mjs plays Google's Antigravity CLI (never the real
// one, no Google endpoint, nobody signed in), the repository's stand-in Claude / Codex (with the remote's rules of
// fake-remote.mjs), a stand-in keyring, a stand-in Telegram Bot API on 127.0.0.1, a fixture vault. Steps:
//   1. 설정 › AI 엔진 › Gemini: the notice of Google's terms of 2026-12-01 and the switch (on)
//   2. A schedule fires into a Gemini conversation and it answers; the request says "예약이 보냄"
//   3. A Claude conversation hands work to the Gemini conversation (보내기) and gets the answer card
//   4. The messenger's remote starts a Gemini conversation ("제미나이로"), and the answer comes back to the chat
//   5. 전체 접근 with a vault attached: a command and an edit outside the vault run without a card; an edit into
//      the vault (through a link in the project) is declined with the line, the note untouched (AC-12, AC-13)
//   6. The switch off: a schedule and the automation API are refused with 0.5.6's line; on again: taken
//   7. The Markdown export: the scheduled and the handed-over request are not "나" (AC-20)
//   and what agy saw: only allowed arguments, the honest client name.
// Usage (through ux/run-isolated.sh, after the web and host builds): node scripts/gemini-057-check.ts <outDir>
import { gatewayLaunch } from "./fixtures/launch-gateway.ts";
import { makePkmVault } from "./fixtures/pkm-vault.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, type Browser, type Page } from "playwright-core";
import type { ChannelsState, Handoff, Session, Snapshot, TranscriptItem, Work } from "@workbench/contracts";
import { FAKE_TOKEN, FakeTelegram } from "../apps/host/src/channels/fake-telegram.ts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-gemini-057")); mkdirSync(out, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), "workbench-gemini-057-"));
const dataDir = join(temp, "data"), worksDir = join(temp, "works"), agyLog = join(temp, "agy.log");
for (const dir of [dataDir, worksDir]) mkdirSync(dir, { recursive: true });
const vault = makePkmVault(mkdtempSync(join(tmpdir(), "workbench-gemini-057-vault-")));
const vaultNote = join(vault, "01. Inbox", "짧은 메모.md");
const vaultBefore = readFileSync(vaultNote, "utf8");

const results: { step: string; ok: boolean; detail: string }[] = [];
const check = (step: string, ok: boolean, detail = "") => { results.push({ step, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${step}${detail ? ` — ${detail}` : ""}`); };
const wait = async (what: () => boolean | Promise<boolean>, ms = 30_000) => {
  const start = Date.now();
  for (;;) {
    let ok = false;
    try { ok = await what(); } catch { ok = false; }
    if (ok) return true;
    if (Date.now() - start > ms) return false;
    await new Promise((done) => setTimeout(done, 150));
  }
};
const agy = () => (existsSync(agyLog) ? readFileSync(agyLog, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { event: string; method?: string; argv?: string[]; params?: Record<string, unknown>; text?: string }) : []);

const telegram = new FakeTelegram();
await telegram.start();
const started = gatewayLaunch(process.env.GEMINI_HOST_ENTRY ?? "apps/host/dist/host.mjs", resolve("scripts/fixtures/fake-secret.mjs"));
process.on("exit", started.cleanup);
const child: ChildProcess = spawn(started.command, started.args, {
  env: {
    ...process.env,
    WORKBENCH_DATA_DIR: dataDir, WORKBENCH_WEB_DIR: process.env.GEMINI_WEB_DIR ?? "apps/web/dist", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_VAULT_SUGGEST: "",
    WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
    WORKBENCH_AGY_BIN: resolve("scripts/fixtures/fake-agy.mjs"), FAKE_AGY_LOG: agyLog, FAKE_AGY_STATE: join(temp, "agy-state"),
    WORKBENCH_PTY_BIN: resolve("scripts/fixtures/fake-pty-worker.mjs"), WORKBENCH_TELEGRAM_API: telegram.url,
    WORKBENCH_SCHEDULE_TICK_MS: "1000", FAKE_ENGINE_STATE: join(temp, "fake-engine-state"),
    FAKE_SECRET_OFF: join(dataDir, "keyring-off"), ...started.env,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
child.stderr!.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-20_000); });
const ready = await new Promise<{ url: string; token: string }>((done, reject) => {
  child.once("exit", (code) => reject(new Error(`gateway exited before readiness (${code}): ${stderr.slice(-2000)}`)));
  createInterface({ input: child.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) done(JSON.parse(line.slice(16))); });
});
console.log(`gateway pid ${child.pid}`);
const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${ready.url}${path}`, { method, headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, json: (text ? JSON.parse(text) : null) as unknown };
};
const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const { status, json } = await call(method, path, body);
  if (status >= 400) throw new Error(`${method} ${path}: ${status} ${JSON.stringify(json).slice(0, 300)}`);
  return json as T;
};
const snapshot = () => api<Snapshot>("GET", "/api/snapshot");
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>("GET", `/api/sessions/${id}/items`)).items;
const users = async (id: string) => (await items(id)).filter((item): item is Extract<TranscriptItem, { kind: "user" }> => item.kind === "user");
const answered = async (id: string, count = 1) => (await items(id)).filter((item) => item.kind === "turnEnd").length >= count;
const idle = async (id: string) => (await snapshot()).sessions.find((entry) => entry.id === id)?.status === "idle";
const newSession = async (workId: string, body: Record<string, unknown>) => api<Session>("POST", `/api/works/${workId}/sessions`, body);

let browser: Browser | null = null;
const errors: string[] = [];
const shot = async (page: Page, name: string) => { await page.waitForTimeout(400); await page.screenshot({ path: join(out, `${name}.png`) }); };
const PERSON_ONLY = "Gemini는 사람이 직접 보내는 요청에만 씁니다. 예약, 자동화, 다른 대화가 넘기는 일에는 쓰지 않습니다.";

try {
  const work = await api<Work>("POST", "/api/works", { title: "제미나이 시험", titleSource: "user", cwd: join(worksDir, "gemini-057") });
  mkdirSync(work.cwd, { recursive: true });
  writeFileSync(join(work.cwd, "README.md"), "# 제미나이 시험\n");
  writeFileSync(join(work.cwd, "notes.md"), "# 메모\n");
  // A link inside the project that leads into the vault (the vault check follows links).
  symlinkSync(join(vault, "01. Inbox"), join(work.cwd, "inbox-link"));
  await api("PUT", "/api/prefs", { prefs: { onboarding: "done", startScreen: "last", theme: "light", sidebar: true } });
  await api("POST", "/api/providers/gemini/settings", { googleOptIn: true });

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  const home = async () => { await page.goto(`${ready.url}/?token=${ready.token}`); await page.waitForSelector(".sidebar, .start-view", { timeout: 30_000 }); };
  const openSession = async (session: Session) => {
    await home();
    const row = page.locator(`.sidebar [data-row-id="${session.id}"]`);
    if (!(await row.count())) await page.locator(`.sidebar [data-row-id="${work.id}"]`).first().click().catch(() => undefined);
    await row.first().click({ timeout: 20_000 }).catch(async () => { await page.locator(".sidebar .side-row", { hasText: session.purpose }).first().click(); });
    await page.locator(".work-view .transcript:visible").first().waitFor({ timeout: 20_000 });
  };

  // ── 1. the card: notice and switch ─────────────────────────────────────────────────────────
  await home();
  await page.locator('[data-rail="settings"]').first().click();
  await page.locator(".settings-nav [data-section=engines]").click();
  const card = page.locator('.setup-engine[data-provider="gemini"]');
  await card.waitFor({ timeout: 30_000 });
  const cardText = async () => (await card.innerText().catch(() => "")) ?? "";
  check("1 the notice of Google's terms (permitted, also for schedules and hand-overs; what Workbench never does; suspension)", await wait(async () => {
    const text = await cardText();
    return ["약관(6조)은 이렇게 쓰는 것을 허용", "예약 작업이나 다른 AI가 넘겨준 일", "토큰을 읽지 않고", "한 계정을 여러 사람이", "이의 제기 가능", "Google 계정 전체에는 영향이 없습니다", "Google이 보증하는 연동은 아닙니다"].every((part) => text.includes(part));
  }, 20_000), (await cardText()).slice(0, 300));
  check("1 the old risk warning is gone", !(await cardText()).includes("아직 바뀌지 않았습니다"));
  const toggle = card.getByRole("switch", { name: "예약 · 자동 실행 · 다른 대화가 넘기는 일에도 쓰기" });
  check("1 the switch is there and on, with its sentence", (await toggle.isChecked()) && (await cardText()).includes("끄면 사람이 직접 보내는 요청에만 쓰고"));
  await toggle.scrollIntoViewIfNeeded();
  await shot(page, "1440-light-01-settings-notice-switch");
  await page.locator(".settings-close").first().click();

  // ── 2. a schedule fires into a Gemini conversation ───────────────────────────────────────────
  const gemini = await newSession(work.id, { provider: "gemini", purpose: "제미나이 정리", access: "auto" });
  const schedule = await call("POST", "/api/schedules", { sessionId: gemini.id, text: "오늘 할 일 정리해 줘", when: { kind: "once", at: Date.now() + 1500 } });
  check("2 a schedule on a Gemini conversation is taken", schedule.status === 201, `${schedule.status} ${JSON.stringify(schedule.json).slice(0, 200)}`);
  check("2 it fires and Gemini answers", await wait(async () => (await answered(gemini.id)) && (await items(gemini.id)).some((item) => item.kind === "assistant" && item.text.includes("Gemini 대역 답입니다")), 60_000));
  const fired = (await users(gemini.id)).at(-1);
  check("2 the request is the schedule's (actor schedule, 예약)", fired?.actor?.kind === "schedule" && fired.scheduled === true, JSON.stringify(fired?.actor));
  await openSession(gemini);
  check("2 the conversation shows 예약이 보냄 above it", await wait(async () => (await page.locator(".request-sender").allInnerTexts()).includes("예약이 보냄"), 10_000));
  await shot(page, "1440-light-02-scheduled-request");

  // ── 3. a Claude conversation hands work to the Gemini conversation ───────────────────────────
  const claude = await newSession(work.id, { provider: "claude", purpose: "클로드 검토", access: "full" });
  await wait(() => idle(gemini.id), 20_000);
  await api("POST", "/api/handoffs", { requestId: "hand-057-1", sourceSessionId: claude.id, targetSessionId: gemini.id, text: "이 프로젝트 메모를 세 줄로 요약해 줘" });
  check("3 the hand-over reaches Gemini and its answer comes back (handoff answered)", await wait(async () => (await snapshot()).handoffs.find((entry: Handoff) => entry.id === "hand-057-1")?.status === "answered", 60_000),
    JSON.stringify((await snapshot()).handoffs.find((entry: Handoff) => entry.id === "hand-057-1")).slice(0, 300));
  const handed = (await users(gemini.id)).at(-1);
  check("3 the handed-over request is a relay from the Claude conversation, depth 1", handed?.actor?.kind === "relay" && handed.actor.fromSessionId === claude.id && handed.chain?.depth === 1, JSON.stringify({ actor: handed?.actor, chain: handed?.chain }));
  await openSession(claude);
  check("3 the Claude conversation shows the answer card", await wait(async () => (await page.locator(".handoff-card.status-answered:visible").count()) > 0, 15_000));
  await shot(page, "1440-light-03-handoff-answer-card");

  // ── 4. the messenger's remote starts a Gemini conversation ───────────────────────────────────
  await api("POST", "/api/channels/telegram/bots", { token: FAKE_TOKEN });
  const link = await api<{ link: string }>("POST", `/api/channels/telegram/bots/${telegram.botId}/pairing`, {});
  telegram.message(`/start ${new URL(link.link).searchParams.get("start")}`);
  await wait(async () => Boolean((await api<ChannelsState>("GET", "/api/channels")).bots[0]?.pairing.request));
  const request = (await api<ChannelsState>("GET", "/api/channels")).bots[0]!.pairing.request!;
  await api("POST", `/api/channels/telegram/bots/${telegram.botId}/pairing/${request.id}`, { approve: true });
  check("4 telegram paired", await wait(() => telegram.texts().some((text) => text.startsWith("연결되었습니다"))));
  const beforeRemote = new Set((await snapshot()).sessions.map((entry) => entry.id));
  const sentBefore = telegram.texts().length;
  // The project's title as it stands now (an automatic title follows the first request).
  const title = (await snapshot()).works.find((entry) => entry.id === work.id)!.title;
  telegram.message(`${title} 프로젝트에서 제미나이로 서론 정리해 줘`);
  check("4 the remote opened a new Gemini conversation in the project", await wait(async () => (await snapshot()).sessions.some((entry) => !beforeRemote.has(entry.id) && entry.workId === work.id && entry.provider === "gemini"), 60_000),
    telegram.texts().slice(sentBefore).join(" | ").slice(0, 300));
  const remoteMade = (await snapshot()).sessions.find((entry) => !beforeRemote.has(entry.id) && entry.workId === work.id && entry.provider === "gemini");
  const remoteAsked = remoteMade ? (await users(remoteMade.id)).at(-1) : undefined;
  check("4 its request is a relay from the remote conversation", remoteAsked?.actor?.kind === "relay" && Boolean(remoteAsked.origin), JSON.stringify(remoteAsked?.actor));
  check("4 the Gemini answer came back to the chat", await wait(() => telegram.texts().slice(sentBefore).some((text) => text.includes("Gemini 대역 답입니다")), 60_000), telegram.texts().slice(sentBefore).join(" | ").slice(0, 400));

  // ── 5. 전체 접근 with a vault attached ───────────────────────────────────────────────────────
  await api("PUT", "/api/pkm/vault", { path: vault });
  const logBeforeVault = agy().length;
  const full = await newSession(work.id, { provider: "gemini", purpose: "제미나이 전체 접근", access: "full" });
  await api("POST", `/api/sessions/${full.id}/messages`, { requestId: "full-1", text: "명령 실행하고 파일: notes.md 고쳐" });
  check("5 under 전체 접근 a command and an edit outside the vault ran without a card", await wait(async () => (await answered(full.id)), 60_000) && await (async () => {
    const list = await items(full.id);
    return !list.some((item) => item.kind === "approval") && list.some((item) => item.kind === "tool" && item.tool === "command" && item.status === "completed") && list.some((item) => item.kind === "tool" && item.tool === "fileChange" && item.status === "completed");
  })(), JSON.stringify((await items(full.id)).filter((item) => item.kind !== "assistant").map((item) => item.kind === "tool" ? `${item.tool}:${item.status}` : item.kind)));
  check("5 the edit outside the vault landed", readFileSync(join(work.cwd, "notes.md"), "utf8").includes("Gemini 대역"));
  await api("POST", `/api/sessions/${full.id}/messages`, { requestId: "full-2", text: "파일: inbox-link/짧은 메모.md 고쳐" });
  check("5 an edit into the vault (through a link) is declined with the line, no card", await wait(async () => (await answered(full.id, 2)), 60_000) && await (async () => {
    const list = await items(full.id);
    return !list.some((item) => item.kind === "approval") && list.some((item) => item.kind === "notice" && item.text === "볼트 안의 파일은 바꾸지 않도록 거절했습니다.");
  })());
  check("5 the vault note is untouched", readFileSync(vaultNote, "utf8") === vaultBefore);
  const modes = agy().slice(logBeforeVault).filter((entry) => entry.method === "session/set_config_option" && entry.params?.configId === "mode").map((entry) => String(entry.params?.value));
  check("5 with a vault attached agy never ran in accept-edits or auto", !modes.includes("accept-edits") && !modes.includes("auto"), modes.join(","));
  await openSession(full);
  await shot(page, "1440-light-04-full-access-vault");
  if (!(await page.locator(".work-view .composer-tools[open]:visible").count())) await page.locator(".work-view .composer-tools:visible > summary").last().click().catch(() => undefined);
  await page.locator(".work-view .access-select:visible").first().click();
  check("5 the access picker shows 전체 접근 for Gemini, chosen", await wait(async () => (await page.locator(".access-menu .access-full").count()) === 1 && (await page.locator('.access-menu .access-full[aria-checked="true"]').count()) === 1, 5_000));
  await shot(page, "1440-light-05-access-picker-full");
  await page.keyboard.press("Escape");

  // ── 6. the switch off: 0.5.6's refusals; on again ────────────────────────────────────────────
  await home();
  await page.locator('[data-rail="settings"]').first().click();
  await page.locator(".settings-nav [data-section=engines]").click();
  await card.waitFor({ timeout: 20_000 });
  await toggle.click();
  check("6 the switch turns off", await wait(async () => !(await toggle.isChecked()), 10_000));
  await toggle.scrollIntoViewIfNeeded();
  await shot(page, "1440-light-06-settings-switch-off");
  await page.locator(".settings-close").first().click();
  await wait(() => idle(gemini.id), 20_000);
  const offSchedule = await call("POST", "/api/schedules", { sessionId: gemini.id, text: "매일 정리", when: { kind: "daily", time: "09:00" } });
  check("6 switch off: a schedule is refused with 0.5.6's line", offSchedule.status === 409 && JSON.stringify(offSchedule.json).includes(PERSON_ONLY), `${offSchedule.status}`);
  const offAuto = await call("POST", "/api/automation/submit", { commandId: "gemini-057-off", hostId: gemini.hostId, workspaceId: gemini.workspaceId, sessionId: gemini.id, text: "자동 요청" });
  check("6 switch off: the automation API is refused with 0.5.6's line", offAuto.status === 409 && JSON.stringify(offAuto.json).includes(PERSON_ONLY), `${offAuto.status}`);
  await api("POST", "/api/providers/gemini/settings", { unattended: true });
  const onAuto = await call("POST", "/api/automation/submit", { commandId: "gemini-057-on", hostId: gemini.hostId, workspaceId: gemini.workspaceId, sessionId: gemini.id, text: "자동 요청" });
  check("6 switch on again: the automation API is taken", onAuto.status === 202 && (onAuto.json as { status?: string }).status !== "rejected", `${onAuto.status} ${JSON.stringify(onAuto.json).slice(0, 160)}`);
  await wait(() => idle(gemini.id), 30_000);

  // ── 7. the Markdown export ─────────────────────────────────────────────────────────────────
  const exported = await api<{ markdown: string }>("POST", `/api/sessions/${gemini.id}/export`, { target: "text" });
  const speakerOf = (request: string) => exported.markdown.split(`. ${request}`)[1]?.split("\n").find((line) => line.startsWith("**")) ?? "";
  check("7 the scheduled request's sender is 예약, not 나", speakerOf("오늘 할 일 정리해 줘").startsWith("**예약**"), speakerOf("오늘 할 일 정리해 줘"));
  check("7 the handed-over request names where it came from, not 나", speakerOf("이 프로젝트 메모를 세 줄로 요약해 줘").includes("에서 온 요청"), speakerOf("이 프로젝트 메모를 세 줄로 요약해 줘"));
  check("7 the automation request's sender is 자동 실행", speakerOf("자동 요청").startsWith("**자동 실행**"), speakerOf("자동 요청"));
  writeFileSync(join(out, "export-gemini.md"), exported.markdown);

  // Dark, once: the scheduled conversation.
  await context.close();
  await api("PUT", "/api/prefs", { prefs: { onboarding: "done", startScreen: "last", theme: "dark", sidebar: true } });
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  const darkPage = await dark.newPage();
  darkPage.on("pageerror", (error) => errors.push(`dark: ${error.message}`));
  await darkPage.goto(`${ready.url}/?token=${ready.token}`);
  await darkPage.locator(`.sidebar [data-row-id="${gemini.id}"]`).first().click({ timeout: 20_000 }).catch(() => undefined);
  await darkPage.locator(".work-view .transcript").first().waitFor({ timeout: 20_000 }).catch(() => undefined);
  await shot(darkPage, "1440-dark-02-scheduled-request");
  await dark.close();

  // ── what agy saw ───────────────────────────────────────────────────────────────────────────
  const starts = agy().filter((entry) => entry.event === "start");
  const allowed = new Set(["acp", "--disable-telemetry", "--login"]);
  check("agy was started only with allowed arguments (no -p, no skip-permissions)", starts.length > 0 && starts.every((entry) => (entry.argv ?? []).every((arg) => allowed.has(arg))), [...new Set(starts.map((entry) => (entry.argv ?? []).join(" ")))].join(" / "));
  check("Workbench named itself achmage-workbench", agy().filter((entry) => entry.method === "initialize").every((entry) => (entry.params?.clientInfo as { name?: string } | undefined)?.name === "achmage-workbench"));
  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (error) {
  for (const [index, open] of (browser?.contexts().flatMap((entry) => entry.pages()) ?? []).entries()) await open.screenshot({ path: join(out, `failure-${index}.png`) }).catch(() => undefined);
  check("rig ran to the end", false, error instanceof Error ? `${error.message}\n${error.stack ?? ""}`.slice(0, 1500) : String(error));
} finally {
  await browser?.close().catch(() => undefined);
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
  child.kill("SIGTERM");
  await new Promise((done) => { child.once("exit", done); setTimeout(done, 5_000); });
  await telegram.stop().catch(() => undefined);
  const failed = results.filter((entry) => !entry.ok).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  if (failed) { console.log(stderr.slice(-3000)); process.exit(1); }
}
