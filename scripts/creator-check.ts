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
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { ProjectPage, ProjectWrite, ProposalApproval, ProposalView, Session, Snapshot, TranscriptItem } from "@workbench/contracts";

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
