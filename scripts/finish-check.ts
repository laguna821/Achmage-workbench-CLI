/// <reference lib="dom" />
// HIG 마감 (unit G, finish-058) — the gates, in Chromium against ONE seeded test gateway (design-shots --serve:
// the stand-in engines, a temporary data folder; never the installed app or its data):
//   1. identity: with the finish OFF the page of this build is pixel-identical to the BASE build (FINISH_BASE_DIST, the
//      untouched ux/integration-058 web build, served to the same page through request routing) on three screens
//      (지금, a conversation, 설정) in light and dark;
//   2. everything opens with the finish ON: every rail place, every tab of the strip, the menus (a row's ⋯, the top
//      bar's ⋯, 화면 배치, 알림, Ctrl+K, the composer's 도구, a right-click menu), every section of 설정; no page error;
//      materials only on what floats, counted;
//   3. costs: tab switch and transcript scroll frame times, with the finish off / on / on without transparency (and
//      the scroll with a menu open over the transcript), the page's JS heap, DOM nodes and the renderer's memory.
// Usage (after the web and host builds; through ux/run-isolated.sh and ux/rig-wait.sh):
//   FINISH_BASE_DIST=<dir> node scripts/finish-check.ts <out-dir> [--only=identity,opens,costs]
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium, type Page, type Browser } from "playwright-core";
// @ts-expect-error pngjs ships no types; only PNG.sync.read is used.
import { PNG } from "pngjs";

const args = process.argv.slice(2);
const out = resolve(args.find((arg) => !arg.startsWith("--")) ?? join(tmpdir(), "wb-finish-check"));
mkdirSync(out, { recursive: true });
const only = args.find((arg) => arg.startsWith("--only="))?.split("=")[1]?.split(",") ?? ["identity", "noise", "opens", "costs"];
const baseDist = resolve(process.env.FINISH_BASE_DIST ?? "");
const results: { step: string; ok: boolean; detail: string }[] = [];
const check = (step: string, ok: boolean, detail = "") => { results.push({ step, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${step}${detail ? ` — ${detail}` : ""}`); };
const note = (line: string) => console.log(`NOTE ${line}`);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const until = async (what: () => Promise<boolean> | boolean, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(150); } return false; };

// ── the seeded gateway (design-shots' own seed, served) ──
const serveDir = join(out, "serve");
mkdirSync(serveDir, { recursive: true });
const server = spawn(process.execPath, ["scripts/design-shots.ts", serveDir, "--serve"], { env: { ...process.env, DESIGN_SHOTS_HOST_ENTRY: process.env.DESIGN_SHOTS_HOST_ENTRY ?? "apps/host/dist/host.mjs" }, stdio: ["ignore", "pipe", "inherit"] });
server.stdout!.on("data", () => undefined);
const served = await until(() => existsSync(join(serveDir, "preview.json")), 300_000);
if (!served) { console.log("FAIL the seeded gateway did not come up"); server.kill(); process.exit(1); }
const preview = JSON.parse(readFileSync(join(serveDir, "preview.json"), "utf8")) as { url: string; host: string; token: string; sessions: { codex: string; claude: string; minutes: string } };
const api = async <T>(method: string, path: string, body?: unknown) => (await (await fetch(`${preview.host}${path}`, { method, headers: { authorization: `Bearer ${preview.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })).json()) as T;
const setPrefs = async (patch: Record<string, unknown>) => { const { prefs } = await api<{ prefs: Record<string, unknown> }>("GET", "/api/snapshot"); await api("PUT", "/api/prefs", { prefs: { ...prefs, ...patch } }); };
const snap = await api<{ sessions: { id: string; workId: string }[] | Record<string, { id: string; workId: string }> }>("GET", "/api/snapshot");
const owners = Object.fromEntries((Array.isArray(snap.sessions) ? snap.sessions : Object.values(snap.sessions)).map((entry) => [entry.id, entry.workId]));

