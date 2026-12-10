import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shelfPlace, type ApprovalDecision, type ProviderStatus, type Session, type Work } from "@workbench/contracts";
import { EventBus } from "./bus.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";
import { emptyStatus, type AdapterSink, type ProviderAdapter } from "./providers/types.ts";
import { tempDir } from "./test-temp.ts";

// 0.6.3 D 「문서 정리…」 and bulk clearing of AI work files, on documents made the way earlier builds made them
// (no placement), from the stored records only.

class Engine implements ProviderAdapter {
  readonly provider = "claude" as const;
  action: (sessionId: string) => void = () => {};
  private readonly sink: () => AdapterSink;
  constructor(sink: () => AdapterSink) { this.sink = sink; }
  async init() {}
  status(): ProviderStatus { return emptyStatus("claude"); }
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

async function setup() {
  const dir = tempDir("wb-docsort-");
  const store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), systemTrash: (path) => trashed.push(path) });
  const trashed: string[] = [];
  const engine = new Engine(() => manager.sink);
  manager.registerAdapter(engine);
  const work = manager.createWork({ title: "강의", cwd: join(dir, "project") });
  mkdirSync(join(work.cwd, "_work"), { recursive: true });
  // A person's document, and an AI turn that makes four files and hands over one.
  writeFileSync(join(work.cwd, "내 메모.md"), "메모\n");
  manager.openFile(work.id, join(work.cwd, "내 메모.md"));
  const session = manager.createSession(work.id, { provider: "claude" });
  const made = ["계획.md", "초안.md", "_work/ledger.md", "결과.md"];
  engine.action = (sessionId) => {
    for (const name of made) writeFileSync(join(work.cwd, name), `${name}\n`);
    manager.sink.upsertItem(sessionId, { kind: "tool", id: "t1", tool: "fileChange", title: "files", detail: null, output: null, status: "completed", at: 1, paths: made.map((name) => join(work.cwd, name)) });
    manager.sink.upsertItem(sessionId, { kind: "assistant", id: "a1", text: "결과는 결과.md에 있습니다. 기록은 _work/ledger.md에 남겼습니다.", streaming: false, at: 2 });
  };
  await manager.send(session.id, "r1", "써 줘");
  // As an earlier build left them: no placement at all.
  for (const artifact of manager.snapshot().artifacts) manager.documents.setShelf(artifact.id, null);
  const id = (name: string) => manager.snapshot().artifacts.find((artifact) => artifact.name === name)!.id;
  return { dir, manager, work, session, id, trashed };
}

