// 사안 (0.5.7 D1) end to end with the built gateway and the stand-in engines (ux/briefs/cases-057-brief.md):
//   two experts' missions (Claude, Codex) find the same file → ONE case with two discoveries and ONE notice;
//   a third (Claude) files a same-titled matter of another round with another primary source → a SECOND case and a
//   merge candidate (never merged);
//   the person dismisses the first → the same filing again changes nothing (recorded on the closed case, no notice);
//   the file changes → the case is reopened with the change named, and the person is told once more;
//   a quiet run ("새로 알릴 것 없음", nothing filed) is marked on its mission run row; the filing runs count their cases.
// Every run goes the real way: the mission's run (지금 살펴보기) under its read-only grant, the engine runs
// `workbench-bot case file …` through its own command runner, the broker decides the line, the gateway resolves and
// hashes the file, matches by rule and puts the notice in the conversation (an attention item).
// Real parts: the built gateway (apps/host/dist): routes, missions, the broker, the adapters, the engine tool.
// Stand-ins: the engines (fake-claude.mjs, fake-codex.mjs with fake-cases.mjs), the keyring (fake-secret.mjs).
// Usage (through ux/run-isolated.sh, after the host build):  node scripts/cases-check.ts <out-dir>
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Case, CaseView, ExpertView, Mission, MissionView, Provider, Snapshot, TranscriptItem } from "@workbench/contracts";
import { gatewayLaunch } from "./fixtures/launch-gateway.ts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-cases-check")); mkdirSync(out, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), "wb-cases-check-"));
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
const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, json: (text ? JSON.parse(text) : null) as Record<string, unknown> };
};
const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const { status, json } = await call(method, path, body);
  if (status >= 400) throw new Error(`${method} ${path}: ${status} ${JSON.stringify(json).slice(0, 300)}`);
  return json as T;
};
const snapshot = () => api<Snapshot>("GET", "/api/snapshot");
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>("GET", `/api/sessions/${id}/items`)).items;
const ends = async (id: string) => (await items(id)).filter((item) => item.kind === "turnEnd").length;
const idle = async (id: string, count: number) => (await ends(id)) >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle";
const notices = async (id: string) => (await items(id)).filter((item): item is Extract<TranscriptItem, { kind: "notice" }> => item.kind === "notice" && item.id.startsWith("case:"));
const openCases = async () => (await api<{ cases: Case[] }>("GET", "/api/bots/cases")).cases;
const caseAttention = async (sessionIds: string[]) => {
  const all = (await snapshot()).attention?.events ?? [];
  const caseItems = new Set<string>();
  for (const id of sessionIds) for (const item of await notices(id)) caseItems.add(`${id}/${item.id}`);
  return all.filter((event) => event.kind === "input_needed" && event.resolvedAt === null && caseItems.has(`${event.taskRef.sessionId}/${event.itemId}`));
};

type Made = { expertId: string; mission: Mission; conversation: string; runs: number };