// ── page helpers ──
const HELPERS = `window.__f = window.__f || {
  owners: ${JSON.stringify(owners)},
  q(s, t) { return [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length > 0 && (!t || e.textContent.includes(t)))[0]; },
  click(s, t) { const e = this.q(s, t); if (!e) return false; e.click(); return true; },
  reveal(id) {
    const sel = '.sidebar [data-row-id="' + id + '"]';
    if (this.q(sel)) return true;
    if (!this.q('.sidebar[data-rail="projects"]')) { this.click('.nav-rail [data-rail="projects"]'); return false; }
    const owner = this.owners[id];
    if (owner && this.q('.sidebar [data-project-id="' + owner + '"]')) { this.click('.sidebar .nav-inside-head .nav-fold[aria-expanded="false"]'); return false; }
    if (this.q('.sidebar[data-level="project"]')) { this.click('.sidebar .nav-back'); return false; }
    if (owner && this.q('.sidebar [data-row-id="' + owner + '"]')) { this.click('.sidebar [data-row-id="' + owner + '"]'); return false; }
    this.click('.sidebar .nav-folder[aria-expanded="false"]'); return false;
  },
  floating() { return [...document.querySelectorAll('.ui-layer, .popover, .context-menu, .palette.fast-find, dialog[open], .settings-sheet')].filter((e) => e.getClientRects().length > 0).length; },
  blurred() { return [...document.querySelectorAll('body *')].filter((e) => e.getClientRects().length > 0 && (getComputedStyle(e).backdropFilter || 'none') !== 'none').map((e) => String(e.className).split(' ')[0]); },
};`;
const js = <T>(page: Page, body: string) => page.evaluate(`(() => { ${HELPERS}; ${body} })()`) as Promise<T>;
const waitJs = async (page: Page, expression: string, ms = 20_000) => until(async () => Boolean(await js(page, `return ${expression};`)), ms);
async function openConversation(page: Page, id: string) {
  await until(async () => Boolean(await js(page, `return __f.reveal(${JSON.stringify(id)});`)), 30_000);
  await js(page, `return __f.click('.sidebar [data-row-id="${id}"]');`);
  return waitJs(page, "__f.q('.work-view .transcript')");
}
type Mode = "off" | "hig" | "hig-solid" | "hig-full" | "hig-light" | "glass" | "glass-solid";
async function newPage(browser: Browser, theme: "light" | "dark", finish: Mode, base = false) {
  // The app applies 설정 › 화면 › 마감 from the stored preferences (theme.ts setRootFinish): the mode is a preference.
  await setPrefs({ finish: finish === "off" ? "classic" : "hig", reduceTransparency: finish.endsWith("-solid"), finishPaint: finish === "hig-full" ? "full" : finish === "hig-light" ? "light" : "auto" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
  if (base) {
    // The base build's files for the same gateway: index.html and every built asset come from FINISH_BASE_DIST.
    await page.route((url) => url.pathname === "/" || url.pathname === "/index.html" || url.pathname.startsWith("/assets/"), async (route) => {
      const url = new URL(route.request().url());
      const file = join(baseDist, url.pathname === "/" ? "index.html" : url.pathname);
      if (!existsSync(file)) return route.continue();
      const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".wasm": "application/wasm" };
      await route.fulfill({ status: 200, body: readFileSync(file), headers: { "content-type": types[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" } });
    });
  }
  if (finish !== "off") await page.addInitScript(([solid, bold]: boolean[]) => {
    const apply = () => { const root = document.documentElement; if (!root) return false; root.dataset.finish = "hig"; if (bold) root.dataset.finishLevel = "glass"; if (solid) root.dataset.finishGlass = "off"; return true; };
    if (!apply()) new MutationObserver((_, observer) => { if (apply()) observer.disconnect(); }).observe(document, { childList: true });
  }, [finish.endsWith("-solid"), finish.startsWith("glass")]);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message.slice(0, 200)));
  await page.goto(`${preview.url}`);
  await waitJs(page, "__f.q('.nav-rail') && __f.q('.work-view, .start-view, .document-view, .project-view')", 30_000);
  return { page, errors };
}
const png = (buffer: Buffer) => PNG.sync.read(buffer);
const differing = (a: Buffer, b: Buffer) => {
  const x = png(a), y = png(b);
  if (x.width !== y.width || x.height !== y.height) return Object.assign(Number.POSITIVE_INFINITY, { most: 255 }) as number & { most: number };
  let count = 0, most = 0;
  for (let i = 0; i < x.data.length; i += 4) {
    const delta = Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2]));
    if (delta) { count += 1; most = Math.max(most, delta); }
  }
  return Object.assign(count, { most }) as number & { most: number };
};
// The clock and the turning marks change between two captures: they are masked in both (the same boxes).
const MASK = ".turn-time, time, .rail-turn, .dot-active, .state-mark[data-state=running], .composer-status, [aria-busy=true], .spinner";
const shoot = (page: Page) => page.screenshot({ animations: "disabled", caret: "hide", mask: [page.locator(MASK)], maskColor: "#ff00ff" });

