// 한도와 고리 끊기 · 폴더 지켜보기 (0.5.7 F1 + F3) end to end with the built gateway and stand-in engines. Gateway only
// (no browser).
//   A. a standing mission woken by its schedule's ticks: 24 go (its read-only grant's runs per day), the 25th is refused
//      with the line and recorded; the person's own 지금 살펴보기 still goes and says it is the 25th today.
//   B. a mission that wakes on its watched folder: a file dropped there → ONE wake naming it; the same file written again
//      (same content) and an editor's lock file → no wake; the next new file → one more wake naming only that file.
//   C. the Codex stand-in reports its 5-hour usage at 95 %: a project team's review step (Codex member) is not sent and
//      waits — since 0.5.8 (Z2, D-1) as one plain line in the conversation, no open card; the Claude member's step went; 이어서 하기 sends it ONCE (the person's
//      decision, in the journal); the next review request is asked again and waits again.
//   D. the automation API sends the same request four times into one conversation: three go, the fourth is refused.
// Real parts: the built gateway (apps/host/dist), its routes, schedules, the broker, the folder watcher (real fs.watch).
// Stand-ins: the engines (fake-claude.mjs, fake-codex.mjs with fake-creator.mjs / fake-team.mjs), the keyring.
// Usage (through ux/run-isolated.sh, after `npm run build -w @workbench/host`): node scripts/limits-check.ts <out-dir>
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { CommandReceipt, ExpertView, JournalEntry, Mission, MissionView, ProjectPage, ProjectWrite, ProposalApproval, ProposalView, RunView, RunWaitingList, Session, Snapshot, TranscriptItem } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-limits-check")); mkdirSync(out, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), "wb-limits-check-"));
const dataDir = join(temp, "data");
mkdirSync(dataDir, { recursive: true });
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 90_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(150); }
  return false;
};

