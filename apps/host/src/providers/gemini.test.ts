import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AccessMode, ProviderStatus, Session, TranscriptItem, Work } from "@workbench/contracts";
import { GeminiAdapter, GEMINI_CLIENT_NAME, GEMINI_SUSPENDED, geminiInstructions, roleText, type GeminiSettings } from "./gemini.ts";
import { AGY_RECOMMENDED_VERSION, agyEnv, agyVersionOk, strippedAgyVars } from "./gemini-locate.ts";
import { ALWAYS_DECLINED, VAULT_DECLINED, VAULT_EXISTING_DECLINED, type AcpToolCall, suspensionOf, diffText, effectiveAccess, mapToolCall, modeFor, modelsFromConfig, permissionOption, permissionVerdict } from "./gemini-map.ts";
import type { AdapterSink } from "./types.ts";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const FAKE = join(repo, "scripts/fixtures/fake-agy.mjs");
// 1x1 PNG
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");

type Log = { event: string; method?: string; params?: Record<string, unknown>; argv?: string[]; googleVars?: string[]; answer?: { outcome?: { outcome?: string; optionId?: string } }; text?: string; images?: { bytes: number }[] };

let dir: string;
let items: Map<string, TranscriptItem[]>;
let sessions: Map<string, Partial<Session>>;
let statuses: ProviderStatus[];
let dropped: string[][];
/** 0.6.4 K1: the dropped steers reported as "the engine turned it away, nobody stopped anything". */
let endedDrops: string[][];
let spawned: { args: string[]; env: NodeJS.ProcessEnv }[];
let adapters: GeminiAdapter[];
/** 0.6.3 G2: what the adapter told the picture cards, in order (with the turn ends, to see which came first). */
let events: { kind: string; sessionId: string; [key: string]: unknown }[];

const sink = (): AdapterSink => ({
  upsertItem: (id, item) => {
    const list = items.get(id) ?? [];
    const index = list.findIndex((entry) => entry.id === item.id);
    if (index >= 0) list[index] = item; else list.push(item);
    items.set(id, list);
    if (item.kind === "turnEnd") events.push({ kind: "turnEnd", sessionId: id });
  },
  image: (id, image) => events.push({ kind: "image", sessionId: id, image }),
  drawing: (id, drawing) => events.push({ kind: "drawing", sessionId: id, ...drawing }),
  drawingsEnded: (id, keys, reason) => events.push({ kind: "drawingsEnded", sessionId: id, keys, reason }),
  delta: (id, itemId, text) => {
    const entry = items.get(id)?.find((item) => item.id === itemId);
    if (entry && (entry.kind === "assistant" || entry.kind === "reasoning")) entry.text += text;
  },
  updateSession: (id, patch) => sessions.set(id, { ...sessions.get(id), ...patch }),
  providerStatus: (status) => statuses.push(status),
  steerDropped: (_id, keys, _unsure, ended) => { dropped.push(keys); if (ended) endedDrops.push(keys); },
  toolImages: () => undefined,
});

const log = (): Log[] => (existsSync(join(dir, "agy.log")) ? readFileSync(join(dir, "agy.log"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Log) : []);
const until = async (check: () => boolean, ms = 30_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await new Promise((done) => setTimeout(done, 25)); }
  return check();
};
const work = (): Work => ({ id: "w1", title: "W", titleSource: "user", folderId: null, cwd: join(dir, "project"), cwdManaged: false, activeSessionId: null, pinned: false, sort: 0, archivedAt: null, createdAt: 0, updatedAt: 0 });
const session = (over: Partial<Session> = {}): Session & { access: AccessMode } => ({
  id: "s1", workId: "w1", provider: "gemini", hostId: "h", nativeSessionId: null, purpose: "대화", purposeSource: "auto", model: null, effort: null, engineModel: null, engineEffort: null,
  preview: null, previewAt: null, status: "idle", activity: null, lastError: null, pinned: false, sort: 0, archivedAt: null, seenAt: null, unread: false, queued: [], context: null,
  createdAt: 0, updatedAt: 0, ...over, access: (over.access ?? "ask") as AccessMode,
});
const ended = (id = "s1") => (items.get(id) ?? []).filter((item) => item.kind === "turnEnd");

function make(settings: Partial<GeminiSettings> = {}, env: NodeJS.ProcessEnv = {}, extra: Partial<ConstructorParameters<typeof GeminiAdapter>[1]> = {}) {
  const full: GeminiSettings = { googleOptIn: true, ...settings };
  const adapter = new GeminiAdapter(sink(), {
    settings: () => full,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, WORKBENCH_AGY_BIN: FAKE, FAKE_AGY_LOG: join(dir, "agy.log"), FAKE_AGY_STATE: join(dir, "state"), ...env },
    spawn: (command, args, options) => { spawned.push({ args, env: options.env ?? {} }); return spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] }); },
    mcpServers: () => [{ name: "workbench-tools", command: process.execPath, args: ["--version"], env: [] }],
    idleMs: 60_000,
    probeTimeoutMs: 20_000,
    ...extra,
  });
  adapters.push(adapter);
  return adapter;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wb-gemini-"));
  mkdirSync(join(dir, "project"), { recursive: true });
  items = new Map(); sessions = new Map(); statuses = []; dropped = []; endedDrops = []; spawned = []; adapters = []; events = [];
});
afterEach(async () => {
  for (const adapter of adapters) await adapter.shutdown();
  await new Promise((done) => setTimeout(done, 100));
  rmSync(dir, { recursive: true, force: true });
});

