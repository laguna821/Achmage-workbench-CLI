import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANDIDATE_LIMIT, ROLE_NOTE_WARNING, type HandonView, type ProposalRevision, type WorkflowStep } from "@workbench/contracts";
import { redact } from "../channels/redact.ts";
import { ExpertService } from "./experts.ts";
import { assemble } from "./bundle-export.ts";
import { HandonService } from "./bundle-service.ts";
import { readZip } from "./bundle-zip.ts";
import { Gaps } from "./gaps-service.ts";
import { handleBots } from "./http.ts";
import { LedgerService } from "./ledger-service.ts";
import { AT, approved, cleanProvisionRigs, newDir, personProject } from "./provision-kit.ts";
import { RUN_WAITS_FOR_REQUEST } from "./provision-service.ts";
import { runRig, type RunRig } from "./run-kit.ts";
import { facts } from "./test-kit.ts";
import { provisionId } from "./hash.ts";
import { UserViews } from "./userview-service.ts";
import { handoverPath } from "./run-text.ts";

// 0.5.8 unit 55b on a real gateway's records (two of them, separate data folders): HC-20 generated (give → receive on a
// fresh folder → approve → one request line in the user's view → the run with stand-in engines), the view is not access
// control, E3 by rule with nothing written by itself. Every time is the kits' injected clock.

const MIN = 60_000;
const kits: RunRig[] = [];
const ledgers: LedgerService[] = [];
afterEach(async () => { for (const ledger of ledgers.splice(0)) ledger.close(); for (const kit of kits.splice(0)) kit.runs.close(); await cleanProvisionRigs(); });

function side(dir = newDir(), fault?: (point: "created") => void) {
  const clock = { now: AT + 10 * MIN };
  const t = runRig(dir, { clock });
  kits.push(t);
  // As bundle-wire.ts does: a team that came in a bundle waits for its first request.
  const startRun = t.provisions.hooks.startRun!;
  const experts = new ExpertService({ manager: t.manager, store: t.store.experts, dataDir: join(dir, "data"), bus: t.bus });
  const handon: HandonService = new HandonService({
    store: t.store.handon, bots: t.store.bots, teams: (workId) => t.provisions.teams(workId), works: () => t.manager.view.works,
    experts: { create: (input, id) => experts.create(input, id), view: (id) => experts.view(id), nameTaken: (name) => experts.list().some((expert) => expert.name === name),
      profile: () => null, missions: () => 0, talks: () => 0, frequency: () => null }, facts: facts(), transaction: (change) => t.store.transaction(change), ...(fault ? { fault } : {}),
    plan: (_id, revision) => `## 작전지도\n${revision.title}`, defaultProvider: () => "claude", scrub: (text) => redact(text).split(STORED).join("[저장한 값]"), dataDir: join(dir, "data"),
    home: dir, user: "achperson", publish: (event) => t.bus.publish(event), now: () => clock.now,
  });
  t.provisions.hooks.startRun = (team, revision) => (handon.receivedOf(team.proposalId) ? null : startRun(team, revision));
  const views = new UserViews({
    store: t.store.handon, bots: t.store.bots, teams: (workId) => t.provisions.teams(workId), runs: { runs: (workId) => t.runs.runs(workId), startRun: (team, revision, request, proposalId) => t.runs.startRun(team, revision, request, proposalId) },
    works: () => t.manager.view.works, experts: null, send: async () => undefined,
    received: { byProposal: (id) => handon.receivedOf(id), byExpert: (id) => t.store.handon.byExpert(id) }, publish: (event) => t.bus.publish(event), now: () => clock.now,
  });
  const ledger = new LedgerService({
    store: t.store.ledger, bots: t.store.bots, cards: t.store.cards, grants: t.store.grants, team: (id) => t.store.bots.provisions.team(id), works: () => t.manager.view.works,
    notes: { read: (work) => t.projects.note(work, true), write: (workId, summary, span, revision) => t.projects.writePlanSpan(workId, summary, span, revision) },
    publish: (event) => t.bus.publish(event), subscribe: (listener) => t.bus.subscribe(listener), now: () => clock.now, retryMs: 20,
  });
  ledgers.push(ledger);
  const gaps = new Gaps({ store: t.store.handon, runs: (workId) => t.runs.runs(workId), ledger: (runId) => ledger.runLedger(runId), works: () => t.manager.view.works, receivedOf: (id) => handon.receivedOf(id), now: () => clock.now, dayOf: () => "날" });
  return Object.assign(t, { handon, views, gaps, clock });
}
type Side = ReturnType<typeof side>;

