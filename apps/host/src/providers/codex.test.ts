import { describe, expect, it, vi } from "vitest";
import type { ModelListResponse } from "@workbench/provider-codex/src/generated/v2/ModelListResponse.ts";
import { CodexAdapter, currentModels, modelsFromList, turnSettings } from "./codex.ts";
import type { CodexRpc } from "@workbench/provider-codex/src/rpc.ts";
import type { AdapterSink } from "./types.ts";
import type { Session, Work } from "@workbench/contracts";
import type { BrowserEngineHooks } from "../browse.ts";

const model = (id: string, isDefault: boolean, defaultEffort: string) =>
  ({
    id,
    model: id,
    displayName: id,
    description: "",
    hidden: false,
    isDefault,
    defaultReasoningEffort: defaultEffort,
    supportedReasoningEfforts: ["low", "medium", "high"].map((reasoningEffort) => ({ reasoningEffort, description: "" })),
  }) as unknown as ModelListResponse["data"][number];

const list = { data: [model("sol", true, "low"), model("luna", false, "medium")], nextCursor: null } as unknown as ModelListResponse;

it("refreshes browser guidance on resumed enabled threads and when the bound tools change, once before each affected turn", async () => {
  let guidance = "Use the current authenticated native tab.", told = true;
  const browser: BrowserEngineHooks = {
    instructions: () => guidance, offNote: () => "Browser disabled.",
    told: () => told, setTold: (_id, on) => { told = on; },
    pathDirs: () => [], sessionEnv: () => ({}), writableRoots: () => [], allowsCommand: () => true,
  };
  const request = vi.fn(async (method: string) => method === "turn/start" ? { turn: { id: "turn" } } : { thread: { id: "existing", model: "sol", reasoningEffort: "medium" } });
  const adapter = new CodexAdapter({ updateSession: vi.fn() } as unknown as AdapterSink, { browser });
  Object.assign(adapter, { rpc: { running: true, request }, ready: Promise.resolve() });
  const session = { id: "s", nativeSessionId: "existing", browser: true, access: "full", model: null, effort: null } as Session & { access: "full" };
  const work = { cwd: "/workspace" } as Work;
  await adapter.send(session, work, "Read this page", "r1");
  // config/read (0.5.3: which MCP servers the thread turns off by default) is not part of this order.
  expect(request.mock.calls.map(call => call[0]).filter(method => method !== "config/read").slice(0, 3)).toEqual(["thread/resume", "thread/inject_items", "turn/start"]);
  await adapter.send(session, work, "Continue", "r2");
  expect(request.mock.calls.filter(call => call[0] === "thread/inject_items")).toHaveLength(1);
  guidance = "Updated shared-tab read pagination.";
  await adapter.send(session, work, "Read the rest", "r3");
  expect(request.mock.calls.filter(call => call[0] === "thread/inject_items")).toHaveLength(2);
  expect(request).toHaveBeenCalledWith("thread/inject_items", { threadId: "existing", items: [{ type: "message", role: "developer", content: [{ type: "input_text", text: guidance }] }] });
  await adapter.send({ ...session, browser: false }, work, "Stop browsing", "r4");
  await adapter.send({ ...session, browser: false }, work, "Continue offline", "r5");
  expect(request.mock.calls.filter(call => call[0] === "thread/inject_items")).toHaveLength(3);
});

// 0.6.2 B1: the browser is on in every conversation; only the person's switch turns it off.
it("tells a thread with no browser value about the browser, and one switched off nothing until it was told", async () => {
  let told: boolean | null = null;
  const browser: BrowserEngineHooks = {
    instructions: () => "[Achmage Workbench · 브라우저] short block", offNote: () => "[Achmage Workbench · 브라우저] off",
    told: () => told, setTold: (_id, on) => { told = on; },
    pathDirs: () => [], sessionEnv: () => ({}), writableRoots: () => [], allowsCommand: () => true,
  };
  const request = vi.fn(async (method: string, _params?: unknown) => method === "turn/start" ? { turn: { id: "turn" } } : { thread: { id: "existing", model: "sol", reasoningEffort: "medium" } });
  const adapter = new CodexAdapter({ updateSession: vi.fn() } as unknown as AdapterSink, { browser });
  Object.assign(adapter, { rpc: { running: true, request }, ready: Promise.resolve() });
  const work = { cwd: "/workspace" } as Work;
  const injected = () => request.mock.calls.filter(call => call[0] === "thread/inject_items").map(call => (call[1] as { items: { content: { text: string }[] }[] }).items[0]!.content[0]!.text);
  // Switched off before it was ever told: nothing to take back.
  await adapter.send({ id: "s", nativeSessionId: "existing", browser: false, access: "full", model: null, effort: null } as Session & { access: "full" }, work, "Hello", "r0");
  expect(injected()).toEqual([]);
  // No value: on.
  const session = { id: "s", nativeSessionId: "existing", access: "full", model: null, effort: null } as Session & { access: "full" };
  await adapter.send(session, work, "Read this page", "r1");
  expect(injected()).toEqual(["[Achmage Workbench · 브라우저] short block"]);
  expect(told).toBe(true);
  await adapter.send({ ...session, browser: true }, work, "Continue", "r2");
  expect(injected()).toHaveLength(1);
  await adapter.send({ ...session, browser: false }, work, "Stop browsing", "r3");
  expect(injected().at(-1)).toBe("[Achmage Workbench · 브라우저] off");
});

