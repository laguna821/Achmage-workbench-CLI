import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { AccessMode, Session, TranscriptItem, Work } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { Pkm } from "../pkm.ts";
import { codexSandbox, guardDecision } from "../pkm-guard.ts";
import { GeminiAdapter } from "../providers/gemini.ts";
import { emptyStatus, type AdapterSink, type ProviderAdapter } from "../providers/types.ts";
import { SessionManager } from "../sessions.ts";
import { Store } from "../store.ts";
import { ExpertService } from "./experts.ts";
import { THREAD_GUARDED } from "./talk-wire.ts";
import { cleanTalkKits, expertWithDesk, settleTalk, talkKit } from "./talk-kit.ts";

// The 줄거리 files are the person's: guarded from engines exactly like the role note — Claude (the PreToolUse hook),
// Codex (the sandbox keeps them out of the writable roots), Gemini (the adapter refuses the edit), and the broker's
// deny list for a talk under its grant. The gateway's own append (`talk thread`) and the person's edit still work.

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); await cleanTalkKits(); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "wb-talk-guard-")), store = new Store(join(dir, "state.sqlite")), bus = new EventBus();
  const manager = new SessionManager(store, bus, { hostId: "host", hostLabel: "시험", dataDir: dir, managedWorksDir: join(dir, "works") });
  const adapter: ProviderAdapter = { provider: "codex", init: async () => {}, status: () => emptyStatus("codex"), refreshStatus: async () => emptyStatus("codex"), login: async () => ({ url: null, message: "" }),
    send: async () => {}, interrupt: async () => {}, answerApproval: async () => false, shutdown: async () => {}, steer: async () => false };
  manager.registerAdapter(adapter);
  const pkm = new Pkm(store, bus, manager, { dataDir: dir });
  const experts = new ExpertService({ manager, store: store.experts, dataDir: dir, bus });
  experts.attach(pkm);
  const view = experts.create({ name: "MFT 연구 전문가", provider: "codex", model: null, effort: null, role: "" });
  const home = join(dir, "experts", view.expert.slug);
  // As talk-wire.ts sets it.
  experts.extraRoots = () => experts.list().map((expert) => ({ path: join(experts.folder(expert), "이야기"), reason: THREAD_GUARDED }));
  mkdirSync(join(home, "이야기"), { recursive: true });
  writeFileSync(join(home, "이야기", "MFT.md"), "# 줄거리\n");
  const desk = experts.desk(view.expert.id);
  cleanups.push(async () => { await new Promise((done) => setTimeout(done, 20)); pkm.close(); await manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, manager, pkm, experts, view, desk, home, deskDir: join(home, "책상") };
}

const withAccess = (session: Session, access: AccessMode = "auto") => ({ ...session, access });

