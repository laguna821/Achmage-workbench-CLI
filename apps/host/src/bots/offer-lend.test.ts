import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EXPERT_MEMORY_LABEL, type GrantDraft, type JournalEntry, type MemoryCandidate, type ProposalRevision, type Team, type WorkflowRun, type WorkflowStep } from "@workbench/contracts";
import { guardDecision } from "../pkm-guard.ts";
import { Store } from "../store.ts";
import { readDraft } from "./draft.ts";
import { LessonsBack } from "./offer-lend.ts";
import { AT, cleanOfferKits, creatorProposes, expertWithCase, offerKit, pairOn, pressOn, readyDraft, sessionsIn, settleOffers } from "./offer-kit.ts";
import { NARROW_LABEL, OFFER_LABEL, OFFER_LIMITS, grantLine, narrowChoices, narrowGrant, offerText, readinessLine, type NarrowChoice } from "./offer-text.ts";
import { planMarkdown } from "./plan-markdown.ts";
import { checkReadiness } from "./readiness.ts";
import { teamCommands } from "./team-tool.ts";
import { facts } from "./test-kit.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

afterEach(cleanOfferKits);

// ── the text, generated from tables ───────────────────────────────────────────────────────────────

const EFFECTS = { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" } as const;
const grants: GrantDraft[] = [];
for (const write of ["project", [], ["자료"]] as GrantDraft["files"]["write"][])
  for (const allow of [[], ["npm test", "pandoc"]])
    for (const fetch of ["none", "read", ["example.org"]] as GrantDraft["network"]["fetch"][])
      for (const tools of [["workbench-peers"], ["workbench-peers", "browser:example.org"]])
        for (const ask of [false, true])
          grants.push({ files: { write, read: "project" }, commands: { allow }, network: { fetch }, tools, effects: { ...EFFECTS, ...(ask ? { send_email: "ask" as const } : {}) }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 12, maxSteps: 10, expiresAt: null } });

describe("범위 수정 by rule (generated: every grant shape × every choice)", () => {
  it(`offers only choices that change something, and each choice only makes the grant smaller (${grants.length} grants)`, () => {
    for (const grant of grants) {
      const choices = narrowChoices(grant);
      for (const choice of Object.keys(NARROW_LABEL) as NarrowChoice[]) {
        const next = narrowGrant(grant, choice);
        const changed = JSON.stringify(next) !== JSON.stringify(grant);
        expect(choices.includes(choice), `${choice} ${JSON.stringify(grant)}`).toBe(changed);
        // Smaller: no command, write place, address, tool or asked effect that was not there.
        expect(next.commands.allow.every((entry) => grant.commands.allow.includes(entry))).toBe(true);
        expect(next.tools.every((tool) => grant.tools.includes(tool))).toBe(true);
        if (Array.isArray(next.files.write)) expect(next.files.write.every((entry) => grant.files.write === "project" || (grant.files.write as string[]).includes(entry))).toBe(true);
        else expect(grant.files.write).toBe("project");
        if (next.network.fetch !== "none") expect(next.network.fetch).toEqual(grant.network.fetch);
        for (const effect of Object.keys(next.effects) as (keyof typeof EFFECTS)[]) if (next.effects[effect] === "ask") expect(grant.effects[effect]).toBe("ask");
        expect(next.files.read).toBe(grant.files.read);
        expect(next.engines).toEqual(grant.engines);
        expect(next.budget).toEqual(grant.budget);
        if (choice === "read_only") expect([next.files.write, next.commands.allow, Object.values(next.effects).includes("ask")]).toEqual([[], [], false]);
        if (choice === "no_network") expect([next.network.fetch, next.tools.some((tool) => tool.startsWith("browser:"))]).toEqual(["none", false]);
        if (choice === "no_commands") expect(next.commands.allow).toEqual([]);
        expect(grantLine(next)).not.toBe("");
      }
    }
  });
});