try {
  const started = gatewayLaunch(process.env.CASES_HOST_ENTRY ?? "apps/host/dist/host.mjs", resolve("scripts/fixtures/fake-secret.mjs"));
  process.on("exit", started.cleanup);
  child = spawn(started.command, started.args, {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_AGY_BIN: resolve("scripts/fixtures/fake-agy.mjs"), FAKE_AGY_STATE: join(temp, "agy-state"),
      FAKE_SECRET_OFF: join(dataDir, "keyring-off"), FAKE_ENGINE_STATE: join(temp, "fake-engine-state"), ...started.env,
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

  // The material: a mail folder both experts watch (no spaces in the paths: the engines' lines stay plain words).
  const watched = join(temp, "mail-folder");
  mkdirSync(watched, { recursive: true });
  const sheet = join(watched, "요청표-3차.md"), second = join(watched, "요청표-2차.md");
  writeFileSync(sheet, "# HNMR 요청표 3차\n- 3번: 수정 요청\n");
  writeFileSync(second, "# HNMR 요청표 2차\n- 1번: 수정 요청\n");
  const file = (key: string, title: string, source: string) => `[[case-file --key ${key} --title '${title}' --summary '업체 회신에 따라 요청표를 다시 맞춰야 합니다' --impact high --source ${source}]]`;

  const make = async (name: string, provider: Provider, purpose: string): Promise<Made> => {
    const view = await api<ExpertView>("POST", "/api/experts", { name, provider, model: null, effort: null, role: "" });
    const mission = await api<Mission>("POST", `/api/experts/${view.expert.id}/missions`, { purpose, sources: [{ kind: "folder", path: watched }], precheck: "none", notifyWhen: { minImpact: "medium", note: "" } });
    return { expertId: view.expert.id, mission, conversation: mission.sessionId!, runs: 0 };
  };
  const runOnce = async (made: Made) => {
    await api("POST", `/api/experts/${made.expertId}/missions/${made.mission.id}/run`);
    made.runs += 1;
    return wait(() => idle(made.conversation, made.runs));
  };
  const lastAnswer = async (made: Made) => { const list = await items(made.conversation); const found = list.findLast((item) => item.kind === "assistant"); return found?.kind === "assistant" ? found.text : ""; };

  const mail = await make("메일 전문가", "claude", `메일 자료를 살핍니다. ${file("hnmr-3차", "HNMR 수정 요청 건", sheet)}`);
  const journal = await make("학술지 전문가", "codex", `요청표를 살핍니다. ${file("요청표-변경", "요청표가 바뀜", sheet)}`);
  const office = await make("행정 전문가", "claude", `지난 차수 서류를 살핍니다. ${file("hnmr-2차", "HNMR 수정 요청 건", second)}`);
  const quiet = await make("조용한 전문가", "claude", "새 공지가 있으면 알립니다. [[quiet]]");
  const conversations = [mail.conversation, journal.conversation, office.conversation];

  // 1. The mail expert finds the sheet: one case, one notice.
  check("mail expert (Claude): its run ended", await runOnce(mail));
  const mailAnswer = await lastAnswer(mail);
  writeFileSync(join(out, "mail-turn.txt"), mailAnswer);
  check("…the engine filed with workbench-bot case file (under the read-only grant)", mailAnswer.includes("사안을 새로 만들었습니다"), mailAnswer.slice(0, 400));
  let cases = await openCases();
  check("…one open case, offered", cases.length === 1 && cases[0]!.state === "offered", JSON.stringify(cases.map((entry) => entry.state)));
  const first = cases[0]!;
  check("…its primary source is the file, hashed by the gateway", first.sources[0]?.kind === "file" && first.sources[0].ref === sheet && /^sha256:[a-f0-9]{64}$/.test(first.sources[0].version), JSON.stringify(first.sources[0]));
  check("…one notice (an attention item) in the mail expert's mission conversation", (await notices(mail.conversation)).length === 1 && await wait(async () => (await caseAttention(conversations)).length === 1));

  // 2. The journal expert finds the same file under another key: the same case, two discoveries, still one notice.
  check("journal expert (Codex): its run ended", await runOnce(journal));
  const journalAnswer = await lastAnswer(journal);
  writeFileSync(join(out, "journal-turn.txt"), journalAnswer);
  check("…the engine was told it joined the case", journalAnswer.includes("이번 발견을 더했습니다"), journalAnswer.slice(0, 400));
  cases = await openCases();
  check("…still one case, with two discoveries (mail, journal)", cases.length === 1 && cases[0]!.discoveries.map((entry) => entry.expertId).join() === [mail.expertId, journal.expertId].join(), JSON.stringify(cases.map((entry) => entry.discoveries.length)));
  check("…still one notice", (await notices(mail.conversation)).length + (await notices(journal.conversation)).length === 1 && (await caseAttention(conversations)).length === 1);

  // 3. Another round's sheet with the same title: a second case and a candidate, never merged.
  check("office expert (Claude): its run ended", await runOnce(office));
  cases = await openCases();
  const other = cases.find((entry) => entry.id !== first.id);
  check("…a second case (another primary source)", cases.length === 2 && other?.sources[0]?.ref === second, JSON.stringify(cases.map((entry) => entry.sources[0]?.ref)));
  const view = await api<CaseView>("GET", `/api/bots/cases/${other!.id}`);
  check("…shown as a merge candidate of the first (same title), not merged", view.candidates.length === 1 && view.candidates[0]!.caseId === first.id && view.candidates[0]!.why === "title", JSON.stringify(view.candidates));
  writeFileSync(join(out, "cases-after-three.json"), JSON.stringify(cases, null, 2));

  // 4. The person dismisses the first; the same filing again changes nothing.
  const dismissed = await api<Case>("POST", `/api/bots/cases/${first.id}/dismiss`, {});
  check("dismissed: closed, its notice answered", dismissed.state === "dismissed" && (await notices(mail.conversation))[0]?.ask === "answered" && await wait(async () => (await caseAttention(conversations)).filter((event) => event.taskRef.sessionId === mail.conversation).length === 0));
  check("mail expert again: its run ended", await runOnce(mail));
  const recorded = await lastAnswer(mail);
  const afterSame = await api<CaseView>("GET", `/api/bots/cases/${first.id}`);
  check("…the same filing is recorded on the closed case and does not reopen it", recorded.includes("기록만 했습니다") && afterSame.case.state === "dismissed" && afterSame.case.discoveries.length === 3, `${afterSame.case.state} ${afterSame.case.discoveries.length}`);
  check("…no new notice", (await notices(mail.conversation)).length === 1);

  // 5. The file really changes: reopened with the change named, the person told once more.
  writeFileSync(sheet, "# HNMR 요청표 3차\n- 3번: 업체가 수정 완료라고 회신\n");
  check("mail expert after the file changed: its run ended", await runOnce(mail));
  const reopenedAnswer = await lastAnswer(mail);
  writeFileSync(join(out, "reopen-turn.txt"), reopenedAnswer);
  const reopened = await api<CaseView>("GET", `/api/bots/cases/${first.id}`);
  check("…reopened and offered again", reopened.case.state === "offered" && reopened.case.reopened !== null, reopened.case.state);
  check("…with the change named", reopened.case.reopened?.changes.join() === `파일 ${sheet}의 내용이 바뀜`, JSON.stringify(reopened.case.reopened));
  const mailNotices = await notices(mail.conversation);
  writeFileSync(join(out, "notices.json"), JSON.stringify(mailNotices, null, 2));
  check("…one new notice that says so", mailNotices.length === 2 && mailNotices[1]!.ask === "open" && mailNotices[1]!.text.includes("닫았던 사안") && mailNotices[1]!.text.includes("의 내용이 바뀜"), mailNotices.at(-1)?.text);

  // 6. Run rows: cases filed per run; a quiet run marked.
  const mailRuns = (await api<MissionView>("GET", `/api/experts/${mail.expertId}/missions/${mail.mission.id}`)).runs;
  check("the mail mission's runs each count one case filed", mailRuns.length === 3 && mailRuns.every((run) => run.casesFiled === 1), JSON.stringify(mailRuns.map((run) => run.casesFiled)));
  check("quiet expert: its run ended", await runOnce(quiet));
  check("…filed nothing and said so: marked on its run row", await wait(async () => { const run = (await api<MissionView>("GET", `/api/experts/${quiet.expertId}/missions/${quiet.mission.id}`)).runs[0]; return run?.casesFiled === 0 && run.nothingNew === true; }));
  check("the snapshot carries the open cases", ((await snapshot()).cases ?? []).map((entry) => entry.id).sort().join() === [first.id, other!.id].sort().join());
  writeFileSync(join(out, "cases-final.json"), JSON.stringify(await api("GET", "/api/bots/cases?all=1"), null, 2));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.stack ?? error.message : String(error));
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
