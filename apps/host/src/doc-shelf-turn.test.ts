import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shelfPlace, type ApprovalDecision, type ProviderStatus, type Session, type Work } from "@workbench/contracts";
import { EventBus } from "./bus.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";
import { emptyStatus, type AdapterSink, type ProviderAdapter } from "./providers/types.ts";
import { tempDir } from "./test-temp.ts";

// 0.6.3 D: at the end of the turn that made them, the documents an AI made go to 문서 when its last answer hands them
// over and to AI 작업 산출물 otherwise; a person's edit brings one back; a person's own choice is never changed.

class Engine implements ProviderAdapter {
  readonly provider: "claude" | "codex";
  action: (sessionId: string) => void = () => {};
  private readonly sink: () => AdapterSink;
  constructor(provider: "claude" | "codex", sink: () => AdapterSink) { this.provider = provider; this.sink = sink; }
  async init() {}
  status(): ProviderStatus { return emptyStatus(this.provider); }
  async refreshStatus() { return this.status(); }
  async login() { return { url: null, message: "" }; }
  async send(session: Session, _work: Work, _text: string, turnKey: string) {
    this.sink().updateSession(session.id, { status: "running" });
    this.action(session.id);
    this.sink().upsertItem(session.id, { kind: "turnEnd", id: `end:${turnKey}`, status: "completed", durationMs: 5, at: Date.now(), requestId: turnKey });
    this.sink().updateSession(session.id, { status: "idle" });
  }
  async interrupt() {}
  async answerApproval(_session: Session, _itemId: string, _decision: ApprovalDecision) { return false; }
  async shutdown() {}
}

function setup() {
  const dir = tempDir("wb-shelf-");
  const store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works") });
  const claude = new Engine("claude", () => manager.sink);
  manager.registerAdapter(claude);
  const work = manager.createWork({ title: "강의", cwd: join(dir, "project") });
  mkdirSync(work.cwd, { recursive: true });
  return { dir, manager, claude, work };
}

const placeOf = (manager: SessionManager, name: string) => {
  const artifact = manager.snapshot().artifacts.find((entry) => entry.name === name)!;
  return { place: shelfPlace(artifact), shelf: artifact.shelf };
};

describe("AI work files at the end of a turn (0.6.3 D)", () => {
  it("five files, one handed over: one in 문서, four in AI 작업 산출물", async () => {
    const { manager, claude, work } = setup();
    const session = manager.createSession(work.id, { provider: "claude" });
    const names = ["계획.md", "메모.md", "초안-1.md", "초안-2.md", "보고서.md"];
    claude.action = (sessionId) => {
      for (const name of names) writeFileSync(join(work.cwd, name), `# ${name}\n`);
      manager.sink.upsertItem(sessionId, { kind: "tool", id: "t1", tool: "fileChange", title: "files", detail: null, output: null, status: "completed", at: 1, paths: names.map((name) => join(work.cwd, name)) });
      manager.sink.upsertItem(sessionId, { kind: "assistant", id: "a1", text: "초안부터 시작합니다.", streaming: false, at: 2 });
      manager.sink.upsertItem(sessionId, { kind: "tool", id: "t2", tool: "command", title: "ls", detail: null, output: null, status: "completed", at: 3 });
      manager.sink.upsertItem(sessionId, { kind: "assistant", id: "a2", text: "다 했습니다. 결과는 보고서.md에 있습니다.", streaming: false, at: 4 });
    };
    await manager.send(session.id, "r1", "보고서 써 줘");
    expect(placeOf(manager, "보고서.md")).toMatchObject({ place: "docs", shelf: { by: "rule", reason: "handed-over", sessionId: session.id } });
    for (const name of names.slice(0, 4)) expect(placeOf(manager, name)).toMatchObject({ place: "work", shelf: { by: "rule", reason: "not-handed-over" } });
  });

  it("a person's edit brings a work file back to 문서, and the person's own choice stays", async () => {
    const { manager, claude, work } = setup();
    const session = manager.createSession(work.id, { provider: "claude" });
    claude.action = (sessionId) => {
      for (const name of ["a.md", "b.md"]) writeFileSync(join(work.cwd, name), `${name}\n`);
      manager.sink.upsertItem(sessionId, { kind: "tool", id: "t1", tool: "fileChange", title: "files", detail: null, output: null, status: "completed", at: 1, paths: [join(work.cwd, "a.md"), join(work.cwd, "b.md")] });
      manager.sink.upsertItem(sessionId, { kind: "assistant", id: "a1", text: "끝.", streaming: false, at: 2 });
    };
    await manager.send(session.id, "r1", "써 줘");
    const a = manager.snapshot().artifacts.find((entry) => entry.name === "a.md")!;
    const b = manager.snapshot().artifacts.find((entry) => entry.name === "b.md")!;
    expect(shelfPlace(a)).toBe("work");
    await manager.documents.saveText(a.id, a.revision, "a.md (사람이 고침)\n");
    expect(placeOf(manager, "a.md")).toMatchObject({ place: "docs", shelf: { reason: "person-edited" } });
    // The person keeps b in AI 작업 산출물 by hand; a later turn naming it does not move it.
    manager.setShelf([b.id], "work");
    claude.action = (sessionId) => {
      writeFileSync(join(work.cwd, "b.md"), "b.md 다시\n");
      manager.sink.upsertItem(sessionId, { kind: "tool", id: "t2", tool: "fileChange", title: "b", detail: null, output: null, status: "completed", at: 1, paths: [join(work.cwd, "b.md")] });
      manager.sink.upsertItem(sessionId, { kind: "assistant", id: "a2", text: "b.md를 고쳤습니다.", streaming: false, at: 2 });
    };
    await manager.send(session.id, "r2", "b 고쳐 줘");
    expect(placeOf(manager, "b.md")).toMatchObject({ place: "work", shelf: { by: "person" } });
  });

  it("a later answer that hands over a work file brings it to 문서", async () => {
    const { manager, claude, work } = setup();
    const session = manager.createSession(work.id, { provider: "claude" });
    claude.action = (sessionId) => {
      writeFileSync(join(work.cwd, "초안.md"), "초안\n");
      manager.sink.upsertItem(sessionId, { kind: "tool", id: "t1", tool: "fileChange", title: "초안", detail: null, output: null, status: "completed", at: 1, paths: [join(work.cwd, "초안.md")] });
      manager.sink.upsertItem(sessionId, { kind: "assistant", id: "a1", text: "준비했습니다.", streaming: false, at: 2 });
    };
    await manager.send(session.id, "r1", "준비해 줘");
    expect(placeOf(manager, "초안.md").place).toBe("work");
    claude.action = (sessionId) => {
      writeFileSync(join(work.cwd, "초안.md"), "완성본\n");
      manager.sink.upsertItem(sessionId, { kind: "tool", id: "t2", tool: "fileChange", title: "초안", detail: null, output: null, status: "completed", at: 1, paths: [join(work.cwd, "초안.md")] });
      manager.sink.upsertItem(sessionId, { kind: "assistant", id: "a2", text: "완성본은 초안.md입니다.", streaming: false, at: 2 });
    };
    await manager.send(session.id, "r2", "완성해 줘");
    expect(placeOf(manager, "초안.md")).toMatchObject({ place: "docs", shelf: { by: "rule", reason: "handed-over" } });
  });
});
