/// <reference lib="dom" />
// 0.5.7 qol-tabs: the AUDIT rig (look and measure, before anything is changed). Every kind of tab except Home's views,
// and the frame around them, at 1280 × 720, 1600 × 900, 1920 × 1080 and beside a second pane: captures plus one JSON
// file of measurements (what can be adjusted, whether it is kept, what overflows). It changes nothing and checks
// nothing (no PASS / FAIL): scripts/qol-tabs-check.ts is the check of the fixes.
// Real parts: the built UI (apps/web/dist, with the installed office / design bundles copied in) in Chromium, the
// built gateway, the stand-in engines, the stand-in PTY worker. No outside host.
// Usage (through ux/run-isolated.sh, after the web and host builds): node scripts/qol-tabs-audit.ts <out-dir>
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, type Browser, type Page } from "playwright-core";
import { pagePng } from "./fixtures/png.mjs";

const require = createRequire(new URL("../vendor/ieumoffice/package.json", import.meta.url));
const { PDFDocument, StandardFonts } = require("pdf-lib");
const out = resolve(process.argv[2] ?? "qol-tabs-audit"); mkdirSync(out, { recursive: true });
const parts = new Set(process.argv.slice(3).length ? process.argv.slice(3) : ["sizes", "attach", "panes", "side", "composer", "right", "strip", "reader", "dialogs"]);
const dir = mkdtempSync(join(tmpdir(), "wb-qol-tabs-audit-"));
const notes: Record<string, unknown> = (() => { try { return JSON.parse(readFileSync(join(out, "audit.json"), "utf8")); } catch { return {}; } })();
delete notes["audit-error"];
const note = (key: string, value: unknown) => { notes[key] = value; console.log(`${key}: ${JSON.stringify(value)}`); writeFileSync(join(out, "audit.json"), JSON.stringify(notes, null, 2)); };
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const until = async (what: () => Promise<boolean>, timeout = 30_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await what().catch(() => false)) return true; await wait(150); }
  return false;
};

async function makePdf(pages: number) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 72, y: 760, size: 40, font });
    for (let line = 0; line < 30; line++) page.drawText(`Line ${line + 1}: small text to judge whether it can be read at this size.`, { x: 72, y: 700 - line * 20, size: 9, font });
  }
  return Buffer.from(await doc.save());
}
const LONG_LINE = "const 아주_긴_변수_이름 = 계산(" + Array.from({ length: 30 }, (_, i) => `값${i}`).join(", ") + ");";
const MARKDOWN = [
  "# 강의 노트", "", "이 노트는 넓은 표와 긴 코드 줄, 긴 문단을 담고 있습니다. " + "문단이 길게 이어집니다. ".repeat(40), "",
  "| 주차 | 주제 | 읽을거리 | 과제 | 비고 | 평가 기준 | 담당 |", "|---|---|---|---|---|---|---|",
  ...Array.from({ length: 6 }, (_, i) => `| ${i + 1}주 | 근대 문학의 형성과 매체의 변화 | 김OO, 『한국 근대 문학사』 3장 ${i + 1}절 | 서평 2쪽 | 발표 조 편성 | 논지의 명료성, 인용의 정확성 | 조교 |`), "",
  "```js", LONG_LINE, "```", "",
  ...Array.from({ length: 40 }, (_, i) => `${i + 1}. 목록 항목입니다 — 스크롤 위치가 남는지 볼 수 있게 길게.`),
].join("\n");

