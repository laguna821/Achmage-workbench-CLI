import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AccessMode, Session, TranscriptItem, Work } from "@workbench/contracts";
import { AGY_ACP_ARGS, AGY_LOGIN_ARGS, GEMINI_CLIENT_NAME, GeminiAdapter } from "./gemini.ts";
import { agyEnv, strippedAgyVars } from "./gemini-locate.ts";
import type { AdapterSink } from "./types.ts";

// 0.5.7 A4 (ux/backlog-057.md § 4.4): what stays forbidden after Google's terms of 2026-12-01, pinned against the
// stand-in agy. (b) agy runs as installed, with arguments from an allow-list only — never -p / --print /
// --dangerously-skip-permissions, also under 전체 접근; (a) agy gets no key, Cloud project or ADC from the environment
// (billing and sign-in stay agy's own); Workbench names itself honestly; one `agy acp` per open conversation.
// The source check for agy's credential store is scripts/release/agy-credentials.test.ts.

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const FAKE = join(repo, "scripts/fixtures/fake-agy.mjs");
/** Every argument Workbench may ever give agy. */
const ALLOWED_ARGS = new Set(["acp", "--disable-telemetry", "--login"]);

let dir: string;
let items: Map<string, TranscriptItem[]>;
let adapters: GeminiAdapter[];
const sink = (): AdapterSink => ({
  upsertItem: (id, item) => { const list = items.get(id) ?? []; const at = list.findIndex((entry) => entry.id === item.id); if (at >= 0) list[at] = item; else list.push(item); items.set(id, list); },
  delta: () => undefined, updateSession: () => undefined, providerStatus: () => undefined, steerDropped: () => undefined, toolImages: () => undefined,
});
type Log = { event: string; method?: string; params?: Record<string, unknown>; argv?: string[]; googleVars?: string[]; pid?: number };
const log = (): Log[] => (existsSync(join(dir, "agy.log")) ? readFileSync(join(dir, "agy.log"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Log) : []);
const until = async (check: () => boolean, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end && !check()) await new Promise((done) => setTimeout(done, 25)); return check(); };
const work = (): Work => ({ id: "w1", title: "W", titleSource: "user", folderId: null, cwd: join(dir, "project"), cwdManaged: false, activeSessionId: null, pinned: false, sort: 0, archivedAt: null, createdAt: 0, updatedAt: 0 });
const session = (id: string, access: AccessMode = "ask"): Session & { access: AccessMode } => ({
  id, workId: "w1", provider: "gemini", hostId: "h", nativeSessionId: null, purpose: "대화", purposeSource: "auto", model: null, effort: null, engineModel: null, engineEffort: null,
  preview: null, previewAt: null, status: "idle", activity: null, lastError: null, pinned: false, sort: 0, archivedAt: null, seenAt: null, unread: false, queued: [], context: null,
  createdAt: 0, updatedAt: 0, access,
});
const ends = (id: string) => (items.get(id) ?? []).filter((item) => item.kind === "turnEnd").length;
const BAD_ENV = { GEMINI_API_KEY: "k", GOOGLE_API_KEY: "k", GOOGLE_CLOUD_PROJECT: "p", GOOGLE_CLOUD_LOCATION: "l", GOOGLE_APPLICATION_CREDENTIALS: "/c", GOOGLE_GENAI_USE_VERTEXAI: "1", CLOUDSDK_CONFIG: "/g", AGY_ADC_AUTH: "true" };
const make = () => {
  const adapter = new GeminiAdapter(sink(), {
    settings: () => ({ googleOptIn: true }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, WORKBENCH_AGY_BIN: FAKE, FAKE_AGY_LOG: join(dir, "agy.log"), FAKE_AGY_STATE: join(dir, "state"), ...BAD_ENV },
    spawn: (command, args, options) => spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] }),
    idleMs: 60_000, probeTimeoutMs: 20_000,
  });
  adapters.push(adapter);
  return adapter;
};

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "wb-gemini-forbidden-")); mkdirSync(join(dir, "project"), { recursive: true }); items = new Map(); adapters = []; });
afterEach(async () => { for (const adapter of adapters) await adapter.shutdown(); await new Promise((done) => setTimeout(done, 100)); rmSync(dir, { recursive: true, force: true }); });

