// A project team's run, end to end (0.5.7 B5–B7, ux/briefs/workflow-057-brief.md), on top of the provisioning rig's
// flow: a project with a note the person wrote → 「팀 꾸리기」 → the stand-in creator's plan → the person answers
// 「수정 완료 확인까지」 (the plan grows a wait and a verify step) → approve → the gateway runs the team:
//   1 자료 점검 (Claude stand-in) writes 대조표 + its hand-over document, `done`
//   2 검토 (Codex stand-in) sends it back (`verdict --rework`) → 1 again, attempt 2 → 2 passes
//   3 자료 점검 `wait`s for the vendor's reply → 「회신 옴」 with a note and a file → the resumed turn runs (slowly)
//     → the gateway is stopped dead (SIGKILL) while it runs → started again: 결과 확인 필요, the request NOT sent again
//     → 원본 확인 턴 (the member finds the work not done) → 다시 실행 (attempt 2) → `done`
//   4 검토 verifies (`verdict --pass --met 1 --met 2 --evidence …`) → the run is done
// The project note shows 작전지도 and 업무일지 (four parts per entry) after the person's own words; the person's screen
// never moved to a member's conversation (AC-19); a member's conversation exports its team requests as 「프로젝트 팀」.
//
// Real parts: the built gateway (apps/host/dist), its routes, its database across a kill, workbench-team through the
// engines' own command runs. Stand-ins: the engines (fake-claude.mjs / fake-codex.mjs with fake-creator.mjs and
// fake-team.mjs), the keyring (fake-secret.mjs). No network, no browser.
//
// Usage (through ux/run-isolated.sh, after `npm run build -w @workbench/host`):
//   node scripts/team-run-check.ts <out-dir>
// One PASS/FAIL line per check; exits 1 when any failed. Writes note-after.md, run.json, journal.json, export-*.md, host logs.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { JournalEntry, ProjectPage, ProjectWrite, ProposalApproval, ProposalView, RunView, RunWaitingList, Session, Snapshot, TranscriptItem } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-team-run-check")); mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "wb-team-run-"));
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

