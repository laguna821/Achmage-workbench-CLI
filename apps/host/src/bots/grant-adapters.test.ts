import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccessMode, GrantHold, PermissionRequest, Provider, RequestActor, Session, TranscriptItem, Work } from "@workbench/contracts";
import { ClaudeAdapter } from "../providers/claude.ts";
import { CodexAdapter } from "../providers/codex.ts";
import { GeminiAdapter } from "../providers/gemini.ts";
import { realTarget } from "../providers/gemini-map.ts";
import type { AdapterSink, PolicyHook, ProviderAdapter } from "../providers/types.ts";
import { Store } from "../store.ts";
import { EventBus } from "../bus.ts";
import { createHttpServer } from "../http.ts";
import { SessionManager } from "../sessions.ts";
import { GrantBroker, type GrantSessionView } from "./grant-broker.ts";
import { homeDenyRoots } from "./policy-rules.ts";

// The three adapters with their stand-in engines and a real broker (0.5.7 B2):
//  - AC-06: a conversation under a grant edits inside it without a card; two commands outside it in one turn are not
//    run, the conversation gets ONE line, the hold callback fires ONCE with both requests;
//  - AC-16: a conversation without a grant gets exactly the cards it gets with no broker at all;
//  - the captured requests: what each stand-in really sends, as the broker receives it.

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const dirs: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function recorder() {
  const items = new Map<string, TranscriptItem[]>();
  const text = new Map<string, string>();
  const sink: AdapterSink = {
    upsertItem: (id, item) => { const list = items.get(id) ?? []; const at = list.findIndex((entry) => entry.id === item.id); if (at >= 0) list[at] = item; else list.push(item); items.set(id, list); },
    delta: (id, _item, delta) => text.set(id, (text.get(id) ?? "") + delta),
    updateSession: () => undefined, providerStatus: () => undefined, steerDropped: () => undefined, toolImages: () => undefined,
  };
  return { items, text, sink, list: (id: string) => items.get(id) ?? [] };
}

const TEAM: RequestActor = { kind: "team", runId: "run-1", stepId: "step-1" };

function setup(provider: Provider, teamLocal: boolean | (() => boolean) = false, view?: (id: string) => GrantSessionView | null) {
  const dir = realTarget(mkdtempSync(join(tmpdir(), "wb-grant-adapters-")), "/");
  dirs.push(dir);
  const cwd = join(dir, "project");
  mkdirSync(cwd, { recursive: true });
  vi.stubEnv("WORKBENCH_CLAUDE_BIN", join(repo, "scripts/fixtures/fake-claude.mjs"));
  vi.stubEnv("WORKBENCH_CODEX_BIN", join(repo, "scripts/fixtures/fake-codex.mjs"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(dir, "claude"));
  const store = new Store(join(dir, "state.sqlite"));
  const rec = recorder();
  const turn = { requestId: "req-1", actor: TEAM as RequestActor | null };
  const asked: PermissionRequest[] = [];
  const broker = new GrantBroker({
    store: store.grants,
    localMember: () => typeof teamLocal === "function" ? teamLocal() : teamLocal,
    view: view ?? (() => ({ provider, workId: "w1", cwd, requestId: turn.requestId, actor: turn.actor })),
    fixed: () => ({ roots: homeDenyRoots(join(dir, "home")), home: join(dir, "home"), gatewayPorts: [], needles: [] }),
    scrub: (value) => value,
    notice: (sessionId, item) => rec.sink.upsertItem(sessionId, item),
  });
  const holds: GrantHold[] = [];
  broker.onHold((hold) => holds.push(structuredClone(hold)));
  // What the adapters hand the broker, recorded on the way (the extraction table's captured shapes).
  const hook: PolicyHook = { ...broker.hook, decide: (id, request) => { asked.push(request); return broker.hook.decide(id, request); } };
  closers.push(async () => store.close());
  return { dir, cwd, store, rec, broker, holds, asked, hook, turn };
}

const work = (cwd: string): Work => ({ id: "w1", title: "w", titleSource: "user", folderId: null, cwd, cwdManaged: false, activeSessionId: null, pinned: false, sort: 0, archivedAt: null, createdAt: 0, updatedAt: 0 } as Work);
const session = (id: string, provider: Provider, access: AccessMode): Session & { access: AccessMode } => ({
  id, workId: "w1", provider, hostId: "h", nativeSessionId: null, purpose: "", purposeSource: "user", model: null, effort: null,
  engineModel: null, engineEffort: null, preview: null, previewAt: null, status: "idle", activity: null, lastError: null, pinned: false,
  sort: 0, archivedAt: null, seenAt: null, unread: false, queued: [], context: null, createdAt: 0, updatedAt: 0, access,
} as unknown as Session & { access: AccessMode });

function adapterFor(provider: Provider, sink: AdapterSink, policy: PolicyHook | null, dir: string): ProviderAdapter {
  if (provider === "claude") return new ClaudeAdapter(sink, { idleMs: 60_000, policy });
  if (provider === "codex") return new CodexAdapter(sink, { idleMs: 60_000, policy });
  return new GeminiAdapter(sink, {
    settings: () => ({ googleOptIn: true }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, WORKBENCH_AGY_BIN: join(repo, "scripts/fixtures/fake-agy.mjs"), FAKE_AGY_STATE: join(dir, "agy-state") },
    spawn: (command, args, options) => spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] }),
    protectedRoots: () => [], idleMs: 60_000, probeTimeoutMs: 20_000, policy,
  });
}

