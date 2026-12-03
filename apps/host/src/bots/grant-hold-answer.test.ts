import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { PermissionRequest, RequestActor } from "@workbench/contracts";
import { realTarget } from "../providers/gemini-map.ts";
import { Store } from "../store.ts";
import { GrantBroker } from "./grant-broker.ts";
import { claudeRequest, codexRequest } from "./policy-request.ts";
import { homeDenyRoots, type FixedDeny } from "./policy-rules.ts";

// The workflow unit's two calls (0.5.7 B2 for B5/B6): the person's answer to one folded hold (answerHold), and one
// request decided by the read-only rules instead of the grant (readOnlyFor).

const root = realTarget(mkdtempSync(join(tmpdir(), "grant-hold-answer-")), "/");
afterAll(() => rmSync(root, { recursive: true, force: true }));
const project = join(root, "project"), home = join(root, "home"), elsewhere = join(root, "elsewhere");
for (const dir of [project, join(home, ".ssh"), elsewhere]) mkdirSync(dir, { recursive: true });
const fixed: FixedDeny = { roots: homeDenyRoots(home), home, gatewayPorts: [45_555], needles: [] };
const TEAM: RequestActor = { kind: "team", runId: "r", stepId: "s" };
const DRAFT = { files: { write: "project", read: "project" }, commands: { allow: ["npm test"] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } };

function kit(dir = mkdtempSync(join(root, "kit-")), localMember = false) {
  const store = new Store(join(dir, "state.sqlite"));
  const turn = { requestId: "r1" as string | null };
  const broker = new GrantBroker({ store: store.grants, view: () => ({ provider: "claude", workId: "w", cwd: project, requestId: turn.requestId, actor: TEAM }), fixed: () => fixed, scrub: (text) => text, notice: () => undefined, home, localMember: () => localMember });
  const id = broker.createGrant(DRAFT, { teamId: "t" }, "w", "h");
  broker.bindSession("s", id);
  return { dir, store, broker, turn, id };
}
const bash = (command: string) => claudeRequest("Bash", { command }, project)!;
const write = (path: string) => claudeRequest("Write", { file_path: path, content: "x" }, project)!;
const read = (path: string) => claudeRequest("Read", { file_path: path }, project)!;
const fetchOf = (url: string) => claudeRequest("WebFetch", { url }, project)!;
const mcp = (name: string) => claudeRequest(name, {}, project)!;