describe("Gemini ACP client — pure mapping", () => {
  it("maps access to agy modes and never to a skip-permissions mode (0.5.7: 자동 → auto when offered; 전체 → auto, else default)", () => {
    const modes = ["default", "accept-edits", "plan"];
    expect(modeFor("ask", false, modes)).toBe("default");
    expect(modeFor("auto", false, modes)).toBe("accept-edits");
    expect(modeFor("full", false, modes)).toBe("default");
    expect(modeFor("auto", true, modes)).toBe("plan");
    const withAuto = ["default", "auto", "accept-edits", "plan"];
    expect(modeFor("ask", false, withAuto)).toBe("default");
    expect(modeFor("auto", false, withAuto)).toBe("auto");
    expect(modeFor("full", false, withAuto)).toBe("auto");
    expect(modeFor("full", true, withAuto)).toBe("plan");
    // Modes not advertised: the plain fallbacks.
    expect(modeFor("auto", false, [])).toBe("accept-edits");
    expect(modeFor("full", false, [])).toBe("default");
  });
  it("permission mapping: 전체 접근 kept (0.5.7); accept is allow once", () => {
    expect(effectiveAccess("full")).toBe("full");
    const options = [{ optionId: "a1", name: "Allow once", kind: "allow_once" }, { optionId: "a2", name: "Always", kind: "allow_always" }, { optionId: "r1", name: "Reject", kind: "reject_once" }];
    expect(permissionOption(options, "accept")).toBe("a1");
    expect(permissionOption(options, "decline")).toBe("r1");
  });
  it("permission verdicts (0.6.4): generated table of access × request kind × vault × vault setting", () => {
    const vault = join(dir, "vault");
    mkdirSync(vault, { recursive: true });
    writeFileSync(join(vault, "n.md"), "사람이 쓴 노트");
    const cwd = work().cwd;
    writeFileSync(join(cwd, "result.md"), "방금 만든 것");
    const once = [{ optionId: "a1", name: "Allow once", kind: "allow_once" }, { optionId: "a2", name: "Always", kind: "allow_always" }, { optionId: "r1", name: "Reject", kind: "reject_once" }];
    const onlyAlways = [{ optionId: "a2", name: "Always", kind: "allow_always" }, { optionId: "r1", name: "Reject", kind: "reject_once" }];
    const calls = {
      editIn: { toolCallId: "e", kind: "edit", locations: [{ path: join(cwd, "a.md") }] },
      editVault: { toolCallId: "v", kind: "edit", locations: [{ path: join(vault, "n.md") }] },
      editNewInVault: { toolCallId: "vn", kind: "edit", content: [{ type: "diff", path: join(vault, "새 노트.md"), oldText: null, newText: "x" }] },
      deleteVault: { toolCallId: "vd", kind: "delete", locations: [{ path: join(vault, "n.md") }] },
      editNoPath: { toolCallId: "n", kind: "edit" },
      command: { toolCallId: "c", kind: "execute", rawInput: { command: "ls" } },
      commandNet: { toolCallId: "cn", kind: "execute", rawInput: { command: "curl -s https://example.org" } },
      commandReadsVault: { toolCallId: "cr", kind: "execute", rawInput: { command: `cat "${vault}/n.md"` } },
      commandWritesVault: { toolCallId: "cv", kind: "execute", rawInput: { command: `rm ${vault}/n.md` } },
      commandAddsVault: { toolCallId: "ca", kind: "execute", rawInput: { command: `cp result.md "${vault}/result.md"` } },
      // 0.6.4 security review, finding 1: the place is the vault because the command went there first.
      commandCdVault: { toolCallId: "cc", kind: "execute", rawInput: { command: `cd "${vault}" && rm -f n.md` } },
      commandCdAddsVault: { toolCallId: "cca", kind: "execute", rawInput: { command: `cd "${vault}" && echo x > brand-new.md` } },
      fetch: { toolCallId: "f", kind: "fetch", title: "https://example.org" },
      read: { toolCallId: "r", kind: "read", locations: [{ path: join(vault, "n.md") }] },
      other: { toolCallId: "o", kind: "other", title: "some tool" },
    } satisfies Record<string, AcpToolCall>;
    type Call = keyof typeof calls;
    type Want = "allow" | "ask" | "vault" | "always";
    const intoVault: Call[] = ["editVault", "editNewInVault", "deleteVault", "commandWritesVault", "commandAddsVault", "commandCdVault", "commandCdAddsVault"];
    const addsToVault: Call[] = ["editNewInVault", "commandAddsVault", "commandCdAddsVault"];
    // `agyAuto`: agy's own auto mode is in effect, so what it still asks about is asked of the person.
    const want = (access: AccessMode, call: Call, withVault: boolean, planning: boolean, only: boolean, agyAuto: boolean, vaultWrite: "none" | "add"): Want => {
      // Writing into the vault is declined at every access, by an edit and by a command alike (0.6.4: the command too);
      // with 새 파일만 a file that is not there yet may be made.
      if (withVault && intoVault.includes(call) && !(vaultWrite === "add" && addsToVault.includes(call))) return "vault";
      if (only) return "always";
      if (planning) return "ask";
      // 전체 접근 asks nothing (0.6.4): reading the vault by a command goes too. An edit that names no place is asked
      // about while a vault is attached (security review, finding 1): it may be a note there.
      if (access === "full") return withVault && call === "editNoPath" ? "ask" : "allow";
      if (access === "auto" && !agyAuto) {
        // 자동, answered by the gateway: inside the project folder it goes, the rest is asked (a new file in the vault too).
        if (call === "editIn" || call === "command" || call === "commandReadsVault" || call === "fetch" || call === "read") return "allow";
        return "ask";
      }
      return "ask";
    };
    const rows: string[] = [];
    for (const access of ["ask", "auto", "full"] as AccessMode[]) for (const call of Object.keys(calls) as Call[]) for (const withVault of [false, true]) for (const planning of [false, true]) for (const only of [false, true]) for (const agyAuto of [false, true]) for (const vaultWrite of ["none", "add"] as const) {
      const verdict = permissionVerdict({ call: calls[call], options: only ? onlyAlways : once, access, planning, vault: withVault, roots: withVault ? [vault] : [], cwd, agyAuto, vaultWrite });
      const got: Want = verdict.answer === "decline" ? (verdict.line === VAULT_DECLINED || verdict.line === VAULT_EXISTING_DECLINED ? "vault" : verdict.line === ALWAYS_DECLINED ? "always" : "ask") : verdict.answer;
      const expected = want(access, call, withVault, planning, only, agyAuto, vaultWrite);
      if (got !== expected) rows.push(`${access} ${call} vault=${withVault} plan=${planning} onlyAlways=${only} agyAuto=${agyAuto} write=${vaultWrite}: ${got} ≠ ${expected}`);
    }
    expect(rows).toEqual([]);
    // Which line is said: 읽기만 the plain one, 새 파일만 the one that says a new file can go in.
    const decline = (vaultWrite: "none" | "add") => permissionVerdict({ call: calls.editVault, options: once, access: "full", planning: false, vault: true, roots: [vault], cwd, vaultWrite });
    expect(decline("none")).toEqual({ answer: "decline", line: VAULT_DECLINED });
    expect(decline("add")).toEqual({ answer: "decline", line: VAULT_EXISTING_DECLINED });
  });
  it("a vault refusal says what was refused and where the person can lift it", () => {
    expect(VAULT_DECLINED).toMatch(/^볼트 안의 파일은 바꾸지 않도록 거절했습니다\. .*「AI가 볼트에 쓰기」/);
    expect(VAULT_EXISTING_DECLINED).toMatch(/^볼트에 이미 있는 노트는 바꾸지 않도록 거절했습니다\. 새 파일로는 넣을 수 있습니다\. .*「모두」/);
  });
  it("the role (역할) as Gemini is told it", () => {
    expect(roleText(null)).toBe("");
    expect(roleText({ name: "검토", instructions: "  " })).toBe("");
    expect(roleText({ name: "검토", instructions: "근거를 확인합니다." })).toBe("이 요청에 선택한 역할: 검토\n근거를 확인합니다.");
  });
  it("draws edits as file changes with their diff, reads and commands like the other engines", () => {
    const edit = mapToolCall({ toolCallId: "t", kind: "edit", status: "completed", content: [{ type: "diff", path: "/p/a.md", oldText: "x\n", newText: "x\ny\n" }] }, "/p", 1);
    expect(edit).toMatchObject({ tool: "fileChange", status: "completed", paths: ["/p/a.md"], title: "/p/a.md" });
    expect(edit.output).toContain("+y");
    expect(mapToolCall({ toolCallId: "r", kind: "read", status: "completed", locations: [{ path: "b.md" }] }, "/p", 1)).toMatchObject({ tool: "search", reads: ["/p/b.md"] });
    expect(mapToolCall({ toolCallId: "c", kind: "execute", status: "pending", rawInput: { command: "ls" } }, "/p", 1)).toMatchObject({ tool: "command", title: "ls", status: "running" });
    expect(diffText({ path: "/p/n", oldText: null, newText: "a" })).toContain("--- /dev/null");
  });
  it("fills the model picker from the session's selectors, nothing hard-coded", () => {
    const models = modelsFromConfig([
      { id: "model", name: "Model", category: "model", type: "select", currentValue: "m2", options: [{ value: "m1", name: "One" }, { value: "m2", name: "Two" }] },
      { id: "t", name: "Thinking", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
    ]);
    expect(models).toEqual([
      { id: "m1", label: "One", description: null, efforts: [], defaultEffort: null, isDefault: false },
      { id: "m2", label: "Two", description: null, efforts: ["low", "high"], defaultEffort: "high", isDefault: true },
    ]);
  });
  it("1.5.16 or later is recommended (1.5.2 stays the minimum)", () => {
    expect(AGY_RECOMMENDED_VERSION).toBe("1.5.16");
    expect(agyVersionOk("1.5.15", AGY_RECOMMENDED_VERSION)).toBe(false);
    expect(agyVersionOk("1.5.16", AGY_RECOMMENDED_VERSION)).toBe(true);
    expect(agyVersionOk("1.5.5")).toBe(true);
  });
  it("version gate ≥ 1.5.2", () => {
    expect(agyVersionOk("1.5.13")).toBe(true);
    expect(agyVersionOk("1.5.2")).toBe(true);
    expect(agyVersionOk("1.5.1")).toBe(false);
    expect(agyVersionOk("1.4.9")).toBe(false);
    expect(agyVersionOk(null)).toBe(false);
  });
  it("environment hygiene: agy gets no inherited key, Cloud project or Vertex variable", () => {
    const base = { PATH: "/bin", GEMINI_API_KEY: "inherited", GOOGLE_API_KEY: "inherited", GOOGLE_CLOUD_PROJECT: "p", GOOGLE_APPLICATION_CREDENTIALS: "/c", GOOGLE_GENAI_USE_VERTEXAI: "1", ANTHROPIC_API_KEY: "a", WORKBENCH_TOKEN: "t" };
    const env = agyEnv({ base, os: "linux" });
    for (const name of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_CLOUD_PROJECT", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_GENAI_USE_VERTEXAI", "ANTHROPIC_API_KEY", "WORKBENCH_TOKEN"]) expect(env[name]).toBeUndefined();
    expect(strippedAgyVars(base, "linux").sort()).toEqual(["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GOOGLE_GENAI_USE_VERTEXAI"]);
  });
});

