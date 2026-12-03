import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { GrantHold, PermissionRequest, RequestActor } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { HttpError } from "../errors.ts";
import { realTarget } from "../providers/gemini-map.ts";
import { emptyStatus, type ProviderAdapter } from "../providers/types.ts";
import { SessionManager } from "../sessions.ts";
import { Store } from "../store.ts";
import { GrantBroker, READ_ONLY_DRAFT, grantIdOf } from "./grant-broker.ts";
import { handleGrants } from "./grant-http.ts";
import { GRANT_NO_FULL } from "./grant-text.ts";
import { homeDenyRoots } from "./policy-rules.ts";

// The grant store and the broker around `decide` (0.5.7 B2): creation from a draft, revisions, states, binding to ONE
// work, unattended requests kept across a restart, the record (scrubbed), holds folded per turn, 이번만 허용, the
// routes (no create / widen / bind route; a paired device changes nothing), and 전체 접근 refused under a grant.

const dirs: string[] = [];
const closers: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const DRAFT = { files: { write: "project", read: "project" }, commands: { allow: ["npm test"] }, network: { fetch: "none" }, tools: ["workbench-peers"], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "ask" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } };
const TEAM: RequestActor = { kind: "team", runId: "r", stepId: "s" };

function kit(dirIn?: string) {
  const dir = dirIn ?? realTarget(mkdtempSync(join(tmpdir(), "wb-grant-broker-")), "/");
  if (!dirIn) dirs.push(dir);
  const project = join(dir, "project");
  mkdirSync(project, { recursive: true });
  const store = new Store(join(dir, "state.sqlite"));
  closers.push(() => store.close());
  const turn: { requestId: string | null; actor: RequestActor | null; workId: string } = { requestId: "req-1", actor: TEAM, workId: "w1" };
  const notices: { sessionId: string; id: string; text: string }[] = [];
  let now = 1_000;
  const broker = new GrantBroker({
    store: store.grants,
    view: (sessionId) => (sessionId.startsWith("gone") ? null : { provider: "claude", workId: turn.workId, cwd: project, requestId: turn.requestId, actor: turn.actor }),
    fixed: () => ({ roots: homeDenyRoots(join(dir, "home")), home: join(dir, "home"), gatewayPorts: [], needles: [] }),
    scrub: (text) => text.replaceAll("SECRET-VALUE", "[숨김]"),
    notice: (sessionId, item) => notices.push({ sessionId, id: item.id, text: item.text }),
    workExists: (workId) => workId === "w1" || workId === "w2",
    now: () => now,
  });
  return { dir, project, store, broker, turn, notices, setNow: (value: number) => { now = value; } };
}
const command = (line: string, cwd?: string): PermissionRequest => ({ kind: "command", targets: [line], title: "명령", detail: line, ...(cwd ? { cwd } : {}) });

