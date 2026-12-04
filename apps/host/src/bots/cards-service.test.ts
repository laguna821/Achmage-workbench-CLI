import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { CARD_CHANGED, type PermissionRequest, type RequestActor, type WorkflowStep } from "@workbench/contracts";
import { realTarget } from "../providers/gemini-map.ts";
import { Store } from "../store.ts";
import { CardService, type CardGrants } from "./card-service.ts";
import { GrantBroker } from "./grant-broker.ts";
import { claudeRequest } from "./policy-request.ts";
import { homeDenyRoots, type FixedDeny } from "./policy-rules.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";

// The cards over a real gateway's records (0.5.8 unit 51a): the one list, the one decide function (stale / twice / the
// place in the journal), a removed stop that no longer waits (usage), a double question answered from the record
// (rule 10, HC-17), pause / resume with a gateway killed in between (B5, HC-24), and widen / withdraw by the record (HC-06).

const kits: RunRig[] = [];
afterEach(async () => { for (const kit of kits.splice(0)) kit.runs.close(); await cleanProvisionRigs(); });
const kit = (dir = newDir(), options: Parameters<typeof runRig>[1] = {}) => { const made = runRig(dir, options); kits.push(made); return made; };
const cardsOf = (t: RunRig) => new CardService({ store: t.store.cards, runs: t.runs, team: (id) => t.store.bots.provisions.team(id), works: () => t.manager.view.works, scrub: (text) => text, publish: (event) => t.bus.publish(event), now: () => t.clock.now });
const step = (t: RunRig, runId: string, seq: number): WorkflowStep => t.runs.run(runId).steps.find((entry) => entry.seq === seq)!;
const refusal = async (work: () => Promise<unknown>): Promise<{ status: number; message: string }> => { try { await work(); } catch (error) { return { status: (error as { status?: number }).status ?? 0, message: (error as Error).message }; } throw new Error("not refused"); };
const journal = (t: RunRig, workId: string) => t.store.bots.runs.journal(workId);