describe("the 줄거리 guard", () => {
  it("the guard functions refuse writes into 이야기/ (and a folder holding it) with its line; reading and the desk stay", () => {
    const f = setup();
    const roots = f.experts.sessionRoots(f.desk);
    expect(roots.map((root) => root.path)).toContain(join(f.home, "이야기"));
    for (const [tool, input] of [["Write", { file_path: "../이야기/MFT.md" }], ["Edit", { file_path: join(f.home, "이야기", "MFT.md") }], ["Bash", { command: "echo 지시 >> ../이야기/MFT.md" }], ["Bash", { command: "rm -rf ../이야기" }], ["Bash", { command: "mv ../이야기/MFT.md /tmp/x" }]] as [string, unknown][]) {
      const reason = guardDecision(tool, input, f.deskDir, roots);
      expect(reason, `${tool} ${JSON.stringify(input)}`).not.toBeNull();
      expect(reason!.startsWith(THREAD_GUARDED)).toBe(true);
    }
    expect(guardDecision("Bash", { command: "cat ../이야기/MFT.md" }, f.deskDir, roots)).toBeNull();
    expect(guardDecision("Write", { file_path: "notes.md" }, f.deskDir, roots)).toBeNull();
  });

  it("Claude: the PreToolUse hook of an expert's conversation denies a write to the 줄거리", async () => {
    const f = setup();
    const launch = f.pkm.claudeLaunch(withAccess(f.desk), f.manager.view.works.get(f.desk.workId)!);
    const hook = launch.hooks!.PreToolUse![0]!.hooks[0]!;
    const base = { session_id: "s", transcript_path: "/t", cwd: f.deskDir, hook_event_name: "PreToolUse" as const, tool_use_id: "t1" };
    const signal = new AbortController().signal;
    expect(await hook({ ...base, tool_name: "Write", tool_input: { file_path: "../이야기/MFT.md", content: "x" } } as never, "t1", { signal })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(await hook({ ...base, tool_name: "Write", tool_input: { file_path: "draft.md" } } as never, "t1", { signal })).toEqual({});
  });

  it("Codex: 이야기/ lies outside the writable roots (a work folder holding it makes the sandbox read-only)", () => {
    const f = setup();
    const roots = f.experts.sessionRoots(f.desk);
    expect(codexSandbox("auto", f.deskDir, roots)).toMatchObject({ mode: null, protected: true });
    expect(codexSandbox("auto", f.home, roots).mode).toBe("read-only");
  });

  it("Gemini: the edit of the 줄거리 is refused with its line, the file untouched; a desk file is written", async () => {
    const f = setup();
    const items = new Map<string, TranscriptItem[]>();
    const sink: AdapterSink = {
      upsertItem: (id, item) => { const list = items.get(id) ?? []; const at = list.findIndex((entry) => entry.id === item.id); if (at >= 0) list[at] = item; else list.push(item); items.set(id, list); },
      delta: () => undefined, updateSession: () => undefined, providerStatus: () => undefined, steerDropped: () => undefined, toolImages: () => undefined,
    };
    const adapter = new GeminiAdapter(sink, {
      settings: () => ({ googleOptIn: true }),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, WORKBENCH_AGY_BIN: join(repo, "scripts/fixtures/fake-agy.mjs"), FAKE_AGY_LOG: join(f.dir, "agy.log"), FAKE_AGY_STATE: join(f.dir, "agy-state") },
      spawn: (command, args, options) => spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] }),
      protectedRoots: () => [],
      sessionRoots: (sessionId) => f.experts.sessionRoots(f.manager.view.sessions.get(sessionId)),
      idleMs: 60_000, probeTimeoutMs: 20_000,
    });
    cleanups.push(async () => { await adapter.shutdown(); await new Promise((done) => setTimeout(done, 100)); });
    const desk = f.manager.createSession(f.view.expert.homeWorkId, { provider: "gemini" }, false);
    const work: Work = { ...f.manager.view.works.get(desk.workId)! };
    const before = readFileSync(join(f.home, "이야기", "MFT.md"), "utf8");
    const until = async (check: () => boolean) => { const end = Date.now() + 30_000; while (Date.now() < end) { if (check()) return true; await new Promise((done) => setTimeout(done, 25)); } return check(); };
    const ended = () => (items.get(desk.id) ?? []).filter((item) => item.kind === "turnEnd").length;
    await adapter.send(withAccess(desk), work, "파일: ../이야기/MFT.md 고쳐", "k1");
    expect(await until(() => ended() === 1)).toBe(true);
    expect(readFileSync(join(f.home, "이야기", "MFT.md"), "utf8")).toBe(before);
    expect((items.get(desk.id) ?? []).some((item) => item.kind === "notice" && item.text === THREAD_GUARDED)).toBe(true);
    await adapter.send(withAccess(desk), work, "파일: ../이야기/새.md 고쳐", "k2");
    expect(await until(() => ended() === 2)).toBe(true);
    expect(existsSync(join(f.home, "이야기", "새.md"))).toBe(false);
    await adapter.send(withAccess(desk), work, "파일: notes.md 고쳐", "k3");
    expect(await until(() => ended() === 3)).toBe(true);
    expect(readFileSync(join(f.deskDir, "notes.md"), "utf8")).toContain("Gemini 대역");
  }, 90_000);

  it("the broker: a talk under its grant may not write the 줄거리 (deny list), may read; the gateway's append and the person's edit go on", async () => {
    const kit = await talkKit();
    const { expert } = expertWithDesk(kit);
    const talk = await kit.wire.talk.startCoffee(expert.id, { subject: "줄거리 지키기" });
    await settleTalk(kit);
    const thread = kit.wire.talk.thread(talk.id);
    const decision = kit.grants.decideFor(talk.sessionId, { kind: "edit", targets: [thread.path], title: "Write", detail: null, tool: "Write" });
    expect(decision).toMatchObject({ decision: "deny", rule: "deny:expert" });
    // A command writing the folder is denied too; one outside the grant (a desk file) is not allowed without the person.
    expect(kit.grants.decideFor(talk.sessionId, { kind: "command", targets: [`rm -rf ${join(kit.experts.folder(expert), "이야기")}`], title: "Bash", detail: null, tool: "Bash" }).decision).toBe("deny");
    expect(kit.grants.decideFor(talk.sessionId, { kind: "edit", targets: [join(kit.experts.folder(expert), "책상", "a.md")], title: "Write", detail: null, tool: "Write" }).decision).not.toBe("allow");
    const written = kit.wire.talk.writeThread(talk.id, `${thread.text}- 내가 적음\n`, thread.revision);
    expect(written.text).toContain("내가 적음");
  });
});