describe("answerHold: the person's answer to one folded hold", () => {
  // [label, request, can it be added?]
  const TABLE: [string, PermissionRequest, boolean][] = [
    ["a file outside the project", write(join(elsewhere, "out.md")), true],
    ["a read outside the project", read(join(elsewhere, "in.md")), true],
    ["a plain command", bash("make report"), true],
    ["a fetch to a host", fetchOf("https://example.org/a"), true],
    ["a fetch to host:port", fetchOf("https://example.org:8443/a"), true],
    ["an MCP tool", mcp("mcp__docs__search_pages"), true],
    ["a command with shell syntax", bash("make report > out.txt"), false],
    ["a deny-listed file", write(join(home, ".ssh/config")), false],
    ["a deny-listed read", read(join(home, ".ssh/id_ed25519")), false],
    ["a deny-listed command", bash("sudo make"), false],
    ["an MCP tool with an outside effect", mcp("mcp__gmail__send_email"), false],
    ["a command with an outside effect", bash("git push"), false],
    ["something unknown (other)", claudeRequest("SlashCommand", { command: "/x" }, project)!, false],
    ["a web search (no host)", claudeRequest("WebSearch", { query: "x" }, project)!, false],
  ];

  it.each(TABLE)("add: %s → added %s; nothing else widened", (_label, request, addable) => {
    const { broker, store, id } = kit();
    const first = broker.decideFor("s", request);
    if (first.decision !== "hold") {
      // Deny-listed and outside-effect requests are refused outright: there is no hold to answer, and nothing to add.
      expect(addable).toBe(false);
      expect(first.decision).toBe("deny");
      store.close();
      return;
    }
    const before = broker.get(id)!;
    const answer = broker.answerHold("s", "r1", "add");
    expect(answer.added.length).toBe(addable ? 1 : 0);
    expect(answer.notAdded.length).toBe(addable ? 0 : 1);
    expect(broker.held("s")).toHaveLength(addable ? 0 : 1);
    const after = broker.get(id)!;
    expect(after.revision).toBe(addable ? before.revision + 1 : before.revision);
    broker.decideFor("s", bash("echo unrelated")); // a different request is still held: nothing more was added
    expect(broker.held("s")).toHaveLength(1);
    broker.clearHold("s", "r1");
    // The added request is now allowed by the grant itself (not "once").
    expect(broker.decideFor("s", request)).toMatchObject(addable ? { decision: "allow" } : { decision: "hold" });
    if (addable && request.kind === "edit") expect(after.files.write).toEqual([".", `exact:${request.targets[0]}`]);
    if (addable && request.kind === "read") expect(after.files.readPaths).toEqual([`exact:${request.targets[0]}`]);
    if (addable && request.kind === "command") expect(after.commands.allow).toEqual(["npm test", "exact:[.] make report"]);
    if (addable && request.kind === "mcp") expect(after.tools).toEqual([`mcp:${request.targets[0]}`]);
    expect(broker.audit({ sessionId: "s" }).some((row) => row.rule === "person:add")).toBe(true);
    store.close();
  });

  it("keeps an exact browser allowance through restart and passes the decision to the same browser action only", () => {
    const first = kit();
    const argv = ["-s=wb-s", "tab-open", "http://127.0.0.1:8763/index.html"];
    const line = "/usr/bin/bash -lc 'playwright-cli " + argv.join(" ") + "'";
    const ask = (reason?: string) => codexRequest("item/commandExecution/requestApproval", { command: line, cwd: project, reason }, project);
    expect(first.broker.decideFor("s", ask("preview")).decision).toBe("hold");
    first.broker.answerHold("s", "r1", "once");
    first.store.close();
    const next = kit(first.dir);
    next.turn.requestId = "resume";
    const implicit = bash("workbench-browser " + argv.slice(1).join(" "));
    expect(next.broker.decideFor("s", implicit)).toMatchObject({ decision: "allow", rule: "once" });
    expect(next.broker.browserApproval("s", [...argv, "extra"], project)).toBe(false);
    expect(next.broker.browserApproval("s", argv, elsewhere)).toBe(false);
    expect(next.broker.browserApproval("s", argv, project)).toBe(true);
    expect(next.broker.browserApproval("s", argv, project)).toBe(false);
    expect(next.broker.decideFor("s", ask()).decision).toBe("hold");
    next.store.close();
  });

  it("measures repeated exact approvals and a matching successful shared action, excluding permission decisions as execution", () => {
    const { broker, store, turn } = kit();
    const argv = ["tab-open", "http://127.0.0.1:8763/private-fixture.html"];
    const command = bash("playwright-cli " + argv.join(" "));
    expect(store.grants.permissionLoops("r")).toEqual([]);
    expect(broker.decideFor("s", command).decision).toBe("hold");
    const retry = broker.permissionRetryRecorder("s|r1")!;
    retry.refused();
    retry.expect("r2");
    broker.answerHold("s", "r1", "once");
    turn.requestId = "r2";
    expect(broker.decideFor("s", command).decision).toBe("allow");
    // That first allow consumed the expectation; a later occurrence is a different action.
    const pending = broker.observeSharedCommand("s", argv, project)!;
    expect(broker.decideFor("s", command).decision).toBe("hold");
    const nextRetry = broker.permissionRetryRecorder("s|r2")!;
    broker.answerHold("s", "r2", "once");
    nextRetry.expect("r3");
    // A separate allowed turn must not complete the expected retry. Its exact, later re-hold is observed once.
    turn.requestId = "another-turn";
    expect(broker.decideFor("s", command).decision).toBe("allow");
    turn.requestId = "r3";
    expect(broker.decideFor("s", command).decision).toBe("hold");
    expect(broker.decideFor("s", command).decision).toBe("hold");
    pending.executed(); // This older in-flight operation cannot complete the newer approval.
    broker.observeSharedCommand("s", argv, elsewhere)!.executed();
    const before = store.grants.permissionLoops("r");
    expect(before).toEqual([{ stepId: "s", approvals: 2, repeatedApprovals: 1, refusedRetries: 2, executionDelayMs: null }]);
    const current = broker.observeSharedCommand("s", argv, project)!;
    current.approved(); // The browser's own confirmation for the same action.
    current.executed();
    current.executed();
    const rows = store.grants.permissionLoops("r");
    expect(rows).toEqual([{ stepId: "s", approvals: 3, repeatedApprovals: 2, refusedRetries: 2, executionDelayMs: expect.any(Number) }]);
    expect(JSON.stringify(rows)).not.toContain("private-fixture");
    store.close();
  });

  it("offers current-policy retry only when the held request can go through, including a one-time recovery of old unidentified holds", () => {
    const { store, broker } = kit(undefined, true);
    const unknown = { kind: "other" as const, targets: [], title: "도구", detail: null, tool: "unknown" };
    expect(broker.decideFor("s", unknown).decision).toBe("hold");
    const [hold] = broker.held("s");
    expect(broker.canRetryHold("s|r1")).toBe(false);
    store.grants.saveHold({ ...hold!, localAccess: false });
    expect(broker.canRetryHold("s|r1")).toBe(true);
    store.grants.saveHold({ ...hold!, requests: [bash("playwright-cli tab-open http://127.0.0.1:8763/")] });
    expect(broker.canRetryHold("s|r1")).toBe(true);
    store.grants.saveHold({ ...hold!, requests: [bash("playwright-cli tab-open http://192.168.0.1:8763/")] });
    expect(broker.canRetryHold("s|r1")).toBe(false);
    store.grants.saveHold({ ...hold!, requests: [mcp("mcp__gmail__send_email")] });
    expect(() => broker.answerHold("s", "r1", "once")).toThrow();
    expect(broker.held("s")).toHaveLength(0);
    store.close();
  });

  it("matches one Codex approval to the same command and working directory across a retry", () => {
    const { broker, store } = kit();
    const ask = (command: string, cwd = project, reason = "retry") => codexRequest("item/commandExecution/requestApproval", { command, cwd, reason }, project);
    const held = ask("/usr/bin/bash -lc 'workbench-team status'");
    expect(broker.decideFor("s", held).decision).toBe("hold");
    broker.answerHold("s", "r1", "once");
    expect(broker.decideFor("s", ask("/usr/bin/bash -lc 'workbench-find --help'")).decision).toBe("hold");
    expect(broker.decideFor("s", ask(held.targets[0]!, elsewhere)).decision).toBe("hold");
    expect(broker.decideFor("s", ask(held.targets[0]!, project, "same action"))).toMatchObject({ decision: "allow", rule: "once" });
    expect(broker.decideFor("s", held).decision).toBe("hold");
    store.close();
  });

  it("uses the selected team's local tools and file scope while keeping read-only turns, outward effects and protected paths governed", () => {
    const { broker, store, turn, id } = kit(undefined, true);
    const ask = (command: string) => codexRequest("item/commandExecution/requestApproval", { command, cwd: project, proposedExecpolicyAmendment: ["cat"] }, project);
    for (const cmd of ["/usr/bin/bash -lc 'workbench-team status'", "/usr/bin/bash -lc \"cat -- '12-19 회의록.md'\"", "/usr/bin/bash -lc 'workbench-find --help'", "/usr/bin/bash -lc '/usr/bin/python3 /opt/achmage/achmage-launcher.py --help'"]) {
      expect(broker.hook.decide("s", ask(cmd)), cmd).toMatchObject({ decision: "allow" });
    }
    expect(broker.hook.localTools("s")).toBe(true);
    expect(broker.hook.decide("s", write(join(elsewhere, "draft.md"))).decision).toBe("allow");
    expect(broker.hook.decide("s", mcp("mcp__achmage__read_source")).decision).toBe("allow");
    expect(broker.hook.decide("s", mcp("mcp__gmail__send_email")).decision).toBe("deny");
    expect(broker.hook.decide("s", ask("cat " + join(home, ".ssh/id_ed25519"))).decision).toBe("deny");
    broker.readOnlyFor("s", "source-check"); turn.requestId = "source-check";
    expect(broker.hook.localTools("s")).toBe(false);
    expect(broker.hook.decide("s", write(join(elsewhere, "draft.md"))).decision).toBe("hold");
    turn.requestId = "r2"; broker.pause(id);
    expect(broker.hook.localTools("s")).toBe(false);
    expect(broker.hook.decide("s", ask("workbench-team status")).decision).toBe("hold");
    store.close();
  });

  it("once: every held request of the hold is allowed exactly once; deny: nothing changes; both clear the hold and are recorded", () => {
    const { broker, store, id, turn } = kit();
    const a = bash("make a"), b = write(join(elsewhere, "b.md"));
    broker.decideFor("s", a);
    broker.decideFor("s", b);
    expect(broker.answerHold("s", "r1", "once")).toMatchObject({ requests: [a, b], added: [], notAdded: [] });
    expect(broker.held("s")).toEqual([]);
    expect(broker.decideFor("s", a)).toMatchObject({ decision: "allow", rule: "once" });
    expect(broker.decideFor("s", b)).toMatchObject({ decision: "allow", rule: "once" });
    expect(broker.decideFor("s", a).decision).toBe("hold");
    turn.requestId = "r2";
    broker.decideFor("s", bash("make c"));
    const revision = broker.get(id)!.revision;
    expect(broker.answerHold("s", "r2", "deny").grant!.revision).toBe(revision);
    expect(broker.held("s").map((hold) => hold.requestId)).toEqual(["r1"]);
    expect(broker.decideFor("s", bash("make c")).decision).toBe("hold");
    expect(broker.audit({ sessionId: "s" }).filter((row) => row.rule?.startsWith("person:")).map((row) => row.rule).sort()).toEqual(["person:deny", "person:once"]);
    expect(() => broker.answerHold("s", "nope", "once")).toThrow(/대기 요청이 없습니다/);
    store.close();
  });
});