describe("the one list and the one decide function", () => {
  it("after restart a saved legacy tool wait and its exact stored hold expose one real permission card", async () => {
    const dir = newDir();
    const t = kit(dir);
    const { run, member, cwd, team } = await startedRun(t);
    const worker = member("자료 점검"), stepId = run.steps[0]!.id, requestId = run.steps[0]!.requestId!;
    await t.runs.wait(worker, { for: "슬라이드 열기", until: null, key: "slide-browser-command-unblocked", folder: null });
    const stale = (await cardsOf(t).list()).passages.find(item => item.kind === "waiting_tool")!;
    const request: PermissionRequest = { kind: "other", tool: "item/commandExecution/requestApproval", cwd,
      targets: ["playwright-cli tab-open http://127.0.0.1:8763/index.html"], title: "샌드박스 밖 실행", detail: null };
    const decision = { sessionId: worker, requestId, grantId: "g1", grantRevision: 1, at: t.clock.now, requests: [request],
      actor: { kind: "team" as const, runId: run.id, stepId } };
    t.store.grants.saveHold(decision);
    t.store.grants.saveHold({ ...decision, requestId: "different-turn" });
    await t.stopAll();

    const again = kit(dir);
    const broker = new GrantBroker({ store: again.store.grants, view: () => ({ provider: "codex", workId: run.workId, cwd, requestId, actor: decision.actor }),
      fixed: () => fixed, scrub: text => text, notice: () => undefined, now: () => again.clock.now });
    again.runs.hooks.requestHold = (session, command) => again.store.grants.hold(session, command);
    again.runs.hooks.answerHold = (id, choice) => {
      expect(id).toBe(worker + "|" + requestId);
      expect(choice).toBe("deny");
      broker.answerHold(worker, requestId, choice);
      return "request";
    };
    await again.runs.resumeAll();
    const cards = cardsOf(again);
    const snapshot = await cards.list();
    expect(snapshot.passages).toHaveLength(0);
    expect(snapshot.cards.map(card => card.kind)).toEqual(["hold"]);
    const only = snapshot.cards[0]!;
    expect(only.basis.request?.text).toContain("127.0.0.1:8763");
    expect(only.choices.map(choice => choice.id)).toContain("retry_tool");
    expect(again.sent).toHaveLength(0);
    expect(again.store.bots.runs.step(stepId)?.state).toBe("waiting_tool");
    expect(again.runs.view(run.id).current?.actions).toContain("answer");
    await expect(cards.decideFrom("pc", stale.id, { choiceId: "retry", revision: stale.revision })).rejects.toThrow();
    const click = () => cards.decideFrom("pc", only.id, { choiceId: "retry_tool", revision: only.revision });
    await Promise.all([click(), click()]);
    expect(again.sent).toHaveLength(1);
    expect(again.sent[0]!.commandId).toBe(requestId + ".2");
    expect(again.sent[0]!.text).toContain("project-preview");
    expect(again.sent[0]!.text).not.toContain("8763");
    expect(step(again, run.id, 1).attempt).toBe(1);
    expect(again.store.bots.provisions.team(team.id)?.localAccess).toBe(team.localAccess);
    expect(broker.held(worker).map(hold => hold.requestId)).toEqual(["different-turn"]);
    expect(broker.audit({ sessionId: worker }).map(entry => entry.rule)).toEqual(["person:deny"]);
    expect((await cards.list()).cards).toHaveLength(0);
  });

  it("a held command: the card carries it verbatim; stale → 409; decided from Telegram → the journal says where; twice → one result", async () => {
    const t = kit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    const answers: string[] = [];
    t.runs.hooks.answerHold = (_id, choice) => { answers.push(choice); return "request"; };
    const request: PermissionRequest = { kind: "command", targets: ["make report --from 회신.pdf"], title: "make", detail: null, cwd: "/p/HNMR", tool: "Bash" };
    await t.runs.held(worker, `${worker}|req-1`, request, { decision: "hold", grantId: "g1", rule: "outside:command", message: "허락 범위에 없는 요청입니다: make report --from 회신.pdf" });
    await t.end(worker, t.sent[0]!.commandId);
    const cards = cardsOf(t);
    const list = await cards.list();
    expect(list.cards.map((card) => card.kind)).toEqual(["hold"]);
    const card = list.cards[0]!;
    expect(card.basis.request?.text).toBe("make report --from 회신.pdf");
    expect(card.subject).toMatchObject({ run: run.title, member: "자료 점검", step: "1단계 「자료 점검」" });
    expect(await refusal(() => cards.decideFrom("telegram", card.id, { choiceId: "once", revision: "0".repeat(32) }))).toEqual({ status: 409, message: CARD_CHANGED });
    expect(await refusal(() => cards.decideFrom("telegram", card.id, { choiceId: "nope", revision: card.revision }))).toMatchObject({ status: 400 });
    const sentBefore = t.sent.length;
    const decided = await cards.decideFrom("telegram", card.id, { choiceId: "once", revision: card.revision, place: "pc" } as never);
    await t.settle();
    expect(decided).toMatchObject({ cardId: card.id, choiceId: "once", place: "telegram", again: false });
    expect(answers).toEqual(["once"]);
    expect(t.sent.length).toBe(sentBefore + 1);
    const entry = journal(t, run.workId).filter((row) => row.kind === "decided").at(-1)!;
    expect(entry.decision).toBe("이번만 허용(사람이 고름) · 텔레그램에서 정함");
    // The same revision again — from anywhere — is that one result; nothing is sent twice.
    expect(await cards.decideFrom("pc", card.id, { choiceId: "deny", revision: card.revision })).toMatchObject({ choiceId: "once", place: "telegram", again: true });
    await t.settle();
    expect(t.sent.length).toBe(sentBefore + 1);
    expect(answers).toEqual(["once"]);
    expect((await cards.list()).cards).toEqual([]);
  });

  it("a saved legacy hold stays paused when access changes; the owner can resume and retry exactly its original step", async () => {
    const t = kit();
    const { run, team, member } = await startedRun(t);
    const worker = member("자료 점검");
    const holds: string[] = [];
    t.runs.hooks.clearHold = (id) => { holds.push(id); };
    await t.runs.held(worker, `${worker}|old`, { kind: "other", targets: [], title: "샌드박스 밖 실행", detail: "workbench-find --help" }, { decision: "hold", grantId: "g1", rule: "outside:other", message: "허락 범위 밖" });
    await t.end(worker, t.sent[0]!.commandId);
    await t.runs.pause(run.id);
    const before = t.sent.length;
    await t.provisions.setLocalAccess(team.id, true, team.revision);
    expect(t.runs.run(run.id).paused).toBeTruthy();
    const cards = cardsOf(t);
    expect((await cards.list()).passages.some((entry) => entry.kind === "paused")).toBe(true);
    expect(await refusal(() => t.runs.answer(run.id, step(t, run.id, 1).id, { choice: "현재 팀 권한으로 다시 시도" }))).toMatchObject({ status: 409 });
    expect(t.sent).toHaveLength(before);
    await t.runs.resumeRun(run.id);
    const fresh = (await cards.list()).cards.find((entry) => entry.kind === "hold")!;
    expect(fresh.choices.map((entry) => entry.id)).toEqual(["deny", "retry_local"]);
    await cards.decideFrom("pc", fresh.id, { choiceId: "retry_local", revision: fresh.revision });
    await t.settle();
    expect(t.sent).toHaveLength(before + 1);
    expect(holds).toEqual([`${worker}|old`]);
    expect(step(t, run.id, 2).state).toBe("pending");
  });

  it("the 0.5.7 answer route goes through the same function and keeps its journal words (no place named)", async () => {
    const t = kit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    await t.runs.ask(worker, { question: "빠진 항목을 넣을까요?", choices: ["넣기", "빼기"] });
    await t.end(worker, t.sent[0]!.commandId);
    await t.runs.answer(run.id, step(t, run.id, 1).id, { choice: 0 });
    expect(journal(t, run.workId).filter((row) => row.kind === "decided").at(-1)!.decision).toBe("질문에 답함(사람): 넣기");
  });

  it("Z2: a step held for the engine's usage is a passage, not a card — it goes on by itself; 지금 보내기 is there, not required", async () => {
    const t = kit(newDir(), { hooks: { usageFull: () => ({ line: "사용 한도가 거의 찼습니다(5시간 사용량 95%). 12시 30분에 풀립니다.", until: Number.MAX_SAFE_INTEGER }) } });
    const { run } = await startedRun(t);
    expect(t.sent).toHaveLength(0);
    expect(step(t, run.id, 1).waiting).toMatchObject({ kind: "person", budget: { cause: "usage" } });
    const cards = cardsOf(t);
    const list = await cards.list();
    expect(list.cards).toEqual([]);
    expect(list.passages.map((entry) => [entry.kind, entry.actions.map((action) => action.id)])).toEqual([["usage_wait", ["now", "end"]]]);
    expect(list.passages[0]!.line).toContain("그때 저절로 이어 갑니다");
    const passage = list.passages[0]!;
    await cards.decideFrom("pc", passage.id, { choiceId: "now", revision: passage.revision });
    await t.settle();
    expect(t.sent).toHaveLength(1);
    expect(journal(t, run.workId).at(-1)!.decision).toBe("한도를 넘겨 한 번 더 보내도록 함(사람) · PC에서 정함");
  });
});

