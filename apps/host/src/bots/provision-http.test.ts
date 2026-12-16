import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchEvent, ProviderStatus } from "@workbench/contracts";
import type { HttpError } from "../errors.ts";
import { readDraft } from "./draft.ts";
import { gatewayBots, type GatewayBots } from "./gateway.ts";
import { cleanProvisionRigs, counts, newDir, personProject, rig, AT, type Rig } from "./provision-kit.ts";
import { draftJson } from "./test-kit.ts";

// The routes of 0.5.7 B3 / B4 through the gateway's own wiring (gatewayBots): approving starts the provisioning; the same
// approval pressed twice — also at once — is one operation; a project with a team refuses another before approving;
// teams are listed and disbanded; a paired device is refused on every route; `bots.changed` names the team.

const open: { server: Server; bots: GatewayBots }[] = [];
afterEach(async () => {
  for (const { server, bots } of open.splice(0)) { bots.tool.close(); bots.provisions.close(); bots.runs.close(); bots.team.close(); await new Promise((done) => server.close(done)); }
  await cleanProvisionRigs();
});

/** A proposal with one revision, waiting for the person's approval. */
function offered(r: Rig, workId: string, over: Record<string, unknown> = {}, creatorSessionId?: string) {
  const read = readDraft(draftJson(over), { workId, scrub: (text) => text });
  if (!read.ok) throw new Error(read.errors.join("\n"));
  const id = randomUUID();
  r.store.bots.create({ id, workId, entrance: "team", creatorSessionId, state: "interviewing", at: AT });
  const { revision } = r.store.bots.append(id, { ...read.draft, openQuestions: [] }, [], { kind: "person" }, AT, () => undefined);
  return { id, hash: revision.hash };
}

async function serve(r: Rig) {
  const bots = gatewayBots({ dataDir: join(r.dir, "data"), store: r.store, bus: r.bus, manager: r.manager, projects: r.projects, scrub: (text) => text, hide: () => undefined });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    bots.http(req, res, url).then((handled) => { if (!handled) { res.writeHead(404); res.end(); } }, (error: unknown) => {
      const e = error as HttpError;
      res.writeHead(e.status ?? 500, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: e.code, message: e.message }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push({ server, bots });
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, unknown> & { provision?: Record<string, unknown> } };
  };
  return { bots, call };
}