describe("readOnlyFor: one request under the read-only rules", () => {
  it("during that request an edit the team grant allows is held; the next request is back under the grant; a restart keeps the mark", () => {
    const first = kit();
    const edit = write(join(project, "notes.md"));
    expect(first.broker.decideFor("s", edit).decision).toBe("allow");
    first.broker.readOnlyFor("s", "check-1");
    first.turn.requestId = "check-1";
    expect(first.broker.decideFor("s", edit)).toMatchObject({ decision: "hold", grantId: "read-only" });
    expect(first.broker.decideFor("s", bash("npm test")).decision).toBe("hold");
    expect(first.broker.decideFor("s", read(join(elsewhere, "x.md"))).decision).toBe("allow");
    expect(first.broker.decideFor("s", read(join(home, ".ssh/id_ed25519"))).decision).toBe("deny");
    first.store.close();
    const again = kit(first.dir);
    again.turn.requestId = "check-1";
    expect(again.broker.decideFor("s", edit).decision).toBe("hold");
    again.turn.requestId = "r3";
    expect(again.broker.decideFor("s", edit).decision).toBe("allow");
    expect(again.broker.decideFor("s", bash("npm test")).decision).toBe("allow");
    again.store.close();
  });

  it("a conversation with no grant: the marked request is decided read-only too (it concerns the broker only then)", () => {
    const { broker, store, turn } = kit();
    broker.unbindSession("s");
    expect(broker.concerns("s")).toBe(false);
    broker.readOnlyFor("s", "check-2");
    turn.requestId = "check-2";
    expect(broker.concerns("s")).toBe(true);
    expect(broker.decideFor("s", write(join(project, "a.md"))).decision).toBe("hold");
    turn.requestId = "r9";
    expect(broker.concerns("s")).toBe(false);
    expect(broker.decideFor("s", write(join(project, "a.md")))).toEqual({ decision: "ask" });
    store.close();
  });
});
