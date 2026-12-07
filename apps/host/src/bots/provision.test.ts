import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLAN_HEADING, type Work, type WorkbenchEvent } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { findPlanSection } from "./provision-note.ts";
import { PROVISION_STEPS } from "./provision-store.ts";
import { TEAM_RELEASED } from "./provision-service.ts";
import { approved, cleanProvisionRigs, counts, fakeHooks, newDir, personProject, rig, type Rig } from "./provision-kit.ts";

// 생성 작업 and 프로젝트 팀 (0.5.7 B3 / B4; plan § 3.7, AC-01, AC-02, AC-09's team half, AC-19): one approved revision ends in
// exactly one project, one 작전지도 section, one team and one conversation per member — whether it is started twice, at
// once, or the gateway dies at any point inside any step and starts again on the same database and folder.

afterEach(cleanProvisionRigs);

const TITLE = "HNMR 수정 요청서 준비 팀";
const workOf = (r: Rig, id: string) => r.manager.view.works.get(r.store.bots.provisions.get(id)!.workId)!;
const rejection = async (run: () => Promise<unknown>): Promise<HttpError> => { try { await run(); } catch (error) { return error as HttpError; } throw new Error("not refused"); };

describe("a new project from an approved proposal", () => {
  it("enables the project browser for team members and respects a saved opt-out when loading legacy sessions", async () => {
    const dir = newDir();
    const r = rig(dir);
    const proposal = approved(r);
    const operation = await r.provisions.start(proposal.id);
    const members = [...r.manager.view.sessions.values()].filter(s => s.teamMember && s.workId === operation.workId);
    expect(members.length).toBe(2);
    expect(members.every(s => s.browser)).toBe(true);
    const [legacy, disabled] = members;
    r.store.saveSession({ ...legacy!, browser: undefined });
    r.manager.updateSession(disabled!.id, { browser: false });
    await r.stop();
    const restored = rig(dir);
    expect(restored.manager.view.sessions.get(legacy!.id)?.browser).toBe(true);
    expect(restored.manager.view.sessions.get(disabled!.id)?.browser).toBe(false);
  });
  it("releases one member while preserving both conversations and allows deleting only the disbanded registration", async () => {
    const r = rig(newDir());
    const proposal = approved(r);
    const operation = await r.provisions.start(proposal.id);
    const team = r.provisions.team(operation.teamId!);
    const [one, two] = team.members;
    expect(() => r.provisions.forgetTeam(team.id)).toThrow();
    const next = r.provisions.removeMember(team.id, one!.id, two!.id, team.revision);
    expect(next.members[0]).toMatchObject({ state: "released", reassignedTo: two!.id });
    await r.provisions.disband(team.id);
    r.provisions.forgetTeam(team.id);
    expect(r.manager.view.sessions.has(one!.sessionId!)).toBe(true);
    expect(r.manager.view.sessions.has(two!.sessionId!)).toBe(true);
    expect(() => r.provisions.team(team.id)).toThrow();
  });

  it("makes one project in the default place, its note with the properties and the plan, one team, a conversation per member", async () => {
    const r = rig(newDir());
    const p = approved(r);
    const operation = await r.provisions.start(p.id);
    expect(operation).toMatchObject({ id: p.provisionId, state: "completed", grantId: null, runId: null, problem: null });
    expect(operation.steps.map((step) => [step.name, step.state])).toEqual(PROVISION_STEPS.map((name) => [name, "done"]));
    const work = workOf(r, p.provisionId);
    // The person's default location for new projects, as 「새 프로젝트」 makes it: <works>/<id>.
    expect(work).toMatchObject({ id: operation.workId, title: TITLE, cwd: join(r.dir, "works", operation.workId), cwdManaged: true });
    const note = r.projects.note(work);
    expect(dirname(note.path)).toBe(work.cwd);
    expect(Object.fromEntries(note.properties)).toMatchObject({ 분류: ["연구"], tags: ["hnmr"], 마감: ["2026-12-20"] });
    expect(note.source).toContain(`## ${PLAN_HEADING}`);
    expect(note.source).toContain("목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.");
    expect(findPlanSection(note.source!)).toMatchObject({ hash: p.hash, proposalId: p.id, revision: 1 });
    const [team] = r.provisions.teams(work.id);
    expect(team).toMatchObject({ state: "active", proposalId: p.id, workId: work.id });
    expect(team!.members.map((member) => [member.name, member.provider, member.state])).toEqual([["자료 점검", "claude", "active"], ["검토", "codex", "active"]]);
    const sessions = [...r.manager.view.sessions.values()].filter((session) => session.workId === work.id);
    expect(sessions.map((session) => [session.purpose, session.provider, session.access, session.teamMember?.teamId])).toEqual([["자료 점검", "claude", "auto", team!.id], ["검토", "codex", "auto", team!.id]]);
    for (const member of team!.members) {
      const session = r.manager.view.sessions.get(member.sessionId!)!;
      expect(session.teamMember).toEqual({ teamId: team!.id, memberId: member.id });
      // The member's profile is the team's own: made from the role's text, not in the ordinary role list.
      const profile = r.manager.profiles.get(session.profileId!);
      expect(profile).toMatchObject({ teamId: team!.id });
      expect(profile.instructions).toContain(member.name === "검토" ? "대조표가 맞는지 다른 눈으로 봅니다" : "업체 회신과 요청표를 대조합니다");
      expect(r.manager.profiles.list().some((entry) => entry.id === profile.id)).toBe(false);
    }
    // Without the grant unit: the draft is kept on the operation, "허락 범위 없음"; without the run unit: no run.
    expect(operation.grantDraft).toEqual(p.revision.grant);
    expect(operation.steps.find((step) => step.name === "grant")!.detail).toMatch(/^허락 범위 없음/);
    expect(operation.steps.find((step) => step.name === "run")!.detail).toMatch(/일감 기능이 아직 없어/);
    expect(r.store.bots.get(p.id)!.state).toBe("active");
    // The snapshot the web gets carries the team and the members' marks.
    const snapshot = r.manager.snapshot();
    expect(snapshot.teams?.map((entry) => entry.id)).toEqual([team!.id]);
    expect(snapshot.sessions.filter((session) => session.teamMember).length).toBe(2);
  });

  it("AC-01: started again, or twice at once, it is the same operation and nothing is made twice", async () => {
    const r = rig(newDir());
    const p = approved(r);
    const [a, b] = await Promise.all([r.provisions.start(p.id), r.provisions.start(p.id)]);
    expect(a.id).toBe(b.id);
    const again = await r.provisions.start(p.id);
    expect(again).toEqual(a);
    expect(counts(r, { title: TITLE, provisionId: p.provisionId })).toEqual({ works: 1, headings: 1, teams: 1, members: 2, state: "completed", workSessions: 2 });
  });

  it("AC-19: no step changes what the person's screen shows", async () => {
    const r = rig(newDir());
    const { work } = personProject(r);
    const mine = r.manager.createSession(work.id, { provider: "claude", purpose: "내 대화" });
    const before = r.manager.view.works.get(work.id)!.activeSessionId;
    expect(before).toBe(mine.id);
    const from = r.events.length;
    const p = approved(r, { workId: work.id });
    await r.provisions.start(p.id);
    const events = r.events.slice(from);
    expect(r.manager.view.works.get(work.id)!.activeSessionId).toBe(mine.id);
    const works = events.filter((event): event is Extract<WorkbenchEvent, { type: "work.upserted" }> => event.type === "work.upserted");
    expect(works.length).toBeGreaterThan(0);
    for (const event of works) expect((event.work as Work).activeSessionId).toBe(mine.id);
    expect(events.some((event) => /activ|focus|navigate|select/i.test(event.type))).toBe(false);
  });
});

