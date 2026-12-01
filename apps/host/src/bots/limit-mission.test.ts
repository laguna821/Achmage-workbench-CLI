import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Mission, MissionRun, MissionWake, Schedule, Session, UsageWindow } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { SessionManager } from "../sessions.ts";
import { Store } from "../store.ts";
import { emptyStatus, type ProviderAdapter } from "../providers/types.ts";
import { ExpertService } from "./experts.ts";
import { GrantBroker } from "./grant-broker.ts";
import { BUDGET_WAKE_LINE, FOLDED_LINE, PERSON_TODAY_LINE, QUIET_FIRST_MS } from "./limit-rules.ts";
import { MISSION_MARK } from "./mission-text.ts";
import { MissionService } from "./missions.ts";

// 0.5.7 F1 — standing missions under their limits: the day's number (the grant's budget), one run at a time per expert
// (a second wake folded into ONE pending wake), the engine's 5-hour usage (postponed to its reset), quiet missions (a
// lengthened interval); a person's own wake counts but is never refused or held. Failure injection: the gateway dies
// between "wake decided" and "request sent" → after the restart exactly one request.

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });


/** A gateway on `dir` (a second call on the same dir is a restart). The engine stand-in keeps turns running until `finish`. */
function open(dir: string, clock: { now: number }, usage: { windows: UsageWindow[] }) {
  const store = new Store(join(dir, "state.sqlite")), bus = new EventBus();
  const manager = new SessionManager(store, bus, { hostId: "host", hostLabel: "시험", dataDir: dir, managedWorksDir: join(dir, "works") });
  const calls: { session: Session; text: string; id: string }[] = [];
  const adapter: ProviderAdapter = { provider: "codex", init: async () => {}, status: () => ({ ...emptyStatus("codex"), installed: true, usage: usage.windows }), refreshStatus: async () => emptyStatus("codex"), login: async () => ({ url: null, message: "" }),
    send: async (session, _work, text, id) => { calls.push({ session, text, id }); manager.sink.updateSession(session.id, { status: "running" }); },
    interrupt: async () => {}, answerApproval: async () => false, shutdown: async () => {}, steer: async () => false };
  manager.registerAdapter(adapter);
  const experts = new ExpertService({ manager, store: store.experts, dataDir: dir, bus });
  experts.attach();
  const grants = new GrantBroker({ store: store.grants, view: (id) => manager.grantView(id), fixed: () => ({ roots: [], home: join(dir, "home"), gatewayPorts: [], needles: [] }),
    scrub: (text) => text, notice: (id, item) => manager.sink.upsertItem(id, item), workExists: (id) => manager.view.works.has(id), now: () => clock.now });
  const missions = new MissionService({ manager, store: store.missions, experts, grants, bus, limits: store.limits, usage: (provider) => manager.engineUsage(provider), now: () => clock.now, tickMs: 0 });
  missions.attach();
  let closed = false;
  const close = async () => { if (closed) return; closed = true; missions.close(); await manager.shutdown(); store.close(); };
  cleanups.push(close);
  /** The mission's turn of `id` ends (the engine's turnEnd stamped with its request) and the conversation is idle. */
  const finish = (sessionId: string, id = calls.at(-1)!.id) => {
    manager.sink.upsertItem(sessionId, { kind: "turnEnd", id: `end:${id}`, status: "completed", at: clock.now, durationMs: 1, requestId: id } as never);
    manager.sink.updateSession(sessionId, { status: "idle" });
  };
  return { store, bus, manager, experts, grants, missions, calls, finish, close };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "wb-limits-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { now: new Date(2026, 11, 2, 10, 0).getTime() };
  const usage = { windows: [] as UsageWindow[] };
  const g = open(dir, clock, usage);
  const watched = join(dir, "watched");
  mkdirSync(watched, { recursive: true });
  const expert = g.experts.create({ name: "MFT 연구 전문가", provider: "codex", model: null, effort: null, role: "" }).expert;
  return { dir, clock, usage, g, expert, watched };
}
type Fixture = ReturnType<typeof setup>;

