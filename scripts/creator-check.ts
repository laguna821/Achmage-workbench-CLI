// The bot creator and the plan a person approves, end to end (0.5.7 B1, ux/briefs/proposals-057-brief.md): a project
// whose note states the goal and two decisions → "이 프로젝트에 팀 꾸리기" (entrance B) → the stand-in creator reads the
// material, shows what it understood without asking for the goal, and writes the plan with workbench-bot propose → the
// plan Markdown names the goal from the note → the person answers the question (revision 2) → approving with revision
// 1's hash is refused with the line, revision 2's is accepted, twice the same.
//
// Real parts: the built gateway (apps/host/dist), its workbench-bot command and spool, the /api/bots routes. Stand-ins:
// the engine (fake-claude.mjs with fake-creator.mjs instead of a model) and the keyring (fake-secret.mjs). No network,
// no browser; the gateway is stopped by its PID.
//
// Usage (through ux/run-isolated.sh, after `npm run build -w @workbench/host`):
//   node scripts/creator-check.ts <out-dir>
// One PASS/FAIL line per check; exits 1 when any failed. Writes plan-1.md, plan-2.md and the creator's answers.
//
// 0.5.8 51d (ux/briefs/creator-058-brief.md), after the 0.5.7 checks: a project whose note states an activity goal → the
// plan shows the goal as a result and a 「없앤 것 · 합친 것」 section; the person answers 「지금은 이 일을 어떻게
// 하시나요?」 once and the second round does not ask again (HC-17), also when the creator is called back and tries to
// (the gateway fills it with the recorded answer); an answer `tool` → no provisioning id, the line in the project note instead; each new
// entrance (amend, reframe, shorten, tools-changed) reaches the engine with its paragraph and its material. Writes
// plan-058-*.md and creator-058-*.txt.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { NoTeamAcceptance, ProjectPage, ProjectWrite, ProposalApproval, ProposalView, Session, Snapshot, TranscriptItem, WorkflowRun } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-creator-check")); mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "wb-creator-"));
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
const DECISIONS = ["이번에는 요청서 준비까지만 한다", "업체 회신은 메일로만 받는다"];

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
const sessionOf = async (id: string) => (await api<Snapshot>("/api/snapshot")).sessions.find((session) => session.id === id)!;
const turnsEnded = async (id: string) => (await items(id)).filter((item) => item.kind === "turnEnd").length;
const idleAfter = (id: string, count: number) => wait(async () => (await turnsEnded(id)) >= count && (await sessionOf(id)).status === "idle");
const lastAnswer = async (id: string) => { const found = (await items(id)).findLast((item) => item.kind === "assistant"); return found?.kind === "assistant" ? found.text : ""; };