describe("the grant store", () => {
  it("creates from a validated draft, bound to a subject and ONE work, with the approved hash; the same call is the same grant", () => {
    const { broker } = kit();
    const id = broker.createGrant(DRAFT, { teamId: "team-1" }, "w1", "hash-1");
    expect(id).toBe(grantIdOf({ teamId: "team-1" }, "w1", "hash-1"));
    expect(broker.createGrant(DRAFT, { teamId: "team-1" }, "w1", "hash-1")).toBe(id);
    expect(broker.list()).toHaveLength(1);
    expect(broker.get(id)).toMatchObject({ revision: 1, state: "active", subject: { teamId: "team-1" }, workId: "w1", approvedRevisionHash: "hash-1", engines: ["claude"] });
    expect(broker.createGrant(DRAFT, { expertId: "e1", missionId: "m1" }, "w1", "hash-1")).not.toBe(id);
  });

  it("reports the bound team's effective grant after pause or revocation", () => {
    const { broker } = kit();
    const id = broker.createGrant(DRAFT, { teamId: "team-1" }, "w1", "h1");
    expect(broker.memberGrantMode("s1", "team-1")).toBe("unbound");
    broker.bindSession("s1", id);
    expect(broker.memberGrantMode("s1", "other-team")).toBe("unbound");
    expect(broker.memberGrantMode("s1", "team-1")).toBe("plan");
    broker.pause(id);
    expect(broker.memberGrantMode("s1", "team-1")).toBe("inactive");
    broker.revoke(id);
    expect(broker.memberGrantMode("s1", "team-1")).toBe("inactive");
  });

  it("refuses a bad draft, subject, work or hash (each named)", () => {
    const { broker } = kit();
    const bad = (run: () => unknown, code: string) => { try { run(); throw new Error("no refusal"); } catch (error) { expect(error).toBeInstanceOf(HttpError); expect((error as HttpError).code).toBe(code); } };
    bad(() => broker.createGrant({ ...DRAFT, effects: { ...DRAFT.effects, publish: "allow" } }, { teamId: "t" }, "w1", "h"), "grant_invalid");
    bad(() => broker.createGrant({ ...DRAFT, surprise: 1 }, { teamId: "t" }, "w1", "h"), "grant_invalid");
    bad(() => broker.createGrant("nope", { teamId: "t" }, "w1", "h"), "grant_invalid");
    bad(() => broker.createGrant(DRAFT, { teamId: "t", expertId: "x" } as never, "w1", "h"), "grant_subject");
    bad(() => broker.createGrant(DRAFT, { teamId: "t" }, "w9", "h"), "grant_work");
    bad(() => broker.createGrant(DRAFT, { teamId: "t" }, "w1", ""), "grant_hash");
  });

  it("the ready-made read-only grant: reads and safe fetches, every edit, command and outside effect held or refused", () => {
    const { broker, project } = kit();
    const id = broker.readOnlyGrant("w1", { expertId: "e1", missionId: "look" });
    expect(broker.readOnlyGrant("w1", { expertId: "e1", missionId: "look" })).toBe(id);
    expect(broker.get(id)).toMatchObject({ ...READ_ONLY_DRAFT, approvedRevisionHash: "read-only:v1" });
    broker.bindSession("s1", id);
    expect(broker.decideFor("s1", { kind: "read", targets: ["/usr/share/doc/x"], title: "", detail: null }).decision).toBe("allow");
    expect(broker.decideFor("s1", { kind: "fetch", targets: ["example.org"], title: "", detail: null }).decision).toBe("allow");
    expect(broker.decideFor("s1", { kind: "edit", targets: [join(project, "a.md")], title: "", detail: null }).decision).toBe("hold");
    expect(broker.decideFor("s1", command("ls")).decision).toBe("hold");
    expect(broker.decideFor("s1", { kind: "mcp", targets: ["gmail/send_email"], title: "", detail: null }).decision).toBe("deny");
  });

  it("revisions, pause / resume / revoke / exhaust / expire", () => {
    const { broker, setNow } = kit();
    const id = broker.createGrant(DRAFT, { teamId: "t" }, "w1", "h");
    const wider = broker.widen(id, { ...DRAFT, commands: { allow: ["npm test", "npm run build"] } });
    expect(wider).toMatchObject({ revision: 2, commands: { allow: ["npm test", "npm run build"] }, approvedRevisionHash: "h" });
    expect(broker.revisions(id).map((row) => [row.revision, row.draft.commands.allow.length, row.by])).toEqual([[1, 1, "gateway"], [2, 2, "person"]]);
    expect(broker.pause(id).state).toBe("paused");
    expect(broker.exhaust(id).state).toBe("exhausted");
    expect(broker.get(id)!.state).toBe("exhausted");
    expect(() => broker.resume(id)).toThrow(HttpError);
    expect(broker.revoke(id).state).toBe("revoked");
    expect(() => broker.widen(id, DRAFT)).toThrow(HttpError);
    expect(() => broker.revoke(id)).not.toThrow();
    const later = broker.createGrant({ ...DRAFT, budget: { ...DRAFT.budget, expiresAt: 5_000 } }, { teamId: "v" }, "w1", "h");
    expect(broker.get(later)!.state).toBe("active");
    setNow(5_000);
    expect(broker.get(later)!.state).toBe("expired");
  });
});

