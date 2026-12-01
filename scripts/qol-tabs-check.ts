/// <reference lib="dom" />
// 0.5.7 qol-tabs: the check of what was made adjustable (and kept) in the other kinds of tabs and the frame.
//   edges:   the side column's and the right sidebar's edges: double-click → their first width; a dragged width kept after reload.
//   pages:   PDF / 쪽 보기 (Hangul, Word): − 맞춤 + at the bottom right, Ctrl + wheel, Ctrl + / 0; kept after reload; a page
//            larger than a narrow pane starts at its left edge (scrolls sideways, nothing cut off on the left).
//   term:    the terminal's text size: Ctrl + / − / 0, kept after reload.
//   reader:  the reader's 가+ / 넓게, kept for the next reading.
//   chat:    설정 › 화면 › 대화 폭: the reading column and input widen on a wide window; a narrow pane keeps its width;
//            the request input grows to two fifths of a tall pane.
//   settings: the settings sheet takes more of a tall window's height, still fits 1280 × 720.
// Change → measured → reload → kept. Captures (light) in <out>. Real parts: the built UI (apps/web/dist with the installed
// office / design bundles copied in) in Chromium, the built gateway, stand-in engines and PTY worker. No outside host.
// Usage (through ux/run-isolated.sh, after the web and host builds): node scripts/qol-tabs-check.ts <out-dir> [edges|pages|term|reader|chat …]
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, type Browser, type Page } from "playwright-core";