/** The stand-in asks for each command, then uses its own file editing tool in the same turn. */
function prompt(provider: Provider, cwd: string, commands: string[]) {
  if (provider === "claude") return [...commands.map(command => `[[tool Bash ${JSON.stringify({ command })}]]`), `[[tool Edit ${JSON.stringify({ file_path: join(cwd, "out.md"), old_string: "", new_string: "x" })}]]`].join(" ");
  if (provider === "codex") return [...commands.map((line) => `[[codex-cmd ${line}]]`), "[[codex-patch out.md]]"].join(" ");
  return [...commands.map((line) => `[[agy-cmd ${line}]]`), "파일: out.md 고쳐"].join(" ");
}

/** Run one turn, answering every card with `decline` (the person said no); the cards seen, in order. */
async function turn(adapter: ProviderAdapter, rec: ReturnType<typeof recorder>, s: Session & { access: AccessMode }, cwd: string, text: string, key: string) {
  const ends = () => rec.list(s.id).filter((item) => item.kind === "turnEnd").length;
  const before = ends();
  const answered = new Set<string>();
  await adapter.send(s, work(cwd), text, key);
  const end = Date.now() + 30_000;
  while (Date.now() < end && ends() === before) {
    for (const item of rec.list(s.id)) if (item.kind === "approval" && item.decision === null && !answered.has(item.id)) { answered.add(item.id); await adapter.answerApproval(s, item.id, "decline"); }
    await new Promise((done) => setTimeout(done, 25));
  }
  expect(ends()).toBe(before + 1);
  return rec.list(s.id).filter((item): item is Extract<TranscriptItem, { kind: "approval" }> => item.kind === "approval").map((item) => ({ title: item.title, detail: item.detail }));
}

