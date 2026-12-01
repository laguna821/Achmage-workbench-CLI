// From an approved plan to the project's team, end to end (0.5.7 B3 / B4, ux/briefs/provision-057-brief.md), on top of the
// creator-check flow: a project with a note the person wrote → 「팀 꾸리기」 → the stand-in creator writes the plan →
// the person approves (그대로 진행) → the gateway is stopped dead (SIGKILL) between two provisioning steps → started again
// on the same data → the same operation finishes: the project page's note shows ONE 작전지도 under the person's words, the
// conversation list has one conversation per member (marked as team members, the person's screen unchanged), the
// snapshot carries the team; a second approve press changes nothing; disbanding keeps the conversations.
//
// Real parts: the built gateway (apps/host/dist), its routes, its database across a kill. Stand-ins: the engines
// (fake-claude.mjs with fake-creator.mjs, fake-codex.mjs), the keyring (fake-secret.mjs). The stop between steps is the
// gateway's own fault point for rigs (WORKBENCH_PROVISION_FAULT=note/after, first start only). No network, no browser.
//
// Usage (through ux/run-isolated.sh, after `npm run build -w @workbench/host`):
//   node scripts/provision-check.ts <out-dir>
// One PASS/FAIL line per check; exits 1 when any failed. Writes note-before.md, note-after.md, provision.json and host logs.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { ProjectPage, ProjectWrite, ProposalApproval, ProposalView, ProvisionOperation, Session, Snapshot, Team, TranscriptItem } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-provision-check")); mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "wb-provision-"));
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Waits for the condition, bounded generously (a slow, shared machine). */
const wait = async (what: () => boolean | Promise<boolean>, ms = 90_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await what()) return true; await sleep(150); }
  return false;
};

const GOAL = "HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.";
const PERSON_LINE = "내가 직접 쓴 메모: 업체 담당자는 화요일에만 답한다.";

let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;