const require = createRequire(new URL("../vendor/ieumoffice/package.json", import.meta.url));
const { PDFDocument, StandardFonts } = require("pdf-lib");
const out = resolve(process.argv[2] ?? "qol-tabs-check"); mkdirSync(out, { recursive: true });
const parts = new Set(process.argv.slice(3).length ? process.argv.slice(3) : ["edges", "pages", "term", "reader", "chat", "settings"]);
const dir = mkdtempSync(join(tmpdir(), "wb-qol-tabs-check-"));
const results: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`); };
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const until = async (what: () => Promise<boolean>, timeout = 30_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await what().catch(() => false)) return true; await wait(120); }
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
const NOTE = ["# 강의 노트", "", "```js", "const 아주_긴_변수_이름 = 계산(" + Array.from({ length: 30 }, (_, i) => `값${i}`).join(", ") + ");", "```", "", ...Array.from({ length: 30 }, (_, i) => `${i + 1}. 읽을거리와 과제를 정리한 문단입니다. 한 쪽에 여러 줄이 들어가도록 조금 깁니다.`)].join("\n");

let child: ChildProcess | null = null, browser: Browser | null = null;
try {
  child = spawn(process.execPath, ["apps/host/dist/host.mjs"], { env: { ...process.env,
    WORKBENCH_DATA_DIR: dir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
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
  const work = await api("/api/works", "POST", { title: "강의 준비", cwd: null });
  const chat = await api(`/api/works/${work.id}/sessions`, "POST", { provider: "codex", purpose: "수업 대화" });
  await api(`/api/sessions/${chat.id}/messages`, "POST", { requestId: "check-1", text: "받은 글 보여줘\n\n" + "이번 주 수업에서 다룰 내용을 문단으로 정리합니다. ".repeat(12), refs: [], create: null, mode: "auto" });
  await until(async () => (await api(`/api/sessions/${chat.id}/items`)).items.some((item: { kind: string }) => item.kind === "turnEnd"), 60_000);
  const file = (name: string, bytes: Buffer | string) => { const path = join(work.cwd, name); writeFileSync(path, bytes); return path; };
  const copy = (from: string, name: string) => { copyFileSync(resolve(from), join(work.cwd, name)); return join(work.cwd, name); };
  const docs: Record<string, { id: string }> = {};
  for (const [key, path] of Object.entries({ md: file("강의 노트.md", NOTE), pdf: file("읽기 자료.pdf", await makePdf(3)), docx: copy("scripts/fixtures/hello.docx", "안내문.docx"), hwpx: copy("third_party/skills/hallym-kordoc/core/templates/간이기안문_서식.hwpx", "기안문.hwpx") }))
    docs[key] = await api(`/api/works/${work.id}/artifacts`, "POST", { path });
  const terminal = await api(`/api/workspaces/${work.defaultWorkspaceId}/terminals`, "POST", { requestId: "check-t", label: "터미널", shell: "/bin/sh", args: ["-c", "echo 터미널 글자 크기 검사; exec cat"] });
  const tabs = [
    { id: "chat", workId: work.id, sessionId: chat.id, view: { kind: "work" } },
    ...Object.keys(docs).map((key) => ({ id: key, workId: work.id, sessionId: null, view: { kind: "document", artifactId: docs[key]!.id, proposalId: null } })),
    { id: "term", workId: work.id, sessionId: null, view: { kind: "terminal", terminalId: terminal.id, workspaceId: work.defaultWorkspaceId, label: "터미널" } },
  ];
  const setLayout = async (layout: unknown) => { const { record } = await api("/api/layouts/global"); await api("/api/layouts/global", "PUT", { expectedRevision: record?.revision ?? 0, layout }); };
  const onePane = (active = "chat") => ({ version: 2, focus: "a", panes: [{ ...tabs.find((tab) => tab.id === active)!, id: "a", tabs, activeTabId: active, recentTabIds: [active] }] });
  const prefs = async (extra: Record<string, unknown> = {}) => { const now = ((await api("/api/snapshot")) as { prefs?: Record<string, unknown> }).prefs ?? {}; await api("/api/prefs", "PUT", { prefs: { ...now, onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme: "light", ...extra } }); };
  await setLayout(onePane()); await prefs();

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await context.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), work.id);
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = (name: string) => page.screenshot({ path: join(out, `${name}.png`) });
  const load = async (layout?: unknown) => { if (layout) { await page.goto("about:blank"); await setLayout(layout); } await page.goto(`${ready.url}/?token=${ready.token}`); await page.waitForSelector(".group-tabs [data-tab-index]", { timeout: 60_000, state: "attached" }); await wait(1000); };
  const activate = async (id: string) => {
    await page.evaluate((tab) => document.querySelector<HTMLElement>(`.pane[data-pane-active="true"] [data-tab-id="${tab}"] [role="tab"]`)?.click(), id);
    await page.locator(`.pane[data-pane-active="true"][data-tab="${id}"]`).waitFor({ timeout: 15_000 }).catch(() => undefined);
    await wait(600);
  };
  const width = (selector: string) => page.evaluate((sel) => { const element = document.querySelector<HTMLElement>(sel); return element ? Math.round(element.getBoundingClientRect().width) : null; }, selector);

  if (parts.has("edges")) {
    await load(onePane());
    const edge = page.locator(".side-resize");
    const box = (await edge.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 300); await page.mouse.down(); await page.mouse.move(box.x + 100, box.y + 300, { steps: 8 }); await page.mouse.up();
    await until(async () => Number(await edge.getAttribute("aria-valuenow")) > 300);
    const dragged = Number(await edge.getAttribute("aria-valuenow"));
    await wait(1200); await page.reload(); await page.waitForSelector(".side-resize"); await wait(800);
    const kept = Number(await page.locator(".side-resize").getAttribute("aria-valuenow"));
    check("사이드바 가장자리: 끈 너비가 새로고침 뒤에도 남음", dragged > 300 && kept === dragged, `${dragged} → ${kept}`);
    await page.locator(".side-resize").dblclick();
    await until(async () => Number(await page.locator(".side-resize").getAttribute("aria-valuenow")) === 264);
    const reset = Number(await page.locator(".side-resize").getAttribute("aria-valuenow"));
    await wait(1200); await page.reload(); await page.waitForSelector(".side-resize"); await wait(800);
    check("사이드바 가장자리: 두 번 누르면 처음 너비(264)로, 새로고침 뒤에도", reset === 264 && Number(await page.locator(".side-resize").getAttribute("aria-valuenow")) === 264 && (await width(".sidebar, aside.side, .side-column") ?? 264) > 0, `reset=${reset}`);
    check("사이드바 가장자리에 설명(두 번 누르면 처음 너비)", (await page.locator(".side-resize").getAttribute("title"))?.includes("두 번 누르면") ?? false);
    // The right sidebar.
    await page.locator('.pane[data-pane-active="true"] .transcript').first().click({ position: { x: 40, y: 200 } }).catch(() => undefined);
    await page.keyboard.press("Control+Shift+O");
    const right = page.getByRole("separator", { name: "오른쪽 사이드바 너비" });
    if (await right.waitFor({ timeout: 8000 }).then(() => true, () => false)) {
      // The sidebar slides open: take the edge's place only once it stands still (a grab during the slide starts a text selection).
      let rbox = (await right.boundingBox())!;
      for (let i = 0; i < 20; i += 1) { await wait(150); const next = (await right.boundingBox())!; if (next.x === rbox.x && next.width === rbox.width) break; rbox = next; }
      await wait(300);
      await page.mouse.move(rbox.x + 2, rbox.y + 200); await page.mouse.down(); await page.mouse.move(rbox.x - 120, rbox.y + 200, { steps: 8 }); await page.mouse.up(); await wait(600);
      const widened = Number(await right.getAttribute("aria-valuenow"));
      await shot("right-sidebar-widened");
      await right.dblclick(); await wait(600);
      check("오른쪽 사이드바 가장자리: 끌어 넓힌 뒤 두 번 누르면 처음 너비(280)", widened > 380 && Number(await right.getAttribute("aria-valuenow")) === 280, `${widened} → ${await right.getAttribute("aria-valuenow")}`);
      await page.keyboard.press("Control+Shift+O"); await wait(400);
    } else check("오른쪽 사이드바가 열림", false);
  }

  if (parts.has("pages")) {
    const canvas = () => width('.pane[data-pane-active="true"] .pdf-page canvas');
    const value = () => page.locator('.pane[data-pane-active="true"] .page-zoom-value').textContent();
    await load(onePane("pdf")); await activate("pdf");
    await until(async () => (await canvas() ?? 0) > 100, 30_000);
    const fitted = (await canvas())!;
    await shot("pdf-fit");
    await page.locator('.pane[data-pane-active="true"] .page-zoom').getByRole("button", { name: "확대" }).click();
    await until(async () => (await canvas() ?? 0) > fitted * 1.2);
    const plus = (await canvas())!;
    check("PDF: 오른쪽 아래 + 를 누르면 쪽이 125%로", Math.abs(plus / fitted - 1.25) < 0.02 && await value() === "125%", `${fitted} → ${plus}, ${await value()}`);
    const body = (await page.locator('.pane[data-pane-active="true"] .doc-body').boundingBox())!;
    await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
    await page.keyboard.down("Control"); await page.mouse.wheel(0, -120); await page.keyboard.up("Control");
    await until(async () => (await canvas() ?? 0) > plus * 1.1);
    const wheel = (await canvas())!;
    check("PDF: Ctrl + 휠(위로)이면 한 단계 더 크게(150%)", Math.abs(wheel / fitted - 1.5) < 0.02, `${wheel}, ${await value()}`);
    await shot("pdf-150");
    // At 200% the page (1800px) is wider than the tab: it starts at its left edge and the tab scrolls sideways, nothing cut off.
    await page.keyboard.press("Control+Equal");
    await until(async () => (await canvas() ?? 0) > fitted * 1.9);
    await shot("pdf-200");
    const left = await page.evaluate(() => { const body = document.querySelector<HTMLElement>('.pane[data-pane-active="true"] .doc-body')!; const pageBox = body.querySelector(".pdf-page")!.getBoundingClientRect(); return { pageLeft: Math.round(pageBox.left), bodyLeft: Math.round(body.getBoundingClientRect().left), scroll: body.scrollWidth - body.clientWidth }; });
    check("PDF: 탭보다 넓어진 쪽은 왼쪽 끝부터 보이고 옆으로 넘김", left.pageLeft >= left.bodyLeft && left.scroll > 0, JSON.stringify(left));
    await wait(500); await page.reload(); await page.waitForSelector(".group-tabs [data-tab-index]", { state: "attached" }); await until(async () => (await canvas() ?? 0) > 100, 30_000); await wait(500);
    check("PDF: 고른 크기는 새로고침 뒤에도 그 문서에 남음", await value() === "200%" && Math.abs((await canvas())! / fitted - 2) < 0.02, `${await value()} ${await canvas()}`);
    await page.keyboard.press("Control+0");
    await until(async () => await value() === "맞춤");
    check("PDF: Ctrl + 0 이면 맞춤(처음 크기)", Math.abs((await canvas())! - fitted) <= 1, `${await canvas()} / ${fitted}`);
    await page.keyboard.press("Control+Minus"); await wait(600);
    check("PDF: Ctrl + − 이면 작게(75%)", await value() === "75%", `${await value()}`);
    await page.keyboard.press("Control+0"); await wait(300);
    // Hangul and Word in 쪽 보기.
    for (const id of ["hwpx", "docx"] as const) {
      const img = id === "hwpx" ? '.pane[data-pane-active="true"] .hwpx-page' : '.pane[data-pane-active="true"] .office-page img';
      await activate(id);
      // 쪽 보기 opens first when its pictures exist; else the editor opens and 쪽 보기 is one press away.
      if (!(await until(async () => (await width(img) ?? 0) > 100, 8_000))) await page.locator('.pane[data-pane-active="true"] .doc-header').getByText("쪽 보기", { exact: true }).click().catch(() => undefined);
      const shown = await until(async () => (await width(img) ?? 0) > 100, 30_000);
      if (!shown) { check(`${id}: 쪽 보기가 그려짐`, false, "no page picture"); await shot(`${id}-missing`); continue; }
      const before = (await width(img))!;
      await page.locator('.pane[data-pane-active="true"] .page-zoom').getByRole("button", { name: "확대" }).click();
      await page.locator('.pane[data-pane-active="true"] .page-zoom').getByRole("button", { name: "확대" }).click();
      await wait(500);
      const after = (await width(img))!;
      await shot(`${id}-150`);
      check(`${id === "hwpx" ? "한글" : "워드"} 쪽 보기: + 두 번이면 150%`, Math.abs(after / before - 1.5) < 0.03, `${before} → ${after}`);
      await page.keyboard.press("Control+0"); await wait(300);
    }
    // Beside a second pane at 1280 × 720: the control fits, nothing overflows the pane.
    await page.setViewportSize({ width: 1280, height: 720 });
    const two = { version: 2, focus: "b", panes: [
      { ...tabs[0], id: "a", tabs: [tabs[0]], activeTabId: "chat", recentTabIds: ["chat"] },
      { ...tabs.find((tab) => tab.id === "pdf"), id: "b", tabs: [tabs.find((tab) => tab.id === "pdf")], activeTabId: "pdf", recentTabIds: ["pdf"] }],
      tree: { kind: "split", id: "s0", axis: "horizontal", ratio: 0.5, first: { kind: "pane", id: "a" }, second: { kind: "pane", id: "b" } } };
    await load(two); await wait(1500);
    const control = await page.evaluate(() => { const zoom = document.querySelector<HTMLElement>(".page-zoom"); const pane = zoom?.closest(".pane")?.getBoundingClientRect(); const box = zoom?.getBoundingClientRect(); return box && pane ? { inside: box.left >= pane.left && box.right <= pane.right + 1 && box.bottom <= innerHeight, box: [Math.round(box.left), Math.round(box.right)], pane: [Math.round(pane.left), Math.round(pane.right)] } : null; });
    await shot("1280x720-pdf-beside-chat");
    check("두 칸(1280 × 720): 쪽 크기 단추가 PDF 칸 안에 보임", control?.inside === true, JSON.stringify(control));
    await page.setViewportSize({ width: 1600, height: 900 });
  }

  if (parts.has("term")) {
    await load(onePane("term")); await activate("term");
    const font = () => page.locator('.pane[data-pane-active="true"] section.terminal-view').getAttribute("data-terminal-font");
    // xterm draws on a canvas; the rows it fits in the same height tell the size it really uses (its screen-reader tree has a row per line).
    const cell = () => page.evaluate(() => document.querySelectorAll('.pane[data-pane-active="true"] .xterm-accessibility-tree > div').length);
    await page.locator('.pane[data-pane-active="true"] section.terminal-view[data-terminal-ready="true"]').waitFor({ timeout: 30_000 });
    await page.locator('.pane[data-pane-active="true"] .terminal-surface').click();
    const before = { font: await font(), cell: await cell() };
    await page.keyboard.press("Control+Equal"); await page.keyboard.press("Control+Equal"); await wait(500);
    const larger = { font: await font(), cell: await cell() };
    await shot("terminal-16");
    check("터미널: Ctrl + + 두 번이면 글자 14 → 16 (같은 높이에 줄이 적게 들어감)", before.font === "14" && larger.font === "16" && larger.cell > 0 && larger.cell < before.cell, JSON.stringify({ before, larger }));
    await wait(300); await page.reload(); await page.locator('.pane[data-pane-active="true"] section.terminal-view[data-terminal-ready="true"]').waitFor({ timeout: 30_000 }); await wait(500);
    check("터미널: 새로고침 뒤에도 16", await font() === "16" && await cell() === larger.cell, `${await font()} rows ${await cell()} / ${larger.cell}`);
    await page.locator('.pane[data-pane-active="true"] .terminal-surface').click();
    await page.keyboard.press("Control+0"); await wait(400);
    check("터미널: Ctrl + 0 이면 14", await font() === "14", `${await font()}`);
  }

  if (parts.has("reader")) {
    await load(onePane("md")); await activate("md");
    await wait(1500); await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Alt+5");
    const flow = ".reader-flow";
    if (!(await until(async () => (await width(flow) ?? 0) > 100, 15_000))) { await shot("reader-missing"); check("읽기가 열림 (Alt+5)", false); }
    else {
      const before = { width: await width(flow), font: await page.evaluate(() => getComputedStyle(document.querySelector(".reader-flow p, .reader-flow li, .reader-flow")!).fontSize) };
      await page.getByRole("button", { name: "글자 크게" }).click();
      await page.getByRole("button", { name: "넓게" }).click(); await wait(500);
      const after = { width: await width(flow), font: await page.evaluate(() => getComputedStyle(document.querySelector(".reader-flow p, .reader-flow li, .reader-flow")!).fontSize) };
      await shot("reader-larger-wide");
      const code = await page.evaluate(() => { const pre = document.querySelector<HTMLElement>(".reader-flow pre"); const flow = document.querySelector<HTMLElement>(".reader-flow")!.getBoundingClientRect(); return pre ? { right: Math.round(pre.getBoundingClientRect().right), flowLeft: Math.round(flow.left), column: 1000, wraps: pre.scrollWidth <= pre.clientWidth + 1 } : null; });
      check("읽기: 긴 코드 줄은 쪽 끝에서 잘리지 않고 줄을 바꿈", code?.wraps === true, JSON.stringify(code));
      check("읽기: 가+ 로 글자가 커지고 넓게로 쪽 폭이 760 → 1000", before.width === 760 && after.width === 1000 && parseFloat(after.font) > parseFloat(before.font), JSON.stringify({ before, after }));
      await page.keyboard.press("Escape"); await wait(500);
      await page.keyboard.press("Alt+5"); await until(async () => (await width(flow) ?? 0) > 100, 15_000);
      check("읽기: 다음에 열어도 그 크기와 폭", await width(flow) === 1000 && await page.evaluate(() => getComputedStyle(document.querySelector(".reader-flow p, .reader-flow li, .reader-flow")!).fontSize) === after.font);
      await page.keyboard.press("Escape");
    }
  }

  if (parts.has("chat")) {
    const composer = '.pane[data-pane-active="true"] .composer';
    for (const [setting, expected] of [["normal", 720], ["wide", 880], ["wider", 1040]] as const) {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await prefs({ chatWidth: setting });
      await load(onePane("chat"));
      const shown = await width(composer);
      await shot(`1920x1080-chat-${setting}`);
      check(`대화 폭 ${setting}: 1920 창에서 입력창 ${expected}px`, shown === expected, `${shown}`);
    }
    // The request input on a tall window: a long draft grows past 280px (two fifths of the pane) before it scrolls.
    await prefs({ chatWidth: "normal" });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await load(onePane("chat"));
    const input = page.locator('.pane[data-pane-active="true"] .composer textarea').first();
    await input.click();
    for (let i = 0; i < 25; i++) { await page.keyboard.type(`초안 ${i + 1}번째 줄`); await page.keyboard.press("Shift+Enter"); }
    await wait(300);
    const tall = await input.evaluate((element) => ({ h: Math.round(element.getBoundingClientRect().height), pane: Math.round(element.closest(".pane")!.clientHeight) }));
    await shot("1920x1080-composer-25-lines");
    check("입력창: 1080 높이 창에서 긴 초안은 칸 높이의 2/5까지 커짐(280px 넘게)", tall.h > 280 && tall.h <= Math.round(tall.pane * 0.4) + 1, JSON.stringify(tall));
    await input.fill("");
    await prefs({ chatWidth: "wider" });
    // A narrow pane keeps its own width (no overflow) at 아주 넓게.
    await page.setViewportSize({ width: 1600, height: 900 });
    const two = { version: 2, focus: "a", panes: [
      { ...tabs[0], id: "a", tabs: [tabs[0]], activeTabId: "chat", recentTabIds: ["chat"] },
      { ...tabs.find((tab) => tab.id === "md"), id: "b", tabs: [tabs.find((tab) => tab.id === "md")], activeTabId: "md", recentTabIds: ["md"] }],
      tree: { kind: "split", id: "s0", axis: "horizontal", ratio: 0.5, first: { kind: "pane", id: "a" }, second: { kind: "pane", id: "b" } } };
    await load(two);
    const fit = await page.evaluate(() => { const pane = document.querySelector<HTMLElement>('.pane[data-pane="a"]')!.getBoundingClientRect(); const composer = document.querySelector<HTMLElement>('.pane[data-pane="a"] .composer')!.getBoundingClientRect(); return { pane: [Math.round(pane.left), Math.round(pane.right)], composer: [Math.round(composer.left), Math.round(composer.right)] }; });
    await shot("1600x900-chat-wider-beside-doc");
    check("대화 폭 아주 넓게: 좁은 칸에서는 칸 안에 맞춤(넘치지 않음)", fit.composer[0]! >= fit.pane[0]! && fit.composer[1]! <= fit.pane[1]!, JSON.stringify(fit));
    await prefs({ chatWidth: "normal" });
  }
  if (parts.has("settings")) {
    for (const [w, h, low, high] of [[1280, 720, 680, 688], [1920, 1080, 860, 920]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await load(onePane("chat"));
      await page.keyboard.press("Control+,");
      const sheet = page.locator("dialog.settings-dialog[open]");
      await sheet.waitFor({ timeout: 10_000 });
      await wait(600);
      const box = (await sheet.boundingBox())!;
      await shot(`${w}x${h}-settings`);
      check(`설정 창 높이 ${w} × ${h}: ${low}–${high}px, 창 안에 다 들어옴`, box.height >= low && box.height <= high && box.y >= 0 && box.y + box.height <= h, JSON.stringify({ y: Math.round(box.y), height: Math.round(box.height) }));
      await page.keyboard.press("Escape");
    }
    await page.setViewportSize({ width: 1600, height: 900 });
  }
  // A sandboxed preview frame's own script reading localStorage: also on the untouched 0.5.7 base (before/audit.json page-errors).
  const own = errors.filter((message) => !message.includes("Failed to read the 'localStorage' property"));
  check("페이지 오류 없음 (바탕에도 있던 미리보기 틀의 localStorage 오류는 뺌)", own.length === 0, own.slice(0, 3).join(" | "));
} catch (error) {
  check("검사가 끝까지 돎", false, String(error instanceof Error ? error.stack : error));
} finally {
  await browser?.close().catch(() => undefined);
  if (child && child.exitCode === null) child.kill("SIGTERM");
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
  const failed = results.filter(result => !result.ok).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