async function startGateway(label: string) {
  child = spawn(process.execPath, [process.env.CREATOR_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), FAKE_TEAM_SLOW_MS: "30000", FAKE_TEAM_AFTER_WAIT_MS: "2500",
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
const requests = async (id: string) => (await items(id)).filter((item): item is Extract<TranscriptItem, { kind: "user" }> => item.kind === "user" && item.id.startsWith("user:wf."));
const steps = (view: RunView) => view.run.steps.map((step) => `${step.seq}:${step.state}/${step.attempt}`).join(" ");

let runId = "";
const view = () => api<RunView>(`/api/bots/runs/${runId}`);
const stepOf = async (seq: number) => (await view()).run.steps.find((step) => step.seq === seq)!;
const until = (seq: number, state: string, attempt?: number, ms?: number) => wait(async () => { const step = await stepOf(seq); return step.state === state && (attempt === undefined || step.attempt === attempt); }, ms);

try {
  await startGateway("first");

  // 1. A project with a note the person wrote.
  const work = await api<{ id: string }>("/api/works", "POST", { title: "HNMR 재도전 준비", cwd: null });
  let page = await api<ProjectPage>(`/api/projects/${work.id}`);
  page = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# HNMR 재도전 준비\n\n목표: ${GOAL}\n\n${PERSON_LINE}\n`, baseRevision: page.note.revision })).page;
  page = (await api<ProjectWrite>(`/api/projects/${work.id}/entries`, "POST", { section: "decision", text: "이번에는 요청서 준비까지만 한다", baseRevision: page.note.revision })).page;
  const before = page.note.source ?? "";

  // 2. 팀 꾸리기; the person answers 「수정 완료 확인까지」 and approves that revision.
  const started = await api<{ proposal: { id: string }; session: Session; sent: boolean }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  await idleAfter(started.session.id, 1);
  const first = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  const answered = await api<{ hash: string }>(`/api/bots/proposals/${started.proposal.id}/answers`, "POST", { questionId: "end", answer: "수정 완료 확인까지", hash: first.proposal.revisions.at(-1)!.hash });
  await idleAfter(started.session.id, 2);
  const plan = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  const revision = plan.proposal.revisions.at(-1)!;
  check("the answer changed the plan: four steps (work, review, work, verify), two criteria", revision.steps.map((step) => step.kind).join() === "work,review,work,verify" && revision.doneCriteria.length === 2, `${revision.steps.length} steps · answer hash ${answered.hash.slice(0, 8)}`);
  const shownBefore = (await snapshot()).works.find((entry) => entry.id === work.id)?.activeSessionId ?? null;
  const approval = (await call(`/api/bots/proposals/${started.proposal.id}/approve`, "POST", { hash: revision.hash })).body as ProposalApproval;
  check("approved; provisioning completed with a run", approval.provision?.state === "completed" && typeof approval.provision.runId === "string", approval.provisionProblem ?? "");
  runId = approval.provision?.runId ?? "";
  let snap = await snapshot();
  const team = snap.teams?.find((entry) => entry.workId === work.id)!;
  const worker = team.members.find((member) => member.name === "자료 점검")!.sessionId!;
  const reviewer = team.members.find((member) => member.name === "검토")!.sessionId!;
  check("the snapshot carries the run", Boolean(snap.runs?.some((run) => run.id === runId)));

  // 3. Step 1 → done with a hand-over; step 2 sends it back; step 1 again (attempt 2); step 2 passes.
  check("step 1: the member did its work and said done; the gateway found its files (turn_done)", await until(1, "turn_done", 1), steps(await view()));
  const one = await stepOf(1);
  check("…its outputs are hashed, the hand-over is 인계/1-자료 점검.md", one.outputs.some((output) => output.handover && output.path === "인계/1-자료 점검.md" && output.sha256?.length === 64) && one.outputs.some((output) => output.path === "대조표.md"));
  check("step 2 (review) sent it back; step 1 runs again as attempt 2", await until(1, "verified", 2), steps(await view()));
  check("step 2 passed it on its second attempt", (await stepOf(2)).state === "verified" && (await stepOf(2)).attempt === 2);
  const reviewRequests = await requests(reviewer);
  writeFileSync(join(out, "review-request-1.txt"), reviewRequests[0]?.text ?? "");
  // The member's own reply in its conversation starts with "받은 단계:" (fake-team.mjs): it must not travel; the hand-over does.
  check("the review request names the hand-over document, never the conversation", reviewRequests[0]?.text.includes("읽을 인계 문서: 인계/1-자료 점검.md") === true && !reviewRequests[0]!.text.includes("받은 단계:") && !reviewRequests[0]!.text.includes("$ workbench-team"));

  // 4. Step 3 waits for the vendor; 지금 shows it under 회신.
  check("step 3 waits for the outside reply", await until(3, "waiting_external"), steps(await view()));
  const waiting = await api<RunWaitingList>("/api/bots/runs/waiting");
  check("지금: the wait is listed under 회신, nothing under 사람", waiting.external.length === 1 && waiting.external[0]!.line === "M2PI의 수정 회신" && waiting.person.length === 0, JSON.stringify(waiting).slice(0, 200));
  // The member is still in the turn that called `wait` (FAKE_TEAM_AFTER_WAIT_MS): 회신 옴 now waits behind that turn.
  const stillRunning = (await snapshot()).sessions.find((session) => session.id === worker)?.status !== "idle";
  const workerBefore = (await requests(worker)).length;
  // 회신 옴 with a note and a file of the project.
  const projectDir = snap.works.find((entry) => entry.id === work.id)!.cwd;
  mkdirSync(join(projectDir, "회신"), { recursive: true });
  writeFileSync(join(projectDir, "회신", "답장.md"), "M2PI: 수정했습니다.\n");
  const arrived = await call(`/api/bots/runs/${runId}/steps/${(await stepOf(3)).id}/arrived`, "POST", { note: "메일로 회신이 왔습니다", file: "회신/답장.md" });
  const again = await call(`/api/bots/runs/${runId}/steps/${(await stepOf(3)).id}/arrived`, "POST", {});
  const resumedOnce = await wait(async () => (await requests(worker)).length === workerBefore + 1);
  check("회신 옴 (pressed while the member's turn still ran) resumes the step once", arrived.status === 200 && resumedOnce && stillRunning, `still running: ${stillRunning}`);
  check("…pressed again: refused, nothing more sent", again.status === 409 && (await requests(worker)).length === workerBefore + 1);
  check("AC-19: the resumed request waited, then started without taking the person's screen", (await snapshot()).works.find((entry) => entry.id === work.id)?.activeSessionId === shownBefore);

  // 5. Killed dead while the resumed turn runs: 결과 확인 필요, not sent again.
  check("the resumed turn is running", await until(3, "running"), steps(await view()));
  const sentBeforeKill = (await requests(worker)).length;
  await stopGateway("SIGKILL");
  await startGateway("second");
  check("after the restart: step 3 needs a check", await until(3, "needs_check", 1), steps(await view()));
  await sleep(1_500);
  check("…and nothing was sent again by itself", (await requests(worker)).length === sentBeforeKill);
  const checkView = await view();
  check("the run card offers the three actions", JSON.stringify(checkView.current?.actions) === JSON.stringify(["check_turn", "retry", "skip"]) && checkView.run.state === "needs_check");
  check("지금: listed under 결과 확인 필요", (await api<RunWaitingList>("/api/bots/runs/waiting")).check.length === 1);
  // 원본 확인 턴: the member finds the work not done (no done) → still needs a check; 다시 실행 → attempt 2 → done.
  await api(`/api/bots/runs/${runId}/steps/${(await stepOf(3)).id}/check`, "POST", {});
  const checked = await wait(async () => { const step = await stepOf(3); return step.state === "needs_check" && !step.checking; });
  const checkText = (await requests(worker)).at(-1)?.text ?? "";
  check("원본 확인 턴: a read-only request asking what was done; the step still needs a check", checked && checkText.includes("아무것도 다시 하거나 고치지 말고"), steps(await view()));
  await api(`/api/bots/runs/${runId}/steps/${(await stepOf(3)).id}/retry`, "POST", {});
  check("다시 실행: attempt 2 finds the reply in the project and is done", await until(3, "verified", 2), steps(await view()));

  // 6. Step 4 verifies the criteria with evidence; the run is done.
  check("step 4 (verify) passed; the run is done by rule", await wait(async () => (await view()).run.state === "done"), steps(await view()));
  const done = await view();
  writeFileSync(join(out, "run.json"), JSON.stringify(done.run, null, 2));
  writeFileSync(join(out, "journal.json"), JSON.stringify(done.journal, null, 2));
  check("both criteria met by the verify step, each with evidence files", done.run.doneCriteria.every((criterion) => criterion.state === "met" && criterion.checkedBy === "verify" && criterion.evidence.some((ref) => ref.kind === "file")));
  check("the member states for the team row", done.members.map((member) => `${member.name}:${member.state}`).join() === "자료 점검:verified,검토:verified", done.members.map((member) => `${member.name}:${member.state}`).join());

  // 7. The note: the person's words, 작전지도, then 업무일지 in four parts — the journal's projection.
  await wait(async () => ((await api<ProjectPage>(`/api/projects/${work.id}`)).note.source ?? "").includes("일감 끝"));
  const after = (await api<ProjectPage>(`/api/projects/${work.id}`)).note.source ?? "";
  writeFileSync(join(out, "note-after.md"), after);
  const journal = await api<JournalEntry[]>(`/api/bots/journal/${work.id}`);
  check("the note keeps the person's words, then 작전지도, then 업무일지", after.startsWith(before.replace(/\n+$/, "\n")) && after.indexOf("## 작전지도") > 0 && after.indexOf("## 업무일지") > after.indexOf("## 작전지도"));
  check("every journal entry is in the note in four parts", ["**확인한 내용**", "**판단**", "**사람의 결정**", "**다음 단계**"].every((part) => after.split(part).length - 1 === journal.length) && journal.length >= 15, `${journal.length} entries`);
  check("the journal never says more than the state: 회신 옴 is the person's, the restart is 결과 확인 필요", after.includes("**사람의 결정** 회신이 왔다고 표시함(사람): 메일로 회신이 왔습니다") && after.includes("결과를 확인하지 못해 다시 보내지 않았습니다.") && !/검증했|문제없/.test(after));
  const rebuilt = await api<{ entries: number }>(`/api/bots/journal/${work.id}/rebuild`, "POST", {});
  check("일지 다시 쓰기 gives the same note, byte for byte", rebuilt.entries === journal.length && ((await api<ProjectPage>(`/api/projects/${work.id}`)).note.source ?? "") === after);

  // 8. AC-19 and AC-20.
  snap = await snapshot();
  const activeNow = snap.works.find((entry) => entry.id === work.id)?.activeSessionId ?? null;
  check("AC-19: the person's screen still shows their conversation", activeNow === shownBefore && shownBefore === started.session.id,
    `now ${snap.sessions.find((session) => session.id === activeNow)?.purpose ?? activeNow} · before ${snap.sessions.find((session) => session.id === shownBefore)?.purpose ?? shownBefore} · creator ${started.session.id === shownBefore}`);
  const exported = await api<{ markdown?: string; text?: string }>(`/api/sessions/${worker}/export`, "POST", { target: "text" });
  const markdown = exported.markdown ?? exported.text ?? JSON.stringify(exported);
  writeFileSync(join(out, "export-worker.md"), markdown);
  check("AC-20: the member's export names the team requests 「프로젝트 팀」, never 나", markdown.includes("**프로젝트 팀** · ") && !markdown.includes("**나** · "));
  writeFileSync(join(out, "worker-requests.txt"), (await requests(worker)).map((item) => `── ${item.id}\n${item.text}`).join("\n\n"));
  const workerRequests = (await requests(worker)).map((item) => item.id.split(".").slice(3).join("."));
  check("requests in 자료 점검's conversation, in order (attempt.request)", workerRequests.join(" ") === "1 2 1 1.2 1.3 2", workerRequests.join(" "));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.message : String(error));
} finally {
  await stopGateway("SIGTERM");
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