describe("what stays forbidden (0.5.7 A4)", () => {
  it("the arguments agy is started with come from the allow-list only — the status probe, every access level, the sign-in terminal", async () => {
    expect([...AGY_ACP_ARGS, ...AGY_LOGIN_ARGS].every((arg) => ALLOWED_ARGS.has(arg))).toBe(true);
    const adapter = make();
    await adapter.refreshStatus();
    for (const [index, access] of (["ask", "auto", "full"] as AccessMode[]).entries()) {
      await adapter.send(session(`s-${access}`, access), work(), access === "ask" ? "안녕" : "명령 실행하고 파일: notes.md 고쳐", `k${index}`);
      if (access === "ask") expect(await until(() => ends(`s-${access}`) === 1)).toBe(true);
    }
    expect(await until(() => ends("s-full") === 1)).toBe(true);
    const login = adapter.terminalLaunch("login")!;
    const starts = log().filter((entry) => entry.event === "start");
    expect(starts.length).toBeGreaterThanOrEqual(4);
    const outside = [...starts.flatMap((entry) => entry.argv ?? []), ...login.args.slice(login.args.indexOf("acp"))].filter((arg) => !ALLOWED_ARGS.has(arg));
    expect(outside).toEqual([]);
    for (const banned of ["-p", "--print", "--prompt", "--dangerously-skip-permissions", "--output-format"]) expect(starts.some((entry) => entry.argv?.includes(banned))).toBe(false);
  }, 90_000);

  it("the scrubbed environment: no API key, Cloud project, Vertex or ADC variable reaches agy, and the card names them", async () => {
    const adapter = make();
    await adapter.send(session("s1"), work(), "안녕", "k1");
    expect(await until(() => ends("s1") === 1)).toBe(true);
    expect(log().filter((entry) => entry.event === "start").every((entry) => (entry.googleVars ?? []).length === 0)).toBe(true);
    const env = agyEnv({ base: { PATH: "/bin", ...BAD_ENV }, os: "linux" });
    for (const name of Object.keys(BAD_ENV)) expect(env[name], name).toBeUndefined();
    expect(strippedAgyVars({ PATH: "/bin", ...BAD_ENV }, "linux").sort()).toEqual(Object.keys(BAD_ENV).sort());
    expect(adapter.status().gemini?.strippedVars.sort()).toEqual(Object.keys(BAD_ENV).sort());
  }, 60_000);

  it("Workbench names itself achmage-workbench, never another editor", async () => {
    const adapter = make();
    await adapter.send(session("s1"), work(), "안녕", "k1");
    expect(await until(() => ends("s1") === 1)).toBe(true);
    const inits = log().filter((entry) => entry.method === "initialize").map((entry) => entry.params?.clientInfo as { name: string; title: string });
    expect(GEMINI_CLIENT_NAME).toBe("achmage-workbench");
    expect(inits.length).toBeGreaterThan(0);
    for (const info of inits) expect(info).toMatchObject({ name: "achmage-workbench", title: "Achmage Workbench" });
  }, 60_000);

  it("one `agy acp` per open conversation: the same conversation reuses it, another gets its own, closing ends them", async () => {
    const adapter = make();
    await adapter.send(session("a"), work(), "안녕", "k1");
    expect(await until(() => ends("a") === 1)).toBe(true);
    await adapter.send(session("a"), work(), "또", "k2");
    expect(await until(() => ends("a") === 2)).toBe(true);
    expect(log().filter((entry) => entry.event === "start")).toHaveLength(1);
    await adapter.send(session("b"), work(), "안녕", "k3");
    expect(await until(() => ends("b") === 1)).toBe(true);
    expect(log().filter((entry) => entry.event === "start")).toHaveLength(2);
    expect(adapter.engineProcesses().map((entry) => entry.sessionIds)).toEqual([["a"], ["b"]]);
    expect(adapter.closeIdleEngines()).toBe(2);
    expect(adapter.engineProcesses()).toEqual([]);
  }, 60_000);
});
