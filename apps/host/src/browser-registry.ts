import { createHash, randomUUID } from "node:crypto";
import { browserOn, type BrowserAction, type BrowserControl, type BrowserDriverPoll, type BrowserDriverReply, type BrowserJob, type BrowserJobResult, type BrowserList, type BrowserObservation, type BrowserPage, type BrowserPageCreate, type BrowserProfile, type NativeBrowserPage, type Session } from "@workbench/contracts";
import type { Store } from "./store.ts";
import { HttpError } from "./errors.ts";
import { isPageNavigationKey, isPreviewShortcut, sameBrowserDocument, type BrowserDocument } from "./browse-policy.ts";

type Receipt = { job: BrowserJob; hash: string; status: "queued" | "dispatched" | "completed" | "rejected" | "outcome_unknown"; result: BrowserJobResult | null };
type Waiter = { resolve: (result: BrowserJobResult) => void; timer: NodeJS.Timeout; promise: Promise<BrowserJobResult> };
type Hooks = { workspace(id: string): { workId: string }; session(id: string): Session; interrupted(sessionId: string, reason: string): void; closed?(pageId: string): void; reopened?(pageId: string, closedAt: number): void };
const key = "shared-browser:v1", receiptKey = "shared-browser-command:";
const idOk = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,160}$/.test(value);
const fail = (code: string, text: string) => new HttpError(409, code, text);
const sameControl = (a: BrowserControl, b: BrowserControl) => a.generation === b.generation && a.owner === b.owner;
const observationAction = (action: BrowserAction) => action.kind === "snapshot" || action.kind === "read";
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function webUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 8192) throw new HttpError(400, "browser_url", "웹 주소를 확인해 주세요.");
  if (value === "about:blank") return value;
  let url: URL;
  try { url = new URL(value); } catch { throw new HttpError(400, "browser_url", "http 또는 https 웹 주소를 입력해 주세요."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new HttpError(400, "browser_url", "로그인 정보가 없는 http 또는 https 주소만 열 수 있습니다.");
  return url.href;
}
export function pageAction(value: unknown): BrowserAction {
  if (!value || typeof value !== "object") throw new HttpError(400, "browser_action", "웹 동작을 다시 선택해 주세요.");
  const action = value as BrowserAction;
  if (["snapshot", "back", "forward", "reload", "stop", "close"].includes(action.kind)) return { kind: action.kind } as BrowserAction;
  if (action.kind === "read" && Number.isSafeInteger(action.offset) && action.offset >= 0 && action.offset <= 10000000 && Number.isSafeInteger(action.limit) && action.limit > 0 && action.limit <= 24000) return { kind: "read", offset: action.offset, limit: action.limit };
  if (action.kind === "navigate") return { kind: "navigate", url: webUrl(action.url) };
  if (action.kind === "scroll" && Number.isFinite(action.x) && Number.isFinite(action.y)) return { kind: "scroll", x: Math.max(-10000, Math.min(10000, action.x)), y: Math.max(-10000, Math.min(10000, action.y)) };
  if ("ref" in action && /^e\d{1,5}$/.test(action.ref)) {
    if (action.kind === "click") return { kind: action.kind, ref: action.ref };
    if ((action.kind === "fill" || action.kind === "select") && typeof action.value === "string" && action.value.length <= 20000) return { kind: action.kind, ref: action.ref, value: action.value };
    if (action.kind === "press" && typeof action.key === "string" && /^(Enter|Tab|Escape|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Backspace|Delete|Home|End)$/.test(action.key)) return { kind: action.kind, ref: action.ref, key: action.key };
  }
  throw new HttpError(400, "browser_action", "지원하지 않는 웹 동작입니다. 페이지를 다시 관찰한 뒤 지원 명령을 사용해 주세요.");
}

const CLOSED_KEPT_MS = 14 * 24 * 3600_000, CLOSED_KEPT_PER_WORK = 20;
/** 0.6.2 B2: how long an AI's command waits for its page to open, reconnect or (a read) finish loading before answering. */
const SETTLE_MS = 15_000;
/** …and how long a read waits for the page to finish loading its parts (then it reads the page as it is). */
const READ_LOAD_MS = 5_000;
type Observed = { snapshot?: BrowserObservation; afterKey?: BrowserObservation };
/** Host-owned identities and receipts. A renderer is a driver transport, never an AI execution lease. */
export class BrowserRegistry {
  private readonly pages = new Map<string, BrowserPage>();
  private readonly profiles = new Map<string, BrowserProfile>();
  private readonly drivers = new Map<string, number>();
  private readonly receipts = new Map<string, Receipt>();
  private readonly waiters = new Map<string, Waiter>();
  private readonly observed = new Map<string, Observed>();
  /**
   * 0.6.2 B2: pages interrupted only because their desktop stopped reporting for a while (`expire`), with their control
   * and last observation then — taken back when that same desktop reports the page again (`resumed`).
   */
  private readonly gaps = new Map<string, { control: BrowserControl; observed?: Observed }>();
  private readonly settleMs: number;
  private readonly timer: NodeJS.Timeout;
  private readonly store: Store;
  private readonly hooks: Hooks;
  constructor(store: Store, hooks: Hooks, options: { settleMs?: number } = {}) {
    this.store = store; this.hooks = hooks; this.settleMs = options.settleMs ?? SETTLE_MS;
    const saved = store.getMeta(key);
    if (saved) {
      const records = JSON.parse(saved) as BrowserList;
      for (const profile of records.profiles) this.profiles.set(profile.id, profile);
      for (const page of records.pages) this.pages.set(page.pageId, page.status === "closed" ? page : { ...page, native: null, status: "interrupted", error: null });
    }
    if (!this.profiles.size) this.profiles.set("default", { id: "default", name: "기본", createdAt: Date.now() });
    for (const row of store.metaEntries(receiptKey)) {
      const receipt = JSON.parse(row.value) as Receipt;
      if (receipt.status === "queued" || receipt.status === "dispatched") {
        receipt.status = receipt.status === "queued" ? "rejected" : "outcome_unknown";
        receipt.result = { id: receipt.job.id, pageId: receipt.job.pageId, error: "호스트 재시작으로 결과를 확인할 수 없습니다. 자동 재실행하지 않았습니다." };
      }
      this.persistReceipt(receipt);
    }
    this.save();
    this.timer = setInterval(() => this.expire(), 2500); this.timer.unref();
  }
  private save() { this.store.setMeta(key, JSON.stringify({ pages: [...this.pages.values()], profiles: [...this.profiles.values()] })); }
  private persistReceipt(receipt: Receipt) {
    this.receipts.set(receipt.job.id, receipt);
    this.store.setMeta(`${receiptKey}${receipt.job.id}`, JSON.stringify({ ...receipt,
      job: { ...receipt.job, expected: receipt.job.expected ? { ...receipt.job.expected, text: "" } : null },
      result: receipt.result?.observation ? { ...receipt.result, observation: { ...receipt.result.observation, text: "페이지 본문은 저장하지 않았습니다. snapshot으로 다시 읽어 주세요." } } : receipt.result }));
  }
  private readReceipt(id: string): Receipt | undefined {
    const live = this.receipts.get(id); if (live) return live;
    const saved = this.store.getMeta(`${receiptKey}${id}`); return saved ? JSON.parse(saved) as Receipt : undefined;
  }
  list(): BrowserList { this.expire(); return { pages: [...this.pages.values()].filter(page => page.status !== "closed"), profiles: [...this.profiles.values()], closedPageIds: [...this.pages.values()].filter(page => page.status === "closed" && page.closedAt !== undefined).map(page => page.pageId), closedPages: this.recentlyClosed() }; }
  /**
   * Skin 2 · B: pages whose tab was closed stay in their project's 웹 list (closed, re-openable) —
   * per project the newest twenty, closed within two weeks; never a page removed with 목록에서 지우기.
   */
  private recentlyClosed(): BrowserPage[] {
    const since = Date.now() - CLOSED_KEPT_MS, perWork = new Map<string, number>();
    return [...this.pages.values()].filter(page => page.status === "closed" && page.closedAt !== undefined && page.closedAt >= since && page.forgottenAt === undefined)
      .sort((a, b) => b.closedAt! - a.closedAt!)
      .filter(page => { const count = perWork.get(page.workId) ?? 0; perWork.set(page.workId, count + 1); return count < CLOSED_KEPT_PER_WORK; });
  }
  get(id: string): BrowserPage {
    const page = this.pages.get(id);
    if (!page) throw new HttpError(404, "browser_missing", "웹 탭을 찾지 못했습니다.");
    this.hooks.workspace(page.workspaceId);
    return page;
  }
  profile(name: unknown): BrowserProfile {
    if (typeof name !== "string" || !name.trim() || name.length > 80 || this.profiles.size >= 32) throw new HttpError(400, "browser_profile", "프로필 이름을 확인해 주세요. 프로필은 32개까지 만들 수 있습니다.");
    const profile = { id: randomUUID(), name: name.trim(), createdAt: Date.now() };
    this.profiles.set(profile.id, profile); this.save(); return profile;
  }
  private requireTabSlot() {
    this.expire();
    const active = [...this.pages.values()].filter(page => page.status === "ready" || page.status === "opening");
    if (active.length >= 64) throw fail("browser_tab_limit", "열린 웹 탭을 닫은 뒤 다시 열어 주세요.");
  }
  create(input: BrowserPageCreate): BrowserPage {
    if (!input || !idOk(input.requestId) || !idOk(input.driverId) || !this.profiles.has(input.profileId)) throw new HttpError(400, "browser_create", "웹 탭과 프로필을 다시 선택해 주세요.");
    const url = webUrl(input.url), workspace = this.hooks.workspace(input.workspaceId), existing = this.pages.get(input.requestId);
    const createHash = fingerprint([input.driverId, input.workspaceId, input.profileId, url]);
    if (existing) {
      if (this.store.getMeta(`shared-browser-create:${input.requestId}`) !== createHash) throw fail("browser_request_reused", "다른 웹 탭에 사용된 요청 ID입니다.");
      return existing;
    }
    if ((this.drivers.get(input.driverId) ?? 0) < Date.now() - 15000) throw fail("browser_driver_missing", "데스크톱 브라우저 연결을 기다린 뒤 다시 열어 주세요.");
    this.requireTabSlot();
    const now = Date.now();
    const page: BrowserPage = { pageId: input.requestId, profileId: input.profileId, driverId: input.driverId, workspaceId: input.workspaceId, workId: workspace.workId, url, title: url === "about:blank" ? "새 탭" : url, status: "opening", sessionId: null, control: { generation: 0, owner: "human" }, native: null, error: null, createdAt: now, updatedAt: now };
    this.pages.set(page.pageId, page); this.store.setMeta(`shared-browser-create:${input.requestId}`, createHash); this.save(); return page;
  }
  /** Reconnect identity/profile/URL, never replay a command from the previous native document. */
  restore(pageId: string, driverId: unknown, forMember = false): BrowserPage {
    const page = this.get(pageId); this.expire();
    if (!idOk(driverId) || (this.drivers.get(driverId) ?? 0) < Date.now() - 15000) throw fail("browser_driver_missing", "데스크톱 브라우저 연결을 기다리고 있습니다.");
    if (page.status === "closed" && page.closedAt !== undefined) throw fail("browser_closed", "닫은 웹 탭입니다.");
    if (page.driverId !== driverId && (this.drivers.get(page.driverId) ?? 0) >= Date.now() - 15000) throw fail("browser_driver_busy", "이전 창의 연결을 마치는 중입니다. 잠시 뒤 자동으로 이어집니다.");
    if (page.driverId === driverId && (page.status === "opening" || page.status === "ready")) return page;
    this.requireTabSlot();
    // Older builds closed pages on host switch but retained their open layout entries.
    // Only a requested, still-open layout tab takes this compatibility path.
    this.settlePage(pageId, "웹 탭을 다시 연결해 이전 동작을 종료했습니다.");
    this.gaps.delete(pageId);
    page.driverId = driverId; page.status = "opening"; page.native = null; page.error = null;
    page.control = { generation: page.control.generation + 1, owner: "human" }; page.updatedAt = Date.now();
    if (forMember) page.nativeCreateGeneration = page.control.generation;
    else delete page.nativeCreateGeneration;
    this.observed.delete(pageId); this.save(); return page;
  }
  /**
   * Skin 2 · B, "다시 열기": a page whose tab was closed opens again as the same page (identity,
   * profile, URL) with a new control generation; no old action is replayed. Only from the list's
   * explicit choice — a stale layout tab still meets restore's "닫은 웹 탭" refusal.
   */
  reopen(pageId: string, driverId: unknown): BrowserPage {
    const page = this.get(pageId); this.expire();
    if (page.status !== "closed" || page.closedAt === undefined) return this.restore(pageId, driverId);
    if (page.forgottenAt !== undefined) throw fail("browser_forgotten", "목록에서 지운 웹 페이지입니다. 새 웹 페이지로 열어 주세요.");
    if (!idOk(driverId) || (this.drivers.get(driverId) ?? 0) < Date.now() - 15000) throw fail("browser_driver_missing", "데스크톱 브라우저 연결을 기다리고 있습니다.");
    this.requireTabSlot();
    const closedAt = page.closedAt;
    delete page.closedAt;
    this.hooks.reopened?.(pageId, closedAt);
    page.driverId = driverId; page.status = "opening"; page.native = null; page.error = null;
    page.control = { generation: page.control.generation + 1, owner: "human" }; page.updatedAt = Date.now();
    this.observed.delete(pageId); this.save(); return page;
  }
  /**
   * Tab sleep (0.5.1): the page's tab has been off screen and its native page is about to be released, as a browser
   * discards a background tab. The record stays as it is — identity, profile, last URL and title, its project, its AI
   * conversation — and `restore` opens it again when the tab is shown. Unlike a page that was lost, nothing is
   * interrupted and nothing is said in its conversation: so it is refused while an AI is using the page (its
   * conversation at work, the AI holding the page, an action on its way). A page that is not open is left as it is.
   */
  rest(pageId: string): BrowserPage {
    const page = this.get(pageId);
    if (page.status !== "ready") return page;
    const working = (id: string | null | undefined) => { try { const session = id ? this.hooks.session(id) : undefined; return Boolean(session && session.status !== "idle" && session.status !== "error"); } catch { return false; } };
    if (page.control.owner !== "human" || working(page.sessionId) || working(page.agentSessionId)
      || [...this.receipts.values()].some(receipt => receipt.job.pageId === pageId && (receipt.status === "queued" || receipt.status === "dispatched"))) throw fail("browser_in_use", "AI가 쓰고 있는 웹 페이지입니다.");
    page.status = "interrupted"; page.native = null; page.error = null; page.restedAt = Date.now();
    page.control = { generation: page.control.generation + 1, owner: "human" }; page.updatedAt = page.restedAt;
    this.observed.delete(pageId); this.save(); return page;
  }
  /**
   * A resting page an AI is asked to use is opened again first: the record goes to "opening" for a connected desktop
   * (its own, else the latest), still marked as rested so that driver makes the page again — the same URL and profile —
   * and this waits until it is there (as a page an agent opens is waited for). A page that was lost, or closed, is not
   * touched: only resting is undone without the person.
   */
  private async awaken(page: BrowserPage, until = Date.now() + this.settleMs): Promise<void> {
    if (page.status !== "interrupted" || page.restedAt === undefined) return;
    const live = (id: string) => (this.drivers.get(id) ?? 0) >= Date.now() - 15000;
    const driverId = live(page.driverId) ? page.driverId : [...this.drivers].sort((a, b) => b[1] - a[1]).find(([id]) => live(id))?.[0];
    if (!driverId) throw fail("browser_driver_missing", "데스크톱 브라우저 연결을 기다리고 있습니다.");
    this.requireTabSlot();
    page.driverId = driverId; page.status = "opening"; page.native = null; page.error = null;
    page.control = { generation: page.control.generation + 1, owner: "human" }; page.updatedAt = Date.now();
    this.observed.delete(page.pageId); this.save();
    while (page.status === "opening" && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
  }
  /**
   * 0.6.2 B2: a page on its way — being opened, or its desktop gone quiet for a moment (`gaps`) — is waited for before
   * an AI's command is answered, up to `until` (`settleMs`, 15 s), by its real state; a document still loading its parts
   * for `loadMs` more at most (a read then sees the page as it finished; a heavy page that never finishes is read as it
   * is). A page lost, closed or resting is not waited for here (resting: `awaken`).
   */
  private async settle(page: BrowserPage, loadMs: number, until = Date.now() + this.settleMs): Promise<void> {
    const loaded = Math.min(until, Date.now() + loadMs);
    while (this.unsettled(page, loaded) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
  }
  /** The page is on its way (see `settle`): only then does a command wait — one that is there runs in the same step. */
  private unsettled(page: BrowserPage, loaded: number): boolean {
    return page.status === "opening" || (page.status === "interrupted" && this.gaps.has(page.pageId))
      || (page.status === "ready" && Boolean(page.native?.loading) && Date.now() < loaded);
  }
  /**
   * Before an AI's turn reads its page's control: its page, if it rests, is opened again; one being opened or
   * reconnected is waited for (B2) instead of answering "not connected yet" at once.
   */
  async wake(sessionId: string): Promise<void> {
    const page = this.agentPage(sessionId);
    if (!page) return;
    const until = Date.now() + this.settleMs;
    await this.awaken(page, until);
    if (this.unsettled(page, 0)) await this.settle(page, 0, until);
  }
  /** Skin 2 · B, "목록에서 지우기": the explicit, final removal from the 웹 list (closing it first if open). */
  forget(pageId: string): BrowserPage {
    const page = this.close(pageId);
    if (page.forgottenAt === undefined) { page.forgottenAt = Date.now(); this.save(); }
    return page;
  }
  /** Closing remains possible with no native page or an unknown previous action result. */
  close(pageId: string): BrowserPage {
    const page = this.get(pageId);
    if (page.status === "closed" && page.closedAt !== undefined) return page;
    page.status = "closed"; page.closedAt = Date.now(); page.updatedAt = page.closedAt; page.error = null; page.native = null; delete page.restedAt; this.gaps.delete(pageId);
    page.control = { generation: page.control.generation + 1, owner: "human" };
    this.observed.delete(pageId); this.settlePage(pageId, "웹 탭을 닫아 이전 동작을 종료했습니다.");
    this.save(); this.hooks.closed?.(pageId); return page;
  }
  private settlePage(pageId: string, error: string) {
    for (const receipt of this.receipts.values()) if (receipt.job.pageId === pageId && (receipt.status === "queued" || receipt.status === "dispatched")) {
      this.finish(receipt, { id: receipt.job.id, pageId, error }, receipt.status === "dispatched" ? "outcome_unknown" : "rejected");
    }
  }
  forgetSession(sessionId: string) {
    let changed = false;
    for (const page of this.pages.values()) {
      if (page.agentSessionId !== sessionId && page.sessionId !== sessionId) continue;
      if (page.agentSessionId === sessionId) delete page.agentSessionId;
      if (page.sessionId === sessionId) page.sessionId = null;
      if (page.control.owner === sessionId) {
        this.settlePage(page.pageId, "CONTROL_REVOKED");
        page.control = { owner: "human", generation: page.control.generation + 1 };
        this.observed.delete(page.pageId);
      }
      page.updatedAt = Date.now();
      changed = true;
    }
    if (changed) this.save();
  }
  attach(pageId: string, session: Session) {
    const page = this.get(pageId);
    if (session.pageAgent?.pageId !== pageId || session.workId !== page.workId || session.workspaceId !== page.workspaceId) throw fail("browser_session_scope", "같은 웹 탭의 대화만 연결할 수 있습니다.");
    page.sessionId = session.id; page.updatedAt = Date.now(); this.save();
  }
  agentPage(sessionId: string): BrowserPage | undefined {
    const session = this.hooks.session(sessionId);
    if (session.pageAgent) return this.get(session.pageAgent.pageId);
    return [...this.pages.values()].reverse().find(page => page.agentSessionId === sessionId && page.workId === session.workId && page.workspaceId === session.workspaceId);
  }
  memberBrowser(sessionId: string): import("@workbench/contracts").MemberToolReadiness["browser"] {
    if (!browserOn(this.hooks.session(sessionId))) return "off";
    const page = this.agentPage(sessionId);
    const cutoff = Date.now() - 15000;
    if (page?.status === "ready" && page.native && (this.drivers.get(page.driverId) ?? 0) > cutoff) return "connected";
    return [...this.drivers.values()].some(at => at > cutoff) ? "available" : "desktop_offline";
  }
  private availableProjectPages(sessionId: string) {
    const session = this.hooks.session(sessionId), own = this.agentPage(sessionId);
    return [...this.pages.values()].filter(page =>
      page.workId === session.workId && page.workspaceId === session.workspaceId
      && (page.status === "ready" || page.restedAt !== undefined)
      && /^https?:\/\//i.test(page.native?.url ?? page.url)
      && (page === own || (!page.agentSessionId && !page.sessionId && page.profileId === "default" && page.control.owner === "human")));
  }
  /** Only advertise the site's origin; a signed link's query and fragment stay inside its tab. */
  projectTabs(sessionId: string) {
    return this.availableProjectPages(sessionId).map(page => {
      const origin = new URL(page.native?.url ?? page.url).origin;
      const title = page.native?.title || page.title;
      return { site: origin, title: /^https?:\/\//i.test(title) ? origin : title.replace(/[\r\n]/g, " ").slice(0, 120) };
    });
  }
  /** Explicit tab-open creates a real desktop page. Background Lightpanda stays separate. */
  async openAgentPage(sessionId: string, url: string, existing = false): Promise<BrowserPage> {
    this.expire();
    const session = this.hooks.session(sessionId);
    const driverId = [...this.drivers].sort((a, b) => b[1] - a[1]).find(([, at]) => at > Date.now() - 15000)?.[0];
    if (!driverId || !session.workspaceId) throw fail("browser_driver_missing", "웹 탭을 열려면 데스크톱 앱에 연결해 주세요.");
    let page = this.agentPage(sessionId);
    if (page && (page.workId !== session.workId || page.workspaceId !== session.workspaceId)) throw fail("browser_session_scope", "같은 작업공간의 웹 탭을 선택해 주세요.");
    if (existing) {
      const address = webUrl(url);
      const available = this.availableProjectPages(sessionId);
      const exact = available.filter(candidate => (candidate.native?.url ?? candidate.url) === address);
      const site = new URL(address).origin;
      const candidates = exact.length || address !== site + "/" ? exact : available.filter(candidate => new URL(candidate.native?.url ?? candidate.url).origin === site);
      if (candidates.length !== 1) throw fail("browser_tab_match", "이 작업공간에서 해당 주소의 연결 가능한 웹 탭 하나를 찾지 못했습니다. 주소와 탭을 확인해 주세요.");
      const target = candidates[0]!;
      const expectedAddress = target.native?.url ?? target.url;
      if (page && page !== target && page.status !== "closed") throw fail("browser_already_connected", "이 대화는 이미 다른 웹 탭을 사용 중입니다.");
      const previous = target.agentSessionId;
      if (target !== page) target.agentSessionId = sessionId;
      try {
        if (target.restedAt !== undefined) await this.awaken(target);
        if (target.native?.loading) await this.waitForDocument(target);
        if (target.native?.url !== expectedAddress) throw fail("browser_tab_changed", "탭 주소가 바뀌었습니다. 현재 주소를 확인해 주세요.");
        await this.control(target.pageId, sessionId, target.control.generation);
      } catch (error) {
        if (target !== page && target.agentSessionId === sessionId) target.agentSessionId = previous;
        this.save();
        throw error;
      }
      if (page && page !== target) delete page.agentSessionId;
      this.save();
      return target;
    }
    const taken = page?.status === "ready" && page.agentSessionId === sessionId && page.control.owner === "human" && page.control.generation > 0 && !session.pageAgent;
    if (page?.restedAt !== undefined) await this.awaken(page);
    const newDocument = !page || page.status === "closed" || taken;
    if (page?.status === "interrupted") {
      const sameDriver = (this.drivers.get(page.driverId) ?? 0) > Date.now() - 15000;
      page = this.restore(page.pageId, sameDriver ? page.driverId : driverId, true);
    } else if (!page || page.status === "closed" || taken) {
      const previous = page;
      page = this.create({ requestId: randomUUID(), driverId, workspaceId: session.workspaceId, profileId: "default", url });
      if (taken && previous) delete previous.agentSessionId;
      page.agentSessionId = sessionId; this.save();
    }
    const generation = page.control.generation;
    await this.waitForDocument(page, newDocument && url !== "about:blank");
    await this.control(page.pageId, sessionId, generation);
    return page;
  }
  async waitForPage(sessionId: string, url: string) {
    const page = this.agentPage(sessionId);
    if (!page) throw fail("browser_missing", "프로젝트 미리보기 탭 연결이 끝났습니다.");
    await this.waitForDocument(page, true, url);
  }
  private async waitForDocument(page: BrowserPage, expectWebPage = true, url?: string) {
    // The document asked for is there: its address (not a blank page before it).
    const there = () => Boolean(page.native) && !(url && page.native!.url !== url) && !(expectWebPage && page.native!.url === "about:blank");
    const loading = () => page.status === "opening" || (page.status === "interrupted" && this.gaps.has(page.pageId))
      || (page.status === "ready" && (!there() || Boolean(page.native?.loading)));
    const until = Date.now() + this.settleMs;
    while (loading() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
    this.requireReady(page);
    // 0.6.2 B2: a document that is there but still loading its parts after the wait is used as it is (a heavy page
    // may never finish); only one that never came is "still opening".
    if (!there()) throw fail("browser_page_loading", "웹 탭에서 문서를 여는 중입니다. 문서가 열린 뒤 다시 확인해 주세요.");
  }
  receipt(id: string) { const receipt = this.readReceipt(id); return receipt ? { status: receipt.status, result: receipt.result } : null; }
  async control(pageId: string, owner: unknown, expectedGeneration: unknown): Promise<BrowserPage> {
    const page = this.get(pageId); this.requireReady(page);
    if (typeof owner !== "string" || (owner !== "human" && owner !== page.sessionId && owner !== page.agentSessionId) || !Number.isSafeInteger(expectedGeneration)) throw fail("browser_control", "이 웹 탭의 사람 또는 AI 대화를 선택해 주세요.");
    if (page.control.owner === owner && page.control.generation === expectedGeneration) return page;
    const generation = Number(expectedGeneration) + 1, id = `control-${pageId}-${generation}`;
    if (page.control.generation === generation && page.control.owner === owner) {
      const existing = this.waiters.get(id);
      if (existing) await existing.promise;
      else if (this.receipts.get(id)?.status !== "completed") throw fail("browser_control_unknown", "제어권 인계 결과를 확인하지 못했습니다. 현재 페이지 상태를 확인해 주세요.");
      return this.get(pageId);
    }
    if (page.control.generation !== expectedGeneration) throw fail("browser_control_changed", "제어권이 바뀌었습니다. 현재 상태에서 다시 선택해 주세요.");
    page.control = { generation, owner }; page.updatedAt = Date.now(); this.observed.delete(pageId); this.save();
    // Invalidate queued old actions now. Dispatched actions are fenced in the actual document.
    for (const receipt of this.receipts.values()) if (receipt.job.pageId === pageId && receipt.status === "queued" && receipt.job.action.kind !== "control") this.finish(receipt, { id: receipt.job.id, pageId, error: "CONTROL_REVOKED: 제어권을 인계해 실행하지 않았습니다." }, "rejected");
    const result = await this.enqueue(page, id, { kind: "control", control: page.control }, null, page.control);
    if (result.error) throw fail("browser_control_failed", result.error);
    return this.get(pageId);
  }
  human(pageId: string, input: { requestId: string; action: unknown; expected?: BrowserObservation }) {
    const page = this.get(pageId), action = pageAction(input.action);
    const existing = this.readReceipt(input.requestId);
    if (existing) return this.replay(existing, page, action);
    this.requireReady(page);
    if (page.control.owner !== "human" && !observationAction(action)) throw fail("browser_agent_control", "‘직접 조작’을 눌러 제어권을 받은 뒤 이동해 주세요.");
    return this.enqueue(page, input.requestId, action, input.expected ?? null, page.control);
  }
  generation(sessionId: string): BrowserControl {
    const page = this.agentPage(sessionId);
    if (!page) throw fail("browser_missing", "연결된 웹 탭이 없습니다.");
    this.requireReady(page);
    return { ...page.control };
  }
  async agent(sessionId: string, requestId: string, command: string, args: string[], control: BrowserControl, preview?: BrowserDocument) {
    const page = this.agentPage(sessionId);
    if (!page) throw fail("browser_missing", "연결된 웹 탭이 없습니다.");
    let action: BrowserAction;
    if (["snapshot", "links"].includes(command) || (command === "open" && !args.length)) action = { kind: "snapshot" };
    else if (command === "read") {
      if (args.length > 2 || args.some(value => !/^\d+$/.test(value))) throw fail("browser_read", "read [offset] [limit] 형식으로 사용하세요. limit은 1~24000입니다.");
      action = pageAction({ kind: "read", offset: Number(args[0] ?? 0), limit: Number(args[1] ?? 12000) });
    }
    else if (command === "project-capture") {
      if (!page.native?.capabilities.includes("project_capture")) throw fail("preview_capture_unavailable", "연결된 데스크톱이 프로젝트 화면 캡처를 지원하지 않습니다. 같은 버전으로 업데이트한 뒤 다시 연결해 주세요.");
      const width = Number(args[1]), height = Number(args[2]);
      if (args[0] !== page.native?.url || !Number.isInteger(width) || !Number.isInteger(height)
        || width < 160 || height < 160 || width > 2560 || height > 2560 || width * height > 2_100_000) throw fail("preview_size", "현재 프로젝트 미리보기와 화면 크기를 확인하세요. 최대 210만 화소입니다.");
      action = { kind: "capture-preview", url: args[0]!, width, height };
    }
    else if (command === "open" || command === "goto") action = pageAction({ kind: "navigate", url: args[0] });
    else if (["go-back", "go-forward", "reload", "close"].includes(command)) action = { kind: command === "go-back" ? "back" : command === "go-forward" ? "forward" : command as "reload" | "close" };
    else if (command === "click") action = pageAction({ kind: "click", ref: args[0] });
    else if (command === "fill" || command === "select") action = pageAction({ kind: command, ref: args[0], value: args.slice(1).join(" ") });
    else if (command === "press" && args.length === 1 && (preview ? isPreviewShortcut(args[0]!) : isPageNavigationKey(args[0]!))) action = { kind: "press-page", key: args[0]! };
    else if (command === "press") action = pageAction({ kind: "press", ref: args[0], key: args[1] });
    else if (command === "scroll") action = pageAction({ kind: "scroll", x: Number(args[0] ?? 0), y: Number(args[1] ?? 0) });
    else throw fail("browser_command_unsupported", `공유 웹 탭은 ${command} 명령을 지원하지 않습니다. playwright-cli --help에서 지원 명령을 확인하세요.`);
    const id = `${sessionId}-${requestId}`, prior = this.readReceipt(id);
    if (prior) return this.replay(prior, page, action);
    // A resting page is opened again; one being opened or reconnected is waited for, and a read waits for the document
    // to finish loading (B2) — all within one bound. A page that is there and loaded is used in the same step, as before.
    const until = Date.now() + this.settleMs, loadMs = observationAction(action) ? READ_LOAD_MS : 0;
    if (page.status === "interrupted" && page.restedAt !== undefined) await this.awaken(page, until);
    if (this.unsettled(page, Date.now() + loadMs)) await this.settle(page, loadMs, until);
    this.requireReady(page);
    if (!observationAction(action) && (control.owner !== sessionId || !sameControl(control, page.control))) throw fail("CONTROL_REVOKED", "사용자가 페이지를 직접 조작해 이번 동작을 멈췄습니다. 다음 채팅 요청에서 이어가세요. 이 동작은 실행되지 않았습니다.");
    const seen = this.observed.get(page.pageId);
    const expected = observationAction(action) ? null : (preview && action.kind === "press-page" ? seen?.afterKey ?? seen?.snapshot : seen?.snapshot) ?? null;
    if (preview && (!sameBrowserDocument(preview, page.native) || !expected || expected.target.navigationRevision !== preview.navigationRevision)) throw fail("STALE_DOCUMENT", "프로젝트 미리보기가 바뀌었습니다. 다시 관찰한 뒤 조작하세요.");
    if ("ref" in action && !expected) throw fail("STALE_DOCUMENT", "먼저 snapshot으로 이 페이지의 현재 요소를 읽어 주세요.");
    return this.enqueue(page, id, action, expected, control);
  }
  private replay(receipt: Receipt, page: BrowserPage, action: BrowserAction): Promise<BrowserJobResult> {
    if (receipt.job.pageId !== page.pageId || fingerprint(receipt.job.action) !== fingerprint(action)) throw fail("browser_request_reused", "다른 웹 동작에 사용한 요청 ID입니다.");
    return this.waiters.get(receipt.job.id)?.promise ?? Promise.resolve(receipt.result ?? { id: receipt.job.id, pageId: page.pageId, error: "동작 결과를 확인하지 못했습니다. 자동으로 다시 실행하지 않았습니다." });
  }
  private requireReady(page: BrowserPage) {
    this.expire();
    if (page.status !== "ready" || !page.native) throw fail("browser_interrupted", page.error || "웹 페이지가 아직 연결되지 않았습니다.");
    this.hooks.workspace(page.workspaceId);
  }
  private enqueue(page: BrowserPage, id: string, action: BrowserAction, expected: BrowserObservation | null, control: BrowserControl): Promise<BrowserJobResult> {
    if (!idOk(id)) throw new HttpError(400, "browser_request", "웹 요청 ID를 확인해 주세요.");
    if (this.receipts.size >= 4000) {
      for (const [oldId, receipt] of this.receipts) if (receipt.status === "completed" || receipt.status === "rejected") { this.receipts.delete(oldId); if (this.receipts.size < 3000) break; }
      if (this.receipts.size >= 4000) throw fail("browser_receipt_limit", "확인이 필요한 웹 동작 기록이 많습니다. 브라우저 연결을 확인해 주세요.");
    }
    const job: BrowserJob = { id, pageId: page.pageId, driverId: page.driverId, action, expected, control: { ...control }, deadline: Date.now() + 20000 };
    this.persistReceipt({ job, hash: fingerprint(job), status: "queued", result: null });
    let done!: (result: BrowserJobResult) => void;
    const promise = new Promise<BrowserJobResult>(resolve => { done = resolve; });
    const timer = setTimeout(() => {
      const receipt = this.receipts.get(id);
      if (receipt) this.finish(receipt, { id, pageId: page.pageId, error: receipt.status === "dispatched" ? "실행 결과를 확인할 수 없습니다. 페이지를 확인한 뒤 계속하세요. 자동 재실행하지 않았습니다." : "브라우저가 연결되지 않아 실행하지 않았습니다." }, receipt.status === "dispatched" ? "outcome_unknown" : "rejected");
    }, 20500); timer.unref();
    this.waiters.set(id, { promise, resolve: done, timer }); return promise;
  }
  poll(input: BrowserDriverPoll): BrowserDriverReply {
    if (!input || !idOk(input.driverId) || !Array.isArray(input.pages) || input.pages.length > 64 || !Array.isArray(input.results) || input.results.length > 128) throw new HttpError(400, "browser_driver", "브라우저 연결 정보가 올바르지 않습니다.");
    this.drivers.set(input.driverId, Date.now());
    let changed = false;
    for (const native of input.pages) {
      const page = this.pages.get(native.pageId);
      if (!page || page.driverId !== input.driverId || page.profileId !== native.profileId || page.status === "closed") continue;
      if (!Number.isSafeInteger(native.navigationRevision) || !native.control || !Number.isSafeInteger(native.control.generation) || (native.control.owner !== "human" && native.control.owner !== page.sessionId && native.control.owner !== page.agentSessionId)) continue;
      // 0.6.2 B2: a page its desktop went quiet on is taken back now (`resumed`); any other interrupted page waits for an explicit restore.
      if (page.status === "interrupted" && !this.resumed(page, native)) continue;
      if (page.status === "opening" && page.nativeCreateGeneration !== undefined && native.control.generation < page.control.generation) continue;
      if (native.control.generation > page.control.generation) { page.control = { ...native.control }; this.observed.delete(page.pageId); }
      if (JSON.stringify(page.native) !== JSON.stringify(native) || page.status !== "ready") {
        delete page.restedAt;
        delete page.nativeCreateGeneration;
        page.native = native; page.url = native.url; page.title = native.title || native.url; page.status = "ready"; page.error = native.error; page.updatedAt = Date.now(); changed = true;
      }
    }
    const present = new Set(input.pages.map(page => page.pageId));
    const closed = new Set(input.results.filter(result => !result.error && this.receipts.get(result.id)?.job.action.kind === "close" && this.receipts.get(result.id)?.job.driverId === input.driverId).map(result => result.pageId));
    for (const page of this.pages.values()) if (page.driverId === input.driverId && page.status === "ready" && !present.has(page.pageId) && !closed.has(page.pageId)) { this.interrupt(page, "실제 웹 페이지가 닫혀 작업을 멈췄습니다. 다른 브라우저로 이동하지 않았습니다."); changed = true; }
    // Its desktop is back: a page it went quiet on and was not taken back above waits no more (an explicit restore
    // reconnects it), and one it no longer reports at all is lost.
    for (const page of this.pages.values()) {
      if (page.driverId !== input.driverId || page.status !== "interrupted" || !this.gaps.delete(page.pageId)) continue;
      if (!present.has(page.pageId)) { page.error = "실제 웹 페이지가 닫혀 작업을 멈췄습니다. 다른 브라우저로 이동하지 않았습니다."; changed = true; }
    }
    for (const result of input.results) {
      const receipt = this.receipts.get(result.id);
      if (!receipt || receipt.job.driverId !== input.driverId || receipt.job.pageId !== result.pageId || !["dispatched", "outcome_unknown"].includes(receipt.status)) continue;
      this.finish(receipt, result, result.outcome === "unknown" ? "outcome_unknown" : result.error ? "rejected" : "completed");
      const page = this.pages.get(result.pageId);
      if (!page) continue;
      if (!result.error && receipt.job.action.kind === "close" && page.driverId === input.driverId && sameControl(page.control, receipt.job.control)) { this.close(page.pageId); changed = true; }
      if (!result.error && sameControl(page.control, receipt.job.control)) {
        const afterKey = receipt.job.action.kind === "press-page" ? result.afterKey : undefined;
        const observation = afterKey ?? result.observation;
        if (observation && observation.target.pageId === page.pageId && observation.target.profileId === page.profileId) {
          this.observed.set(page.pageId, afterKey ? { ...this.observed.get(page.pageId), afterKey } : { snapshot: observation });
        }
      }
    }
    const jobs: BrowserJob[] = [];
    // Handoffs are dispatched ahead of queued actions, and native execution checks the fence again.
    const queued = [...this.receipts.values()].filter(r => r.job.driverId === input.driverId && r.status === "queued").sort((a, b) => Number(b.job.action.kind === "control") - Number(a.job.action.kind === "control"));
    for (const receipt of queued.slice(0, 32)) {
      const page = this.pages.get(receipt.job.pageId);
      if (!page || page.status !== "ready" || receipt.job.deadline <= Date.now() || (!observationAction(receipt.job.action) && !sameControl(page.control, receipt.job.control))) { this.finish(receipt, { id: receipt.job.id, pageId: receipt.job.pageId, error: "CONTROL_REVOKED: 페이지 또는 제어권이 바뀌어 실행하지 않았습니다." }, "rejected"); continue; }
      receipt.status = "dispatched"; this.persistReceipt(receipt); jobs.push(receipt.job);
    }
    if (changed) this.save();
    return { driverId: input.driverId, jobs, ...this.list() } as BrowserDriverReply;
  }
  private finish(receipt: Receipt, result: BrowserJobResult, status: Receipt["status"]) {
    receipt.status = status;
    // Deliver image bytes once to the waiting session. A replay must never revive an old screen.
    receipt.result = result.screenshot ? { id: result.id, pageId: result.pageId, error: "이 캡처는 이미 전달했습니다. 현재 화면을 새로 찍어 주세요." } : result;
    // Page text is transient: durable receipts keep only identity/result status, not private DOM copies.
    this.persistReceipt(receipt);
    const waiter = this.waiters.get(receipt.job.id);
    if (waiter) { clearTimeout(waiter.timer); this.waiters.delete(receipt.job.id); waiter.resolve(result); }
  }
  private interrupt(page: BrowserPage, error: string) {
    page.status = "interrupted"; page.error = error; delete page.restedAt; page.control = { generation: page.control.generation + 1, owner: "human" }; this.observed.delete(page.pageId);
    if (page.sessionId) this.hooks.interrupted(page.sessionId, error);
  }
  private expire() {
    let changed = false;
    for (const page of this.pages.values()) if ((page.status === "ready" || page.status === "opening") && (this.drivers.get(page.driverId) ?? 0) < Date.now() - 15000) {
      // 0.6.2 B2: a page that was there is kept to be taken back when its desktop reports it again (`resumed`).
      if (page.status === "ready") this.gaps.set(page.pageId, { control: { ...page.control }, observed: this.observed.get(page.pageId) });
      this.interrupt(page, "웹 탭을 다시 연결하고 있습니다."); changed = true;
    }
    if (changed) this.save();
  }
  /**
   * 0.6.2 B2: a page interrupted only because its desktop went quiet (`expire`) is the same page when that desktop reports
   * it again. Nothing changed on it meanwhile (its control as it was): its control and last observation stand. A person's
   * input meanwhile moved the page's control on (the page script raises it): that is taken, without the old observation.
   * Anything else (an older document) waits for an explicit restore. True when the page is taken back.
   */
  private resumed(page: BrowserPage, native: NativeBrowserPage): boolean {
    const gap = this.gaps.get(page.pageId);
    if (!gap) return false;
    this.gaps.delete(page.pageId);
    if (sameControl(native.control, gap.control)) {
      page.control = { ...gap.control };
      if (gap.observed) this.observed.set(page.pageId, gap.observed);
    } else if (Number.isSafeInteger(native.control?.generation) && native.control.generation > gap.control.generation) page.control = { ...native.control };
    else return false;
    page.status = "ready"; page.error = null; page.native = null;
    return true;
  }
  shutdown() {
    clearInterval(this.timer);
    for (const receipt of this.receipts.values()) if (receipt.status === "queued" || receipt.status === "dispatched") this.finish(receipt, { id: receipt.job.id, pageId: receipt.job.pageId, error: "호스트가 종료되어 웹 동작 결과를 확인하지 못했습니다." }, receipt.status === "dispatched" ? "outcome_unknown" : "rejected");
  }
}