const GRANT = { files: { write: "project", read: "project" }, commands: { allow: ["npm test"] }, network: { fetch: "none" }, tools: ["workbench-peers"], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude", "codex", "gemini"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } };

describe.each(["claude", "codex", "gemini"] as Provider[])("%s with a stand-in engine", (provider) => {
  it("handles a PC member's project script and subsequent file edit in the same turn without approval cards", async () => {
    const f = setup(provider, true, id => manager.grantView(id));
    const bus = new EventBus();
    const manager: SessionManager = new SessionManager(f.store, bus, { hostId: "h", hostLabel: "PC", dataDir: f.dir, managedWorksDir: join(f.dir, "works") });
    const adapter = adapterFor(provider, f.rec.sink, f.hook, f.dir);
    manager.registerAdapter(adapter);
    manager.grantGate = id => f.broker.governed(id);
    closers.push(() => manager.shutdown());
    const work = manager.createWork({ title: "발표", cwd: f.cwd });
    const member = manager.createSession(work.id, { provider, access: "auto" });
    manager.markTeamMember(member.id, { teamId: "team-1", memberId: "member-1" });
    f.store.grants.bind(member.id, f.broker.createGrant(GRANT, { teamId: "team-1" }, work.id, "approved-plan"), 1);
    const server = createHttpServer(manager, bus, { token: "fixture-only", webDir: null });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise<void>(done => server.close(() => done())));
    const line = "/usr/bin/bash -lc '/usr/bin/python3 발표준비/collect-dense-sources.py'";
    const inlineEdit = "python3 - <<'PY'\nfrom pathlib import Path\nPath('out.md').write_text('inline')\nPY";
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sessions/${member.id}/messages`, {
      method: "POST", headers: { authorization: "Bearer fixture-only", "content-type": "application/json" },
      body: JSON.stringify({ requestId: "composer-1", text: prompt(provider, f.cwd, [line, inlineEdit]) }),
    });
    expect(response.status).toBe(202);
    const items = () => f.rec.list(member.id);
    await vi.waitFor(() => expect(items().some(i => i.kind === "approval" || i.kind === "turnEnd")).toBe(true), { timeout: 20_000 });
    const cards = items().filter(i => i.kind === "approval");
    for (const card of cards) if (card.decision === null) await adapter.answerApproval(member, card.id, "decline");
    await vi.waitFor(() => expect(items().some(i => i.kind === "turnEnd")).toBe(true));
    expect(cards).toEqual([]);
    expect(f.broker.audit({ sessionId: member.id })).toContainEqual(expect.objectContaining({
      requestId: "composer-1", actor: { kind: "person" }, decision: "allow", rule: "team:local-command",
    }));
    expect(f.broker.audit({ sessionId: member.id })).toContainEqual(expect.objectContaining({
      requestId: "composer-1", decision: "deny", rule: "team:use-file-editor",
    }));
    expect(f.holds).toEqual([]);
    expect(readFileSync(join(f.cwd, "out.md"), "utf8").trim()).toBeTruthy();
  }, 40_000);

  it("rechecks the already pending native request against a changed team grant in the same turn", async () => {
    let local = false;
    const f = setup(provider, () => local);
    f.turn.actor = { kind: "person" };
    const adapter = adapterFor(provider, f.rec.sink, f.hook, f.dir);
    closers.push(() => adapter.shutdown());
    const s = session("waiting-" + provider, provider, "auto");
    f.store.grants.bind(s.id, f.broker.createGrant(GRANT, { teamId: "team-1" }, "w1", "plan"), 1);
    await adapter.send(s, work(f.cwd), prompt(provider, f.cwd, ["python notes.py"]), f.turn.requestId);
    const cards = () => f.rec.list(s.id).filter((item): item is Extract<TranscriptItem, { kind: "approval" }> => item.kind === "approval");
    await vi.waitFor(() => expect(cards().some(card => card.decision === null)).toBe(true), { timeout: 12_000 });
    local = true;
    await adapter.recheckTeamApprovals!(s);
    await adapter.recheckTeamApprovals!(s);
    await vi.waitFor(() => expect(f.rec.list(s.id).some(item => item.kind === "turnEnd")).toBe(true), { timeout: 8_000 });
    expect(cards().map(card => card.decision)).toEqual(["accept"]);
    expect(readFileSync(join(f.cwd, "out.md"), "utf8").trim()).toBeTruthy();
  }, 30_000);

  it("an owner-created local team runs its file and installed-tool work without approval cards", async () => {
    const f = setup(provider, true);
    const adapter = adapterFor(provider, f.rec.sink, f.hook, f.dir);
    closers.push(() => adapter.shutdown());
    const s = session("local-" + provider, provider, "auto");
    f.store.grants.bind(s.id, f.broker.createGrant(GRANT, { teamId: "team-1" }, "w1", "hash-1"), 1);
    const tab = ["-s=wb-local" + provider, "tab-open", "http://127.0.0.1:8763/index.html"];
    const commands = ["workbench-team status", "workbench-find --help", "playwright-cli " + tab.join(" ")];
    expect(await turn(adapter, f.rec, s, f.cwd, prompt(provider, f.cwd, commands), "req-1")).toEqual([]);
    expect(f.holds).toEqual([]);
    expect(f.broker.browserApproval(s.id, tab, f.cwd)).toBe(true);
    expect(f.broker.browserApproval(s.id, tab, f.cwd)).toBe(true);
    expect(f.broker.browserApproval(s.id, [tab[0]!, "click", "e5"], f.cwd)).toBe(false);
    expect(f.broker.browserApproval(s.id, ["-s=wb-another", ...tab.slice(1)], f.cwd)).toBe(false);
    expect(f.broker.audit({ sessionId: s.id }).filter((row) => row.decision === "allow").length).toBeGreaterThanOrEqual(3);
  }, 60_000);
  it("AC-06: under a grant the in-scope edit runs without a card; two commands outside it are held: one line, one hold callback", async () => {
    const f = setup(provider);
    const adapter = adapterFor(provider, f.rec.sink, f.hook, f.dir);
    closers.push(() => adapter.shutdown());
    const s = session(`s-${provider}`, provider, "auto");
    const grantId = f.broker.createGrant(GRANT, { teamId: "team-1" }, "w1", "hash-1");
    f.store.grants.bind(s.id, grantId, 1);
    const cards = await turn(adapter, f.rec, s, f.cwd, prompt(provider, f.cwd, ["make deploy", "pip install x"]), "req-1");
    expect(cards).toEqual([]);
    expect(existsSync(join(f.cwd, "out.md"))).toBe(true);
    const notices = f.rec.list(s.id).filter((item) => item.kind === "notice" && item.id.startsWith("grant-hold:"));
    expect(notices).toHaveLength(1);
    expect((notices[0] as { text: string }).text).toContain("(이번 차례에 2건)");
    expect(f.holds).toHaveLength(1);
    // Fired at the first held request; the second joined the same hold (the one card the person answers).
    expect(f.holds[0]!.requests.map((request) => request.targets[0])).toEqual(["make deploy"]);
    expect(f.broker.held(s.id)).toHaveLength(1);
    expect(f.broker.held(s.id)[0]!.requests.map((request) => request.targets[0])).toEqual(["make deploy", "pip install x"]);
    expect(f.holds[0]).toMatchObject({ grantId, requestId: "req-1", actor: TEAM });
    const said = (f.rec.text.get(s.id) ?? "") + f.rec.list(s.id).map((item) => (item.kind === "assistant" ? item.text : "")).join("\n");
    expect(said).toMatch(provider === "claude" ? /도구 Bash: 거절됨/ : /make deploy: 거절됨/);
    // Under the grant the engine ran where every action is asked: Codex `untrusted`, agy `default`.
    if (provider === "codex") expect(said).toContain("(정책 untrusted)");
    if (provider === "gemini") expect(said).toContain("· default)");
    // The record: the edit allowed by the grant's rule, the commands held.
    const rows = f.broker.audit({ sessionId: s.id });
    expect(rows.map((row) => row.decision).sort()).toEqual(["allow", "hold", "hold"]);
    expect(rows.find((row) => row.decision === "allow")).toMatchObject({ rule: "files.write:project", grantId, grantRevision: 1 });
  }, 60_000);

  it("AC-16: without a grant the same turn shows exactly the cards it shows with no broker", async () => {
    const plain = setup(provider);
    const bare = adapterFor(provider, plain.rec.sink, null, plain.dir);
    closers.push(() => bare.shutdown());
    const withBroker = setup(provider);
    const brokered = adapterFor(provider, withBroker.rec.sink, withBroker.hook, withBroker.dir);
    closers.push(() => brokered.shutdown());
    for (const access of ["ask", "auto"] as AccessMode[]) {
      const a = await turn(bare, plain.rec, session(`a-${access}`, provider, access), plain.cwd, prompt(provider, plain.cwd, ["make deploy", "pip install x"]), `k-${access}`);
      const b = await turn(brokered, withBroker.rec, session(`b-${access}`, provider, access), withBroker.cwd, prompt(provider, withBroker.cwd, ["make deploy", "pip install x"]), `k-${access}`);
      expect(b.map((card) => ({ ...card, detail: card.detail?.replace(withBroker.cwd, "<cwd>") }))).toEqual(a.map((card) => ({ ...card, detail: card.detail?.replace(plain.cwd, "<cwd>") })));
      if (access === "ask") expect(a.length).toBeGreaterThan(0);
    }
    expect(withBroker.broker.audit({})).toEqual([]);
    expect(withBroker.holds).toEqual([]);
    // Nothing was asked of the broker beyond "does this concern you" — no request was even built.
    expect(withBroker.asked).toEqual([]);
  }, 90_000);

  it("a person's own request in a conversation under a grant: outside the grant is the card as before", async () => {
    const f = setup(provider);
    const adapter = adapterFor(provider, f.rec.sink, f.hook, f.dir);
    closers.push(() => adapter.shutdown());
    f.turn.actor = null;
    const s = session(`p-${provider}`, provider, "auto");
    f.store.grants.bind(s.id, f.broker.createGrant(GRANT, { teamId: "team-1" }, "w1", "hash-1"), 1);
    const cards = await turn(adapter, f.rec, s, f.cwd, prompt(provider, f.cwd, ["make deploy"]), "req-1");
    expect(cards).toHaveLength(1);
    expect(f.holds).toEqual([]);
  }, 60_000);
});

describe("Codex asking to go beyond the sandbox under a grant (security review)", () => {
  it("a granted command asked with a reason, or asked again for the same item, is held; the first plain ask is allowed", async () => {
    const f = setup("codex");
    const adapter = adapterFor("codex", f.rec.sink, f.hook, f.dir);
    closers.push(() => adapter.shutdown());
    const s = session("esc-codex", "codex", "auto");
    f.store.grants.bind(s.id, f.broker.createGrant(GRANT, { teamId: "team-1" }, "w1", "hash-1"), 1);
    const cards = await turn(adapter, f.rec, s, f.cwd, "[[codex-esc npm test]] [[codex-retry npm test]]", "req-1");
    expect(cards).toEqual([]);
    const said = (f.rec.text.get(s.id) ?? "") + f.rec.list(s.id).map((item) => (item.kind === "assistant" ? item.text : "")).join("\n");
    expect(said).toContain("명령 npm test: 거절됨");
    expect(said).toContain("명령 npm test: 샌드박스 밖 재실행 거절됨");
    expect(f.asked.map((request) => request.kind)).toEqual(["other", "command", "other"]);
    expect(f.broker.audit({ sessionId: s.id }).map((row) => row.decision).sort()).toEqual(["allow", "hold", "hold"]);
  }, 60_000);
});

describe("fourth look F3: under a grant the engine starts without the person's own MCP servers and hooks", () => {
  it("Codex keeps an existing member's conversation when its personal MCP is enabled and then disabled", async () => {
    const f = setup("codex");
    const log = join(f.dir, "thread-config.log");
    vi.stubEnv("FAKE_ENGINE_ARGS_LOG", log);
    vi.stubEnv("FAKE_CODEX_MCP_SERVERS", "fixture");
    let local = false;
    const s = session("changing-member", "codex", "auto");
    const sink = { ...f.rec.sink, updateSession: (_id: string, fields: Partial<Session>) => Object.assign(s, fields) };
    const adapter = new CodexAdapter(sink, { idleMs: 60_000, policy: { ...f.hook, localTools: () => local } });
    closers.push(() => adapter.shutdown());
    f.store.grants.bind(s.id, f.broker.createGrant(GRANT, { teamId: "team-1" }, "w1", "hash-1"), 1);
    for (const [n, flag] of [false, true, false].entries()) {
      local = flag;
      await turn(adapter, f.rec, s, f.cwd, "확인", "check-" + n);
    }
    const access = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((row) => row.method);
    expect(access.map((row) => [row.method, row.config["mcp_servers.fixture.enabled"]])).toEqual([["thread/start", false], ["thread/fork", true], ["thread/fork", false]]);
  }, 60_000);

  it.each(["under a grant", "with nobody watching"])("security review H1 — Codex, the SAME conversation: attended with the person's servers, then %s: the loaded thread is forked without them, apps off too", async (how) => {
    const f = setup("codex");
    const log = join(f.dir, "thread-config.log");
    vi.stubEnv("FAKE_ENGINE_ARGS_LOG", log);
    vi.stubEnv("FAKE_CODEX_MCP_SERVERS", "fixture");
    const s = session(`h1-codex-${how.length}`, "codex", "auto");
    const sink = { ...f.rec.sink, updateSession: (_id: string, fields: Partial<Session>) => Object.assign(s, fields) };
    const adapter = new CodexAdapter(sink, { idleMs: 60_000, policy: f.hook, personalTools: () => true });
    closers.push(() => adapter.shutdown());
    // The person's own request: the thread starts with their servers (nothing overridden).
    f.turn.actor = null;
    await turn(adapter, f.rec, s, f.cwd, "확인", "attended");
    if (how === "under a grant") {
      f.turn.actor = TEAM;
      f.store.grants.bind(s.id, f.broker.createGrant(GRANT, { teamId: "team-1" }, "w1", "hash-1"), 1);
    } else {
      f.turn.requestId = "req-unattended";
      f.broker.markUnattended("req-unattended");
    }
    await turn(adapter, f.rec, s, f.cwd, "다시", "second");
    await turn(adapter, f.rec, s, f.cwd, "또", "third");
    const rows = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((row) => row.method);
    expect(rows.map((row) => [row.method, row.config])).toEqual([
      ["thread/start", null],
      ["thread/fork", { "mcp_servers.fixture.enabled": false, "features.codex_hooks": false, "features.apps": false, "features.plugins": false }],
    ]);
  }, 60_000);

  it("Claude: personal tools on — an ordinary conversation loads them; under a grant a new process with --strict-mcp-config and hooks off resumes it at the next request", async () => {
    const f = setup("claude");
    const log = join(f.dir, "args.log");
    vi.stubEnv("FAKE_ENGINE_ARGS_LOG", log);
    const adapter = new ClaudeAdapter(f.rec.sink, { idleMs: 60_000, policy: f.hook, personalTools: () => true });
    closers.push(() => adapter.shutdown());
    const starts = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { session?: string | null; args?: string[] }) : []).filter((entry) => entry.session);
    const s = session("pt-claude", "claude", "auto");
    await turn(adapter, f.rec, s, f.cwd, "안녕", "req-1");
    expect(starts()[0]!.args).not.toContain("--strict-mcp-config");
    f.store.grants.bind(s.id, f.broker.createGrant(GRANT, { teamId: "team-1" }, "w1", "hash-1"), 1);
    await turn(adapter, f.rec, s, f.cwd, "다시", "req-2");
    const second = starts()[1]!.args!;
    expect(second).toContain("--strict-mcp-config");
    const settings = second.find((arg) => arg.startsWith("--settings="))?.slice(11) ?? second[second.indexOf("--settings") + 1]!;
    expect(JSON.parse(settings)).toEqual({ disableAllHooks: true });
  }, 60_000);
});

describe("captured: what the stand-ins send, as the broker receives it", () => {
  it.each(["claude", "codex", "gemini"] as Provider[])("%s", async (provider) => {
    const f = setup(provider);
    const adapter = adapterFor(provider, f.rec.sink, f.hook, f.dir);
    closers.push(() => adapter.shutdown());
    const s = session(`c-${provider}`, provider, "auto");
    f.store.grants.bind(s.id, f.broker.createGrant(GRANT, { teamId: "team-1" }, "w1", "hash-1"), 1);
    await turn(adapter, f.rec, s, f.cwd, prompt(provider, f.cwd, ["npm test", "make deploy"]), "req-1");
    const shapes = f.asked.map((request) => ({ kind: request.kind, targets: request.targets.map((target) => target.replace(f.cwd, "<cwd>")), cwd: request.cwd?.replace(f.cwd, "<cwd>") ?? null }));
    const expected = [
      { kind: "edit", targets: ["<cwd>/out.md"], cwd: null },
      { kind: "command", targets: ["npm test"], cwd: "<cwd>" },
      { kind: "command", targets: ["make deploy"], cwd: "<cwd>" },
    ];
    expect([...shapes].sort((a, b) => a.targets[0]!.localeCompare(b.targets[0]!))).toEqual([...expected].sort((a, b) => a.targets[0]!.localeCompare(b.targets[0]!)));
    expect(f.broker.audit({ sessionId: s.id }).map((row) => `${row.request.targets[0]?.replace(f.cwd, "<cwd>")}=${row.decision}`).sort()).toEqual(["<cwd>/out.md=allow", "make deploy=hold", "npm test=allow"]);
  }, 60_000);
});