describe("the message text (both messengers: Telegram 4,096, Slack 3,000 a message)", () => {
  const revision = (over: Partial<ProposalRevision> = {}) => {
    const read = readDraft(readyDraft(), { workId: null, scrub: (text) => text });
    if (!read.ok) throw new Error(read.errors.join("\n"));
    return { ...read.draft, hash: "a".repeat(64), at: AT, by: { kind: "person" }, readiness: [], ...over } as ProposalRevision;
  };
  it("stays inside the bounds for the longest plan a creator may write, and names every part", () => {
    const long = "가".repeat(600);
    const roles = Array.from({ length: 8 }, (_, index) => ({ ...revision().roles[0]!, name: `역할${index}${"나".repeat(35)}`, expertId: index % 2 ? "e-1" : undefined }));
    for (const over of [{}, { title: long.slice(0, 120), why: long, goal: long, roles, openQuestions: [{ id: "q", text: long.slice(0, 300), recommended: long.slice(0, 200) }] }]) {
      const text = offerText({ revision: revision(over as Partial<ProposalRevision>), number: 200, case: { impact: "high", deadline: AT }, finders: ["가".repeat(80), "나".repeat(80)], project: null, expertName: () => "다".repeat(80),
        readiness: [{ id: "x", label: long, ok: false, detail: long, fix: long }, { id: "y", label: "y", ok: false, detail: null, fix: null }] });
      expect(text.length).toBeLessThanOrEqual(OFFER_LIMITS.total);
      expect(text.length).toBeLessThan(3_000);
      for (const part of ["이런 프로젝트를 만들까요?", "왜 지금: 영향 큼 · 마감 2026-12-02", "완료 목표: ", "참여 역할: ", "허락 범위: "]) expect(text).toContain(part);
    }
  });
  it("one readiness line names the first failure and how many more", () => {
    expect(readinessLine([{ id: "a", label: "A", ok: true, detail: null, fix: null }])).toBeNull();
    expect(readinessLine([{ id: "a", label: "Codex 설치·로그인", ok: false, detail: "Codex에 로그인되어 있지 않습니다", fix: "설정 › AI 엔진에서 Codex에 로그인해 주세요." }, { id: "b", label: "B", ok: false, detail: null, fix: null }]))
      .toBe("준비 안 됨: Codex 설치·로그인 — Codex에 로그인되어 있지 않습니다 → 설정 › AI 엔진에서 Codex에 로그인해 주세요. (그 밖에 1개)");
  });
});

// ── lending an expert to a team ────────────────────────────────────────────────────────────────────

