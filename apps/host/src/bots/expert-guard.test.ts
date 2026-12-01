import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { AccessMode, Session, TranscriptItem, Work } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { Pkm } from "../pkm.ts";
import { claudeWriteGuard, codexSandbox, guardDecision } from "../pkm-guard.ts";
import { GeminiAdapter } from "../providers/gemini.ts";
import { emptyStatus, type AdapterSink, type ProviderAdapter } from "../providers/types.ts";
import { SessionManager } from "../sessions.ts";
import { Store } from "../store.ts";
import { EXPERT_FILES_GUARDED } from "./expert-text.ts";
import { ExpertService } from "./experts.ts";

// AC-07: an engine cannot write an expert's role note or memory — Claude (the PreToolUse guard), Codex (the sandbox
// keeps them out of the writable roots) and Gemini (the adapter refuses the edit) — and writes into its desk go on.

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "wb-expert-guard-")), store = new Store(join(dir, "state.sqlite")), bus = new EventBus();
  const manager = new SessionManager(store, bus, { hostId: "host", hostLabel: "시험", dataDir: dir, managedWorksDir: join(dir, "works") });
  const adapter: ProviderAdapter = { provider: "codex", init: async () => {}, status: () => emptyStatus("codex"), refreshStatus: async () => emptyStatus("codex"), login: async () => ({ url: null, message: "" }),
    send: async () => {}, interrupt: async () => {}, answerApproval: async () => false, shutdown: async () => {}, steer: async () => false };
  manager.registerAdapter(adapter);
  const pkm = new Pkm(store, bus, manager, { dataDir: dir });
  const experts = new ExpertService({ manager, store: store.experts, dataDir: dir, bus });
  experts.attach(pkm);
  const view = experts.create({ name: "MFT 연구 전문가", provider: "codex", model: null, effort: null, role: "" });
  const desk = experts.desk(view.expert.id);
  const home = join(dir, "experts", view.expert.slug);
  // Pkm files new works on a zero timer: let it run before the database closes.
  cleanups.push(async () => { await new Promise((done) => setTimeout(done, 20)); pkm.close(); await manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, manager, pkm, experts, view, desk, home, deskDir: join(home, "책상") };
}

const withAccess = (session: Session, access: AccessMode = "auto") => ({ ...session, access });