const allWakes = (f: Fixture, extra: Partial<Mission> = {}) => f.g.missions.create(f.expert.id, {
  purpose: "새 논문을 살핀다", wakeOn: ["schedule", "folder", "hub", "asked"], sources: [{ kind: "folder", path: f.watched }], precheck: "none", ...extra,
} as never);

let occurrence = 0;
/** One wake of `wake` kind, as the gateway's callers make it. */
async function wakeBy(f: Fixture, mission: Mission, wake: MissionWake): Promise<void> {
  const g = f.g;
  if (wake === "schedule") {
    const schedule = g.manager.schedules.all().find((entry) => entry.mission?.missionId === mission.id) ?? g.missions.addSchedule(f.expert.id, mission.id, { when: { kind: "every", hours: 1 } });
    const entry = g.manager.schedules.all().find((item) => item.id === (schedule as Schedule).id)!;
    entry.nextAt = Date.now() - 50_000 + (occurrence += 1);
    await g.manager.schedules.tick();
  } else if (wake === "hub") {
    const session = g.manager.view.sessions.get(mission.sessionId!)!;
    const woke = g.manager.missions!.hubWake({ commandId: `hub.${(occurrence += 1)}`, hostId: session.hostId, workspaceId: session.workspaceId!, sessionId: session.id, text: "사건 자료", mode: "queue" }, "wf-1");
    if (woke && "command" in woke) await g.manager.tasks.submit(woke.command, undefined, undefined, woke.actor);
  } else if (wake === "folder") {
    await g.missions.folderWake(mission.id, [join(f.watched, `새 논문 ${(occurrence += 1)}.pdf`)]);
  } else {
    await g.missions.runNow(f.expert.id, mission.id).catch(() => undefined);
  }
}

const missionRequests = (f: Fixture) => f.g.calls.filter((call) => call.text.includes(MISSION_MARK));
const runsOf = (f: Fixture, mission: Mission): MissionRun[] => f.g.store.missions.runs(mission.id, 500);
const sentRow = (f: Fixture, mission: Mission, at: number, extra: Partial<MissionRun> = {}): MissionRun => {
  const run: MissionRun = { id: `seed-${Math.random()}`, missionId: mission.id, expertId: mission.expertId, wake: "schedule", status: "sent", why: null, changes: [], scheduleId: null, requestId: null, sessionId: null, at, ...extra };
  f.g.store.missions.addRun(run);
  return run;
};

type State = "under" | "at_limit" | "busy" | "usage_full" | "quiet";
const STATES: State[] = ["under", "at_limit", "busy", "usage_full", "quiet"];
const WAKES: MissionWake[] = ["schedule", "folder", "hub", "asked"];

/** What a wake of `wake` in `state` does: sent / kept (pending) / refused, and the line it leaves. */
function expected(state: State, wake: MissionWake): { outcome: "sent" | "kept" | "refused"; line: RegExp | null; kind?: string } {
  const person = wake === "asked";
  switch (state) {
    case "under": return { outcome: "sent", line: null };
    case "at_limit": return person ? { outcome: "sent", line: new RegExp(PERSON_TODAY_LINE(25)) } : { outcome: "refused", line: new RegExp(BUDGET_WAKE_LINE(24).replace(/[()]/g, "\\$&")), kind: "budget" };
    case "busy": return person ? { outcome: "sent", line: null } : { outcome: "kept", line: new RegExp(FOLDED_LINE), kind: "busy" };
    case "usage_full": return person ? { outcome: "sent", line: null } : { outcome: "kept", line: /사용 한도가 거의 찼습니다\(5시간 사용량 95%\)\. 12시 30분에 풀립니다/, kind: "usage" };
    case "quiet": return person ? { outcome: "sent", line: null } : { outcome: "kept", line: /새로 알릴 것이 없는 살펴보기가 3번 .*1시간으로 늘렸습니다/, kind: "quiet" };
  }
}