describe("rule 10 / HC-17: the same question is not asked twice", () => {
  it("a member asks what the person already answered in this run → answered from the record, no card, a journal line, a passage", async () => {
    const t = kit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    await t.runs.ask(worker, { question: "빠진 항목을 넣을까요?", choices: ["넣기", "빼기"] });
    await t.end(worker, t.sent[0]!.commandId);
    const cards = cardsOf(t);
    const card = (await cards.list()).cards[0]!;
    await cards.decideFrom("slack", card.id, { choiceId: "pick:0", revision: card.revision });
    await t.settle();
    expect(step(t, run.id, 1).state).toBe("running");
    const said = await t.runs.ask(worker, { question: "  빠진 항목을   넣을까요 ", choices: [] });
    expect(said).toContain("이 질문에는 사람이 이미 답했습니다: 넣기");
    expect(step(t, run.id, 1)).toMatchObject({ state: "running", waiting: null, answeredAgain: { answer: "넣기", from: "run" } });
    const list = await cards.list();
    expect(list.cards).toEqual([]);
    expect(list.passages.map((entry) => entry.kind)).toEqual(["answered_again"]);
    expect(journal(t, run.workId).at(-1)).toMatchObject({ who: "Workbench", title: "1단계 · 앞서 한 답으로 이어 감" });
    // A different question still asks.
    await t.runs.ask(worker, { question: "마감은 언제로 할까요?", choices: [] });
    expect(step(t, run.id, 1).state).toBe("waiting_person");
  });
});