describe("the broker", () => {
  it("binds a conversation only to a grant of its own work; revoked: an ordinary conversation again", () => {
    const { broker, turn } = kit();
    const id = broker.createGrant(DRAFT, { teamId: "t" }, "w1", "h");
    turn.workId = "w2";
    expect(() => broker.bindSession("s1", id)).toThrow(/그 프로젝트의 대화에만/);
    turn.workId = "w1";
    expect(() => broker.bindSession("gone-1", id)).toThrow(HttpError);
    broker.bindSession("s1", id);
    expect(broker.governed("s1")).toBe(true);
    expect(broker.decideFor("s1", command("make deploy")).decision).toBe("hold");
    broker.revoke(id);
    expect(broker.governed("s1")).toBe(false);
    expect(broker.decideFor("s1", command("make deploy"))).toEqual({ decision: "ask" });
    expect(() => broker.bindSession("s2", id)).toThrow(/거둔/);
  });

  it("a conversation without a grant: `ask` and nothing recorded; unattended (kept across a restart): refused, recorded, one line", () => {
    const first = kit();
    expect(first.broker.concerns("s1")).toBe(false);
    expect(first.broker.decideFor("s1", command("ls"))).toEqual({ decision: "ask" });
    expect(first.broker.audit()).toEqual([]);
    first.broker.markUnattended("req-1");
    first.store.close();
    closers.splice(0, closers.length);
    const again = kit(first.dir);
    expect(again.broker.concerns("s1")).toBe(true);
    expect(again.broker.decideFor("s1", command("ls"))).toMatchObject({ decision: "deny", rule: "unattended" });
    expect(again.broker.audit().map((row) => [row.decision, row.rule, row.requestId])).toEqual([["deny", "unattended", "req-1"]]);
    expect(again.notices).toHaveLength(1);
    again.turn.requestId = "req-2";
    expect(again.broker.concerns("s1")).toBe(false);
  });

  it("holds of one turn fold into one: the callback once, one line counting them; a new turn is a new hold", () => {
    const { broker, notices, turn } = kit();
    broker.bindSession("s1", broker.createGrant(DRAFT, { teamId: "t" }, "w1", "h"));
    const fired: GrantHold[] = [];
    const stop = broker.onHold((hold) => fired.push(hold));
    broker.decideFor("s1", command("make a"));
    broker.decideFor("s1", command("make b SECRET-VALUE"));
    expect(fired).toHaveLength(1);
    expect(broker.held("s1")).toHaveLength(1);
    expect(broker.held("s1")[0]!.requests.map((request) => request.targets[0])).toEqual(["make a", "make b [숨김]"]);
    expect(notices.map((entry) => entry.id)).toEqual(["grant-hold:req-1", "grant-hold:req-1"]);
    expect(notices.at(-1)!.text).toContain("(이번 차례에 2건)");
    turn.requestId = "req-2";
    broker.decideFor("s1", command("make c"));
    expect(fired).toHaveLength(2);
    broker.clearHold("s1", "req-1");
    expect(broker.held("s1").map((hold) => hold.requestId)).toEqual(["req-2"]);
    stop();
    // The record keeps the scrubbed request, never the stored value.
    expect(JSON.stringify(broker.audit({ sessionId: "s1" }))).not.toContain("SECRET-VALUE");
  });

  it("이번만 허용 allows exactly that request once; an outside effect the grant asks about is asked, never allowed", () => {
    const { broker } = kit();
    broker.bindSession("s1", broker.createGrant({ ...DRAFT, commands: { allow: ["re:.*"] } }, { teamId: "t" }, "w1", "h"));
    expect(broker.decideFor("s1", command("make deploy", "/elsewhere")).decision).toBe("hold");
    broker.allowOnce("s1", command("make deploy", "/elsewhere"));
    expect(broker.decideFor("s1", command("make deploy", "/elsewhere"))).toMatchObject({ decision: "allow", rule: "once" });
    expect(broker.decideFor("s1", command("make deploy", "/elsewhere")).decision).toBe("hold");
    expect(broker.decideFor("s1", { kind: "mcp", targets: ["shop/purchase_item"], title: "", detail: null })).toEqual({ decision: "ask" });
    expect(broker.decideFor("s1", command("git push"))).toMatchObject({ decision: "deny", rule: "effect:publish" });
  });
});