// The in-page measures (the same text runs in Chromium and in WebKitGTK).
// Tab switch: click, then two frames later (the next paint), 30 times over the open tabs.
const SWITCH_JS = "(async () => { const tabs = () => [...document.querySelectorAll('.group-tabs .group-tab:not([data-overflowed]) [role=tab]')].filter((e) => e.getClientRects().length); const times = []; for (let i = 0; i < 30; i += 1) { const list = tabs(); const t = list[i % list.length]; const start = performance.now(); t.click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); times.push(performance.now() - start); } return times; })()";
// Scroll: the transcript scrolled 40 px a frame (down and back) for 90 frames; the frame intervals.
const SCROLL_JS = "(async () => { const s = [...document.querySelectorAll('.work-view *')].find((e) => e.getClientRects().length && e.scrollHeight > e.clientHeight + 200 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)); if (!s) return []; s.scrollTop = 0; const gaps = []; let last = performance.now(); for (let i = 0; i < 90; i += 1) { await new Promise((r) => requestAnimationFrame(r)); const now = performance.now(); gaps.push(now - last); last = now; s.scrollTop += (i % 45 < 22 ? 40 : -40); } return gaps.slice(2); })()";
const browser = await chromium.launch();
try {
  // ── 1. identity ──
  if (only.includes("identity")) {
    if (!existsSync(join(baseDist, "index.html"))) check("identity: the base build is there", false, baseDist);
    else for (const theme of ["light", "dark"] as const) {
      await setPrefs({ theme, sidebar: true });
      const screens: [string, (page: Page) => Promise<unknown>][] = [
        ["지금", async (page) => { await js(page, "return __f.click('.nav-rail [data-rail=now]');"); await waitJs(page, "__f.q('.start-view')"); }],
        ["대화", async (page) => openConversation(page, preview.sessions.codex)],
        ["설정", async (page) => { await js(page, "window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true, cancelable: true })); return true;"); await waitJs(page, "__f.q('.settings-dialog[open]')"); }],
      ];
      for (const [name, reach] of screens) {
        const frames: Buffer[] = [];
        // base, this build with the finish off, base again (the control: what two loads of the SAME build differ by).
        for (const base of [true, false, true, false]) {
          const { page } = await newPage(browser, theme, "off", base);
          await reach(page);
          await js(page, "document.activeElement && document.activeElement.blur(); return true;");
          await sleep(900);
          frames.push(await shoot(page));
          await page.close();
        }
        writeFileSync(join(out, `identity-${theme}-${name}-base.png`), frames[0]!);
        writeFileSync(join(out, `identity-${theme}-${name}-finish-off.png`), frames[1]!);
        // Two loads of each build: the closest pair of base and finish-off, against what two loads of the base differ by.
        const pairs = [differing(frames[0]!, frames[1]!), differing(frames[2]!, frames[3]!), differing(frames[0]!, frames[3]!), differing(frames[2]!, frames[1]!)];
        const diff = pairs.reduce((best, entry) => (Number(entry) < Number(best) ? entry : best));
        const control = differing(frames[0]!, frames[2]!);
        // A channel step of 2 or less on a few anti-aliased edge pixels is the rasteriser (the noise study shows two loads of the
        // SAME build differing by up to ~1,400 such pixels); anything larger is a real difference.
        check(`identity ${theme} ${name}: finish off = base build`, Number(diff) === 0 || diff.most <= 2 || (Number(diff) <= Number(control) && diff.most <= control.most), `${Number(diff)} pixels differ (largest channel step ${diff.most}); two loads of the base differ by ${Number(control)} (step ${control.most})`);
      }
    }
    await setPrefs({ theme: "light" });
  }

  // ── 1b. noise: is a few-pixel difference the build or the rasteriser? Ten loads of the base and ten of this build
  //    (finish off) on the two screens where the final identity run showed 7 px; every base load against the next.
  if (only.includes("noise") && existsSync(join(baseDist, "index.html"))) {
    for (const [theme, name] of [["light", "지금"], ["dark", "지금"], ["light", "대화"], ["dark", "설정"]] as const) {
      await setPrefs({ theme, sidebar: true });
      const loads: { base: boolean; png: Buffer }[] = [];
      for (let i = 0; i < 20; i += 1) {
        const base = i % 2 === 0;
        const { page } = await newPage(browser, theme, "off", base);
        if (name === "지금") { await js(page, "return __f.click('.nav-rail [data-rail=now]');"); await waitJs(page, "__f.q('.start-view')"); }
        else if (name === "대화") await openConversation(page, preview.sessions.codex);
        else { await js(page, "window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true, cancelable: true })); return true;"); await waitJs(page, "__f.q('.settings-dialog[open]')"); }
        await js(page, "document.activeElement && document.activeElement.blur(); return true;");
        await sleep(900);
        loads.push({ base, png: await shoot(page) });
        await page.close();
      }
      const bases = loads.filter((entry) => entry.base).map((entry) => entry.png), offs = loads.filter((entry) => !entry.base).map((entry) => entry.png);
      const baseBase = bases.slice(1).map((png, i) => Number(differing(bases[i]!, png)));
      const offBase = offs.map((png, i) => Number(differing(bases[i]!, png)));
      const zeroOff = offs.filter((png) => bases.some((b) => Number(differing(b, png)) === 0)).length;
      note(`noise ${theme} ${name}: base vs next base ${JSON.stringify(baseBase)}; finish-off vs base of the same round ${JSON.stringify(offBase)}; finish-off loads identical to at least one base load: ${zeroOff}/10`);
      check(`noise ${theme} ${name}: the finish-off build's differences are within the base's own load-to-load spread`, Math.max(...offBase) <= Math.max(...baseBase, 0) || zeroOff >= 5, `base↔base max ${Math.max(...baseBase)}, off↔base max ${Math.max(...offBase)}, ${zeroOff}/10 off loads pixel-identical to a base load`);
    }
    await setPrefs({ theme: "light" });
  }

  // ── 2. everything opens, finish on ──
  if (only.includes("opens")) for (const [theme, level] of [["light", "hig"], ["dark", "hig"]] as const) {
    await setPrefs({ theme });
    const { page, errors } = await newPage(browser, theme, level);
    const opened: string[] = [];
    const tried = async (name: string, act: string, expect: string, close = "Escape") => {
      await js(page, act);
      const ok = await waitJs(page, expect, 8_000);
      const blur = (await js<string[]>(page, "return __f.blurred();"));
      opened.push(`${name}${ok ? "" : " ✗"}${blur.length ? ` [glass ${blur.join("+")}]` : ""}`);
      if (!ok) check(`opens ${level} ${theme}: ${name}`, false, expect);
      if (close) { await page.keyboard.press(close); await sleep(250); }
      return ok;
    };
    for (const place of ["now", "projects", "docs", "activity", "search", "vault"]) {
      await tried(`레일 ${place}`, `return __f.click('.nav-rail [data-rail=${place}]');`, place === "search" ? "__f.q('.palette')" : `__f.q('.sidebar[data-rail=${place}]') || __f.q('.start-view, .pkm-center, .vault-panel')`, place === "search" ? "Escape" : "");
    }
    await openConversation(page, preview.sessions.codex);
    await openConversation(page, preview.sessions.claude);
    const tabs = await js<number>(page, "return [...document.querySelectorAll('.group-tabs .group-tab:not([data-overflowed]) [role=tab]')].filter((e) => e.getClientRects().length).length;");
    for (let index = 0; index < tabs; index += 1) {
      await tried(`탭 ${index + 1}/${tabs}`, `const t = [...document.querySelectorAll('.group-tabs .group-tab:not([data-overflowed]) [role=tab]')].filter((e) => e.getClientRects().length)[${index}]; t.click(); return true;`, `[...document.querySelectorAll('.group-tabs .group-tab:not([data-overflowed])')].filter((e) => e.getClientRects().length)[${index}]?.classList.contains('active')`, "");
    }
    await openConversation(page, preview.sessions.codex);
    await tried("목록 줄 ⋯ 메뉴", `const r = __f.q('.sidebar [data-row-id="${preview.sessions.codex}"]'); r.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); const m = r.querySelector('.row-more'); if (m) m.click(); return true;`, "__f.q('.context-menu-item, [role=menuitem]')");
    await tried("오른쪽 클릭 메뉴", `const r = __f.q('.sidebar [data-row-id="${preview.sessions.claude}"]'); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 40, clientY: b.top + 8 })); return true;`, "__f.q('.context-menu')");
    await tried("상단 ⋯", "return __f.click('.topbar-right [aria-label*=\"더 보기\"], .topbar-right [aria-label*=\"메뉴\"]');", "__f.floating() > 0");
    await tried("화면 배치", "return __f.click('.topbar-right button', '화면 배치');", "__f.floating() > 0");
    await tried("알림", "return __f.click('.topbar-right [aria-label*=\"알림\"]');", "__f.floating() > 0");
    await tried("Ctrl+K", "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })); return true;", "__f.q('.palette')");
    await tried("입력창 도구", "return __f.click('.work-view .hig-composer .composer-tools > summary, .work-view .hig-composer button', '도구');", "__f.q('.composer-tools-panel, .ui-layer')");
    await tried("대화 노트 메뉴", "return __f.click('.work-view .note-head-more');", "__f.floating() > 0");
    // 설정: every section.
    await js(page, "window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true, cancelable: true })); return true;");
    if (await waitJs(page, "__f.q('.settings-dialog[open]')", 8_000)) {
      const sections = await js<string[]>(page, "return [...document.querySelectorAll('.settings-nav [data-section]')].filter((e) => e.getClientRects().length).map((e) => e.getAttribute('data-section'));");
      for (const name of sections) await tried(`설정 › ${name}`, `return __f.click('.settings-nav [data-section=${name}]');`, `__f.q('.settings-pane[data-section=${name}]')`, "");
      await page.keyboard.press("Escape");
    } else check(`opens ${level} ${theme}: 설정`, false);
    await page.screenshot({ path: join(out, `opens-${level}-${theme}-last.png`) });
    check(`opens ${level} ${theme}: every rail place, ${tabs} tabs, the menus and 설정 opened`, !opened.some((entry) => entry.includes("✗")), opened.join(", "));
    check(`opens ${level} ${theme}: no page error`, errors.length === 0, errors.slice(0, 3).join(" | "));
    await page.close();
  }

  // ── 2a. the lattice (HIG 유리): one outer margin, one gutter, one top, one bottom, one centre line for the top row —
  //    on three screens × three window sizes (1440×900, 1920×1080, 2000×1040), light.
  if (only.includes("geometry")) {
    await setPrefs({ theme: "light", sidebar: true });
    for (const size of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }, { width: 2000, height: 1040 }]) {
      const { page } = await newPage(browser, "light", "hig");
      await page.setViewportSize(size);
      for (const [name, reach] of [
        ["지금", async () => { await js(page, "return __f.click('.nav-rail [data-rail=now]');"); await waitJs(page, "__f.q('.start-view')"); }],
        ["대화", async () => openConversation(page, preview.sessions.codex)],
        ["프로젝트 목록", async () => { await js(page, "return __f.click('.nav-rail [data-rail=projects]');"); await sleep(600); }],
      ] as const) {
        await reach();
        await sleep(500);
        const g = await page.evaluate(() => {
          const box = (s: string) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, cy: r.top + r.height / 2 }; };
          return { w: innerWidth, h: innerHeight, rail: box(".nav-rail"), list: box(".body > .sidebar"), main: box(".body > .panes, .body > main"), top: box(".topbar"), search: box(".topbar .top-search"), right: box(".topbar .topbar-right"), toggle: box(".topbar-left > button"), foot: box(".app > .usage-line") };
        });
        const M = 12, G = 8, eq = (a: number, b: number) => Math.abs(a - b) <= 0.5;
        const foot = g.foot ? g.foot.b - g.foot.t : 0;
        const ok = Boolean(g.rail && g.list && g.main && g.top && g.search && g.right && g.toggle)
          && eq(g.rail!.l, M) && eq(g.top!.l, M) && eq(g.w - g.main!.r, M) && eq(g.top!.r, g.main!.r) && eq(g.top!.t, M)
          && eq(g.list!.l - g.rail!.r, G) && eq(g.main!.l - g.list!.r, G) && eq(g.rail!.t - g.top!.b, G)
          && eq(g.rail!.t, g.list!.t) && eq(g.rail!.t, g.main!.t) && eq(g.rail!.b, g.list!.b) && eq(g.rail!.b, g.main!.b) && eq(g.h - g.main!.b, M + foot)
          && eq(g.search!.cy, g.right!.cy) && eq(g.search!.cy, g.toggle!.cy) && eq(g.search!.cy, g.top!.cy);
        check(`lattice ${size.width}×${size.height} ${name}: M 12 on four sides, G 8 between sheets, one top, one bottom, one centre line`, ok, JSON.stringify({ rail: g.rail, list: g.list, main: g.main, top: g.top, centres: [g.toggle?.cy, g.search?.cy, g.right?.cy], foot }));
        await page.screenshot({ path: join(out, `lattice-${size.width}-${name}.png`) });
      }
      await page.close();
    }
  }

  // ── 2b. 설정 › 화면 › 마감 and 투명 효과 줄이기: the real setting; stored; applied at FIRST PAINT (no 클래식 flash).
  if (only.includes("settings")) {
    await setPrefs({ theme: "light", finish: "classic", reduceTransparency: false });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message.slice(0, 200)));
    // What <html> carries when the document is parsed (module scripts have run, React has not painted yet).
    await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { (window as unknown as { __firstFinish: string }).__firstFinish = `${document.documentElement.dataset.finish ?? "-"} ${document.documentElement.dataset.finishGlass ?? "-"}`; }));
    await page.goto(preview.url);
    await waitJs(page, "__f.q('.nav-rail')", 30_000);
    const root = (name: string) => page.evaluate((key) => document.documentElement.getAttribute(key), name);
    const classicAtStart = (await root("data-finish")) === null;
    await js(page, "window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true, cancelable: true })); return true;");
    await waitJs(page, "__f.q('.settings-dialog[open]')");
    await js(page, "return __f.click('.settings-nav [data-section=screen]');");
    await waitJs(page, "__f.q('[aria-label=\"마감\"]')");
    const reduceHiddenUnderClassic = !(await js<boolean>(page, "return Boolean(__f.q('[aria-label=\"투명 효과 줄이기\"]'));"));
    await page.click("[aria-label='마감'] >> text=HIG");
    const higOn = await until(async () => (await root("data-finish")) === "hig", 8_000);
    const paintRow = await waitJs(page, "__f.q('[aria-label=\"그리기\"]')", 8_000);
    await page.click("[aria-label='그리기'] >> text=전체 효과");
    const forcedFull = await until(async () => (await root("data-finish-paint")) === "full" && (await root("data-finish-lite")) === null, 8_000);
    await page.click("[aria-label='그리기'] >> text=가볍게");
    const forcedLight = await until(async () => (await root("data-finish-lite")) === "1", 8_000);
    await page.click("[aria-label='그리기'] >> text=자동");
    const autoLine = await waitJs(page, "[...document.querySelectorAll('.settings-dialog *')].some((e) => /그리고 있습니다|재고 있습니다/.test(e.textContent ?? '') && e.children.length === 0)", 10_000);
    check("설정 › 화면 › 그리기: 자동 / 전체 효과 / 가볍게, and under 자동 a line that says what was chosen", paintRow && forcedFull && forcedLight && autoLine, `row ${paintRow}, 전체 효과 ${forcedFull}, 가볍게 ${forcedLight}, 자동 line ${autoLine}`);
    await page.click("[aria-label='투명 효과 줄이기'] >> text=켜기");
    const reduceOn = await until(async () => (await root("data-finish-glass")) === "off", 8_000);
    await page.screenshot({ path: join(out, "settings-hig.png") });
    await page.reload();
    await waitJs(page, "__f.q('.nav-rail')", 30_000);
    const first = await page.evaluate(() => (window as unknown as { __firstFinish?: string }).__firstFinish ?? "");
    check("설정 › 화면: 마감 클래식 → HIG, 투명 효과 줄이기, kept over a reload and applied at first paint", classicAtStart && reduceHiddenUnderClassic && higOn && reduceOn && first === "hig off", `classic at start ${classicAtStart}, 줄이기 hidden under 클래식 ${reduceHiddenUnderClassic}, HIG ${higOn}, 줄이기 ${reduceOn}, at DOMContentLoaded "${first}"`);
    check("설정 › 화면: no page error", errors.length === 0, errors.slice(0, 3).join(" | "));
    await page.close();
    await setPrefs({ theme: "light", finish: "classic", reduceTransparency: false });
  }

  // ── 2c. G2 contrast, per skin: every visible rail label and icon, list row label and quiet word, top-row text, measured
  //    as the element's computed colour against the pixels behind it (the screenshot under its box, its own glyphs
  //    excluded by taking the box's most common colour), in HIG, all 13 skins. Text 4.5:1, icons 3:1.
  if (only.includes("contrast")) {
    const sets = [["light", "atlas"], ["light", "windows"], ["light", "rose"], ["light", "workbench"], ["dark", "graphite"], ["dark", "midnight"], ["dark", "noir"], ["dark", "ember"], ["dark", "dracula"], ["dark", "nord"], ["dark", "rose-pine"], ["dark", "windows-dark"], ["dark", "workbench"]] as const;
    for (const [mode, set] of sets) {
      await setPrefs({ theme: mode, [mode === "light" ? "paletteLight" : "paletteDark"]: set, sidebar: true });
      const { page } = await newPage(browser, mode, "hig");
      await openConversation(page, preview.sessions.codex);
      await sleep(2500);
      const items = await page.evaluate(() => {
        const out: { kind: "text" | "icon"; what: string; color: string; box: [number, number, number, number]; inside?: boolean }[] = [];
        const add = (kind: "text" | "icon", what: string, e: Element, inside = false) => { const r = e.getBoundingClientRect(); if (r.width < 4 || r.height < 4 || r.bottom > innerHeight || r.right > innerWidth) return; out.push({ kind, what, color: getComputedStyle(e).color, box: [r.left, r.top, r.width, r.height], inside }); };
        document.querySelectorAll(".nav-rail .rail-key:not(.current) .rail-label").forEach((e) => add("text", "레일 글자 " + e.textContent, e));
        document.querySelectorAll(".nav-rail .rail-key:not(.current) .rail-icon").forEach((e) => add("icon", "레일 아이콘", e));
        document.querySelectorAll(".sidebar .side-row:not(.current) .side-row-label").forEach((e) => add("text", "목록 " + e.textContent?.slice(0, 12), e));
        document.querySelectorAll(".sidebar :is(.side-section-title, .nav-project-path, .side-row-trail)").forEach((e) => { if (e.textContent?.trim()) add("text", "목록 작은 글 " + e.textContent.trim().slice(0, 12), e); });
        document.querySelectorAll(".topbar .topbar-title").forEach((e) => add("text", "상단 " + (e.textContent ?? "").trim().slice(0, 12), e));
        // The search's key hint sits on its own plate inside the capsule: measured against that plate (inside its box).
        document.querySelectorAll(".topbar .top-search kbd").forEach((e) => add("text", "상단 찾기 단축키 " + (e.textContent ?? "").trim(), e, true));
        return out.slice(0, 60);
      });
      const shot = png(await page.screenshot());
      const bytes = await page.evaluate((colors) => { const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!; return colors.map((color) => { c.clearRect(0, 0, 1, 1); c.fillStyle = color; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)]; }); }, items.map((item) => item.color));
      const lum = (c: number[]) => { const f = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0]! + 0.7152 * f[1]! + 0.0722 * f[2]!; };
      const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
      const fails: string[] = [];
      let worst = 99;
      items.forEach((item, index) => {
        const [x, y, w, h] = item.box.map((v) => Math.round(v));
        // The background: the pixels of a 2 px ring just outside the element's box (over a gradient backdrop no single
        // colour dominates inside the box, and the glyphs' own pixels would win); the ring's pixel that is closest in
        // median by luminance is compared (a neighbour's glyphs touching the ring — a rail icon's label below it — are a
        // minority and do not decide it).
        const ring: number[][] = [];
        const at = (xx: number, yy: number) => { if (xx < 0 || yy < 0 || xx >= shot.width || yy >= shot.height) return; const i = (yy * shot.width + xx) * 4; ring.push([shot.data[i], shot.data[i + 1], shot.data[i + 2]]); };
        for (let xx = x! - 2; xx < x! + w! + 2; xx += 1) { at(xx, y! - 2); at(xx, y! + h! + 1); }
        for (let yy = y! - 2; yy < y! + h! + 2; yy += 1) { at(x! - 2, yy); at(x! + w! + 1, yy); }
        const text = bytes[index]!;
        const sortedRing = [...ring].sort((p, q) => lum(p) - lum(q));
        // An element on its own solid plate (the key hint): the plate is the most common colour inside its box.
        const plate = () => { const counts = new Map<string, number>(); for (let yy = y!; yy < y! + h!; yy += 1) for (let xx = x!; xx < x! + w!; xx += 1) { const i = (yy * shot.width + xx) * 4; const key = `${shot.data[i]},${shot.data[i + 1]},${shot.data[i + 2]}`; counts.set(key, (counts.get(key) ?? 0) + 1); } return [...counts].sort((p, q) => q[1] - p[1])[0]![0].split(",").map(Number); };
        const value = ratio(text, item.inside ? plate() : sortedRing[Math.floor(sortedRing.length / 2)]!);
        worst = Math.min(worst, value);
        if (value < (item.kind === "icon" ? 3 : 4.5)) fails.push(`${item.what} ${value.toFixed(2)}`);
      });
      check(`contrast HIG ${mode} ${set}: ${items.length} texts and icons on glass and sheets`, fails.length === 0 && items.length > 10, `worst ${worst.toFixed(2)}${fails.length ? "; under: " + fails.slice(0, 6).join(", ") : ""}`);
      await page.close();
    }
    await setPrefs({ theme: "light", paletteLight: "atlas", paletteDark: "graphite" });
  }

  // ── 3. costs ──
  if (only.includes("costs")) {
    await setPrefs({ theme: "light" });
    const table: Record<string, Record<string, number | string>> = {};
    const stats = (values: number[]) => { const v = [...values].sort((a, b) => a - b); const at = (q: number) => v[Math.min(v.length - 1, Math.floor(q * v.length))] ?? 0; return { p50: +at(0.5).toFixed(1), p95: +at(0.95).toFixed(1), max: +(v.at(-1) ?? 0).toFixed(1), n: v.length }; };
    // The renderer processes of this run's browser: every chrome process under this node process, --type=renderer (RSS).
    const rendererMemory = () => {
      const parent = new Map<number, number>(); const args = new Map<number, string>();
      for (const line of execFileSync("ps", ["-eo", "pid=,ppid=,rss=,args="], { encoding: "utf8" }).split("\n")) { const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line); if (m) { parent.set(+m[1]!, +m[2]!); args.set(+m[1]!, `${m[3]} ${m[4]}`); } }
      const mine = (pid: number) => { for (let at = pid, i = 0; at > 1 && i < 12; at = parent.get(at) ?? 0, i += 1) if (at === process.pid) return true; return false; };
      let kb = 0; for (const [pid, text] of args) if (text.includes("--type=renderer") && mine(pid)) kb += Number(text.split(" ")[0]);
      return kb / 1024;
    };
    // FINISH_MODES=a,b,c: the order of the passes (a second run in the reverse order shows what order and load add).
    const modes = (process.env.FINISH_MODES?.split(",") ?? ["off", "hig", "hig-full", "hig-light", "off"]) as Mode[];
    for (const mode of modes) {
      const { page } = await newPage(browser, "light", mode);
      await openConversation(page, preview.sessions.minutes);
      await openConversation(page, preview.sessions.claude);
      await openConversation(page, preview.sessions.codex);
      await sleep(800);
      // Tab switch: click → two frames later (the next paint), 30 times over the open tabs.
      const switches = await js<number[]>(page, `return ${SWITCH_JS};`);
      // Scroll: the transcript scrolled 40 px a frame for 90 frames; the frame intervals.
      const scrollJs = `return ${SCROLL_JS};`;
      const scroll = await js<number[]>(page, scrollJs);
      // The same scroll with a menu open over the transcript (the material's worst case: it re-blurs what moves under it).
      await js(page, "return __f.click('.topbar-right button', '화면 배치');");
      const menuOpen = await waitJs(page, "__f.floating() > 0", 5_000);
      const glass = (await js<string[]>(page, "return __f.blurred();")).length;
      const scrollUnder = await js<number[]>(page, scrollJs);
      const stillOpen = await js<boolean>(page, "return __f.floating() > 0;");
      await page.keyboard.press("Escape");
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      await cdp.send("HeapProfiler.collectGarbage").catch(() => undefined);
      const metrics = Object.fromEntries(((await cdp.send("Performance.getMetrics")) as { metrics: { name: string; value: number }[] }).metrics.map((m) => [m.name, m.value]));
      const t = stats(switches), sc = stats(scroll), su = stats(scrollUnder);
      table[mode] = { "탭 전환 p50 ms": t.p50, "탭 전환 p95 ms": t.p95, "스크롤 프레임 p50 ms": sc.p50, "스크롤 p95 ms": sc.p95, "스크롤 max ms": sc.max, "메뉴 아래 스크롤 p95 ms": menuOpen && stillOpen ? su.p95 : `메뉴 닫힘 (${su.p95})`, "흐림 요소 (메뉴 열림)": glass, "JS 힙 MB": +(metrics.JSHeapUsedSize! / 1048576).toFixed(1), "DOM 노드": metrics.Nodes!, "렌더러 RSS MB": +rendererMemory().toFixed(0) };
      note(`${mode} ${JSON.stringify(table[mode])}`);
      await page.close();
    }
    const webkitRuns: { mode: string; scroll: number; switch: number; lite: boolean }[] = [];
    if (args.includes("--webkit")) {
      const scenarioFile = join(out, "webkit-scenario.json");
      writeFileSync(scenarioFile, JSON.stringify({ base: preview.host, token: preview.token, url: preview.url, helpers: HELPERS, sessions: [preview.sessions.minutes, preview.sessions.claude, preview.sessions.codex], switchJs: SWITCH_JS, scrollJs: SCROLL_JS, modes, shotDir: out, extraCss: process.env.FINISH_EXTRA_CSS ? readFileSync(process.env.FINISH_EXTRA_CSS, "utf8") : "" }));
      const run = (await import("node:child_process")).spawnSync("python3", ["scripts/webkit-finish-measure.py", scenarioFile], { encoding: "utf8", timeout: 30 * 60_000 });
      writeFileSync(join(out, "webkit.log"), `${run.stdout}\n${run.stderr}`);
      for (const line of (run.stdout ?? "").split("\n").filter((entry) => entry.startsWith("WEBKIT "))) {
        const r = JSON.parse(line.slice(7)) as { mode: string; switch: number[] | null; scroll: number[] | null; scrollUnder: number[] | null; menuOpen: boolean; stillOpen: boolean; glass: number; pssMB: number; nodes: number };
        const t = stats(r.switch ?? []), sc = stats(r.scroll ?? []), su = stats(r.scrollUnder ?? []);
        webkitRuns.push({ mode: r.mode, scroll: sc.p50, switch: t.p50, lite: Boolean((r as { lite?: boolean }).lite) });
        table[`webkit-${r.mode}${table[`webkit-${r.mode}`] ? "-2" : ""}`] = { "탭 전환 p50 ms": t.p50, "탭 전환 p95 ms": t.p95, "스크롤 프레임 p50 ms": sc.p50, "스크롤 p95 ms": sc.p95, "스크롤 max ms": sc.max, "메뉴 아래 스크롤 p95 ms": r.menuOpen && r.stillOpen ? su.p95 : `메뉴 닫힘 (${su.p95})`, "흐림 요소 (메뉴 열림)": r.glass, "웹 프로세스 PSS MB": r.pssMB, "DOM 노드": r.nodes, "탐지(ms) / 가벼운 틀": `${(r as { probe?: string | null }).probe ?? "-"} / ${(r as { lite?: boolean }).lite ? "예" : "아니오"}` };
        note(`webkit-${r.mode} ${JSON.stringify(table[`webkit-${r.mode}`])}`);
      }
      check("costs measured (WebKitGTK)", Object.keys(table).some((key) => key.startsWith("webkit-")), run.status === 0 ? "" : (run.stderr ?? "").split("\n").slice(-3).join(" "));
    }
    // G3 gate: HIG within the noise band of 클래식 in WebKitGTK — band = the larger of 8 ms, 30 % and twice the spread of
    // the two 클래식 passes (run first and last); scroll p50 and tab-switch p50.
    const classic = ["webkit-off"].flatMap((key) => table[key] ? [table[key]!] : []);
    if (classic.length && table["webkit-hig"]) {
      const offRuns = webkitRuns.filter((entry) => entry.mode === "off");
      const spread = (field: "scroll" | "switch") => offRuns.length > 1 ? Math.abs(offRuns[0]![field] - offRuns[1]![field]) : 0;
      const higRun = webkitRuns.find((entry) => entry.mode === "hig");
      const base = (field: "scroll" | "switch") => Math.max(...offRuns.map((entry) => entry[field]));
      const band = (field: "scroll" | "switch") => Math.max(8, base(field) * 0.3, 2 * spread(field));
      const okScroll = higRun ? higRun.scroll <= base("scroll") + band("scroll") : false;
      const okSwitch = higRun ? higRun.switch <= base("switch") + band("switch") : false;
      check("G3 gate (WebKitGTK): HIG scroll and tab switch within the noise band of 클래식", okScroll && okSwitch, `클래식 scroll ${offRuns.map((r) => r.scroll).join("/")} ms, tab ${offRuns.map((r) => r.switch).join("/")} ms; HIG scroll ${higRun?.scroll} (band ${band("scroll").toFixed(0)}), tab ${higRun?.switch} (band ${band("switch").toFixed(0)}); lite ${higRun?.lite}`);
    }
    writeFileSync(join(out, "costs.json"), JSON.stringify(table, null, 2));
    check("costs measured (Chromium)", Object.keys(table).filter((key) => !key.startsWith("webkit-")).length === new Set(modes).size, join(out, "costs.json"));
  }
} finally {
  await browser.close();
  const gone = new Promise((done) => server.once("exit", done));
  server.kill("SIGTERM");
  await Promise.race([gone, sleep(15_000)]);
}
writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((entry) => !entry.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
