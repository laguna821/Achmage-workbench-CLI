import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACTOR_CHAIN_LIMIT, type ApprovalDecision, type ProviderStatus, type Session, type TranscriptItem, type Work } from "@workbench/contracts";
import { EventBus } from "./bus.ts";
import { Kordoc } from "./kordoc.ts";
import { CHAIN_LIMIT_LINE, GEMINI_PERSON_ONLY } from "./provider-policy.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";
import { emptyStatus, type AdapterSink, type ProviderAdapter } from "./providers/types.ts";
import { tempDir } from "./test-temp.ts";

// 0.5.7 unit A1: every request carries who sent it (gateway-written), Gemini takes schedules, automation and
// hand-overs while its switch is on (default) and refuses them with 0.5.6's line while it is off, chains stop at
// ACTOR_CHAIN_LIMIT, and the Markdown export never calls a request a person did not type "나" (AC-20).

class Scripted implements ProviderAdapter {
  readonly provider: "claude" | "codex" | "gemini";
  sent: { text: string; role?: unknown }[] = [];
  /** Gemini's switch "예약 · 자동 실행 · 다른 대화가 넘기는 일에도 쓰기" (on = takes them). */
  unattended = true;
  private readonly sink: () => AdapterSink;
  constructor(provider: "claude" | "codex" | "gemini", sink: () => AdapterSink) { this.provider = provider; this.sink = sink; }
  personOnly() { return this.provider === "gemini" && !this.unattended; }
  async init() {}
  status(): ProviderStatus { return { ...emptyStatus(this.provider), installed: true, loggedIn: true }; }
  async refreshStatus() { return this.status(); }
  async login() { return { url: null, message: "" }; }
  async send(session: Session & { role?: unknown }, _work: Work, text: string, turnKey: string) {
    this.sent.push({ text, role: session.role });
    this.sink().upsertItem(session.id, { kind: "assistant", id: `a:${turnKey}`, text: `답: ${text.slice(-20)}`, streaming: false, at: Date.now() });
    this.sink().upsertItem(session.id, { kind: "turnEnd", id: `end:${turnKey}`, status: "completed", durationMs: 1, at: Date.now() });
    this.sink().updateSession(session.id, { status: "idle" });
  }
  async interrupt() {}
  async answerApproval(_session: Session, _itemId: string, _decision: ApprovalDecision) { return false; }
  async shutdown() {}
}

function setup() {
  const dir = tempDir("wb-actors-057-");
  const store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), kordoc: new Kordoc() });
  const adapters = { claude: new Scripted("claude", () => manager.sink), codex: new Scripted("codex", () => manager.sink), gemini: new Scripted("gemini", () => manager.sink) };
  for (const adapter of Object.values(adapters)) manager.registerAdapter(adapter);
  const work = manager.createWork({ title: "강의", cwd: join(dir, "project") });
  const gemini = manager.createSession(work.id, { provider: "gemini", purpose: "제미나이 대화" });
  const claude = manager.createSession(work.id, { provider: "claude", purpose: "클로드 대화" });
  return { manager, store, adapters, work, gemini, claude };
}
const users = (manager: SessionManager, id: string) => manager.items(id).items.filter((item): item is Extract<TranscriptItem, { kind: "user" }> => item.kind === "user");
const until = async (check: () => boolean, ms = 5_000) => { const end = Date.now() + ms; while (Date.now() < end && !check()) await new Promise((done) => setTimeout(done, 10)); return check(); };
const submit = (manager: SessionManager, session: Session, commandId: string, text: string) =>
  manager.tasks.submit({ commandId, hostId: session.hostId, workspaceId: session.workspaceId!, sessionId: session.id, text });