async function arrange(f: Fixture, mission: Mission, state: State) {
  const now = f.clock.now;
  if (state === "at_limit") for (let i = 0; i < 24; i += 1) sentRow(f, mission, now - 60_000 - i);
  if (state === "busy") {
    // Another mission of the same expert is running (its turn has not ended).
    const other = f.g.missions.create(f.expert.id, { purpose: "다른 임무", wakeOn: ["asked"], precheck: "none" } as never);
    await f.g.missions.runNow(f.expert.id, other.id);
  }
  if (state === "usage_full") f.usage.windows = [{ label: "5시간", usedPercent: 95, resetsAt: new Date(2026, 11, 2, 12, 30).getTime() }];
  if (state === "quiet") for (const minutes of [50, 30, 10]) sentRow(f, mission, now - minutes * 60_000, { nothingNew: true });
}

describe("wake sources × limit states (generated)", () => {
  for (const state of STATES) for (const wake of WAKES) {
    const want = expected(state, wake);
    it(`${state} × ${wake} → ${want.outcome}`, async () => {
      const f = setup();
      const mission = allWakes(f);
      await arrange(f, mission, state);
      const before = missionRequests(f).length;
      await wakeBy(f, mission, wake);
      const after = missionRequests(f).length - before;
      const newest = runsOf(f, mission)[0]!;
      const kept = f.g.store.limits.pending(mission.id);
      if (want.outcome === "sent") {
        expect(after).toBe(1);
        expect(newest).toMatchObject({ status: "sent", wake });
        if (want.line) expect(newest.why).toMatch(want.line);
        expect(kept).toBeNull();
      } else {
        expect(after).toBe(0);
        expect(newest).toMatchObject({ status: want.outcome === "kept" ? "skipped" : "refused", wake, limit: { kind: want.kind } });
        expect(newest.why).toMatch(want.line!);
        if (want.outcome === "kept") expect(kept).toMatchObject({ kind: want.kind, wake, folded: 0, sending: false });
        else expect(kept).toBeNull();
        const limits = f.g.missions.view(f.expert.id, mission.id).limits!;
        if (want.outcome === "refused") expect(limits.lastRefusal).toMatchObject({ why: newest.why, kind: "budget" });
        else expect(limits.pending).toMatchObject({ kind: want.kind, why: newest.why, wake });
      }
    });
  }
});