describe("/api/bots provisioning and teams", () => {
  it("reviews the exact owner plan, persists the chosen members before starting, and can replay a lost response", async () => {
    const r = rig(newDir());
    const { work } = personProject(r);
    const { bots, call } = await serve(r);
    vi.spyOn(r.manager, "engineStatus").mockImplementation(provider => ({ provider, installed: true, loggedIn: true, models: [{ id: provider + "-fixture", label: provider, efforts: ["high"], defaultEffort: "high", isDefault: true, description: null }] }) as ProviderStatus);
    const p = offered(r, work.id, {}, "owner-creator");
    const route = `/api/bots/proposals/${p.id}`;
    const base = r.store.bots.current(p.id)!.revision;
    const options = await call("GET", route + "/review-options?hash=" + p.hash);
    expect(options.body.engines).toHaveLength(3);
    expect(bots.provisions.teams(work.id)).toHaveLength(0);
    const roles = base.roles.map((role, i) => ({ key: "m" + i, source: role.name, name: role.name + " 담당", provider: i === 0 ? "codex" : "gemini", duty: role.duty, leaves: role.leaves,
      access: i === 0 ? "plan" : "inherit", writePaths: i === 0 ? ["검토.md"] : null, browser: i !== 0, model: (i === 0 ? "codex" : "gemini") + "-fixture", effort: "high", instructions: "개별 지시 " + i }));
    const review = { localAccess: true, instructions: "공통 검토 기준", roles, assignments: base.steps.map(step => roles.find(r => r.source === step.role)!.key) };
    const body = { hash: p.hash, review };
    expect((await call("POST", route + "/start-review", body, { "x-workbench-device": "phone" })).status).toBe(403);
    expect((await call("POST", route + "/start-review", { ...body, review: { ...review, assignments: [] } })).status).toBe(400);
    expect(r.store.bots.revisions(p.id)).toHaveLength(1);
    const [first, duplicate] = await Promise.all([call("POST", route + "/start-review", body), call("POST", route + "/start-review", body)]);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(duplicate.body.provisionId).toBe(first.body.provisionId);
    const [team] = bots.provisions.teams(work.id);
    expect(bots.provisions.teams(work.id)).toHaveLength(1);
    expect(team?.localAccess).toBe(true);
    expect(r.store.bots.revisions(p.id)).toHaveLength(2);
    expect(r.manager.view.sessions.get(team!.members[0]!.sessionId!)).toMatchObject({ provider: "codex", model: "codex-fixture", effort: "high", browser: false });
    expect(team!.members[0]).toMatchObject({ commonInstructions: review.instructions, startSettings: { access: "plan", writePaths: ["검토.md"], instructions: "개별 지시 0" } });
    expect(team!.members[1]?.provider).toBe("gemini");
    const change = { memberId: team!.members[0]!.id, access: "inherit", revision: team!.revision };
    expect((await call("POST", "/api/bots/teams/" + team!.id + "/access", change, { "x-workbench-device": "phone" })).status).toBe(403);
    expect((await call("POST", "/api/bots/teams/" + team!.id + "/access", change)).status).toBe(200);
    expect(bots.provisions.team(team!.id).members[0]?.accessOverride).toBe("inherit");
    expect((await call("POST", "/api/bots/teams/" + team!.id + "/access", change)).status).toBe(409);
    const approved = r.store.bots.current(p.id)!.revision;
    expect(approved.hash).not.toBe(p.hash);
    expect(approved.steps[0]?.role).toBe(roles[0]?.name);
    expect(approved.startReview?.baseHash).toBe(p.hash);
    expect((await call("POST", route + "/start-review", { ...body, review: { ...review, instructions: "다른 지시" } })).status).toBe(409);
  });
  it("records owner-selected access before the first run, and can change it without restarting or replacing the team", async () => {
    const r = rig(newDir());
    const { work } = personProject(r);
    const { bots, call } = await serve(r);
    const p = offered(r, work.id, {}, "local-creator");
    const approved = await call("POST", `/api/bots/proposals/${p.id}/approve`, { hash: p.hash, localAccess: true });
    expect(approved.body.provision).toMatchObject({ state: "completed" });
    expect(approved.status).toBe(200);
    const team = bots.provisions.teams(work.id)[0]!;
    expect(team.localAccess).toBe(true);
    const route = `/api/bots/teams/${team.id}/access`;
    const change = { revision: team.revision, localAccess: false };
    expect((await call("POST", route, change, { "x-workbench-device": "phone" })).status).toBe(403);
    expect((await call("POST", route, change)).status).toBe(200);
    expect(bots.provisions.team(team.id).localAccess).toBeFalsy();
    expect((await call("POST", route, { revision: team.revision, localAccess: true })).status).toBe(409);
    expect(bots.provisions.team(team.id).members).toEqual(team.members);
  });

  it("keeps the selected access all the way from the plan card HTTP request to the active team (from the PC and from a paired phone)", async () => {
    const r = rig(newDir());
    const { work } = personProject(r);
    const { bots, call } = await serve(r);
    const p = offered(r, work.id, {}, "owner-creator");
    const list = await bots.cards.list();
    const card = list.cards.find((entry) => entry.subject.proposalId === p.id)!;
    const route = `/api/bots/cards/${encodeURIComponent(card.id)}/decide`;
    const choice = { choiceId: "approve", revision: card.revision, localAccess: true };
    // 0.6.4 E3 (changed deliberately): a paired phone's card chooses the access too — the phone commands as the PC.
    expect((await call("POST", route, { ...choice, localAccess: false }, { "x-workbench-device": "paired-phone" })).status).toBe(200);
    expect(bots.provisions.teams(work.id)[0]).toMatchObject({ state: "active" });
    expect(bots.provisions.teams(work.id)[0]!.localAccess).toBeFalsy();
    // The same card again from the PC answers the first decision (nothing is made twice).
    expect((await call("POST", route, choice)).status).toBe(200);
    expect(bots.provisions.teams(work.id)).toHaveLength(1);
  });

  it("approve starts it; pressed again and twice at once it is the same operation; the team is listed and disbanded", async () => {
    const r = rig(newDir());
    const { work } = personProject(r);
    const { call } = await serve(r);
    const p = offered(r, work.id);
    const [a, b] = await Promise.all([call("POST", `/api/bots/proposals/${p.id}/approve`, { hash: p.hash }), call("POST", `/api/bots/proposals/${p.id}/approve`, { hash: p.hash })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.provision).toMatchObject({ state: "completed", workId: work.id });
    expect(b.body.provision!.id).toBe(a.body.provision!.id);
    expect(a.body.provisionProblem).toBeNull();
    const again = await call("POST", `/api/bots/proposals/${p.id}/approve`, { hash: p.hash });
    expect(again.body.provision!.id).toBe(a.body.provision!.id);
    expect((await call("POST", `/api/bots/proposals/${p.id}/provision`, {})).body.id).toBe(a.body.provision!.id);
    const provisionId = String(a.body.provision!.id);
    expect(counts(r, { title: "HNMR 재도전 준비", provisionId })).toEqual({ works: 1, headings: 1, teams: 1, members: 2, state: "completed", workSessions: 2 });
    expect((await call("GET", `/api/bots/provisions/${provisionId}`)).body).toMatchObject({ id: provisionId, state: "completed" });
    expect(r.store.bots.get(p.id)!.state).toBe("active");

    const teams = await call("GET", `/api/bots/teams?workId=${work.id}`);
    const list = teams.body as unknown as { id: string; state: string }[];
    expect(list.map((team) => team.state)).toEqual(["active"]);
    expect((await call("GET", `/api/bots/teams/${list[0]!.id}`)).body).toMatchObject({ id: list[0]!.id });

    // A second team for the same project: refused before approving, with the first team's name.
    const q = offered(r, work.id, { title: "두 번째 팀" });
    const refused = await call("POST", `/api/bots/proposals/${q.id}/approve`, { hash: q.hash });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "team_exists", message: expect.stringContaining("HNMR 수정 요청서 준비 팀") });
    expect(r.store.bots.get(q.id)!.state).toBe("interviewing");

    const events: WorkbenchEvent[] = [];
    r.bus.subscribe((event) => { events.push(event); });
    const disbanded = await call("POST", `/api/bots/teams/${list[0]!.id}/disband`, {});
    expect(disbanded.body).toMatchObject({ state: "disbanded" });
    expect(events).toContainEqual(expect.objectContaining({ type: "bots.changed", teamId: list[0]!.id, workId: work.id }));
    expect((await call("GET", `/api/bots/provisions/nope`)).status).toBe(404);
    expect((await call("GET", `/api/bots/teams/nope`)).status).toBe(404);
  });

  it("refuses a paired device on the provisioning and team routes", async () => {
    const r = rig(newDir());
    const { call } = await serve(r);
    const device = { "x-workbench-device": "phone-1" };
    for (const [method, path] of [["GET", "/api/bots/teams"], ["POST", "/api/bots/teams/t/disband"], ["GET", "/api/bots/provisions/x"], ["POST", "/api/bots/provisions/x/retry"], ["POST", "/api/bots/proposals/p/provision"]] as const) {
      expect((await call(method, path, method === "POST" ? {} : undefined, device)).status).toBe(403);
    }
  });
});