describe("Codex model settings", () => {
  it("treats the config.toml model and effort as the default", () => {
    const options = modelsFromList(list, { model: "luna", effort: "high" });
    expect(options.find((option) => option.isDefault)).toMatchObject({ id: "luna", defaultEffort: "high" });
    expect(options.find((option) => option.id === "sol")?.isDefault).toBe(false);
  });

  it("names model and effort on every turn so going back to default really resets", () => {
    const options = modelsFromList(list, { model: "sol", effort: "medium" });
    expect(turnSettings({ model: null, effort: null }, options)).toEqual({ model: "sol", effort: "medium" });
    expect(turnSettings({ model: "luna", effort: null }, options)).toEqual({ model: "luna", effort: "medium" });
    expect(turnSettings({ model: "luna", effort: "high" }, options)).toEqual({ model: "luna", effort: "high" });
    expect(turnSettings({ model: "unknown", effort: null }, options)).toEqual({ model: "unknown", effort: null });
  });
});

it("reads every engine model page without hard-coded model names", async () => {
  const request = vi.fn().mockResolvedValueOnce({ data: [model("new-sol", true, "medium")], nextCursor: "page2" })
    .mockResolvedValueOnce({ data: [model("future-terra", false, "high")], nextCursor: null });
  const result = await currentModels({ request } as unknown as Pick<CodexRpc, "request">);
  expect(result.data.map(entry => entry.model)).toEqual(["new-sol", "future-terra"]);
  expect(request).toHaveBeenLastCalledWith("model/list", { limit: 100, includeHidden: false, cursor: "page2" });
});

it("refreshes an already populated model picker despite an unavailable usage endpoint", async () => {
  let catalog = list, account = "first@example.com";
  const request = vi.fn(async (method: string) => {
    if (method === "account/read") return { account: { type: "chatgpt", email: account, planType: "pro" } };
    if (method === "config/read") return { config: {} };
    if (method === "model/list") return catalog;
    throw Error("Usage endpoint temporarily unavailable");
  });
  const adapter = new CodexAdapter({ providerStatus: vi.fn() } as unknown as AdapterSink);
  Object.assign(adapter, { rpc: { running: true, request } });
  expect((await adapter.refreshStatus()).models.map(entry => entry.id)).toEqual(["sol", "luna"]);
  catalog = { data: [model("newly-released", true, "high")], nextCursor: null } as ModelListResponse;
  expect((await adapter.refreshStatus()).models.map(entry => entry.id)).toEqual(["newly-released"]);
  account = "other@example.com";
  catalog = { data: [], nextCursor: null } as ModelListResponse;
  expect((await adapter.refreshStatus()).models).toEqual([]);
});

// 0.6.4 K1: a cut-in is never dropped silently.
describe("Codex cut-ins", () => {
  const harness = () => {
    const dropped: { keys: string[]; ended: boolean }[] = [];
    const sink = new Proxy({}, { get: (_target, name) => name === "steerDropped" ? (_id: string, keys: string[], _unsure?: boolean, ended?: boolean) => dropped.push({ keys, ended: ended === true }) : () => undefined }) as AdapterSink;
    const request = vi.fn(async (method: string) => (method === "turn/steer" ? {} : {}));
    const adapter = new CodexAdapter(sink);
    Object.assign(adapter, { rpc: { running: true, request }, ready: Promise.resolve() });
    const inner = adapter as unknown as { threads: Map<string, string>; activeTurns: Map<string, string>; onNotification(note: { method: string; params: unknown }): void };
    inner.threads.set("t1", "s");
    const session = { id: "s", nativeSessionId: "t1", access: "full", model: null, effort: null } as Session;
    return { adapter, inner, dropped, session, work: { cwd: "/workspace" } as Work };
  };

  it("says 'starting' while its turn is not registered yet, then takes the cut-in", async () => {
    const { adapter, inner, session, work } = harness();
    expect(await adapter.steer(session, work, "덧붙임", "k2")).toBe("starting");
    inner.activeTurns.set("t1", "turn1");
    expect(await adapter.steer(session, work, "덧붙임", "k2")).toBe(true);
  });

  it("a cut-in Codex had not taken when the turn ended by itself is reported as ended; after a stop as dropped", async () => {
    const { adapter, inner, dropped, session, work } = harness();
    inner.activeTurns.set("t1", "turn1");
    expect(await adapter.steer(session, work, "덧붙임", "k2")).toBe(true);
    inner.onNotification({ method: "turn/completed", params: { threadId: "t1", turn: { id: "turn1", status: "completed", items: [] } } });
    expect(dropped).toEqual([{ keys: ["k2"], ended: true }]);
    inner.activeTurns.set("t1", "turn2");
    expect(await adapter.steer(session, work, "또", "k3")).toBe(true);
    await adapter.interrupt(session);
    inner.onNotification({ method: "turn/completed", params: { threadId: "t1", turn: { id: "turn2", status: "interrupted", items: [] } } });
    expect(dropped.at(-1)).toEqual({ keys: ["k3"], ended: false });
  });
});
