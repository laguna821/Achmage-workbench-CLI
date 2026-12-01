import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GrantDraft, GrantSubject, ProposalRevision, Team, WorkbenchEvent } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { Pkm } from "../pkm.ts";
import { Projects } from "../project.ts";
import { SessionManager } from "../sessions.ts";
import { Store } from "../store.ts";
import { readDraft } from "./draft.ts";
import { provisionId } from "./hash.ts";
import { ProvisionFault, ProvisionService, type FaultPoint, type ProvisionHooks } from "./provision-service.ts";
import type { ProvisionStepName } from "@workbench/contracts";
import { draftJson } from "./test-kit.ts";

// A real gateway's records for provisioning tests (0.5.7 B3 / B4): the state database, the session manager and the
// project layer over one folder. `stop()` and `rig(dir)` again stand for the gateway dying and starting on the same
// database and folder: everything in memory is gone and read back from what was committed.

export const AT = Date.UTC(2026, 11, 1, 5, 0, 0);
const dirs: string[] = [];
const live: { stop: () => Promise<void> }[] = [];
export async function cleanProvisionRigs() {
  for (const rig of live.splice(0)) await rig.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function newDir() {
  const dir = mkdtempSync(join(tmpdir(), "wb-prov-"));
  dirs.push(dir);
  return dir;
}

/** Hooks of later units as stand-ins with their own memory (kept across a "restart", as their own tables would be). */
export function fakeHooks() {
  const grants = new Map<string, string>(), runs = new Map<string, string>();
  const calls = { grant: 0, run: 0, revoked: [] as string[] };
  const hooks: ProvisionHooks = {
    createGrant: (_draft: GrantDraft, subject: GrantSubject, _workId: string, hash: string) => {
      calls.grant += 1;
      const key = `${"teamId" in subject ? subject.teamId : ""}:${hash}`;
      if (!grants.has(key)) grants.set(key, `grant-${grants.size + 1}`);
      return grants.get(key)!;
    },
    revokeGrant: (grantId: string) => { calls.revoked.push(grantId); },
    startRun: (team: Team, revision: ProposalRevision) => {
      calls.run += 1;
      const key = `${team.id}:${revision.hash}`;
      if (!runs.has(key)) runs.set(key, `run-${runs.size + 1}`);
      return runs.get(key)!;
    },
  };
  return { hooks, grants, runs, calls };
}

export type Fault = { step: ProvisionStepName; point: FaultPoint } | null;

export function rig(dir: string, options: { fault?: Fault; hooks?: ProvisionHooks; retryMs?: number } = {}) {
  const store = new Store(join(dir, "state.sqlite"));
  const bus = new EventBus();
  const events: WorkbenchEvent[] = [];
  bus.subscribe((event) => { events.push(event); });
  const manager = new SessionManager(store, bus, { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), dataDir: join(dir, "data") });
  const pkm = new Pkm(store, bus, manager, { vaultDebounceMs: 30, dataDir: dir });
  const projects = new Projects(store, bus, manager, pkm);
  let fault = options.fault ?? null;
  const provisions = new ProvisionService({
    bots: store.bots, transaction: (run) => store.transaction(run), manager, projects, publish: (event) => bus.publish(event),
    hooks: options.hooks, retryMs: options.retryMs ?? 20,
    fault: (step, point) => {
      if (fault && fault.step === step && fault.point === point) { fault = null; throw new ProvisionFault(`fault at ${step}/${point}`); }
    },
  });
  manager.releasedMember = (session) => provisions.releasedFor(session);
  manager.teamsView = () => provisions.teams();
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    provisions.close();
    pkm.close();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await manager.finder.close();
    store.close();
  };
  const handle = { dir, store, bus, events, manager, pkm, projects, provisions, stop };
  live.push(handle);
  return handle;
}
export type Rig = ReturnType<typeof rig>;

/** A proposal approved at one revision, written straight into the store as the proposals unit would leave it. */
export function approved(r: Rig, input: { workId?: string | null; over?: Record<string, unknown> } = {}) {
  const workId = input.workId ?? null;
  const read = readDraft(draftJson({ ...(workId ? {} : { kind: "new_project", properties: { 분류: ["연구"], tags: ["hnmr"], 마감: ["2026-12-20"] } }), ...input.over }), { workId, scrub: (text) => text });
  if (!read.ok) throw new Error(read.errors.join("\n"));
  const id = randomUUID();
  r.store.bots.create({ id, workId, entrance: workId ? "team" : null, state: "interviewing", at: AT });
  const { revision } = r.store.bots.append(id, read.draft, [], { kind: "person" }, AT, () => undefined);
  r.store.bots.approve(id, revision.hash, provisionId(id, revision.hash), AT, () => undefined);
  return { id, hash: revision.hash, revision, provisionId: provisionId(id, revision.hash) };
}

/** An existing project with a note a person wrote (front matter, words, decisions, questions). */
export function personProject(r: Rig) {
  const cwd = join(r.dir, "HNMR");
  mkdirSync(cwd, { recursive: true });
  const work = r.manager.createWork({ title: "HNMR 재도전 준비", cwd });
  r.projects.setProperty(work.id, "tags", ["연구"]);
  r.projects.setBodyText(work.id, "# HNMR 재도전 준비\n\n목표: 수정 요청서를 완성한다.\n내가 쓴 메모 한 줄.\n", r.projects.note(work).revision);
  r.projects.addEntry(work.id, { section: "decision", text: "이번에는 요청서 준비까지만 한다" });
  r.projects.addEntry(work.id, { section: "question", text: "첨부 PDF를 누가 확인하나" });
  const path = r.projects.note(r.manager.view.works.get(work.id)!).path;
  return { work, path, text: readFileSync(path, "utf8") };
}

/** What exists for one operation: the counts AC-01 / AC-02 are about. */
export function counts(r: Rig, input: { title: string; provisionId: string }) {
  const works = [...r.manager.view.works.values()].filter((work) => work.title === input.title);
  const operation = r.store.bots.provisions.get(input.provisionId);
  const work = operation ? r.manager.view.works.get(operation.workId) : undefined;
  const note = work ? r.projects.note(work) : null;
  const headings = (note?.source ?? "").split(/\r?\n/).filter((line) => /^##\s+작전지도\s*$/.test(line)).length;
  const teams = operation ? r.store.bots.provisions.teams(operation.workId) : [];
  const members = [...r.manager.view.sessions.values()].filter((session) => session.teamMember && teams.some((team) => team.id === session.teamMember!.teamId));
  return { works: works.length, headings, teams: teams.length, members: members.length, state: operation?.state ?? null, workSessions: work ? [...r.manager.view.sessions.values()].filter((session) => session.workId === work.id).length : 0 };
}