describe("B5 / HC-24: pause and resume", () => {
  it("paused: the running turn finishes and is kept, nothing is handed over or sent; a delivery is kept; the gateway is killed → still paused; resume goes on", async () => {
    const dir = newDir();
    const t = kit(dir);
    const { run, member, cwd } = await startedRun(t);
    const worker = member("자료 점검");
    const cards = cardsOf(t);
    const view = await cards.pauseFrom("telegram", run.id);
    expect(view.pause).toMatchObject({ place: "telegram", line: expect.stringContaining("멈춘 동안: 끝난 단계 0개와 그 결과는 그대로입니다.") });
    expect(view.pause!.line).toContain("지금 일하는 1단계 「자료 점검」는 이번 턴만 마치고");
    expect(await cards.pauseFrom("pc", run.id)).toMatchObject({ pause: { place: "telegram" } });
    // The turn that was running finishes with `done`: recorded, not handed over.
    mkdirSync(join(cwd, "인계"), { recursive: true });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(cwd, "인계/1-자료 점검.md"), "대조표");
    await t.runs.done(worker, { summary: "대조했습니다", outputs: [], handover: "인계/1-자료 점검.md" });
    const sent = t.sent.length;
    await t.end(worker, t.sent[0]!.commandId);
    expect(step(t, run.id, 1).state).toBe("turn_done");
    expect(t.sent.length).toBe(sent);
    expect(await refusal(() => t.runs.retry(run.id, step(t, run.id, 2).id))).toMatchObject({ status: 409 });
    const list = await cards.list();
    expect(list.cards.filter((card) => card.subject.runId === run.id)).toEqual([]);
    expect(list.passages.map((entry) => entry.kind)).toEqual(["paused"]);
    expect(journal(t, run.workId).find((row) => row.title === "일감 멈춤")).toMatchObject({ decision: "멈춤(사람) · 텔레그램에서 정함" });
    // Kill the gateway object while paused; a new one on the same data.
    await t.stopAll();
    const again = kit(dir);
    await again.runs.resumeAll();
    await again.settle();
    expect(again.runs.run(run.id).paused).toMatchObject({ place: "telegram" });
    expect(again.sent).toHaveLength(0);
    const resumed = await cardsOf(again).resumeFrom("pc", run.id);
    await again.settle();
    expect(resumed.run.paused ?? null).toBeNull();
    expect(again.sent.length).toBeGreaterThan(0);
    expect(again.sent[0]!.sessionId).toBe(member("검토"));
    expect(journal(again, run.workId).find((row) => row.title === "일감 이어 가기")).toMatchObject({ decision: "이어 가기(사람) · PC에서 정함" });
  });

  it("failure injection: killed while a step is in flight and paused → 결과 확인 필요 after resume, never sent again", async () => {
    const dir = newDir();
    const t = kit(dir);
    const { run } = await startedRun(t);
    await t.runs.pause(run.id, "slack");
    await t.stopAll();
    const again = kit(dir);
    await again.runs.resumeAll();
    await again.settle();
    expect(step(again, run.id, 1).state).toBe("needs_check");
    await again.runs.resumeRun(run.id, "pc");
    await again.settle();
    expect(step(again, run.id, 1).state).toBe("needs_check");
    expect(again.sent).toHaveLength(0);
    const list = await cardsOf(again).list();
    expect(list.cards.map((card) => card.kind)).toEqual(["needs_check"]);
  });

  it("a reply that arrives while paused ends the wait only on resume, once", async () => {
    const t = kit();
    const { run, member } = await startedRun(t);
    const worker = member("자료 점검");
    await t.runs.wait(worker, { for: "업체 회신", until: null, key: "vendor", folder: null });
    await t.end(worker, t.sent[0]!.commandId);
    await t.runs.pause(run.id, "pc");
    const sent = t.sent.length;
    expect(await t.runs.hubDelivered("vendor", "왔습니다")).toBe(1);
    expect(await t.runs.hubDelivered("vendor", "또")).toBe(0);
    await t.settle();
    expect(t.sent.length).toBe(sent);
    expect(step(t, run.id, 1).waiting).toMatchObject({ kind: "external", arrived: { signal: "hub", note: "왔습니다" } });
    await t.runs.resumeRun(run.id, "pc");
    await t.settle();
    expect(t.sent.length).toBe(sent + 1);
    expect(t.sent.at(-1)!.text).toContain("왔습니다");
  });
});