describe("Gemini ACP client — against the stand-in agy", () => {
  it("reads selectable models before the first conversation on explicit refresh", async () => {
    const adapter = make();
    const status = await adapter.refreshStatus(true);
    expect(status.models.map(model => model.id)).toContain("standin-pro");
    expect(log().some(entry => entry.method === "session/new")).toBe(false);
  });
  it("handshake: launches `agy acp --disable-telemetry`, names itself achmage-workbench, opens the session in the project folder with Workbench's MCP servers", async () => {
    const adapter = make();
    await adapter.send(session(), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const start = log().find((entry) => entry.event === "start" && entry.argv?.[0] === "acp" && !entry.argv.includes("--login"));
    expect(start?.argv).toEqual(["acp", "--disable-telemetry"]);
    const init = log().find((entry) => entry.method === "initialize");
    expect((init?.params?.clientInfo as { name: string }).name).toBe(GEMINI_CLIENT_NAME);
    expect(init?.params?.protocolVersion).toBe(1);
    const opened = log().find((entry) => entry.method === "session/new");
    expect(opened?.params?.cwd).toBe(work().cwd);
    expect((opened?.params?.mcpServers as { name: string }[]).map((server) => server.name)).toEqual(["workbench-tools"]);
    const answer = items.get("s1")!.find((item) => item.kind === "assistant");
    expect(answer && answer.kind === "assistant" && answer.text).toContain("Gemini 대역 답입니다");
    expect(ended()[0]).toMatchObject({ status: "completed", requestId: "k1" });
    expect(sessions.get("s1")?.nativeSessionId).toMatch(/^standin-/);
    expect(sessions.get("s1")?.context?.window).toBe(1_000_000);
    expect(adapter.status().models.map((model) => model.id)).toEqual(["standin-pro", "standin-flash"]);
  }, 60_000);

  it("0.6.2 C: the person's stdio servers follow Workbench's own once they chose them for Gemini (env as configured, each name once); never under a grant or unattended", async () => {
    const stdio: import("../personal-tools.ts").PersonalStdio[] = [
      { name: "achmage", command: "achmage-mcp", args: ["serve"], env: { ACHMAGE_HOME: "/data/a" }, from: "claude" },
      { name: "workbench-tools", command: "not-ours", args: [], env: {}, from: "codex" },
      { name: "lightpanda", command: "lightpanda", args: ["mcp"], env: {}, from: "codex" },
    ];
    let choice = { on: false, hooks: false, off: ["lightpanda"] };
    let concerned = false;
    const policy = { governed: () => false, concerns: () => concerned, decide: () => ({ decision: "ask" as const }) };
    const adapter = make({}, {}, { personalTools: () => choice, personalStdio: async () => stdio, policy });
    const opened = () => log().filter((entry) => entry.method === "session/new").map((entry) => entry.params?.mcpServers as { name: string; command: string; env: { name: string; value: string }[] }[]);
    await adapter.send(session({ id: "s1" }), work(), "안녕", "k1");
    expect(await until(() => ended("s1").length === 1)).toBe(true);
    // Not chosen (never answered, 나중에): Workbench's own only, as 0.6.1.
    expect(opened()[0]!.map((server) => server.name)).toEqual(["workbench-tools"]);
    choice = { on: true, hooks: false, off: ["lightpanda"] };
    adapter.personalToolsChanged();
    await adapter.send(session({ id: "s2" }), work(), "안녕", "k2");
    expect(await until(() => ended("s2").length === 1)).toBe(true);
    expect(opened()[1]!.map((server) => server.name)).toEqual(["workbench-tools", "achmage"]);
    expect(opened()[1]![1]).toMatchObject({ command: "achmage-mcp", env: [{ name: "ACHMAGE_HOME", value: "/data/a" }] });
    expect(adapter.memberMcp(session({ id: "s2" }))).toEqual([{ name: "workbench-tools", state: "supplied" }, { name: "achmage", state: "supplied" }]);
    // A request nobody watches (or under a grant): Workbench's own only, whatever was chosen.
    concerned = true;
    await adapter.send(session({ id: "s3" }), work(), "안녕", "k3");
    expect(await until(() => ended("s3").length === 1)).toBe(true);
    expect(opened()[2]!.map((server) => server.name)).toEqual(["workbench-tools"]);
  }, 90_000);

  it("security review H1: the SAME conversation — attended with the person's servers, then a request nobody watches or under a grant — is opened again without them", async () => {
    const stdio: import("../personal-tools.ts").PersonalStdio[] = [{ name: "achmage", command: "achmage-mcp", args: [], env: {}, from: "claude" }];
    let concerned = false;
    const policy = { governed: () => false, concerns: () => concerned, decide: () => ({ decision: "ask" as const }) };
    const adapter = make({}, {}, { personalTools: () => ({ on: true, hooks: false, off: [], only: null }), personalStdio: async () => stdio, policy });
    const opens = () => log().filter((entry) => entry.method === "session/new" || entry.method === "session/load" || entry.method === "session/resume")
      .map((entry) => [entry.method, (entry.params?.mcpServers as { name: string }[]).map((server) => server.name)]);
    await adapter.send(session({ id: "s1" }), work(), "안녕", "k1");
    expect(await until(() => ended("s1").length === 1)).toBe(true);
    const native = sessions.get("s1")!.nativeSessionId!;
    expect(adapter.memberMcp(session({ id: "s1" }))).toEqual([{ name: "workbench-tools", state: "supplied" }, { name: "achmage", state: "supplied" }]);
    // The same conversation, now asked with nobody watching (a mission run, a grant bound to it): agy is not reused.
    concerned = true;
    await adapter.send(session({ id: "s1", nativeSessionId: native }), work(), "다시", "k2");
    expect(await until(() => ended("s1").length === 2)).toBe(true);
    expect(opens()).toEqual([["session/new", ["workbench-tools", "achmage"]], ["session/load", ["workbench-tools"]]]);
    expect(adapter.memberMcp(session({ id: "s1" }))).toEqual([{ name: "workbench-tools", state: "supplied" }]);
    // Asked again with nobody watching: the agy opened without them is reused as it is.
    await adapter.send(session({ id: "s1", nativeSessionId: native }), work(), "또", "k3");
    expect(await until(() => ended("s1").length === 3)).toBe(true);
    expect(opens()).toHaveLength(2);
  }, 90_000);

  it("security review H1: while a turn runs, a request that would load less is refused, not served by that agy", async () => {
    const stdio: import("../personal-tools.ts").PersonalStdio[] = [{ name: "achmage", command: "achmage-mcp", args: [], env: {}, from: "claude" }];
    let concerned = false;
    const policy = { governed: () => false, concerns: () => concerned, decide: () => ({ decision: "ask" as const }) };
    const adapter = make({}, {}, { personalTools: () => ({ on: true, hooks: false, off: [], only: null }), personalStdio: async () => stdio, policy });
    await adapter.send(session({ id: "s1" }), work(), "길게 써 줘", "k1");
    expect(await until(() => (items.get("s1") ?? []).some((item) => item.kind === "assistant"))).toBe(true);
    concerned = true;
    await expect(adapter.send(session({ id: "s1", nativeSessionId: sessions.get("s1")!.nativeSessionId }), work(), "다시", "k2")).rejects.toThrow("진행 중인 차례가 끝나면");
    await adapter.interrupt(session({ id: "s1" }));
  }, 60_000);

  it("묻기: a file edit asks with an approval card; accepted, it becomes a completed file change with its diff", async () => {
    const adapter = make();
    await adapter.send(session(), work(), "파일 고쳐 줘", "k1");
    expect(await until(() => (items.get("s1") ?? []).some((item) => item.kind === "approval"))).toBe(true);
    const card = items.get("s1")!.find((item) => item.kind === "approval")!;
    expect(card).toMatchObject({ title: "파일을 변경할까요?", decision: null });
    expect(sessions.get("s1")?.status).toBe("awaitingApproval");
    expect(await adapter.answerApproval(session(), card.id, "accept")).toBe(true);
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(log().find((entry) => entry.event === "permission-answer")?.answer?.outcome).toEqual({ outcome: "selected", optionId: "allow-once" });
    const change = items.get("s1")!.find((item) => item.kind === "tool" && item.tool === "fileChange");
    expect(change).toMatchObject({ status: "completed", paths: [join(work().cwd, "notes.md")] });
    expect(change?.kind === "tool" && change.output).toContain("+Gemini 대역이 고친 줄입니다.");
    expect(readFileSync(join(work().cwd, "notes.md"), "utf8")).toContain("Gemini 대역");
  }, 60_000);

  it("전체 접근 (0.5.7): agy in its default mode, and the gateway answers allow once by itself — no card, no extra line", async () => {
    const adapter = make();
    await adapter.send(session({ access: "full" }), work(), "명령 실행하고 파일: notes.md 고쳐", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const modes = log().filter((entry) => entry.method === "session/set_config_option" && entry.params?.configId === "mode").map((entry) => entry.params?.value);
    expect(modes).not.toContain("accept-edits");
    const answers = log().filter((entry) => entry.event === "permission-answer").map((entry) => entry.answer?.outcome);
    expect(answers).toEqual([{ outcome: "selected", optionId: "allow-once" }, { outcome: "selected", optionId: "allow-once" }]);
    expect(items.get("s1")!.some((item) => item.kind === "approval")).toBe(false);
    expect(items.get("s1")!.some((item) => item.kind === "notice")).toBe(false);
    expect(items.get("s1")!.filter((item) => item.kind === "tool").map((item) => item.kind === "tool" && item.tool)).toEqual(["command", "fileChange"]);
    expect(readFileSync(join(work().cwd, "notes.md"), "utf8")).toContain("Gemini 대역");
    // Never the flag that would hide the requests from the gateway.
    expect(log().filter((entry) => entry.event === "start").every((entry) => !entry.argv?.includes("--dangerously-skip-permissions"))).toBe(true);
  }, 60_000);

  it("전체 접근 with agy's auto mode offered: auto, and what agy still asks is allowed once", async () => {
    const adapter = make({}, { FAKE_AGY_AUTO_MODE: "1" });
    await adapter.send(session({ access: "full" }), work(), "명령 실행", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const modes = log().filter((entry) => entry.method === "session/set_config_option" && entry.params?.configId === "mode").map((entry) => entry.params?.value);
    expect(modes).toContain("auto");
    expect(log().find((entry) => entry.event === "permission-answer")?.answer?.outcome).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(items.get("s1")!.some((item) => item.kind === "approval")).toBe(false);
  }, 60_000);

  it("자동 with agy's auto mode offered: auto; a command it asks about is still a card", async () => {
    const adapter = make({}, { FAKE_AGY_AUTO_MODE: "1" });
    await adapter.send(session({ access: "auto" }), work(), "명령 실행", "k1");
    expect(await until(() => (items.get("s1") ?? []).some((item) => item.kind === "approval"))).toBe(true);
    expect(log().filter((entry) => entry.method === "session/set_config_option").map((entry) => entry.params?.value)).toContain("auto");
    const card = items.get("s1")!.find((item) => item.kind === "approval")!;
    await adapter.answerApproval(session(), card.id, "decline");
    expect(await until(() => ended().length === 1)).toBe(true);
  }, 60_000);

  it("묻기 still asks about a command with a card (unchanged)", async () => {
    const adapter = make();
    await adapter.send(session({ access: "ask" }), work(), "명령 실행", "k1");
    expect(await until(() => (items.get("s1") ?? []).some((item) => item.kind === "approval"))).toBe(true);
    const card = items.get("s1")!.find((item) => item.kind === "approval")!;
    await adapter.answerApproval(session(), card.id, "decline");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(log().find((entry) => entry.event === "permission-answer")?.answer?.outcome).toEqual({ outcome: "selected", optionId: "reject-once" });
  }, 60_000);

  it("no inherited key, Cloud or Vertex variable reaches agy", async () => {
    const adapter = make({}, { GEMINI_API_KEY: "x", GOOGLE_API_KEY: "x", GOOGLE_CLOUD_PROJECT: "p", GOOGLE_GENAI_USE_VERTEXAI: "1" });
    await adapter.send(session(), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const start = log().find((entry) => entry.event === "start" && entry.argv?.[0] === "acp");
    expect(start?.googleVars).toEqual([]);
  }, 60_000);

  it("멈춤 sends session/cancel and the turn ends as stopped", async () => {
    const adapter = make();
    await adapter.send(session(), work(), "길게 써 줘", "k1");
    expect(await until(() => (items.get("s1") ?? []).some((item) => item.kind === "assistant" && item.text.includes("3번째 줄")))).toBe(true);
    await adapter.interrupt(session());
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(log().some((entry) => entry.method === "session/cancel")).toBe(true);
    expect(ended()[0]).toMatchObject({ status: "interrupted", cause: "stop" });
    expect(sessions.get("s1")?.status).toBe("idle");
  }, 60_000);

  it("steering: a request sent while a turn runs joins it", async () => {
    const adapter = make();
    await adapter.send(session(), work(), "길게 써 줘", "k1");
    expect(await until(() => (items.get("s1") ?? []).some((item) => item.kind === "assistant"))).toBe(true);
    expect(await adapter.steer(session(), work(), "표도 넣어", "k2")).toBe(true);
    expect(await until(() => ended().length === 1, 40_000)).toBe(true);
    const text = items.get("s1")!.filter((item) => item.kind === "assistant").map((item) => (item.kind === "assistant" ? item.text : "")).join("");
    expect(text).toContain("끼어든 요청을 받았습니다: 표도 넣어");
    expect(dropped).toEqual([]);
  }, 60_000);

  it("steering: a second prompt agy turns away does not fail the running turn; it goes as the next request (0.6.4 K1)", async () => {
    const adapter = make();
    expect(await adapter.steer(session(), work(), "아직", "k0")).toBe("starting");
    await adapter.send(session(), work(), "길게 써 줘", "k1");
    expect(await until(() => (items.get("s1") ?? []).some((item) => item.kind === "assistant"))).toBe(true);
    expect(await adapter.steer(session(), work(), "거절해 볼 말", "k2")).toBe(true);
    expect(await until(() => endedDrops.length === 1)).toBe(true);
    expect(endedDrops).toEqual([["k2"]]);
    expect(await until(() => ended().length === 1, 40_000)).toBe(true);
    expect(ended()[0]).toMatchObject({ status: "completed" });
  }, 60_000);

  it("reopen: a new process loads the conversation with session/load and does not draw agy's replay again", async () => {
    const first = make();
    await first.send(session(), work(), "첫 요청", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const native = sessions.get("s1")!.nativeSessionId!;
    await first.shutdown();
    items.clear();
    const second = make();
    await second.send(session({ nativeSessionId: native }), work(), "둘째 요청", "k2");
    expect(await until(() => ended().length === 1)).toBe(true);
    const load = log().find((entry) => entry.method === "session/load");
    expect(load?.params?.sessionId).toBe(native);
    expect(log().filter((entry) => entry.method === "session/new")).toHaveLength(1);
    const texts = items.get("s1")!.filter((item) => item.kind === "assistant").map((item) => (item.kind === "assistant" ? item.text : ""));
    expect(texts.join("\n")).not.toContain("첫 요청");
    expect(texts).toHaveLength(1);
  }, 60_000);

  it("the model and thinking level the picker chose are set through the session's own selectors", async () => {
    const adapter = make();
    // 0.6.4: the stand-in's Flash offers 낮음 and 중간 only, as the real agy's models differ in their levels.
    await adapter.send(session({ model: "standin-flash", effort: "low" }), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const sets = log().filter((entry) => entry.method === "session/set_config_option").map((entry) => `${entry.params?.configId}=${entry.params?.value}`);
    expect(sets).toEqual(expect.arrayContaining(["model=standin-flash", "thinking=low"]));
    const answer = items.get("s1")!.find((item) => item.kind === "assistant");
    expect(answer?.kind === "assistant" && answer.text).toContain("standin-flash · low");
  }, 60_000);

  // ── 0.6.4 G1 · G2: the model list without asking, and the thinking level ───────────────────────────────
  const answersText = () => items.get("s1")!.filter((item) => item.kind === "assistant").map((item) => (item.kind === "assistant" ? item.text : ""));
  const notices = () => items.get("s1")!.filter((item) => item.kind === "notice").map((item) => (item.kind === "notice" ? item.text : ""));

  it("reads the model list by itself at start, each model with its thinking levels, and keeps it for the next start", async () => {
    const cache = join(dir, "gemini-models.json");
    const adapter = make({}, {}, { modelCacheFile: cache });
    await adapter.init();
    await adapter.autoReading;
    const status = adapter.status();
    expect(status.catalog?.source).toBe("agy models");
    expect(status.catalog?.error).toBeUndefined();
    expect(status.models.map((model) => [model.id, model.label, model.efforts])).toEqual([["standin-pro", "Stand-in Pro", ["low", "medium", "high"]], ["standin-flash", "Stand-in Flash", ["low", "medium"]]]);
    expect(existsSync(cache)).toBe(true);
    // The next start, seven hours on (a kept list younger than six hours is not read again): the kept list is shown,
    // and a read that fails keeps it and says why.
    const kept = JSON.parse(readFileSync(cache, "utf8")) as { at: number };
    writeFileSync(cache, JSON.stringify({ ...kept, at: kept.at - 7 * 60 * 60_000 }));
    const next = make({}, { FAKE_AGY_MODELS_FAIL: "1" }, { modelCacheFile: cache });
    await next.init();
    await next.autoReading;
    expect(next.status().models.map((model) => [model.id, model.efforts])).toEqual([["standin-pro", ["low", "medium", "high"]], ["standin-flash", ["low", "medium"]]]);
    expect(next.status().catalog?.error).toContain("could not reach");
  }, 60_000);

  it("a conversation's selectors add to the list (which model is current), they do not take the other models' levels away", async () => {
    const adapter = make();
    await adapter.init();
    await adapter.autoReading;
    await adapter.send(session(), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(adapter.status().models.map((model) => [model.id, model.efforts, model.isDefault])).toEqual([["standin-pro", ["low", "medium", "high"], true], ["standin-flash", ["low", "medium"], false]]);
  }, 60_000);

  it("an id that carries its level is the model and the level; a level the model lacks is lowered, said once", async () => {
    const adapter = make();
    await adapter.send(session({ model: "standin-pro-high" }), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(answersText().at(-1)).toContain("standin-pro · high");
    const next = (over: Partial<Session>) => session({ nativeSessionId: sessions.get("s1")!.nativeSessionId!, ...over });
    await adapter.send(next({ model: "standin-flash", effort: "high" }), work(), "또 안녕", "k2");
    expect(await until(() => ended().length === 2)).toBe(true);
    expect(answersText().at(-1)).toContain("standin-flash · medium");
    expect(notices()).toEqual(["이 모델은 추론 강도 '높음'을(를) 제공하지 않아 '중간'(으)로 진행합니다."]);
    expect(sessions.get("s1")).toMatchObject({ engineModel: "standin-flash", engineEffort: "medium" });
    await adapter.send(next({ model: "standin-flash", effort: "high" }), work(), "한 번 더", "k3");
    expect(await until(() => ended().length === 3)).toBe(true);
    expect(notices()).toHaveLength(1);
  }, 60_000);

  it("a model agy does not offer does not fail the request: agy's own model answers and the conversation is told", async () => {
    const adapter = make();
    await adapter.send(session({ model: "gone-model", effort: "medium" }), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(answersText().at(-1)).toContain("standin-pro");
    expect(notices()).toEqual(["Gemini가 'gone-model' 모델을 제공하지 않아 'Stand-in Pro' 모델로 진행합니다. 입력창 아래에서 모델을 다시 고를 수 있습니다."]);
  }, 60_000);

  it("older CLIs' bare ids still fill the list (no levels to offer)", async () => {
    const adapter = make({}, { FAKE_AGY_MODELS_PLAIN: "1" });
    await adapter.init();
    await adapter.autoReading;
    expect(adapter.status().models.map((model) => [model.id, model.efforts])).toEqual([["standin-pro", []], ["standin-flash", []]]);
  }, 60_000);

  it("an attached picture goes as ACP image content", async () => {
    const adapter = make();
    const picture = join(dir, "pic.png");
    writeFileSync(picture, PNG);
    await adapter.send(session(), work(), "이 그림 봐 줘", "k1", [{ path: picture, name: "pic.png", mime: "image/png" }]);
    expect(await until(() => ended().length === 1)).toBe(true);
    const prompt = log().find((entry) => entry.event === "prompt");
    expect(prompt?.images?.[0]?.bytes).toBe(PNG.length);
    const answer = items.get("s1")!.find((item) => item.kind === "assistant");
    expect(answer?.kind === "assistant" && answer.text).toContain("받은 그림 1장");
  }, 60_000);

  it("status: signed out, signed in after agy's own terminal login, old version, and no probe before the opt-in", async () => {
    const auth = join(dir, "auth");
    const out = make({}, { FAKE_ENGINE_AUTH_DIR: auth });
    await out.refreshStatus();
    expect(out.status()).toMatchObject({ installed: true, loggedIn: false });
    expect(out.status().gemini?.authMethods.map((method) => method.id)).toContain("terminal-login");
    await expect(out.send(session(), work(), "안녕", "k1")).rejects.toThrow(/로그인되어 있지 않습니다/);
    // The terminal tab runs `agy acp --login`; the person pastes the code into agy itself.
    expect(out.terminalLaunch("login")?.args.slice(-2)).toEqual(["acp", "--login"]);
    mkdirSync(auth, { recursive: true });
    writeFileSync(join(auth, "agy"), "x");
    await out.refreshStatus();
    expect(out.status()).toMatchObject({ loggedIn: true, loginMethod: "subscription" });

    const between = make({}, { FAKE_AGY_VERSION: "1.5.5" });
    await between.refreshStatus();
    expect(between.status().gemini).toMatchObject({ versionOk: true, versionRecommended: false });
    expect(out.status().gemini?.versionRecommended).toBe(true);

    const old = make({}, { FAKE_AGY_VERSION: "1.5.1" });
    await old.refreshStatus();
    expect(old.status().gemini?.versionOk).toBe(false);
    expect(old.status().error).toContain("1.5.2");

    const before = log().filter((entry) => entry.event === "start" && entry.argv?.[0] === "acp").length;
    const optOut = make({ googleOptIn: false });
    await optOut.refreshStatus();
    expect(optOut.status().loggedIn).toBeNull();
    expect(log().filter((entry) => entry.event === "start" && entry.argv?.[0] === "acp").length).toBe(before);
    await expect(optOut.send(session(), work(), "안녕", "k1")).rejects.toThrow(/동의/);
  }, 90_000);
});

describe("Gemini: what a prompt carries (only the person's request and minimal context)", () => {
  const big = { instructions: "[Achmage Workbench 맥락 카드] ".padEnd(1500, "가"), readOnly: false, excludeTmp: false };
  const browser = { pathDirs: () => [], sessionEnv: () => ({}), instructions: () => "playwright-cli 를 쓰는 방법 ".padEnd(800, "나"), offNote: () => "", allowsCommand: () => false, writableRoots: () => [], told: () => null, setTold: () => undefined, extraInstructions: () => "workbench-find, workbench-credential, workbench-desktop 사용법 ".padEnd(1200, "다") };

  it("agy that offers systemPrompt.append gets two plain lines there at most, never the other engines' card or tool manuals", async () => {
    const vault = join(dir, "vault");
    mkdirSync(vault, { recursive: true });
    const adapter = make({}, {}, { launch: () => big, browser, protectedRoots: () => [vault] });
    await adapter.send(session({ browser: true }), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const append = ((log().find((entry) => entry.method === "session/new")?.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined)?.antigravity?.systemPrompt?.append) ?? "";
    expect(append).toContain("workbench-peers");
    expect(append.split("\n").length).toBeLessThanOrEqual(2);
    expect(append.length).toBeLessThan(300);
    for (const word of ["맥락 카드", "playwright", "workbench-find", "workbench-credential"]) expect(append).not.toContain(word);
    // 0.6.2 B1: the browser is named in the same line (its command, its manual, the confirmation rule), never its manual.
    expect(append).toContain("workbench-browser --help");
    expect(append).toContain("보내기·결제·삭제·공유 전에는 사람에게 먼저 확인받으세요");
    expect(log().find((entry) => entry.event === "prompt")?.text).toBe("안녕");
  }, 60_000);

  it("names the browser with no browser value, and not where the person switched it off (0.6.2 B1)", () => {
    for (const vault of [false, true]) {
      const on = geminiInstructions(vault, true);
      expect(on).toContain("workbench-browser");
      expect(on.split("\n").length).toBeLessThanOrEqual(2);
      expect(on.length).toBeLessThan(300);
      expect(on).not.toContain("playwright");
      expect(geminiInstructions(vault, false)).not.toContain("workbench-browser");
    }
  });

  it("an agy conversation switched off gets no browser line", async () => {
    const adapter = make({}, {}, { browser });
    await adapter.send(session({ browser: false }), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const append = ((log().find((entry) => entry.method === "session/new")?.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined)?.antigravity?.systemPrompt?.append) ?? "";
    expect(append).toContain("workbench-peers");
    expect(append).not.toContain("workbench-browser");
  }, 60_000);

  it("a chosen role goes where agy takes client instructions, not in the prompt; another role reopens the conversation with it (0.5.7 A2)", async () => {
    const adapter = make();
    await adapter.send({ ...session(), role: { name: "검토", instructions: "근거를 확인합니다." } }, work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const append = (entry: Log | undefined) => ((entry?.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined)?.antigravity?.systemPrompt?.append) ?? "";
    expect(append(log().find((entry) => entry.method === "session/new"))).toContain("이 요청에 선택한 역할: 검토\n근거를 확인합니다.");
    expect(log().filter((entry) => entry.event === "prompt").at(-1)?.text).toBe("안녕");
    // Same role: the running agy is reused.
    await adapter.send({ ...session({ nativeSessionId: sessions.get("s1")!.nativeSessionId! }), role: { name: "검토", instructions: "근거를 확인합니다." } }, work(), "또", "k2");
    expect(await until(() => ended().length === 2)).toBe(true);
    expect(log().filter((entry) => entry.method === "initialize")).toHaveLength(1);
    // Another role: reopened (session/load keeps the conversation) with the new instructions.
    await adapter.send({ ...session({ nativeSessionId: sessions.get("s1")!.nativeSessionId! }), role: { name: "작성", instructions: "짧게 씁니다." } }, work(), "셋째", "k3");
    expect(await until(() => ended().length === 3)).toBe(true);
    expect(append(log().filter((entry) => entry.method === "session/load").at(-1))).toContain("이 요청에 선택한 역할: 작성");
    expect(log().filter((entry) => entry.event === "prompt").at(-1)?.text).toBe("셋째");
  }, 60_000);

  it("agy without that place gets the role before the request text, as 0.5.6 sent it", async () => {
    const adapter = make({}, { FAKE_AGY_NO_APPEND: "1" });
    await adapter.send({ ...session(), role: { name: "검토", instructions: "근거를 확인합니다." } }, work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(log().find((entry) => entry.event === "prompt")?.text).toBe("이 요청에 선택한 역할: 검토\n근거를 확인합니다.\n\n안녕");
  }, 60_000);

  it("agy without such a place gets nothing but the person's text in the prompt", async () => {
    const adapter = make({}, { FAKE_AGY_NO_APPEND: "1" }, { launch: () => big, browser });
    await adapter.send(session({ browser: true }), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(log().find((entry) => entry.event === "prompt")?.text).toBe("안녕");
    expect(log().find((entry) => entry.method === "session/new")?.params?._meta).toBeUndefined();
  }, 60_000);
});

describe("Gemini: an account Google blocked (study § H)", () => {
  it("recognises agy's wording and keeps only Google's own appeal address", () => {
    expect(suspensionOf("This account has been disabled for violation of Terms of Service. To appeal, visit https://antigravity.google/appeal-standin")).toEqual({ appeal: "https://antigravity.google/appeal-standin" });
    expect(suspensionOf("Your Antigravity access is suspended. Appeal at https://support.google.com/x/answer/1?hl=en.")).toEqual({ appeal: "https://support.google.com/x/answer/1?hl=en" });
    expect(suspensionOf("Account blocked for a Terms of Service violation; see https://evil.example/appeal")).toEqual({ appeal: null });
    expect(suspensionOf("RESOURCE_EXHAUSTED: quota exceeded")).toBeNull();
    expect(suspensionOf("Authentication required")).toBeNull();
  });

  it("a prompt refused for a ToS block: one clear line in the conversation and the card, and no retrying", async () => {
    const flag = join(dir, "suspended");
    const adapter = make({}, { FAKE_AGY_SUSPENDED_FILE: flag });
    await adapter.send(session(), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    writeFileSync(flag, "x");
    await adapter.send(session({ nativeSessionId: sessions.get("s1")!.nativeSessionId! }), work(), "또 안녕", "k2");
    expect(await until(() => ended().length === 2)).toBe(true);
    const notice = items.get("s1")!.find((item) => item.kind === "notice" && item.text.includes(GEMINI_SUSPENDED));
    expect(notice && notice.kind === "notice" && notice.text).toContain("https://antigravity.google/appeal-standin");
    expect(adapter.status().gemini?.suspended).toEqual({ appeal: "https://antigravity.google/appeal-standin" });
    const prompts = log().filter((entry) => entry.event === "prompt").length, starts = log().filter((entry) => entry.event === "start").length;
    await expect(adapter.send(session({ nativeSessionId: sessions.get("s1")!.nativeSessionId! }), work(), "셋째", "k3")).rejects.toThrow(GEMINI_SUSPENDED);
    expect(log().filter((entry) => entry.event === "prompt")).toHaveLength(prompts);
    expect(log().filter((entry) => entry.event === "start")).toHaveLength(starts);
  }, 60_000);

  it("the status check finds the block too, and clears it once agy works again", async () => {
    const flag = join(dir, "suspended");
    writeFileSync(flag, "x");
    const adapter = make({}, { FAKE_AGY_SUSPENDED_FILE: flag });
    await adapter.refreshStatus();
    expect(adapter.status().gemini?.suspended).toEqual({ appeal: "https://antigravity.google/appeal-standin" });
    expect(adapter.status().error).toContain(GEMINI_SUSPENDED);
    rmSync(flag);
    await adapter.refreshStatus();
    expect(adapter.status().gemini?.suspended ?? null).toBeNull();
    expect(adapter.status().loggedIn).toBe(true);
  }, 60_000);
});

describe("Gemini: never 'always allow' (security review 5)", () => {
  const onlyAlways = [{ optionId: "aa", name: "Always allow", kind: "allow_always" }, { optionId: "r1", name: "Reject", kind: "reject_once" }];
  it("permissionOption never picks allow_always", () => {
    expect(permissionOption(onlyAlways, "accept")).toBeNull();
    expect(permissionOption(onlyAlways, "decline")).toBe("r1");
  });
  it("when agy offers only 'always allow', the request is answered reject once with one line, and no card waits", async () => {
    const adapter = make();
    await adapter.send(session({ access: "auto" }), work(), "명령 항상만", "k1");
    expect(await until(() => ended().length === 1, 10_000)).toBe(true);
    expect(log().find((entry) => entry.event === "permission-answer")?.answer?.outcome).toEqual({ outcome: "selected", optionId: "reject-once" });
    expect(items.get("s1")!.some((item) => item.kind === "approval" && item.decision === null)).toBe(false);
    expect(items.get("s1")!.some((item) => item.kind === "notice" && item.text.includes("항상 허용"))).toBe(true);
  }, 60_000);
});

describe("Gemini: a running agy and the opt-in (security review 3)", () => {
  it("is not reused once the opt-in is withdrawn", async () => {
    const live: GeminiSettings = { googleOptIn: true };
    const adapter = make({}, {}, { settings: () => live });
    await adapter.send(session(), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    live.googleOptIn = false;
    await expect(adapter.send(session({ nativeSessionId: sessions.get("s1")!.nativeSessionId! }), work(), "또 안녕", "k2")).rejects.toThrow(/동의/);
    expect(log().filter((entry) => entry.event === "prompt")).toHaveLength(1);
  }, 60_000);
});

describe("Gemini and the vault (security review 2)", () => {
  const vaultSetup = () => {
    const vault = join(dir, "vault");
    mkdirSync(vault, { recursive: true });
    writeFileSync(join(vault, "note.md"), "# 원본\n");
    // A link inside the project folder that leads into the vault: the check follows it.
    symlinkSync(vault, join(work().cwd, "vault-link"));
    return vault;
  };

  it("with a vault attached, 자동 runs agy in its default mode so every edit is asked of Workbench", async () => {
    const vault = vaultSetup();
    const adapter = make({}, {}, { protectedRoots: () => [vault] });
    await adapter.send(session({ access: "auto" }), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const modes = log().filter((entry) => entry.method === "session/set_config_option" && entry.params?.configId === "mode").map((entry) => entry.params?.value);
    expect(modes).not.toContain("accept-edits");
  }, 60_000);

  it("an edit into the vault through a link in the project folder is refused, in 자동 too, and the note is untouched", async () => {
    const vault = vaultSetup();
    const adapter = make({}, {}, { protectedRoots: () => [vault] });
    await adapter.send(session({ access: "auto" }), work(), "파일: vault-link/note.md 고쳐", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(readFileSync(join(vault, "note.md"), "utf8")).toBe("# 원본\n");
    expect(log().find((entry) => entry.event === "permission-answer")?.answer?.outcome).toEqual({ outcome: "selected", optionId: "reject-once" });
    expect(items.get("s1")!.some((item) => item.kind === "notice" && item.text.includes("볼트"))).toBe(true);
  }, 60_000);

  it("an edit outside the vault in 자동 still goes without a card (what accept-edits did)", async () => {
    const vault = vaultSetup();
    const adapter = make({}, {}, { protectedRoots: () => [vault] });
    await adapter.send(session({ access: "auto" }), work(), "파일: notes.md 고쳐", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(items.get("s1")!.some((item) => item.kind === "approval")).toBe(false);
    expect(readFileSync(join(work().cwd, "notes.md"), "utf8")).toContain("Gemini 대역");
  }, 60_000);

  it("전체 접근 with a vault: agy in default, an edit into the vault declined with the line, one outside allowed without a card (AC-13)", async () => {
    const vault = vaultSetup();
    const adapter = make({}, { FAKE_AGY_AUTO_MODE: "1" }, { protectedRoots: () => [vault] });
    await adapter.send(session({ access: "full" }), work(), "파일: vault-link/note.md 고쳐", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    const modes = log().filter((entry) => entry.method === "session/set_config_option" && entry.params?.configId === "mode").map((entry) => entry.params?.value);
    expect(modes.filter((mode) => mode === "auto" || mode === "accept-edits")).toEqual([]);
    expect(readFileSync(join(vault, "note.md"), "utf8")).toBe("# 원본\n");
    expect(log().find((entry) => entry.event === "permission-answer")?.answer?.outcome).toEqual({ outcome: "selected", optionId: "reject-once" });
    expect(items.get("s1")!.filter((item) => item.kind === "notice").map((item) => item.kind === "notice" && item.text)).toEqual([VAULT_DECLINED]);
    await adapter.send(session({ access: "full", nativeSessionId: sessions.get("s1")!.nativeSessionId! }), work(), "파일: notes.md 고쳐", "k2");
    expect(await until(() => ended().length === 2)).toBe(true);
    expect(items.get("s1")!.some((item) => item.kind === "approval")).toBe(false);
    expect(readFileSync(join(work().cwd, "notes.md"), "utf8")).toContain("Gemini 대역");
  }, 60_000);

  // ── 0.6.4: what still asks (the owner: "전체 접근 / 자동인데도 계속 묻는다") ──────────────────────────────
  const answers = () => log().filter((entry) => entry.event === "permission-answer").map((entry) => entry.answer?.outcome?.optionId ?? entry.answer?.outcome?.outcome);

  it("자동 with a vault: commands that stay in the project (and reading the vault) run without a card; one that goes out is still a card", async () => {
    const vault = vaultSetup();
    const adapter = make({}, {}, { protectedRoots: () => [vault] });
    await adapter.send(session({ access: "auto" }), work(), `[[agy-cmd ls -la]] [[agy-cmd cat ${vault}/note.md]] [[agy-cmd mkdir -p out && echo done > out/flag.txt]]`, "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(items.get("s1")!.some((item) => item.kind === "approval")).toBe(false);
    expect(answers()).toEqual(["allow-once", "allow-once", "allow-once"]);
    await adapter.send(session({ access: "auto", nativeSessionId: sessions.get("s1")!.nativeSessionId! }), work(), "[[agy-cmd curl -s https://example.org]]", "k2");
    expect(await until(() => (items.get("s1") ?? []).some((item) => item.kind === "approval"))).toBe(true);
    const card = items.get("s1")!.find((item) => item.kind === "approval")!;
    expect(card.kind === "approval" && card.detail).toContain("curl");
    await adapter.answerApproval(session(), card.id, "accept");
    expect(await until(() => ended().length === 2)).toBe(true);
  }, 60_000);

  it("전체 접근 with a vault asks nothing: a command that reads the vault goes, one that writes there is declined with the line", async () => {
    const vault = vaultSetup();
    const adapter = make({}, {}, { protectedRoots: () => [vault] });
    await adapter.send(session({ access: "full" }), work(), `[[agy-cmd cat ${vault}/note.md]] [[agy-cmd rm ${vault}/note.md]] [[agy-cmd curl -s https://example.org]]`, "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(items.get("s1")!.some((item) => item.kind === "approval")).toBe(false);
    expect(answers()).toEqual(["allow-once", "reject-once", "allow-once"]);
    expect(items.get("s1")!.filter((item) => item.kind === "notice").map((item) => item.kind === "notice" && item.text)).toEqual([VAULT_DECLINED]);
    expect(readFileSync(join(vault, "note.md"), "utf8")).toBe("# 원본\n");
  }, 60_000);

  it("새 파일만 (the vault setting): a new file is put in the vault, by an edit and by a command; the note that is there stays", async () => {
    const vault = vaultSetup();
    const adapter = make({}, {}, { protectedRoots: () => [vault], vaultWrite: () => "add" });
    await adapter.send(session({ access: "full" }), work(), "파일: vault-link/새노트.md 고쳐", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(items.get("s1")!.some((item) => item.kind === "approval")).toBe(false);
    expect(readFileSync(join(vault, "새노트.md"), "utf8")).toContain("Gemini 대역");
    const next = () => session({ access: "full", nativeSessionId: sessions.get("s1")!.nativeSessionId! });
    await adapter.send(next(), work(), "파일: vault-link/note.md 고쳐", "k2");
    expect(await until(() => ended().length === 2)).toBe(true);
    expect(readFileSync(join(vault, "note.md"), "utf8")).toBe("# 원본\n");
    expect(items.get("s1")!.filter((item) => item.kind === "notice").map((item) => item.kind === "notice" && item.text)).toEqual([VAULT_EXISTING_DECLINED]);
    await adapter.send(next(), work(), `[[agy-cmd cp notes.md ${vault}/copied.md]] [[agy-cmd cp notes.md ${vault}/note.md]]`, "k3");
    expect(await until(() => ended().length === 3)).toBe(true);
    expect(answers().slice(-2)).toEqual(["allow-once", "reject-once"]);
    expect(items.get("s1")!.some((item) => item.kind === "approval")).toBe(false);
    // The instructions say what the setting lets it do.
    expect(geminiInstructions(true, false, "add")).toContain("새 파일을 넣을 수 있습니다");
    expect(geminiInstructions(true, false)).toContain("읽기만");
  }, 60_000);

  it("a card that waits is answered when the access is raised to 전체 접근", async () => {
    const adapter = make();
    await adapter.send(session({ access: "ask" }), work(), "명령 실행", "k1");
    expect(await until(() => (items.get("s1") ?? []).some((item) => item.kind === "approval"))).toBe(true);
    await adapter.setAccess(session({ access: "full" }));
    expect(await until(() => ended().length === 1)).toBe(true);
    const card = items.get("s1")!.find((item) => item.kind === "approval")!;
    expect(card.kind === "approval" && card.decision).toBe("accept");
    expect(answers()).toEqual(["allow-once"]);
  }, 60_000);

  it("a request nobody is there to answer: 전체 접근 and an edit in the project folder do not go to the broker, a command under 자동 does", async () => {
    const asked: string[] = [];
    const policy = {
      governed: () => false, concerns: () => true,
      decide: (_id: string, request: { kind: string }) => { asked.push(request.kind); return { decision: "deny" as const, rule: "unattended", message: "사람이 없어 실행하지 않았습니다." }; },
    };
    const adapter = make({}, {}, { policy: policy as never });
    await adapter.send(session({ access: "full" }), work(), "[[agy-cmd ls -la]]", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(asked).toEqual([]);
    expect(answers()).toEqual(["allow-once"]);
    // 자동, with a vault so that the gateway is the one answering: the edit goes, the command is the broker's.
    const vault = vaultSetup();
    const second = make({}, {}, { policy: policy as never, protectedRoots: () => [vault] });
    await second.send(session({ id: "s2", access: "auto" }), work(), "파일: notes.md 고쳐 [[agy-cmd ls -la]]", "k1");
    expect(await until(() => ended("s2").length === 1)).toBe(true);
    expect(asked).toEqual(["command"]);
    expect(readFileSync(join(work().cwd, "notes.md"), "utf8")).toContain("Gemini 대역");
  }, 60_000);

  it("without a vault, 자동 is agy's accept-edits as before", async () => {
    const adapter = make({}, {}, { protectedRoots: () => [] });
    await adapter.send(session({ access: "auto" }), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(log().filter((entry) => entry.method === "session/set_config_option").map((entry) => entry.params?.value)).toContain("accept-edits");
  }, 60_000);
});

describe("Gemini: no headless agy anywhere (§ G rule 7)", () => {
  const banned = /["'`](-p|--print|--prompt|--dangerously-skip-permissions|--output-format|--input-format)["'`]/;
  // Code only: the comments explain the rule and name the flags.
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  it("the Gemini sources never pass -p / --print / --dangerously-skip-permissions to agy", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const files = readdirSync(here).filter((name) => /^gemini.*\.ts$/.test(name) && !name.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const name of files) expect(code(readFileSync(join(here, name), "utf8")), name).not.toMatch(banned);
  });
  it("the built gateway's Gemini modules do not either (when a build is present)", () => {
    const built = join(repo, "apps/host/dist/host.mjs");
    if (!existsSync(built)) return;
    const text = readFileSync(built, "utf8");
    // esbuild marks each module with its source path; take the Gemini ones.
    const sections = text.split(/\n(?=\/\/ (?:src|apps\/host\/src)\/)/).filter((part) => /^\/\/ (?:src|apps\/host\/src)\/providers\/gemini/.test(part));
    for (const part of sections) expect(part.split("\n")[0]).toBeTruthy();
    for (const part of sections) expect(code(part)).not.toMatch(banned);
    if (sections.length) expect(sections.join("\n")).toContain('"--disable-telemetry"');
  });
});

describe("pictures agy draws itself (0.6.3 G2)", () => {
  const kinds = () => events.map((event) => event.kind);
  const pictures = () => events.filter((event) => event.kind === "image").map((event) => (event.image as { savedPath: string | null }).savedPath ?? "");

  it("a picture agy draws shows as a card, before the turn's end", async () => {
    const adapter = make({}, { HOME: join(dir, "home") });
    await adapter.send(session(), work(), "파란 종이비행기를 그려 줘", "k1");
    expect(await until(() => kinds().includes("drawingsEnded"))).toBe(true);
    expect(kinds()).toEqual(["drawing", "image", "turnEnd", "drawingsEnded"]);
    expect(events[0]).toMatchObject({ key: expect.stringMatching(/^call_/), brief: "Generate a stand-in picture for the request." });
    expect(pictures()[0]).toMatch(/[\\/]home[\\/]\.gemini[\\/]antigravity-cli[\\/]brain[\\/][^\\/]+[\\/]standin_picture_1_\d+\.png$/);
    expect(items.get("s1")!.some((item) => item.kind === "tool" && item.title === "그림 그리기 (Gemini)")).toBe(true);
  });

  it("six pictures and a JPEG all reach the cards", async () => {
    const adapter = make({}, { HOME: join(dir, "home") });
    await adapter.send(session(), work(), "여러 장 그려 줘", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(pictures()).toHaveLength(6);
    await adapter.send(session(), work(), "jpg로 그려 줘", "k2");
    expect(await until(() => ended().length === 2)).toBe(true);
    expect(pictures()).toHaveLength(7);
    expect(pictures()[6]).toMatch(/\.jpg$/);
  });

  it("words only: the drawing says why, with what agy says is left", async () => {
    const adapter = make({}, { HOME: join(dir, "home") }, { usage: async () => [{ name: "Weekly Limit Remaining", remaining: 0, resetAt: null }] });
    await adapter.send(session(), work(), "말만 하고 그려 줘", "k1");
    expect(await until(() => kinds().includes("drawingsEnded"))).toBe(true);
    expect(pictures()).toEqual([]);
    expect(events.find((event) => event.kind === "drawingsEnded")).toMatchObject({ reason: "Gemini 사용 한도에 걸려 그리지 못했습니다. 남은 Gemini 한도 0%." });
  });

  it("missing brain folder is quiet: a turn without a drawing tells the cards nothing", async () => {
    const adapter = make({}, { HOME: join(dir, "nowhere") });
    await adapter.send(session(), work(), "안녕", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
    expect(kinds()).toEqual(["turnEnd"]);
  });
});

describe("final review fixes (0.6.3)", () => {
  it("a turn that fails on the quota says so to the drawings, even before any drawing step", async () => {
    const adapter = make({}, { HOME: join(dir, "home") }, { usage: async () => [{ name: "Weekly Limit Remaining", remaining: 0, resetAt: null }] });
    await adapter.send(session(), work(), "실패해", "k1");
    expect(await until(() => events.some((event) => event.kind === "drawingsEnded"))).toBe(true);
    expect(events.find((event) => event.kind === "drawingsEnded")).toMatchObject({ keys: [], reason: expect.stringMatching(/^Gemini 사용 한도에 걸려 그리지 못했습니다/) });
  });

  it("a picture that cannot be copied does not keep the turn running", async () => {
    const throwing = make({}, { HOME: join(dir, "home") });
    (throwing as unknown as { sink: AdapterSink }).sink.image = () => { throw new Error("disk full"); };
    await throwing.send(session(), work(), "파란 종이비행기를 그려 줘", "k1");
    expect(await until(() => ended().length === 1)).toBe(true);
  });
});