let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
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
const users = async (id: string) => (await items(id)).filter((item): item is Extract<TranscriptItem, { kind: "user" }> => item.kind === "user");
const ends = async (id: string) => (await items(id)).filter((item) => item.kind === "turnEnd").length;
const idleAfter = (id: string, count: number) => wait(async () => (await ends(id)) >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle");

try {
  child = spawn(process.execPath, [process.env.LIMITS_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_MISSIONS_RIG: "1", WORKBENCH_WATCH_SETTLE_MS: "500",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(temp, "fake-engine-state"), FAKE_CODEX_RATE_USED: "95",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("gateway start timeout")), 60_000);
    child!.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway exited: ${code}`)); });
    createInterface({ input: child!.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  console.log(`gateway pid ${child.pid}`);

  // ── A. the day's number ─────────────────────────────────────────────────────────────────────
  const expertA = (await api<ExpertView>("/api/experts", "POST", { name: "한도 시험 전문가", provider: "claude", model: null, effort: null, role: "" })).expert;
  const missionA = await api<Mission>(`/api/experts/${expertA.id}/missions`, "POST", { purpose: "새 논문 목록을 살핀다", wakeOn: ["schedule", "asked"], precheck: "none" });
  await api(`/api/experts/${expertA.id}/missions/${missionA.id}/schedules`, "POST", { when: { kind: "every", hours: 6 } });
  const convA = missionA.sessionId!;
  let wentA = 0;
  for (let tick = 1; tick <= 24; tick += 1) {
    await api(`/api/experts/${expertA.id}/missions/${missionA.id}/rig-tick`, "POST");
    if (await wait(async () => (await users(convA)).length === tick) && await idleAfter(convA, tick)) wentA += 1;
  }
  check("A: 24 schedule ticks → 24 requests (each after the one before ended)", wentA === 24, `${wentA}`);
  await api(`/api/experts/${expertA.id}/missions/${missionA.id}/rig-tick`, "POST");
  const viewA = await api<MissionView>(`/api/experts/${expertA.id}/missions/${missionA.id}`);
  const refusedA = viewA.runs[0]!;
  check("A: the 25th tick is refused, nothing sent, the run row says why", refusedA.status === "refused" && refusedA.why === "오늘 한도를 다 써서 깨우지 않았습니다 (24번)." && refusedA.limit?.kind === "budget" && (await users(convA)).length === 24, JSON.stringify(refusedA).slice(0, 200));
  check("A: the read fields: 24 today of 24, the last refusal", viewA.limits?.today === 24 && viewA.limits.perDay === 24 && viewA.limits.lastRefusal?.why === refusedA.why, JSON.stringify(viewA.limits));
  const asked = await call(`/api/experts/${expertA.id}/missions/${missionA.id}/run`, "POST");
  const askedRun = (asked.body as { run?: { status: string; why: string | null; today?: number } }).run;
  check("A: the person's 지금 살펴보기 still goes and says it is the 25th today", asked.status === 202 && askedRun?.status === "sent" && askedRun.why === "오늘 25번째 입니다." && askedRun.today === 25 && await wait(async () => (await users(convA)).length === 25), JSON.stringify(askedRun));
  writeFileSync(join(out, "mission-a.json"), JSON.stringify(await api<MissionView>(`/api/experts/${expertA.id}/missions/${missionA.id}`), null, 2));

  // ── B. a watched folder ─────────────────────────────────────────────────────────────────────
  const watched = join(temp, "받은 논문");
  mkdirSync(watched, { recursive: true });
  writeFileSync(join(watched, "있던 논문.pdf"), "이미 있던 것");
  const expertB = (await api<ExpertView>("/api/experts", "POST", { name: "폴더 시험 전문가", provider: "claude", model: null, effort: null, role: "" })).expert;
  const missionB = await api<Mission>(`/api/experts/${expertB.id}/missions`, "POST", { purpose: "받은 논문 폴더에 새 논문이 들어오면 살핀다", wakeOn: ["folder", "asked"], sources: [{ kind: "folder", path: watched }], precheck: "none" });
  const viewB = () => api<MissionView>(`/api/experts/${expertB.id}/missions/${missionB.id}`);
  check("B: the folder is watched (read field)", await wait(async () => (await viewB()).limits?.watches[0]?.state === "watching" && (await viewB()).limits!.watches[0]!.seen >= 1), JSON.stringify((await viewB()).limits?.watches));
  const folderRuns = async () => (await viewB()).runs.filter((run) => run.wake === "folder" && run.status === "sent");
  writeFileSync(join(watched, "새 논문.pdf"), "새로 받은 논문");
  check("B: a dropped file → ONE wake naming it", await wait(async () => (await folderRuns()).length === 1) && (await folderRuns())[0]!.files?.some((file) => file.endsWith("새 논문.pdf")) === true);
  const convB = missionB.sessionId!;
  check("B: …its request names the file", await wait(async () => (await users(convB)).length === 1) && (await users(convB))[0]!.text.includes("새 논문.pdf"));
  check("B: …the pre-existing file is not named", !(await users(convB))[0]!.text.includes("있던 논문.pdf"));
  await idleAfter(convB, 1);
  writeFileSync(join(watched, "새 논문.pdf"), "새로 받은 논문");
  writeFileSync(join(watched, ".~lock.새 논문.pdf#"), "lock");
  writeFileSync(join(watched, "세 번째.pdf"), "다른 논문");
  check("B: the same file written again and a lock file wake nothing; the next new file wakes once, naming only itself", await wait(async () => (await folderRuns()).length === 2)
    && JSON.stringify((await folderRuns())[0]!.files?.map((file) => file.slice(watched.length + 1))) === JSON.stringify(["세 번째.pdf"]), JSON.stringify((await folderRuns()).map((run) => run.files)));
  writeFileSync(join(out, "mission-b.json"), JSON.stringify(await viewB(), null, 2));

  // ── C. the 5-hour usage of one engine ───────────────────────────────────────────────────────
  const work = await api<{ id: string }>("/api/works", "POST", { title: "HNMR 재도전 준비", cwd: null });
  let page = await api<ProjectPage>(`/api/projects/${work.id}`);
  page = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: "# HNMR 재도전 준비\n\n목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.\n", baseRevision: page.note.revision })).page;
  await api<ProjectWrite>(`/api/projects/${work.id}/entries`, "POST", { section: "decision", text: "이번에는 요청서 준비까지만 한다", baseRevision: page.note.revision });
  const started = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  await idleAfter(started.session.id, 1);
  const first = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  await api(`/api/bots/proposals/${started.proposal.id}/answers`, "POST", { questionId: "end", answer: "수정 완료 확인까지", hash: first.proposal.revisions.at(-1)!.hash });
  await idleAfter(started.session.id, 2);
  const plan = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  const approved = await call(`/api/bots/proposals/${started.proposal.id}/approve`, "POST", { hash: plan.proposal.revisions.at(-1)!.hash });
  const approval = approved.body as ProposalApproval;
  writeFileSync(join(out, "approval.json"), JSON.stringify(approved, null, 2));
  const runId = approval.provision?.runId ?? "";
  check("C: approved; a run", Boolean(runId), approval.provisionProblem ?? "");
  const runView = () => api<RunView>(`/api/bots/runs/${runId}`);
  const stepOf = async (seq: number) => (await runView()).run.steps.find((step) => step.seq === seq)!;
  const team = (await snapshot()).teams!.find((entry) => entry.workId === work.id)!;
  const reviewer = team.members.find((member) => member.name === "검토")!.sessionId!;
  const usageHeld = async () => { const step = await stepOf(2); return step.state === "waiting_person" && step.waiting?.kind === "person" && step.waiting.budget?.cause === "usage"; };
  check("C: the Claude member's step went; the Codex review step waits for the usage (budget-style card)", await wait(usageHeld) && (await stepOf(1)).state === "turn_done", (await runView()).run.steps.map((step) => `${step.seq}:${step.state}`).join(" "));
  const held = await stepOf(2);
  check("C: …nothing reached the Codex member", (await users(reviewer)).length === 0);
  // 0.5.8 Z2 (D-1, unit 51b): a usage wait asks nothing — it goes on by itself at the reset (a passage on 지금). The
  // conversation says it in ONE plain line, no open card (0.5.7 pinned an open card with 이어서 하기 / 여기까지 here).
  const notices = (await items(reviewer)).filter((item) => item.kind === "notice");
  const card = notices.find((item) => /사용 한도로 기다립니다: 사용 한도가 거의 찼습니다\(5시간 사용량 9\d%\)\. .*풀립니다\. 그때 저절로 이어 갑니다\.$/.test(item.kind === "notice" ? item.text : ""));
  check("C: …one plain line in its conversation naming the usage and when it frees; no open card", Boolean(card) && !notices.some((item) => item.kind === "notice" && item.ask === "open"), notices.map((item) => (item.kind === "notice" ? item.text : "")).join(" | "));
  const waitingList = await api<RunWaitingList>("/api/bots/runs/waiting");
  check("C: 지금 lists it under 사람 with its line", waitingList.person.some((entry) => entry.line.startsWith("사용 한도: ")), JSON.stringify(waitingList.person).slice(0, 200));
  await api(`/api/bots/runs/${runId}/steps/${held.id}/answer`, "POST", { choice: "이어서 하기" });
  check("C: 이어서 하기 → the review request goes ONCE", await wait(async () => (await users(reviewer)).length === 1) && (await users(reviewer)).length === 1);
  const journal = await api<JournalEntry[]>(`/api/bots/journal/${work.id}`);
  check("C: …the journal records the person's decision", journal.some((entry) => entry.decision === "한도를 넘겨 한 번 더 보내도록 함(사람)"), journal.map((entry) => entry.title).join(" | "));
  // The stand-in reviewer sends the work back; the worker redoes it; the NEXT review request is asked again.
  check("C: the next review request is asked again and waits again", await wait(async () => (await usageHeld()) && (await stepOf(2)).attempt === 2, 120_000) && (await users(reviewer)).length === 1, (await runView()).run.steps.map((step) => `${step.seq}:${step.state}/${step.attempt}`).join(" "));
  await api(`/api/bots/runs/${runId}/steps/${(await stepOf(2)).id}/answer`, "POST", { choice: "여기까지" });
  check("C: 여기까지 ends the run", (await runView()).run.state === "done");
  writeFileSync(join(out, "run.json"), JSON.stringify(await runView(), null, 2));
  writeFileSync(join(out, "journal.json"), JSON.stringify(await api<JournalEntry[]>(`/api/bots/journal/${work.id}`), null, 2));

  // ── D. the same request again and again (automation API) ───────────────────────────────────
  const target = (await snapshot()).sessions.find((session) => session.workId === work.id && session.id === started.session.id)!;
  const receipts: CommandReceipt[] = [];
  for (let i = 1; i <= 4; i += 1) {
    receipts.push(await api<CommandReceipt>("/api/automation/submit", "POST", { commandId: `limits-repeat-${i}`, hostId: target.hostId, workspaceId: target.workspaceId, sessionId: target.id, text: "같은 요청을 다시 보냅니다", mode: "queue" }));
  }
  check("D: three go, the fourth is refused with the line", receipts.slice(0, 3).every((receipt) => receipt.status === "completed") && receipts[3]!.status === "rejected" && (receipts[3]!.detail ?? "").includes("같은 요청이 30분 안에 3번 들어와"), receipts.map((receipt) => `${receipt.status}:${(receipt.detail ?? "").slice(0, 40)}`).join(" | "));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  if (child && child.exitCode === null) { const exited = new Promise((done) => child!.once("exit", done)); child.kill("SIGTERM"); await exited; }
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