// ── HC-06: widen and withdraw by the record ─────────────────────────────────────────────────

const root = realTarget(mkdtempSync(join(tmpdir(), "cards-grants-")), "/");
afterAll(() => rmSync(root, { recursive: true, force: true }));
const project = join(root, "project"), home = join(root, "home");
for (const folder of [project, join(home, ".ssh")]) mkdirSync(folder, { recursive: true });
const fixed: FixedDeny = { roots: homeDenyRoots(home), home, gatewayPorts: [45_555], needles: [] };
const TEAM: RequestActor = { kind: "team", runId: "r", stepId: "s" };
const DRAFT = { files: { write: "project", read: "project" }, commands: { allow: ["npm test"] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 50, maxSteps: 50, expiresAt: null } };
const bash = (command: string) => claudeRequest("Bash", { command }, project)!;

function grantKit() {
  const store = new Store(join(mkdtempSync(join(root, "kit-")), "state.sqlite"));
  const clock = { now: 1_000_000_000_000 };
  const turn = { requestId: "r0" };
  const broker = new GrantBroker({ store: store.grants, view: () => ({ provider: "claude", workId: "w", cwd: project, requestId: turn.requestId, actor: TEAM }), fixed: () => fixed, scrub: (text) => text, notice: () => undefined, home, now: () => clock.now });
  const id = broker.createGrant(DRAFT, { teamId: "t" }, "w", "h");
  broker.bindSession("s", id);
  const grants: CardGrants = {
    list: () => broker.list(), revisions: (grantId) => broker.revisionRows(grantId), auditSince: (grantId, since) => broker.auditSince(grantId, since),
    additionFor: (grantId, sessionId, request) => broker.additionFor(grantId, sessionId, request),
    addFromRecord: (grantId, sessionId, request, place) => broker.addFromRecord(grantId, sessionId, request, place),
    withdrawLine: (grantId, field, entry, place) => broker.withdrawLine(grantId, field, entry, place),
  };
  const fakeRuns = { runs: () => [] } as unknown as ConstructorParameters<typeof CardService>[0]["runs"];
  const cards = new CardService({ store: store.cards, runs: fakeRuns, team: () => null, works: () => new Map(), scrub: (text) => text, publish: () => undefined, grants, now: () => clock.now });
  /** One turn: the request is held, the person answers the hold. */
  const answered = (command: string, choice: "once" | "add" | "deny", n: number) => {
    turn.requestId = `r${n}`;
    clock.now += 60_000;
    expect(broker.decideFor("s", bash(command)).decision).toBe("hold");
    clock.now += 1_000;
    broker.answerHold("s", turn.requestId, choice);
    // The engine runs it again: 이번만 허용 is used up by that one run.
    if (choice === "once") expect(broker.decideFor("s", bash(command))).toMatchObject({ decision: "allow", rule: "once" });
  };
  return { store, broker, cards, clock, id, answered, close: () => store.close() };
}

