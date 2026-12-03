import { priorResults } from "./amend-results.ts";
import { LedgerService } from "./ledger-service.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AMEND_LEFT_LINE, AMEND_STOP_KINDS, AMEND_WIDENS_LINE, REFRAME_RESET_LINE, STOP_KINDS, type ApprovalGrant, type GrantDraft, type ProposalDraft, type WorkflowStep } from "@workbench/contracts";
import { amendLines } from "./amend-cards.ts";
import { amendParts, amendProposal, changeFirst, changeLater } from "./amend-kit.ts";
import { diffPlan, grantDiff, planSteps } from "./amend-plan.ts";
import type { AmendGrants } from "./amend-service.ts";
import { MEMBER_LEFT } from "./provision-service.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";
import { handoverPath } from "./run-text.ts";

// 0.5.8 unit 55a — B3 (HC-04): an approved amended revision applied to a running run as ONE recorded transition.
// Finished steps never re-run (their records byte for byte), in-flight steps by the person's ONE choice, the rest replaced;
// a wider grant only with its lines on what was approved; kill-safe; a paused run stays paused; 질문을 바꾼다 starts the
// loop count afresh; a removed member's conversation is kept, marked.

afterEach(async () => { await cleanProvisionRigs(); });

const THREE = [
  { seq: 1, role: "자료 점검", kind: "work", instruction: "회신 PDF로 요청표를 대조합니다", handsOver: ["대조표"] },
  { seq: 2, role: "자료 점검", kind: "work", instruction: "대조표를 한 쪽으로 요약합니다", handsOver: ["요약"] },
  { seq: 3, role: "검토", kind: "review", instruction: "요약의 근거를 확인합니다", handsOver: ["검토 의견"] },
];

/** A gateway with a started three-step run and the amend service (a stand-in grant store when `grant`). */
async function kit(options: { grant?: GrantDraft | null; steps?: unknown[] } = {}) {
  const clock = { now: new Date(2026, 11, 3, 10, 0).getTime() };
  const t = runRig(newDir(), { clock });
  const interrupted: string[] = [];
  t.runs.hooks.interrupt = (sessionId) => { interrupted.push(sessionId); return true; };
  const grants = new Map<string, ApprovalGrant>();
  const revised: { grantId: string; hash: string; draft: GrantDraft }[] = [];
  const bound: string[] = [];
  const store: AmendGrants = {
    get: (id) => grants.get(id) ?? null,
    revise: (id, draft, hash) => { const now = grants.get(id)!; grants.set(id, { ...now, ...draft, revision: now.revision + 1, approvedRevisionHash: hash }); revised.push({ grantId: id, hash, draft }); },
    bind: (sessionId) => { bound.push(sessionId); },
  };
  if (options.grant !== undefined) t.provisions.hooks.createGrant = (draft, subject, workId, hash) => { grants.set("g1", { ...(options.grant ?? draft), id: "g1", revision: 1, state: "active", subject, workId, approvedRevisionHash: hash, createdAt: 0, updatedAt: 0 } as ApprovalGrant); return "g1"; };
  const started = await startedRun(t, { steps: options.steps ?? THREE });
  const parts = amendParts(t, { grants: options.grant !== undefined ? store : null, clock });
  return { t, clock, started, parts, interrupted, grants, revised, bound, amend: parts.amend };
}

const stepAt = (t: RunRig, runId: string, seq: number) => t.runs.run(runId).steps.find((step) => step.seq === seq)!;
/** The member of the current work step hands in and its turn ends. */
async function finishWork(t: RunRig, runId: string, seq: number, cwd: string) {
  const step = stepAt(t, runId, seq);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, `결과-${seq}.md`), `${seq}단계 결과`);
  const handover = step.handsOver.length ? handoverPath(step) : null;
  if (handover) { mkdirSync(join(cwd, "인계"), { recursive: true }); writeFileSync(join(cwd, handover), `# ${seq}단계 인계\n`); }
  await t.runs.done(step.sessionId!, { summary: `${seq}단계 끝`, outputs: [`결과-${seq}.md`], handover });
  await t.end(step.sessionId!, step.requestId ?? step.commandId!);
}

