import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Session, TranscriptItem } from "@workbench/contracts";
import { AskService } from "./ask-service.ts";
import { GrantBroker } from "./grant-broker.ts";
import { LedgerService } from "./ledger-service.ts";
import { AT, cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";
import { readInside } from "./ask-wire.ts";

// 0.5.8 54b over a real gateway's run records (bots/run-kit.ts): an ask is opened about a run, its requests receive the
// instructions and the run's record as material, its answers are read by rule, a note is kept — and the run, its journal,
// its ledger, the waiting list and the card decisions are byte-identical before and after (HC: asking is a passage).
// The clock is the rig's injected one.

const MIN = 60_000;
const kits: { t: RunRig; ledger: LedgerService }[] = [];
afterEach(async () => { for (const { t, ledger } of kits.splice(0)) { ledger.close(); t.runs.close(); } await cleanProvisionRigs(); });

function setup(options: { vault?: boolean } = {}) {
  const dir = newDir();
  const t = runRig(dir, { clock: { now: AT + 10 * MIN } });
  const grants = new GrantBroker({ store: t.store.grants, view: (id) => t.manager.grantView(id), fixed: () => ({ roots: [], home: join(dir, "home"), gatewayPorts: [], needles: [] }),
    scrub: (text) => text, notice: (id, item) => t.manager.sink.upsertItem(id, item), workExists: (id) => t.manager.view.works.has(id), now: () => t.clock.now });
  t.manager.grantGate = (sessionId) => grants.governed(sessionId);
  const ledger = new LedgerService({
    store: t.store.ledger, bots: t.store.bots, cards: t.store.cards, grants: t.store.grants, team: (id) => t.store.bots.provisions.team(id), works: () => t.manager.view.works,
    notes: { read: (work) => t.projects.note(work, true), write: (workId, summary, span, revision) => t.projects.writePlanSpan(workId, summary, span, revision) },
    publish: (event) => t.bus.publish(event), subscribe: (listener) => t.bus.subscribe(listener), now: () => t.clock.now, retryMs: 20,
  });
  kits.push({ t, ledger });
  const vault = options.vault ? join(dir, "fixture-vault") : null;
  if (vault) mkdirSync(join(vault, "01. Inbox"), { recursive: true });
  const asks = new AskService({
    store: t.store.ask,
    runs: { run: (id) => t.runs.run(id), entries: (workId) => t.runs.entries(workId), reasons: (runId) => t.runs.reasons(runId) },
    proposal: (id) => t.store.bots.get(id), ledger: (runId) => ledger.runLedger(runId), results: () => null, cases: () => null,
    experts: { get: () => null, role: () => null, folder: () => dir, provider: () => "claude", missions: () => [], threads: () => [] },
    works: () => t.manager.view.works, sessions: () => t.manager.view.sessions, items: (id) => t.manager.items(id).items,
    createSession: (workId, request, activate) => t.manager.createSession(workId, request, activate), markAsk: (sessionId, askId) => t.manager.markAsk(sessionId, askId),
    bindGrant: (sessionId, subject, workId) => { const id = grants.readOnlyGrant(workId, subject); grants.bindSession(sessionId, id); return grants.governed(sessionId); },
    unattended: (requestId) => grants.markUnattended(requestId), defaultProvider: () => "claude",
    readProjectFile: (workId, path) => { const root = t.manager.view.works.get(workId)?.cwd; return root ? readInside(root, path) : null; },
    vaultRoot: () => vault, dataDir: join(dir, "data"), publish: (event) => t.bus.publish(event), scrub: (text) => text.replaceAll("sk-SECRET", "[숨김]"), now: () => t.clock.now, dayOf: (at) => new Date(at).toISOString().slice(0, 10),
  });
  t.manager.asks = { settings: (session, base) => asks.settingsFor(session, base), admit: (session, requestId) => asks.admit(session, requestId) };
  return { t, grants, ledger, asks, vault };
}

/** A run with a member's question answered on a card, a hand-over document, a correction — then ended. */
async function aRun(t: RunRig) {
  const { run, member, cwd } = await startedRun(t);
  mkdirSync(join(cwd, "인계"), { recursive: true });
  writeFileSync(join(cwd, "인계/1-자료 점검.md"), "# 인계\n\n## 근거\n- 아직 모름: 시료 수\n");
  const worker = member("자료 점검"), reviewer = member("검토");
  await t.runs.ask(worker, { question: "마감은 언제로 할까요?", choices: [] });
  await t.end(worker, t.sent.at(-1)!.commandId);
  t.clock.now += 3 * MIN;
  await t.runs.answer(run.id, t.runs.run(run.id).steps[0]!.id, { answer: "12월 20일" }, "telegram");
  await t.settle();
  await t.runs.done(worker, { summary: "대조했습니다 sk-SECRET", outputs: [], handover: "인계/1-자료 점검.md" });
  await t.end(worker, t.sent.at(-1)!.commandId);
  await t.runs.verdict(reviewer, { pass: true, note: null, met: [], unmet: [], evidence: [] });
  await t.end(reviewer, t.sent.at(-1)!.commandId);
  return t.runs.run(run.id);
}

/** Everything a person's run, ledger and cards are made of, as bytes. */
const snapshot = (s: ReturnType<typeof setup>, runId: string, workId: string) => JSON.stringify({
  run: s.t.runs.run(runId), journal: s.t.runs.entries(workId), ledger: s.ledger.runLedger(runId), waiting: s.t.runs.waiting(), decisions: s.t.store.cards.recent(1_000),
  sent: s.t.sent.length, note: readFileSync(s.t.projects.note(s.t.manager.view.works.get(workId)!).path, "utf8"),
});

describe("이 일에 대해 묻기 about a run", () => {
  it("opens a conversation kept with the run's project, bound to the ready-made read-only grant, listed on the run", async () => {
    const s = setup();
    const run = await aRun(s.t);
    const ask = s.asks.open({ kind: "run", runId: run.id });
    const session = s.t.manager.view.sessions.get(ask.sessionId)!;
    expect(session.workId).toBe(run.workId);
    expect(session.ask).toEqual({ askId: ask.id });
    expect(session.purpose).toBe(`묻기 · ${run.title}`);
    expect(ask).toMatchObject({ title: run.title, provider: "claude", engineWhy: "default", openedVia: "pc", kept: [] });
    const grant = s.grants.grantOf(ask.sessionId)!;
    expect(grant).toMatchObject({ approvedRevisionHash: "read-only:v1", subject: { teamId: "ask" }, workId: run.workId, tools: ["workbench-peers"], commands: { allow: [] }, files: { write: [], read: "anywhere" } });
    expect(Object.values(grant.effects).every((word) => word === "deny")).toBe(true);
    expect(s.asks.list({ kind: "run", runId: run.id }).asks.map((entry) => entry.id)).toEqual([ask.id]);
    expect(() => s.asks.open({ kind: "run", runId: "nope" })).toThrow("일감을 찾지 못했습니다.");
    expect(() => AskService.aboutOf({ kind: "run", runId: "../x y" })).toThrow();
  });

  it("each request receives the answering instructions and the run's record (framed, scrubbed), after what it had; every request is marked unattended", async () => {
    const s = setup();
    const run = await aRun(s.t);
    const ask = s.asks.open({ kind: "run", runId: run.id });
    const session = s.t.manager.view.sessions.get(ask.sessionId)!;
    const settings = s.t.manager.asks!.settings(session, { instructions: "기존 지침", provider: "claude", model: null, effort: null, access: "auto" } as never);
    expect(settings.instructions.startsWith("기존 지침\n\n[이 일에 대해 묻기 · 답하는 지침 v1]")).toBe(true);
    for (const words of [`「일감 「${run.title}」」`, "「작전지도 1판」", "「인계/1-자료 점검.md", "아직 모름: 시료 수", "「사람의 장부」", "텔레그램에서 정함", "## 업무일지", "대조했습니다 [숨김]"]) expect(settings.instructions).toContain(words);
    expect(settings.instructions).not.toContain("sk-SECRET");
    // Not an ask: untouched.
    const other = s.t.manager.createSession(run.workId, { provider: "claude" }, false);
    expect(s.asks.settingsFor(other, { instructions: "x" } as never)).toEqual({ instructions: "x" });
    s.asks.admit(session, "req-1");
    s.asks.admit(other, "req-2");
    expect(s.t.store.grants.unattended("req-1")).toBe(true);
    expect(s.t.store.grants.unattended("req-2")).toBe(false);
  });

  it("HC (a passage): opening, asking, answering, reading and keeping leave the run, its journal, its ledger, the waiting list, the card decisions and the project note byte-identical", async () => {
    const s = setup({ vault: true });
    const run = await aRun(s.t);
    await s.t.settle();
    const before = snapshot(s, run.id, run.workId);
    const ask = s.asks.open({ kind: "run", runId: run.id });
    const session: Session = s.t.manager.view.sessions.get(ask.sessionId)!;
    s.t.manager.asks!.settings(session, { instructions: "" } as never);
    s.asks.admit(session, "ask-q1");
    const answerText = `왜 마감이 12월 20일인가요?`;
    s.t.manager.sink.upsertItem(ask.sessionId, { kind: "user", id: "user:ask-q1", text: answerText, at: s.t.clock.now, actor: { kind: "person" } } as TranscriptItem);
    const entry = s.t.runs.entries(run.workId).find((item) => item.decision?.includes("텔레그램에서 정함"))!;
    const named = s.asks.material(ask).places.find((place) => place.kind === "journal" && place.preview.includes("텔레그램에서 정함"))!.label;
    s.t.manager.sink.upsertItem(ask.sessionId, { kind: "assistant", id: "reply:1", text: `사람이 텔레그램에서 12월 20일로 답했습니다.\n기록: 「${named}」에 답이 있습니다.\n기록에 없음: 왜 그날인지는 기록에 없습니다 「업무일지 01-01 00:00 · 9단계」.`, streaming: false, at: s.t.clock.now } as TranscriptItem);
    const view = s.asks.view(ask.id);
    expect(view.answers).toHaveLength(1);
    expect(view.answers[0]!.question).toBe(answerText);
    expect(view.answers[0]!.segments.map((segment) => segment.kind)).toEqual(["record", "absent"]);
    expect(view.answers[0]!.segments[0]!.cited[0]).toMatchObject({ found: true, place: { kind: "journal", open: { kind: "run", runId: run.id, stepId: entry.stepId } } });
    expect(view.answers[0]!.notFound).toEqual(["업무일지 01-01 00:00 · 9단계"]);
    const kept = s.asks.keep(ask.id);
    expect(kept.where).toBe("vault");
    expect(snapshot(s, run.id, run.workId)).toBe(before);
    // The note: the person's question verbatim in 「내 말」, the answer apart and marked as the AI's.
    const note = readFileSync(kept.path, "utf8");
    const mine = note.slice(note.indexOf("## 내 말\n"), note.indexOf("## 기록을 짚은 답"));
    expect(mine).toBe(`## 내 말\n\n> ${answerText}\n\n`);
    expect(note).toContain("## 기록을 짚은 답 (AI 작성 · 내가 확인했다는 뜻이 아님)");
    expect(note).toContain("「업무일지 01-01 00:00 · 9단계」(기록에서 찾지 못한 근거)");
    expect(kept.path.startsWith(join(s.vault!, "01. Inbox"))).toBe(true);
    // The AI's part is inert: every line of it is a quoted line (nothing of it can become a tag, a link or a heading in the vault).
    const ai = note.slice(note.indexOf("## 기록을 짚은 답")).split("\n").slice(1).filter((line) => line.trim() && line !== "---");
    expect(ai.length).toBeGreaterThan(0);
    expect(ai.every((line) => line.startsWith(">"))).toBe(true);
    // A second keep is a new file, never the first overwritten.
    const again = s.asks.keep(ask.id);
    expect(again.path).not.toBe(kept.path);
    expect(readFileSync(kept.path, "utf8")).toBe(note);
  });

  it("nothing asked yet: nothing to keep; without a vault the note goes to Workbench's own folder", async () => {
    const s = setup();
    const run = await aRun(s.t);
    const ask = s.asks.open({ kind: "run", runId: run.id });
    expect(() => s.asks.keep(ask.id)).toThrow("아직 내가 물은 것이 없어");
    s.t.manager.sink.upsertItem(ask.sessionId, { kind: "user", id: "user:x", text: "왜?", at: s.t.clock.now } as TranscriptItem);
    // An engine's or a relayed request is not the person's.
    s.t.manager.sink.upsertItem(ask.sessionId, { kind: "user", id: "user:y", text: "다른 대화에서 온 글", at: s.t.clock.now, from: { sessionId: "z", label: "z" } } as TranscriptItem);
    const kept = s.asks.keep(ask.id);
    expect(kept).toMatchObject({ where: "data", mine: 1 });
    expect(existsSync(kept.path)).toBe(true);
  });

  it("the engine: the run's creator conversation's engine when it exists", async () => {
    const s = setup();
    const run = await aRun(s.t);
    const creator = s.t.manager.createSession(run.workId, { provider: "codex" }, false);
    expect(s.asks.open({ kind: "run", runId: run.id })).toMatchObject({ provider: "claude", engineWhy: "default" });
    s.t.store.bots.setCreator(run.proposalId!, creator.id, s.t.clock.now);
    expect(s.asks.open({ kind: "run", runId: run.id })).toMatchObject({ provider: "codex", engineWhy: "creator" });
  });
});