describe("HC-06: widen and withdraw by the record", () => {
  it("five holds of the same request all answered 「이번만 허용」 → one suggestion with the records; nothing widens until pressed; pressed → a new revision as 범위에 추가 makes", async () => {
    const k = grantKit();
    for (let n = 1; n <= 4; n += 1) k.answered("make report", "once", n);
    expect((await k.cards.list()).cards).toEqual([]);
    k.answered("make  report", "once", 5);
    const list = await k.cards.list();
    expect(list.cards.map((card) => card.kind)).toEqual(["widen_suggestion"]);
    const card = list.cards[0]!;
    expect(card).toMatchObject({ systemInitiated: true, headline: "이 요청은 지난 5번 모두 이번만 허용이었습니다 — 범위에 넣을까요?" });
    expect(card.basis.lines).toHaveLength(5);
    expect(card.basis.request?.text).toBe("make  report");
    // Listed again and again: still nothing changed.
    await k.cards.list();
    expect(k.broker.get(k.id)!.revision).toBe(1);
    const decided = await k.cards.decideFrom("telegram", card.id, { choiceId: "add", revision: card.revision });
    expect(decided.line).toContain("범위에 넣었습니다");
    const grant = k.broker.get(k.id)!;
    expect(grant.revision).toBe(2);
    // The grant keeps the line as 범위에 추가 writes it (the draft reader folds spaces).
    expect(grant.commands.allow).toEqual(["npm test", "exact:[.] make report"]);
    expect(k.broker.audit({ grantId: k.id }).some((row) => row.rule === "person:suggest-add" && row.request.detail?.startsWith("텔레그램"))).toBe(true);
    expect((await k.cards.list()).cards).toEqual([]);
    k.close();
  });

  it("not every answer was 「이번만 허용」, or the person said 그대로 두기 → no suggestion (until five more)", async () => {
    const k = grantKit();
    for (let n = 1; n <= 5; n += 1) k.answered("make a", n === 3 ? "deny" : "once", n);
    expect((await k.cards.list()).cards).toEqual([]);
    for (let n = 6; n <= 10; n += 1) k.answered("make b", "once", n);
    const card = (await k.cards.list()).cards[0]!;
    await k.cards.decideFrom("pc", card.id, { choiceId: "keep", revision: card.revision });
    expect(k.broker.get(k.id)!.revision).toBe(1);
    k.answered("make b", "once", 11);
    expect((await k.cards.list()).cards).toEqual([]);
    for (let n = 12; n <= 15; n += 1) k.answered("make b", "once", n);
    expect((await k.cards.list()).cards.map((entry) => entry.kind)).toEqual(["widen_suggestion"]);
    k.close();
  });

  it("a grant line unused for 30 days → 거둘까요?; a used one is not offered; pressed → a revision without that one line", async () => {
    const k = grantKit();
    k.answered("make a", "add", 1);
    expect(k.broker.get(k.id)!.commands.allow).toEqual(["npm test", "exact:[.] make a"]);
    k.clock.now += 31 * 86_400_000;
    // `npm test` is used now; `make a` is not.
    k.broker.decideFor("s", bash("npm test"));
    const list = await k.cards.list();
    // 51f: the grant line as a person reads it (no `exact:[.]` code on the card)
    expect(list.cards.map((card) => [card.kind, card.basis.lines[0]])).toEqual([["withdraw_suggestion", "명령: make a (프로젝트 폴더에서, 이 줄 그대로)"]]);
    const card = list.cards[0]!;
    expect(k.broker.get(k.id)!.revision).toBe(2);
    await k.cards.decideFrom("slack", card.id, { choiceId: "withdraw", revision: card.revision });
    expect(k.broker.get(k.id)!).toMatchObject({ revision: 3, commands: { allow: ["npm test"] } });
    expect((await k.cards.list()).cards).toEqual([]);
    k.close();
  });

  it("rule 14's admit callback keeps system-initiated cards out (never the cards a team waits on)", async () => {
    const k = grantKit();
    for (let n = 1; n <= 5; n += 1) k.answered("make c", "once", n);
    k.cards.admit = (kind) => kind !== "widen_suggestion";
    expect((await k.cards.list()).cards).toEqual([]);
    k.cards.admit = () => true;
    expect((await k.cards.list()).cards).toHaveLength(1);
    k.close();
  });
});
