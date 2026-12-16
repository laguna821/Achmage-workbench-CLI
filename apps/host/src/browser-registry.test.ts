import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { assertFreshTarget, type BrowserObservation, type BrowserPage, type NativeBrowserPage, type Session } from "@workbench/contracts";
import { Store } from "./store.ts";
import { BrowserRegistry, pageAction, webUrl } from "./browser-registry.ts";
import { SessionManager } from "./sessions.ts";
import { EventBus } from "./bus.ts";
import { emptyStatus, type ProviderAdapter } from "./providers/types.ts";

const cleanup: (() => void | Promise<void>)[] = [];
it("opens an actual blank tab without admitting arbitrary about, data or script documents", () => {
  expect(webUrl("about:blank")).toBe("about:blank");
  for (const input of ["about:config", "about:blank#payload", "data:text/html,hello", "javascript:alert(1)", "file:///tmp/example.html"]) expect(() => webUrl(input)).toThrow();
  const { registry, driverId } = fixture();
  const page = registry.create({ requestId: randomUUID(), driverId, profileId: "default", workspaceId: "workspace", url: "about:blank" });
  expect(page.url).toBe("about:blank"); expect(page.title).toBe("새 탭");
});
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const native = (page: BrowserPage): NativeBrowserPage => ({ pageId: page.pageId, profileId: page.profileId, navigationRevision: 1, capabilities: ["observe", "navigate", "dom_actions"], url: page.url, title: "동일 주소", loading: false, control: { ...page.control }, popups: [], error: null });
function fixture(options: { settleMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wb-pages-")), store = new Store(join(dir, "state.sqlite"));
  const interrupted = vi.fn(), sessions = new Map<string, Session>();
  const hooks = { workspace: (_id: string) => ({ workId: "work" }), session: (id: string) => sessions.get(id)!, interrupted };
  const registry = new BrowserRegistry(store, hooks, options), driverId = randomUUID();
  registry.poll({ driverId, pages: [], results: [] });
  cleanup.push(() => { registry.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const create = () => registry.create({ requestId: randomUUID(), driverId, profileId: "default", workspaceId: "workspace", url: "https://example.com" });
  return { registry, store, sessions, driverId, create, hooks, interrupted };
}
it("pages long rendered text on the same authenticated page without asking for write control", async () => {
  const { registry, driverId, create, sessions } = fixture(), page = create(), state = native(page);
  const child = { id: "reader", workId: "work", workspaceId: "workspace", pageAgent: { pageId: page.pageId, parentSessionId: "parent" } } as Session;
  sessions.set(child.id, child); registry.attach(page.pageId, child);
  registry.poll({ driverId, pages: [state], results: [] });
  const pending = registry.agent(child.id, "long-read", "read", ["24000", "12000"], state.control);
  const job = registry.poll({ driverId, pages: [state], results: [] }).jobs[0]!;
  expect(job.action).toEqual({ kind: "read", offset: 24000, limit: 12000 });
  expect(job.pageId).toBe(page.pageId);
  const observation = { target: state, documentNonce: "signed-in-document", observedAt: Date.now(), text: "PRIVATE ARTICLE TAIL" };
  registry.poll({ driverId, pages: [state], results: [{ id: job.id, pageId: page.pageId, observation }] });
  expect((await pending).observation?.text).toBe("PRIVATE ARTICLE TAIL");
  for (const args of [["-1"], ["NaN"], ["0", "24001"], ["0", "1", "ignored"]]) {
    await expect(registry.agent(child.id, randomUUID(), "read", args, state.control)).rejects.toThrow();
  }
  expect(() => pageAction({ kind: "read", offset: 0, limit: 0 })).toThrow();
});
it("restores the same identity and profile after restart only through an explicit authenticated restore", () => {
  const { registry, store, create, driverId, hooks } = fixture();
  const a = create(), b = create();
  const states = [native(a), native(b)];
  registry.poll({ driverId, pages: states, results: [] });
  expect(a.pageId).not.toBe(b.pageId);
  registry.poll({ driverId, pages: states.slice().reverse(), results: [] }); // moving panes does not navigate
  expect(registry.get(a.pageId).native?.navigationRevision).toBe(1);
  registry.shutdown();
  const resumed = new BrowserRegistry(store, hooks); cleanup.push(() => resumed.shutdown());
  resumed.poll({ driverId, pages: states, results: [] });
  expect(resumed.get(a.pageId).status).toBe("interrupted");
  expect(resumed.get(b.pageId).status).toBe("interrupted");
  const freshDriver = randomUUID();
  resumed.poll({ driverId: freshDriver, pages: [], results: [] });
  // This test explicitly polls the old driver above: a live owner cannot be stolen.
  expect(() => resumed.restore(a.pageId, freshDriver)).toThrow();
  const restored = resumed.restore(a.pageId, driverId);
  expect(restored).toMatchObject({ pageId: a.pageId, profileId: a.profileId, url: a.url, status: "opening", control: { owner: "human" } });
  resumed.poll({ driverId, pages: [native(restored)], results: [] });
  expect(resumed.get(a.pageId).status).toBe("ready");
  expect(resumed.get(b.pageId).status).toBe("interrupted");
});
it("recovers a legacy closed layout tab, but keeps an explicitly closed tab closed across restart", () => {
  const { registry, store, hooks, create } = fixture(), page = create();
  page.status = "closed";
  store.setMeta("shared-browser:v1", JSON.stringify({ ...registry.list(), pages: [page] }));
  registry.shutdown();
  const resumed = new BrowserRegistry(store, hooks); cleanup.push(() => resumed.shutdown());
  const driverId = randomUUID(); resumed.poll({ driverId, pages: [], results: [] });
  expect(resumed.restore(page.pageId, driverId)).toMatchObject({ pageId: page.pageId, url: page.url, status: "opening" });
  resumed.poll({ driverId, pages: [native(resumed.get(page.pageId))], results: [] });
  resumed.poll({ driverId, pages: [], results: [] }); // lost native view
  resumed.close(page.pageId);
  expect(resumed.list().closedPageIds).toContain(page.pageId);
  resumed.shutdown();
  const final = new BrowserRegistry(store, hooks); cleanup.push(() => final.shutdown());
  final.poll({ driverId, pages: [], results: [] });
  expect(() => final.restore(page.pageId, driverId)).toThrow("닫은 웹 탭");
  expect(final.list().pages).toHaveLength(0);
});
it("does not let a late close receipt from the old driver close a restored page", async () => {
  const { registry, store, hooks, driverId, create } = fixture(), page = create();
  registry.poll({ driverId, pages: [native(page)], results: [] });
  const pending = registry.human(page.pageId, { requestId: "close-before-restart", action: { kind: "close" } });
  const job = registry.poll({ driverId, pages: [native(page)], results: [] }).jobs[0]!;
  registry.shutdown(); await pending;
  const resumed = new BrowserRegistry(store, hooks); cleanup.push(() => resumed.shutdown());
  const nextDriver = randomUUID(); resumed.poll({ driverId: nextDriver, pages: [], results: [] });
  const restored = resumed.restore(page.pageId, nextDriver);
  resumed.poll({ driverId: nextDriver, pages: [native(restored)], results: [] });
  resumed.poll({ driverId, pages: [], results: [{ id: job.id, pageId: page.pageId }] });
  expect(resumed.get(page.pageId).status).toBe("ready");
  expect(resumed.poll({ driverId: nextDriver, pages: [native(restored)], results: [] }).jobs).toEqual([]);
});
it("fences an approved old action after human takeover and does not replay an unknown dispatch", async () => {
  const { registry, driverId, create, sessions } = fixture(), page = create();
  const state = native(page);
  registry.poll({ driverId, pages: [state], results: [] });
  const child = { id: "child", workId: "work", workspaceId: "workspace", pageAgent: { pageId: page.pageId, parentSessionId: "parent" } } as Session;
  sessions.set(child.id, child); registry.attach(page.pageId, child);
  const grant = registry.control(page.pageId, child.id, 0);
  const controlJob = registry.poll({ driverId, pages: [state], results: [] }).jobs[0]!;
  state.control = { ...controlJob.control };
  registry.poll({ driverId, pages: [state], results: [{ id: controlJob.id, pageId: page.pageId, page: state }] });
  await grant;
  const observed: BrowserObservation = { target: state, documentNonce: "doc-1", observedAt: Date.now(), text: "PRIVATE PAGE TEXT" };
  const snapshot = registry.agent(child.id, "read-1", "snapshot", [], state.control);
  const readJob = registry.poll({ driverId, pages: [state], results: [] }).jobs[0]!;
  registry.poll({ driverId, pages: [state], results: [{ id: readJob.id, pageId: page.pageId, observation: observed }] }); await snapshot;
  const old = { ...state.control };
  state.control = { generation: old.generation + 1, owner: "human" }; // real trusted pointer input
  registry.poll({ driverId, pages: [state], results: [] });
  await expect(registry.agent(child.id, "late-click", "click", ["e1"], old)).rejects.toMatchObject({ code: "CONTROL_REVOKED" });
  expect(registry.poll({ driverId, pages: [state], results: [] }).jobs).toHaveLength(0);
  const input = { requestId: randomUUID(), action: { kind: "navigate", url: "https://example.org" } };
  const pending = registry.human(page.pageId, input);
  expect(registry.poll({ driverId, pages: [state], results: [] }).jobs).toHaveLength(1);
  registry.shutdown();
  expect((await pending).error).toBeTruthy();
  expect(registry.receipt(input.requestId)?.status).toBe("outcome_unknown");
  const again = await registry.human(page.pageId, input);
  expect(again.error).toBeTruthy();
  expect(registry.poll({ driverId, pages: [state], results: [] }).jobs).toHaveLength(0);
});
it("uses the confirmed post-key route for a second preview arrow while an older element reference stays stale", async () => {
  const { registry, driverId, create, sessions } = fixture(), page = create(), state = native(page);
  const child = { id: "reader", workId: "work", workspaceId: "workspace", pageAgent: { pageId: page.pageId, parentSessionId: "parent" } } as Session;
  sessions.set(child.id, child); registry.attach(page.pageId, child);
  registry.poll({ driverId, pages: [state], results: [] });
  const claim = registry.control(page.pageId, child.id, 0);
  const [control] = registry.poll({ driverId, pages: [state], results: [] }).jobs;
  state.control = { ...control!.control };
  registry.poll({ driverId, pages: [state], results: [{ id: control!.id, pageId: page.pageId, page: state }] });
  await claim;
  const target = () => ({ pageId: state.pageId, profileId: state.profileId, navigationRevision: state.navigationRevision, capabilities: [] });
  const observation = { target: target(), documentNonce: "ten", observedAt: 1, text: "[e1] button" };
  const read = registry.agent(child.id, "observe", "snapshot", [], state.control);
  const [observing] = registry.poll({ driverId, pages: [state], results: [] }).jobs;
  registry.poll({ driverId, pages: [state], results: [{ id: observing!.id, pageId: page.pageId, observation }] }); await read;
  const right = registry.agent(child.id, "right", "press", ["ArrowRight"], state.control, { ...state });
  const [first] = registry.poll({ driverId, pages: [state], results: [] }).jobs;
  expect(first!.expected?.documentNonce).toBe("ten");
  state.url += "#11"; state.navigationRevision++;
  const after = { target: target(), documentNonce: "eleven", observedAt: 2, text: "" };
  registry.poll({ driverId, pages: [state], results: [{ id: first!.id, pageId: page.pageId, page: state, afterKey: after }] }); await right;
  await expect(registry.agent(child.id, "click-from-ten", "click", ["e1"], state.control, { ...state })).rejects.toMatchObject({ code: "STALE_DOCUMENT" });
  const left = registry.agent(child.id, "left", "press", ["ArrowLeft"], state.control, { ...state });
  const [second] = registry.poll({ driverId, pages: [state], results: [] }).jobs;
  expect(second?.expected?.documentNonce).toBe("eleven");
  registry.poll({ driverId, pages: [state], results: [{ id: second!.id, pageId: page.pageId, page: state }] }); await left;
});

it("rejects old document identity while preserving the same page through pane moves", () => {
  const a: BrowserObservation = { target: { pageId: "a", profileId: "default", navigationRevision: 2, capabilities: [] }, documentNonce: "doc-a", observedAt: 1, text: "" };
  expect(() => assertFreshTarget({ ...a }, a)).not.toThrow();
  expect(() => assertFreshTarget({ ...a, target: { ...a.target, navigationRevision: 3 }, documentNonce: "doc-b" }, a)).toThrow("STALE_DOCUMENT");
  expect(() => assertFreshTarget({ ...a, target: { ...a.target, pageId: "b" } }, a)).toThrow("STALE_DOCUMENT");
});
it("connects an explicitly named project tab without reloading it or attaching another workspace or member", async () => {
  const { registry, driverId, create, sessions } = fixture();
  const page = create(), state = native(page);
  const member = { id: "member", workId: "work", workspaceId: "workspace" } as Session;
  sessions.set(member.id, member);
  sessions.set("other", { ...member, id: "other", workspaceId: "other-space" });
  state.url = "https://example.com/articles/1?read=private";
  state.title = "열어 둔 글";
  registry.poll({ driverId, pages: [state], results: [] });
  expect(registry.projectTabs("other")).toEqual([]);
  expect(registry.projectTabs(member.id)).toEqual([{ site: "https://example.com", title: "열어 둔 글" }]);
  await expect(registry.openAgentPage("other", page.url, true)).rejects.toThrow("찾지 못했습니다");
  const pending = registry.openAgentPage(member.id, "https://example.com", true);
  const { jobs } = registry.poll({ driverId, pages: [state], results: [] });
  expect(jobs.map(job => job.action.kind)).toEqual(["control"]);
  state.control = jobs[0]!.control;
  registry.poll({ driverId, pages: [state], results: [{ id: jobs[0]!.id, pageId: page.pageId, page: state }] });
  expect((await pending).pageId).toBe(page.pageId);
  sessions.set("second", { ...member, id: "second" });
  expect(registry.projectTabs("second")).toEqual([]);
  await expect(registry.openAgentPage("second", page.url, true)).rejects.toThrow("찾지 못했습니다");
  expect(registry.list().pages).toHaveLength(1);
});

it("waits for the native document to finish loading before dispatching the first control job", async () => {
  const { registry, driverId, sessions } = fixture();
  const member = { id: "new-member", workId: "work", workspaceId: "workspace" } as Session;
  sessions.set(member.id, member);
  const pending = registry.openAgentPage(member.id, "https://example.com");
  const page = registry.list().pages[0]!, state = native(page);
  state.loading = true;
  registry.poll({ driverId, pages: [state], results: [] });
  await new Promise(done => setTimeout(done, 70));
  expect(registry.poll({ driverId, pages: [state], results: [] }).jobs).toHaveLength(0);
  state.loading = false;
  registry.poll({ driverId, pages: [state], results: [] });
  await vi.waitFor(() => {
    const job = registry.poll({ driverId, pages: [state], results: [] }).jobs[0];
    expect(job?.action.kind).toBe("control");
    state.control = job!.control;
    registry.poll({ driverId, pages: [state], results: [{ id: job!.id, pageId: page.pageId, page: state }] });
  });
  expect((await pending).pageId).toBe(page.pageId);
});

it("opens a real driver page for a main agent while keeping its page chat independent", async () => {
  const { registry, sessions, driverId } = fixture();
  const main = { id: "main", workId: "work", workspaceId: "workspace" } as Session;
  sessions.set(main.id, main);
  const states = new Map<string, NativeBrowserPage>();
  const driver = setInterval(() => {
    for (const page of registry.list().pages) if (!states.has(page.pageId)) states.set(page.pageId, native(page));
    const jobs = registry.poll({ driverId, pages: [...states.values()], results: [] }).jobs;
    for (const job of jobs) {
      const state = states.get(job.pageId)!;
      if (job.action.kind === "control") state.control = job.control;
      registry.poll({ driverId, pages: [...states.values()], results: [{ id: job.id, pageId: job.pageId, page: state }] });
    }
  }, 10);
  try {
    const page = await registry.openAgentPage(main.id, "https://example.com");
    expect(page.agentSessionId).toBe(main.id); expect(page.sessionId).toBeNull();
    expect(page.control.owner).toBe(main.id); expect(registry.agentPage(main.id)?.pageId).toBe(page.pageId);
    const child = { id: "child", workId: "work", workspaceId: "workspace", pageAgent: { pageId: page.pageId, parentSessionId: main.id } } as Session;
    sessions.set(child.id, child); registry.attach(page.pageId, child);
    expect(registry.agentPage(main.id)?.pageId).toBe(registry.agentPage(child.id)?.pageId);
    expect(page.sessionId).toBe(child.id);
    await expect(registry.control(page.pageId, "unrelated", page.control.generation)).rejects.toThrow();
    page.status = "closed";
    expect(registry.agentPage(main.id)?.status).toBe("closed"); // do not silently switch back to Lightpanda
  } finally { clearInterval(driver); }
});
it("reconnects the same member tab, fences its earlier request and respects a takeover while loading", async () => {
  const { registry, driverId, sessions, create } = fixture();
  const member = { id: "member", workId: "work", workspaceId: "workspace" } as Session;
  sessions.set(member.id, member);
  const page = create();
  page.agentSessionId = member.id;
  page.control = { owner: member.id, generation: 1 };
  const state = native(page);
  registry.poll({ driverId, pages: [state], results: [] });
  const pending = registry.agent(member.id, "old-navigation", "reload", [], state.control);
  expect(registry.poll({ driverId, pages: [state], results: [] }).jobs).toHaveLength(1);
  registry.poll({ driverId, pages: [], results: [] });

  const nextUrl = "https://example.org/new-document";
  const reconnect = registry.openAgentPage(member.id, nextUrl);
  await vi.waitFor(() => expect(registry.get(page.pageId)).toMatchObject({ status: "opening", nativeCreateGeneration: page.control.generation }));
  expect(registry.list().pages).toHaveLength(1);
  expect((await pending).error).toBeTruthy();
  expect(registry.receipt("member-old-navigation")?.status).toBe("outcome_unknown");
  const recovered = native(page);
  recovered.control = { owner: "human", generation: page.control.generation + 1 };
  registry.poll({ driverId, pages: [recovered], results: [] });
  await expect(reconnect).rejects.toMatchObject({ code: "browser_control_changed" });
  expect(page.control).toEqual(recovered.control);
  expect(registry.poll({ driverId, pages: [recovered], results: [] }).jobs).toEqual([]);

  const next = registry.openAgentPage(member.id, nextUrl);
  const fresh = registry.agentPage(member.id)!;
  expect(fresh.pageId).not.toBe(page.pageId);
  expect(page.agentSessionId).toBeUndefined();
  const tabs = [recovered, native(fresh)];
  registry.poll({ driverId, pages: tabs, results: [] });
  await vi.waitFor(() => {
    const job = registry.poll({ driverId, pages: tabs, results: [] }).jobs[0]!;
    expect(job).toMatchObject({ pageId: fresh.pageId, action: { kind: "control" } });
    tabs[1]!.control = job.control;
    registry.poll({ driverId, pages: tabs, results: [{ id: job.id, pageId: fresh.pageId }] });
  });
  expect((await next).control.owner).toBe(member.id);
  expect(page.control.owner).toBe("human");
});

it("keeps historical interrupted records restorable without consuming a live slot", () => {
  const { registry, store, driverId, create, hooks } = fixture();
  const template = create();
  const old = Array.from({ length: 64 }, () => ({ ...template, pageId: randomUUID(), agentSessionId: "member", status: "interrupted" }));
  store.setMeta("shared-browser:v1", JSON.stringify({ profiles: registry.list().profiles, pages: old }));
  const recovered = new BrowserRegistry(store, hooks);
  cleanup.push(() => recovered.shutdown());
  recovered.poll({ driverId, pages: [], results: [] });
  const open = () => recovered.create({ requestId: randomUUID(), driverId, profileId: "default", workspaceId: template.workspaceId, url: template.url });
  const live = Array.from({ length: 64 }, open);
  recovered.poll({ driverId, pages: live.map(native), results: [] });
  expect(open).toThrow("열린 웹 탭");
  expect(() => recovered.restore(old[0]!.pageId, driverId)).toThrow("열린 웹 탭");
  recovered.close(live[0]!.pageId);
  expect(recovered.restore(old[0]!.pageId, driverId).pageId).toBe(old[0]!.pageId);
  expect(() => recovered.reopen(live[0]!.pageId, driverId)).toThrow("열린 웹 탭");
});

it("creates page children without changing the main conversation and projects their parent task", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-page-session-")), store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "here", hostLabel: "여기", managedWorksDir: dir, dataDir: dir });
  cleanup.push(async () => { await manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const work = manager.createWork({ title: "프로젝트", cwd: dir }), main = manager.createSession(work.id, { provider: "codex" });
  const driverId = randomUUID(); manager.sharedBrowser.poll({ driverId, pages: [], results: [] });
  const page = manager.sharedBrowser.create({ requestId: randomUUID(), driverId, workspaceId: work.defaultWorkspaceId!, profileId: "default", url: "https://example.com" });
  manager.sharedBrowser.poll({ driverId, pages: [native(page)], results: [] });
  const child = await manager.browserSession(page.pageId, main.id);
  expect(child.id).not.toBe(main.id); expect(child.pageAgent?.parentSessionId).toBe(main.id);
  expect((await manager.browserSession(page.pageId, main.id)).id).toBe(child.id);
  expect(manager.view.works.get(work.id)?.activeSessionId).toBe(main.id);
  manager.sink.upsertItem(main.id, { id: "user:parent-run", kind: "user", text: "main", at: Date.now(), refs: [] });
  manager.sink.upsertItem(child.id, { id: "user:child-run", kind: "user", text: "page", at: Date.now(), refs: [] });
  expect(manager.tasks.list({ parentSessionId: main.id }).tasks).toContainEqual(expect.objectContaining({ sessionId: child.id, executorKind: "browser", parentRunId: `${main.id}/parent-run` }));
  manager.updateSession(child.id, { model: "saved-codex-model", effort: "high" });
  manager.sink.updateSession(child.id, { nativeSessionId: "codex-thread" });
  const other = await manager.browserSession(page.pageId, main.id, "claude");
  expect(other).toMatchObject({ provider: "claude", model: null, effort: null, pageAgent: { pageId: page.pageId, parentSessionId: main.id } });
  expect(other.id).not.toBe(child.id);
  manager.updateSession(other.id, { model: "saved-claude-model" });
  const restored = await manager.browserSession(page.pageId, main.id, "codex");
  expect(restored).toMatchObject({ id: child.id, model: "saved-codex-model", effort: "high", nativeSessionId: "codex-thread" });
  expect(manager.items(restored.id).items.some(item => item.id === "user:child-run")).toBe(true);
  expect(manager.view.sessions.get(main.id)?.model).toBeNull();
  expect(manager.view.works.get(work.id)?.activeSessionId).toBe(main.id);
  manager.sink.updateSession(child.id, { status: "running" });
  await expect(manager.browserSession(page.pageId, main.id, "claude")).rejects.toMatchObject({ code: "browser_agent_busy" });
  expect(page.sessionId).toBe(child.id);
  manager.sink.updateSession(child.id, { status: "idle" });
  // A completed turn still owns native control: switching must settle a real handoff first.
  const take = manager.sharedBrowser.control(page.pageId, child.id, page.control.generation);
  let job = manager.sharedBrowser.poll({ driverId, pages: [native(page)], results: [] }).jobs[0]!;
  manager.sharedBrowser.poll({ driverId, pages: [native(page)], results: [{ id: job.id, pageId: page.pageId, page: native(page) }] });
  await take;
  const switching = manager.browserSession(page.pageId, main.id, "claude");
  job = manager.sharedBrowser.poll({ driverId, pages: [native(page)], results: [] }).jobs[0]!;
  expect(job.action).toMatchObject({ kind: "control", control: { owner: "human" } });
  expect(page.sessionId).toBe(child.id);
  manager.sharedBrowser.poll({ driverId, pages: [native(page)], results: [{ id: job.id, pageId: page.pageId, page: native(page) }] });
  expect(await switching).toMatchObject({ id: other.id, model: "saved-claude-model" });
  expect(page.control.owner).toBe("human");
  const originalItems = manager.items(child.id).items;
  manager.sharedBrowser.close(page.pageId);
  expect(manager.view.sessions.get(child.id)?.archivedAt).toBeTypeOf("number");
  expect(manager.view.sessions.get(other.id)?.archivedAt).toBeTypeOf("number");
  expect(manager.view.sessions.get(main.id)?.archivedAt).toBeNull();
  expect(manager.items(child.id).items).toEqual(originalItems);
});
// Skin 2 · B, item 4: a page whose tab was closed stays in its project's 웹 list (closed, with its URL)
// and can be opened again as the same page; "목록에서 지우기" is the explicit, final removal.
it("lists a closed page among its project's recently closed pages, reopens it as the same page, and forgets it only when asked", () => {
  const { registry, driverId, create } = fixture(), page = create(), other = create();
  registry.poll({ driverId, pages: [native(page), native(other)], results: [] });
  registry.close(page.pageId);
  const listed = registry.list();
  expect(listed.pages.map((entry) => entry.pageId)).toEqual([other.pageId]);
  expect(listed.closedPageIds).toContain(page.pageId);
  expect(listed.closedPages).toEqual([expect.objectContaining({ pageId: page.pageId, workId: "work", url: page.url, status: "closed", closedAt: expect.any(Number) })]);
  // The guard for a stale layout tab stays: plain restore of an explicitly closed page is refused.
  expect(() => registry.restore(page.pageId, driverId)).toThrow("닫은 웹 탭");
  const reopened = registry.reopen(page.pageId, driverId);
  expect(reopened).toMatchObject({ pageId: page.pageId, profileId: page.profileId, url: page.url, status: "opening", control: { owner: "human" } });
  expect(reopened.closedAt).toBeUndefined();
  expect(registry.list().closedPageIds).not.toContain(page.pageId);
  expect(registry.list().closedPages).toEqual([]);
  registry.poll({ driverId, pages: [native(registry.get(page.pageId)), native(other)], results: [] });
  expect(registry.get(page.pageId).status).toBe("ready");
  // 목록에서 지우기: closes an open page and takes it out of the list for good.
  registry.forget(other.pageId);
  expect(registry.list().closedPageIds).toContain(other.pageId);
  expect(registry.list().closedPages).toEqual([]);
  expect(() => registry.reopen(other.pageId, driverId)).toThrow();
});
it("keeps at most twenty recently closed pages per project, newest first, and none older than two weeks", () => {
  const { registry, driverId, create } = fixture();
  const pages = Array.from({ length: 23 }, () => create());
  registry.poll({ driverId, pages: pages.map(native), results: [] });
  const now = Date.now();
  vi.useFakeTimers();
  try {
    pages.forEach((page, index) => { vi.setSystemTime(now + index * 1000); registry.close(page.pageId); });
    const closed = registry.list().closedPages!;
    expect(closed).toHaveLength(20);
    expect(closed[0]!.pageId).toBe(pages[22]!.pageId);
    vi.setSystemTime(now + 15 * 24 * 3600_000);
    expect(registry.list().closedPages).toEqual([]);
  } finally { vi.useRealTimers(); }
});
it("reopening a closed page brings back the page AI the close put in the archive, and only that one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-page-reopen-")), store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "here", hostLabel: "여기", managedWorksDir: dir, dataDir: dir });
  cleanup.push(async () => { await manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const work = manager.createWork({ title: "프로젝트", cwd: dir }), main = manager.createSession(work.id, { provider: "codex" });
  const driverId = randomUUID(); manager.sharedBrowser.poll({ driverId, pages: [], results: [] });
  const page = manager.sharedBrowser.create({ requestId: randomUUID(), driverId, workspaceId: work.defaultWorkspaceId!, profileId: "default", url: "https://example.com" });
  manager.sharedBrowser.poll({ driverId, pages: [native(page)], results: [] });
  const child = await manager.browserSession(page.pageId, main.id);
  manager.sharedBrowser.close(page.pageId);
  expect(manager.view.sessions.get(child.id)?.archivedAt).toEqual(expect.any(Number));
  expect(manager.view.sessions.get(main.id)?.archivedAt).toBeNull();
  manager.sharedBrowser.reopen(page.pageId, driverId);
  expect(manager.view.sessions.get(child.id)?.archivedAt).toBeNull();
  expect(manager.sharedBrowser.get(page.pageId)).toMatchObject({ status: "opening", sessionId: child.id });
});

// 0.5.1, tab sleep: a web page whose tab has been off screen is released as a browser discards a background tab.
it("rests a page: its record stays (same identity, profile, last URL and title), nothing is said in its conversation, and restore opens it again", () => {
  const { registry, driverId, create, sessions, interrupted } = fixture(), page = create();
  const child = { id: "reader", workId: "work", workspaceId: "workspace", status: "idle", pageAgent: { pageId: page.pageId, parentSessionId: "parent" } } as Session;
  sessions.set(child.id, child); registry.attach(page.pageId, child);
  const state = { ...native(page), url: "https://example.com/read/3", title: "읽던 글" };
  registry.poll({ driverId, pages: [state], results: [] });
  const rested = registry.rest(page.pageId);
  expect(rested).toMatchObject({ pageId: page.pageId, profileId: page.profileId, url: "https://example.com/read/3", title: "읽던 글", status: "interrupted", native: null, error: null, sessionId: "reader" });
  expect(rested.closedAt).toBeUndefined();
  // The driver's next reports — the native page still there for a moment, then gone — change nothing and tell the conversation nothing.
  registry.poll({ driverId, pages: [state], results: [] });
  registry.poll({ driverId, pages: [], results: [] });
  expect(registry.get(page.pageId).status).toBe("interrupted");
  expect(interrupted).not.toHaveBeenCalled();
  expect(registry.list().pages.map(entry => entry.pageId)).toContain(page.pageId);
  expect(registry.list().closedPageIds ?? []).not.toContain(page.pageId);
  // Shown again: the existing open-page path, the same URL and profile.
  const restored = registry.restore(page.pageId, driverId);
  expect(restored).toMatchObject({ pageId: page.pageId, profileId: page.profileId, url: "https://example.com/read/3", status: "opening" });
  registry.poll({ driverId, pages: [{ ...native(restored), url: restored.url }], results: [] });
  expect(registry.get(page.pageId).status).toBe("ready");
});

it("does not rest a page an AI is using: its conversation at work, the AI holding the page, or an action on its way — and a page that is not open is left as it is", async () => {
  const { registry, driverId, create, sessions } = fixture(), page = create();
  const child = { id: "reader", workId: "work", workspaceId: "workspace", status: "running", pageAgent: { pageId: page.pageId, parentSessionId: "parent" } } as Session;
  sessions.set(child.id, child); registry.attach(page.pageId, child);
  const state = native(page);
  registry.poll({ driverId, pages: [state], results: [] });
  expect(() => registry.rest(page.pageId)).toThrow(/AI/);
  child.status = "idle";
  // An action waiting to be carried out.
  const pending = registry.human(page.pageId, { requestId: "reload-1", action: { kind: "reload" } });
  expect(() => registry.rest(page.pageId)).toThrow();
  const job = registry.poll({ driverId, pages: [state], results: [] }).jobs[0]!;
  expect(() => registry.rest(page.pageId)).toThrow();
  registry.poll({ driverId, pages: [state], results: [{ id: job.id, pageId: page.pageId }] });
  await pending;
  expect(registry.get(page.pageId).status).toBe("ready");
  // The AI holds the page (its conversation was handed control).
  const handed = registry.control(page.pageId, child.id, page.control.generation);
  const handoff = registry.poll({ driverId, pages: [state], results: [] }).jobs[0]!;
  registry.poll({ driverId, pages: [{ ...state, control: handoff.control }], results: [{ id: handoff.id, pageId: page.pageId }] });
  await handed;
  expect(() => registry.rest(page.pageId)).toThrow(/AI/);
  expect(registry.get(page.pageId).status).toBe("ready");
  // Not open (closed by the person): left closed.
  const other = create();
  registry.close(other.pageId);
  expect(registry.rest(other.pageId).status).toBe("closed");
});

// Round 2: an AI handed a request for a resting page never meets "아직 연결되지 않았습니다" — the page is woken first.
it("wakes a resting page for the AI that is asked to use it: the driver is asked for the same page again (same URL, same profile) and the request goes on once it is there", async () => {
  const { registry, driverId, create, sessions } = fixture(), page = create();
  const child = { id: "reader", workId: "work", workspaceId: "workspace", status: "idle", pageAgent: { pageId: page.pageId, parentSessionId: "parent" } } as Session;
  sessions.set(child.id, child); registry.attach(page.pageId, child);
  const first = { ...native(page), url: "https://example.com/read/3", title: "읽던 글" };
  registry.poll({ driverId, pages: [first], results: [] });
  const rested = registry.rest(page.pageId);
  expect(rested.restedAt).toEqual(expect.any(Number));
  registry.poll({ driverId, pages: [], results: [] });
  // The AI's command arrives while the page rests (another conversation handed it a request).
  const asked = registry.agent(child.id, "after-rest", "snapshot", [], rested.control);
  const waking = registry.get(page.pageId);
  expect(waking).toMatchObject({ pageId: page.pageId, profileId: page.profileId, url: "https://example.com/read/3", status: "opening", driverId });
  // Still marked as a page that rested, so the driver knows to make it again.
  expect(registry.poll({ driverId, pages: [], results: [] }).pages.find(entry => entry.pageId === page.pageId)).toMatchObject({ status: "opening", restedAt: rested.restedAt });
  const again = { ...native(waking), url: waking.url };
  registry.poll({ driverId, pages: [again], results: [] });
  expect(registry.get(page.pageId)).toMatchObject({ status: "ready", url: "https://example.com/read/3" });
  expect(registry.get(page.pageId).restedAt).toBeUndefined();
  await new Promise(resolve => setTimeout(resolve, 120));
  const job = registry.poll({ driverId, pages: [again], results: [] }).jobs[0]!;
  expect(job).toMatchObject({ pageId: page.pageId, action: { kind: "snapshot" } });
  registry.poll({ driverId, pages: [again], results: [{ id: job.id, pageId: page.pageId }] });
  expect((await asked).error).toBeUndefined();
});

it("waking for an AI before its turn reads the page's control; a page that was lost (not rested) is not opened behind the person's back; with no desktop connected it says so", async () => {
  const { registry, driverId, create, sessions } = fixture(), page = create();
  const child = { id: "reader", workId: "work", workspaceId: "workspace", status: "idle", pageAgent: { pageId: page.pageId, parentSessionId: "parent" } } as Session;
  sessions.set(child.id, child); registry.attach(page.pageId, child);
  registry.poll({ driverId, pages: [native(page)], results: [] });
  registry.rest(page.pageId);
  expect(() => registry.generation(child.id)).toThrow();
  const woken = registry.wake(child.id);
  registry.poll({ driverId, pages: [native(registry.get(page.pageId))], results: [] });
  await woken;
  expect(registry.generation(child.id)).toMatchObject({ owner: "human" });
  // Lost, not rested: as before.
  registry.poll({ driverId, pages: [], results: [] });
  expect(registry.get(page.pageId)).toMatchObject({ status: "interrupted" });
  expect(registry.get(page.pageId).restedAt).toBeUndefined();
  await registry.wake(child.id);
  expect(registry.get(page.pageId).status).toBe("interrupted");
  await expect(registry.agent(child.id, "lost", "snapshot", [], page.control)).rejects.toThrow();
  // Closing a resting page forgets that it rested.
  const other = create();
  registry.poll({ driverId, pages: [native(other)], results: [] });
  registry.rest(other.pageId);
  expect(registry.close(other.pageId).restedAt).toBeUndefined();
});

// 0.6.2 B2: an AI's command waits (bounded, by the page's real state) for its page to open or reconnect, instead of
// answering "아직 연결되지 않았습니다" / "다시 연결하고 있습니다" at once; a page lost or closed is still not waited for.
const quiet = (registry: BrowserRegistry, driverId: string) => {
  (registry as unknown as { drivers: Map<string, number> }).drivers.set(driverId, Date.now() - 20_000);
  registry.list(); // the expiry the timer runs
};
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function heldPage(f: ReturnType<typeof fixture>) {
  const member = { id: "member", workId: "work", workspaceId: "workspace" } as Session;
  f.sessions.set(member.id, member);
  const page = f.create();
  page.agentSessionId = member.id;
  page.control = { owner: member.id, generation: 1 };
  const state = native(page);
  f.registry.poll({ driverId: f.driverId, pages: [state], results: [] });
  return { member, page, state };
}
it("waits for a page that is being opened instead of answering that it is not connected yet", async () => {
  const f = fixture();
  const member = { id: "member", workId: "work", workspaceId: "workspace" } as Session;
  f.sessions.set(member.id, member);
  const page = f.create();
  page.agentSessionId = member.id;
  const asked = f.registry.agent(member.id, "while-opening", "snapshot", [], page.control);
  await pause(150);
  expect(f.registry.get(page.pageId).status).toBe("opening");
  const state = native(page);
  f.registry.poll({ driverId: f.driverId, pages: [state], results: [] });
  await pause(150);
  const job = f.registry.poll({ driverId: f.driverId, pages: [state], results: [] }).jobs[0]!;
  expect(job.action.kind).toBe("snapshot");
  f.registry.poll({ driverId: f.driverId, pages: [state], results: [{ id: job.id, pageId: page.pageId }] });
  expect((await asked).error).toBeUndefined();
});
it("takes a page back when its desktop reports it again after going quiet: the waiting action goes on with its control and observation", async () => {
  const f = fixture();
  const { member, page, state } = heldPage(f);
  const read = f.registry.agent(member.id, "read-1", "snapshot", [], page.control);
  const readJob = f.registry.poll({ driverId: f.driverId, pages: [state], results: [] }).jobs[0]!;
  const observation: BrowserObservation = { target: { pageId: page.pageId, profileId: "default", navigationRevision: 1, capabilities: [] }, documentNonce: "doc-1", observedAt: Date.now(), text: "[e1] button 보내기" };
  f.registry.poll({ driverId: f.driverId, pages: [state], results: [{ id: readJob.id, pageId: page.pageId, observation }] });
  await read;
  quiet(f.registry, f.driverId);
  expect(f.registry.get(page.pageId)).toMatchObject({ status: "interrupted", error: "웹 탭을 다시 연결하고 있습니다." });
  const click = f.registry.agent(member.id, "click-1", "click", ["e1"], { owner: member.id, generation: 1 });
  await pause(150);
  f.registry.poll({ driverId: f.driverId, pages: [state], results: [] });
  expect(f.registry.get(page.pageId)).toMatchObject({ status: "ready", error: null, control: { owner: member.id, generation: 1 } });
  await pause(150);
  const job = f.registry.poll({ driverId: f.driverId, pages: [state], results: [] }).jobs[0]!;
  expect(job).toMatchObject({ action: { kind: "click", ref: "e1" }, expected: { documentNonce: "doc-1" } });
  f.registry.poll({ driverId: f.driverId, pages: [state], results: [{ id: job.id, pageId: page.pageId }] });
  expect((await click).error).toBeUndefined();
  expect(f.interrupted).not.toHaveBeenCalled();
});
it("a person's input while the desktop was quiet keeps the page theirs, and an older AI action is refused", async () => {
  const f = fixture();
  const { member, page, state } = heldPage(f);
  quiet(f.registry, f.driverId);
  const moved = { ...state, control: { owner: "human", generation: 2 } };
  f.registry.poll({ driverId: f.driverId, pages: [moved], results: [] });
  expect(f.registry.get(page.pageId)).toMatchObject({ status: "ready", control: { owner: "human", generation: 2 } });
  await expect(f.registry.agent(member.id, "late", "click", ["e1"], { owner: member.id, generation: 1 })).rejects.toMatchObject({ code: "CONTROL_REVOKED" });
});
it("waits only so long for a desktop that stays away, and not at all once it is back without the page", async () => {
  const f = fixture({ settleMs: 300 });
  const { member, page } = heldPage(f);
  quiet(f.registry, f.driverId);
  const started = Date.now();
  await expect(f.registry.agent(member.id, "away", "snapshot", [], page.control)).rejects.toMatchObject({ code: "browser_interrupted" });
  expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  f.registry.poll({ driverId: f.driverId, pages: [], results: [] });
  expect(f.registry.get(page.pageId)).toMatchObject({ status: "interrupted", error: expect.stringContaining("실제 웹 페이지가 닫혀") });
  const again = Date.now();
  await expect(f.registry.agent(member.id, "gone", "snapshot", [], page.control)).rejects.toThrow();
  expect(Date.now() - again).toBeLessThan(250);
  // An explicit restore is still the way back, as before.
  expect(f.registry.restore(page.pageId, f.driverId)).toMatchObject({ status: "opening", control: { owner: "human" } });
});
it("uses a tab whose document is there but still loading after the wait; one that never got its document is still opening", async () => {
  const f = fixture({ settleMs: 300 });
  const member = { id: "member", workId: "work", workspaceId: "workspace" } as Session;
  f.sessions.set(member.id, member);
  const pending = f.registry.openAgentPage(member.id, "https://example.com");
  const page = f.registry.list().pages[0]!, state = { ...native(page), loading: true };
  f.registry.poll({ driverId: f.driverId, pages: [state], results: [] });
  await vi.waitFor(() => {
    const job = f.registry.poll({ driverId: f.driverId, pages: [state], results: [] }).jobs[0];
    expect(job?.action.kind).toBe("control");
    state.control = job!.control;
    f.registry.poll({ driverId: f.driverId, pages: [state], results: [{ id: job!.id, pageId: page.pageId, page: state }] });
  });
  expect((await pending).pageId).toBe(page.pageId);
  const g = fixture({ settleMs: 300 });
  g.sessions.set(member.id, member);
  const blank = g.registry.openAgentPage(member.id, "https://example.org");
  const empty = g.registry.list().pages[0]!;
  g.registry.poll({ driverId: g.driverId, pages: [{ ...native(empty), url: "about:blank" }], results: [] });
  await expect(blank).rejects.toMatchObject({ code: "browser_page_loading" });
});

// 0.6.4 D1: the page AI may be Gemini as the main chat may; a Gemini conversation's page gets a Gemini page AI.
it("a Gemini conversation's page gets a Gemini page AI, and Gemini can be picked for a page", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-page-gemini-")), store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "here", hostLabel: "여기", managedWorksDir: dir, dataDir: dir });
  cleanup.push(async () => { await manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const gemini: ProviderAdapter = { provider: "gemini", init: async () => {}, status: () => ({ ...emptyStatus("gemini"), installed: true }), refreshStatus: async () => emptyStatus("gemini"),
    login: async () => ({ url: null, message: "" }), send: async () => {}, interrupt: async () => {}, answerApproval: async () => false, shutdown: async () => {} };
  manager.registerAdapter(gemini);
  const work = manager.createWork({ title: "프로젝트", cwd: dir }), main = manager.createSession(work.id, { provider: "gemini" });
  const driverId = randomUUID(); manager.sharedBrowser.poll({ driverId, pages: [], results: [] });
  const open = () => { const page = manager.sharedBrowser.create({ requestId: randomUUID(), driverId, workspaceId: work.defaultWorkspaceId!, profileId: "default", url: "https://example.com" }); manager.sharedBrowser.poll({ driverId, pages: [native(page)], results: [] }); return page; };
  expect(await manager.browserSession(open().pageId, main.id)).toMatchObject({ provider: "gemini", pageAgent: { parentSessionId: main.id } });
  const claudeMain = manager.createSession(work.id, { provider: "claude" });
  expect(await manager.browserSession(open().pageId, claudeMain.id, "gemini")).toMatchObject({ provider: "gemini" });
});