/** Positions of the run: 0 = step 1 in flight; 1 = step 1 verified, step 2 in flight; 2 = steps 1–2 done, review in flight. */
async function moveTo(k: Awaited<ReturnType<typeof kit>>, position: number) {
  const { t, started } = k;
  if (position >= 1) await finishWork(t, started.run.id, 1, started.cwd);
  if (position >= 2) await finishWork(t, started.run.id, 2, started.cwd);
  await t.settle();
}

const AMENDMENTS: Record<string, (draft: ProposalDraft) => ProposalDraft> = {
  "later step's instruction": (draft) => ({ ...draft, steps: draft.steps.map((step) => (step.seq === 3 ? { ...step, instruction: "요약의 근거와 빠진 항목을 확인합니다" } : step)) }),
  "a step added at the end": (draft) => ({ ...draft, steps: [...draft.steps, { seq: 4, role: "검토", kind: "verify", instruction: "완료 기준을 하나씩 확인합니다", handsOver: [] }] }),
  "a pending step removed": (draft) => ({ ...draft, steps: draft.steps.filter((step) => step.seq !== 2).map((step) => (step.seq === 3 ? { ...step, seq: 2 } : step)) }),
  "the first step rewritten": (draft) => ({ ...draft, steps: draft.steps.map((step) => (step.seq === 1 ? { ...step, instruction: "회신 PDF 두 건으로 대조합니다" } : step)) }),
  "narrower grant": (draft) => ({ ...draft, grant: { ...draft.grant, commands: { allow: [] }, network: { fetch: "none" } } }),
};

describe("HC-04 generated: plans × positions × amendments", () => {
  const table: [string, number][] = [];
  for (const name of Object.keys(AMENDMENTS)) for (const position of [0, 1, 2]) table.push([name, position]);

  it.each(table)("%s at position %i: finished steps never re-run, their records equal; the rest follows the new revision", async (name, position) => {
    const k = await kit();
    const { t, started, amend } = k;
    await moveTo(k, position);
    const before = t.runs.run(started.run.id);
    const finished = before.steps.filter((step) => step.state === "verified" || step.state === "skipped");
    const sentBefore = t.sent.length;
    const made = await amendProposal(t, k.parts, started.run.id, AMENDMENTS[name]!);
    // Until approval nothing changes (the run, its steps, the team).
    expect(t.runs.run(started.run.id)).toEqual(before);
    const preview = amend.preview(made.id);
    expect(preview.changes.filter((change) => change.kind === "finished").map((change) => change.seq)).toEqual(finished.map((step) => step.seq));
    await amend.approveRoute(made.id, made.revision.hash, preview.grantRevision, true, "pc");
    // An in-flight step the revision changes waits for the ONE choice: let it finish.
    const record = t.store.amend.get(made.id)!;
    if (record.state === "choosing") {
      const card = amend.cards().find((entry) => entry.kind === "amend_inflight")!;
      await amend.decide(card, "keep", "pc");
    }
    await t.settle();
    const after = t.runs.run(started.run.id);
    expect(t.store.amend.get(made.id)!.state).toBe("applied");
    expect(after.revisionHash).toBe(made.revision.hash);
    expect(after.proposalId).toBe(made.id);
    for (const step of finished) expect(after.steps.find((entry) => entry.id === step.id), `${name}: step ${step.seq}`).toEqual(step);
    // No request of a finished step was sent again.
    const finishedIds = new Set(finished.map((step) => step.id));
    expect(t.sent.slice(sentBefore).filter((sent) => [...finishedIds].some((id) => sent.commandId.includes(id)))).toEqual([]);
    // The journal says what changed, in plain lines, and who decided where.
    const journal = t.store.bots.runs.runJournal(started.run.id);
    expect(journal.some((entry) => entry.kind === "decided" && /새 판을 승인함\(사람\) · PC에서 정함/.test(entry.decision ?? ""))).toBe(true);
    // Applying twice is the same (idempotent).
    await amend.apply(made.id);
    expect(t.runs.run(started.run.id).steps.map((step) => step.id)).toEqual(t.runs.run(started.run.id).steps.map((step) => step.id));
    expect(t.store.bots.runs.runJournal(started.run.id).length).toBe(journal.length);
  });

  it("the diff by rule: added · removed · moved · instruction · member; finished as 그대로", async () => {
    const k = await kit();
    await moveTo(k, 1);
    const run = k.t.runs.run(k.started.run.id);
    const base = k.t.store.bots.revisions(run.proposalId!).find((entry) => entry.hash === run.revisionHash)!;
    const next = { ...base, steps: [base.steps[0]!, { ...base.steps[2]!, seq: 2 }, { ...base.steps[1]!, seq: 3, role: "검토" }, { seq: 4, role: "정리", kind: "work" as const, instruction: "한 장으로", handsOver: [] }], roles: [...base.roles, { ...base.roles[0]!, name: "정리" }] };
    const diff = diffPlan(run, next, k.t.store.bots.provisions.team(run.teamId));
    const kinds = diff.changes.map((change) => change.kind);
    expect(kinds).toContain("finished");
    expect(kinds).toContain("added");
    expect(diff.changes.find((change) => change.kind === "finished")!.line).toContain("그대로");
    expect(diff.membersAdded).toEqual(["정리"]);
    expect(diff.ask.map((step) => step.seq)).toEqual([2]);
    const plan = planSteps(diff, new Set());
    expect(plan.list[0]).toEqual({ keep: run.steps[0] });
  });
});

