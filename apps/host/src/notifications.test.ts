import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AttentionPayload, Session, TranscriptItem } from "@workbench/contracts";
import { Store } from "./store.ts";
import { EventBus } from "./bus.ts";
import { Notifications } from "./notifications.ts";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function fixture(deliver?: (payload: AttentionPayload) => Promise<{ status: "sent" | "unavailable" | "unknown" }>) {
  const dir = mkdtempSync(join(tmpdir(), "wb-attention-")), store = new Store(join(dir, "state.sqlite")), bus = new EventBus();
  let now = 1000, hidden = false, enabled = true;
  const session: Session = { id: "child", workId: "work", workspaceId: "space", hostId: "host", nativeSessionId: "native-child", provider: "codex",
    purpose: "PRIVATE DOCUMENT NAME", purposeSource: "user", model: null, effort: null, engineModel: null, engineEffort: null, preview: "PRIVATE REPLY", previewAt: null,
    status: "running", activity: "실행 중", lastError: null, pinned: false, sort: 0, archivedAt: null, seenAt: null, unread: false,
    queued: [], access: null, context: null, createdAt: 1, updatedAt: 2, documentAgent: { artifactId: "artifact", parentSessionId: "main" } };
  const items: TranscriptItem[] = [{ kind: "user", id: "user:request", text: "PRIVATE PROMPT", at: 1 }];
  const hooks = { hostId: "host", session: (id: string) => id === session.id ? session : undefined, items: () => items,
    hidden: () => hidden, enabled: () => enabled, now: () => now, deliver };
  store.setMeta("task-parent:child/request", JSON.stringify("main/parent-request"));
  const service = new Notifications(store, bus, hooks);
  cleanup.push(() => { service.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const publish = async (item: TranscriptItem) => {
    const index = items.findIndex(value => value.id === item.id);
    if (index < 0) items.push(item); else items[index] = item;
    bus.publish({ type: "item.upserted", sessionId: session.id, item }); await settle();
  };
  const end = (id = "done", status: "completed" | "failed" = "completed") => publish({ kind: "turnEnd", id, status, durationMs: 5, requestId: "request", at: now });
  return { store, bus, service, session, hooks, items, publish, end, advance: (milliseconds = 41_000) => { now += milliseconds; }, hide: () => { hidden = true; }, disable: () => { enabled = false; } };
}

it("produces once with no UI, keeps exact child/run identity and sends no sensitive text", async () => {
  const deliver = vi.fn(async (_payload: AttentionPayload) => ({ status: "sent" as const }));
  const f = fixture(deliver), sequence: number[] = [];
  f.bus.subscribe(event => sequence.push(event.seq));
  await f.end(); await f.end();
  expect(f.service.list().events).toHaveLength(1);
  expect(deliver).toHaveBeenCalledTimes(1);
  const row = f.service.list().events[0]!;
  expect(row).toMatchObject({ delivery: "sent", readAt: null, taskRef: { runId: "child/request", parentRunId: "main/parent-request", executorKind: "office" } });
  expect(JSON.stringify(deliver.mock.calls[0])).not.toContain("PRIVATE");
  expect(f.service.target(row.id)).toMatchObject({ artifactId: "artifact", sessionId: "child", itemId: "done", hostId: "host" });
  expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
  f.service.close();
  const restored = new Notifications(f.store, f.bus, f.hooks); cleanup.push(() => restored.close());
  await f.end(); expect(restored.list().unread).toBe(1); expect(deliver).toHaveBeenCalledTimes(1);
});

it("(0.6.2) a picture drawn for an engine still at work raises no second notice; one the person asked for still does", async () => {
  const f = fixture();
  const asker: Session = { ...f.session, id: "asker", provider: "claude", documentAgent: undefined, status: "running" };
  f.hooks.session = (id: string) => (id === f.session.id ? f.session : id === asker.id ? asker : undefined);
  const request = (by?: "engine"): TranscriptItem => ({ kind: "user", id: "user:request", text: "물의 순환 개념도", at: 1, from: { sessionId: "asker", label: "강의 · 수업 (Claude)" }, draw: { template: "개념도", aspect: "landscape", ...(by ? { by } : {}) } });
  f.items.splice(0, f.items.length, request("engine"));
  await f.end("drawn");
  expect(f.service.list().events).toHaveLength(0);
  // An approval in the drawing session still needs the person.
  await f.publish({ kind: "approval", id: "approval", title: "명령", detail: null, reason: null, decision: null, at: 2 });
  expect(f.service.list().events.map((row) => row.kind)).toEqual(["input_needed"]);
  // The engine stopped waiting (its turn ended): the late picture is told.
  asker.status = "idle";
  await f.end("late");
  expect(f.service.list().events.map((row) => row.kind).sort()).toEqual(["completed", "input_needed"]);
  // Asked by the person with the 그림 switch while the asking conversation works on something else: told as before.
  asker.status = "running";
  f.items.splice(0, f.items.length, request());
  await f.end("switch");
  expect(f.service.list().events.filter((row) => row.kind === "completed")).toHaveLength(2);
});

it("expires screen presence and keeps pending approval after an idempotent read", async () => {
  const deliver = vi.fn(async (_payload: AttentionPayload) => ({ status: "sent" as const }));
  const f = fixture(deliver);
  f.service.observe({ clientId: "window-1", sessionId: "child", visible: true });
  await f.end("visible"); expect(f.service.list().events[0]).toMatchObject({ delivery: "suppressed", readAt: 1000 });
  f.advance();
  const approval: TranscriptItem = { kind: "approval", id: "approval", title: "PRIVATE COMMAND", detail: null, reason: null, decision: null, at: 42000 };
  await f.publish(approval);
  const row = f.service.list().events.find(value => value.kind === "input_needed")!;
  expect(deliver).toHaveBeenCalledTimes(1);
  const first = f.service.read(row.id); f.advance();
  expect(f.service.read(row.id)).toEqual(first);
  expect(first.resolvedAt).toBeNull(); expect(f.items.find(item => item.kind === "approval")).toMatchObject({ decision: null });
  await f.publish({ ...approval, decision: "accept" });
  expect(f.service.list().events.find(value => value.id === row.id)?.resolvedAt).not.toBeNull();
  expect(deliver).toHaveBeenCalledTimes(1);
});

it("does not retry uncertain OS delivery after restart and admits one unavailable fallback", async () => {
  const deliver = vi.fn((_payload: AttentionPayload) => new Promise<{ status: "sent" }>(() => {}));
  const f = fixture(deliver); await f.end();
  expect(f.service.list().events[0]?.delivery).toBe("pending"); f.service.close();
  const restored = new Notifications(f.store, f.bus, f.hooks); cleanup.push(() => restored.close());
  const row = restored.list().events[0]!;
  expect(row.delivery).toBe("unknown"); expect(restored.claim(row.id, "window-2").claimed).toBe(false);
  await f.end(); expect(deliver).toHaveBeenCalledTimes(1);
  const g = fixture(); await g.end();
  const fallback = g.service.list().events[0]!;
  expect(g.service.claim(fallback.id, "one")).toMatchObject({ claimed: true, payload: { attentionId: fallback.id } });
  expect(g.service.claim(fallback.id, "two")).toEqual({ claimed: false, payload: null });
});

it("honours muted/off settings, ignores archived imports and refuses hidden or foreign targets", async () => {
  const deliver = vi.fn(async (_payload: AttentionPayload) => ({ status: "sent" as const }));
  const f = fixture(deliver); f.session.muted = true; await f.end("muted");
  f.session.muted = false; f.disable(); await f.end("off", "failed");
  expect(deliver).not.toHaveBeenCalled();
  expect(f.service.list().events.map(row => row.delivery)).toEqual(["suppressed", "suppressed"]);
  f.session.importedHistory = { kind: "archive", provider: "codex", nativeSessionId: "archive", sourceUpdatedAt: 1, importedAt: 2, continuedAt: null };
  await f.end("archived-import"); expect(f.service.list().events).toHaveLength(2);
  const id = f.service.list().events[0]!.id;
  f.session.hostId = "foreign"; expect(() => f.service.target(id)).toThrow("이 호스트");
  f.session.hostId = "host"; f.hide(); expect(f.service.list().events).toEqual([]); expect(() => f.service.read(id)).toThrow("이 호스트");
});

// 0.5.5 알림 일괄 정리: 모두 읽음 is one write; an open approval/question is not cleared — it stays until answered.
it("reads every notice at once, keeps open approvals unread, and honours a work scope", async () => {
  const f = fixture(), changed: string[] = [];
  f.bus.subscribe(event => { if (event.type === "attention.changed") changed.push(event.type); });
  await f.end("one"); await f.end("two", "failed");
  await f.publish({ kind: "approval", id: "open", title: "PRIVATE COMMAND", detail: null, reason: null, decision: null, at: 1000 });
  expect(f.service.list().unread).toBe(3);
  expect(f.service.readAll(["another-work"])).toMatchObject({ read: 0, kept: 0, list: { events: [], unread: 0 } });
  expect(f.service.list().unread).toBe(3);
  changed.length = 0;
  const result = f.service.readAll();
  expect(result).toMatchObject({ read: 2, kept: 1, list: { unread: 1 } });
  expect(changed).toHaveLength(1);
  const open = f.service.list().events.find(row => row.kind === "input_needed")!;
  expect(open).toMatchObject({ readAt: null, resolvedAt: null });
  expect(f.items.find(item => item.kind === "approval")).toMatchObject({ decision: null });
  expect(f.service.list().events.filter(row => row.kind !== "input_needed").every(row => row.readAt === 1000)).toBe(true);
  // Idempotent and persisted: a second call writes nothing; a restart keeps the reads.
  changed.length = 0; expect(f.service.readAll()).toMatchObject({ read: 0, kept: 1 }); expect(changed).toHaveLength(0);
  f.service.close();
  const restored = new Notifications(f.store, f.bus, f.hooks); cleanup.push(() => restored.close());
  expect(restored.list().unread).toBe(1);
  // Once answered, the next 모두 읽음 clears it too.
  await f.publish({ kind: "approval", id: "open", title: "PRIVATE COMMAND", detail: null, reason: null, decision: "accept", at: 1000 });
  expect(restored.readAll()).toMatchObject({ read: 1, kept: 0, list: { unread: 0 } });
  f.hide(); expect(restored.readAll()).toMatchObject({ read: 0, kept: 0, list: { events: [] } });
});

it("keeps a snoozed project's questions pending across restart and resumes delivery tomorrow", async () => {
  const deliver = vi.fn(async () => ({ status: "sent" as const }));
  const f = fixture(deliver);
  const { until } = f.service.snoozeTomorrow(f.session.workId);
  f.service.close();
  const restored = new Notifications(f.store, f.bus, f.hooks);
  cleanup.push(() => restored.close());
  await f.publish({ kind: "approval", id: "pending", title: "질문", detail: null, reason: null, decision: null, at: 1000 });
  const question = restored.list().events[0]!;
  expect(question).toMatchObject({ readAt: null, resolvedAt: null, delivery: "suppressed", snoozedUntil: until });
  expect(restored.readAll().kept).toBe(1);
  expect(restored.deliverable(question.id)).toBe(false);
  expect(deliver).not.toHaveBeenCalled();
  f.advance(until - 1000);
  expect(restored.snoozedUntil(f.session.workId)).toBeNull();
  expect(restored.deliverable(question.id)).toBe(true);
  await f.end();
  expect(deliver).toHaveBeenCalledTimes(1);
});
