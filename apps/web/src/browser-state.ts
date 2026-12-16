import type { BrowserAction, BrowserControl, CookieMark, BrowserJob, BrowserJobResult, BrowserList, BrowserPage, BrowserPageCreate, NativeBrowserPage } from "@workbench/contracts";
import { ApiRequestError, type Api } from "./api.ts";

export type BrowserPlacement = { pageId: string; x: number; y: number; width: number; height: number; visible: boolean; focus?: boolean };
export type BrowserNativeCommand =
  | { kind: "create"; pageId: string; profileId: string; url: string; control: BrowserControl }
  | { kind: "list" }
  | { kind: "close"; pageId: string; profileId: string }
  | { kind: "present"; pages: BrowserPlacement[] }
  | { kind: "download-directory"; pageId: string; directory: string | null }
  | { kind: "download-cancel"; pageId: string; downloadId: string }
  | { kind: "permission-decision"; pageId: string; requestId: string; allow: boolean; remember?: boolean }
  | { kind: "site-permission-forget"; pageId: string; ruleId: string }
  | { kind: "popups-clear"; pageId: string }
  | { kind: "sign-ins"; profileId: string }
  | { kind: "execute"; job: BrowserJob };
export type BrowserNative = <T>(command: BrowserNativeCommand) => Promise<T>;
type Pending = { id: string; status: "waiting" | "unknown" };
/** `heldPageIds`: pages whose tab was closed while their AI worked; released once it is done (skin 2 · B). */
type BrowserState = BrowserList & { connected: boolean; error: string | null; pending: Record<string, Pending>; heldPageIds?: string[] };
type Surface = { element: HTMLElement; pageId: string; visible: boolean };
/** A key pressed while a web page had the keyboard, handed over by the native page script (bookmarks2). */
export type PageKey = "bookmark" | "bookmark-bar";
const PAGE_KEYS = new Set<string>(["bookmark", "bookmark-bar"]);
const driverKey = "workbench.browser.driver";
const pendingKey = "workbench.browser.pending";
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
/** What can cover a native page (it paints above the DOM). */
const OVERLAYS = 'dialog[open], [role="dialog"], [role="menu"], .popover, .context-menu, .palette-backdrop, [data-covers-web]';
/** Of those, what blocks the whole window: a modal surface. Everything else hides only the pages it really overlaps. */
const MODAL = 'dialog[open], [aria-modal="true"], .palette-backdrop';
/** Polls that must fail in a row before the pages are hidden for a lost gateway (one slow answer is not a loss). */
const LOST_AFTER = 3;
/** The browser event a press inside a native page becomes (detail: `{ pageId }`). */
export const PAGE_PRESSED = "browser:page-pressed";
const pagePresses = new WeakSet<Event>();
/** The pointer-down the app replays for a press inside a native page, so outside-press handlers close; not the person's own DOM press. */
export const isPagePress = (event: Event) => pagePresses.has(event);
const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
export const sameBrowserControl = (a: BrowserControl, b: BrowserControl) => a.owner === b.owner && a.generation === b.generation;
export function browserUrl(input: string): string {
  const value = input.trim();
  if (!value || value === "about:blank") return "about:blank";
  if (value.length > 8192) throw new Error("검색어나 웹 주소를 짧게 입력해 주세요.");
  const host = /^(?:localhost|(?:[\p{L}\d-]+\.)+[\p{L}\d-]+|\[[a-f\d:]+\])(?::\d+)?(?:[/?#]|$)/iu.test(value);
  const scheme = /^[a-z][a-z\d+.-]*:/i.test(value) && !host;
  if (!scheme && (!host || /\s/.test(value))) return `https://www.google.com/search?q=${encodeURIComponent(value)}`;
  const url = new URL(scheme ? value : `https://${value}`);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("로그인 정보가 없는 http 또는 https 주소를 입력해 주세요.");
  return url.href;
}
function driverIdentity(): string {
  try {
    const saved = sessionStorage.getItem(driverKey);
    if (saved) return saved;
    const id = crypto.randomUUID(); sessionStorage.setItem(driverKey, id); return id;
  } catch { return crypto.randomUUID(); }
}
function savedPending(): Record<string, Pending> {
  try { return JSON.parse(sessionStorage.getItem(pendingKey) ?? "{}") as Record<string, Pending>; } catch { return {}; }
}
function createdPages(): Map<string, number> {
  try {
    const saved: string[] = JSON.parse(sessionStorage.getItem("workbench.browser.created") ?? "[]");
    return new Map(saved.map(entry => {
      const [pageId, generation] = entry.split(":");
      return [pageId!, Number(generation ?? 0)];
    }));
  } catch { return new Map(); }
}

/** One trusted main-window driver. Tab visibility never controls execution or native lifetime. */
export class SharedBrowser {
  readonly driverId: string;
  readonly available: boolean;
  private readonly api: Api["sharedBrowser"] | null;
  private readonly native: BrowserNative | null;
  private value: BrowserState = { pages: [], profiles: [], connected: false, error: null, pending: savedPending() };
  private readonly listeners = new Set<() => void>();
  private readonly results = new Map<string, BrowserJobResult>();
  private readonly accepted = new Set<string>();
  private readonly lanes = new Map<string, Promise<void>>();
  private readonly closing = new Map<string, Promise<void>>();
  private readonly restoring = new Map<string, Promise<BrowserPage>>();
  private readonly surfaces = new Map<string, Surface>();
  private readonly nativeCreates = createdPages();
  private readonly creationErrors = new Map<string, string>();
  private nativePages: NativeBrowserPage[] = [];
  private readonly pageKeys = new Map<string, Set<(key: PageKey) => void>>();
  private readonly tabOpeners = new Set<(pageId: string, url: string) => void>();
  private running = false;
  private epoch = 0;
  private version = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pollInFlight: Promise<void> | null = null;
  private presentation: Promise<void> = Promise.resolve();
  private lastPresentation = "";
  private keyboardTarget: { pageId: string; source: Element | null } | null = null;
  private readonly capturing = new Set<string>();
  private resize: ResizeObserver | null = null;
  private mutations: MutationObserver | null = null;
  private frame: number | null = null;
  /** Polls failed in a row (B2: pages are hidden for a lost gateway only after `LOST_AFTER`). */
  private failures = 0;
  /** Whether the last presentation showed a page; with no viewport mounted and nothing shown, there is nothing to lay out (B3). */
  private showing = true;
  constructor(api: Api["sharedBrowser"] | null, native: BrowserNative | null, driverId = driverIdentity()) {
    this.api = api; this.native = native; this.available = Boolean(api && native); this.driverId = driverId;
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  /** Ctrl/⌘+D and Ctrl/⌘+Shift+B pressed inside this page (the page itself had the keyboard). */
  onPageKeys = (pageId: string, listener: (key: PageKey) => void) => {
    const set = this.pageKeys.get(pageId) ?? new Set(); set.add(listener); this.pageKeys.set(pageId, set);
    return () => { set.delete(listener); if (!set.size) this.pageKeys.delete(pageId); };
  };
  /**
   * B1: a link the page opens in a new tab (`target=_blank`, no opener needed) — where the platform can tell it from a
   * pop-up — comes here to open as a Workbench web tab in the page's pane. The shell checked the address already.
   */
  onOpenTab = (listener: (pageId: string, url: string) => void) => {
    this.tabOpeners.add(listener); return () => { this.tabOpeners.delete(listener); };
  };
  /**
   * The native page list. A page's `keys` (pressed in it since the last listing) are handed to its views here
   * and taken off the record: they are this window's, not the gateway's.
   */
  private async listNative(): Promise<NativeBrowserPage[]> {
    const listed = await this.native!<(NativeBrowserPage & { keys?: unknown; pressed?: unknown; openTabs?: unknown })[]>({ kind: "list" });
    return listed.map(({ keys, pressed, openTabs, ...page }) => {
      if (Array.isArray(openTabs)) for (const url of openTabs.slice(0, 20)) if (typeof url === "string" && /^https?:\/\//i.test(url)) for (const listener of [...this.tabOpeners]) listener(page.pageId, url);
      if (Array.isArray(keys)) for (const key of keys) if (typeof key === "string" && PAGE_KEYS.has(key)) for (const listener of [...this.pageKeys.get(page.pageId) ?? []]) listener(key as PageKey);
      if (pressed === true) this.pagePressed(page.pageId);
      return page;
    });
  }
  getState = () => this.value;
  /**
   * B3: subscribers (the whole App) hear only of a real change. A key whose new value is structurally the same keeps
   * its old object, so a poll that brings the same pages redraws nothing.
   */
  private change(patch: Partial<BrowserState>) {
    let changed = false; const next = { ...this.value };
    for (const [key, value] of Object.entries(patch) as [keyof BrowserState, unknown][]) {
      if (sameJson(this.value[key], value)) continue;
      (next as Record<string, unknown>)[key] = value; changed = true;
    }
    if (!changed) return;
    this.value = next; for (const listener of this.listeners) listener();
  }
  /**
   * B2: a press inside a native page never reaches the app's DOM, so popovers and menus that close on an outside press
   * stayed open (and kept the page hidden). It is replayed here as the outside press it is: a pointer-down on that
   * page's viewport, after a `browser:page-pressed` event.
   */
  private pagePressed(pageId: string) {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(PAGE_PRESSED, { detail: { pageId } }));
    const target = [...this.surfaces.values()].find(surface => surface.pageId === pageId && surface.element.isConnected)?.element ?? document.body;
    const init = { bubbles: true, cancelable: true, composed: true };
    const press = typeof PointerEvent === "function" ? new PointerEvent("pointerdown", init) : new MouseEvent("pointerdown", init);
    pagePresses.add(press); target.dispatchEvent(press);
  }
  private upsert(page: BrowserPage) {
    this.version++; this.change({ pages: [...this.value.pages.filter(entry => entry.pageId !== page.pageId), page] }); this.schedulePresentation();
  }
  private pending(pageId: string, next: Pending | null) {
    const pending = { ...this.value.pending }; if (next) pending[pageId] = next; else delete pending[pageId];
    try { sessionStorage.setItem(pendingKey, JSON.stringify(pending)); } catch { /* Live receipts remain available. */ }
    this.change({ pending });
  }
  start(): () => void {
    if (!this.available || this.running) return () => {};
    this.running = true; const epoch = ++this.epoch;
    this.resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(this.schedulePresentation);
    for (const surface of this.surfaces.values()) this.resize?.observe(surface.element);
    // B3: streaming text and animations change the DOM all the time; only a change that can cover, show or hide a
    // viewport (an overlay coming or going, an ancestor of a viewport hidden or moved) asks for a new layout.
    this.mutations = new MutationObserver(records => { if (records.some(this.mattersForPages)) this.schedulePresentation(); });
    this.mutations.observe(document.body, { subtree: true, attributes: true, childList: true, attributeFilter: ["class", "style", "hidden", "open", "aria-hidden", "aria-modal", "role"] });
    window.addEventListener("resize", this.schedulePresentation);
    window.addEventListener("scroll", this.schedulePresentation, true);
    document.addEventListener("visibilitychange", this.schedulePresentation);
    document.addEventListener("pointerdown", this.cancelPageFocus, true);
    document.addEventListener("keydown", this.cancelPageFocus, true);
    void this.loop(epoch);
    return () => this.stop();
  }
  private async loop(epoch: number) {
    if (!this.running || epoch !== this.epoch) return;
    await this.poll();
    if (this.running && epoch === this.epoch) this.timer = setTimeout(() => void this.loop(epoch), 500);
  }
  stop() {
    this.running = false; this.epoch++; clearTimeout(this.timer);
    this.resize?.disconnect(); this.mutations?.disconnect();
    window.removeEventListener("resize", this.schedulePresentation);
    window.removeEventListener("scroll", this.schedulePresentation, true);
    document.removeEventListener("visibilitychange", this.schedulePresentation);
    document.removeEventListener("pointerdown", this.cancelPageFocus, true);
    document.removeEventListener("keydown", this.cancelPageFocus, true);
    this.cancelPageFocus();
    if (this.frame !== null) cancelAnimationFrame(this.frame); this.frame = null;
    void this.present(true);
  }
  /** Serialized heartbeat; results are retained until the host acknowledges their exact batch. */
  poll(): Promise<void> {
    if (this.pollInFlight) return this.pollInFlight;
    this.pollInFlight = this.readDriver().finally(() => { this.pollInFlight = null; }); return this.pollInFlight;
  }
  private async readDriver() {
    if (!this.api || !this.native) return;
    let polled = false;
    try {
      // A failed native listing must not be represented as an empty (all pages closed) list.
      const pages = await this.listNative(); this.nativePages = pages;
      const waiting = [...this.results.values()];
      const image = waiting.find(result => result.screenshot);
      const results = image ? [image] : waiting.slice(0, 128), version = this.version;
      const reply = await this.api.poll({ driverId: this.driverId, pages, results });
      polled = true; this.failures = 0;
      for (const result of results) {
        if (this.results.get(result.id) === result) this.results.delete(result.id);
        if (this.value.pending[result.pageId]?.id === result.id && !result.error) this.pending(result.pageId, null);
      }
      if (version === this.version) this.change({ pages: reply.pages.map(page => this.creationState(page)), profiles: reply.profiles, closedPageIds: reply.closedPageIds ?? [], closedPages: reply.closedPages ?? [], connected: true, error: null });
      else this.change({ connected: true, error: null });
      for (const job of reply.jobs) this.scheduleJob(job);
      for (const page of reply.pages) {
        if (page.driverId !== this.driverId || page.status !== "opening" || this.restoring.has(page.pageId) || this.creationAttempted(page)) continue;
        if (!page.agentSessionId && page.nativeCreateGeneration === undefined && page.restedAt === undefined) continue;
        const waking: Promise<BrowserPage> = this.connectCreated(page).finally(() => { if (this.restoring.get(page.pageId) === waking) this.restoring.delete(page.pageId); });
        this.restoring.set(page.pageId, waking);
        void waking.catch(error => { this.creationErrors.set(page.pageId, message(error)); });
      }
      this.schedulePresentation();
    } catch (error) {
      // A gateway that misses one or two beats keeps its pages on screen; three in a row is a lost gateway.
      if (!polled) this.failures++;
      this.change(this.failures >= LOST_AFTER ? { connected: false, error: message(error) } : { error: message(error) });
      this.schedulePresentation();
    }
  }
  private scheduleJob(job: BrowserJob) {
    if (!this.native || job.driverId !== this.driverId || this.accepted.has(job.id)) return;
    this.accepted.add(job.id);
    const lane = (this.lanes.get(job.pageId) ?? Promise.resolve()).then(async () => {
      let result: BrowserJobResult;
      try {
        if (job.deadline <= Date.now()) throw new Error("실행 기한이 지나 이 동작을 실행하지 않았습니다.");
        if (job.action.kind === "capture-preview") this.capturing.add(job.pageId);
        result = await this.native!<BrowserJobResult>({ kind: "execute", job });
        if (result.id !== job.id || result.pageId !== job.pageId) throw new Error("웹 동작 응답의 대상이 일치하지 않습니다.");
      } catch (error) {
        // Native IPC may have executed before transport loss. Report, never repeat the job.
        result = { id: job.id, pageId: job.pageId, outcome: "unknown", error: `결과 확인 필요: ${message(error)}` };
      }
      if (job.action.kind === "capture-preview") { this.capturing.delete(job.pageId); this.lastPresentation = ""; this.schedulePresentation(); }
      this.results.set(job.id, result);
    });
    this.lanes.set(job.pageId, lane);
    void lane.finally(() => { if (this.lanes.get(job.pageId) === lane) this.lanes.delete(job.pageId); });
  }
  async refresh(): Promise<BrowserList> {
    if (!this.api) throw new Error("호스트에 연결해 주세요.");
    const version = this.version, list = await this.api.list();
    if (version === this.version) { this.change({ ...list, pages: list.pages.map(page => this.creationState(page)) }); this.schedulePresentation(); }
    return list;
  }
  async profile(name: string) {
    if (!this.api) throw new Error("호스트에 연결해 주세요.");
    const profile = await this.api.profile(name); this.version++;
    this.change({ profiles: [...this.value.profiles.filter(entry => entry.id !== profile.id), profile] }); return profile;
  }
  /** A caller keeps this request if transport is uncertain; only an explicit new tab gets a new id. */
  async create(input: BrowserPageCreate): Promise<BrowserPage> {
    if (!this.api || !this.native) throw new Error("데스크톱의 기본 창에서 웹 탭을 열어 주세요.");
    let page: BrowserPage;
    try { page = await this.api.create(input); }
    catch (error) {
      const found = (await this.refresh().catch(() => ({ pages: [] }))).pages.find(entry => entry.pageId === input.requestId);
      if (!found) throw error;
      page = found;
    }
    if (page.pageId !== input.requestId || page.driverId !== this.driverId || page.profileId !== input.profileId || page.workspaceId !== input.workspaceId) throw new Error("웹 탭 생성 응답의 대상이 일치하지 않습니다.");
    return this.connectCreated(page);
  }
  private creationState(page: BrowserPage): BrowserPage {
    const error = this.creationErrors.get(page.pageId);
    return error && page.status === "opening" ? { ...page, status: "interrupted", error } : page;
  }
  restore(pageId: string): Promise<BrowserPage> {
    const closing = this.closing.get(pageId);
    if (closing || this.value.closedPageIds?.includes(pageId)) return Promise.reject(new Error("닫은 웹 탭입니다."));
    const previous = this.restoring.get(pageId); if (previous) return previous;
    const restoring = this.restorePage(pageId).finally(() => { if (this.restoring.get(pageId) === restoring) this.restoring.delete(pageId); });
    this.restoring.set(pageId, restoring); return restoring;
  }
  private async restorePage(pageId: string): Promise<BrowserPage> {
    if (!this.api || !this.native) throw new Error("데스크톱 기본 창에서 열어 주세요.");
    const current = this.value.pages.find(page => page.pageId === pageId);
    if (current?.status === "ready" && current.driverId === this.driverId) return current;
    const page = await this.api.restore(pageId, this.driverId);
    if (page.pageId !== pageId || page.driverId !== this.driverId) throw new Error("복원할 웹 탭의 대상이 일치하지 않습니다.");
    this.creationErrors.delete(pageId); this.nativeCreates.delete(pageId);
    this.pending(pageId, null); // Old receipts remain in the host; no old action is resent.
    return this.connectCreated(page);
  }
  /**
   * Skin 2 · B, 다시 열기: a page whose tab was closed (still in its project's 웹 list) opens again as
   * the same page — identity, profile and URL; nothing of its earlier actions is resent.
   */
  async reopen(pageId: string): Promise<BrowserPage> {
    if (!this.api || !this.native) throw new Error("웹 페이지는 데스크톱 기본 창에서 다시 열어 주세요.");
    await this.closing.get(pageId)?.catch(() => {});
    const page = await this.api.reopen(pageId, this.driverId);
    if (page.pageId !== pageId || page.driverId !== this.driverId) throw new Error("다시 열 웹 페이지의 대상이 일치하지 않습니다.");
    this.version++;
    this.change({ closedPageIds: (this.value.closedPageIds ?? []).filter(id => id !== pageId), closedPages: (this.value.closedPages ?? []).filter(entry => entry.pageId !== pageId) });
    this.creationErrors.delete(pageId); this.nativeCreates.delete(pageId); this.pending(pageId, null);
    return this.connectCreated(page);
  }
  /** Skin 2 · B, 목록에서 지우기: the explicit, final removal from the 웹 list (the page is closed first if open). */
  async forget(pageId: string): Promise<void> {
    if (!this.api) throw new Error("호스트에 연결해 주세요.");
    const live = this.value.pages.find(entry => entry.pageId === pageId && entry.status !== "closed");
    const page = await this.api.forget(pageId);
    this.version++; this.pending(pageId, null);
    this.change({ pages: this.value.pages.filter(entry => entry.pageId !== pageId), closedPageIds: [...new Set([...(this.value.closedPageIds ?? []), pageId])], closedPages: (this.value.closedPages ?? []).filter(entry => entry.pageId !== pageId), heldPageIds: (this.value.heldPageIds ?? []).filter(id => id !== pageId) });
    if (live && this.native) await this.native({ kind: "close", pageId, profileId: page.profileId });
  }
  /**
   * Skin 2 · B: the tab's × closes the view. The page is released on the host (no hidden WebViews are
   * kept) — unless its AI is working: then it stays open, held, until `releaseHeld` (closing a tab
   * stops nothing). Either way its row stays in the project's 웹 list.
   */
  async closeView(pageId: string, working: boolean): Promise<void> {
    if (working) { if (!this.value.heldPageIds?.includes(pageId)) this.change({ heldPageIds: [...(this.value.heldPageIds ?? []), pageId] }); return; }
    await this.close(pageId);
  }
  /**
   * Tab sleep (0.5.1): the page's tab has been off screen for a while — its native page is released, as a browser
   * discards a background tab. The gateway keeps the record (identity, profile, last URL, title, its project, its AI
   * conversation) and the tab stays; `restore` — what a page's view does when it is shown and not connected — loads
   * that URL again in the same profile. Refused (the page stays as it is) while it is held for its AI, an action on
   * it has no result yet, or the gateway says an AI is using it. A page with no native page here is left alone.
   */
  async rest(pageId: string): Promise<void> {
    if (!this.api || !this.native) return;
    const page = this.value.pages.find(entry => entry.pageId === pageId);
    if (!page || page.status !== "ready" || page.driverId !== this.driverId) return;
    if (this.value.heldPageIds?.includes(pageId) || this.value.pending[pageId] || this.lanes.has(pageId)) throw new Error("쓰고 있는 웹 페이지입니다.");
    this.upsert(await this.api.rest(pageId));
    await this.native({ kind: "close", pageId, profileId: page.profileId });
    // Made again later under the same identity (shown, or woken by the gateway for its AI): not a creation in doubt.
    this.nativeCreates.delete(pageId);
    this.saveNativeCreates();
    await this.poll();
  }
  /**
   * The tab of a resting page is closed (no view of it is mounted to do it): its record is closed as closing a live
   * page's tab does — its row in 웹 becomes a closed page's. A page that is not resting is its own view's to close.
   */
  async closeResting(pageId: string): Promise<void> {
    const page = this.value.pages.find(entry => entry.pageId === pageId);
    if (!this.api || !page || page.restedAt === undefined || page.status !== "interrupted") return;
    this.upsert(await this.api.close(pageId)); this.pending(pageId, null);
    this.change({ closedPageIds: [...new Set([...(this.value.closedPageIds ?? []), pageId])] });
  }
  /** A held page whose AI is done (or shown again): released, or only un-held when `keep`. */
  async releaseHeld(pageId: string, keep = false): Promise<void> {
    if (!this.value.heldPageIds?.includes(pageId)) return;
    this.change({ heldPageIds: this.value.heldPageIds.filter(id => id !== pageId) });
    if (!keep) await this.close(pageId);
  }
  async reconcileCreation(input: BrowserPageCreate): Promise<BrowserPage | null> {
    const page = (await this.refresh()).pages.find(entry => entry.pageId === input.requestId);
    if (!page) return null;
    if (page.driverId !== this.driverId || page.profileId !== input.profileId || page.workspaceId !== input.workspaceId) throw new Error("생성 요청의 대상이 일치하지 않습니다.");
    return this.connectCreated(page);
  }
  private creationAttempted(page: BrowserPage) {
    return this.nativeCreates.get(page.pageId) === (page.nativeCreateGeneration ?? 0);
  }
  private saveNativeCreates() {
    // Keep the plain ID as well so older renderers still recognize an attempted creation.
    const entries = [...this.nativeCreates].flatMap(([id, generation]) => generation ? [id, `${id}:${generation}`] : [id]);
    try { sessionStorage.setItem("workbench.browser.created", JSON.stringify(entries)); } catch { /* Kept in memory for this driver. */ }
  }
  private async connectCreated(page: BrowserPage): Promise<BrowserPage> {
    if (!this.native) throw new Error("데스크톱 기본 창에서 열어 주세요.");
    this.upsert(this.creationState(page));
    if (page.status !== "opening") return page;
    const existing = (await this.listNative()).find(entry => entry.pageId === page.pageId);
    if (existing && existing.profileId !== page.profileId) throw new Error("다른 프로필의 웹 탭입니다.");
    if (existing && !sameBrowserControl(existing.control, page.control)) {
      // A human-controlled view may have survived the gateway disconnect. Fence the pending member handoff.
      const humanKeptView = page.nativeCreateGeneration !== undefined && existing.control.owner === "human" && existing.control.generation > 0;
      const control = humanKeptView ? { owner: "human", generation: Math.max(existing.control.generation, page.control.generation + 1) } : page.control;
      const result = await this.native<BrowserJobResult>({ kind: "execute", job: { id: `restore-${crypto.randomUUID()}`, pageId: page.pageId, driverId: this.driverId, action: { kind: "control", control }, expected: null, control, deadline: Date.now() + 20000 } });
      if (result.error) throw new Error(result.error);
    }
    if (!existing) {
      if (this.creationAttempted(page)) {
        this.creationErrors.set(page.pageId, "이 웹 페이지의 생성 결과를 확인할 수 없습니다. 새 탭으로 다시 열어 주세요.");
        const interrupted = this.creationState(page); this.upsert(interrupted); return interrupted;
      }
      this.creationErrors.delete(page.pageId);
      this.nativeCreates.set(page.pageId, page.nativeCreateGeneration ?? 0);
      this.saveNativeCreates();
      // The member's approved command navigates a recovered tab. Its previous URL may have expired.
      const url = page.nativeCreateGeneration === undefined ? page.url : "about:blank";
      try { await this.native<NativeBrowserPage>({ kind: "create", pageId: page.pageId, profileId: page.profileId, url, control: page.control }); }
      catch (error) {
        const found = await this.listNative().catch(() => []);
        if (!found.some(entry => entry.pageId === page.pageId)) {
          this.creationErrors.set(page.pageId, `웹 탭 생성 결과를 확인하지 못했습니다. ${message(error)}`);
          const interrupted = this.creationState(page); this.upsert(interrupted); return interrupted;
        }
      }
    }
    await this.poll(); return this.value.pages.find(entry => entry.pageId === page.pageId) ?? page;
  }
  async session(pageId: string, parentSessionId: string | null, provider?: import("@workbench/contracts").Provider) {
    if (!this.api) throw new Error("호스트에 연결해 주세요.");
    const session = await this.api.session(pageId, parentSessionId, provider);
    const page = this.value.pages.find(entry => entry.pageId === pageId);
    if (page) this.upsert({ ...page, sessionId: session.id }); return session;
  }
  async control(pageId: string, owner: string) {
    if (!this.api) throw new Error("호스트에 연결해 주세요.");
    const page = this.value.pages.find(entry => entry.pageId === pageId);
    if (!page) throw new Error("웹 탭을 찾을 수 없습니다.");
    try {
      const result = await this.api.control(pageId, owner, page.control.generation); this.upsert(result);
      if (result.control.owner !== owner || !result.native || !sameBrowserControl(result.control, result.native.control)) throw new Error("제어권 인계가 아직 확인되지 않았습니다. 현재 페이지 상태를 확인해 주세요.");
      return result;
    }
    catch (error) { await this.refresh().catch(() => {}); throw error; }
  }
  private async nativeSetting(command: Extract<BrowserNativeCommand, { kind: "download-directory" | "download-cancel" | "permission-decision" | "site-permission-forget" }>) {
    if (!this.native) throw new Error("데스크톱 기본 창에서 열어 주세요.");
    const page = this.value.pages.find(entry => entry.pageId === command.pageId);
    if (!page || page.status !== "ready" || page.driverId !== this.driverId) throw new Error("연결된 웹 탭에서 다시 시도해 주세요.");
    if (page.control.owner !== "human" || !page.native || !sameBrowserControl(page.control, page.native.control)) await this.control(page.pageId, "human");
    await this.native<NativeBrowserPage>(command); await this.poll();
  }
  /**
   * B4: the sign-in cookies (domain and name only — the shell never hands over a value) of a web-tab profile, for
   * 설정 › 연결 › 웹 탭 로그인. `null`: this window cannot tell (no desktop shell, or no tab of the profile open where
   * the platform needs one).
   */
  async signIns(profileId = "default"): Promise<CookieMark[] | null> {
    if (!this.native) return null;
    const reply = await this.native<{ cookies: unknown }>({ kind: "sign-ins", profileId });
    if (!Array.isArray(reply?.cookies)) return null;
    return reply.cookies.flatMap(entry => entry && typeof entry.domain === "string" && typeof entry.name === "string" ? [{ domain: entry.domain, name: entry.name }] : []);
  }
  /** B1: the 「차단된 새 창」 strip is emptied when the person dismisses it (a listed window no longer keeps the page awake). */
  async dismissPopups(pageId: string) {
    if (!this.native) return;
    await this.native({ kind: "popups-clear", pageId }); await this.poll();
  }
  downloadDirectory(pageId: string, directory: string | null) { return this.nativeSetting({ kind: "download-directory", pageId, directory }); }
  cancelDownload(pageId: string, downloadId: string) { return this.nativeSetting({ kind: "download-cancel", pageId, downloadId }); }
  decidePermission(pageId: string, requestId: string, allow: boolean, remember = false) { return this.nativeSetting({ kind: "permission-decision", pageId, requestId, allow, remember }); }
  forgetSitePermission(pageId: string, ruleId: string) { return this.nativeSetting({ kind: "site-permission-forget", pageId, ruleId }); }
  async action(pageId: string, action: BrowserAction) {
    if (!this.api) throw new Error("호스트에 연결해 주세요.");
    if (this.value.pending[pageId]) throw new Error("앞선 웹 동작의 결과를 먼저 확인해 주세요.");
    const id = crypto.randomUUID(); this.pending(pageId, { id, status: "waiting" });
    let result: BrowserJobResult;
    try { result = await this.api.action(pageId, id, action); }
    catch (error) {
      if (error instanceof ApiRequestError && error.status >= 400 && error.status < 500) { this.pending(pageId, null); throw error; }
      this.pending(pageId, { id, status: "unknown" });
      const reconciled = await this.reconcile(pageId).catch(() => null);
      if (!reconciled) throw new Error(`웹 동작의 결과를 확인하고 있습니다. 자동 재실행하지 않았습니다. ${message(error)}`);
      result = reconciled;
    }
    if (result.id !== id || result.pageId !== pageId) {
      this.pending(pageId, { id, status: "unknown" }); throw new Error("웹 동작 응답의 대상이 일치하지 않습니다. 기존 요청의 결과를 다시 확인해 주세요.");
    }
    this.pending(pageId, null);
    if (result.error) throw new Error(result.error);
    if (action.kind === "close") {
      const page = this.value.pages.find(entry => entry.pageId === pageId);
      if (page) this.upsert({ ...page, status: "closed", native: null });
    }
    return result;
  }
  async reconcile(pageId: string): Promise<BrowserJobResult | null> {
    const pending = this.value.pending[pageId]; if (!pending || !this.api) return null;
    const receipt = await this.api.receipt(pending.id);
    if (!receipt) throw new Error("호스트에 접수된 동작 기록이 없습니다. 페이지를 확인해 주세요. 이 요청을 자동으로 다시 보내지 않습니다.");
    if (receipt.result && (receipt.result.id !== pending.id || receipt.result.pageId !== pageId)) throw new Error("웹 동작 기록의 대상이 일치하지 않습니다.");
    if (receipt.status === "queued" || receipt.status === "dispatched") return null;
    this.pending(pageId, null);
    return receipt.result ?? { id: pending.id, pageId, error: "이 동작의 결과를 확인할 수 없습니다. 페이지를 확인한 뒤 계속해 주세요." };
  }
  dismissPending(pageId: string) { if (this.value.pending[pageId]?.status === "unknown") this.pending(pageId, null); }
  /** Tab X and explicit page termination share this path. Ordinary unmount only hides. */
  close(pageId: string): Promise<void> {
    const existing = this.closing.get(pageId); if (existing) return existing;
    const closing = this.closePage(pageId).finally(() => { if (this.closing.get(pageId) === closing) this.closing.delete(pageId); });
    this.closing.set(pageId, closing); return closing;
  }
  private async closePage(pageId: string): Promise<void> {
    if (!this.api) throw new Error("호스트에 연결해 주세요.");
    if (this.value.closedPageIds?.includes(pageId)) return;
    await this.restoring.get(pageId)?.catch(() => {});
    const page = await this.api.close(pageId);
    // Persist closure before disposing a view. Broken page scripts cannot prevent closing.
    this.upsert(page); this.pending(pageId, null);
    this.change({ closedPageIds: [...new Set([...(this.value.closedPageIds ?? []), pageId])] });
    if (this.native) await this.native({ kind: "close", pageId, profileId: page.profileId });
  }
  private cancelPageFocus = () => { this.keyboardTarget = null; };
  /** Called only when the person opens a page or chooses its tab. Polling and resizing carry no keyboard intent. */
  focusPage(pageId: string) {
    if (!this.native || this.value.pages.find(p => p.pageId === pageId)?.url === "about:blank") return;
    this.keyboardTarget = { pageId, source: document.activeElement };
    this.schedulePresentation();
  }
  surface(id: string, pageId: string, element: HTMLElement, visible: boolean): () => void {
    this.surfaces.set(id, { pageId, element, visible }); this.resize?.observe(element); this.schedulePresentation();
    return () => { this.resize?.unobserve(element); this.surfaces.delete(id); this.schedulePresentation(); };
  }
  private mattersForPages = (record: MutationRecord): boolean => {
    const covers = (node: Node) => node instanceof Element && (node.matches(OVERLAYS) || node.querySelector(OVERLAYS) !== null);
    const holdsViewport = (node: Node) => [...this.surfaces.values()].some(surface => node === surface.element || node.contains(surface.element));
    if (record.type === "childList") return [...record.addedNodes, ...record.removedNodes].some(node => covers(node) || holdsViewport(node));
    return covers(record.target) || holdsViewport(record.target);
  };
  private schedulePresentation = () => {
    if (!this.native || this.frame !== null) return;
    // B3: no viewport mounted and no page on screen: nothing to place or hide.
    if (!this.surfaces.size && !this.showing) return;
    this.frame = requestAnimationFrame(() => { this.frame = null; void this.present(); });
  };
  /** Public for deterministic layout checks; native rectangles use logical CSS pixels. */
  async present(forceHide = false): Promise<void> {
    if (!this.native) return;
    const overlays = Array.from(document.querySelectorAll<HTMLElement>(OVERLAYS)).filter(element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden" && !element.closest('[hidden], [aria-hidden="true"]'));
    // Native child views paint above DOM content. Modal surfaces block the whole window; everything else — menus,
    // popovers, a non-modal [role="dialog"] in another pane — hides only the pages it really overlaps (B2).
    // `data-covers-web`: a sheet laid over the work (the narrow right sidebar and its scrim).
    const blocked = forceHide || document.hidden || this.failures >= LOST_AFTER || !this.value.connected || overlays.some(element => element.matches(MODAL));
    const obstructions = overlays.flatMap(element => Array.from(element.getClientRects()));
    const placements = new Map<string, BrowserPlacement>(this.nativePages.map(page => [page.pageId, { pageId: page.pageId, x: 0, y: 0, width: 1, height: 1, visible: false }]));
    if (!blocked) for (const surface of this.surfaces.values()) {
      if (!surface.visible || !surface.element.isConnected || surface.element.closest('[hidden], [aria-hidden="true"]')) continue;
      const page = this.value.pages.find(entry => entry.pageId === surface.pageId);
      if (!page || page.status !== "ready" || page.driverId !== this.driverId) continue;
      const box = surface.element.getBoundingClientRect();
      const x = Math.max(0, box.left), y = Math.max(0, box.top), width = Math.min(window.innerWidth, box.right) - x, height = Math.min(window.innerHeight, box.bottom) - y;
      if (obstructions.some(rect => rect.left < x + width && rect.right > x && rect.top < y + height && rect.bottom > y)) continue;
      if (width > 1 && height > 1 && getComputedStyle(surface.element).visibility !== "hidden") placements.set(surface.pageId, { pageId: surface.pageId, x, y, width, height, visible: true });
    }
    const pages = [...placements.values()], serialized = JSON.stringify(pages);
    this.showing = pages.some(placement => placement.visible);
    const intent = this.keyboardTarget;
    if (blocked || (intent && document.activeElement !== intent.source && document.activeElement !== document.body)) this.cancelPageFocus();
    const target = intent && placements.get(intent.pageId);
    const canFocus = target?.visible && this.keyboardTarget === intent && !this.capturing.has(target.pageId);
    if (serialized === this.lastPresentation && !canFocus) return this.presentation;
    this.lastPresentation = serialized;
    this.presentation = this.presentation.then(async () => {
      if (canFocus && intent && this.keyboardTarget === intent && !this.capturing.has(target.pageId)
          && (document.activeElement === intent.source || document.activeElement === document.body)) {
        this.cancelPageFocus();
        target.focus = true;
      }
      try { await this.native!({ kind: "present", pages }); }
      catch (error) { this.lastPresentation = ""; this.change({ error: message(error) }); }
    });
    return this.presentation;
  }
}