describe("the grant: narrower applies; wider only with its lines on what was approved (HC-04)", () => {
  const BASE: GrantDraft = { files: { write: "project", read: "project" }, commands: { allow: ["make report"] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude", "codex"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 10, expiresAt: null } };

  it("grantDiff names every class line by line", () => {
    const wider = { ...BASE, commands: { allow: ["make report", "pandoc"] }, network: { fetch: ["example.org"] }, tools: ["workbench-find"], budget: { ...BASE.budget, maxRunsPerDay: 10 } };
    const diff = grantDiff(BASE, wider);
    expect(diff.widening).toEqual(["묻지 않는 명령: pandoc", "인터넷 주소 읽기: example.org", "찾기", "하루 요청 수: 5 → 10"]);
    expect(diff.narrowing).toEqual([]);
    expect(grantDiff(wider, BASE).narrowing.length).toBe(4);
  });

  it("narrower: applied with the approval, a new grant revision bound to the plan revision", async () => {
    const k = await kit({ grant: BASE });
    const made = await amendProposal(k.t, k.parts, k.started.run.id, (draft) => ({ ...changeLater(draft), grant: { ...BASE, commands: { allow: [] } } }));
    const preview = k.amend.preview(made.id);
    expect(preview.grant).toEqual({ widening: [], narrowing: ["묻지 않는 명령: make report"] });
    await k.amend.approveRoute(made.id, made.revision.hash, undefined, true, "pc");
    expect(k.t.store.amend.get(made.id)!.state).toBe("applied");
    expect(k.revised).toEqual([{ grantId: "g1", hash: made.revision.hash, draft: { ...BASE, commands: { allow: [] } } }]);
  });

  it("wider: the lines are on the card apart (「허락 범위가 넓어집니다」); the route without the shown grant revision is refused; with it, applied", async () => {
    const k = await kit({ grant: BASE });
    const wider = { ...BASE, commands: { allow: ["make report", "pandoc"] } };
    const made = await amendProposal(k.t, k.parts, k.started.run.id, (draft) => ({ ...changeLater(draft), grant: wider }));
    const card = k.amend.cards().find((entry) => entry.kind === "amend_approval")!;
    expect(card.headline).toContain(AMEND_WIDENS_LINE);
    expect(card.basis.lines).toContain(`${AMEND_WIDENS_LINE}:`);
    expect(card.basis.lines).toContain("+ 묻지 않는 명령: pandoc");
    expect(card.choices.find((choice) => choice.id === "approve")!.effect).toContain(AMEND_WIDENS_LINE);
    await expect(k.amend.approveRoute(made.id, made.revision.hash, undefined, true, "pc")).rejects.toMatchObject({ status: 409, code: "grant_changed" });
    expect(k.t.store.bots.record(made.id)!.approvedHash).toBeNull();
    expect(k.revised).toEqual([]);
    await k.amend.approveRoute(made.id, made.revision.hash, 1, true, "pc");
    expect(k.t.store.amend.get(made.id)!.widening).toEqual(["묻지 않는 명령: pandoc"]);
    expect(k.revised.map((entry) => entry.draft.commands.allow)).toEqual([["make report", "pandoc"]]);
  });

  it("wider, and the grant in force moved before applying: nothing applied (stale), the card asks again with the lines as they are now", async () => {
    const k = await kit({ grant: BASE });
    const wider = { ...BASE, commands: { allow: ["make report", "pandoc"] }, tools: ["workbench-find"] };
    const made = await amendProposal(k.t, k.parts, k.started.run.id, (draft) => ({ ...changeFirst(draft), grant: wider }));
    await k.amend.approveRoute(made.id, made.revision.hash, 1, true, "pc");
    expect(k.t.store.amend.get(made.id)!.state).toBe("choosing");
    // Meanwhile the person added 「workbench-find」 through a hold card: the widening is now one line, not two.
    k.grants.set("g1", { ...k.grants.get("g1")!, tools: ["workbench-find"], revision: 2 });
    const card = k.amend.cards().find((entry) => entry.kind === "amend_inflight")!;
    const before = k.t.runs.run(k.started.run.id);
    await k.amend.decide(card, "keep", "pc");
    expect(k.t.store.amend.get(made.id)!.state).toBe("stale");
    expect(k.t.runs.run(k.started.run.id)).toEqual(before);
    const again = k.amend.cards().find((entry) => entry.kind === "amend_approval")!;
    expect(again.headline).toContain("다시 묻습니다");
    expect(again.basis.lines).toEqual(expect.arrayContaining(["+ 묻지 않는 명령: pandoc"]));
    expect(again.basis.lines).not.toContain("+ 찾기");
  });
});

describe("kill-safe: one recorded transition", () => {
  it("killed between the approval and the apply: the next start applies it (never half)", async () => {
    const k = await kit();
    const made = await amendProposal(k.t, k.parts, k.started.run.id, changeLater);
    // The approval and its intent in one transaction, as approveNow writes them — and the gateway dies right after.
    k.t.store.transaction(() => {
      k.t.store.amend.save({ proposalId: made.id, hash: made.revision.hash, entrance: "amend", workId: k.started.run.workId, teamId: k.started.team.id, runId: k.started.run.id, state: "intent", grantRevision: null, widening: [], choice: null, place: "telegram", lines: [], problem: null, createdAt: 1, updatedAt: 1 });
      k.parts.service.approve(made.id, made.revision.hash, true);
    });
    const before = k.t.runs.run(k.started.run.id);
    expect(before.revisionHash).not.toBe(made.revision.hash);
    const restarted = amendParts(k.t, { clock: k.clock });
    await restarted.amend.resumeAll();
    await k.t.settle();
    const after = k.t.runs.run(k.started.run.id);
    expect(after.revisionHash).toBe(made.revision.hash);
    expect(after.steps.map((step) => step.instruction)).toEqual(["회신 PDF로 요청표를 대조합니다", "대조표의 근거와 빠진 항목을 함께 확인합니다", "완료 기준을 하나씩 확인합니다"]);
    expect(k.t.store.bots.runs.runJournal(k.started.run.id).some((entry) => (entry.decision ?? "").includes("텔레그램에서 정함"))).toBe(true);
  });

  it("killed in the middle of the apply: the transaction never happened — the old plan whole; the next start applies the new whole", async () => {
    const k = await kit();
    const made = await amendProposal(k.t, k.parts, k.started.run.id, changeLater);
    const before = k.t.runs.run(k.started.run.id);
    const journalBefore = k.t.store.bots.runs.runJournal(k.started.run.id).length;
    // The team row is written inside the transaction: make it throw there (the gateway dying in the middle).
    const save = k.t.store.bots.provisions.saveTeam.bind(k.t.store.bots.provisions);
    k.t.store.bots.provisions.saveTeam = () => { throw new Error("killed"); };
    await expect(k.amend.approveRoute(made.id, made.revision.hash, null, true, "pc")).rejects.toThrow("killed");
    k.t.store.bots.provisions.saveTeam = save;
    const half = k.t.runs.run(k.started.run.id);
    expect(half).toEqual(before);
    const during = k.t.store.bots.runs.runJournal(k.started.run.id).slice(journalBefore);
    expect(during).toHaveLength(1);
    expect(during[0]).toMatchObject({ action: "amend_approval", place: "pc", checked: expect.stringContaining("승인했습니다") });
    expect(k.t.store.amend.get(made.id)!.state).toBe("approved");
    const restarted = amendParts(k.t, { clock: k.clock });
    await restarted.amend.resumeAll();
    const after = k.t.runs.run(k.started.run.id);
    expect(after.revisionHash).toBe(made.revision.hash);
    expect(after.steps.length).toBe(3);
    expect(k.t.store.amend.get(made.id)!.state).toBe("applied");
  });
});

describe("in-flight: ONE choice, both ways", () => {
  it("그대로 끝내게 둔다: the step's record untouched, its turn goes on; the rest follows", async () => {
    const k = await kit();
    const made = await amendProposal(k.t, k.parts, k.started.run.id, changeFirst);
    await k.amend.approveRoute(made.id, made.revision.hash, null, true, "pc");
    const first = stepAt(k.t, k.started.run.id, 1);
    const card = k.amend.cards().find((entry) => entry.kind === "amend_inflight")!;
    expect(card.choices.map((choice) => choice.id)).toEqual(["keep", "stop"]);
    expect(STOP_KINDS.amend_inflight.judgement).toBe(AMEND_STOP_KINDS.amend_inflight.judgement);
    await k.amend.decide(card, "keep", "slack");
    expect(stepAt(k.t, k.started.run.id, 1)).toEqual(first);
    expect(k.interrupted).toEqual([]);
    expect(k.t.store.bots.runs.runJournal(k.started.run.id).some((entry) => (entry.decision ?? "").startsWith("그대로 끝내게 둠(사람) · Slack에서 정함"))).toBe(true);
  });

  it("멈추고 새 계획대로: the attempt kept as 'replaced', a new step in its place, the turn interrupted after the record moved; nothing unknown re-sent", async () => {
    const k = await kit();
    const made = await amendProposal(k.t, k.parts, k.started.run.id, changeFirst);
    await k.amend.approveRoute(made.id, made.revision.hash, null, true, "pc");
    const first = stepAt(k.t, k.started.run.id, 1);
    const card = k.amend.cards().find((entry) => entry.kind === "amend_inflight")!;
    await k.amend.decide(card, "stop", "telegram");
    await k.t.settle();
    const now = k.t.runs.run(k.started.run.id).steps[0]!;
    expect(now.id).not.toBe(first.id);
    expect(now.instruction).toBe("회신 PDF 두 건으로 요청표 5개 항목을 대조합니다");
    expect(now.attempt).toBe(first.attempt + 1);
    expect(now.loopBase).toBe(first.attempt);
    expect(now.attempts?.at(-1)).toMatchObject({ attempt: first.attempt, ended: "replaced" });
    expect(k.interrupted).toEqual([first.sessionId]);
    // The new step's request is a new one (its own id), never the old request again.
    expect(k.t.sent.filter((sent) => sent.commandId.includes(first.id)).length).toBe(1);
  });
});

describe("a paused run, 질문을 바꾼다, a removed member", () => {
  it("a paused run can be amended and stays paused; nothing is sent", async () => {
    const k = await kit();
    await k.t.runs.pause(k.started.run.id, "pc");
    const sent = k.t.sent.length;
    const made = await amendProposal(k.t, k.parts, k.started.run.id, changeLater);
    const card = k.amend.cards().find((entry) => entry.kind === "amend_approval")!;
    expect(card.stopped).toContain("멈춘 채로");
    await k.amend.approveRoute(made.id, made.revision.hash, null, true, "pc");
    await k.t.settle();
    const run = k.t.runs.run(k.started.run.id);
    expect(run.paused).toBeTruthy();
    expect(run.revisionHash).toBe(made.revision.hash);
    expect(k.t.sent.length).toBe(sent);
  });

  it("질문을 바꾼다: the reframed step is not asked about again; its goal is the new one and the loop count starts afresh (the journal says so)", async () => {
    const k = await kit();
    const first = stepAt(k.t, k.started.run.id, 1);
    const made = await amendProposal(k.t, k.parts, k.started.run.id, changeFirst, "reframe", { stepId: first.id });
    const preview = k.amend.preview(made.id);
    expect(preview.inFlight).toEqual([]);
    await k.amend.approveRoute(made.id, made.revision.hash, null, true, "pc");
    await k.t.settle();
    const now = k.t.runs.run(k.started.run.id).steps[0]!;
    expect(now.reframed?.goal).toBe("회신 PDF 두 건으로 요청표 5개 항목을 대조합니다");
    expect(now.attempt - 1 - (now.loopBase ?? 0)).toBe(0);
    expect(k.t.store.bots.runs.runJournal(k.started.run.id).some((entry) => entry.checked.startsWith(REFRAME_RESET_LINE))).toBe(true);
  });

  it("a member the new plan does not have: released, marked 「이 일감에서 빠짐」, its conversation kept; a new role gets its conversation", async () => {
    const k = await kit({ steps: [THREE[0], THREE[2]] });
    const reviewer = k.started.team.members.find((entry) => entry.name === "검토")!;
    const made = await amendProposal(k.t, k.parts, k.started.run.id, (draft) => ({
      ...draft, roles: [draft.roles[0]!, { ...draft.roles[1]!, name: "정리", provider: "claude" }],
      steps: [draft.steps[0]!, { seq: 2, role: "정리", kind: "work", instruction: "한 장으로 정리합니다", handsOver: [] }],
    }));
    const preview = k.amend.preview(made.id);
    expect(preview.membersAdded).toEqual(["정리"]);
    expect(preview.membersRemoved).toEqual(["검토"]);
    await k.amend.approveRoute(made.id, made.revision.hash, null, true, "pc");
    const team = k.t.store.bots.provisions.team(k.started.team.id)!;
    const left = team.members.find((entry) => entry.id === reviewer.id)!;
    expect(left.state).toBe("released");
    expect(left.left?.line).toBe(AMEND_LEFT_LINE);
    const session = k.t.manager.view.sessions.get(reviewer.sessionId!)!;
    expect(session).toBeTruthy();
    expect(k.t.provisions.releasedFor(session)).toBe(MEMBER_LEFT);
    const added = team.members.find((entry) => entry.name === "정리")!;
    expect(added.state).toBe("active");
    expect(k.t.manager.view.sessions.get(added.sessionId!)?.teamMember).toEqual({ teamId: team.id, memberId: added.id });
    expect(k.t.runs.run(k.started.run.id).steps[1]!.memberId).toBe(added.id);
    expect(team.plan?.hash).toBe(made.revision.hash);
  });

  it("a run that ended: the team's plan moves (its next run uses it), the journal says so", async () => {
    const k = await kit({ steps: [THREE[0]] });
    await finishWork(k.t, k.started.run.id, 1, k.started.cwd);
    await k.t.runs.end(k.started.run.id);
    expect(k.t.runs.run(k.started.run.id).state).toBe("done");
    const made = await amendProposal(k.t, k.parts, k.started.run.id, changeLater, "shorten");
    await k.amend.approveRoute(made.id, made.revision.hash, null, true, "pc");
    expect(k.t.store.amend.get(made.id)!.state).toBe("kept");
    expect(k.t.store.bots.provisions.team(k.started.team.id)!.plan?.hash).toBe(made.revision.hash);
    expect(k.amend.planOf(k.t.store.bots.provisions.team(k.started.team.id)!)!.revision.hash).toBe(made.revision.hash);
  });
});

describe("cards", () => {
  it("a re-entry's revision is the amend card (its approval), with 바뀌는 것 and the grant; never a 0.5.7 plan card", async () => {
    const k = await kit();
    const made = await amendProposal(k.t, k.parts, k.started.run.id, changeLater);
    const preview = k.amend.preview(made.id);
    const card = k.amend.cards().find((entry) => entry.kind === "amend_approval")!;
    expect(card.subject.proposalId).toBe(made.id);
    for (const line of amendLines(preview)) expect(card.basis.lines).toContain(line);
    expect(card.basis.documents[0]).toEqual({ name: "작전지도", revision: 1 });
    expect(k.amend.owns(made.id)).toBe(true);
  });

  it("every amend kind is in the registry with judgement and prevents (HC-15)", () => {
    for (const kind of ["amend_approval", "amend_inflight", "shorten_suggestion"] as const) {
      expect(STOP_KINDS[kind].judgement.length).toBeGreaterThan(10);
      expect(STOP_KINDS[kind].prevents.length).toBeGreaterThan(10);
    }
    expect(STOP_KINDS.shorten_suggestion.systemInitiated).toBe(true);
    expect(STOP_KINDS.amend_approval.choices.find((choice) => choice.id === "approve")!.widens).toBe(true);
  });
});

export type { WorkflowStep };

describe("HNMR amendment evidence and ledger", () => {
  it("distinguishes criteria with a recorded output from untraced results and vendor-only wording", async () => {
    const k = await kit();
    await moveTo(k, 2);
    const run = k.t.runs.run(k.started.run.id);
    const revision = k.t.store.bots.revisions(run.proposalId!).find((r) => r.hash === run.revisionHash)!;
    const base = { ...revision, doneCriteria: ["숫자 대조", "보낼 문구"], criteriaOpen: [{ n: 1, open: "결과-1.md" }, { n: 2, open: "결과-2.md" }] };
    const raw = JSON.stringify(run.steps);
    const vendor = { ...base, title: "업체에 보낼 요청 문구" };
    expect(priorResults(run, vendor, () => base).every((r) => r.state === "unchanged")).toBe(true);
    const changed = { ...base, doneCriteria: ["두 개 독립 근거 대조", "보낼 문구"] };
    const results = priorResults(run, changed, () => base);
    expect(results.find((r) => r.path === "결과-1.md")).toMatchObject({ state: "affected", sha256: run.steps[0]!.outputs.find((o) => o.path === "결과-1.md")!.sha256 });
    expect(results.find((r) => r.path === handoverPath(run.steps[0]!))?.state).toBe("unknown");
    expect(JSON.stringify(run.steps)).toBe(raw);
  });

  it("pins completed results and records each approval, in-flight choice, review and shorten action at its actual place", async () => {
    const steps = THREE.map((step, i) => i === 1 ? { ...step, nature: "criteria", why: "서식만 맞춤" } : step);
    const k = await kit({ steps });
    const { t, started, amend } = k;
    const ledger = new LedgerService({ store: t.store.ledger, bots: t.store.bots, cards: t.store.cards, grants: t.store.grants,
      team: (id) => t.store.bots.provisions.team(id), works: () => t.manager.view.works,
      notes: { read: (work) => t.projects.note(work), write: (...args) => t.projects.writePlanSpan(...args) },
      publish: (event) => t.bus.publish(event), subscribe: (listener) => t.bus.subscribe(listener), now: () => t.clock.now });
    amend.set({ ledger });
    try {
      await moveTo(k, 1);
      const original = JSON.stringify(t.runs.run(started.run.id).steps[0]!.outputs);
      const made = await amendProposal(t, k.parts, started.run.id, (draft) => ({ ...draft, use: "repeated", steps: draft.steps.map((s) =>
        s.seq <= 2 ? { ...s, instruction: s.instruction + " · 바뀐 판단 기준 대조" } : s) }));
      const approved = await amend.approveRoute(made.id, made.revision.hash, null, true, "slack");
      expect(approved.amendment?.state).toBe("choosing");
      expect(ledger.runLedger(started.run.id).items.filter((e) => e.kind === "amend_approval")).toHaveLength(1);
      const choice = amend.cards().find((c) => c.kind === "amend_inflight")!;
      await amend.decide(choice, "keep", "phone");
      const preview = amend.preview(made.id), output = preview.results!.find((r) => r.path === "결과-1.md")!;
      expect(output).toMatchObject({ state: "affected", attempt: 1 });
      expect(JSON.stringify(t.runs.run(started.run.id).steps[0]!.outputs)).toBe(original);
      const decision = amend.reviewResult(made.id, output.id, made.revision.hash, "keep", "인용 페이지는 그대로 사용한다", "pc");
      expect(decision.results!.find((r) => r.id === output.id)?.decision?.reason).toBe("인용 페이지는 그대로 사용한다");
      amend.reviewResult(made.id, output.id, made.revision.hash, "keep", "인용 페이지는 그대로 사용한다", "pc");
      expect(() => amend.reviewResult(made.id, output.id, made.revision.hash, "revise", "다른 이유", "pc")).toThrow(/이미 판단/);

      // Persist a finished fixture after this work. The offer and reply use the real services and journal.
      const run = t.runs.run(started.run.id);
      t.store.bots.runs.saveRun({ ...run, state: "done", use: "repeated", endedAt: t.clock.now });
      const offer = amend.shortenFor(t.runs.run(run.id))!;
      expect(offer.items).toHaveLength(1);
      const shorten = amend.cards().find((c) => c.kind === "shorten_suggestion")!;
      await amend.decide(shorten, "keep", "telegram");
      expect(amend.shortenFor(t.runs.run(run.id))).toBeNull();
      const events = ledger.runLedger(run.id).items.filter((item) => ["amend_approval", "amend_inflight", "review_result", "shorten_offer", "shorten_answer"].includes(item.kind));
      expect(events.map((item) => [item.kind, item.place, item.unit])).toEqual([
        ["amend_approval", "slack", "decided_card"], ["amend_inflight", "phone", "decided_card"], ["review_result", "pc", "decided_card"],
        ["shorten_offer", null, "system_first"], ["shorten_answer", "telegram", "chose"] ]);
      expect(new Set(events.map((e) => e.journalId)).size).toBe(5);
      expect(events[1]).toMatchObject({ attempt: 1, stepSeq: 2 });
      expect(ledger.runLedger(run.id).items.filter((e) => e.kind === "plan_approval")).toHaveLength(1);
    } finally { ledger.close(); }
  });
});
