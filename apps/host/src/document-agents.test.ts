import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { Store } from "./store.ts";
import { EventBus } from "./bus.ts";
import { SessionManager } from "./sessions.ts";
import { emptyStatus, type ProviderAdapter } from "./providers/types.ts";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "wb-document-agents-")), store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "test", hostLabel: "test", managedWorksDir: join(dir, "works"), dataDir: dir });
  const work = manager.createWork({ title: "병렬 문서" }), main = manager.createSession(work.id, { provider: "claude" });
  const sent: string[] = [], interrupted: string[] = [];
  const adapter: ProviderAdapter = {
    provider: "claude", init: async () => {}, status: () => emptyStatus("claude"), refreshStatus: async () => emptyStatus("claude"), login: async () => ({ url: null, message: "" }),
    send: async (session, _work, text) => { sent.push(text); manager.sink.updateSession(session.id, { status: "running", nativeSessionId: "main-native" }); },
    interrupt: async (session) => { interrupted.push(session.id); }, answerApproval: async () => false, shutdown: async () => {},
  };
  manager.registerAdapter(adapter);
  const doc = (name: string) => {
    const path = join(work.cwd, name); writeFileSync(path, "원문\n");
    const artifact = manager.openFile(work.id, path), child = manager.documentSession(artifact.id, main.id);
    const viewId = `view-${artifact.id}`;
    const view = manager.documents.registry.open(artifact.id, { viewId, windowId: "window", sessionId: child.id, claim: true });
    const binding = { artifactId: artifact.id, sessionId: child.id, owner: viewId, access: { viewId, writeToken: view.writeToken } };
    return { artifact, child, binding };
  };
  return { dir, store, manager, work, main, doc, sent, interrupted, close: async () => { await manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

it("runs two document agents alongside the main CLI and interrupts only the chosen conversation", async () => {
  const f = setup();
  try {
    const a = f.doc("한글 자료.md"), b = f.doc("워드 자료.md");
    await f.manager.send(f.main.id, "main-request", "메인에서 다른 일을 해줘");
    const mainTitle = f.manager.view.works.get(f.work.id)?.title;
    const turns = await Promise.all([a, b].map((doc, index) => f.manager.office.start(doc.binding, { turnId: `child-${index}`, instruction: `문서 ${index} 수정`, revision: 1 })));
    expect(turns.map((turn) => turn.status)).toEqual(["running", "running"]);
    expect(f.manager.view.works.get(f.work.id)?.title).toBe(mainTitle);
    expect(f.manager.view.works.get(f.work.id)?.activeSessionId).toBe(f.main.id);
    expect(f.manager.items(f.main.id).items.filter((item) => item.kind === "user")).toHaveLength(1);
    expect(f.manager.documentSession(a.artifact.id, f.main.id).id).toBe(a.child.id);
    await f.manager.interrupt(a.child.id);
    expect(f.manager.office.busy(a.child.id)).toBe(false); expect(f.manager.office.busy(b.child.id)).toBe(true);
    expect(f.interrupted).toEqual([]);
    expect(f.manager.view.sessions.get(f.main.id)?.status).toBe("running");
    await f.manager.interrupt(f.main.id);
    expect(f.interrupted).toEqual([f.main.id]); expect(f.manager.office.busy(b.child.id)).toBe(true);
    f.manager.office.events(b.binding, { turnId: "child-1", seq: 1, events: [{ kind: "assistant", id: "answer", text: "워드 문서의 결과", streaming: false }] });
    f.manager.office.finish(b.binding, { turnId: "child-1", status: "completed" });
    expect(f.manager.office.nativeContext(f.main.id).text).toContain("워드 문서의 결과");
    expect(f.manager.office.nativeContext(f.main.id).text).toContain(b.artifact.path);
    const nextMain = f.manager.createSession(f.work.id, { provider: "claude" });
    expect(f.manager.office.nativeContext(nextMain.id).text).toContain(b.artifact.path);
    expect(f.manager.items(a.child.id).items.some((item) => item.kind === "user" && item.text.includes("문서 1"))).toBe(false);
  } finally { await f.close(); }
});

it("keeps old main-chat document history readable, rejects cross-document bindings and preserves scope", async () => {
  const f = setup();
  try {
    const a = f.doc("자료.md"), b = f.doc("다른 자료.md");
    const legacy = { kind: "user" as const, id: "legacy", text: "이전 설치본의 요청", at: 1, office: { artifactId: a.artifact.id, turnId: "old" } };
    f.manager.sink.upsertItem(f.main.id, legacy);
    expect(f.manager.office.history(a.binding).items).toContainEqual(legacy);
    expect(f.manager.office.attachmentHistory(a.binding)).toContainEqual(legacy);
    expect(f.store.items(f.main.id)).toContainEqual(legacy);
    expect(f.manager.office.history(b.binding).items).not.toContainEqual(legacy);
    expect(() => f.manager.office.scope(b.artifact.id, a.child.id)).toThrow(/다른 문서/);
    const other = f.manager.createWork({ title: "다른 프로젝트" }), foreign = f.manager.createSession(other.id, { provider: "claude" });
    expect(() => f.manager.documentSession(a.artifact.id, foreign.id)).toThrow(/같은 프로젝트/);
    const fresh = f.manager.documentSession(a.artifact.id, f.main.id, true);
    expect(fresh.id).not.toBe(a.child.id); expect(f.store.sessions().find((entry) => entry.id === a.child.id)?.documentAgent).toEqual(a.child.documentAgent);
    expect(f.manager.view.works.get(f.work.id)?.activeSessionId).toBe(f.main.id);
  } finally { await f.close(); }
});

it("selects a document engine without replacing either engine's history or the main conversation", async () => {
  const f = setup();
  try {
    const a = f.doc("엔진 선택.md");
    f.manager.updateSession(a.child.id, { model: "claude-choice", effort: "high" });
    f.manager.sink.upsertItem(a.child.id, { id: "original-prompt", kind: "user", text: "유지할 문서 요청", at: 1 });
    const codex = f.manager.documentSession(a.artifact.id, f.main.id, false, "codex");
    expect(codex).toMatchObject({ provider: "codex", model: null, effort: null, documentAgent: { parentSessionId: f.main.id } });
    f.manager.updateSession(codex.id, { model: "codex-choice" });
    const claude = f.manager.documentSession(a.artifact.id, f.main.id, false, "claude");
    expect(claude).toMatchObject({ id: a.child.id, model: "claude-choice", effort: "high" });
    expect(f.manager.items(claude.id).items.some(item => item.id === "original-prompt")).toBe(true);
    expect(f.manager.documentSession(a.artifact.id, f.main.id).id).toBe(claude.id);
    expect(f.manager.view.works.get(f.work.id)?.activeSessionId).toBe(f.main.id);
    expect(f.manager.view.sessions.get(f.main.id)?.model).toBeNull();
    f.manager.sink.updateSession(claude.id, { status: "running" });
    expect(() => f.manager.documentSession(a.artifact.id, f.main.id, false, "codex")).toThrow(/진행 중/);
    f.manager.sink.updateSession(claude.id, { status: "idle" });
    expect(f.manager.documentSession(a.artifact.id, f.main.id, false, "codex")).toMatchObject({ id: codex.id, model: "codex-choice" });
  } finally { await f.close(); }
});

it("opens the saved file in Ieum, adopts its external save, and supplies the current revision to main chat", async () => {
  const f = setup();
  try {
    const a = f.doc("같은 파일.md"), open = vi.spyOn(f.manager.ieumDesktop, "open").mockImplementation(async () => {
      // An already running app may save before the launcher has returned.
      writeFileSync(a.artifact.path, "이음 앱에서 저장한 최신 내용\n");
      return { app: "이음오피스", path: a.artifact.path };
    });
    f.manager.documents.registry.open(a.artifact.id, { viewId: a.binding.owner, windowId: "window", sessionId: a.child.id, dirty: true });
    await expect(f.manager.openExternal(a.artifact.id)).rejects.toThrow(/저장한 뒤/);
    expect(open).not.toHaveBeenCalled();
    f.manager.documents.registry.open(a.artifact.id, { viewId: a.binding.owner, windowId: "window", sessionId: a.child.id, dirty: false });
    await f.manager.openExternal(a.artifact.id);
    expect(open).toHaveBeenCalledWith(a.artifact.path);
    await expect.poll(() => f.manager.documents.get(a.artifact.id).revision, { timeout: 6_000 }).toBe(2);
    expect(f.manager.documents.get(a.artifact.id).path).toBe(a.artifact.path);
    expect(f.manager.office.nativeContext(f.main.id).text).toContain("이음오피스에서 저장");
    expect(f.manager.office.nativeContext(f.main.id).text).toContain('"revision":2');
  } finally { await f.close(); }
}, 10_000);

// 0.6.4 D1: the document AI may use every engine the main chat offers — Gemini too; never replaced silently.
function geminiSetup(installed = true) {
  const dir = mkdtempSync(join(tmpdir(), "wb-document-gemini-")), store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "test", hostLabel: "test", managedWorksDir: join(dir, "works"), dataDir: dir });
  const fake = (provider: "claude" | "gemini"): ProviderAdapter => ({
    provider, init: async () => {}, status: () => ({ ...emptyStatus(provider), installed: provider === "claude" || installed }), refreshStatus: async () => emptyStatus(provider), login: async () => ({ url: null, message: "" }),
    // A turn that answers in two lines and ends.
    send: async (session, _work, _text, turnKey) => {
      manager.sink.updateSession(session.id, { status: "running" });
      manager.sink.upsertItem(session.id, { kind: "assistant", id: `answer:${turnKey}`, text: "서론의 표를 두 줄로 줄였습니다.\n나머지는 그대로 두었습니다.", streaming: false, at: Date.now() } as never);
      manager.sink.upsertItem(session.id, { kind: "turnEnd", id: `end:${turnKey}`, requestId: turnKey, status: "completed", durationMs: 1, at: Date.now() });
      manager.sink.updateSession(session.id, { status: "idle" });
    },
    interrupt: async () => {}, answerApproval: async () => false, shutdown: async () => {},
  });
  manager.registerAdapter(fake("claude")); manager.registerAdapter(fake("gemini"));
  const work = manager.createWork({ title: "제미나이 문서" });
  const open = (name: string) => { const path = join(work.cwd, name); writeFileSync(path, "원문\n"); return manager.openFile(work.id, path); };
  return { manager, work, open, close: async () => { await manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

it("a document of a Gemini conversation gets a Gemini document AI; Gemini can be picked from the column's engine menu", async () => {
  const f = geminiSetup();
  try {
    const main = f.manager.createSession(f.work.id, { provider: "gemini" });
    const agent = f.manager.documentSession(f.open("강의.md").id, main.id);
    expect(agent).toMatchObject({ provider: "gemini", documentAgent: { parentSessionId: main.id } });
    const claudeMain = f.manager.createSession(f.work.id, { provider: "claude" });
    const doc = f.open("보고서.md");
    expect(f.manager.documentSession(doc.id, claudeMain.id).provider).toBe("claude");
    expect(f.manager.documentSession(doc.id, claudeMain.id, false, "gemini")).toMatchObject({ provider: "gemini", documentAgent: { artifactId: doc.id } });
  } finally { await f.close(); }
});

it("Gemini that cannot be used here: the document AI starts with Claude and one line says which and why", async () => {
  const f = geminiSetup(false);
  try {
    const main = f.manager.createSession(f.work.id, { provider: "gemini" });
    const agent = f.manager.documentSession(f.open("강의.md").id, main.id);
    expect(agent.provider).toBe("claude");
    const line = f.manager.items(agent.id).items.find((item) => item.kind === "notice");
    expect(line && line.kind === "notice" ? line.text : "").toMatch(/Gemini.*Claude/);
  } finally { await f.close(); }
});

// 0.6.4 D3: a new document AI starts with the engine last used; the main chat hears what the column did.
it("a person's send in a main conversation remembers its engine, and a new document AI with no parent starts with it", async () => {
  const f = geminiSetup();
  try {
    const main = f.manager.createSession(f.work.id, { provider: "gemini" });
    await f.manager.send(main.id, "m1", "안녕", [], null, null, "auto", { actor: { kind: "person" } });
    expect(f.manager.prefs().engine).toBe("gemini");
    // A document AI's own requests do not change it.
    const child = f.manager.documentSession(f.open("메모.md").id, main.id, false, "claude");
    await f.manager.send(child.id, "c1", "요약해 줘", [], null, null, "auto", { actor: { kind: "person" } });
    expect(f.manager.prefs().engine).toBe("gemini");
    const other = f.manager.createWork({ title: "대화 없는 프로젝트" });
    const path = join(other.cwd, "새 문서.md"); writeFileSync(path, "원문\n");
    expect(f.manager.documentSession(f.manager.openFile(other.id, path).id, null).provider).toBe("gemini");
  } finally { await f.close(); }
});

it("when a column turn of a document AI ends, its main conversation gets one document-result line (name, 수정 / 검토, the outcome)", async () => {
  const f = geminiSetup();
  try {
    const main = f.manager.createSession(f.work.id, { provider: "claude" });
    const doc = f.open("보고서.md");
    const child = f.manager.documentSession(doc.id, main.id);
    await f.manager.send(child.id, "c1", "서론의 표를 줄여 줘", [{ artifactId: doc.id, revision: doc.revision, mode: "edit" }], null, null, "auto", { actor: { kind: "person" } });
    await new Promise((done) => setTimeout(done, 20));
    const lines = f.manager.items(main.id).items.filter((item) => item.kind === "notice" && item.id.startsWith("document-result:"));
    expect(lines).toHaveLength(1);
    const text = lines[0]!.kind === "notice" ? lines[0]!.text : "";
    expect(text).toContain("보고서.md");
    expect(text).toContain("수정");
    expect(text).toContain("서론의 표를 두 줄로 줄였습니다.");
    expect(text).not.toContain("나머지는 그대로");
    await f.manager.send(child.id, "c2", "읽고 의견만", [{ artifactId: doc.id, revision: f.manager.documents.get(doc.id).revision, mode: "review" }], null, null, "auto", { actor: { kind: "person" } });
    await new Promise((done) => setTimeout(done, 20));
    const all = f.manager.items(main.id).items.filter((item) => item.kind === "notice" && item.id.startsWith("document-result:"));
    expect(all).toHaveLength(2);
    expect(all[1]!.kind === "notice" ? all[1]!.text : "").toContain("검토");
  } finally { await f.close(); }
});

// 0.6.4 review, finding 4: the AI of a document opened from a capped conversation (an expert's, one under a grant) is
// the same work under the same cap. Its own access is unset, which since 0.6.4 means 전체 접근 — beside a parent held
// at 자동, where an approval is how the broker hears of a step.
it("a document's AI goes no further than the conversation it was opened from: a grant's or an expert's cap holds for it", async () => {
  const f = setup();
  try {
    const { child } = f.doc("위임 문서.md");
    expect(f.manager.accessOf(f.manager.view.sessions.get(child.id)!)).toBe("full");
    // The conversation it belongs to comes under a grant.
    f.manager.grantGate = (id) => id === f.main.id;
    expect(f.manager.accessOf(f.manager.view.sessions.get(f.main.id)!)).toBe("auto");
    expect(f.manager.accessOf(f.manager.view.sessions.get(child.id)!)).toBe("auto");
    expect(() => f.manager.updateSession(child.id, { access: "full" })).toThrowError(expect.objectContaining({ code: "grant_access" }));
    // 묻기 and 자동 can still be chosen for it.
    expect(f.manager.updateSession(child.id, { access: "ask" }).access).toBe("ask");
    f.manager.grantGate = null;
    expect(f.manager.updateSession(child.id, { access: null }).access).toBeNull();
    expect(f.manager.accessOf(f.manager.view.sessions.get(child.id)!)).toBe("full");
    // An expert's conversation: the same cap, with the expert's own words.
    f.manager.sink.updateSession(f.main.id, { expert: { expertId: "e1" } });
    expect(f.manager.capOf(f.manager.view.sessions.get(child.id)!)).toBe("expert");
    expect(f.manager.accessOf(f.manager.view.sessions.get(child.id)!)).toBe("auto");
    expect(() => f.manager.updateSession(child.id, { access: "full" })).toThrowError(expect.objectContaining({ code: "expert_access" }));
    expect(f.manager.lineage(f.manager.view.sessions.get(child.id)!).map((at) => at.id)).toEqual([child.id, f.main.id]);
  } finally { await f.close(); }
});
