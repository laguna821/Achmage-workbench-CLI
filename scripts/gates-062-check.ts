/// <reference lib="dom" />
// 0.6.2 unit 062-gates, against a real gateway driving the stand-in engines (no model), for Codex and Claude alike:
// B1 — a conversation made with no browser value has the browser (the composer's 도구 shows 브라우저 on);
// E2 — an engine that asks workbench-desktop for an app window before one is chosen gets "waiting_for_window"
// (exit 0, not a failure), once per request, and the conversation shows the window-picker card; a pick never
// happens by itself (here the official agent-desktop is not installed, so a pick is refused plainly and the card
// stays open). Captures in Chromium: the 도구 sheet with 브라우저 on, and the card — light and dark, 클래식 and
// HIG; the card with an app list too, for which the page's two reads of the (absent) official tool are answered
// in the page for that picture only.
// Usage: node scripts/gates-062-check.ts [outDir]   (HOST_ENTRY=apps/host/dist/host.mjs after building web and host)

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, type Page } from "playwright-core";
import type { Provider, Session, TranscriptItem, Work } from "@workbench/contracts";

const outDir = process.argv[2] ?? join(tmpdir(), "wb-gates-062");
mkdirSync(outDir, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "workbench-gates-"));
const worksDir = mkdtempSync(join(tmpdir(), "workbench-gates-works-"));
const results: { step: string; ok: boolean; detail: string }[] = [];
const check = (step: string, ok: boolean, detail = "") => {
  results.push({ step, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${step}${detail ? ` — ${detail}` : ""}`);
};

const child = spawn(process.execPath, [process.env.HOST_ENTRY ?? "apps/host/src/main.ts"], {
  env: {
    ...process.env,
    WORKBENCH_DATA_DIR: dataDir,
    WORKBENCH_WEB_DIR: "apps/web/dist",
    WORKBENCH_HOST_LABEL: "노트북",
    WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"),
    WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
    WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"),
    FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
  },
  stdio: ["ignore", "pipe", "inherit"],
});
const ready = await new Promise<{ url: string; token: string }>((done) => {
  createInterface({ input: child.stdout! }).on("line", (line) => {
    if (line.startsWith("WORKBENCH_READY ")) done(JSON.parse(line.slice(16)));
  });
});
const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
  const response = await fetch(`${ready.url}${path}`, { method, headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as T };
};
const api = async <T>(method: string, path: string, body?: unknown) => (await call<T>(method, path, body)).body;
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>("GET", `/api/sessions/${id}/items`)).items;
const session = async (id: string) => (await api<{ sessions: Session[] }>("GET", "/api/snapshot")).sessions.find((entry) => entry.id === id)!;
const until = async (what: () => Promise<boolean>, timeout = 20_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await what()) return true;
    await new Promise((done) => setTimeout(done, 100));
  }
  return false;
};
const setPrefs = async (patch: Record<string, unknown>) => {
  const { prefs } = await api<{ prefs: Record<string, unknown> }>("GET", "/api/snapshot");
  await api("PUT", "/api/prefs", { prefs: { ...prefs, ...patch } });
};
await setPrefs({ onboarding: "done", startScreen: "last" });

type Notice = Extract<TranscriptItem, { kind: "notice" }>;
const cards = (list: TranscriptItem[]) => list.filter((item): item is Notice => item.kind === "notice" && Boolean(item.desktopPick));
const works: Record<string, { work: Work; engine: Session }> = {};

async function flow(provider: Provider) {
  const label = provider === "codex" ? "Codex" : "Claude";
  const pass = (step: string, ok: boolean, detail = "") => check(`[${label}] ${step}`, ok, detail);
  const work = await api<Work>("POST", "/api/works", { title: `${label} 외부 앱`, cwd: worksDir });
  const engine = await api<Session>("POST", `/api/works/${work.id}/sessions`, { provider, purpose: "보고서 정리", access: "full" });
  works[provider] = { work, engine };
  // B1: no browser value given — on.
  pass("값 없이 만든 대화는 브라우저가 켜져 있음", (await session(engine.id)).browser === undefined);
  const ask = async (requestId: string) => {
    const sent = await call<{ message?: string }>("POST", `/api/sessions/${engine.id}/messages`, { requestId, text: "앱 창 명령: snapshot" });
    if (sent.status >= 400) console.log(`send ${label}: ${sent.status} ${sent.body.message ?? ""}`);
    await until(async () => (await session(engine.id)).status !== "idle", 3000);
    return until(async () => (await session(engine.id)).status === "idle", 30_000);
  };
  const idle = await ask(`${provider}-pick-1`);
  const first = await items(engine.id);
  const tool = first.find((item): item is Extract<TranscriptItem, { kind: "tool" }> => item.kind === "tool" && item.title.includes("workbench-desktop"));
  const answer = first.filter((item) => item.kind === "assistant").at(-1);
  const open = cards(first);
  pass("창을 고르기 전에 부르면 '기다림'(종료 0, 실패 아님)으로 답하고 대화에 카드가 뜸",
    idle && tool?.status === "completed" && Boolean(tool.output?.includes("waiting_for_window")) && answer?.kind === "assistant" && answer.text.includes("waiting_for_window")
      && open.length === 1 && open[0]!.desktopPick === "open" && open[0]!.text === "이 대화가 쓸 앱 창을 골라 주세요.",
    `${tool?.status} · ${tool?.output?.slice(0, 60)} · 카드 ${open.length}${tool ? "" : ` · ${(await session(engine.id)).lastError ?? ""} · ${first.map((item) => item.kind === "notice" ? `notice:${item.text.slice(0, 40)}` : item.kind === "assistant" ? `assistant:${item.text.slice(0, 60)}` : item.kind).join(" | ")}`}`);
  // Asked again in a later request: a new card there, the old one closed.
  await ask(`${provider}-pick-2`);
  const second = cards(await items(engine.id));
  pass("다음 요청에서 다시 부르면 새 카드 하나만 열려 있음", second.filter((card) => card.desktopPick === "open").length === 1 && second.some((card) => card.desktopPick === "closed"), second.map((card) => card.desktopPick).join(","));
  // Nothing is picked by itself; a pick with the official tool missing is refused plainly and the card stays open.
  const openCard = second.find((card) => card.desktopPick === "open")!;
  const picked = await call<{ code?: string; message?: string }>("PUT", `/api/desktop/sessions/${engine.id}`, { windowId: "window-1", headed: false, cardId: openCard.id });
  const after = cards(await items(engine.id)).find((card) => card.id === openCard.id);
  pass("창은 저절로 골라지지 않고, 공식 도구가 없을 때 고르기는 분명히 거절되며 카드는 열린 채", picked.status >= 400 && after?.desktopPick === "open" && (await api<{ targets: unknown[] }>("GET", "/api/desktop")).targets.length === 0, `${picked.status} ${picked.body.code ?? ""} ${picked.body.message ?? ""}`.slice(0, 120));
}

const browser = await chromium.launch();
const logs: string[] = [];
async function shots() {
  const page: Page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.on("console", (message) => message.type() === "error" && logs.push(`[error] ${message.text().slice(0, 200)}`));
  page.on("pageerror", (error) => logs.push(`[pageerror] ${error.message.slice(0, 200)}`));
  const composer = () => page.locator(".composer:has(.composer-input:visible)");
  // The app opens on the last project's conversation (the Claude one: its card is the last thing in it).
  const opened = async () => {
    await page.locator(".composer-input:visible").first().waitFor();
    await page.locator(".desktop-pick").last().waitFor();
    await page.waitForTimeout(500);
  };
  const { work } = works.claude!;
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), work.id);
  try {
    for (const finish of ["classic", "hig"] as const) {
      for (const theme of ["light", "dark"] as const) {
        await setPrefs({ theme, finish });
        await page.goto(`${ready.url}/?token=${ready.token}`);
        await opened();
        // E2: the card at the end of the conversation.
        const card = page.locator(".desktop-pick").last();
        await card.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(400);
        const text = await card.innerText();
        check(`[${finish}·${theme}] 대화 속 카드: 질문, 공식 도구 설치 버튼`, text.includes("이 대화가 쓸 앱 창을 골라 주세요.") && text.includes("공식 도구 설치하고 앱 목록 보기"), text.replace(/\s+/g, " ").slice(0, 100));
        await page.screenshot({ path: join(outDir, `chromium-${finish}-${theme}-e2-card.png`) });
        // B1: the 도구 sheet of the same conversation, 브라우저 on.
        await composer().locator("details.composer-tools > summary").click();
        await page.waitForTimeout(300);
        const pill = await composer().locator(".browser-pill").getAttribute("class");
        check(`[${finish}·${theme}] 도구의 브라우저가 켜져 있음`, Boolean(pill?.includes(" on")), pill ?? "");
        await page.screenshot({ path: join(outDir, `chromium-${finish}-${theme}-b1-tools.png`) });
        await page.keyboard.press("Escape");
      }
    }
    // The card with an app list: the official tool is not installed here, so its two reads are answered in the page.
    await setPrefs({ theme: "light", finish: "hig" });
    await page.route("**/api/desktop", (route) => route.request().method() === "GET"
      ? route.fulfill({ json: { version: "0.1.0", installed: true, installing: false, supported: true, platform: "linux-x64", permissionStatus: null, targets: [], receipts: [], inputOwner: null, error: null } })
      : route.continue());
    await page.route("**/api/desktop/windows", (route) => route.fulfill({ json: [
      { id: "w-1", app_name: "LibreOffice Writer", title: "학과 회의록.odt", pid: 4101 },
      { id: "w-2", app_name: "Thunar", title: "강의 자료", pid: 4102 },
    ] }));
    await page.goto(`${ready.url}/?token=${ready.token}`);
    await opened();
    const card = page.locator(".desktop-pick").last();
    await card.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await card.getByRole("button", { name: "앱 창", exact: true }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(outDir, "chromium-hig-light-e2-card-windows.png") });
    await page.getByRole("option", { name: /학과 회의록/ }).click();
    await page.waitForTimeout(200);
    const enabled = await card.getByRole("button", { name: "이 창 연결" }).isEnabled();
    await page.screenshot({ path: join(outDir, "chromium-hig-light-e2-card-chosen.png") });
    check("카드에서 창을 고르면 '이 창 연결'을 누를 수 있음", enabled);
  } catch (error) {
    check("화면", false, error instanceof Error ? error.message.split("\n")[0]! : String(error));
    await page.screenshot({ path: join(outDir, "chromium-99-failure.png") }).catch(() => undefined);
  } finally {
    await page.close();
  }
}

/**
 * The same two screens in WebKitGTK, the engine the Linux app runs on (scripts/webkit-design-shots.py: a private GTK
 * Broadway display, off screen), light and dark, 클래식 and HIG. The app opens where the Chromium pass left its layout.
 */
async function webkit() {
  const { spawnSync } = await import("node:child_process");
  const visible = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find((element) => element.offsetParent)`;
  const screens = (["classic", "hig"] as const).flatMap((finish) => [
    { name: `${finish}-e2-card`, steps: [{ prefs: { finish } }, { reload: true }, { wait: "__wb.has('.desktop-pick')" },
      { js: "[...document.querySelectorAll('.desktop-pick')].at(-1).scrollIntoView({ block: 'center' })" }, { pause: 500 }] },
    { name: `${finish}-b1-tools`, steps: [{ js: `${visible("details.composer-tools > summary")}?.click()` }, { pause: 400 }],
      cleanup: [{ js: "for (const details of document.querySelectorAll('details.composer-tools[open]')) details.open = false" }] },
  ]);
  const scenario = join(outDir, "webkit-scenario.json");
  writeFileSync(scenario, JSON.stringify({
    url: `${ready.url}/?token=${ready.token}`, token: ready.token, base: ready.url, outDir, viewport: { width: 1280, height: 860 }, themes: ["light", "dark"],
    prelude: "const __wb = { has: (selector) => Boolean(document.querySelector(selector)) }",
    appReady: "__wb.has('.work-view, .start-view, .project-view')", screens, invariants: {}, reducedMotion: false, nativeStub: false,
  }, null, 2));
  const run = spawnSync("python3", ["scripts/webkit-design-shots.py", scenario], { encoding: "utf8", timeout: 10 * 60_000 });
  for (const line of `${run.stdout ?? ""}`.split("\n").filter((entry) => /^(PASS|FAIL) WebKitGTK/.test(entry))) check(line.replace(/^(PASS|FAIL) /, ""), line.startsWith("PASS"));
  if (run.status !== 0 && !`${run.stdout ?? ""}`.includes("WebKitGTK")) check("WebKitGTK", false, `${run.stderr ?? run.error ?? ""}`.slice(0, 200));
}

try {
  for (const provider of ["codex", "claude"] as const) {
    try { await flow(provider); } catch (error) { check(`[${provider}] 실행`, false, error instanceof Error ? error.message.split("\n")[0]! : String(error)); }
  }
  await shots();
  await webkit();
} finally {
  writeFileSync(join(outDir, "console.log"), logs.join("\n"));
  writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));
  await browser.close();
  child.kill();
  await new Promise((done) => (child.exitCode === null && child.signalCode === null ? child.once("exit", done) : done(null)));
  for (const dir of [dataDir, worksDir]) if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  const failed = results.filter((result) => !result.ok).length;
  console.log(`${results.length - failed}/${results.length} passed · console: ${logs.length ? logs.slice(0, 6).join(" | ") : "clean"}`);
  process.exitCode = failed ? 1 : 0;
}
