import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OUTWARD_DRAFT_FIRST, type PermissionRequest, type Session } from "@workbench/contracts";
import { GrantBroker } from "./grant-broker.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { homeDenyRoots } from "./policy-rules.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";

// 0.5.8 unit 53b, review finding F2: the draft rule does not depend on a LIVE grant. A team member's conversation (the
// session carries `teamMember`) or a conversation that was ever bound to a grant (a row in grant_sessions, a revoked grant
// included) never gets `ask` — so never the engine's own 허용 card — for an outside effect the rules recognise. Walked here
// on the real run service and the real broker: a grant revoked during a run, then the budget card's 「이어서 하기」 (the
// overrule that lets one request through), a team made without a grant. The person's own conversation (no team, never
// bound) keeps the 0.5.6 `ask`.

afterEach(async () => { await cleanProvisionRigs(); });

const SENDMAIL: PermissionRequest = { kind: "command", targets: ["sendmail vendor@example.org"], title: "명령", detail: null, tool: "Bash" };

function wired(t: RunRig, withGrant: boolean) {
  const dir = t.dir;
  const broker = new GrantBroker({
    store: t.store.grants,
    view: (sessionId) => t.manager.grantView(sessionId),
    fixed: () => ({ roots: homeDenyRoots(join(dir, "home")), home: join(dir, "home"), gatewayPorts: [], needles: [] }),
    scrub: (text) => text,
    notice: () => undefined,
    workExists: () => true,
    member: (sessionId) => Boolean(t.manager.view.sessions.get(sessionId)?.teamMember),
  });
  if (withGrant) {
    t.provisions.hooks.createGrant = (draft, subject, workId, hash) => {
      const grantId = broker.createGrant(draft, subject, workId, hash);
      if ("teamId" in subject) for (const member of t.provisions.teams().find((team) => team.id === subject.teamId)?.members ?? []) if (member.sessionId) broker.bindSession(member.sessionId, grantId);
      return grantId;
    };
  } else t.provisions.hooks.createGrant = undefined;
  t.runs.hooks.budgetRefusal = (grantId) => broker.budgetRefusal(grantId);
  return broker;
}

describe("F2: the draft rule for every member conversation, whatever its grant", () => {
  it("a grant revoked during the run, then 「이어서 하기」 on the budget card: the next member's effect is still refused with the draft line", async () => {
    const t = runRig(newDir());
    const broker = wired(t, true);
    const { member, run } = await startedRun(t);
    const worker = member("자료 점검");
    const grantId = t.store.grants.grantOfSession(worker)!;
    expect(grantId).toBeTruthy();
    broker.revoke(grantId);
    // the member hands in; the next step's request is held by the (revoked) grant's budget refusal → the card
    const { cwd } = (await import("./run-kit.ts")) && { cwd: t.manager.view.works.get(run.workId)!.cwd };
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(cwd, "인계"), { recursive: true });
    writeFileSync(join(cwd, "인계", "1-자료 점검.md"), "# 인계\n");
    writeFileSync(join(cwd, "대조표.md"), "표\n");
    await t.runs.done(worker, { summary: "끝", outputs: ["대조표.md"], handover: "인계/1-자료 점검.md" });
    await t.end(worker, t.sent[0]!.commandId);
    const held = t.runs.run(run.id).steps.find((step) => step.waiting?.kind === "person" && step.waiting.budget);
    expect(held, JSON.stringify(t.runs.run(run.id).steps.map((step) => [step.seq, step.state]))).toBeTruthy();
    // the person presses 「이어서 하기」: the request goes through ONCE past the refusal (the real path)
    await t.runs.answer(run.id, held!.id, { choice: "이어서 하기" });
    await t.settle();
    const reviewer = t.runs.run(run.id).steps.find((step) => step.id === held!.id)!.sessionId!;
    expect(["dispatched", "running"]).toContain(t.runs.run(run.id).steps.find((step) => step.id === held!.id)!.state);
    for (const session of [reviewer, worker]) {
      const decision = broker.hook.decide(session, SENDMAIL);
      expect(decision, session).toMatchObject({ decision: "deny", rule: "effect:send_email:draft", message: OUTWARD_DRAFT_FIRST });
      expect(broker.hook.concerns(session) && broker.hook.governed(session), "the adapters ask the broker").toBe(true);
    }
    await t.stopAll();
  });

  it("a team made without a grant: its members get the draft rule; the person's own conversation keeps 0.5.6", async () => {
    const t = runRig(newDir());
    const broker = wired(t, false);
    const { member, project } = await startedRun(t);
    const worker = member("자료 점검");
    expect(t.store.grants.grantOfSession(worker)).toBeNull();
    expect(broker.hook.decide(worker, SENDMAIL)).toMatchObject({ decision: "deny", rule: "effect:send_email:draft" });
    expect(broker.hook.concerns(worker)).toBe(true);
    // the person's own conversation in the same project: no team, never bound → ask (the person is asked, as in 0.5.6)
    const own: Session = t.manager.createSession(project.work.id, { provider: "claude", purpose: "내 대화" }, false);
    expect(broker.hook.decide(own.id, SENDMAIL)).toEqual({ decision: "ask" });
    expect(broker.hook.concerns(own.id)).toBe(false);
    // …and a non-effect request of a grantless member is not changed by the draft rule (ask, as before)
    expect(broker.hook.decide(worker, { kind: "command", targets: ["ls"], title: "명령", detail: null, tool: "Bash" })).toEqual({ decision: "ask" });
    await t.stopAll();
  });
});