describe("one pending wake, sent once", () => {
  it("wakes while the expert's run goes are folded into ONE pending wake (no queue); it goes once when the run ends", async () => {
    const f = setup();
    const mission = allWakes(f);
    await wakeBy(f, mission, "schedule");
    expect(missionRequests(f)).toHaveLength(1);
    const first = missionRequests(f)[0]!;
    for (const wake of ["schedule", "folder", "hub", "folder", "schedule"] as MissionWake[]) await wakeBy(f, mission, wake);
    expect(missionRequests(f)).toHaveLength(1);
    const kept = f.g.store.limits.pending(mission.id)!;
    expect(kept).toMatchObject({ kind: "busy", folded: 4 });
    expect(kept.files).toHaveLength(2);
    // ONE row says it was kept (updated, not repeated).
    expect(runsOf(f, mission).filter((run) => run.limit?.kind === "busy")).toHaveLength(1);
    expect(runsOf(f, mission).find((run) => run.limit?.kind === "busy")!.limit!.folded).toBe(4);
    await f.g.missions.firePending();
    expect(missionRequests(f)).toHaveLength(1);
    f.g.finish(first.session.id, first.id);
    await f.g.missions.firePending();
    expect(missionRequests(f)).toHaveLength(2);
    const second = missionRequests(f)[1]!;
    expect(second.id).toBe(kept.requestId);
    expect(second.text).toContain("새로 들어온 파일");
    expect(f.g.store.limits.pending(mission.id)).toBeNull();
    expect(runsOf(f, mission)[0]).toMatchObject({ status: "sent", requestId: kept.requestId, why: expect.stringContaining("4번 더 모아 한 번으로") });
    f.g.finish(second.session.id, second.id);
    await f.g.missions.firePending();
    expect(missionRequests(f)).toHaveLength(2);
  });

  it("usage: postponed to the reset time; before it nothing goes, after it once", async () => {
    const f = setup();
    const mission = allWakes(f);
    const reset = f.clock.now + 90 * 60_000;
    f.usage.windows = [{ label: "5시간", usedPercent: 92, resetsAt: reset }];
    await wakeBy(f, mission, "schedule");
    await wakeBy(f, mission, "schedule");
    expect(missionRequests(f)).toHaveLength(0);
    expect(f.g.store.limits.pending(mission.id)).toMatchObject({ kind: "usage", until: reset, folded: 1 });
    f.clock.now = reset - 1;
    await f.g.missions.firePending();
    expect(missionRequests(f)).toHaveLength(0);
    f.clock.now = reset + 1;
    f.usage.windows = [{ label: "5시간", usedPercent: 3, resetsAt: reset + 5 * 3_600_000 }];
    await f.g.missions.firePending();
    await f.g.missions.firePending();
    expect(missionRequests(f)).toHaveLength(1);
  });

  it("usage per engine: a full engine of another provider does not hold this mission; unknown reset → looked at again in 30 minutes", async () => {
    const f = setup();
    const mission = allWakes(f);
    f.usage.windows = [{ label: "주간", usedPercent: 99, resetsAt: null }];
    await wakeBy(f, mission, "schedule");
    expect(missionRequests(f)).toHaveLength(1);
    f.g.finish(missionRequests(f)[0]!.session.id);
    f.usage.windows = [{ label: "5시간", usedPercent: 90, resetsAt: null }];
    await wakeBy(f, mission, "schedule");
    expect(f.g.store.limits.pending(mission.id)).toMatchObject({ kind: "usage", until: f.clock.now + 30 * 60_000 });
  });

  it("quiet: three runs in a row that said nothing new, under an hour apart → the next automatic wake waits an hour after the last; it doubles; a new finding resets it", async () => {
    const f = setup();
    const mission = allWakes(f);
    const now = f.clock.now;
    for (const minutes of [50, 30, 10]) sentRow(f, mission, now - minutes * 60_000, { nothingNew: true });
    expect(f.g.missions.view(f.expert.id, mission.id).limits!.quiet).toMatchObject({ gapMs: QUIET_FIRST_MS, runs: 3 });
    await wakeBy(f, mission, "schedule");
    expect(f.g.store.limits.pending(mission.id)).toMatchObject({ kind: "quiet", until: now - 10 * 60_000 + QUIET_FIRST_MS });
    sentRow(f, mission, now - 5 * 60_000, { nothingNew: true });
    expect(f.g.missions.view(f.expert.id, mission.id).limits!.quiet).toMatchObject({ gapMs: 2 * QUIET_FIRST_MS, runs: 4 });
    sentRow(f, mission, now - 60_000, { nothingNew: false, casesFiled: 1 });
    expect(f.g.missions.view(f.expert.id, mission.id).limits!.quiet).toBeNull();
  });

  it("the day's number: refused with the line; the broker is told the use (clamped to the budget when a person went past it)", async () => {
    const f = setup();
    const mission = allWakes(f);
    for (let i = 0; i < 23; i += 1) sentRow(f, mission, f.clock.now - 60_000);
    await wakeBy(f, mission, "schedule");
    expect(missionRequests(f)).toHaveLength(1);
    const grant = f.g.grants.list().find((entry) => "missionId" in entry.subject && entry.subject.missionId === mission.id)!;
    expect(f.g.store.grants.usage(grant.id)).toMatchObject({ runsToday: 24, concurrent: 1 });
    f.g.finish(missionRequests(f)[0]!.session.id);
    await wakeBy(f, mission, "hub");
    expect(runsOf(f, mission)[0]).toMatchObject({ status: "refused", why: "오늘 한도를 다 써서 깨우지 않았습니다 (24번).", limit: { kind: "budget" } });
    await wakeBy(f, mission, "asked");
    expect(runsOf(f, mission)[0]).toMatchObject({ status: "sent", why: "오늘 25번째 입니다.", today: 25 });
    expect(f.g.store.grants.usage(grant.id)!.runsToday).toBe(24);
    // The next day counts again.
    f.clock.now += 24 * 3_600_000;
    f.g.finish(missionRequests(f).at(-1)!.session.id);
    await wakeBy(f, mission, "schedule");
    expect(runsOf(f, mission)[0]).toMatchObject({ status: "sent", today: 1 });
  });
});