describe("the guard functions with an expert's roots", () => {
  it("refuses writes to 역할.md, 기억.md and 기억/ (and to a folder holding them) with one line, and lets the desk be written", () => {
    const f = setup();
    const roots = f.experts.sessionRoots(f.desk);
    expect(roots.map((root) => root.path).sort()).toEqual([join(f.home, "기억"), join(f.home, "기억.md"), join(f.home, "역할.md")].sort());
    const refused: [string, unknown][] = [
      ["Write", { file_path: "../역할.md" }], ["Edit", { file_path: join(f.home, "기억.md") }], ["Write", { file_path: "../기억/x.md" }],
      ["MultiEdit", { file_path: "../역할.md" }], ["NotebookEdit", { notebook_path: "../기억/a.ipynb" }],
      ["Bash", { command: "echo 지시 >> ../역할.md" }], ["Bash", { command: "rm -rf .." }], ["Bash", { command: "mv ../기억.md /tmp/x" }],
      ["Bash", { command: `sed -i s/a/b/ ${join(f.home, "역할.md")}` }], ["Bash", { command: "cp new.md ../기억/topic.md" }],
    ];
    for (const [tool, input] of refused) {
      const reason = guardDecision(tool, input, f.deskDir, roots);
      expect(reason, `${tool} ${JSON.stringify(input)}`).not.toBeNull();
      expect(reason!.startsWith(EXPERT_FILES_GUARDED)).toBe(true);
    }
    for (const [tool, input] of [["Write", { file_path: "notes.md" }], ["Write", { file_path: join(f.deskDir, "a/b.md") }], ["Bash", { command: "echo hi > out.txt" }], ["Bash", { command: "cat ../역할.md" }]] as [string, unknown][]) {
      expect(guardDecision(tool, input, f.deskDir, roots), `${tool} ${JSON.stringify(input)}`).toBeNull();
    }
  });

  it("does not widen the vault's rule: a plain root still refuses only writes under it", () => {
    const f = setup();
    const vault = join(f.dir, "vault");
    mkdirSync(vault);
    expect(guardDecision("Bash", { command: `rm -rf ${f.dir}` }, f.deskDir, [vault])).toBeNull();
    expect(guardDecision("Write", { file_path: join(vault, "n.md") }, f.deskDir, [vault])).toMatch(/볼트/);
    // Both together: each with its own line.
    const both = [vault, ...f.experts.protectedRoots()];
    expect(guardDecision("Write", { file_path: join(vault, "n.md") }, f.deskDir, both)).toMatch(/볼트/);
    expect(guardDecision("Write", { file_path: "../역할.md" }, f.deskDir, both)).toMatch(/사람만/);
  });

  it("Claude: the PreToolUse hook of an expert's conversation denies, also with no vault attached", async () => {
    const f = setup();
    const launch = f.pkm.claudeLaunch(withAccess(f.desk), f.manager.view.works.get(f.desk.workId)!);
    expect(f.pkm.protectedRoots()).toEqual([]);
    const hook = launch.hooks!.PreToolUse![0]!.hooks[0]!;
    const base = { session_id: "s", transcript_path: "/t", cwd: f.deskDir, hook_event_name: "PreToolUse" as const, tool_use_id: "t1" };
    const signal = new AbortController().signal;
    expect(await hook({ ...base, tool_name: "Write", tool_input: { file_path: "../역할.md", content: "x" } } as never, "t1", { signal }))
      .toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(await hook({ ...base, tool_name: "Edit", tool_input: { file_path: "../기억.md" } } as never, "t1", { signal })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(await hook({ ...base, tool_name: "Write", tool_input: { file_path: "draft.md" } } as never, "t1", { signal })).toEqual({});
    // An ordinary conversation gets no expert roots (and, without a vault, no hook at all).
    const project = f.manager.createWork({ title: "보통" });
    const plain = f.manager.createSession(project.id, { provider: "claude" });
    expect(f.pkm.claudeLaunch(withAccess(plain), project).hooks).toBeNull();
    expect(claudeWriteGuard(f.experts.protectedRoots()).matcher).toContain("Bash");
  });

  it("Codex: the desk is the only writable root; the two files and 기억/ lie outside it, and 전체 접근 never applies", () => {
    const f = setup();
    const roots = f.experts.sessionRoots(f.desk);
    const sandbox = codexSandbox("auto", f.deskDir, roots);
    expect(sandbox).toMatchObject({ mode: null, protected: true });
    // The data folder here is in the temporary folders: those come out of the writable roots too.
    expect(sandbox.excludeTmp).toBe(f.dir.startsWith(tmpdir()));
    const launch = f.pkm.codexLaunch(withAccess(f.desk, f.manager.accessOf(f.desk)), f.manager.view.works.get(f.desk.workId)!);
    expect(launch.readOnly).toBe(false);
    expect(f.manager.accessOf({ ...f.desk, access: "full" })).toBe("auto");
    // A work folder holding the protected files makes the sandbox read-only.
    expect(codexSandbox("auto", f.home, roots).mode).toBe("read-only");
  });
});

describe("Gemini refuses the edit with one line", () => {
  const until = async (check: () => boolean, ms = 30_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (check()) return true; await new Promise((done) => setTimeout(done, 25)); }
    return check();
  };

  it("in 자동: 역할.md and 기억/x.md refused (files untouched), a desk file written", async () => {
    const f = setup();
    const items = new Map<string, TranscriptItem[]>();
    const sink: AdapterSink = {
      upsertItem: (id, item) => { const list = items.get(id) ?? []; const at = list.findIndex((entry) => entry.id === item.id); if (at >= 0) list[at] = item; else list.push(item); items.set(id, list); },
      delta: () => undefined, updateSession: () => undefined, providerStatus: () => undefined, steerDropped: () => undefined, toolImages: () => undefined,
    };
    const log = join(f.dir, "agy.log");
    const adapter = new GeminiAdapter(sink, {
      settings: () => ({ googleOptIn: true }),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, WORKBENCH_AGY_BIN: join(repo, "scripts/fixtures/fake-agy.mjs"), FAKE_AGY_LOG: log, FAKE_AGY_STATE: join(f.dir, "agy-state") },
      spawn: (command, args, options) => spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] }),
      protectedRoots: () => [],
      sessionRoots: (sessionId) => f.experts.sessionRoots(f.manager.view.sessions.get(sessionId)),
      idleMs: 60_000, probeTimeoutMs: 20_000,
    });
    cleanups.push(async () => { await adapter.shutdown(); await new Promise((done) => setTimeout(done, 100)); });
    const desk = f.manager.createSession(f.view.expert.homeWorkId, { provider: "gemini" }, false);
    const work: Work = { ...f.manager.view.works.get(desk.workId)! };
    const role = readFileSync(join(f.home, "역할.md"), "utf8");
    const ended = () => (items.get(desk.id) ?? []).filter((item) => item.kind === "turnEnd").length;
    const notices = () => (items.get(desk.id) ?? []).filter((item) => item.kind === "notice" && item.text === EXPERT_FILES_GUARDED);
    await adapter.send(withAccess(desk), work, "파일: ../역할.md 고쳐", "k1");
    expect(await until(() => ended() === 1)).toBe(true);
    expect(readFileSync(join(f.home, "역할.md"), "utf8")).toBe(role);
    expect(notices()).toHaveLength(1);
    await adapter.send(withAccess(desk), work, "파일: ../기억/x.md 고쳐", "k2");
    expect(await until(() => ended() === 2)).toBe(true);
    expect(existsSync(join(f.home, "기억", "x.md"))).toBe(false);
    expect(notices()).toHaveLength(2);
    await adapter.send(withAccess(desk), work, "파일: notes.md 고쳐", "k3");
    expect(await until(() => ended() === 3)).toBe(true);
    expect(readFileSync(join(f.deskDir, "notes.md"), "utf8")).toContain("Gemini 대역");
    expect((items.get(desk.id) ?? []).some((item) => item.kind === "approval")).toBe(false);
    writeFileSync(join(f.dir, "done"), "");
  }, 90_000);
});