describe("a team in an existing project", () => {
  it("touches no byte of the person's note outside the 작전지도 section", async () => {
    const r = rig(newDir());
    const { work, path, text } = personProject(r);
    const p = approved(r, { workId: work.id });
    const operation = await r.provisions.start(p.id);
    expect(operation.state).toBe("completed");
    expect(operation.workId).toBe(work.id);
    const after = readFileSync(path, "utf8");
    const section = findPlanSection(after);
    if (!section || "foreign" in section) throw new Error("no plan section");
    expect(after.slice(0, section.start).replace(/\n+$/, "\n")).toBe(text);
    expect(after.slice(section.end)).toBe("");
    const note = r.projects.note(r.manager.view.works.get(work.id)!);
    expect(note.decisions.map((entry) => entry.text)).toEqual([expect.stringContaining("이번에는 요청서 준비까지만 한다")]);
    expect(note.questions.map((entry) => entry.text)).toEqual([expect.stringContaining("첨부 PDF를 누가 확인하나")]);
    expect(Object.fromEntries(note.properties)).toEqual({ tags: ["연구"] });
    expect([...r.manager.view.works.values()].length).toBe(1);
  });

  it("waits while the person changes the note, then puts the plan in without overwriting their change", async () => {
    const r = rig(newDir(), { retryMs: 10 });
    const { work, path } = personProject(r);
    const p = approved(r, { workId: work.id });
    // The person saves a change between the step's read and its write: the write's base revision is stale.
    const real = r.projects.writePlanSpan.bind(r.projects);
    let raced = 0;
    r.projects.writePlanSpan = (workId, summary, span, base) => {
      if (raced++ === 0) writeFileSync(path, `${readFileSync(path, "utf8")}사람이 방금 더 쓴 줄\n`);
      return real(workId, summary, span, base);
    };
    const first = await r.provisions.start(p.id);
    expect(first.state).toBe("running");
    expect(first.steps.find((step) => step.name === "note")).toMatchObject({ state: "doing", detail: expect.stringContaining("기다립니다") });
    const done = await waitFor(() => { const now = r.provisions.get(p.provisionId); return now.state === "completed" ? now : null; });
    expect(done.state).toBe("completed");
    const after = readFileSync(path, "utf8");
    expect(after).toContain("사람이 방금 더 쓴 줄\n");
    expect(after.indexOf("사람이 방금 더 쓴 줄")).toBeLessThan(after.indexOf(`## ${PLAN_HEADING}`));
    expect(raced).toBe(2);
  });

  it("does not take over a 작전지도 section the person wrote: needs a person, then goes on after they rename it", async () => {
    const r = rig(newDir());
    const { work, path } = personProject(r);
    writeFileSync(path, `${readFileSync(path, "utf8")}\n## 작전지도\n내가 쓴 계획\n`);
    const p = approved(r, { workId: work.id });
    const stuck = await r.provisions.start(p.id);
    expect(stuck).toMatchObject({ state: "needs_person", problem: expect.stringContaining("덮어쓰지 않았습니다") });
    expect(readFileSync(path, "utf8")).toContain("## 작전지도\n내가 쓴 계획\n");
    writeFileSync(path, readFileSync(path, "utf8").replace("## 작전지도\n내가 쓴 계획", "## 내 계획\n내가 쓴 계획"));
    const done = await r.provisions.retry(p.provisionId);
    expect(done.state).toBe("completed");
    expect(readFileSync(path, "utf8")).toContain("## 내 계획\n내가 쓴 계획\n");
    expect(counts(r, { title: "HNMR 재도전 준비", provisionId: p.provisionId })).toMatchObject({ works: 1, headings: 1, teams: 1, members: 2 });
  });

  it("refuses a second team for a project that has one, naming it; after disbanding, a new team may be made", async () => {
    const r = rig(newDir());
    const { work } = personProject(r);
    const first = approved(r, { workId: work.id });
    await r.provisions.start(first.id);
    const second = approved(r, { workId: work.id, over: { title: "두 번째 팀" } });
    const refused = await rejection(() => r.provisions.start(second.id));
    expect(refused).toMatchObject({ status: 409, code: "team_exists" });
    expect(refused.message).toContain(`「${TITLE}」`);
    expect(() => r.provisions.precheck(second.id, second.hash)).toThrow(/이미 프로젝트 팀/);
    const [team] = r.provisions.teams(work.id);
    await r.provisions.disband(team!.id);
    expect(() => r.provisions.precheck(second.id, second.hash)).not.toThrow();
    const made = await r.provisions.start(second.id);
    expect(made.state).toBe("completed");
    expect(r.provisions.teams(work.id).map((entry) => entry.state)).toEqual(["active", "disbanded"]);
  });

  it("lends an expert through the hook when there is one; without it the member is an ordinary one and the detail says so", async () => {
    const r = rig(newDir());
    const { work } = personProject(r);
    const over = { roles: [{ name: "자료 점검", expertId: "expert-mft", provider: "claude", duty: "대조합니다", reads: "회신", skills: [], leaves: "대조표", when: "바로", humanDecides: "빠진 항목", linksTo: "없음" }], steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [] }] };
    const p = approved(r, { workId: work.id, over });
    const operation = await r.provisions.start(p.id);
    expect(operation.steps.find((step) => step.name === "sessions")!.detail).toContain("전문가 연결이 아직 없어 보통 팀원으로");
    const [team] = r.provisions.teams(work.id);
    expect(team!.members[0]).toMatchObject({ expertId: "expert-mft", provider: "claude" });

    const s = rig(newDir());
    const other = personProject(s);
    s.provisions.hooks.expertRunSettings = (expertId) => (expertId === "expert-mft" ? { provider: "codex", profileId: "review", model: "gpt-x", effort: "high" } : null);
    const q = approved(s, { workId: other.work.id, over });
    const lent = await s.provisions.start(q.id);
    expect(lent.steps.find((step) => step.name === "sessions")!.detail).toBeNull();
    const member = s.provisions.teams(other.work.id)[0]!.members[0]!;
    expect(s.manager.view.sessions.get(member.sessionId!)).toMatchObject({ provider: "codex", profileId: "review", model: "gpt-x", effort: "high" });
  });
});