describe("문서 정리… (0.6.3 D)", () => {
  it("preview twice is the same, and nothing moves before it is applied", async () => {
    const { manager, work } = await setup();
    const first = manager.docSortPreview({ kind: "all" });
    expect(manager.docSortPreview({ kind: "work", id: work.id })).toEqual(first);
    expect(first.total).toEqual({ docs: 2, work: 3, insufficient: 0 });
    expect(first.works).toEqual([{ workId: work.id, title: "강의", docs: 2, work: 3, insufficient: 0 }]);
    expect(first.groups.map((group) => [group.reason, group.place, group.ids.length])).toEqual([["not-handed-over", "work", 2], ["work-folder", "work", 1], ["handed-over", "docs", 1], ["person-made", "docs", 1]]);
    expect(manager.snapshot().artifacts.every((artifact) => !artifact.shelf)).toBe(true);
  });

  it("apply then undo restores every shelf; applying twice changes nothing more", async () => {
    const { manager, id } = await setup();
    expect(manager.docSortApply({ kind: "all" }, [])).toEqual({ changed: 5 });
    expect(shelfPlace(manager.documents.get(id("계획.md")))).toBe("work");
    expect(manager.documents.get(id("결과.md")).shelf).toMatchObject({ place: "docs", by: "sort", reason: "handed-over" });
    expect(manager.docSortUndo()).toEqual({ restored: 5 });
    expect(manager.snapshot().artifacts.every((artifact) => !artifact.shelf)).toBe(true);
    expect(manager.docSortApply({ kind: "all" }, [])).toEqual({ changed: 5 });
    expect(manager.docSortApply({ kind: "all" }, [])).toEqual({ changed: 0 });
  });

  it("a flipped group goes to the other place; the person's shelf is kept", async () => {
    const { manager, id } = await setup();
    manager.setShelf([id("초안.md")], "docs");
    const preview = manager.docSortPreview({ kind: "all" });
    expect(preview.kept).toBe(1);
    expect(manager.docSortApply({ kind: "all" }, ["work-folder"])).toEqual({ changed: 4 });
    expect(shelfPlace(manager.documents.get(id("_work/ledger.md".split("/").pop()!)))).toBe("docs");
    expect(manager.documents.get(id("초안.md")).shelf).toMatchObject({ place: "docs", by: "person" });
  });

  it("insufficient evidence stays in docs", async () => {
    const { manager, session, id } = await setup();
    // The conversation that made them is gone: no answer to compare with.
    manager.deleteSession(session.id);
    const preview = manager.docSortPreview({ kind: "all" });
    expect(preview.groups.find((group) => group.reason === "no-evidence")?.ids).toContain(id("계획.md"));
    expect(preview.total.insufficient).toBeGreaterThan(0);
  });

  it("clear skips open and busy files and reports them; trash sends files to the system trash", async () => {
    const { manager, work, id, trashed } = await setup();
    manager.docSortApply({ kind: "all" }, []);
    const plan = id("계획.md"), draft = id("초안.md");
    expect(manager.clearWorkFiles(work.id, "unlisted", { ids: [plan] })).toEqual({ done: 1, skipped: { open: 0, busy: 0, refused: 0 } });
    expect(manager.documents.removedList().find((artifact) => artifact.id === plan)?.removed?.kind).toBe("unlisted");
    // A file open in a tab is left and counted.
    manager.documents.registry.open(draft, { viewId: "view-1", windowId: "window-1" });
    const trash = manager.clearWorkFiles(work.id, "trash", {});
    expect(trash).toEqual({ done: 1, skipped: { open: 1, busy: 0, refused: 0 } });
    expect(trashed.length + manager.documents.removedList().filter((artifact) => artifact.removed?.kind === "trash").length).toBeGreaterThan(0);
    // Documents in 문서 are never cleared.
    expect(manager.snapshot().artifacts.map((artifact) => artifact.name)).toEqual(expect.arrayContaining(["결과.md", "내 메모.md"]));
  });
});

describe("final review fixes (0.6.3)", () => {
  it("a 새 문서 document stays in 문서 after 문서 정리, even without the note on its first revision", async () => {
    const { manager, id } = await setup();
    // As when the engine wrote the new file with its edit tool: placed by the turn's end, first revision without the note.
    manager.documents.setShelf(id("계획.md"), { place: "docs", by: "rule", reason: "asked-new", at: 1, sessionId: null });
    manager.docSortApply({ kind: "all" }, []);
    expect(manager.documents.get(id("계획.md")).shelf).toMatchObject({ place: "docs", reason: "asked-new" });
  });

  it("an apply that changes nothing leaves nothing to undo", async () => {
    const { manager } = await setup();
    expect(manager.docSortApply({ kind: "all" }, [])).toEqual({ changed: 5 });
    expect(manager.docSortApply({ kind: "all" }, [])).toEqual({ changed: 0 });
    expect(manager.docSortUndo()).toEqual({ restored: 0 });
  });

  it("an age under one day is refused rather than clearing everything", async () => {
    const { manager, work } = await setup();
    manager.docSortApply({ kind: "all" }, []);
    expect(() => manager.clearWorkFiles(work.id, "unlisted", { olderThanDays: 0.5 })).toThrow();
    expect(manager.snapshot().artifacts.filter((artifact) => artifact.shelf?.place === "work")).toHaveLength(3);
  });

  it("the after-update line counts only projects the person can see", async () => {
    const { manager, work } = await setup();
    expect(manager.docSortHint().show).toBe(true);
    manager.updateWork(work.id, { archived: true });
    const hint = manager.docSortHint();
    expect(hint).toMatchObject({ docs: 0, work: 0, show: false });
  });
});