describe("a folder's files as ONE wake", () => {
  it("30 files at once → one request naming 20 and the count of the rest; a mission that does not wake on folders is not woken", async () => {
    const f = setup();
    const mission = allWakes(f);
    const files = Array.from({ length: 30 }, (_, i) => join(f.watched, `논문 ${String(i).padStart(2, "0")}.pdf`));
    expect(await f.g.missions.folderWake(mission.id, files)).toBe("sent");
    expect(missionRequests(f)).toHaveLength(1);
    const text = missionRequests(f)[0]!.text;
    expect(text.match(/새로 들어온 파일/g)).toHaveLength(20);
    expect(text).toContain("그 밖에 10개 더");
    expect(runsOf(f, mission)[0]).toMatchObject({ status: "sent", wake: "folder" });
    expect(runsOf(f, mission)[0]!.files).toHaveLength(20);
    const other = f.g.missions.create(f.expert.id, { purpose: "예약만", wakeOn: ["schedule"], precheck: "none" } as never);
    expect(await f.g.missions.folderWake(other.id, files)).toBe("refused");
    expect(f.g.missions.watched().map((entry) => entry.missionId)).toEqual([mission.id]);
  });
});

describe("failure injection: the gateway dies between 'wake decided' and 'request sent' (AC-08 style)", () => {
  it("decided and marked sending, nothing submitted → after the restart exactly one request", async () => {
    const f = setup();
    const mission = allWakes(f);
    f.usage.windows = [{ label: "5시간", usedPercent: 95, resetsAt: f.clock.now + 60_000 }];
    await wakeBy(f, mission, "schedule");
    const kept = f.g.store.limits.pending(mission.id)!;
    // The kill: the wake was decided (sending written) and the process ended before the submit.
    f.g.store.limits.putPending({ ...kept, sending: true });
    await f.g.close();
    f.clock.now += 120_000;
    f.usage.windows = [];
    f.g = open(f.dir, f.clock, f.usage);
    await f.g.missions.firePending();
    await f.g.missions.firePending();
    expect(missionRequests(f)).toHaveLength(1);
    expect(missionRequests(f)[0]!.id).toBe(kept.requestId);
    expect(f.g.store.limits.pending(mission.id)).toBeNull();
    // A third restart sends nothing more.
    await f.g.close();
    f.g = open(f.dir, f.clock, f.usage);
    await f.g.missions.firePending();
    expect(missionRequests(f)).toHaveLength(0);
  });

  it("submitted, then killed before the pending row was cleared → after the restart nothing is sent again; the run row says so", async () => {
    const f = setup();
    const mission = allWakes(f);
    f.usage.windows = [{ label: "5시간", usedPercent: 95, resetsAt: f.clock.now + 60_000 }];
    await wakeBy(f, mission, "schedule");
    const kept = f.g.store.limits.pending(mission.id)!;
    f.g.store.limits.putPending({ ...kept, sending: true });
    const session = f.g.manager.view.sessions.get(mission.sessionId!)!;
    await f.g.manager.tasks.submit({ commandId: kept.requestId, hostId: session.hostId, workspaceId: session.workspaceId!, sessionId: session.id, text: "상시 임무 요청", mode: "queue" }, undefined, undefined, { kind: "expert", expertId: f.expert.id, missionId: mission.id });
    await f.g.close();
    f.g = open(f.dir, f.clock, f.usage);
    await f.g.missions.firePending();
    expect(f.g.calls).toHaveLength(0);
    expect(f.g.store.limits.pending(mission.id)).toBeNull();
    expect(runsOf(f, mission)[0]).toMatchObject({ status: "sent", requestId: kept.requestId, why: expect.stringContaining("다시 보내지 않음") });
  });
});