try {
  child = spawn(process.execPath, [process.env.CREATOR_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("gateway start timeout")), 60_000);
    child!.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway exited: ${code}`)); });
    createInterface({ input: child!.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  console.log(`gateway pid ${child.pid} on ${new URL(ready.url).host}`);

  // 1. A project whose note states the goal and two decisions.
  const work = await api<{ id: string }>("/api/works", "POST", { title: "HNMR 재도전 준비", cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title: "HNMR 재도전 준비" });
  let page = await api<ProjectPage>(`/api/projects/${work.id}`);
  page = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# HNMR 재도전 준비\n\n목표: ${GOAL}\n`, baseRevision: page.note.revision })).page;
  for (const text of DECISIONS) page = (await api<ProjectWrite>(`/api/projects/${work.id}/entries`, "POST", { section: "decision", text, baseRevision: page.note.revision })).page;
  check("the note states the goal and two decisions", page.note.decisions.length === 2 && (page.note.free ?? page.note.body).includes(GOAL), `${page.note.decisions.length} decisions`);

  // 2. Entrance B, with the tabs the screen hands over.
  const started = await api<{ proposal: { id: string; state: string }; session: Session; sent: boolean; problem: string | null }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, tabs: [{ title: "M2PI 회신", url: "https://example.org/m2pi/reply" }], activate: true });
  check("the creator conversation started and its first request was sent", started.sent && started.session.creator?.proposalId === started.proposal.id && started.proposal.state === "interviewing", started.problem ?? "");
  const creator = started.session;
  const first = await idleAfter(creator.id, 1);
  const answer1 = await lastAnswer(creator.id);
  writeFileSync(join(out, "creator-answer-1.txt"), answer1);
  check("the creator's first turn ended", first);
  check("the creator's instructions reached the engine", answer1.includes("크리에이터 안내: 받음"), answer1.split("\n")[0]);
  check("the material carried the project note", answer1.includes("받은 자료: 프로젝트 노트 있음"));
  check("it showed what it understood, the goal marked as from the record", answer1.includes(`- [기록에서 확인] 목표는 ${GOAL} (근거: 프로젝트 노트)`) && DECISIONS.every((decision) => answer1.includes(decision)));
  check("AC-21: it did not ask for the goal the note states", !/목표는 무엇인가요|목표가 무엇|목표를 알려/.test(answer1));
  const list1 = await items(creator.id);
  const tool = list1.find((item) => item.kind === "tool" && item.title.includes("workbench-bot propose"));
  check("the plan was written through workbench-bot, without an approval card", Boolean(tool && tool.kind === "tool" && tool.status === "completed" && tool.output?.includes("제안을 받았습니다 · 판 1")) && !list1.some((item) => item.kind === "approval"), tool?.kind === "tool" ? tool.output?.split("\n")[0] : "no tool");
  const shown = list1.find((item) => item.kind === "user");
  check("the conversation shows the short line, not the material", shown?.kind === "user" && shown.text === "이 프로젝트에 팀 꾸리기를 시작합니다.", shown?.kind === "user" ? shown.text : "");

  // 3. The plan as the person reads it.
  const view1 = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  writeFileSync(join(out, "plan-1.md"), view1.plan ?? "(none)");
  const hash1 = view1.proposal.revisions.at(-1)?.hash ?? "";
  check("the plan Markdown names the goal from the note", Boolean(view1.plan?.includes("## 작전지도") && view1.plan.includes(`### 목표\n${GOAL}`)));
  check("…marks the record sentences and asks the one open question", Boolean(/^- \[기록에서 확인\] 이미 정한 결정: (?:\d{4}-\d{2}-\d{2} )?이번에는 요청서 준비까지만 한다/m.test(view1.plan ?? "") && Boolean(view1.plan?.includes("### 정할 것\n- 이번 목표는 요청서 준비까지인가요"))));
  check("…shows no JSON", !/[{}]/.test(view1.plan ?? "{"));
  const snapshot = await api<Snapshot>("/api/snapshot");
  check("the list can tell the creator conversation apart", snapshot.sessions.find((session) => session.id === creator.id)?.creator?.proposalId === started.proposal.id);

  // 4. The person answers the question: revision 2; the creator hears it and writes the same plan with the answer.
  const answered = await api<{ hash: string }>(`/api/bots/proposals/${started.proposal.id}/answers`, "POST", { questionId: "end", answer: "요청서 준비까지", hash: hash1 });
  check("the answer made revision 2", answered.hash !== hash1 && /^[a-f0-9]{64}$/.test(answered.hash));
  const second = await idleAfter(creator.id, 2);
  const answer2 = await lastAnswer(creator.id);
  writeFileSync(join(out, "creator-answer-2.txt"), answer2);
  check("the creator heard the answer and wrote the plan again", second && answer2.includes("답을 반영했습니다: 요청서 준비까지"), answer2.split("\n").at(-2) ?? "");
  const view2 = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  writeFileSync(join(out, "plan-2.md"), view2.plan ?? "(none)");
  const current = view2.proposal.revisions.at(-1)!;
  check("the creator's same plan with the answer is the same revision (no third one)", view2.proposal.revisions.length === 2 && current.hash === answered.hash, `${view2.proposal.revisions.length} revisions`);
  check("the plan shows the person's answer", Boolean(view2.plan?.includes("- (답함) 이번 목표는 요청서 준비까지인가요, 업체의 수정 완료 확인까지인가요? → 요청서 준비까지")));

  // 5. Approval bound to the hash.
  const old = await call(`/api/bots/proposals/${started.proposal.id}/approve`, "POST", { hash: hash1 });
  check("approving with revision 1's hash is refused with the line", old.status === 409 && (old.body as { message?: string }).message === "제안이 바뀌었습니다. 다시 확인해 주세요.", JSON.stringify(old.body));
  const approved = await call(`/api/bots/proposals/${started.proposal.id}/approve`, "POST", { hash: current.hash });
  const approval = approved.body as ProposalApproval;
  check("approving with revision 2's hash is accepted", approved.status === 200 && approval.state === "approved" && approval.hash === current.hash && /^[a-f0-9]{64}$/.test(approval.provisionId), JSON.stringify(approved.body));
  const twice = await call(`/api/bots/proposals/${started.proposal.id}/approve`, "POST", { hash: current.hash });
  // The same approval: the same hash, time and provisioning (0.5.7 B3 started it with the first press; its state moves on).
  const same = (body: unknown) => { const { hash, provisionId, approvedAt, provision } = body as ProposalApproval; return JSON.stringify([hash, provisionId, approvedAt, provision?.id ?? null]); };
  check("approving twice answers the same result", twice.status === 200 && same(twice.body) === same(approved.body));
  const device = await fetch(`${ready.url}/api/bots/proposals/${started.proposal.id}/approve`, { method: "POST", headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json", "x-workbench-device": "phone" }, body: JSON.stringify({ hash: current.hash }) });
  check("a paired device's request is refused", device.status === 403);
  const summaries = await api<{ id: string; state: string }[]>(`/api/bots/proposals?workId=${work.id}`);
  // Approving starts the provisioning (0.5.7 B3): approved → provisioning → active.
  const listed = summaries.find((entry) => entry.id === started.proposal.id)?.state ?? "";
  check("the list shows it approved", ["approved", "provisioning", "active"].includes(listed), listed);

  // ── 0.5.8 51d ─────────────────────────────────────────────────────────────────────────────────────
  const TODAY_Q = "지금은 이 일을 어떻게 하시나요?";
  const TODAY_A = "회의 자료를 모은다 / 보고서를 쓴다 / 슬라이드로 옮긴다 / 회의에서 발표한다";
  const project = async (title: string, body: string) => {
    const made = await api<{ id: string }>("/api/works", "POST", { title, cwd: null });
    await api(`/api/works/${made.id}`, "PATCH", { title });
    const first = await api<ProjectPage>(`/api/projects/${made.id}`);
    await api<ProjectWrite>(`/api/projects/${made.id}/body`, "PUT", { body, baseRevision: first.note.revision });
    return made.id;
  };
  type Started = { proposal: { id: string; state: string }; session: Session; sent: boolean; problem: string | null };
  const viewOf = (id: string) => api<ProposalView>(`/api/bots/proposals/${id}`);

  // 6. An activity goal in the note → the goal as a result, what is removed, and 지금은 어떻게 asked once.
  const meeting = await project("학과 회의 정리", "# 학과 회의 정리\n\n목표: 매주 학과 회의 보고서를 발표한다.\n시험: 0.5.8\n");
  const c1 = await api<Started>("/api/bots/creators", "POST", { entrance: "team", workId: meeting });
  check("0.5.8: the creator started on a project whose goal is an activity", c1.sent, c1.problem ?? "");
  await idleAfter(c1.session.id, 1);
  const say1 = await lastAnswer(c1.session.id);
  writeFileSync(join(out, "creator-058-1.txt"), say1);
  check("0.5.8: the instructions with the 0.5.8 part reached the engine", say1.includes("0.5.8 안내: 받음"), say1.split("\n")[0]);
  check("0.5.8: it lifted the goal to a result first and showed it for correction", /^목표를 이렇게 적어도 될까요\? → 학과 교수들이/m.test(say1));
  const m1 = await viewOf(c1.proposal.id);
  writeFileSync(join(out, "plan-058-1.md"), m1.plan ?? "(none)");
  check("0.5.8: the plan shows the goal as a result beside the activity", Boolean(m1.plan?.includes("### 목표\n매주 학과 회의 보고서를 발표한다.") && m1.plan.includes("### 목표(결과로)\n학과 교수들이 이번 주에 정할 두 가지를 미리 알고, 회의에서 그 둘을 정한다")));
  check("0.5.8: …and a 「없앤 것 · 합친 것」 section", Boolean(m1.plan?.includes("### 없앤 것 · 합친 것\n- 없앰: 보고서를 슬라이드로 옮기기 — 왜:")));
  check("0.5.8: …each step its nature and why, plain words", Boolean(m1.plan?.includes("   - 성격: 내 안목이 드는 일\n   - 왜 있는가: 정할 것 두 가지를") && !/[{}]/.test(m1.plan)));
  check("0.5.8: …and asks 지금은 어떻게 (once)", Boolean(m1.plan?.includes(`### 정할 것\n- ${TODAY_Q}`)) && say1.includes(`질문: ${TODAY_Q}`));
  const h1 = m1.proposal.revisions.at(-1)!.hash;
  await api(`/api/bots/proposals/${c1.proposal.id}/answers`, "POST", { questionId: "today", answer: TODAY_A, hash: h1 });
  await idleAfter(c1.session.id, 2);
  const say2 = await lastAnswer(c1.session.id);
  writeFileSync(join(out, "creator-058-2.txt"), say2);
  const m2 = await viewOf(c1.proposal.id);
  writeFileSync(join(out, "plan-058-2.md"), m2.plan ?? "(none)");
  const last = m2.proposal.revisions.at(-1)!;
  check("HC-17: the second round does not ask again — no open question, the answer in the plan", say2.includes("답을 반영했습니다: 4가지") && !say2.includes(`질문: ${TODAY_Q}`) && last.openQuestions.every((question) => question.answer), `${m2.proposal.revisions.length} revisions`);
  check("0.5.8: the plan counts the person's steps — 지금 4가지 → 팀이 돌면 1가지", Boolean(m2.plan?.includes("### 지금은 이렇게 한다 → 팀이 돌면 내가 하는 것\n지금 내가 하는 것 4가지 → 팀이 돌면 내가 하는 것 1가지")));
  const a1 = await call(`/api/bots/proposals/${c1.proposal.id}/approve`, "POST", { hash: last.hash });
  check("0.5.8: the team plan is approved as in 0.5.7", a1.status === 200 && /^[a-f0-9]{64}$/.test((a1.body as ProposalApproval).provisionId), JSON.stringify(a1.body).slice(0, 200));
  let teamRun: WorkflowRun | null = null;
  await wait(async () => { teamRun = (await api<WorkflowRun[]>(`/api/bots/runs?workId=${meeting}`)).find((entry) => entry.state === "waiting_external") ?? null; return Boolean(teamRun); });
  check("0.5.8: its run is going (waiting for the reply at step 2)", Boolean(teamRun), teamRun ? (teamRun as WorkflowRun).state : "no run");
  const runNow = teamRun as WorkflowRun | null;

  // 7. Called back: tools-changed — the earlier answers reach it; a plan that asks again is refused by the gateway.
  const back = async (body: Record<string, unknown>, file: string, turns = 1) => {
    const started = await api<Started>("/api/bots/creators", "POST", body);
    await idleAfter(started.session.id, turns);
    const said = await lastAnswer(started.session.id);
    writeFileSync(join(out, file), said || JSON.stringify({ started, session: await sessionOf(started.session.id), items: await items(started.session.id) }, null, 1));
    return { started, said };
  };
  const tc = await back({ entrance: "tools-changed", workId: meeting, lines: ["정리 역할의 엔진: Claude → Codex", "시험: 다시 묻기"] }, "creator-058-tools-changed.txt");
  check("tools-changed reaches the engine with its paragraph and its material", tc.started.sent && tc.said.includes("다시 불려 옴: 도구가 바뀐 뒤 다시 보기") && tc.said.includes("다시 불려 옴 안내: 도구가 바뀜") && tc.said.includes("바뀐 것") && tc.said.includes("첫 줄: 정리 역할의 엔진: Claude → Codex"), tc.said.split("\n").slice(1, 5).join(" | "));
  check("HC-17: the material carries the earlier answers", tc.said.includes("앞에서 이미 답한 것: 있음"));
  const tcFirst = (await viewOf(tc.started.proposal.id)).proposal.revisions[0];
  const filled = tcFirst?.openQuestions.find((question) => question.id === "today");
  check("HC-17: a plan that asks 지금은 어떻게 again is not left open — the gateway fills it from the record and says so", tc.said.includes("다시 물으려 한 계획: 받음 — 이미 답한 질문 1개는 묻지 않고 그 답으로 채웠습니다(기록에서 확인).") && filled?.answeredBy === "record" && filled.answer === TODAY_A, tc.said.split("\n").filter((line) => line.startsWith("다시 물으려") || line.startsWith("계획:")).join(" | "));

  // 8. amend (a running team), reframe (a stopped step), shorten (the caller's material).
  if (runNow) {
    const am = await back({ entrance: "amend", runId: runNow.id }, "creator-058-amend.txt");
    check("amend reaches the engine with the run so far and the approved plan", am.started.sent && am.said.includes("다시 불려 옴: 남은 계획 고치기") && am.said.includes("다시 불려 옴 안내: 남은 계획 고치기") && am.said.includes("승인된 계획") && am.said.includes("지금까지의 실행"), am.said.split("\n").slice(1, 5).join(" | "));
    const amended = await viewOf(am.started.proposal.id);
    const ah = amended.proposal.revisions.at(-1)?.hash ?? "";
    const aa = await call(`/api/bots/proposals/${am.started.proposal.id}/approve`, "POST", { hash: ah });
    const body = aa.body as ProposalApproval;
    // 0.5.8 55a (B3): approving it applies it to the running team (or asks about an in-flight step it changes) — never a provisioning.
    check("amend: its revision is approved bound to the hash, not provisioned", aa.status === 200 && body.hash === ah && body.provision === null && /바꾸었습니다|카드로 묻습니다|다음 일감부터/.test(body.provisionProblem ?? ""), JSON.stringify(aa.body).slice(0, 200));
    const step = runNow.steps.find((entry) => entry.seq === 2)!;
    const rf = await back({ entrance: "reframe", runId: runNow.id, stepId: step.id, lines: ["같은 회신을 세 번 기다렸습니다"] }, "creator-058-reframe.txt");
    check("reframe reaches the engine with the step, its goal and what failed", rf.started.sent && rf.said.includes("다시 불려 옴: 질문을 바꾼다") && rf.said.includes("다시 불려 옴 안내: 질문을 바꾼다") && rf.said.includes("막힌 단계") && rf.said.includes("같은 회신을 세 번 기다렸습니다"), rf.said.split("\n").slice(1, 6).join(" | "));
  } else for (const name of ["amend reaches the engine", "amend: not provisioned", "reframe reaches the engine"]) check(name, false, "no running run");
  const sh = await back({ entrance: "shorten", workId: meeting, lines: ["1번 단계는 세 번 모두 사람이 손대지 않고 지나갔습니다"] }, "creator-058-shorten.txt");
  check("shorten reaches the engine with the material the caller handed in", sh.started.sent && sh.said.includes("다시 불려 옴: 다음에는 더 짧게") && sh.said.includes("다시 불려 옴 안내: 다음에는 더 짧게") && sh.said.includes("첫 줄: 1번 단계는 세 번 모두 사람이 손대지 않고 지나갔습니다"), sh.said.split("\n").slice(1, 5).join(" | "));

  // 9. An answer `tool`: no team, no provisioning id — the line in the project note.
  const syllabus = await project("강의계획서 한글로", "# 강의계획서 한글로\n\n목표: 강의계획서를 HWPX로 학과에 낸다.\n시험: 0.5.8 도구\n");
  const c3 = await api<Started>("/api/bots/creators", "POST", { entrance: "team", workId: syllabus });
  await idleAfter(c3.session.id, 1);
  const say3 = await lastAnswer(c3.session.id);
  writeFileSync(join(out, "creator-058-tool.txt"), say3);
  const m3 = await viewOf(c3.proposal.id);
  writeFileSync(join(out, "plan-058-tool.md"), m3.plan ?? "(none)");
  check("tool: the plan says 팀이 필요 없습니다 with the note line, no roles", Boolean(m3.plan?.includes("**팀이 필요 없습니다.**") && m3.plan.includes("이 일은 팀 없이: 강의계획서.md를 번들 변환기 md-to-hwpx로 한 번에 HWPX로 바꿉니다") && m3.plan.includes("### 역할\n팀 없이 끝나는 답이라 역할이 없습니다.")));
  const h3 = m3.proposal.revisions.at(-1)!.hash;
  const ap3 = await call(`/api/bots/proposals/${c3.proposal.id}/approve`, "POST", { hash: h3 });
  check("tool: approving it as a team is refused with the line", ap3.status === 409 && (ap3.body as { message?: string }).message === "이 계획은 팀 없이 끝나는 답이라 만들 팀이 없습니다. 「이대로 받기」로 프로젝트 노트에 남겨 주세요.", JSON.stringify(ap3.body));
  const ac3 = await call(`/api/bots/proposals/${c3.proposal.id}/accept`, "POST", { hash: h3 });
  const taken = ac3.body as NoTeamAcceptance;
  check("tool: 이대로 받기 — accepted, written", ac3.status === 200 && taken.written && taken.state === "approved", JSON.stringify(ac3.body).slice(0, 200));
  const after3 = await viewOf(c3.proposal.id);
  check("tool: no provisioning id", after3.proposal.provisionId === null && after3.proposal.approvedHash === h3);
  const page3 = await api<ProjectPage>(`/api/projects/${syllabus}`);
  check("tool: the line is in the project note", `${page3.note.free ?? ""}\n${page3.note.body}`.includes("이 일은 팀 없이: 강의계획서.md를 번들 변환기 md-to-hwpx로 한 번에 HWPX로 바꿉니다"));
  const teams3 = await api<unknown[]>(`/api/bots/teams?workId=${syllabus}`);
  check("tool: no team was made", teams3.length === 0, `${teams3.length} teams`);
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.message : String(error));
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise((done) => child!.once("exit", done));
    console.log(`gateway ${child.pid} stopped`);
  }
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
