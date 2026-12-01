/// <reference lib="dom" />
// 0.5.7 small conveniences (ux/briefs/qol-views-057-brief.md): Home's tabs and the shared views, on the
// built UI and gateway with stand-in engines (no model) and a fixture vault in temporary folders.
//   audit  — every tab × layout at 1280 / 1600 / 1920 and beside a second pane (narrow), with measures
//            (page overflow sideways, clipped names, card widths); frames in <outDir>.
//   check  — card size (measured width changes, kept after a reload, a second view keeps its own), the
//            picture height, table column drag (kept after a reload), the board's column width, the
//            vault card list's size, and no sideways overflow of the page in a narrow pane.
// Usage (from the repository, through ux/run-isolated.sh, after the web and host builds):
//   node scripts/qol-views-check.ts <outDir> [audit|check|both]
// QOL_HOST / QOL_WEB_DIR point at another build (the untouched one, for the "before" frames).
// Prints one PASS/FAIL line per check, writes frames, measures.json and results.json, exits 1 on a failure.
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, type Browser } from "playwright-core";
import type { Folder, HomeView, HomeViews, Provider, UiPrefs, Work } from "@workbench/contracts";
import { makePkmVault } from "./fixtures/pkm-vault.ts";
import { pagePng } from "./fixtures/png.mjs";

const out = resolve(process.argv[2] ?? "qol-views-out");
const phase = (process.argv[3] ?? "both") as "audit" | "check" | "both";
mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "wb-qol-views-"));
const worksDir = mkdtempSync(join(tmpdir(), "wb-qol-views-works-"));
const vault = makePkmVault(mkdtempSync(join(tmpdir(), "wb-qol-views-vault-")));
// A note with a picture beside it, so the vault cards have one to size.
writeFileSync(join(vault, "20. Information (I)", "qol-cover.png"), pagePng(320, 240, [200, 120, 40]));
writeFileSync(join(vault, "20. Information (I)", "그림 있는 메모.md"), "---\ntags:\n  - 그림\n---\n# 그림 있는 메모\n\n![[qol-cover.png]]\n\n카드에 그림이 보이는 메모입니다. 그림 크기를 바꾸면 이 그림이 커지고 작아집니다.\n");
const results: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const measures: Record<string, unknown>[] = [];
const wait = async (what: () => boolean | Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await new Promise((done) => setTimeout(done, 100)); }
  return false;
};