/** A value the giver keeps in the 비밀 보관함 (built at run time: no credential-shaped literal in this file). */
const STORED = ["kept", "value", String(7 * 6)].join("-");
const TOKEN = ["sk-", "proj-", "Q".repeat(24)].join("");

const ROLES = [
  { name: "자료 점검", provider: "claude", duty: "업체 회신과 요청표를 대조합니다", reads: "자료/회신.pdf, 요청표", skills: [], leaves: "대조표 한 장", when: "팀을 만든 직후", humanDecides: "빠진 항목을 넣을지", linksTo: "검토에게 넘깁니다" },
  { name: "검토", provider: "codex", duty: "대조표가 맞는지 봅니다", reads: "대조표", skills: [], leaves: "검토 의견", when: "대조표가 나온 뒤", humanDecides: "의견을 받아들일지", linksTo: "자료 점검에게 돌려줍니다" },
];
const STEPS = [
  { seq: 1, role: "자료 점검", kind: "work", instruction: "회신과 요청표를 대조합니다", handsOver: ["대조표"], nature: "criteria", why: "빠진 항목을 막으려고" },
  { seq: 2, role: "검토", kind: "review", instruction: "대조표의 근거를 확인합니다", handsOver: ["검토 의견"], nature: "judgement", why: "틀린 근거가 넘어가는 것을 막으려고" },
];

/** The giver's plan variants (generated): uses, a third role, a rule step with a command, the giver's wide grant. */
const VARIANTS = [
  { name: "plain", over: {} },
  { name: "once, wide grant", over: { use: "once", grant: { files: { write: ["/srv/shared/out"], read: "anywhere" }, commands: { allow: ["git push", "re:.*"] }, network: { fetch: ["example.org"] }, tools: ["workbench-peers", "credential:mail"], effects: { send_email: "ask" } } } },
  { name: "handed, command rule step", over: { use: "handed", grant: { commands: { allow: ["pandoc"] } }, steps: [...STEPS, { seq: 3, role: "자료 점검", kind: "work", instruction: "DOCX로 바꿉니다", handsOver: ["요청서.docx"], nature: "rule", why: "꼴을 맞추려고", tool: { kind: "command", line: "pandoc 요청서.md -o 요청서.docx" } }] } },
  { name: "repeated, three roles", over: { use: "repeated", roles: [...ROLES, { ...ROLES[0], name: "정리", duty: "결과를 정리합니다" }], steps: [...STEPS, { seq: 3, role: "정리", kind: "work", instruction: "결과를 정리합니다", handsOver: ["정리본"] }] } },
] as const;

/** The giver: a project with an approved plan (one step's words name a path inside, one outside, and the stored value). */
async function giver(variant: (typeof VARIANTS)[number]) {
  const g = side();
  const project = personProject(g);
  const words = { steps: (("steps" in variant.over ? variant.over.steps : STEPS) as unknown as Record<string, unknown>[]).map((step, index) => (index === 0 ? { ...step, instruction: `${project.work.cwd}/자료/회신.pdf 를 대조합니다. ${g.dir}/개인/메모.md 는 보지 않습니다` } : step)) };
  const p = approved(g, { workId: project.work.id, over: { roles: ROLES, openQuestions: [{ id: "end", text: "어디까지?", answer: `요청서까지 ${STORED}` }], ...variant.over, ...words } });
  await g.provisions.start(p.id);
  await g.settle();
  return { g, project, p };
}