describe("Gemini with its switch on (the 0.5.7 default)", () => {
  it("takes a schedule; the request is marked as the schedule's", async () => {
    const { manager, adapters, gemini } = setup();
    const schedule = manager.schedules.create({ sessionId: gemini.id, text: "매일 정리", when: { kind: "once", at: Date.now() + 30 } });
    await new Promise((done) => setTimeout(done, 60));
    await manager.schedules.tick();
    expect(await until(() => adapters.gemini.sent.length === 1)).toBe(true);
    const user = users(manager, gemini.id).at(-1)!;
    expect(user).toMatchObject({ scheduled: true, actor: { kind: "schedule", scheduleId: schedule.id } });
  });

  it("takes the automation API (actor api, recorded on the request too) and a hub event (actor hub)", async () => {
    const { manager, store, adapters, gemini } = setup();
    expect((await submit(manager, gemini, "c1", "자동 요청")).status).toBe("completed");
    expect(adapters.gemini.sent.map((entry) => entry.text)).toEqual(["자동 요청"]);
    expect(users(manager, gemini.id).at(-1)).toMatchObject({ actor: { kind: "api" } });
    expect(store.requestSender("c1")).toEqual({ actor: { kind: "api" } });
    await manager.tasks.submit({ commandId: "h1", hostId: gemini.hostId, workspaceId: gemini.workspaceId!, sessionId: gemini.id, text: "사건" }, undefined, undefined, { kind: "hub", workflowId: "wf-1" });
    expect(users(manager, gemini.id).at(-1)).toMatchObject({ actor: { kind: "hub", workflowId: "wf-1" } });
  });

  it("takes a 세션 잇기 hand-over: the goal and the hops carry a relay actor and one chain", async () => {
    const { manager, adapters, gemini, claude } = setup();
    const link = await manager.links.start({ requestId: "link-1", participants: [claude.id, gemini.id], goal: "서로 검토해 줘", maxRounds: 1, maxMinutes: 10 });
    expect(await until(() => adapters.gemini.sent.length === 1)).toBe(true);
    const opening = users(manager, claude.id)[0]!;
    expect(opening).toMatchObject({ actor: { kind: "relay", fromSessionId: link.id }, chain: { rootId: link.id, depth: 1 } });
    expect(users(manager, gemini.id)[0]).toMatchObject({ actor: { kind: "relay", fromSessionId: claude.id }, chain: { rootId: link.id, depth: 1 } });
  });

  it("a request that waited in the queue keeps its sender on the user item", async () => {
    const { manager, adapters, gemini } = setup();
    manager.sink.updateSession(gemini.id, { status: "running" });
    await manager.tasks.submit({ commandId: "q1", hostId: gemini.hostId, workspaceId: gemini.workspaceId!, sessionId: gemini.id, text: "기다린 요청", mode: "queue" });
    expect(manager.view.sessions.get(gemini.id)!.queued[0]).toMatchObject({ actor: { kind: "api" }, automated: true });
    manager.sink.updateSession(gemini.id, { status: "idle" });
    expect(await until(() => adapters.gemini.sent.length === 1)).toBe(true);
    expect(users(manager, gemini.id).at(-1)).toMatchObject({ text: "기다린 요청", actor: { kind: "api" } });
  });

  it("a role chosen for a Gemini request goes to the adapter, not into the text; Claude keeps it in the text", async () => {
    const { manager, adapters, gemini, claude } = setup();
    const profile = manager.profiles.save({ name: "검토", provider: "gemini", model: null, effort: null, access: null, instructions: "근거를 확인합니다." });
    await manager.send(gemini.id, "r1", "안녕", [], null, null, "auto", { profileId: profile.id, draft: true });
    expect(adapters.gemini.sent.at(-1)).toEqual({ text: "안녕", role: { name: "검토", instructions: "근거를 확인합니다." } });
    const any = manager.profiles.save({ name: "아무 엔진", provider: null, model: null, effort: null, access: null, instructions: "짧게." });
    await manager.send(claude.id, "r2", "안녕", [], null, null, "auto", { profileId: any.id, draft: true });
    expect(adapters.claude.sent.at(-1)!.text).toContain("이 요청에 선택한 역할: 아무 엔진\n짧게.");
    expect(adapters.claude.sent.at(-1)!.role).toBeUndefined();
  });
});

describe("Gemini with its switch off: exactly 0.5.6's refusals", () => {
  const off = () => { const kit = setup(); kit.adapters.gemini.unattended = false; return kit; };
  it("a schedule, the automation API and a 세션 잇기 are refused with the line", async () => {
    const { manager, adapters, gemini, claude } = off();
    expect(() => manager.schedules.create({ sessionId: gemini.id, text: "매일", when: { kind: "daily", time: "09:00" } })).toThrow(GEMINI_PERSON_ONLY);
    await expect(submit(manager, gemini, "c1", "자동")).rejects.toThrow(GEMINI_PERSON_ONLY);
    await manager.links.start({ requestId: "link-off", participants: [gemini.id, claude.id], goal: "검토", maxRounds: 1, maxMinutes: 10 });
    expect(manager.links.get("link-off")).toMatchObject({ state: "paused", reason: "cut" });
    expect(adapters.gemini.sent).toEqual([]);
  });
  it("a person's request and a 보내기 the person posted at the PC still go (as in 0.5.6)", async () => {
    const { manager, adapters, gemini, claude } = off();
    await manager.send(gemini.id, "p1", "직접", [], null, null, "auto", { draft: true });
    await manager.handoff({ requestId: "hand-1", sourceSessionId: claude.id, targetSessionId: gemini.id, text: "이것도 봐 줘", draft: true });
    expect(adapters.gemini.sent.map((entry) => entry.text).join("\n")).toContain("이것도 봐 줘");
    expect(users(manager, gemini.id).at(-1)).toMatchObject({ actor: { kind: "relay", fromSessionId: claude.id }, chain: { rootId: "hand-1", depth: 1 } });
  });
  it("Claude and Codex are not affected", async () => {
    const { manager, adapters, claude } = off();
    expect((await submit(manager, claude, "c2", "자동")).status).toBe("completed");
    expect(adapters.claude.sent).toHaveLength(1);
  });
});