async function startGateway(label: string, extra: Record<string, string> = {}) {
  child = spawn(process.execPath, [process.env.CREATOR_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"),
      ...extra,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const running = child;
  running.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, `host-${label}.log`), data, { flag: "a" }));
  ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("gateway start timeout")), 60_000);
    running.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway exited: ${code}`)); });
    createInterface({ input: running.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  console.log(`gateway (${label}) pid ${running.pid} on ${new URL(ready.url).host}`);
}

async function stopGateway(signal: NodeJS.Signals) {
  const running = child;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill(signal);
  await exited;
  console.log(`gateway ${running.pid} stopped (${signal})`);
}

const call = async (path: string, method = "GET", body?: unknown) => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
};
const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
  const result = await call(path, method, body);
  if (result.status >= 300) throw new Error(`${method} ${path}: ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
  return result.body as T;
};
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
const snapshot = () => api<Snapshot>("/api/snapshot");
const turnsEnded = async (id: string) => (await items(id)).filter((item) => item.kind === "turnEnd").length;
const idleAfter = (id: string, count: number) => wait(async () => (await turnsEnded(id)) >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle");
/** The note without the work journal the team's run appends as it goes (0.5.7 B7): what provisioning itself wrote. */
const withoutJournal = (text: string) => { const at = text.search(/^## 업무일지$/m); return at < 0 ? text : text.slice(0, at).replace(/\n+$/, "\n"); };
const planHeadings = (text: string) => text.split(/\r?\n/).filter((line) => /^##\s+작전지도\s*$/.test(line)).length;

try {
  await startGateway("first", { WORKBENCH_PROVISION_FAULT: "note/after" });

  // 1. A project with a note the person wrote.
  const work = await api<{ id: string }>("/api/works", "POST", { title: "HNMR 재도전 준비", cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title: "HNMR 재도전 준비" });
  let page = await api<ProjectPage>(`/api/projects/${work.id}`);
  page = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# HNMR 재도전 준비\n\n목표: ${GOAL}\n\n${PERSON_LINE}\n`, baseRevision: page.note.revision })).page;
  page = (await api<ProjectWrite>(`/api/projects/${work.id}/entries`, "POST", { section: "decision", text: "이번에는 요청서 준비까지만 한다", baseRevision: page.note.revision })).page;
  page = (await api<ProjectWrite>(`/api/projects/${work.id}/entries`, "POST", { section: "question", text: "첨부 PDF를 누가 확인하나", baseRevision: page.note.revision })).page;
  const before = page.note.source ?? "";
  writeFileSync(join(out, "note-before.md"), before);
  check("the person's note has words, a decision and a question", before.includes(PERSON_LINE) && page.note.decisions.length === 1 && page.note.questions.length === 1);

  // 2. 팀 꾸리기 with the stand-in creator; the person keeps the creator conversation on screen.
  const started = await api<{ proposal: { id: string }; session: Session; sent: boolean }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  const creatorDone = await idleAfter(started.session.id, 1);
  const view = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  const hash = view.proposal.revisions.at(-1)?.hash ?? "";
  const roles = view.proposal.revisions.at(-1)?.roles.length ?? 0;
  check("the stand-in creator wrote a plan with roles", creatorDone && started.sent && /^[a-f0-9]{64}$/.test(hash) && roles >= 2, `${roles} roles`);
  const shownBefore = (await snapshot()).works.find((entry) => entry.id === work.id)?.activeSessionId ?? null;
  const worksBefore = (await snapshot()).works.length;

  // 3. Approve (그대로 진행): the provisioning starts and the gateway stops after the note step (the rig's fault point).
  const approved = await call(`/api/bots/proposals/${started.proposal.id}/approve`, "POST", { hash, proceed: true });
  const approval = approved.body as ProposalApproval;
  check("approving answers the approval and names the provisioning", approved.status === 200 && approval.provisionId?.length === 64 && approval.hash === hash, JSON.stringify(approved.body).slice(0, 200));
  const halfway = await api<ProvisionOperation>(`/api/bots/provisions/${approval.provisionId}`);
  const stepState = (operation: ProvisionOperation) => operation.steps.map((step) => `${step.name}:${step.state}`).join(" ");
  check("it stopped between two steps: work and note done, team not made", halfway.state === "running" && halfway.steps[0]!.state === "done" && halfway.steps[1]!.state === "done" && halfway.steps[2]!.state === "pending" && halfway.teamId === null, stepState(halfway));
  const halfNote = (await api<ProjectPage>(`/api/projects/${work.id}`)).note.source ?? "";
  check("…the note already shows 작전지도 once", planHeadings(halfNote) === 1);

  // 4. Killed dead there, started again on the same data: the same operation finishes.
  await stopGateway("SIGKILL");
  await startGateway("second");
  const finished = await wait(async () => (await api<ProvisionOperation>(`/api/bots/provisions/${approval.provisionId}`)).state === "completed");
  const operation = await api<ProvisionOperation>(`/api/bots/provisions/${approval.provisionId}`);
  writeFileSync(join(out, "provision.json"), JSON.stringify(operation, null, 2));
  check("after the restart the same operation completed", finished && operation.id === approval.provisionId && operation.workId === work.id, stepState(operation));
  const after = (await api<ProjectPage>(`/api/projects/${work.id}`)).note.source ?? "";
  writeFileSync(join(out, "note-after.md"), after);
  check("the project page's note shows ONE 작전지도 with this revision's marker", planHeadings(after) === 1 && after.includes(`hash=${hash} -->`) && after.includes(`### 목표\n${GOAL}`));
  check("every byte of the person's note before it is unchanged", after.startsWith(before.replace(/\n+$/, "\n")));
  let snap = await snapshot();
  const members = snap.sessions.filter((session) => session.workId === work.id && session.teamMember);
  const team = snap.teams?.find((entry) => entry.workId === work.id);
  check("the 대화 list has one conversation per member, marked as the team's", members.length === roles && Boolean(team) && members.every((session) => session.teamMember?.teamId === team!.id) && new Set(members.map((session) => session.purpose)).size === roles, members.map((session) => session.purpose).join(", "));
  check("the snapshot carries the team, active, its members bound to those conversations", team?.state === "active" && team.members.every((member) => members.some((session) => session.id === member.sessionId)));
  check("AC-19: the person's screen still shows their conversation", snap.works.find((entry) => entry.id === work.id)?.activeSessionId === shownBefore && shownBefore === started.session.id);
  check("one project of that name, no other made", snap.works.filter((entry) => entry.title === "HNMR 재도전 준비").length === 1 && snap.works.length === worksBefore, snap.works.map((entry) => entry.title).join(", "));
  const proposal = await api<{ id: string; state: string }[]>(`/api/bots/proposals?workId=${work.id}`);
  check("the proposal is active", proposal.find((entry) => entry.id === started.proposal.id)?.state === "active");

  // 5. A second approve press changes nothing.
  const again = await call(`/api/bots/proposals/${started.proposal.id}/approve`, "POST", { hash, proceed: true });
  snap = await snapshot();
  const after2 = (await api<ProjectPage>(`/api/projects/${work.id}`)).note.source ?? "";
  check("a second approve press is the same operation and changes nothing", again.status === 200 && (again.body as ProposalApproval).provision?.id === approval.provisionId
    && snap.sessions.filter((session) => session.workId === work.id).length === members.length + 1 && (snap.teams ?? []).length === 1 && withoutJournal(after2) === withoutJournal(after));

  // 6. Disbanding: the conversations stay, the team is released.
  const disbanded = await api<Team>(`/api/bots/teams/${team!.id}/disband`, "POST", {});
  snap = await snapshot();
  check("disbanding keeps the conversations and the note", disbanded.state === "disbanded" && disbanded.members.every((member) => member.state === "released")
    && snap.sessions.filter((session) => session.workId === work.id).length === members.length + 1 && withoutJournal((await api<ProjectPage>(`/api/projects/${work.id}`)).note.source ?? "") === withoutJournal(after));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.message : String(error));
} finally {
  await stopGateway("SIGTERM");
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