let child: ChildProcess | null = null, browser: Browser | null = null;
try {
  child = spawn(process.execPath, ["apps/host/dist/host.mjs"], { env: { ...process.env,
    WORKBENCH_DATA_DIR: dir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_WEB_DIR: process.env.QOL_WEB_DIR ?? resolve("apps/web/dist"),
    WORKBENCH_PTY_BIN: resolve("scripts/fixtures/fake-pty-worker.mjs"),
    WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"), WORKBENCH_VAULT_SUGGEST: "",
  }, stdio: ["ignore", "pipe", "pipe"] });
  child.stderr!.on("data", data => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  const ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(Error("gateway start timeout")), 60_000);
    child!.once("exit", code => { clearTimeout(timer); fail(Error(`gateway exited: ${code}`)); });
    createInterface({ input: child!.stdout! }).on("line", line => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  const api = async (path: string, method = "GET", body?: unknown) => {
    const r = await fetch(`${ready.url}${path}`, { method, headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await r.text(); if (!r.ok) throw Error(`${method} ${path}: ${r.status} ${text.slice(0, 200)}`); return text ? JSON.parse(text) : null;
  };
  // ── seed: one project, two conversations, five documents, one terminal ──
  const work = await api("/api/works", "POST", { title: "강의 준비", cwd: null });
  const chat = await api(`/api/works/${work.id}/sessions`, "POST", { provider: "codex", purpose: "표와 코드" });
  const long = await api(`/api/works/${work.id}/sessions`, "POST", { provider: "codex", purpose: "긴 답" });
  const ends = async (id: string) => (await api(`/api/sessions/${id}/items`)).items.filter((item: { kind: string }) => item.kind === "turnEnd").length;
  const picture = join(dir, "판서.png"); writeFileSync(picture, pagePng(1600, 1000));
  const attachment = await api("/api/attachments/local", "POST", { path: picture });
  await api(`/api/sessions/${chat.id}/messages`, "POST", { requestId: "audit-1", text: `받은 글 보여줘 넓은 표\n\n${MARKDOWN}`, refs: [], create: null, mode: "auto", attachments: [attachment] });
  await until(async () => await ends(chat.id) >= 1, 60_000);
  await api(`/api/sessions/${long.id}/messages`, "POST", { requestId: "audit-2", text: "길게 정리해 줘", refs: [], create: null, mode: "auto" });
  await until(async () => await ends(long.id) >= 1, 60_000);
  const file = (name: string, bytes: Buffer | string) => { const path = join(work.cwd, name); writeFileSync(path, bytes); return path; };
  const docs: Record<string, { id: string }> = {};
  const paths: Record<string, string> = {
    md: file("강의 노트.md", MARKDOWN), pdf: file("읽기 자료.pdf", await makePdf(4)), html: file("수업 페이지.html", `<!doctype html><meta charset="utf-8"><h1>수업 페이지</h1><p>${"본문 ".repeat(200)}</p>`),
    docx: (copyFileSync(resolve("scripts/fixtures/hello.docx"), join(work.cwd, "안내문.docx")), join(work.cwd, "안내문.docx")),
    hwpx: (copyFileSync(resolve("third_party/skills/hallym-kordoc/core/templates/간이기안문_서식.hwpx"), join(work.cwd, "기안문.hwpx")), join(work.cwd, "기안문.hwpx")),
  };
  for (const [key, path] of Object.entries(paths)) docs[key] = await api(`/api/works/${work.id}/artifacts`, "POST", { path });
  const script = `i=0; while [ $i -lt 60 ]; do echo "터미널 줄 $i — 빌드 로그처럼 긴 출력 한 줄입니다 abcdefghijklmnopqrstuvwxyz"; i=$((i+1)); done; exec cat`;
  const terminal = await api(`/api/workspaces/${work.defaultWorkspaceId}/terminals`, "POST", { requestId: "audit-t", label: "터미널", shell: "/bin/sh", args: ["-c", script] }).catch((error) => { note("terminal-error", String(error)); return null; });
  const tabs = [
    { id: "chat", workId: work.id, sessionId: chat.id, view: { kind: "work" } },
    { id: "long", workId: work.id, sessionId: long.id, view: { kind: "work" } },
    ...Object.keys(docs).map((key) => ({ id: key, workId: work.id, sessionId: null, view: { kind: "document", artifactId: docs[key]!.id, proposalId: null } })),
    ...(terminal ? [{ id: "term", workId: work.id, sessionId: null, view: { kind: "terminal", terminalId: terminal.id, workspaceId: work.defaultWorkspaceId, label: "터미널" } }] : []),
  ];
  const setLayout = async (layout: unknown) => { const { record } = await api("/api/layouts/global"); await api("/api/layouts/global", "PUT", { expectedRevision: record?.revision ?? 0, layout }); };
  const onePane = { version: 2, focus: "a", panes: [{ ...tabs[0], id: "a", tabs, activeTabId: "chat", recentTabIds: ["chat"] }] };
  await setLayout(onePane);
  await api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme: "light" } });

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await context.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), work.id);
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = (name: string) => page.screenshot({ path: join(out, `${name}.png`) });
  const load = async () => { await page.goto(`${ready.url}/?token=${ready.token}`); await page.waitForSelector(".group-tabs [data-tab-index]", { timeout: 60_000, state: "attached" }); await wait(1200); };
  const activate = async (id: string) => {
    await page.locator(`.pane[data-pane-active="true"] .group-tab[data-tab-id="${id}"] [role="tab"]`).click().catch(() => page.evaluate((tab) => document.querySelector<HTMLElement>(`.pane[data-pane-active="true"] [data-tab-id="${tab}"] [role="tab"]`)?.click(), id));
    await page.locator(`.pane[data-pane-active="true"][data-tab="${id}"]`).waitFor({ timeout: 15_000 }).catch(() => undefined);
    await wait(1500);
  };
  /** In the active pane: what overflows sideways or downwards and whether it can be scrolled. */
  const overflow = () => page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('.pane[data-pane-active="true"]') ?? document.body;
    const rows: string[] = [];
    for (const element of pane.querySelectorAll<HTMLElement>("*")) {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const wide = element.scrollWidth > element.clientWidth + 2 && element.clientWidth > 40;
      if (wide && style.overflowX !== "visible") rows.push(`${element.tagName.toLowerCase()}.${[...element.classList].join(".")} x:${element.scrollWidth}/${element.clientWidth} ${style.overflowX}`);
    }
    const paneBox = pane.getBoundingClientRect();
    const sticking = [...pane.querySelectorAll<HTMLElement>("p, li, td, th, pre, h1, h2, h3, button, span")].filter((element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.right > paneBox.right + 1; }).slice(0, 5).map((element) => `${element.tagName.toLowerCase()}.${element.className} right=${Math.round(element.getBoundingClientRect().right)} pane=${Math.round(paneBox.right)}`);
    return { scrollers: rows.slice(0, 12), sticking };
  });
  /** What in the active pane looks like a zoom / size control. */
  const sizeControls = () => page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('.pane[data-pane-active="true"]') ?? document.body;
    return [...pane.querySelectorAll<HTMLElement>("button, [role=button], select, input[type=range]")].filter((element) => /확대|축소|맞춤|배율|크기|글자|zoom|%/i.test(`${element.getAttribute("aria-label") ?? ""} ${element.title} ${element.textContent ?? ""}`)).map((element) => (element.getAttribute("aria-label") || element.title || element.textContent || "").trim().slice(0, 40)).slice(0, 12);
  });
  /** A fingerprint of the sizes of what a tab shows (text size, pictures, pages, terminal cells). */
  const sizes = () => page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('.pane[data-pane-active="true"]') ?? document.body;
    const first = (selector: string) => pane.querySelector<HTMLElement>(selector);
    const width = (element: HTMLElement | null) => element ? Math.round(element.getBoundingClientRect().width) : null;
    const font = (element: HTMLElement | null) => element ? getComputedStyle(element).fontSize : null;
    return { canvas: width(first("canvas")), img: width(first("img")), markdownFont: font(first(".markdown p, .cm-content, .ProseMirror p, .doc-body p")), iframe: width(first("iframe")), xtermFont: font(first(".xterm-rows, .xterm")), xtermScreen: width(first(".xterm-screen")), zoomVar: getComputedStyle(pane).getPropertyValue("--doc-zoom") || null };
  });
  const tryZoom = async (label: string) => {
    const pane = await page.locator('.pane[data-pane-active="true"] .pane-body, .pane[data-pane-active="true"]').first().boundingBox();
    const before = await sizes();
    if (pane) await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    await page.keyboard.down("Control"); await page.mouse.wheel(0, -400); await page.keyboard.up("Control"); await wait(700);
    const wheel = await sizes();
    await page.keyboard.press("Control+Equal"); await wait(700);
    const plus = await sizes();
    await shot(`${label}-after-ctrl-plus`);
    await page.keyboard.press("Control+0"); await wait(700);
    const reset = await sizes();
    return { before, wheel, plus, reset };
  };

  // ── per size: every kind of tab ──
  if (parts.has("sizes")) for (const [w, h] of [[1280, 720], [1600, 900], [1920, 1080]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await setLayout(onePane); await page.goto("about:blank"); await load();
    const frame = await page.evaluate(() => {
      const box = (selector: string) => { const element = document.querySelector<HTMLElement>(selector); if (!element) return null; const rect = element.getBoundingClientRect(); return { left: Math.round(rect.left), width: Math.round(rect.width), height: Math.round(rect.height) }; };
      const transcript = document.querySelector<HTMLElement>('.pane[data-pane-active="true"] .transcript');
      const message = transcript?.querySelector<HTMLElement>(".markdown") ?? null;
      return { side: box(".sidebar, aside.side"), pane: box('.pane[data-pane-active="true"]'), transcript: transcript ? Math.round(transcript.getBoundingClientRect().width) : null, readingColumn: message ? Math.round(message.getBoundingClientRect().width) : null, composer: box('.pane[data-pane-active="true"] .composer') };
    });
    note(`${w}x${h}/chat-frame`, frame);
    note(`${w}x${h}/chat-overflow`, await overflow());
    await shot(`${w}x${h}-chat`);
    // The wide table and the long code line, scrolled into view.
    await page.evaluate(() => document.querySelector('.pane[data-pane-active="true"] .transcript pre, .pane[data-pane-active="true"] .transcript table')?.scrollIntoView({ block: "center" }));
    await wait(400); await shot(`${w}x${h}-chat-table-code`);
    for (const id of ["md", "pdf", "html", "docx", "hwpx", "term"]) {
      if (!tabs.some((tab) => tab.id === id)) continue;
      await activate(id); await wait(id === "docx" || id === "hwpx" ? 4000 : 800);
      await shot(`${w}x${h}-${id}`);
      note(`${w}x${h}/${id}`, { controls: await sizeControls(), sizes: await sizes(), overflow: await overflow() });
      if (w === 1600) note(`zoom/${id}`, await tryZoom(`${w}x${h}-${id}`));
    }
  }

  // ── the attachment viewer (the picture sent with the request) ──
  if (parts.has("attach")) {
  await page.setViewportSize({ width: 1600, height: 900 });
  await setLayout(onePane); await page.goto("about:blank"); await load();
  const thumb = page.locator('.pane[data-pane-active="true"] .attach-thumb').first();
  await thumb.scrollIntoViewIfNeeded().catch(() => undefined);
  if (await until(async () => await thumb.isEnabled(), 15_000)) {
    await thumb.click(); await wait(1000); await shot("1600x900-attachment-viewer");
    note("attachment-viewer", { controls: await page.evaluate(() => [...document.querySelectorAll(".attach-lightbox button")].map((button) => button.getAttribute("aria-label") || button.textContent?.trim())) });
    await page.keyboard.press("Escape");
  } else note("attachment-viewer", "no thumbnail");
  }

  // ── beside a second pane: the conversation and the PDF ──
  if (parts.has("panes")) {
  await page.setViewportSize({ width: 1600, height: 900 });
  const twoPanes = { version: 2, focus: "a", panes: [
    { ...tabs[0], id: "a", tabs: tabs.filter((tab) => tab.id !== "pdf" && tab.id !== "md"), activeTabId: "chat", recentTabIds: ["chat"] },
    { ...tabs.find((tab) => tab.id === "pdf"), id: "b", tabs: tabs.filter((tab) => tab.id === "pdf" || tab.id === "md"), activeTabId: "pdf", recentTabIds: ["pdf"] }],
    tree: { kind: "split", id: "s0", axis: "horizontal", ratio: 0.5, first: { kind: "pane", id: "a" }, second: { kind: "pane", id: "b" } } };
  await setLayout(twoPanes); await page.goto("about:blank"); await load();
  await shot("1600x900-two-panes");
  for (const [w, h] of [[1280, 720], [1920, 1080]] as const) { await page.setViewportSize({ width: w, height: h }); await wait(800); await shot(`${w}x${h}-two-panes`); note(`${w}x${h}/two-panes-overflow`, await overflow()); }
  await page.setViewportSize({ width: 1600, height: 900 }); await wait(600);
  // The divider: drag, reload (kept?), double-click (half?).
  const divider = page.locator(".pane-divider").first();
  const dividerBox = await divider.boundingBox();
  if (dividerBox) {
    await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + dividerBox.height / 2); await page.mouse.down();
    await page.mouse.move(dividerBox.x + 260, dividerBox.y + dividerBox.height / 2, { steps: 8 }); await page.mouse.up(); await wait(1500);
    const dragged = await divider.getAttribute("aria-valuenow");
    await page.reload(); await page.waitForSelector(".pane-divider"); await wait(1200);
    const reloaded = await page.locator(".pane-divider").first().getAttribute("aria-valuenow");
    await page.locator(".pane-divider").first().dblclick(); await wait(600);
    note("divider", { dragged, reloaded, afterDoubleClick: await page.locator(".pane-divider").first().getAttribute("aria-valuenow") });
  } else note("divider", "none");
  // The PDF pane narrowed: overflow?
  await page.setViewportSize({ width: 1280, height: 720 });
  const narrow = await page.locator(".pane-divider").first().boundingBox({ timeout: 3000 }).catch(() => null);
  if (narrow) { await page.mouse.move(narrow.x + 2, narrow.y + 100); await page.mouse.down(); await page.mouse.move(narrow.x + 400, narrow.y + 100, { steps: 8 }); await page.mouse.up(); await wait(1200); }
  await shot("1280x720-two-panes-narrow-right");
  await page.locator('.pane[data-pane="b"]').click({ position: { x: 40, y: 80 } }).catch(() => undefined);
  note("narrow-pane-b-overflow", await overflow());
  note("divider-bounds", await page.evaluate(() => [...document.querySelectorAll(".pane-divider")].map((element) => [element.getAttribute("aria-valuemin"), element.getAttribute("aria-valuenow"), element.getAttribute("aria-valuemax")])));
  await page.setViewportSize({ width: 1600, height: 900 });
  }

  // ── the side column: drag, reload, double-click ──
  if (parts.has("side")) {
  await setLayout(onePane); await page.goto("about:blank"); await load();
  const side = page.locator(".side-resize");
  const sideBox = await side.boundingBox();
  if (sideBox) {
    const before = await side.getAttribute("aria-valuenow");
    await page.mouse.move(sideBox.x + sideBox.width / 2, sideBox.y + 300); await page.mouse.down(); await page.mouse.move(sideBox.x + 120, sideBox.y + 300, { steps: 8 }); await page.mouse.up(); await wait(1500);
    const dragged = await side.getAttribute("aria-valuenow");
    await page.reload(); await page.waitForSelector(".side-resize"); await wait(1000);
    const reloaded = await page.locator(".side-resize").getAttribute("aria-valuenow");
    await page.locator(".side-resize").dblclick(); await wait(800);
    const afterDouble = await page.locator(".side-resize").getAttribute("aria-valuenow");
    await page.mouse.move(sideBox.x + 2, sideBox.y + 300); await page.mouse.down(); await page.mouse.move(1500, sideBox.y + 300, { steps: 8 }); await page.mouse.up(); await wait(800);
    const widest = await page.locator(".side-resize").getAttribute("aria-valuenow");
    await shot("1600x900-side-widest");
    note("side-column", { before, dragged, reloaded, afterDouble, widest, title: await side.getAttribute("title"), handleWidth: Math.round(sideBox.width) });
  } else note("side-column", "no handle");

  }
  // ── the composer: grows? drag taller? draft kept across tabs and reload? ──
  if (parts.has("composer")) {
  await setLayout(onePane); await page.goto("about:blank"); await load();
  const input = page.locator('.pane[data-pane-active="true"] .composer textarea').first();
  const empty = await input.evaluate((element) => ({ h: Math.round(element.getBoundingClientRect().height), resize: getComputedStyle(element).resize, max: getComputedStyle(element).maxHeight }));
  await input.click();
  for (let i = 0; i < 25; i++) { await page.keyboard.type(`초안 ${i + 1}번째 줄`); await page.keyboard.press("Shift+Enter"); }
  await wait(400);
  const full = await input.evaluate((element) => ({ h: Math.round(element.getBoundingClientRect().height), scroll: element.scrollHeight, client: element.clientHeight }));
  await shot("1600x900-composer-25-lines");
  await activate("md"); await activate("chat");
  const keptTab = (await input.inputValue()).includes("초안 25번째");
  await wait(1200); await page.reload(); await page.waitForSelector(".composer textarea"); await wait(1500);
  const keptReload = (await page.locator('.pane[data-pane-active="true"] .composer textarea').first().inputValue()).includes("초안 25번째");
  note("composer", { empty, full, keptAfterTabSwitch: keptTab, keptAfterReload: keptReload, handle: await page.locator('.pane[data-pane-active="true"] .composer [role=separator], .composer-resize').count() });

  }
  // ── the right-hand panel (Ctrl+Shift+O) ──
  if (parts.has("right")) {
  await page.keyboard.press("Escape");
  await page.locator(".topbar, body").first().click({ position: { x: 600, y: 10 } }).catch(() => undefined);
  await page.keyboard.press("Control+Shift+O"); await wait(900);
  const right = await page.evaluate(() => { const element = document.querySelector<HTMLElement>(".right-sidebar, aside.right, [aria-label*='오른쪽']"); const box = element?.getBoundingClientRect(); return element ? { className: element.className, width: Math.round(box!.width), separators: element.parentElement?.querySelectorAll("[role=separator]").length ?? 0 } : null; });
  await shot("1600x900-right-panel");
  note("right-panel", right);
  await page.keyboard.press("Control+Shift+O"); await wait(400);

  }
  // ── the tab strip: many tabs, overflow, middle-click ──
  if (parts.has("strip")) {
  const many = [...tabs, ...Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, workId: work.id, sessionId: null, view: { kind: "new", folderId: null } }))];
  await setLayout({ version: 2, focus: "a", panes: [{ ...tabs[0], id: "a", tabs: many, activeTabId: "chat", recentTabIds: ["chat"] }] }); await page.goto("about:blank"); await load();
  await page.setViewportSize({ width: 1280, height: 720 }); await wait(800);
  await shot("1280x720-many-tabs");
  const strip = await page.evaluate(() => ({ shown: document.querySelectorAll('.pane[data-pane-active="true"] .group-tab:not([data-overflowed])').length, overflowed: document.querySelectorAll('.pane[data-pane-active="true"] [data-overflowed]').length, total: document.querySelectorAll('.pane[data-pane-active="true"] .group-tab').length }));
  const middle = page.locator('.pane[data-pane-active="true"] .group-tab[data-tab-id="long"] [role="tab"]');
  await middle.click({ button: "middle" }).catch(() => undefined); await wait(500);
  note("tab-strip", { ...strip, middleClickClosed: await page.locator('.pane[data-pane-active="true"] .group-tab[data-tab-id="long"]').count() === 0 });

  }
  // ── the reader (Alt+5 from a document of the conversation's project) ──
  if (parts.has("reader")) {
  await page.setViewportSize({ width: 1600, height: 900 });
  await setLayout(onePane); await page.goto("about:blank"); await load();
  await activate("md");
  await wait(1500); await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Alt+5"); await wait(1500);
  const reader = await page.evaluate(() => { const element = document.querySelector<HTMLElement>(".reader"); const flow = document.querySelector<HTMLElement>(".reader-flow"); return element ? { flowWidth: flow ? Math.round(flow.getBoundingClientRect().width) : null, font: flow ? getComputedStyle(flow.querySelector("p") ?? flow).fontSize : null, buttons: [...element.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") || button.textContent?.trim()) } : null; });
  await shot("1600x900-reader");
  for (const [w, h] of [[1280, 720], [1920, 1080]] as const) { await page.setViewportSize({ width: w, height: h }); await wait(800); await shot(`${w}x${h}-reader`); }
  note("reader", reader);
  await page.keyboard.press("Escape"); await page.setViewportSize({ width: 1280, height: 720 }); await wait(500);

  }
  // ── dialogs and lists at 1280 × 720 ──
  if (parts.has("dialogs")) {
  // From the conversation tab: an office editor in front holds the keys (Ctrl+K and typing would go into the document).
  await setLayout(onePane);
  const dialogFit = () => page.evaluate(() => {
    const dialogs = [...document.querySelectorAll<HTMLElement>("[role=dialog], dialog[open], .sheet, .modal")].filter((element) => element.getBoundingClientRect().height > 0);
    const element = dialogs.at(-1); if (!element) return null;
    const box = element.getBoundingClientRect();
    const scrollable = [...element.querySelectorAll<HTMLElement>("*")].filter((child) => child.scrollHeight > child.clientHeight + 4 && child.clientHeight > 60).map((child) => ({ el: `${child.tagName.toLowerCase()}.${[...child.classList].join(".")}`, overflowY: getComputedStyle(child).overflowY, scroll: child.scrollHeight, client: child.clientHeight, maxHeight: getComputedStyle(child).maxHeight }));
    return { label: element.getAttribute("aria-label") ?? element.className, top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height), width: Math.round(box.width), viewport: [innerWidth, innerHeight], cutOff: box.bottom > innerHeight + 1 || box.top < -1, scrollable: scrollable.slice(0, 6) };
  });
  const palette = async (command: string) => {
    await page.keyboard.press("Control+k"); await wait(500);
    await page.keyboard.type(command); await wait(500); await page.keyboard.press("Enter"); await wait(1500);
  };
  for (const [name, command] of [...(process.env.QOL_SKIP_DONE ? [] : [["settings", "설정"], ["archive", "보관함 열기"]] as const), ["integrations", "MCP·스킬 보기"], ["office-settings", "문서 AI 설정"], ["knowledge", "지식베이스"], ["more-menu", "더 보기 메뉴"]] as const) {
    for (const [w, h] of [[1280, 720], [1920, 1080]] as const) {
      await page.setViewportSize({ width: w, height: h }); await page.goto("about:blank"); await setLayout(onePane); await load();
      await palette(command);
      note(`dialog/${name}/${w}x${h}`, await dialogFit());
      await shot(`${w}x${h}-dialog-${name}`);
    }
  }
  // Settings: every section at 1280 × 720.
  await page.setViewportSize({ width: 1280, height: 720 }); await page.goto("about:blank"); await setLayout(onePane); await load();
  await page.keyboard.press("Control+,"); await wait(1000);
  const sections = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".settings-nav button, [role=dialog] nav button")].map((button) => button.textContent?.trim() ?? "").filter(Boolean));
  note("settings-sections", sections);
  for (const [index, label] of sections.entries()) {
    await page.locator(".settings-nav button, [role=dialog] nav button").nth(index).click().catch(() => undefined); await wait(700);
    note(`settings/${label}`, await dialogFit());
    await shot(`1280x720-settings-${index}`);
  }
  await page.keyboard.press("Escape");
  // The search palette with many results.
  await page.keyboard.press("Control+k"); await wait(500); await page.keyboard.type("대화"); await wait(800);
  note("palette", await dialogFit()); await shot("1280x720-palette");
  await page.keyboard.press("Escape");
  }
  note("page-errors", errors.slice(0, 20));
} catch (error) {
  note("audit-error", String(error instanceof Error ? error.stack : error));
} finally {
  await browser?.close().catch(() => undefined);
  if (child && child.exitCode === null) child.kill("SIGTERM");
}