describe("chains (AC-11)", () => {
  it(`depth ${ACTOR_CHAIN_LIMIT} passes, the fifth hand-over is refused with the line`, async () => {
    const { manager, adapters, claude } = setup();
    await manager.send(claude.id, "d4", "넷째", [], null, null, "auto", { actor: { kind: "relay", fromSessionId: "x" }, chain: { rootId: "root", depth: ACTOR_CHAIN_LIMIT } });
    expect(adapters.claude.sent).toHaveLength(1);
    await expect(manager.send(claude.id, "d5", "다섯째", [], null, null, "auto", { actor: { kind: "relay", fromSessionId: "x" }, chain: { rootId: "root", depth: ACTOR_CHAIN_LIMIT + 1 } })).rejects.toThrow(CHAIN_LIMIT_LINE);
    expect(adapters.claude.sent).toHaveLength(1);
  });
  it("a link started from a deep chain pauses, and its participant's conversation says why", async () => {
    const { manager, adapters, gemini, claude } = setup();
    // One below the limit: its messages are at the limit, and go.
    await manager.links.start({ requestId: "deep-ok", participants: [claude.id, gemini.id], goal: "검토", maxRounds: 1, maxMinutes: 10 }, { chain: { rootId: "r", depth: ACTOR_CHAIN_LIMIT - 1 } });
    expect(await until(() => adapters.gemini.sent.length === 1)).toBe(true);
    expect(users(manager, gemini.id)[0]!.chain).toEqual({ rootId: "r", depth: ACTOR_CHAIN_LIMIT });
    const fresh = setup();
    await fresh.manager.links.start({ requestId: "deep-no", participants: [fresh.claude.id, fresh.gemini.id], goal: "검토", maxRounds: 1, maxMinutes: 10 }, { chain: { rootId: "r", depth: ACTOR_CHAIN_LIMIT } });
    expect(fresh.manager.links.get("deep-no")).toMatchObject({ state: "paused", reason: "cut" });
    expect(fresh.adapters.claude.sent).toEqual([]);
    expect(fresh.manager.items(fresh.claude.id).items.some((item) => item.kind === "notice" && item.text === CHAIN_LIMIT_LINE)).toBe(true);
  });
});

describe("the Markdown export names the sender (AC-20)", () => {
  it("a scheduled request and an automation request are not '나'; a person's is", async () => {
    const { manager, gemini } = setup();
    await manager.send(gemini.id, "me-1", "내가 쓴 요청", [], null, null, "auto", { draft: true });
    await manager.tasks.submit({ commandId: "s-1", hostId: gemini.hostId, workspaceId: gemini.workspaceId!, sessionId: gemini.id, text: "예약 요청" }, "schedule", undefined, { kind: "schedule", scheduleId: "sch-1" });
    await submit(manager, gemini, "a-1", "자동 요청");
    await manager.send(gemini.id, "r-1", "넘어온 요청", [], null, null, "auto", { actor: { kind: "relay", fromSessionId: "x" }, chain: { rootId: "r-1", depth: 1 }, actorName: "「휴대폰 · 12/1」" });
    const markdown = manager.exportMarkdown(gemini.id, { target: "text" }).markdown!;
    const sender = (text: string) => markdown.split(`. ${text}`)[1]!.split("\n").find((line) => line.startsWith("**"))!;
    expect(sender("내가 쓴 요청")).toMatch(/^\*\*나\*\*/);
    expect(sender("예약 요청")).toMatch(/^\*\*예약\*\*/);
    expect(sender("자동 요청")).toMatch(/^\*\*자동 실행\*\*/);
    expect(sender("넘어온 요청")).toMatch(/^\*\*「휴대폰 · 12\/1」\*\*/);
  });
});
