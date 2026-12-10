/// <reference lib="dom" />
// "새 프로젝트…" in the list's 새로 만들기 menu makes a project at once (real built UI and gateway, a
// temporary data folder; no model, no user data): it is listed, it opens, its row waits for a name.
// 0.6.2 A2: in a folder too — the folder's menu (이 폴더에 새 프로젝트), a right-click on the empty space inside the
// open folder, and the folder's cards (카드로 보기) each make the project in that folder, its row waiting for a name.
// The gateway: the built one (apps/host/dist/host.mjs), or WORKBENCH_CHECK_HOST (e.g. apps/host/src/main.ts).
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, type Browser, type Page } from "playwright-core";

const out = resolve(process.argv[2]!); mkdirSync(out, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), "wb-new-project-"));
const results: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`); };
const until = async (what: () => Promise<boolean>, timeout = 15_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await what()) return; await new Promise(done => setTimeout(done, 80)); }
  throw Error("condition timed out");
};
let child: ChildProcess | null = null, browser: Browser | null = null, page: Page | null = null;
const errors: string[] = [];
try {
  child = spawn(process.execPath, [process.env.WORKBENCH_CHECK_HOST || "apps/host/dist/host.mjs"], { env: { ...process.env,
    WORKBENCH_DATA_DIR: dir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_IEUM_BOOTSTRAP: "0",
    WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
    WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"), WORKBENCH_VAULT_SUGGEST: "",
    // The stand-in keyring helper (as composer-056): no "비밀 보관함을 열지 못했습니다" over the captures.
    WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"),
  }, stdio: ["ignore", "pipe", "pipe"] });
  child.stderr!.on("data", data => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  const ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(Error("gateway start timeout")), 30_000);
    child!.once("exit", code => { clearTimeout(timer); fail(Error(`gateway exited: ${code}`)); });
    createInterface({ input: child!.stdout! }).on("line", line => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  const api = async (path: string, method = "GET", body?: unknown) => {
    const r = await fetch(`${ready.url}${path}`, { method, headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await r.json(); if (!r.ok) throw Error(`${path}: ${r.status} ${result.message}`); return result;
  };
  const works = async () => (await api("/api/snapshot")).works as { id: string; title: string; folderId: string | null }[];
  await api("/api/works", "POST", { title: "먼저 있던 프로젝트", cwd: null });
  await api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", sidebar: true } });
  browser = await chromium.launch(); page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${ready.url}/?token=${ready.token}`);
  // The rail's 프로젝트, the list of all projects, its 새로 만들기 key — as in the owner's screenshot.
  await page.getByRole("button", { name: "프로젝트", exact: true }).first().click();
  await page.getByRole("button", { name: /새로 만들기/ }).first().click();
  await page.getByRole("menuitem", { name: "새 프로젝트…" }).click();
  await until(async () => (await works()).length === 2);
  check("a project is made at once", true);
  const made = (await works()).find(work => work.title !== "먼저 있던 프로젝트")!;
  await until(async () => await page!.locator(`[data-tab-project="${made.id}"]`).count() > 0);
  check("it opens: its tab is on the strip", true);
  const field = page.locator('input:focus, [contenteditable="true"]:focus');
  await until(async () => await field.count() === 1);
  check("its row in the list waits for a name", true);
  await page.screenshot({ path: join(out, "1-naming.png") });
  await page.keyboard.press("Control+a"); await page.keyboard.type("가을 특강 준비"); await page.keyboard.press("Enter");
  await until(async () => (await works()).some(work => work.id === made.id && work.title === "가을 특강 준비"));
  check("the typed name is the project's name", true);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, "2-named.png") });
  check("the list shows it by that name", await page.getByText("가을 특강 준비").first().isVisible());

  // ── 0.6.2 A2: a new project in a folder just made (empty) ──
  const p = page;
  const folder = await api("/api/folders", "POST", { name: "강의 자료", parentId: null }) as { id: string };
  const row = (id: string) => p.locator(`.sidebar [data-row-id="${id}"][data-list-row]`);
  const toList = async () => { if (await p.locator(".sidebar[data-level=project]").count()) await p.locator(".sidebar .nav-back").click(); await p.locator(".sidebar[data-level=projects]").waitFor(); };
  /** Makes a project with `make`, then names it in its row; returns its id. */
  const madeIn = async (make: () => Promise<void>, name: string) => {
    const before = new Set((await works()).map(work => work.id));
    await make();
    let id = "";
    await until(async () => { id = (await works()).find(work => !before.has(work.id))?.id ?? ""; return Boolean(id); });
    const naming = p.locator(`.sidebar [data-row-id="${id}"] input.side-rename`);
    await naming.waitFor({ timeout: 10_000 });
    await naming.fill(name); await naming.press("Enter");
    await until(async () => (await works()).some(work => work.id === id && work.title === name));
    return id;
  };
  await toList();
  await row(folder.id).waitFor();
  await row(folder.id).click({ button: "right" });
  const item = p.getByRole("menuitem", { name: "이 폴더에 새 프로젝트" });
  await item.waitFor();
  check("A2: the folder's menu offers 이 폴더에 새 프로젝트 beside 이 폴더에 새 작업", await p.getByRole("menuitem", { name: /이 폴더에 새 작업/ }).count() === 1);
  await p.screenshot({ path: join(out, "3-folder-menu.png") });
  const first = await madeIn(() => item.click(), "1주차 자료");
  check("A2: made in the folder at once, named in its row there", (await works()).find(work => work.id === first)?.folderId === folder.id);
  await toList();
  await until(async () => await row(first).count() === 1);
  check("A2: listed under the folder (one level in)", await row(first).getAttribute("aria-level") === "2");
  await p.screenshot({ path: join(out, "4-folder-project-named.png") });

  // The empty space inside the open folder: the gap under its last row (the next row, outside folders, starts lower).
  const box = (await row(first).boundingBox())!;
  await p.mouse.click(box.x + box.width / 2, box.y + box.height + 2, { button: "right" });
  const inside = p.getByRole("menuitem", { name: "「강의 자료」에 새 프로젝트" });
  const offered = await inside.waitFor({ timeout: 5_000 }).then(() => true, () => false);
  check("A2: a right-click on the empty space inside the folder offers 「강의 자료」에 새 프로젝트", offered);
  await p.screenshot({ path: join(out, "5-folder-space-menu.png") });
  if (offered) {
    const second = await madeIn(() => inside.click(), "2주차 자료");
    check("A2: …and makes it in that folder", (await works()).find(work => work.id === second)?.folderId === folder.id);
  } else await p.keyboard.press("Escape");

  // The folder's cards (카드로 보기): a right-click beside the cards.
  await toList();
  await row(folder.id).click({ button: "right" });
  await p.getByRole("menuitem", { name: "카드로 보기", exact: true }).click();
  const cards = p.locator(".pkm-view .pkm-scroll").first();
  await cards.waitFor();
  const area = (await cards.boundingBox())!;
  await p.mouse.click(area.x + area.width / 2, area.y + area.height - 24, { button: "right" });
  const fromCards = p.getByRole("menuitem", { name: "이 폴더에 새 프로젝트" });
  const shown = await fromCards.waitFor({ timeout: 5_000 }).then(() => true, () => false);
  check("A2: the folder's cards offer 이 폴더에 새 프로젝트 on a right-click beside them", shown);
  await p.screenshot({ path: join(out, "6-folder-cards-menu.png") });
  if (shown) {
    const third = await madeIn(() => fromCards.click(), "3주차 자료");
    check("A2: …made in that folder too", (await works()).find(work => work.id === third)?.folderId === folder.id);
  }
  check("no browser exceptions", errors.length === 0, errors.join("; "));
} catch (error) {
  check("new project scenario", false, String(error));
  if (page) await page.screenshot({ path: join(out, "failure.png") }).catch(() => undefined);
} finally {
  await browser?.close();
  if (child && child.exitCode === null) { const exited = new Promise<void>(done => child!.once("exit", () => done())); child.kill("SIGTERM"); await exited; }
  writeFileSync(join(out, "results.json"), JSON.stringify({ results, errors }, null, 2));
  console.log(`${results.filter(r => r.ok).length}/${results.length} passed`);
  if (results.some(r => !r.ok)) process.exitCode = 1;
}