const pathLike = /(^|[\s"'(])(\/[A-Za-z][^\s]*|~\/|[A-Za-z]:\\)/m;

describe("HC-20 (generated): a bundle given and received comes in without a grant and runs from one request line", () => {
  it.each(VARIANTS)("$name", async (variant) => {
    const { g, project, p } = await giver(variant);
    // Giving: the summary, then exactly those bytes.
    const shown = g.handon.preview({ kind: "team", workId: project.work.id });
    expect(shown.blocked).toEqual([]);
    expect(shown.token).toBeTruthy();
    expect(shown.leftOut.map((entry) => entry.what)).toEqual(expect.arrayContaining(["허락 범위", "정할 것과 그 답", "1단계 · 할 일의 경로 「" + `${g.dir}/개인/메모.md」`]));
    const file = g.handon.file(shown.token!);
    expect(file.bytes.length).toBe(shown.bytes);
    const text = readZip(file.bytes).map((entry) => entry.data.toString("utf8")).join("\n");
    // No grant, no credential-shaped string, no stored value, no absolute or home path, no memory, no ids of this machine.
    for (const word of ["git push", "re:.*", "credential:mail", "/srv/shared", "example.org", "workbench-peers"]) expect(text).not.toContain(word);
    expect(redact(text)).toBe(text);
    expect(text).not.toContain(STORED);
    expect(text).not.toMatch(pathLike);
    expect(text).not.toContain(g.dir);
    for (const id of [p.id, p.hash, project.work.id, ...[...g.manager.view.sessions.keys()]]) expect(text).not.toContain(id);
    expect(text).toContain("./자료/회신.pdf");

    // Receiving on a fresh folder.
    const r = side();
    const preview = await r.handon.importPreview(file.bytes);
    expect(preview.roleNotes.map((note) => note.name)).toEqual(ROLES.map((role) => role.name).concat("roles" in variant.over ? ["정리"] : []));
    expect(preview.roleNotes[0]!.text).toContain("맡은 책임: 업체 회신과 요청표를 대조합니다");
    expect(ROLE_NOTE_WARNING).toBe("이 글은 팀원에게 지시가 됩니다. 읽어 보세요");
    expect(preview.needs.some((need) => need.kind === "engine")).toBe(true);
    expect(r.store.bots.list()).toHaveLength(0); // a preview makes nothing
    const accepted = r.handon.accept(preview.token);
    const revision = r.store.bots.current(accepted.proposalId!)!.revision as ProposalRevision;
    expect(r.store.bots.record(accepted.proposalId!)!.state).toBe("offered");
    expect(r.store.grants.list()).toEqual([]); // no grant came in
    expect(revision.by).toEqual({ kind: "person" });
    expect(revision.openQuestions).toEqual([]);
    expect(revision.grant.files).toEqual({ write: "project", read: "project" });
    expect(revision.grant.network.fetch).toBe("none");
    expect(revision.grant.commands.allow).toEqual([]);
    // The received file is kept read-only by its hash (「받은 그대로」).
    const kept = join(r.dir, "data", "received", `${preview.sha256}.zip`);
    expect(readFileSync(kept).equals(file.bytes)).toBe(true);
    expect(statSync(kept).mode & 0o222).toBe(0);
    expect(r.handon.receivedMain(accepted.received.id).text).toBe(preview.main);
    // The same press twice: the same proposal.
    expect(r.store.bots.list()).toHaveLength(1);

    // The receiver approves it themselves (the 0.5.7 path, bound to the hash) — the team is made, no run starts.
    r.store.bots.approve(accepted.proposalId!, accepted.hash!, provisionId(accepted.proposalId!, accepted.hash!), r.clock.now, () => undefined);
    const operation = await r.provisions.start(accepted.proposalId!);
    await r.settle();
    expect(operation.runId ?? null).toBeNull();
    expect(r.store.bots.provisions.get(operation.id)!.steps.find((step) => step.name === "run")!.detail).toBe(RUN_WAITS_FOR_REQUEST);
    const workId = operation.workId;
    expect(r.runs.runs(workId)).toEqual([]);
    // It opens in the user's view; one request line runs the approved plan.
    const user = r.views.teamView(workId);
    expect(user).toMatchObject({ view: "user", chosen: false, canRequest: true, runId: null, progress: "아직 맡긴 일이 없습니다." });
    expect(user.received?.sha256).toBe(preview.sha256);
    expect(user.example.startsWith("예: ")).toBe(true);
    const started = r.views.requestTeam(workId, "이번 주 회신 세 건으로 요청표를 맞춰 주세요", "pc");
    await r.settle();
    const run = r.runs.run(started.runId!);
    expect(run.request).toMatchObject({ text: "이번 주 회신 세 건으로 요청표를 맞춰 주세요", place: "pc" });
    expect(run.revisionHash).toBe(accepted.hash);
    expect(r.sent[0]!.text).toContain("사람이 맡긴 일(이번 일감에 사람이 쓴 말): 이번 주 회신 세 건으로 요청표를 맞춰 주세요");
    expect(r.views.teamView(workId)).toMatchObject({ canRequest: false, runId: run.id });
    // Stand-in members finish the steps.
    for (const step of [...run.steps].sort((a, b) => a.seq - b.seq)) {
      const now = r.runs.run(run.id).steps.find((entry) => entry.id === step.id)!;
      const sessionId = now.sessionId!;
      if (now.kind === "work") { await memberDone(r, run.id, now.id); continue; }
      await r.runs.verdict(sessionId, { pass: true, note: null, met: [], unmet: [], evidence: [] });
      await r.end(sessionId, r.sent.filter((entry) => entry.sessionId === sessionId).at(-1)!.commandId);
    }
    expect(r.runs.run(run.id).steps.every((step) => step.state === "verified")).toBe(true);
    expect(r.views.teamView(workId).progress).toMatch(/^(마쳤습니다|.*단계)/);
  });
});

it("recovers a received expert with its original file and no scheduled work after an interruption", async () => {
  const dir = newDir();
  const file = assemble({ kind: "expert", expert: { name: "논문 검토", keeps: "연구 질문", role: "근거를 묻습니다", provider: "claude", skills: [], starter: null, talkFrequency: "weekly" } });
  const original = side(dir, () => { throw new Error("interrupted"); });
  const preview = await original.handon.importPreview(file.bytes);
  expect(() => original.handon.accept(preview.token)).toThrow("interrupted");
  const intent = original.store.handon.receivedList()[0]!;
  expect(intent).toMatchObject({ state: "received", sha256: preview.sha256 });
  expect(original.store.experts.list()).toHaveLength(1);
  const recovered = side(dir);
  const shown = await recovered.handon.importPreview(file.bytes);
  const result = recovered.handon.accept(shown.token);
  expect(result.received).toMatchObject({ id: intent.id, state: "made", expertId: intent.expertId });
  expect(recovered.handon.receivedMain(intent.id).text).toBe(preview.main);
  expect(recovered.store.experts.list()).toHaveLength(1);
  expect(recovered.store.missions.list(intent.expertId!)).toEqual([]);
  expect(recovered.store.grants.list()).toEqual([]);
});

it.each(["reservation", "staging", "folder"] as const)("resumes the same recipient resources after stopping at the %s", async (point) => {
  const dir = newDir(), first = side(dir);
  const name = "Journal Editor", root = join(dir, "data", "experts"), personal = join(root, "journal-editor");
  const originalProfile = first.manager.profiles.save({ name, provider: "codex", model: "personal", effort: null, access: "ask", instructions: "내 역할" });
  mkdirSync(personal, { recursive: true });
  writeFileSync(join(personal, "역할.md"), "내가 만든 폴더");
  const file = assemble({ kind: "expert", expert: { name, keeps: "근거", role: "인용을 검토합니다.", provider: "claude", skills: [], starter: null, talkFrequency: null } });
  const preview = await first.handon.importPreview(file.bytes);
  if (point !== "folder") {
    const commit = first.store.experts.atomically.bind(first.store.experts);
    vi.spyOn(first.store.experts, "atomically").mockImplementationOnce((operation) => { commit(operation); throw new Error("interrupted"); });
  } else {
    vi.spyOn(first.store.experts, "put").mockImplementationOnce(() => { throw new Error("interrupted"); });
  }
  expect(() => first.handon.accept(preview.token)).toThrow("interrupted");
  const intent = first.store.handon.receivedList()[0]!, id = intent.expertId!;
  expect(first.store.experts.get(id)).toBeNull();
  const reserved = first.store.experts.creation(id)!.expert;
  expect(reserved.slug).toBe("journal-editor-2");
  const folder = join(root, reserved.slug);
  expect(existsSync(folder)).toBe(point === "folder");
  if (point === "staging") {
    const staging = join(root, `.pending-${reserved.profileId}`);
    mkdirSync(staging);
    writeFileSync(join(staging, `.workbench-expert-${reserved.profileId}`), "");
    writeFileSync(join(staging, "역할.md"), "인용을 검토합니다. 수신자가 보완한 역할입니다.\n");
  }
  if (point === "folder") writeFileSync(join(folder, "기억.md"), "# 수신자가 직접 적은 기억\n- 내 메모\n");
  await first.stopAll();

  const restarted = side(dir);
  const again = await restarted.handon.importPreview(file.bytes);
  const result = restarted.handon.accept(again.token);
  expect(result.received).toMatchObject({ id: intent.id, state: "made", expertId: id, workId: reserved.homeWorkId });
  expect(restarted.store.experts.list().map(({ expert }) => [expert.id, expert.profileId, expert.slug])).toEqual([[id, reserved.profileId, reserved.slug]]);
  expect(restarted.store.experts.creation(id)).toBeNull();
  expect(restarted.manager.profiles.list().filter((p) => p.name === name).map((p) => p.id)).toEqual([originalProfile.id, reserved.profileId]);
  expect(restarted.manager.profiles.get(originalProfile.id)).toEqual(originalProfile);
  expect([...restarted.manager.view.works.values()].filter((work) => work.expertHome?.expertId === id).map((work) => work.id)).toEqual([reserved.homeWorkId]);
  expect(readdirSync(root).sort()).toEqual(["journal-editor", "journal-editor-2"]);
  expect(readFileSync(join(personal, "역할.md"), "utf8")).toBe("내가 만든 폴더");
  expect(readFileSync(join(folder, "역할.md"), "utf8")).toContain("인용을 검토합니다.");
  if (point === "staging") expect(readFileSync(join(folder, "역할.md"), "utf8")).toContain("수신자가 보완한 역할");
  if (point === "folder") expect(readFileSync(join(folder, "기억.md"), "utf8")).toContain("수신자가 직접 적은 기억");
});

it("leaves a different directory placed at an interrupted expert's reserved path intact", async () => {
  const dir = newDir(), first = side(dir);
  const file = assemble({ kind: "expert", expert: { name: "Editor", keeps: "근거", role: "검토합니다.", provider: null, skills: [], starter: null, talkFrequency: null } });
  const preview = await first.handon.importPreview(file.bytes);
  vi.spyOn(first.store.experts, "put").mockImplementationOnce(() => { throw new Error("interrupted"); });
  expect(() => first.handon.accept(preview.token)).toThrow("interrupted");
  const intent = first.store.handon.receivedList()[0]!;
  await first.stopAll();
  const reserved = join(dir, "data", "experts", "editor"), moved = join(dir, "received-folder");
  renameSync(reserved, moved);
  mkdirSync(reserved);
  writeFileSync(join(reserved, "역할.md"), "개인 문서");

  const restarted = side(dir);
  const again = await restarted.handon.importPreview(file.bytes);
  expect(() => restarted.handon.accept(again.token)).toThrow(/예약한 경로/);
  expect(restarted.store.experts.list()).toHaveLength(0);
  expect(readdirSync(reserved)).toEqual(["역할.md"]);
  expect(readFileSync(join(reserved, "역할.md"), "utf8")).toBe("개인 문서");
  renameSync(reserved, join(dir, "personal-folder"));
  renameSync(moved, reserved);
  expect(restarted.handon.accept(again.token).received).toMatchObject({ id: intent.id, state: "made", expertId: intent.expertId });
});

it.each(["reservation", "home"] as const)("retries a rejected %s write in the same gateway without a phantom work", async (point) => {
  const dir = newDir(), receiving = side(dir);
  const file = assemble({ kind: "expert", expert: { name: "Reviewer", keeps: "근거", role: "검토합니다.", provider: null, skills: [], starter: null, talkFrequency: null } });
  const preview = await receiving.handon.importPreview(file.bytes);
  const before = receiving.manager.profiles.list();
  if (point === "reservation") {
    const insert = receiving.store.experts.reserveCreation.bind(receiving.store.experts);
    vi.spyOn(receiving.store.experts, "reserveCreation").mockImplementationOnce((plan) => { insert(plan); throw new Error("write rejected"); });
  } else {
    vi.spyOn(receiving.store, "saveWork").mockImplementationOnce(() => { throw new Error("write rejected"); });
  }
  expect(() => receiving.handon.accept(preview.token)).toThrow("write rejected");
  const intent = receiving.store.handon.receivedList()[0]!, id = intent.expertId!;
  expect([...receiving.manager.view.works.values()].filter((w) => w.expertHome)).toEqual([]);
  expect(receiving.store.works().filter((w) => w.expertHome)).toEqual([]);
  expect(receiving.events.filter((event) => event.type === "work.upserted")).toEqual([]);
  if (point === "reservation") {
    expect(receiving.store.experts.creation(id)).toBeNull();
    expect(receiving.manager.profiles.list()).toEqual(before);
    expect(receiving.store.workspaces()).toEqual([]);
    expect(existsSync(join(dir, "data", "experts", "reviewer"))).toBe(false);
  }

  const completed = receiving.handon.accept(preview.token);
  const expert = receiving.store.experts.get(id)!.expert;
  expect(completed.received).toMatchObject({ id: intent.id, state: "made", workId: expert.homeWorkId });
  const home = receiving.manager.view.works.get(expert.homeWorkId)!;
  expect(home).toMatchObject({ id: expert.homeWorkId, expertHome: { expertId: id } });
  expect(receiving.store.works().filter((w) => w.expertHome)).toEqual([home]);
  expect(receiving.store.workspaces().filter((w) => w.workId === home.id)).toHaveLength(1);
  expect(receiving.events.filter((event) => event.type === "work.upserted")).toHaveLength(1);
  expect(receiving.manager.profiles.list().filter((p) => p.name === "Reviewer").map((p) => p.id)).toEqual([expert.profileId]);
});

it("checks the recorded fingerprint when opening or accepting a previously received original", async () => {
  const dir = newDir();
  const receiver = side(dir);
  const { g, project } = await giver(VARIANTS[0]);
  const outgoing = g.handon.preview({ kind: "team", workId: project.work.id });
  const offered = await receiver.handon.importPreview(g.handon.file(outgoing.token!).bytes);
  const accepted = receiver.handon.accept(offered.token);
  const replacement = assemble({ kind: "expert", expert: { name: "검수", keeps: "판 확인", role: "문서를 읽습니다", provider: null, skills: [], starter: null, talkFrequency: null } });
  const kept = join(dir, "data", "received", `${offered.sha256}.zip`);
  chmodSync(kept, 0o600);
  writeFileSync(kept, replacement.bytes);
  expect(() => receiver.handon.receivedMain(accepted.received.id)).toThrow(/받은 원본/);
  expect(() => receiver.handon.accept(offered.token)).toThrow(/받은 원본/);
});

it("pins the team tile, exported bytes and next request to each recipient's own approved plan", async () => {
  const { g, project, p } = await giver(VARIANTS[0]);
  const id = project.work.id;
  const team = g.provisions.teams(id)[0]!;
  const previous = g.runs.runs(id)[0]!;
  for (const step of previous.steps) {
    if (step.kind === "work") await memberDone(g, previous.id, step.id);
    else {
      await g.runs.verdict(step.sessionId!, { pass: true, note: null, met: [], unmet: [], evidence: [] });
      await g.end(step.sessionId!, g.sent.filter((sent) => sent.sessionId === step.sessionId).at(-1)!.commandId);
    }
  }
  await g.runs.end(previous.id);
  const amend = approved(g, { workId: id, over: { title: "고친 기준으로 검토", roles: ROLES, steps: STEPS } });
  g.store.bots.provisions.saveTeam({ ...team, plan: { proposalId: amend.id, hash: amend.hash, at: g.clock.now } });
  expect(g.views.teamView(id)).toMatchObject({ title: amend.revision.title, plan: { hash: amend.hash } });
  const shown = g.handon.preview({ kind: "team", workId: id });
  const receiver = side();
  const imported = await receiver.handon.importPreview(g.handon.file(shown.token!).bytes);
  expect(imported.title).toBe(amend.revision.title);
  const accepted = receiver.handon.accept(imported.token);
  receiver.store.bots.approve(accepted.proposalId!, accepted.hash!, provisionId(accepted.proposalId!, accepted.hash!), receiver.clock.now, () => undefined);
  const copy = await receiver.provisions.start(accepted.proposalId!);
  await receiver.settle();
  const local = approved(receiver, { workId: copy.workId, over: { title: "우리 연구실의 기준", roles: ROLES, steps: STEPS } });
  receiver.store.bots.provisions.saveTeam({ ...receiver.provisions.teams(copy.workId)[0]!, plan: { proposalId: local.id, hash: local.hash, at: receiver.clock.now } });
  expect(receiver.handon.receivedMain(accepted.received.id).text).toBe(imported.main);
  const left = g.views.requestTeam(id, "두 번째 일감", "pc");
  const right = receiver.views.requestTeam(copy.workId, "받은 쪽의 첫 일감", "pc");
  expect(g.runs.run(left.runId!)).toMatchObject({ proposalId: amend.id, revisionHash: amend.hash });
  expect(receiver.runs.run(right.runId!)).toMatchObject({ proposalId: local.id, revisionHash: local.hash });
  expect(g.runs.run(previous.id)).toMatchObject({ proposalId: p.id, revisionHash: p.hash });
});

describe("the view is a view, not access control", () => {
  function fakeReq(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): { req: IncomingMessage; res: ServerResponse; out: () => { status: number; body: unknown } } {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
    Object.assign(req, { method, url: path, headers });
    let status = 0, text = "";
    const res = { writeHead: (code: number) => { status = code; return res; }, end: (chunk?: string) => { text = chunk ?? ""; } } as unknown as ServerResponse;
    return { req, res, out: () => ({ status, body: text ? JSON.parse(text) : null }) };
  }

  it("every bots route answers the same in both views, and a request starts in either", async () => {
    const { g, project } = await giver(VARIANTS[0]);
    const run = g.runs.runs(project.work.id)[0]!;
    const service = { summaries: () => [] } as unknown as Parameters<typeof handleBots>[0];
    const read = async (path: string) => { const call = fakeReq("GET", path); await handleBots(service, call.req, call.res, new URL(`http://h${path}`), g.provisions, g.runs); return call.out(); };
    const paths = [`/api/bots/teams?workId=${project.work.id}`, `/api/bots/runs?workId=${project.work.id}`, `/api/bots/runs/${run.id}`, `/api/bots/journal/${project.work.id}`, `/api/bots/runs/waiting`];
    const answers: Record<HandonView, unknown[]> = { user: [], maker: [] };
    for (const view of ["user", "maker"] as const) {
      g.views.setView({ kind: "team", workId: project.work.id, view });
      expect(g.views.teamView(project.work.id).view).toBe(view);
      for (const path of paths) answers[view].push(await read(path));
    }
    expect(answers.user).toEqual(answers.maker);
    // The only reader of the stored view is the user view's own read (no route, no broker, no run consults it).
    const src = join(import.meta.dirname, "..");
    const readers = walk(src).filter((file) => !file.endsWith(".test.ts") && /handon_views|\.view\(subjectKey|store\.handon\.view\(|handon\.view\(/.test(readFileSync(file, "utf8")));
    expect(readers.map((file) => file.slice(src.length + 1)).sort()).toEqual(["bots/bundle-store.ts", "bots/userview-service.ts"]);
  });
});

/** A stand-in member finishes its work step: the hand-over in the project folder, then done, then its turn ends. */
async function memberDone(t: Side, runId: string, stepId: string, summary = "했습니다") {
  const now = t.runs.run(runId).steps.find((entry) => entry.id === stepId)!;
  const cwd = t.manager.view.works.get(t.runs.run(runId).workId)!.cwd;
  const rel = handoverPath(now);
  mkdirSync(join(cwd, rel, ".."), { recursive: true });
  writeFileSync(join(cwd, rel), `# ${now.role}\n\n${summary}\n\n## 근거\n\n- 아직 모름: 첨부 PDF의 마지막 쪽\n`);
  await t.runs.done(now.sessionId!, { summary, outputs: [], handover: rel });
  await t.end(now.sessionId!, t.sent.filter((entry) => entry.sessionId === now.sessionId).at(-1)!.commandId);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : []));
}

describe("E3 — 여기서 설명이 모자랐습니다 (by rule; nothing written by itself)", () => {
  const step = (t: Side, runId: string, seq: number): WorkflowStep => t.runs.run(runId).steps.find((entry) => entry.seq === seq)!;

  it("a plan run twice: the member's question with my answer, my take-over and my 「이 단계 다시」 sentence — per step; a candidate waits for the next re-entry", async () => {
    const { g, project, p } = await giver(VARIANTS[0]);
    const noteBefore = readFileSync(project.path, "utf8");
    const first = g.runs.runs(project.work.id)[0]!;
    expect(g.gaps.page(project.work.id)).toMatchObject({ reason: null, steps: [] }); // one run: no page yet
    // Run 1: the member asks; the person answers; the steps finish.
    const worker = step(g, first.id, 1).sessionId!;
    await g.runs.ask(worker, { question: "빠진 항목도 넣을까요?", choices: [] });
    await g.end(worker, g.sent.at(-1)!.commandId);
    g.clock.now += MIN;
    await g.runs.answer(first.id, step(g, first.id, 1).id, { answer: "네, 회신에 없는 항목도 표에 남겨 주세요" });
    await g.settle();
    await memberDone(g, first.id, step(g, first.id, 1).id, "대조함");
    const reviewer = step(g, first.id, 2).sessionId!;
    await g.runs.verdict(reviewer, { pass: true, note: null, met: [], unmet: [], evidence: [] });
    await g.end(reviewer, g.sent.filter((entry) => entry.sessionId === reviewer).at(-1)!.commandId);
    await g.runs.end(first.id);
    await g.settle();
    // Run 2 of the same plan (a request line), where the person says 「이 단계 다시」 with a sentence on step 1.
    g.clock.now += MIN;
    const again = g.views.requestTeam(project.work.id, "다음 회신도 같은 식으로", "pc");
    await g.settle();
    g.clock.now += MIN;
    await g.runs.again(again.runId!, step(g, again.runId!, 1).id, { note: "표 맨 아래에 출처 줄을 붙이세요", why: "출처가 없어 다시 찾았다" }, "pc");
    await g.settle();
    const page = g.gaps.page(project.work.id);
    expect(page.reason).toBe("repeated");
    expect(page.runs).toBe(2);
    expect(page.steps.map((entry) => entry.seq)).toEqual([1]);
    const items = page.steps[0]!.items;
    expect(items.map((item) => [item.kind, item.what, item.words])).toEqual([
      ["question", "빠진 항목도 넣을까요?", "네, 회신에 없는 항목도 표에 남겨 주세요"],
      ["again", "내 말을 붙여 이 단계 다시", "표 맨 아래에 출처 줄을 붙이세요 · 출처가 없어 다시 찾았다"],
    ]);
    expect(page.markdown).toContain("## 1단계 · 자료 점검");
    expect(page.markdown).toContain("내 말: 「네, 회신에 없는 항목도 표에 남겨 주세요」");
    expect(page.markdown).not.toContain(first.id);
    // 「역할 노트 · 단계 설명에 넣을 후보로」: a candidate line, nothing written into the note or the plan.
    const offered = g.gaps.offer(project.work.id, items[1]!.key);
    expect(offered.steps[0]!.items[1]!.candidate).toBe(true);
    // Delivered candidates remain visible as history without consuming the next batch's capacity.
    for (let i = 0; i < CANDIDATE_LIMIT; i++) {
      const id = `past-candidate-${i}`;
      g.store.handon.addCandidate({ id, workId: project.work.id, key: id, line: "이전 줄", at: 1 });
      g.store.handon.markSent([id], 2);
    }
    expect(g.gaps.offer(project.work.id, offered.steps[0]!.items[1]!.key).steps[0]!.items[1]!.candidate).toBe(true);
    expect(offered.candidates).toEqual(["1단계 「자료 점검」에서 설명이 모자람 — 내 말을 붙여 이 단계 다시 (사람의 말: 표 맨 아래에 출처 줄을 붙이세요 · 출처가 없어 다시 찾았다)"]);
    expect(g.store.bots.revisions(p.id)).toHaveLength(1);
    expect(readFileSync(project.path, "utf8").split("## 업무일지")[0]).toBe(noteBefore.split("## 업무일지")[0]);
    // Handed once to the next re-entry, then not again.
    const pending = g.gaps.takeLines(project.work.id);
    expect(pending.lines).toHaveLength(1);
    expect(g.gaps.takeLines(project.work.id).lines).toEqual(pending.lines);
    pending.handed(1);
    expect(g.gaps.takeLines(project.work.id).lines).toEqual([]);
  });
});

describe("export save", () => {
  it("writes exactly the previewed bytes where chosen; refuses the data folder, a missing folder, a link", async () => {
    const { g, project } = await giver(VARIANTS[0]);
    const shown = g.handon.preview({ kind: "team", workId: project.work.id });
    const saved = g.handon.save(shown.token!, join(g.dir, "받은 사람에게"));
    expect(saved.path.endsWith("받은 사람에게.zip")).toBe(true);
    expect(readFileSync(saved.path).equals(g.handon.file(shown.token!).bytes)).toBe(true);
    expect(() => g.handon.save(shown.token!, join(g.dir, "data", "x.zip"))).toThrow(/자료 폴더 안/);
    expect(() => g.handon.save(shown.token!, join(g.dir, "없는 폴더", "x.zip"))).toThrow(/폴더가 없습니다/);
    expect(() => g.handon.save(shown.token!, "상대 경로.zip")).toThrow(/다시 골라/);
    expect(existsSync(join(g.dir, "data", "x.zip"))).toBe(false);
  });

  it("a stored value in an exported field blocks the export (no token, nothing can be written)", async () => {
    const { g, project } = await giver({ name: "secret", over: { why: `회신을 ${STORED} 로 받습니다` } } as unknown as (typeof VARIANTS)[number]);
    const shown = g.handon.preview({ kind: "team", workId: project.work.id });
    expect(shown.token).toBeNull();
    expect(shown.blocked).toEqual([{ where: "왜 하는가", what: "저장한 비밀 값과 같은 글자" }]);
    const token = await giver({ name: "token", over: { goal: `목표 ${TOKEN}` } } as unknown as (typeof VARIANTS)[number]);
    expect(token.g.handon.preview({ kind: "team", workId: token.project.work.id }).blocked).toEqual([{ where: "목표", what: "[API 키] 모양의 글자" }]);
  });
});