describe("lending an expert (파견)", () => {
  it("readiness: a paused or retired expert fails with a fix line; a working one passes; the plan names the expert", async () => {
    const roles = [{ name: "자료 점검", provider: "claude", duty: "대조", leaves: "대조표", expertId: "e-1", skills: [] }];
    const read = readDraft({ ...readyDraft(), roles, steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조" }] }, { workId: null, scrub: (text) => text });
    if (!read.ok) throw new Error(read.errors.join("\n"));
    for (const [state, ok, fix] of [["active", true, null], ["paused", false, "전문가 화면에서 「MFT」을 다시 켜 주세요."], ["retired", false, "전문가 화면에서 「MFT」을 다시 불러오거나, 이 역할을 보통 팀원으로 바꿔 주세요."], [null, false, "계획에서 이 역할의 전문가를 빼거나 있는 전문가로 바꿔 달라고 크리에이터에게 말해 주세요."]] as const) {
      const { items } = await checkReadiness(read.draft, facts({ expert: () => (state ? { name: "MFT", state } : null) })(null));
      const item = items.find((entry) => entry.id === "expert:자료 점검")!;
      expect([item.ok, item.fix]).toEqual([ok, fix]);
    }
    const plan = planMarkdown({ ...read.draft, hash: "b".repeat(64), at: AT, by: { kind: "person" }, readiness: [] }, { expert: () => "MFT 연구 전문가" });
    expect(plan).toContain("| 자료 점검 (전문가 「MFT 연구 전문가」) | 대조 |");
  });

  it("provisioning makes the member's conversation IN THE PROJECT as the expert's: role and memory per request, its files protected, never 전체 접근; it stays when the team is disbanded", async () => {
    const kit = await offerKit();
    await pairOn(kit, kit.telegram);
    const { expert, entry } = expertWithCase(kit);
    const offered = kit.experts.offer(expert.id, "핵심 논문은 2019년 판을 기준으로 본다", [], { kind: "person" });
    kit.experts.take(expert.id, offered.id);
    await settleOffers(kit);
    const { session: creator } = await kit.offers.propose(entry.id, { into: "new" });
    const roles = (readyDraft().roles as Record<string, unknown>[]).map((role, index) => (index === 0 ? { ...role, expertId: expert.id } : role));
    await creatorProposes(kit, creator!.id, { roles });
    const message = kit.telegram.sent.filter((sent) => sent.out.text.startsWith("이런 프로젝트를 만들까요?")).at(-1)!;
    expect(message.out.text).toContain("참여 역할: 자료 점검(Claude · 전문가 「학술지 운영 담당」), 검토(Codex)");
    await pressOn(kit, kit.telegram, OFFER_LABEL.make);
    await settleOffers(kit);
    const work = [...kit.manager.view.works.values()].find((entry2) => entry2.title === "HNMR 수정 요청서 준비 팀")!;
    const members = sessionsIn(kit, work.id).filter((session) => session.teamMember);
    const lent = members.find((session) => session.purpose === "자료 점검")!;
    const other = members.find((session) => session.purpose === "검토")!;
    expect(lent.expert).toEqual({ expertId: expert.id });
    expect(other.expert).toBeUndefined();
    expect(lent.workId).toBe(work.id);
    expect(lent.workId).not.toBe(expert.homeWorkId);
    expect(kit.bots.provisions.teams(work.id)[0]!.members.find((member) => member.name === "자료 점검")!.expertId).toBe(expert.id);
    // What every request of it carries (fixed at admission): the role note, then the memory block with its label.
    const settings = kit.manager.expertSettings!(lent, "auto");
    expect(settings).toMatchObject({ expertId: expert.id, access: "auto", provider: "claude" });
    expect(settings.instructions).toContain("학술지 투고 메일을 살피고 할 일을 찾습니다.");
    expect(settings.instructions).toContain(EXPERT_MEMORY_LABEL);
    expect(settings.instructions).toContain("핵심 논문은 2019년 판을 기준으로 본다");
    // The first step's request went to it (the team's actor), once.
    expect(kit.claude.sent.filter((sent) => sent.sessionId === lent.id)).toHaveLength(1);
    // Its files: the same protected roots as the expert's own desk (so the three engines' guards refuse alike).
    const desk = kit.experts.desk(expert.id);
    expect(kit.experts.sessionRoots(lent)).toEqual(kit.experts.sessionRoots(desk));
    const memory = kit.experts.memoryPath(kit.experts.get(expert.id));
    expect(guardDecision("Write", { file_path: memory }, work.cwd, kit.experts.sessionRoots(lent))).not.toBeNull();
    expect(guardDecision("Bash", { command: `echo x >> ${JSON.stringify(memory)}` }, work.cwd, kit.experts.sessionRoots(lent))).not.toBeNull();
    expect(guardDecision("Write", { file_path: join(work.cwd, "대조표.md") }, work.cwd, kit.experts.sessionRoots(lent))).toBeNull();
    // Never 전체 접근.
    expect(() => kit.manager.updateSession(lent.id, { access: "full" })).toThrow();
    // Disbanded: the conversation stays in the project (AC-09).
    const team = kit.bots.provisions.teams(work.id)[0]!;
    await kit.bots.provisions.disband(team.id);
    expect(kit.manager.view.sessions.get(lent.id)).toMatchObject({ workId: work.id, archivedAt: null });
  });

  it("a retired expert: the message says so and 프로젝트 만들기 answers what is missing instead of making (0.5.8 51c, inventory D4)", async () => {
    const kit = await offerKit();
    await pairOn(kit, kit.telegram);
    const { expert, entry } = expertWithCase(kit);
    await settleOffers(kit);
    const { session: creator, proposal } = await kit.offers.propose(entry.id, { into: "new" });
    kit.experts.retire(expert.id, kit.experts.get(expert.id).revision);
    const roles = (readyDraft().roles as Record<string, unknown>[]).map((role, index) => (index === 0 ? { ...role, expertId: expert.id } : role));
    await creatorProposes(kit, creator!.id, { roles });
    const message = kit.telegram.sent.filter((sent) => sent.out.text.startsWith("이런 프로젝트를 만들까요?")).at(-1)!;
    expect(message.out.text).toContain("퇴역한 전문가입니다");
    expect(message.out.buttons!.flat().map((button) => button.label)).toContain(OFFER_LABEL.make);
    await pressOn(kit, kit.telegram, OFFER_LABEL.make);
    expect(kit.telegram.texts().at(-1)).toMatch(/^아직 준비가 안 됐습니다\. 고칠 것:\n.*퇴역한 전문가입니다/s);
    expect(kit.store.bots.record(proposal.id)!.state).toBe("interviewing");
  });
});

// ── lessons back ─────────────────────────────────────────────────────────────────────────────────

describe("lessons back when a run ends done", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "wb-lessons-"));
  const step = (over: Partial<WorkflowStep>): WorkflowStep => ({ id: "s1", runId: "r1", seq: 1, memberId: "m-lent", kind: "work", instruction: "대조", handsOver: [], state: "verified", attempt: 1, commandId: "wf.r1.s1.1",
    sessionId: "sess-lent", waiting: null, outputs: [{ path: "대조표.md", artifactId: null, sha256: "c".repeat(64), handover: false }], summary: "끝", verdict: null, startedAt: AT, endedAt: AT,
    declared: { kind: "done", at: AT, requestId: "wf.r1.s1.1", lesson: "웹페이지와 PDF 확인을 나눠 관리한다" }, ...over });
  const run = (steps: WorkflowStep[], state: WorkflowRun["state"] = "done"): WorkflowRun => ({ id: "r1", workId: "w1", teamId: "t1", proposalId: "p1", title: "팀", goal: "목표", doneCriteria: [], state, steps, createdAt: AT, updatedAt: AT, endedAt: AT });
  const team: Team = { id: "t1", workId: "w1", revision: 1, state: "active", members: [{ id: "m-lent", name: "자료 점검", profileId: null, expertId: "e-1", provider: "claude", sessionId: "sess-lent", state: "active" }, { id: "m-own", name: "검토", profileId: null, expertId: null, provider: "codex", sessionId: "sess-own", state: "active" }], grantId: null, proposalId: "p1", createdAt: AT, updatedAt: AT, disbandedAt: null };
  const journal: JournalEntry[] = [{ id: "j-7", workId: "w1", runId: "r1", stepId: "s1", kind: "step_done", actor: null, who: "자료 점검(팀원)", title: "1단계 결과", checked: "…", judgement: null, decision: null, next: null, evidence: [], at: AT }];

  function lessons(runs: WorkflowRun[], refuse = false) {
    const folder = dir();
    const store = new Store(join(folder, "state.sqlite"));
    const offered: { expertId: string; text: string; evidence: unknown; by: unknown }[] = [];
    const back = new LessonsBack({ store: store.bots.offers, team: () => team, journal: () => journal, runs: () => runs, now: () => AT,
      offer: (expertId, text, evidence, by) => { if (refuse) throw new Error("퇴역한 전문가입니다"); offered.push({ expertId, text, evidence, by }); return { id: `c${offered.length}`, expertId, text, evidence, by, state: "offered", at: AT, decidedAt: null } as MemoryCandidate; } });
    return { back, offered, close: () => { store.close(); rmSync(folder, { recursive: true, force: true }); } };
  }

  it("a verified step of a lent expert with a lesson → ONE candidate, with the journal entry, its request and its outputs as evidence; twice → still one", () => {
    const t = lessons([run([step({})])]);
    expect(t.back.offered(run([step({})]))).toHaveLength(1);
    expect(t.back.offered(run([step({})]))).toHaveLength(0);
    expect(t.back.resume()).toBe(0);
    expect(t.offered).toEqual([{ expertId: "e-1", text: "웹페이지와 PDF 확인을 나눠 관리한다", by: { kind: "team", runId: "r1", stepId: "s1" },
      evidence: [{ kind: "external", system: "업무일지", ref: "w1#j-7" }, { kind: "item", sessionId: "sess-lent", itemId: "user:wf.r1.s1.1" }, { kind: "file", path: "대조표.md", sha256: "c".repeat(64) }] }]);
    t.close();
  });

  it("nothing from: an unverified step, a step without a lesson, a member that is not lent, a run that did not end done, a review step", () => {
    const cases: [string, WorkflowRun][] = [
      ["unverified", run([step({ state: "turn_done" })])], ["needs_check", run([step({ state: "needs_check" })])],
      ["no lesson", run([step({ declared: { kind: "done", at: AT, requestId: "wf.r1.s1.1" } })])],
      ["not lent", run([step({ memberId: "m-own" })])], ["run failed", run([step({})], "failed")], ["run waiting", run([step({})], "waiting_person")],
      ["verdict declared", run([step({ kind: "review", declared: { kind: "verdict", at: AT, requestId: "x", verdict: "passed" } })])],
    ];
    for (const [name, value] of cases) {
      const t = lessons([value]);
      expect(t.back.offered(value), name).toHaveLength(0);
      expect(t.offered, name).toHaveLength(0);
      t.close();
    }
  });

  it("a refusal (the expert retired) is recorded, not tried at every look; the start-up look offers what a restart missed", () => {
    const refused = lessons([run([step({})])], true);
    expect(refused.back.offered(run([step({})]))).toHaveLength(0);
    expect(refused.back.resume()).toBe(0);
    refused.close();
    const missed = lessons([run([step({})])]);
    expect(missed.back.resume()).toBe(1);
    expect(missed.back.resume()).toBe(0);
    missed.close();
  });

  it("workbench-team done --lesson reaches the run (bounded); without it, nothing", async () => {
    const calls: unknown[] = [];
    const commands = teamCommands({ done: async (_sessionId: string, input: unknown) => { calls.push(input); return "받았습니다"; } } as never);
    expect((await commands.done!.run({ sessionId: "s", args: ["--summary", "끝", "--output", "a.md", "--lesson", "한 줄 교훈"], input: "" } as never)).code).toBe(0);
    expect((await commands.done!.run({ sessionId: "s", args: ["--summary", "끝", "--output", "a.md"], input: "" } as never)).code).toBe(0);
    const tooLong = await commands.done!.run({ sessionId: "s", args: ["--summary", "끝", "--lesson", "가".repeat(601)], input: "" } as never);
    expect(tooLong.code).toBe(1);
    expect(tooLong.stderr).toContain("--lesson 은 300자 안으로");
    expect(calls).toEqual([{ summary: "끝", outputs: ["a.md"], handover: null, lesson: "한 줄 교훈" }, { summary: "끝", outputs: ["a.md"], handover: null, lesson: null }]);
  });
});
