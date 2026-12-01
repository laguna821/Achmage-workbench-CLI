import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestActor, Session } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { SessionManager } from "../sessions.ts";
import { Store } from "../store.ts";
import { emptyStatus, type ProviderAdapter } from "../providers/types.ts";
import { CHAIN_REPEAT_LINE, REPEAT_ALLOWED, REPEAT_LINE, REPEAT_WINDOW_MS, normalised, repeats, type Earlier } from "./limit-rules.ts";

// 0.5.7 F1 — the repeat guard at the conversation's door (sessions.ts `repeatRefusal`): a rule on the request text, no
// model. The window as a generated table; the door over a real session manager.

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

describe("the window (generated)", () => {
  const now = 10_000_000;
  const rows: { name: string; earlier: Earlier[]; text: string; count: number }[] = [];
  for (const ages of [[], [1], [1, 2], [1, 2, 3], [1, 2, 3, 4]]) for (const old of [false, true]) for (const person of [false, true]) for (const spelling of ["같은 질문", "  같은   질문 ", "같은 질문입니다"]) {
    const earlier = ages.map((minutes) => ({ text: spelling, at: now - (old ? REPEAT_WINDOW_MS + minutes * 60_000 : minutes * 60_000), person }));
    rows.push({ name: `${ages.length} earlier · ${old ? "older than the window" : "inside it"} · ${person ? "a person's" : "not a person's"} · 「${spelling}」`,
      earlier, text: "같은 질문", count: old || person || normalised(spelling) !== normalised("같은 질문") ? 0 : ages.length });
  }
  it.each(rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    expect(repeats(row.earlier, row.text, now)).toBe(row.count);
    expect(repeats(row.earlier, row.text, now) >= REPEAT_ALLOWED).toBe(row.count >= REPEAT_ALLOWED);
  });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "wb-repeat-")), store = new Store(join(dir, "state.sqlite")), bus = new EventBus();
  const manager = new SessionManager(store, bus, { hostId: "host", hostLabel: "시험", dataDir: dir, managedWorksDir: join(dir, "works") });
  const calls: { session: Session; text: string; id: string }[] = [];
  const adapter: ProviderAdapter = { provider: "codex", init: async () => {}, status: () => ({ ...emptyStatus("codex"), installed: true }), refreshStatus: async () => emptyStatus("codex"), login: async () => ({ url: null, message: "" }),
    send: async (session, _work, text, id) => { calls.push({ session, text, id }); },
    interrupt: async () => {}, answerApproval: async () => false, shutdown: async () => {}, steer: async () => false };
  manager.registerAdapter(adapter);
  cleanups.push(async () => { await manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const work = manager.createWork({ title: "시험", titleSource: "user" } as never);
  const a = manager.createSession(work.id, { provider: "codex", purpose: "가" }, false);
  const b = manager.createSession(work.id, { provider: "codex", purpose: "나" }, false);
  let n = 0;
  const send = (to: Session, text: string, actor: RequestActor | null, extra: Record<string, unknown> = {}) =>
    manager.send(to.id, `r-${(n += 1)}`, text, [], null, null, "queue", { ...(actor ? { automated: true, actor } : {}), ...extra }).then(() => "sent", (error: Error & { code?: string }) => `${error.code}: ${error.message}`);
  return { manager, calls, a, b, send };
}

describe("at the conversation's door", () => {
  it("a hand-over from another conversation: three go, the fourth is refused; the sender is told once", async () => {
    const f = setup();
    const actor: RequestActor = { kind: "relay", fromSessionId: f.b.id };
    for (let i = 0; i < REPEAT_ALLOWED; i += 1) expect(await f.send(f.a, "같은 질문입니다", actor)).toBe("sent");
    expect(await f.send(f.a, "같은  질문입니다", actor)).toBe(`repeat_limit: ${REPEAT_LINE}`);
    expect(await f.send(f.a, "같은 질문입니다", actor)).toBe(`repeat_limit: ${REPEAT_LINE}`);
    const told = f.manager.items(f.b.id).items.filter((item) => item.kind === "notice" && item.id.startsWith("repeat:"));
    expect(told).toHaveLength(1);
    // A different request still goes; the person is never held.
    expect(await f.send(f.a, "다른 질문입니다", actor)).toBe("sent");
    for (let i = 0; i < 5; i += 1) expect(await f.send(f.a, "같은 질문입니다", null)).toBe("sent");
  });

  it("senders with their own rule are not judged here: a schedule (the person set it to repeat), a team step, a mission wake", async () => {
    const f = setup();
    for (const actor of [{ kind: "schedule", scheduleId: "s1" }, { kind: "team", runId: "r", stepId: "s" }, { kind: "expert", expertId: "e", missionId: "m" }] as RequestActor[]) {
      for (let i = 0; i < REPEAT_ALLOWED + 2; i += 1) expect(await f.send(f.a, `예약 문구 ${actor.kind}`, actor)).toBe("sent");
    }
    for (const actor of [{ kind: "hub", workflowId: "w" }, { kind: "api" }, { kind: "expert", expertId: "e" }] as RequestActor[]) {
      for (let i = 0; i < REPEAT_ALLOWED; i += 1) expect(await f.send(f.b, `사건 ${actor.kind}`, actor)).toBe("sent");
      expect(await f.send(f.b, `사건 ${actor.kind}`, actor)).toBe(`repeat_limit: ${REPEAT_LINE}`);
    }
  });

  it("ping-pong inside one chain below depth 4: the same text handed over twice goes, the third is refused", async () => {
    const f = setup();
    const chain = (depth: number) => ({ chain: { rootId: "root-1", depth } });
    expect(await f.send(f.a, "이 일을 넘깁니다", { kind: "relay", fromSessionId: f.b.id }, chain(1))).toBe("sent");
    expect(await f.send(f.b, "이 일을 넘깁니다", { kind: "relay", fromSessionId: f.a.id }, chain(2))).toBe("sent");
    expect(await f.send(f.a, "이 일을 넘깁니다", { kind: "relay", fromSessionId: f.b.id }, chain(3))).toBe(`repeat_limit: ${CHAIN_REPEAT_LINE}`);
    // Another chain is counted on its own.
    expect(await f.send(f.b, "이 일을 넘깁니다", { kind: "relay", fromSessionId: f.a.id }, { chain: { rootId: "root-2", depth: 1 } })).toBe("sent");
  });
});