describe("AC-02: the gateway dies anywhere inside any step and starts again", () => {
  const table = PROVISION_STEPS.flatMap((step) => (["before", "between", "after"] as const).map((point) => ({ step, point })));
  for (const kind of ["new_project", "team_in_project"] as const) {
    for (const hooked of [false, true]) {
      it.each(table)(`${kind}${hooked ? " with grant and run hooks" : ""}: dies at $step / $point → one set`, async ({ step, point }) => {
        const dir = newDir();
        const fake = fakeHooks();
        const a = rig(dir, { fault: { step, point }, ...(hooked ? { hooks: fake.hooks } : {}) });
        const project = kind === "team_in_project" ? personProject(a) : null;
        const p = approved(a, { workId: project?.work.id ?? null });
        await expect(a.provisions.start(p.id)).rejects.toThrow(`fault at ${step}/${point}`);
        await a.stop();
        const b = rig(dir, hooked ? { hooks: fake.hooks } : {});
        const [resumed] = await b.provisions.resumeAll();
        expect(resumed?.state ?? b.provisions.get(p.provisionId).state).toBe("completed");
        const title = kind === "new_project" ? TITLE : "HNMR 재도전 준비";
        expect(counts(b, { title, provisionId: p.provisionId })).toEqual({ works: 1, headings: 1, teams: 1, members: 2, state: "completed", workSessions: 2 });
        if (hooked) {
          const operation = b.provisions.get(p.provisionId);
          expect(operation).toMatchObject({ grantId: "grant-1", runId: "run-1" });
          expect([fake.grants.size, fake.runs.size]).toEqual([1, 1]);
          expect(b.provisions.teams()[0]!.grantId).toBe("grant-1");
        }
        if (project) {
          const after = readFileSync(project.path, "utf8");
          expect(after.startsWith(project.text)).toBe(true);
        }
        // And pressing approve once more changes nothing.
        await b.provisions.start(p.id);
        expect(counts(b, { title, provisionId: p.provisionId })).toMatchObject({ works: 1, headings: 1, teams: 1, members: 2 });
      });
    }
  }
});