let child: ChildProcess | null = null, browser: Browser | null = null;
const errors: string[] = [];
try {
  child = spawn(process.execPath, [process.env.QOL_HOST ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env, WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve(process.env.QOL_WEB_DIR ?? "apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      // The stand-in keyring (never the owner's): no "비밀 보관함" notice over the frames.
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr!.on("data", (data) => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  const ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(Error("gateway start timeout")), 60_000);
    child!.once("exit", (code) => { clearTimeout(timer); fail(Error(`gateway exited: ${code}`)); });
    createInterface({ input: child!.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${ready.url}${path}`, { method, headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    if (!response.ok) throw Error(`${method} ${path}: ${response.status} ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : null) as T;
  };
  const prefs = async () => (await api<{ prefs: UiPrefs }>("GET", "/api/snapshot")).prefs;
  const savedViews = async () => (await prefs()).homeViews as HomeViews | undefined;

  // ── seed: folders, projects (pictures and not, long names, properties), sessions, documents ──
  await api("PUT", "/api/pkm/vault", { path: vault });
  const folder = (name: string, parentId: string | null = null) => api<Folder>("POST", "/api/folders", { name, parentId });
  const lecture = await folder("강의");
  const term = await folder("2026학년도 2학기 교양 및 전공 강의 자료 모음", lecture.id);
  const research = await folder("연구");
  const admin = await folder("행정");
  type Seed = { title: string; folder: Folder | null; stage?: string; due?: string; importance?: string; tags?: string[]; picture?: [number, number, number]; engines?: Provider[]; preview?: string };
  const day = (offset: number) => { const date = new Date(); date.setDate(date.getDate() + offset); return date.toISOString().slice(0, 10); };
  const project = async (seed: Seed) => {
    const cwd = join(worksDir, seed.title.replace(/[\s/]+/g, "-").slice(0, 60));
    mkdirSync(cwd, { recursive: true });
    const work = await api<Work>("POST", "/api/works", { title: seed.title, cwd, folderId: seed.folder?.id ?? null });
    await api("PATCH", `/api/works/${work.id}`, { title: seed.title, folderId: seed.folder?.id ?? null });
    if (seed.stage) await api("PUT", `/api/projects/${work.id}/stage`, { stage: seed.stage });
    if (seed.due) await api("PUT", `/api/projects/${work.id}/property`, { key: "마감일", values: [seed.due], type: "date" });
    if (seed.importance) await api("PUT", `/api/projects/${work.id}/property`, { key: "중요도", values: [seed.importance], type: "text" });
    if (seed.tags) await api("PUT", `/api/projects/${work.id}/property`, { key: "tags", values: seed.tags, type: "tags" });
    if (seed.picture) {
      writeFileSync(join(cwd, "cover.png"), pagePng(480, 300, seed.picture));
      await api("PUT", `/api/projects/${work.id}/property`, { key: "thumbnail", values: ["cover.png"], type: "text" });
    }
    if (seed.preview) await api("PUT", `/api/projects/${work.id}/property`, { key: "요약", values: [seed.preview], type: "text" });
    for (const provider of seed.engines ?? []) await api("POST", `/api/works/${work.id}/sessions`, { provider, purpose: `${seed.title.slice(0, 12)} 준비`, access: "auto" });
    return { ...work, cwd };
  };
  const works = {
    autumn: await project({ title: "가을 특강", folder: term, stage: "진행중", due: day(1), importance: "높음", tags: ["강의"], picture: [47, 111, 223], engines: ["codex", "claude"] }),
    long: await project({ title: "인문학 글쓰기와 생성형 AI 활용 교수법 연구 — 2026학년도 2학기 공동 연구 과제 최종 보고서 준비", folder: research, stage: "할일", due: day(-1), importance: "높음", tags: ["연구", "글쓰기", "생성형AI", "교수법", "공동연구"], picture: [200, 80, 60], engines: ["claude"] }),
    talk: await project({ title: "학회 발표", folder: research, stage: "진행중", due: day(0), importance: "보통", tags: ["연구"], engines: ["codex"] }),
    budget: await project({ title: "예산 보고", folder: admin, stage: "보류", due: day(9), importance: "낮음", picture: [40, 150, 120], engines: ["codex"] }),
    minutes: await project({ title: "회의록 정리", folder: admin, importance: "보통", engines: ["claude"] }),
    app: await project({ title: "워크벤치 앱", folder: null, stage: "완료", tags: ["코딩"], engines: ["codex", "claude"] }),
    week7: await project({ title: "강의안 7주차", folder: lecture, stage: "진행중", due: day(1), importance: "높음", picture: [150, 90, 200], engines: ["claude"] }),
    alone: await project({ title: "혼자 쓰는 노트", folder: null }),
  };
  for (let index = 1; index <= 9; index += 1) await project({ title: `강의 ${index}주차 자료`, folder: term, stage: index % 3 ? "진행중" : "할일", picture: index % 2 ? [60 + index * 15, 120, 180] : undefined });
  // Documents of several formats.
  const docs: [Work & { cwd: string }, string, string | null][] = [
    [works.autumn, "강의안.md", "# 강의안\n\n가을 특강의 강의안입니다. 첫 시간에는 생성형 AI의 원리를 쉬운 말로 설명합니다.\n"],
    [works.autumn, "참고 자료 목록.txt", "참고 자료\n1. 논문 A\n2. 논문 B\n"],
    [works.long, "인문학 글쓰기와 생성형 AI 활용 교수법 연구 최종 보고서 초안 (공동 연구진 검토용).md", "# 최종 보고서 초안\n\n공동 연구진 검토용 초안입니다.\n"],
    [works.talk, "발표 원고.html", "<h1>발표 원고</h1><p>학회 발표의 원고입니다.</p>"],
    [works.budget, "예산표.xlsx", null],
    [works.week7, "7주차 슬라이드.pptx", null],
    [works.minutes, "회의록.docx", null],
  ];
  for (const [work, name, text] of docs) {
    if (text !== null) writeFileSync(join(work.cwd, name), text);
    else copyFileSync(resolve("scripts/fixtures", name.endsWith(".xlsx") ? "supplies.xlsx" : name.endsWith(".pptx") ? "cover.pptx" : "hello.docx"), join(work.cwd, name));
    await api("POST", `/api/works/${work.id}/artifacts`, { path: name });
  }

  // Views: one per layout in every mode (as a person would add them), so every tab × layout is one press away.
  const view = (id: string, name: string, layout: HomeView["layout"], patch: Partial<HomeView> = {}): HomeView => ({ id, name, layout, filter: "", sort: null, group: null, subgroup: null, fields: null, look: { colors: {}, border: false, tint: 0, heading: false }, collapsed: [], ...patch });
  const homeViews: HomeViews = {
    v: 1,
    modes: {
      now: { views: [view("n-list", "목록", "list", { group: { key: "status" } }), view("n-board", "보드", "board", { group: { key: "status" } }), view("n-proj", "프로젝트별", "list", { group: { key: "project", hideEmpty: true } })], current: "n-list" },
      projects: {
        views: [
          view("p-cards", "카드", "cards", { group: { key: "folder", hideEmpty: true } }),
          view("p-cards2", "카드 둘", "cards"),
          view("p-table", "표", "table", { sort: { key: "activity", dir: "desc" }, fields: ["thumbnail", "stage", "tags", "prop:마감일", "prop:중요도", "sessions", "activity"] }),
          view("p-board", "보드", "board", { group: { key: "stage" }, look: { colors: {}, border: true, tint: 0, heading: false } }),
          view("p-lanes", "마감 × 중요도", "board", { group: { key: "prop:마감일", dates: "period", hideEmpty: true }, subgroup: { key: "prop:중요도" } }),
          view("p-list", "목록", "list", { group: { key: "folder" } }),
          view("p-graph", "그래프", "graph"),
        ],
        current: "p-cards",
      },
      flow: { views: [view("f-cal", "달력", "calendar", { colorBy: "engine" })], current: "f-cal" },
      docs: { views: [view("d-cards", "카드", "cards", { sort: { key: "modified", dir: "desc" } }), view("d-list", "목록", "list", { group: { key: "project", hideEmpty: true } }), view("d-table", "표", "table")], current: "d-cards" },
    },
  };
  await api("PUT", "/api/prefs", { prefs: { onboarding: "done", layoutScope: "global", sidebar: true, theme: "light", startScreen: "home", homeMode: "projects", homeViews } });

  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on("pageerror", (error) => errors.push(error.message));
  const p = page;
  await p.goto(`${ready.url}/?token=${ready.token}`);
  await p.waitForSelector(".home-modes", { timeout: 30_000 });

  /** Home again (the rail's brand is 지금), its list column back on the vault. */
  const goHome = async () => {
    await p.locator(".rail-brand").click();
    await p.locator(".home-modes:visible").first().waitFor({ timeout: 15_000 });
    await p.locator('.nav-rail [data-rail="vault"]').click();
  };
  const MODE_INDEX = { now: 0, projects: 1, flow: 2, docs: 3 } as const;
  const toMode = async (mode: keyof typeof MODE_INDEX, scope = "") => {
    const root = scope ? p.locator(scope) : p;
    if (await root.locator(`.home-modes.mode-${mode}:visible`).count()) return;
    await root.locator(".home-mode-bar:visible").first().locator("[role=radio], [role=tab]").nth(MODE_INDEX[mode]).click();
    await root.locator(`.home-modes.mode-${mode}:visible`).first().waitFor();
  };
  const toView = async (id: string, scope = "") => {
    const tab = p.locator(`${scope} .view-tab[data-view="${id}"]:visible`).first();
    await tab.click();
    await wait(async () => (await tab.getAttribute("aria-selected")) === "true");
    await p.waitForTimeout(400);
  };
  /** What a frame shows that a person would call a bug: the page scrolled sideways, names cut short. */
  const measure = async (label: string, scope = "") =>
    p.evaluate(({ label, scope }) => {
      const root = (scope ? document.querySelector(scope) : document) as ParentNode | null;
      const page = ([...(root?.querySelectorAll<HTMLElement>(".start-view") ?? [])].find((element) => element.offsetParent !== null) ?? document.scrollingElement) as HTMLElement;
      const box = (selector: string) => [...(root?.querySelectorAll<HTMLElement>(selector) ?? [])].map((element) => Math.round(element.getBoundingClientRect().width)).filter((width) => width > 0);
      const clipped = [...(root?.querySelectorAll<HTMLElement>(".work-card-title > span, .doc-tile-name > span, .projects-name, .kanban-card-title, .project-line-title, .doc-line-name, .view-tab, .pkm-card-name") ?? [])].filter((element) => element.offsetParent !== null && element.scrollWidth > element.clientWidth + 1).length;
      const ths = [...(root?.querySelectorAll<HTMLElement>(".projects-table thead th") ?? [])].map((element) => Math.round(element.getBoundingClientRect().width));
      return {
        label,
        pageOverflowX: page ? page.scrollWidth - page.clientWidth : 0,
        docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        clipped,
        workCards: box(".map-grid .work-card").slice(0, 4),
        docTiles: box(".docs-grid .doc-tile").slice(0, 4),
        boardColumns: box(".projects-kanban .kanban-column, .projects-kanban .kanban-column-head").slice(0, 6),
        tableHeads: ths.slice(0, 10),
        tableWrapOverflow: [...(root?.querySelectorAll<HTMLElement>(".projects-table-wrap") ?? [])].map((element) => element.scrollWidth - element.clientWidth).slice(0, 3),
      };
    }, { label, scope });
  const frame = async (name: string, scope = "") => {
    const m = await measure(name, scope);
    measures.push(m);
    await p.screenshot({ path: join(out, `${name}.png`), fullPage: false });
    return m;
  };

  const LAYOUTS: [keyof typeof MODE_INDEX, string, string][] = [
    ["now", "", "now-table"],
    ["now", "n-list", "now-grouped-list"],
    ["now", "n-board", "now-grouped-board"],
    ["projects", "p-cards", "projects-cards"],
    ["projects", "p-table", "projects-table"],
    ["projects", "p-board", "projects-board"],
    ["projects", "p-lanes", "projects-board-lanes"],
    ["projects", "p-list", "projects-list"],
    ["projects", "p-graph", "projects-graph"],
    ["flow", "f-cal", "flow-calendar"],
    ["docs", "d-cards", "docs-cards"],
    ["docs", "d-list", "docs-list"],
    ["docs", "d-table", "docs-table"],
  ];
  const grouped = async (on: boolean, scope = "") => {
    const key = p.locator(`${scope} .now-group-key:visible`).first();
    if ((await key.getAttribute("aria-pressed")) !== String(on)) await key.click();
  };
  const show = async (mode: keyof typeof MODE_INDEX, id: string, scope = "") => {
    await toMode(mode, scope);
    if (mode === "now") await grouped(Boolean(id), scope);
    if (id) await toView(id, scope);
    else await p.waitForTimeout(300);
  };

  if (phase === "audit" || phase === "both") {
    for (const width of [1280, 1600, 1920]) {
      await p.setViewportSize({ width, height: 1000 });
      for (const [mode, id, name] of LAYOUTS) {
        await show(mode, id);
        await frame(`audit-${width}-${name}`);
      }
    }
    // The vault card list (볼트 › a folder) at 1600.
    await p.setViewportSize({ width: 1600, height: 1000 });
    await p.locator('.nav-rail [data-rail="vault"]').click();
    const vaultFolder = p.locator('.vault-row[data-vault-path="20. Information (I)"]');
    await vaultFolder.waitFor({ timeout: 15_000 });
    await vaultFolder.click();
    await p.locator(".pkm-cards .pkm-card").first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    await frame("audit-1600-vault-cards");
    // Beside a second pane. Home is not offered in a split pane (an empty pane offers "이 칸에서 볼
    // 프로젝트"), so a narrow home is a narrow window (1000 px: the content column under 744 px, the
    // container width the panes' narrow rules use); the vault cards are framed in a right pane.
    await goHome();
    await p.setViewportSize({ width: 1000, height: 900 });
    for (const [mode, id, name] of LAYOUTS) {
      await show(mode, id);
      await frame(`audit-1000-narrow-${name}`);
    }
    // The phone width (the same page at 390).
    await p.setViewportSize({ width: 390, height: 844 });
    for (const [mode, id, name] of [["projects", "p-cards", "projects-cards"], ["docs", "d-cards", "docs-cards"], ["projects", "p-table", "projects-table"]] as const) {
      await show(mode, id).catch(() => undefined);
      await frame(`audit-390-${name}`);
    }
    // Last (an empty pane stays behind once split): the vault cards in a right pane.
    await p.setViewportSize({ width: 1600, height: 1000 });
    await goHome();
    await vaultFolder.click({ button: "right" });
    await p.locator(".context-menu [role=menuitem]", { hasText: "오른쪽에 열기" }).click();
    if (await wait(async () => (await p.locator(".panes.two .pane.right .pkm-card").count()) > 0, 10_000)) await frame("audit-1600-pane-right-vault-cards", ".pane.right");
    await p.setViewportSize({ width: 1600, height: 1000 });
  }

  if (phase === "check" || phase === "both") {
    await p.goto(`${ready.url}/?token=${ready.token}`);
    await p.waitForSelector(".home-modes");
    const unfold = async () => {
      const fold = p.locator(".view-fold").first();
      if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click();
    };
    const sizeTool = async () => {
      await unfold();
      await p.locator(".view-tool", { hasText: "크기" }).first().click();
      await p.locator(".view-pop.view-size-pop").waitFor();
    };
    const closePop = () => p.keyboard.press("Escape");
    const cardWidth = (selector: string) => p.locator(selector).first().evaluate((element) => Math.round(element.getBoundingClientRect().width));

    // 1. Card size: 프로젝트 › 카드.
    await show("projects", "p-cards");
    const before = await cardWidth(".map-grid .work-card");
    await frame("after-1600-projects-cards-default");
    // As a person does it: pointer presses where things are (no scrolling into view by the rig).
    const scrollTop = () => p.evaluate(() => [...document.querySelectorAll<HTMLElement>(".start-view")].find((element) => element.offsetParent !== null)?.scrollTop ?? -1);
    const press = async (locator: ReturnType<typeof p.locator>) => { const box = (await locator.boundingBox())!; await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2); };
    const tops = [await scrollTop()];
    await press(p.locator(".view-fold").first());
    await p.waitForTimeout(200);
    tops.push(await scrollTop());
    await press(p.locator(".view-tool", { hasText: "크기" }).first());
    await p.locator(".view-pop.view-size-pop").waitFor();
    await p.waitForTimeout(200);
    tops.push(await scrollTop());
    await press(p.locator(".view-size-pop [role=radio]", { hasText: "크게" }).first());
    await p.waitForTimeout(300);
    tops.push(await scrollTop());
    check("the page does not jump: unfolding 보기, opening 크기, choosing 크게", tops.every((top) => Math.abs(top - tops[0]!) <= 2), `scrollTop ${tops.join(" → ")}`);
    await frame("after-1600-projects-size-menu");
    await closePop();
    const larger = await wait(async () => (await cardWidth(".map-grid .work-card")) > before + 40);
    const afterLarge = await cardWidth(".map-grid .work-card");
    check("카드 크기 '크게': 프로젝트 카드가 넓어진다", larger, `${before} → ${afterLarge}px`);
    await frame("after-1600-projects-cards-large");
    check("…saved in the view", await wait(async () => (await savedViews())?.modes.projects.views.find((entry) => entry.id === "p-cards")?.cardWidth === 300), JSON.stringify((await savedViews())?.modes.projects.views.find((entry) => entry.id === "p-cards")?.cardWidth));
    await p.reload();
    await p.waitForSelector(".home-modes");
    await show("projects", "p-cards");
    const reloaded = await cardWidth(".map-grid .work-card");
    check("…kept after a reload", Math.abs(reloaded - afterLarge) <= 2, `${reloaded}px`);
    await toView("p-cards2");
    const other = await cardWidth(".map-grid .work-card");
    check("a second view of the same tab keeps its own size", Math.abs(other - before) <= 2, `${other}px vs default ${before}px`);
    // Picture height: 글만 hides the pictures, 높게 makes them taller.
    await toView("p-cards");
    const pictureHeight = () => p.locator(".map-grid .project-thumbnail").first().evaluate((element) => Math.round(element.getBoundingClientRect().height)).catch(() => 0);
    const pic0 = await pictureHeight();
    await sizeTool();
    await p.locator(".view-size-pop [role=radio]", { hasText: "높게" }).first().click();
    const taller = await wait(async () => (await pictureHeight()) > pic0 + 20);
    check("그림 높이 '높게': 카드의 그림이 높아진다", taller, `${pic0} → ${await pictureHeight()}px`);
    await p.locator(".view-size-pop [role=radio]", { hasText: "글만" }).first().click();
    check("그림 '글만': 카드에 그림이 없다", await wait(async () => (await p.locator(".map-grid .project-thumbnail").count()) === 0));
    await frame("after-1600-projects-cards-text-only");
    await p.locator(".view-size-pop button", { hasText: "기본 크기로" }).click();
    check("기본 크기로: the card and the picture back to their own", await wait(async () => Math.abs((await cardWidth(".map-grid .work-card")) - before) <= 2 && (await p.locator(".map-grid .project-thumbnail").count()) > 0));
    await closePop();

    // 2. 문서 › 카드: smaller cards, more in a row.
    await show("docs", "d-cards");
    const doc0 = await cardWidth(".docs-grid .doc-tile");
    await sizeTool();
    await p.locator(".view-size-pop [role=radio]", { hasText: "작게" }).first().click();
    await closePop();
    check("문서 카드 '작게': 타일이 좁아진다", await wait(async () => (await cardWidth(".docs-grid .doc-tile")) < doc0 - 20), `${doc0} → ${await cardWidth(".docs-grid .doc-tile")}px`);
    await frame("after-1600-docs-cards-small");

    // 3. Table columns: drag the line after 단계, kept after a reload; double-click fits.
    await show("projects", "p-table");
    const head = (id: string) => p.locator(`.projects-table thead th[data-col="${id}"]`).first();
    const w0 = await head("stage").evaluate((element) => Math.round(element.getBoundingClientRect().width));
    const grip = head("stage").locator(".col-grip");
    const gb = (await grip.boundingBox())!;
    await p.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
    await p.mouse.down();
    for (let step = 1; step <= 6; step += 1) await p.mouse.move(gb.x + gb.width / 2 + step * 20, gb.y + gb.height / 2);
    await p.mouse.up();
    const w1 = await head("stage").evaluate((element) => Math.round(element.getBoundingClientRect().width));
    check("표: 머리 사이 선을 끌면 열이 넓어진다", w1 >= w0 + 80, `${w0} → ${w1}px`);
    check("…saved once in the view", await wait(async () => Boolean((await savedViews())?.modes.projects.views.find((entry) => entry.id === "p-table")?.columnWidths?.stage)), JSON.stringify((await savedViews())?.modes.projects.views.find((entry) => entry.id === "p-table")?.columnWidths));
    await frame("after-1600-projects-table-dragged");
    await p.reload();
    await p.waitForSelector(".home-modes");
    await show("projects", "p-table");
    const w2 = await head("stage").evaluate((element) => Math.round(element.getBoundingClientRect().width));
    check("…kept after a reload", Math.abs(w2 - w1) <= 3, `${w2}px`);
    // Keyboard: Alt+← on the focused head narrows it.
    await head("stage").locator(".col-grip").focus();
    await p.keyboard.press("Alt+ArrowLeft");
    await p.keyboard.press("Alt+ArrowLeft");
    const w3 = await head("stage").evaluate((element) => Math.round(element.getBoundingClientRect().width));
    check("표: Alt+← on the column's line narrows it", w3 < w2 - 10, `${w2} → ${w3}px`);
    await head("stage").locator(".col-grip").dblclick();
    const w4 = await head("stage").evaluate((element) => Math.round(element.getBoundingClientRect().width));
    check("표: double-click on the line fits the column to what it holds", w4 !== w3 && w4 < w1, `${w3} → ${w4}px`);

    // 4. Board: 넓게 widens the columns.
    await show("projects", "p-board");
    const col0 = await cardWidth(".projects-kanban .kanban-column:not(.folded)");
    await sizeTool();
    await p.locator(".view-size-pop [role=radio]", { hasText: "넓게" }).first().click();
    await closePop();
    check("보드 열 '넓게': 열이 넓어진다", await wait(async () => (await cardWidth(".projects-kanban .kanban-column:not(.folded)")) > col0 + 20), `${col0} → ${await cardWidth(".projects-kanban .kanban-column:not(.folded)")}px`);
    await frame("after-1600-projects-board-wide");

    // 5. The vault card list: picture size, kept (this device).
    await p.locator('.nav-rail [data-rail="vault"]').click();
    const vaultFolder = p.locator('.vault-row[data-vault-path="20. Information (I)"]');
    await vaultFolder.waitFor({ timeout: 15_000 });
    await vaultFolder.click();
    await p.locator(".pkm-cards .pkm-card").first().waitFor({ timeout: 15_000 });
    const sizeKey = p.locator(".pkm-size", { hasText: "크기" }).first();
    check("볼트 카드 목록에 '크기' 단추가 있다", (await sizeKey.count()) === 1);
    if (await sizeKey.count()) {
      const thumbWidth = () => p.locator(".pkm-card-thumb").first().evaluate((element) => Math.round(element.getBoundingClientRect().width)).catch(() => 0);
      const thumb0 = await wait(async () => (await thumbWidth()) > 0, 10_000) ? await thumbWidth() : 0;
      await sizeKey.click();
      await p.locator(".view-size-pop [role=radio]", { hasText: "크게" }).first().click();
      check("볼트 카드 그림 '크게': 그림이 커진다", thumb0 > 0 && (await wait(async () => (await thumbWidth()) > thumb0 + 20)), `${thumb0} → ${await thumbWidth()}px`);
      await frame("after-1600-vault-cards-large");
      await p.locator(".view-size-pop [role=radio]", { hasText: "글만" }).first().click();
      check("볼트 카드 '글만': 그림이 없다", await wait(async () => (await p.locator(".pkm-card-thumb").count()) === 0));
      await closePop();
      await frame("after-1600-vault-cards-text-only");
      await p.reload();
      await p.locator(".pkm-cards .pkm-card").first().waitFor({ timeout: 15_000 }).catch(() => undefined);
      check("…kept after a reload", (await p.locator(".pkm-cards .pkm-card").count()) > 0 && (await p.locator(".pkm-card-thumb").count()) === 0);
      await p.locator(".pkm-size").first().click();
      await p.locator(".view-size-pop button", { hasText: "기본 크기로" }).click();
      await closePop();
    }

    // 6. Narrow (1000 px window, see the audit): '아주 크게' cards never wider than the column; the table scrolls in its frame.
    await goHome();
    await p.setViewportSize({ width: 1000, height: 900 });
    await show("projects", "p-cards");
    await sizeTool();
    await p.locator(".view-size-pop [role=radio]", { hasText: "아주 크게" }).first().click();
    await closePop();
    await p.waitForTimeout(300);
    const narrow = await frame("after-1000-narrow-projects-cards-xl");
    const columnWidth = await p.locator(".map-grid:visible").first().evaluate((element) => Math.round(element.getBoundingClientRect().width));
    const xl = await cardWidth(".map-grid .work-card");
    check("narrow: '아주 크게' cards stay inside the column, the page does not scroll sideways", xl <= columnWidth && Number(narrow.pageOverflowX) <= 1, `card ${xl}px, column ${columnWidth}px, overflow ${narrow.pageOverflowX}`);
    await show("projects", "p-table");
    const table = await frame("after-1000-narrow-projects-table");
    check("narrow: the sized table scrolls inside its own frame, not the page", Number(table.pageOverflowX) <= 1, JSON.stringify(table));
    // Phone width: one column.
    await p.setViewportSize({ width: 390, height: 844 });
    await show("projects", "p-cards").catch(() => undefined);
    const phone = await frame("after-390-projects-cards");
    check("phone width: no sideways scroll of the page", Number(phone.pageOverflowX) <= 1 && Number(phone.docOverflowX) <= 1, JSON.stringify(phone));
  }
  check("no browser exceptions", errors.length === 0, errors.join("; "));
} catch (error) {
  check("qol-views scenario", false, String(error instanceof Error ? error.stack : error));
} finally {
  if (browser) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    if (pages[0] && results.some((entry) => !entry.ok)) await pages[0].screenshot({ path: join(out, "failure.png") }).catch(() => undefined);
    await browser.close();
  }
  if (child && child.exitCode === null) { const exited = new Promise<void>((done) => child!.once("exit", () => done())); child.kill("SIGTERM"); await exited; }
  writeFileSync(join(out, "measures.json"), JSON.stringify(measures, null, 2));
  writeFileSync(join(out, "results.json"), JSON.stringify({ results, errors }, null, 2));
  console.log(`${results.filter((entry) => entry.ok).length}/${results.length} passed`);
  if (results.some((entry) => !entry.ok)) process.exitCode = 1;
}
