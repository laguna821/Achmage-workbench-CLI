/// <reference lib="dom" />
// Search 0.5.7: the built web UI + the real gateway + the real Rust worker over a generated corpus.
// Korean is typed with the browser's own IME path (CDP Input.imeSetComposition / Input.insertText:
// Chromium raises compositionstart/update/end and input events with isComposing exactly as for an
// OS input method), English with real key presses. Per keystroke it records the search requests
// the page sent and when (and whether) the list changed. Then the indexing state, "show all" of a
// group and the two search styles (when the build has them). Captures go to <out>.
// Usage: WORKBENCH_SEARCH_WORKER_BIN=... node scripts/search-057-check.ts <out> [--investigate]
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import type { SearchPage, Session, Work } from "@workbench/contracts";
import { Store } from "../apps/host/src/store.ts";
import { put } from "../apps/host/src/vault-fixture.ts";
import { generateCorpus } from "../apps/host/src/search-corpus.ts";

const out = resolve(process.argv[2] ?? "search-057-check"); mkdirSync(out, { recursive: true });
const investigate = process.argv.includes("--investigate");
const results: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`); };
const corpus = generateCorpus({ notes: Number(process.env.SEARCH_RIG_NOTES ?? (investigate ? 400 : 2500)), messages: 400 });
const dir = mkdtempSync(join(tmpdir(), "wb-search-057-")), vault = join(dir, "vault");
const now = Date.now();
const store = new Store(join(dir, "state.sqlite"));
for (const entry of corpus.works) {
  const work: Work = { id: entry.id, title: entry.title, titleSource: "user", folderId: null, cwd: join(dir, "works", entry.id), cwdManaged: false,
    activeSessionId: null, pinned: false, sort: 0, archivedAt: null, createdAt: now - 86_400_000, updatedAt: now - 86_400_000 };
  mkdirSync(work.cwd, { recursive: true }); store.saveWork(work);
}
let clock = now - 80_000_000;
for (const entry of corpus.sessions) {
  const session: Session = { id: entry.id, workId: entry.workId, provider: "codex", hostId: "fixture", nativeSessionId: null, purpose: entry.purpose,
    purposeSource: "user", model: null, effort: null, engineModel: null, engineEffort: null, preview: null, previewAt: null, status: "idle", activity: null,
    lastError: null, pinned: false, sort: 0, archivedAt: entry.archived ? now - 1000 : null, seenAt: now, unread: false, queued: [], access: null, context: null,
    createdAt: clock, updatedAt: clock };
  store.saveSession(session);
  for (const message of entry.messages) {
    clock += 1000;
    store.saveItem(entry.id, message.kind === "user" ? { kind: "user", id: message.id, text: message.text, at: clock } : { kind: "assistant", id: message.id, text: message.text, streaming: false, at: clock });
  }
}
put(vault, ".obsidian/app.json", "{}");
put(vault, ".obsidian/plugins/notebook-navigator/data.json", JSON.stringify({ vaultProfile: "default", vaultProfiles: [{ id: "default", hiddenFolders: corpus.hiddenFolders }] }));
for (const note of corpus.notes) put(vault, note.path, note.text);
// Words for the typing sequences (ㄱ → 거 → 검 → 검ㅅ → 검새 → 검색; 가 → 강 → 강의).
put(vault, "50. 찾기/검색 기록.md", "# 검색 기록\n\n도서관 검색 방법을 정리했습니다. 검색어를 바꿔 가며 찾습니다.\n");
put(vault, "50. 찾기/검토 회의.md", "# 검토 회의\n\n초안 검토를 마쳤습니다.\n");
put(vault, "50. 찾기/거울 수업.md", "# 거울 수업\n\n거울 앞에서 발표 연습.\n");
put(vault, "50. 찾기/강의 계획서.md", "# 강의 계획서\n\n이번 학기 강의 일정.\n");
put(vault, "50. 찾기/가방 목록.md", "# 가방 목록\n\n가방에 넣을 것.\n");
put(vault, "50. 찾기/새 학기.md", "# 새 학기\n\n새 학기 준비.\n");
put(vault, "50. 찾기/lecture notes.md", "# Lecture notes\n\nlecture planning and lectern.\n");
// The two styles on one query (포트폴리오평가): both put the heading first; the two body notes swap places (see the check),
// and the long note's further places come as extra excerpts in the relevance style.
const words = (n: number) => Array.from({ length: n }, (_, i) => `문장${i}`).join(" ");
put(vault, "50. 찾기/평가 안내.md", "# 평가 안내\n\n## 포트폴리오평가 방법\n\n수업 끝에 모읍니다.\n");
put(vault, "50. 찾기/자주 나오는 메모.md", `첫째 포트폴리오평가 기준을 적습니다. ${words(60)}\n\n둘째 포트폴리오평가 일정입니다. ${words(60)}\n\n셋째 포트폴리오평가 사례를 봅니다.\n`);
put(vault, "50. 찾기/한 번 나오는 메모.md", `오늘 포트폴리오평가 이야기를 잠깐 했습니다. ${words(20)}\n`);
const age = (path: string, days: number) => { const at = Date.now() / 1000 - days * 86_400; utimesSync(join(vault, path), at, at); };
age("50. 찾기/평가 안내.md", 60); age("50. 찾기/자주 나오는 메모.md", 30); age("50. 찾기/한 번 나오는 메모.md", 0);
store.setMeta("pkm.vault", vault);
store.setMeta("ui.prefs", JSON.stringify({ onboarding: "done", startScreen: "last" }));
store.close();

type Step = { label: string; field: string; sent: string[]; changedMs: number | null; shownQuery: string | null; entries: number; first: string; focused: string };
let child: ChildProcess | null = null, browser: Browser | null = null, page: Page | null = null;
const errors: string[] = [];
const report: Record<string, unknown> = {};
try {
  child = spawn(process.execPath, ["apps/host/dist/host.mjs"], { env: { ...process.env, WORKBENCH_DATA_DIR: dir, WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
    WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"), WORKBENCH_VAULT_SUGGEST: "" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stderr!.on("data", (data) => appendFileSync(join(out, "host.log"), data));
  const ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timeout = setTimeout(() => fail(Error("gateway start timeout")), 60_000);
    child!.once("exit", (code) => { clearTimeout(timeout); fail(Error(`gateway exited: ${code}`)); });
    createInterface({ input: child!.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timeout); done(JSON.parse(line.slice(16))); } });
  });
  const api = async <T,>(path: string): Promise<T> => { const r = await fetch(`${ready.url}${path}`, { headers: { authorization: `Bearer ${ready.token}` } }); if (!r.ok) throw Error(`${path}: ${r.status}`); return r.json() as Promise<T>; };
  browser = await chromium.launch({ ...(process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {}) });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: "ko-KR" });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const w = window as unknown as { __sent: { at: number; q: string }[]; __events: string[] };
    w.__sent = []; w.__events = [];
    const original = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/api/search?")) w.__sent.push({ at: performance.now(), q: new URL(url, location.href).searchParams.get("q") ?? "" });
      return original(input, init);
    };
    for (const type of ["compositionstart", "compositionupdate", "compositionend"]) document.addEventListener(type, (event) => w.__events.push(`${type}:${(event as CompositionEvent).data}`), true);
  });
  await page.goto(`${ready.url}/?token=${ready.token}`);
  await page.waitForSelector(".sidebar", { timeout: 30_000 });
  const cdp: CDPSession = await page.context().newCDPSession(page);

  /** One keystroke's worth of input, then: the requests sent, and when the list showed something new (or not within 1.5 s). */
  const step = async (label: string, field: string, act: () => Promise<unknown>, expect?: string): Promise<Step> => {
    await page!.evaluate(() => {
      const w = window as unknown as { __mark: { t0: number; changed: number | null; sentFrom: number }; __sent: unknown[]; __observer?: MutationObserver };
      w.__observer?.disconnect();
      const list = document.querySelector(".palette-list");
      const before = list?.textContent ?? "";
      w.__mark = { t0: performance.now(), changed: null, sentFrom: w.__sent.length };
      if (list) {
        w.__observer = new MutationObserver(() => { if (w.__mark.changed === null && (list.textContent ?? "") !== before) w.__mark.changed = performance.now() - w.__mark.t0; });
        w.__observer.observe(list, { childList: true, subtree: true, characterData: true });
      }
    });
    await act();
    // Settled: the answer for the expected text is shown, or the list changed and is not busy, or 1.5 s passed.
    await page!.waitForFunction((expect) => {
      const w = window as unknown as { __mark: { t0: number; changed: number | null } };
      const busy = document.querySelector(".palette-list")?.getAttribute("aria-busy") === "true";
      const shown = document.querySelector<HTMLElement>(".search-summary")?.dataset.searchQuery;
      return (expect !== null && shown === expect && !busy) || (expect === null && w.__mark.changed !== null && !busy) || performance.now() - w.__mark.t0 > 1500;
    }, expect ?? null, { polling: 20 });
    return page!.evaluate(({ label, field }) => {
      const w = window as unknown as { __mark: { t0: number; changed: number | null; sentFrom: number }; __sent: { at: number; q: string }[] };
      const entries = [...document.querySelectorAll(".palette-entry.kind-note, .palette-entry.kind-hit, .palette-entry.kind-doc")];
      return { label, field, sent: w.__sent.slice(w.__mark.sentFrom).map((s) => s.q), changedMs: w.__mark.changed === null ? null : Math.round(w.__mark.changed),
        shownQuery: document.querySelector<HTMLElement>(".search-summary")?.dataset.searchQuery ?? null, entries: entries.length,
        first: (entries[0]?.querySelector(".palette-title")?.textContent ?? "").slice(0, 40),
        focused: (document.querySelector(".palette-entry.focused .palette-title")?.textContent ?? "").slice(0, 40) };
    }, { label, field });
  };
  const compose = (text: string) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  const commit = (text: string) => cdp.send("Input.insertText", { text });
  const openPalette = async () => {
    if (await page!.locator(".palette").count()) await page!.keyboard.press("Escape");
    await page!.keyboard.press("Control+k");
    await page!.locator(".palette-input input").waitFor();
    await page!.locator(".palette-input input").focus();
  };
  const field = () => page!.locator(".palette-input input");
  const settle = (query: string) => page!.waitForFunction((q) => document.querySelector<HTMLElement>(".search-summary")?.dataset.searchQuery === q
    && document.querySelector(".palette-list")?.getAttribute("aria-busy") === "false", query, { timeout: 20_000 });
  const table = (rows: Step[]) => console.table(rows.map(({ label, sent, changedMs, shownQuery, entries, focused }) => ({ label, sent: sent.join(" | "), changedMs, shownQuery, entries, focused })));

  // ── while the index fills (right after start) ─────────────────────────────────────────────
  if (!investigate) {
    await openPalette();
    await field().fill("공통표식어");
    const seen = await page.waitForSelector(".search-indexing", { timeout: 3000 }).then(() => true, () => false);
    const banner = seen ? await page.locator(".search-indexing").innerText() : null;
    if (seen) await page.screenshot({ path: join(out, "indexing.png") });
    await page.waitForSelector(".search-indexing", { state: "detached", timeout: 60_000 });
    await settle("공통표식어");
    const finalTotal = await page.locator(".search-total").innerText();
    report.indexing = { seen, banner, finalTotal };
    check("indexing: the list says it is not complete yet, then refills when done", !seen || (/색인 중 … 지금까지 [\d,]+건/.test(banner ?? "") && /아직 다 찾은 것이 아닙니다/.test(banner ?? "")),
      seen ? `${banner} → ${finalTotal}` : "the index was ready before the page (not seen)");
  }

  await api("/api/search?q=준비&legacy=0"); // strict: the corpus is indexed before typing is measured
  const korean: Step[] = [];
  await openPalette();
  korean.push(await step("ㄱ", "palette", () => compose("ㄱ")));
  korean.push(await step("거", "palette", () => compose("거"), investigate ? undefined : "거"));
  korean.push(await step("검", "palette", () => compose("검"), investigate ? undefined : "검"));
  korean.push(await step("검ㅅ", "palette", async () => { await commit("검"); await compose("ㅅ"); }, investigate ? undefined : "검"));
  korean.push(await step("검새", "palette", () => compose("새"), investigate ? undefined : "검새"));
  await page.screenshot({ path: join(out, "korean-composing.png") });
  korean.push(await step("검색", "palette", () => compose("색"), investigate ? undefined : "검색"));
  const beforeEnter = await page.evaluate(() => document.querySelector(".palette-entry.focused .palette-title")?.textContent ?? "");
  korean.push(await step("Enter (조합 끝내기: IME가 글자를 확정)", "palette", () => commit("색"), investigate ? undefined : "검색"));
  const afterEnter = await page.evaluate(() => document.querySelector(".palette-entry.focused .palette-title")?.textContent ?? "");
  report.korean = korean; report.compositionEvents = await page.evaluate(() => (window as unknown as { __events: string[] }).__events.splice(0));
  await page.screenshot({ path: join(out, "korean-committed.png") });
  table(korean);
  if (!investigate) {
    // 검ㅅ is searched as 검 (the lone ㅅ left out): the same search, so nothing new is sent and the list stays.
    check("Korean: a request for every new text while composing (거 검 검새 검색); none for a lone ㄱ or for 검ㅅ (= 검)",
      korean[0]!.sent.length === 0 && korean[3]!.sent.length === 0 && [1, 2, 4, 5].every((n) => korean[n]!.sent.length >= 1),
      korean.map((row) => `${row.label}:${row.sent.join("/")}`).join(" "));
    check("Korean: the list shows results while composing (검, 검ㅅ, 검새, 검색 non-empty)", korean.slice(2, 6).every((row) => row.entries > 0 && row.shownQuery !== null),
      korean.map((row) => `${row.label}=${row.entries}`).join(" "));
    check("Korean: the list does not empty on the way (검새 keeps results)", korean[4]!.entries > 0, `${korean[4]!.entries}`);
    check("Enter while composing commits and keeps the first result selected", beforeEnter !== "" && beforeEnter === afterEnter, `${beforeEnter} → ${afterEnter}`);
    await page.keyboard.press("Enter");
    const opened = await page.locator(".palette").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
    check("a second Enter opens the selected result", opened);
    await page.screenshot({ path: join(out, "korean-enter-opened.png") });
  }

  const korean2: Step[] = [];
  await openPalette();
  for (const [label, act, shown] of [["가", () => compose("가"), "가"], ["강", () => compose("강"), "강"], ["강ㅇ", async () => { await commit("강"); await compose("ㅇ"); }, "강"],
    ["강으", () => compose("으"), "강으"], ["강의", () => compose("의"), "강의"]] as const) {
    korean2.push(await step(label, "palette", act, investigate ? undefined : shown));
  }
  await commit("의");
  report.korean2 = korean2;
  table(korean2);
  if (!investigate) check("가 → 강 → 강ㅇ → 강으 → 강의: the list never empties on the way", korean2.slice(1).every((row) => row.entries > 0), korean2.map((row) => `${row.label}=${row.entries}`).join(" "));

  const english: Step[] = [];
  await openPalette();
  for (const [n, letter] of [..."lecture"].entries()) english.push(await step(letter, "palette", () => page!.keyboard.type(letter), investigate ? undefined : "lecture".slice(0, n + 1)));
  report.english = english;
  table(english);
  if (!investigate) check("English: a request per key and the list follows", english.every((row) => row.sent.length >= 1) && english.at(-1)!.entries > 0);
  await page.keyboard.press("Escape");

  // The top bar's field: a door into the palette (the first syllable, once composed, opens it).
  const top: Step[] = [];
  await page.locator(".topbar .top-search input").focus();
  for (const [label, act] of [["ㄱ", () => compose("ㄱ")], ["거", () => compose("거")], ["검", () => compose("검")],
    ["검ㅅ", async () => { await commit("검"); await compose("ㅅ"); }], ["검새", () => compose("새")], ["검색", () => compose("색")]] as const) {
    top.push(await step(label, "top-bar → palette", act));
  }
  await commit("색");
  report.topBar = { steps: top, finalText: await field().inputValue().catch(() => null) };
  table(top);
  await page.keyboard.press("Escape");

  // Many results: totals, a group's "모두 보기" (one key), the bottom "더 보기" (all remaining groups).
  await openPalette();
  await field().fill("공통표식어");
  await settle("공통표식어");
  report.enter = await page.evaluate(() => ({
    summary: document.querySelector(".search-total")?.textContent,
    groups: [...document.querySelectorAll(".search-group .palette-group-label")].map((node) => node.textContent),
    moreRows: [...document.querySelectorAll(".palette-entry.kind-more")].map((node) => node.textContent),
  }));
  await page.screenshot({ path: join(out, "many-results.png") });
  console.log("MANY", JSON.stringify(report.enter));
  if (!investigate) {
    const groupRow = page.locator(".palette-entry.kind-more", { hasText: "모두 보기" }).first();
    const label = await groupRow.innerText();
    const more = Number(/(\d+)건 더/.exec(label)?.[1] ?? 0);
    const groupTotal = Number(await groupRow.evaluate((row) => /(\d+)건/.exec(row.closest(".palette-group")?.querySelector(".search-group-count")?.textContent ?? "")?.[1] ?? 0));
    await groupRow.hover(); await page.keyboard.press("Enter");
    await page.waitForFunction((total) => document.querySelectorAll(".palette-entry.kind-hit, .palette-entry.kind-note, .palette-entry.kind-doc").length >= total
      && document.querySelector(".palette-list")?.getAttribute("aria-busy") === "false", groupTotal, { timeout: 20_000 }).catch(() => {});
    const shownAll = await page.locator(".palette-entry.kind-hit, .palette-entry.kind-note, .palette-entry.kind-doc").count();
    check("one key on a group's row shows ALL its hits", more > 0 && shownAll === groupTotal, `${label.trim()} · ${shownAll}/${groupTotal}`);
    await page.screenshot({ path: join(out, "group-all.png") });
    await page.keyboard.press("Escape"); // back to all results
    await settle("공통표식어");
    const bottom = page.locator(".palette-entry.kind-more", { hasText: "구역 더" });
    if (await bottom.count()) {
      const groupsTotal = await page.evaluate(() => Number(/작업 (\d+)곳/.exec(document.querySelector(".search-total")?.textContent ?? "")?.[1] ?? 0));
      await bottom.click();
      await page.waitForFunction(() => !document.querySelector(".palette-entry.kind-more:not(.kind-hit)")?.textContent?.includes("구역 더"), undefined, { timeout: 20_000 }).catch(() => {});
      check("the bottom 더 보기 loads every remaining group at once", !(await page.locator(".palette-entry.kind-more", { hasText: "구역 더" }).count()), `${await page.locator(".search-group").count()} groups (${groupsTotal} works)`);
    }

    // A rule left something out: archived conversations → one line, one click widens.
    await field().fill("보관대화표식");
    await settle("보관대화표식");
    const line = await page.locator(".search-left-out button").first().innerText().catch(() => "");
    await page.screenshot({ path: join(out, "left-out.png") });
    await page.locator(".search-left-out button").first().click().catch(() => {});
    await page.waitForFunction(() => document.querySelectorAll(".palette-entry.kind-hit").length > 0, undefined, { timeout: 10_000 }).catch(() => {});
    check("an archived match is announced and one click finds it", /보관한 것에 1건 더/.test(line) && await page.locator(".palette-entry.kind-hit").count() > 0, line);
    await page.locator(".filter-check input").uncheck().catch(() => {});

    // The two styles on one query.
    const order = async () => page!.evaluate(() => [...document.querySelectorAll(".palette-entry.kind-note .palette-title")].slice(0, 6).map((node) => node.textContent ?? ""));
    await field().fill("포트폴리오평가");
    await settle("포트폴리오평가");
    const fast = await order();
    await page.screenshot({ path: join(out, "style-fast.png") });
    await page.getByRole("radio", { name: "꼼꼼히 찾기" }).click();
    await page.waitForFunction(() => document.querySelector(".palette-list")?.getAttribute("aria-busy") === "false" && (document.querySelector(".search-style-note") || document.querySelector(".search-notice")), undefined, { timeout: 10_000 });
    const unavailable = await page.locator(".search-notice", { hasText: "업데이트 뒤에" }).count() > 0;
    const thorough = await order();
    const excerpts = await page.locator(".palette-entry.kind-note", { hasText: "자주 나오는 메모" }).locator(".search-more-excerpt").count();
    await page.locator(".palette-entry.kind-note", { hasText: "자주 나오는 메모" }).hover().catch(() => {});
    await page.screenshot({ path: join(out, unavailable ? "style-relevance-old-worker.png" : "style-relevance.png") });
    report.styles = { fast, thorough, unavailable, excerpts };
    if (unavailable) check("relevance style with the installed (old) worker: 「업데이트 뒤에 쓸 수 있습니다」 and the fast results", thorough.length > 0 && JSON.stringify(fast) === JSON.stringify(thorough), "old worker");
    else {
      // Fast: tiers, then Fast Find's score (fewer unmatched title words first). Relevance: BM25 (a short note
      // that is about the word, length-normalised) and the recency lift — the order of the two body notes swaps.
      check("relevance style: a visibly different order on the same query", JSON.stringify(fast) !== JSON.stringify(thorough) && fast[0] === thorough[0],
        `빠르게: ${fast.join(", ")} | 꼼꼼히: ${thorough.join(", ")}`);
      check("relevance style: several excerpts per result", excerpts >= 2, `${excerpts} more excerpts`);
      // The Korean composition sequence in the relevance style too.
      const thoroughKorean: Step[] = [];
      await field().fill("");
      await field().focus();
      thoroughKorean.push(await step("거", "palette 꼼꼼히", () => compose("거"), "거"));
      thoroughKorean.push(await step("검", "palette 꼼꼼히", () => compose("검"), "검"));
      thoroughKorean.push(await step("검ㅅ", "palette 꼼꼼히", async () => { await commit("검"); await compose("ㅅ"); }, "검"));
      thoroughKorean.push(await step("검새", "palette 꼼꼼히", () => compose("새"), "검새"));
      await page.screenshot({ path: join(out, "korean-composing-relevance.png") });
      thoroughKorean.push(await step("검색", "palette 꼼꼼히", () => compose("색"), "검색"));
      await commit("색");
      report.koreanRelevance = thoroughKorean; table(thoroughKorean);
      check("Korean composition in the relevance style: results at every syllable (검새 → 검색 through its completion)", thoroughKorean.every((row) => row.entries > 0),
        thoroughKorean.map((row) => `${row.label}=${row.entries}`).join(" "));
    }
    await page.getByRole("radio", { name: "빠르게 찾기" }).click();
  }

  if (investigate) {
    await page.keyboard.press("Escape");
    report.inputs = await page.evaluate(() => [...document.querySelectorAll("input")].map((input) => input.placeholder).filter(Boolean));
  }
  const page1: SearchPage = await api(`/api/search?q=${encodeURIComponent("검색")}&legacy=0`);
  report.api = { total: page1.total };
  check("no browser exceptions", errors.length === 0, errors.join(" | "));
} catch (error) {
  check("browser scenario", false, error instanceof Error ? error.stack : String(error));
  await page?.screenshot({ path: join(out, "failure.png") }).catch(() => {});
} finally {
  await browser?.close();
  if (child && child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await new Promise((done) => child!.once("exit", done)); }
  writeFileSync(join(out, "results.json"), JSON.stringify({ results, report, errors }, null, 2));
  console.log(`${results.filter((r) => r.ok).length}/${results.length} passed`);
  process.exitCode = results.some((r) => !r.ok) ? 1 : 0;
}