describe("disbanding a team (AC-09's team half)", () => {
  it("releases the members; conversations, items and the note stay; their schedules go off with the reason; the grant is revoked; no automated request reaches them", async () => {
    const fake = fakeHooks();
    const r = rig(newDir(), { hooks: fake.hooks });
    const { work, path } = personProject(r);
    const p = approved(r, { workId: work.id });
    await r.provisions.start(p.id);
    const [team] = r.provisions.teams(work.id);
    const memberSession = team!.members[0]!.sessionId!;
    const schedule = r.manager.schedules.create({ sessionId: memberSession, text: "매일 회신 확인", when: { kind: "daily", time: "09:00" } });
    const note = readFileSync(path, "utf8");
    const sessions = [...r.manager.view.sessions.values()].filter((session) => session.workId === work.id).map((session) => session.id).sort();
    const items = sessions.map((id) => r.manager.items(id).items.length);
    const disbanded = await r.provisions.disband(team!.id);
    expect(disbanded).toMatchObject({ state: "disbanded", disbandedAt: expect.any(Number) });
    expect(disbanded.members.every((member) => member.state === "released")).toBe(true);
    expect(r.manager.schedules.all().find((entry) => entry.id === schedule.id)).toMatchObject({ enabled: false, offReason: "team_disbanded" });
    expect(fake.calls.revoked).toEqual(["grant-1"]);
    expect(readFileSync(path, "utf8")).toBe(note);
    expect([...r.manager.view.sessions.values()].filter((session) => session.workId === work.id).map((session) => session.id).sort()).toEqual(sessions);
    expect(sessions.map((id) => r.manager.items(id).items.length)).toEqual(items);
    expect(r.manager.view.works.get(work.id)!.archivedAt).toBeNull();
    expect(r.provisions.releasedFor(r.manager.view.sessions.get(memberSession)!)).toBe(TEAM_RELEASED);
    const refused = await rejection(() => r.manager.send(memberSession, "auto-1", "회신 확인", [], null, null, "auto", { automated: true }));
    expect(refused).toMatchObject({ status: 409, code: "member_released" });
    // Disbanding again answers the same team.
    expect((await r.provisions.disband(team!.id)).revision).toBe(disbanded.revision);
  });
});

async function waitFor<T>(read: () => T | null, timeout = 5_000): Promise<T> {
  const until = Date.now() + timeout;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