describe("routes", () => {
  async function serve(broker: GrantBroker) {
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      handleGrants(broker, () => [], req, res, url).then((handled) => { if (!handled) { res.statusCode = 404; res.end("{}"); } }, (error: unknown) => {
        res.statusCode = error instanceof HttpError ? error.status : 500;
        res.end(JSON.stringify({ code: error instanceof HttpError ? error.code : "x" }));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise<void>((done) => server.close(() => done())));
    const port = (server.address() as { port: number }).port;
    return (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
  }

  it("read routes; pause / resume / revoke; no create, widen or bind route; a paired device changes nothing", async () => {
    const { broker } = kit();
    const id = broker.createGrant(DRAFT, { teamId: "t" }, "w1", "h");
    const call = await serve(broker);
    expect((await (await call("/api/grants?workId=w1")).json()).grants).toHaveLength(1);
    expect((await (await call(`/api/grants/${id}`)).json()).revisions).toHaveLength(1);
    expect((await call("/api/policy/audit")).status).toBe(200);
    expect((await call(`/api/grants/${id}/pause`, { method: "POST", headers: { "x-workbench-device": "phone" } })).status).toBe(403);
    expect((await (await call(`/api/grants/${id}/pause`, { method: "POST" })).json()).grant.state).toBe("paused");
    expect((await (await call(`/api/grants/${id}/resume`, { method: "POST" })).json()).grant.state).toBe("active");
    for (const [path, body] of [["/api/grants", DRAFT], [`/api/grants/${id}/widen`, DRAFT], [`/api/grants/${id}/bind`, { sessionId: "s" }], [`/api/grants/${id}/revisions`, DRAFT], ["/api/grants/rig/start", { sessionId: "s", draft: DRAFT }]] as const) {
      expect((await call(path, { method: "POST", body: JSON.stringify(body) })).status, path).toBe(404);
    }
    expect(broker.get(id)!.revision).toBe(1);
    expect((await (await call(`/api/grants/${id}/revoke`, { method: "POST" })).json()).grant.state).toBe("revoked");
  });
});

describe("전체 접근 under a grant", () => {
  it("is refused with one line and clamped to 자동; without a grant nothing changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "wb-grant-access-"));
    dirs.push(dir);
    const store = new Store(join(dir, "state.sqlite"));
    const manager = new SessionManager(store, new EventBus(), { hostId: "h", hostLabel: "시험", dataDir: dir, managedWorksDir: join(dir, "works") });
    const adapter: ProviderAdapter = { provider: "claude", init: async () => {}, status: () => emptyStatus("claude"), refreshStatus: async () => emptyStatus("claude"), login: async () => ({ url: null, message: "" }), send: async () => {}, interrupt: async () => {}, answerApproval: async () => false, shutdown: async () => {}, steer: async () => false };
    manager.registerAdapter(adapter);
    closers.push(async () => { await manager.shutdown(); store.close(); });
    const work = manager.createWork({ title: "팀 프로젝트" });
    const member = manager.createSession(work.id, { provider: "claude", access: "full" });
    const plain = manager.createSession(work.id, { provider: "claude", access: "full" });
    const governed = new Set([member.id]);
    manager.grantGate = (sessionId) => governed.has(sessionId);
    expect(manager.accessOf(manager.view.sessions.get(member.id)!)).toBe("auto");
    expect(manager.accessOf(manager.view.sessions.get(plain.id)!)).toBe("full");
    expect(() => manager.updateSession(member.id, { access: "full" })).toThrow(GRANT_NO_FULL);
    expect(manager.updateSession(plain.id, { access: "full" }).access).toBe("full");
    expect(manager.updateSession(member.id, { access: "ask" }).access).toBe("ask");
    // The broker's view of a conversation: its engine, work and folder; no running request.
    expect(manager.grantView(member.id)).toMatchObject({ provider: "claude", workId: work.id, requestId: null, actor: null });
  });
});
