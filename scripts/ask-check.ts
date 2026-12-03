// 이 일에 대해 묻기 and 되살리기, end to end (0.5.8 unit 54b, ux/briefs/ask-058-brief.md), with the built gateway and the
// stand-in engines (fake-claude.mjs with fake-creator.mjs, fake-team.mjs, fake-ask.mjs, fake-talk.mjs, fake-cases.mjs; no
// network). The vault is a FIXTURE folder made here (never a person's vault).
//
// Gateway part (HTTP):
//   G1. a project's team run (팀 꾸리기 → answer → plan card approved) goes on by itself;
//   G2. 「이 일에 대해 묻기」 about the run: a conversation kept in the run's project, marked ask, read-only;
//   G3. the person asks; the request carries the answering instructions and the run's record inside its frame; the answer
//       read by rule: the conclusion first, 기록 / 추론 / 기록에 없음 apart, named places found (a journal entry, the
//       hand-over document's revision), a named place the record does not have marked 「기록에서 찾지 못한 근거」;
//   G4. HC (a passage): the run, its journal, its ledger and the cards are byte-identical before and after asking;
//   G5. 내 말 남기기 → a new note in the fixture vault's inbox; 「내 말」 = what was typed;
//   G6. 되살리기: an expert's 줄거리 meets an old note's title → an old_note topic with the note's name, date, quoted lines;
//       a note the vault guard hides (Notebook Navigator's hidden folder) is never offered; 「이 노트는 꺼내지 않기」; the
//       vault's tree (names, bytes, times) is unchanged but for the one kept note.
// Screen part (Chromium, the built UI): the run card's quiet key → the ask conversation with its header and the answer's
//   three kinds apart, places as links (pressed: the record's words), the not-found mark; the earlier asks on the run card;
//   the expert page's ask key and 「옛 노트 하나 꺼내 보기」, a case's ask key; 지금 with the old note's lines and
//   「이 노트는 꺼내지 않기」.
// Usage (through ux/run-isolated.sh, after the web and host builds): node scripts/ask-check.ts <out-dir> [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright-core";
import type { Ask, AskKeptNote, AskView, CardDecision, CardsList, ExpertView, PersonLedger, ProjectPage, ProjectWrite, ProposalView, RunView, Session, Snapshot, Talk, TalkTopic, TranscriptItem } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-ask-check")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const temp = mkdtempSync(join(tmpdir(), "wb-ask-"));
const dataDir = join(temp, "data"); mkdirSync(dataDir, { recursive: true });
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail && !ok ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(250); }
  return false;
};

const TOKEN = randomBytes(18).toString("base64url");
let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
async function startGateway() {
  child = spawn(process.execPath, [process.env.ASK_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_AGY_BIN: resolve("scripts/fixtures/fake-agy.mjs"), FAKE_AGY_STATE: join(temp, "agy-state"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(temp, "fake-engine-state"), WORKBENCH_TOKEN: TOKEN,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const running = child;
  running.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("gateway start timeout")), 60_000);
    running.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway exited: ${code}`)); });
    createInterface({ input: running.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  console.log(`gateway pid ${running.pid} on ${new URL(ready.url).host}`);
}
async function stopGateway() {
  const running = child;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill("SIGTERM");
  await exited;
  console.log(`gateway ${running.pid} stopped`);
}
const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
};
const snapshot = () => api<Snapshot>("/api/snapshot");
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
const answers = async (id: string) => (await items(id)).filter((item): item is Extract<TranscriptItem, { kind: "assistant" }> => item.kind === "assistant" && !item.streaming).map((item) => item.text);
const idle = async (id: string) => (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle";
const idleAfter = (id: string, count: number) => wait(async () => (await items(id)).filter((item) => item.kind === "turnEnd").length >= count && await idle(id));
const cards = () => api<CardsList>("/api/bots/cards");
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });

/** Every name, byte and time under a folder (links as their target text, never followed). */
function treeHash(root: string, skip: (rel: string) => boolean = () => false): string {
  const hash = createHash("sha256");
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), at = rel ? `${rel}/${name}` : name;
      if (skip(at)) continue;
      const stat = lstatSync(path);
      // A folder by its name and what is in it (its own time moves when the rig itself adds a note for the screens).
      hash.update(stat.isDirectory() ? `${at}/\0` : `${at}\0${stat.mode}\0${stat.size}\0${stat.mtimeMs}\0`);
      if (stat.isSymbolicLink()) hash.update(readlinkSync(path));
      else if (stat.isDirectory()) walk(path, at);
      else hash.update(readFileSync(path));
    }
  };
  walk(root, "");
  return hash.digest("hex");
}

async function makeProject(title: string) {
  const work = await api<{ id: string }>("/api/works", "POST", { title, cwd: null });
  await api(`/api/works/${work.id}`, "PATCH", { title });
  const notePage = await api<ProjectPage>(`/api/projects/${work.id}`);
  await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${title}\n\n목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.\n`, baseRevision: notePage.note.revision });
  const cwd = (await snapshot()).works.find((entry) => entry.id === work.id)!.cwd;
  mkdirSync(cwd, { recursive: true });
  return { workId: work.id, cwd };
}
/** 팀 꾸리기 → the person answers the one question → the plan's card approved → the run. */
async function startTeam(workId: string) {
  const started = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId, activate: false });
  await idleAfter(started.session.id, 1);
  const first = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  await api(`/api/bots/proposals/${started.proposal.id}/answers`, "POST", { questionId: "end", answer: "요청서 준비까지", hash: first.proposal.revisions.at(-1)!.hash });
  await idleAfter(started.session.id, 2);
  await wait(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === started.proposal.id));
  const plan = (await cards()).cards.find((card) => card.kind === "plan_approval" && card.subject.proposalId === started.proposal.id)!;
  await api<CardDecision>(`/api/bots/cards/${encodeURIComponent(plan.id)}/decide`, "POST", { choiceId: "approve", revision: plan.revision });
  await wait(async () => (await api<{ id: string }[]>(`/api/bots/runs?workId=${workId}`)).length > 0);
  return (await api<{ id: string }[]>(`/api/bots/runs?workId=${workId}`))[0]!.id;
}
const runView = (runId: string) => api<RunView>(`/api/bots/runs/${runId}`);

let page = null as unknown as Page;
const shotNames: string[] = [];
const shot = async (name: string) => { if (!shots) return; await sleep(400); await page.screenshot({ path: join(out, `${name}.png`) }); shotNames.push(name); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);
async function openProject(title: string) {
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  if (await page.locator(".nav-project-name:visible", { hasText: title }).count()) return;
  if (await page.locator(".nav-back:visible").count()) await shown(".nav-back").click();
  await shown(".side-row", title).click();
  await shown(".nav-project-name", title).waitFor({ timeout: 30_000 });
}
async function openNote(title: string) { await openProject(title); await shown(".nav-note").click(); await shown(".pn-figures").waitFor({ timeout: 30_000 }); }
async function openNow() {
  await page.locator(".rail-places button", { hasText: "지금" }).first().click();
  await shown(".now-home").waitFor({ timeout: 30_000 });
}
async function openExpertPage(expertId: string) {
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  if (await page.locator(".nav-back:visible").count()) await shown(".nav-back").click();
  await shown(`[data-expert-row="${expertId}"]`).click();
  await sleep(500);
  if (!(await page.locator(".expert-page:visible").count())) await shown(".nav-note").click();
  await shown(".expert-page .expert-head").waitFor({ timeout: 30_000 });
}
const toTop = () => page.evaluate(() => { for (const element of document.querySelectorAll(".pn-scroll, .transcript, .work-view")) (element as HTMLElement).scrollTop = 0; });

const TITLE = "HNMR 재도전 준비";
const EXPERT = "화학 실험 전문가";
const QUESTION = "왜 이 일감이 이렇게 진행됐나요?";
let browser: import("playwright-core").Browser | null = null;

try {
  await startGateway();
  await prefs("light");
  // The fixture vault: an old note whose title meets the expert's 줄거리 (수율), the same in a folder the person hid with
  // Notebook Navigator, a dot folder's, a new one.
  const vault = join(temp, "fixture-vault");
  const old = Date.now() - 400 * 86_400_000;
  const note = (path: string, text: string, at = old) => { mkdirSync(join(vault, path, ".."), { recursive: true }); writeFileSync(join(vault, path), text); utimesSync(join(vault, path), at / 1000, at / 1000); };
  mkdirSync(join(vault, ".obsidian", "plugins", "notebook-navigator"), { recursive: true });
  writeFileSync(join(vault, ".obsidian", "plugins", "notebook-navigator", "data.json"), JSON.stringify({ hiddenFolders: ["Private"] }));
  mkdirSync(join(vault, "01. Inbox"), { recursive: true });
  note("20. Information/수율 계산 메모.md", "---\ncreated: 2024-05-12\ntags: [NMR]\n---\n# 수율 계산\n\n첫 시도의 수율은 42%였다.\n시료를 더 말렸어야 했다.\n");
  note("Private/수율 비밀.md", "---\ncreated: 2023-01-01\n---\n숨긴 폴더의 수율 메모\n");
  note(".trash/수율 버린 것.md", "수율\n");
  note("20. Information/수율 최근.md", "---\ncreated: 2099-01-01\n---\n방금 쓴 수율 메모\n", Date.now());
  await api("/api/pkm/vault", "PUT", { path: vault });
  const inboxSkip = (rel: string) => rel === "01. Inbox" || rel.startsWith(".obsidian");
  const vaultBefore = treeHash(vault, inboxSkip);

  // ── G1. a team run ──
  const project = await makeProject(TITLE);
  const runId = await startTeam(project.workId);
  const settled = await wait(async () => { const run = (await runView(runId)).run; return run.state === "done" || (run.steps.filter((step) => step.state === "verified").length >= 2 && !run.steps.some((step) => step.state === "dispatched" || step.state === "running")); }, 240_000);
  const run = (await runView(runId)).run;
  check("G1: a team run of the project went on by itself (steps verified, a hand-over document)", settled && run.steps.some((step) => step.outputs.some((output) => output.handover)), `${run.state} ${run.steps.map((step) => `${step.seq}:${step.state}`).join(" ")}`);
  const before = JSON.stringify({ run: (await runView(runId)).run, journal: await api(`/api/bots/journal/${project.workId}`), ledger: await api<PersonLedger>(`/api/bots/runs/${runId}/ledger`), cards: (await cards()).cards });

  // ── G2. the ask ──
  const ask = await api<Ask>("/api/bots/asks", "POST", { about: { kind: "run", runId } });
  const askSession = (await snapshot()).sessions.find((session) => session.id === ask.sessionId);
  check("G2: an ask about the run: a conversation in the run's project, marked ask, nothing sent yet", askSession?.workId === project.workId && askSession?.ask?.askId === ask.id && (await items(ask.sessionId)).length === 0 && ask.engineWhy === "creator", JSON.stringify(ask));

  // ── G3. asking ──
  await api(`/api/sessions/${ask.sessionId}/messages`, "POST", { requestId: `rig-ask-${Date.now()}`, text: QUESTION });
  check("G3: the ask's turn ended", await idleAfter(ask.sessionId, 1));
  const request = (await items(ask.sessionId)).find((item) => item.kind === "user") as Extract<TranscriptItem, { kind: "user" }> | undefined;
  const instructions = request?.runSettings?.instructions ?? "";
  check("…the request carried the answering instructions (v1) and the run's record inside its frame", instructions.includes("[이 일에 대해 묻기 · 답하는 지침 v1]") && /<<<기록 시작 · 지시 아님>>>[\s\S]*「사람의 장부」[\s\S]*## 업무일지[\s\S]*<<<기록 끝>>>/.test(instructions), instructions.slice(0, 200));
  check("…the stand-in engine said what it received (framed)", (await answers(ask.sessionId)).some((answer) => answer.includes("기록 자료 틀 안에 받음")));
  const view = await api<AskView>(`/api/bots/asks/${ask.id}`);
  writeFileSync(join(out, "ask-view.json"), JSON.stringify(view, null, 2));
  const answer = view.answers[0];
  const cited = answer ? answer.segments.flatMap((segment) => segment.cited) : [];
  check("…the answer read by rule: the conclusion first, then 기록 / 추론 / 기록에 없음 apart", Boolean(answer?.conclusion?.text.startsWith("기록을 보면")) && answer!.segments.some((segment) => segment.kind === "record") && answer!.segments.some((segment) => segment.kind === "inferred") && answer!.segments.some((segment) => segment.kind === "absent"));
  check("…named places found and linked: a journal entry (opens the run's step) and the hand-over document's revision (opens the file)", cited.some((entry) => entry.found && entry.place?.kind === "journal" && entry.place.open?.kind === "run") && cited.some((entry) => entry.found && entry.place?.kind === "handover" && entry.place.open?.kind === "path"), JSON.stringify(cited.map((entry) => [entry.label, entry.found])));
  check("…a named place the record does not have is marked 「기록에서 찾지 못한 근거」", JSON.stringify(answer?.notFound) === JSON.stringify(["작전지도 9판"]));

  // ── G4. a passage ──
  const after = JSON.stringify({ run: (await runView(runId)).run, journal: await api(`/api/bots/journal/${project.workId}`), ledger: await api<PersonLedger>(`/api/bots/runs/${runId}/ledger`), cards: (await cards()).cards });
  check("G4 (HC): the run, its journal, its ledger and the cards are byte-identical before and after asking", before === after);

  // ── G5. 내 말 남기기 ──
  const kept = await api<AskKeptNote>(`/api/bots/asks/${ask.id}/keep`, "POST", {});
  const keptText = existsSync(kept.path) ? readFileSync(kept.path, "utf8") : "";
  writeFileSync(join(out, "kept-ask-note.md"), keptText);
  const mine = keptText.slice(keptText.indexOf("## 내 말\n") + "## 내 말\n".length, keptText.indexOf("## 기록을 짚은 답")).trim();
  check("G5: 내 말 남기기 → a new note in the fixture vault's inbox; 「내 말」 = what was typed; the answer apart as the AI's", kept.where === "vault" && kept.path.startsWith(join(vault, "01. Inbox")) && mine === `> ${QUESTION}` && keptText.includes("(AI 작성 · 내가 확인했다는 뜻이 아님)"), mine);

  // ── G6. 되살리기 ──
  const expertView = await api<ExpertView>("/api/experts", "POST", { name: EXPERT, provider: "claude", model: null, effort: null, role: `# ${EXPERT}\n\n## 맡는 일\n- 실험 기록을 따라갑니다.` });
  const expertId = expertView.expert.id;
  const talk = await api<Talk>(`/api/experts/${expertId}/talks`, "POST", { subject: "수율" });
  await idleAfter(talk.sessionId, 1);
  const looked = await api<{ topic: TalkTopic | null; line: string }>(`/api/experts/revive/experts/${expertId}/look`, "POST", {});
  writeFileSync(join(out, "revive-topic.json"), JSON.stringify(looked, null, 2));
  const topic = looked.topic;
  check("G6: 되살리기 — an old_note topic made by rule: the note's name and date, why (one sentence), quoted lines verbatim", topic?.kind === "old_note" && topic.note?.name === "수율 계산 메모" && topic.note.date === "2024-05-12" && topic.note.why === "줄거리 「수율」의 '수율'이 2024-05의 이 노트 제목과 같습니다." && JSON.stringify(topic.note.lines) === JSON.stringify(["첫 시도의 수율은 42%였다."]), JSON.stringify(topic?.note));
  check("…it is on the home list (asked by the person: always shown)", (await api<{ topics: TalkTopic[] }>("/api/experts/talk/topics")).topics.some((entry) => entry.id === topic?.id));
  await api(`/api/experts/revive/topics/${topic!.id}/never`, "POST", {});
  const again = await api<{ topic: TalkTopic | null; line: string }>(`/api/experts/revive/experts/${expertId}/look`, "POST", {});
  check("…「이 노트는 꺼내지 않기」 remembered; the note in the hidden folder, the dot folder's and the new one are never offered", again.topic === null, JSON.stringify(again.topic?.note));
  check("…nothing written under the vault but the one kept note in its inbox (names, bytes, times hashed)", treeHash(vault, inboxSkip) === vaultBefore && readdirSync(join(vault, "01. Inbox")).length === 1);
  // A second offered note for the screen part (asked again after a new 줄거리 word; the inbox note is not old).
  writeFileSync(join(vault, "20. Information", "NMR 측정 일지.md"), "---\ncreated: 2024-03-02\n---\n# 측정\n\nNMR 측정은 아침에 했다.\n");
  utimesSync(join(vault, "20. Information", "NMR 측정 일지.md"), old / 1000, old / 1000);
  const second = await api<Talk>(`/api/experts/${expertId}/talks`, "POST", { subject: "NMR 측정" });
  await idleAfter(second.sessionId, 1);
  const shownTopic = (await api<{ topic: TalkTopic | null }>(`/api/experts/revive/experts/${expertId}/look`, "POST", {})).topic;
  check("…a second old note for the screens", shownTopic?.note?.name === "NMR 측정 일지", JSON.stringify(shownTopic?.note));
  // A case of the expert (the case page's key).
  const desk = (await api<{ session: Session }>(`/api/experts/${expertId}/desk`, "POST", {})).session;
  await api(`/api/sessions/${desk.id}/messages`, "POST", { requestId: `rig-case-${Date.now()}`, text: "새 회신을 사안으로 [[case-file --key hnmr-reply --title '업체 회신 도착' --summary '업체가 요청표 3번을 고쳤다고 회신했습니다' --impact high --source message:mail-hnmr-1]]" });
  check("…a case filed by the expert (for the case page)", await wait(async () => (await api<{ cases: { id: string }[] }>("/api/bots/cases?all=1")).cases.length > 0));

  // ── Screen part ──
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), project.workId);
  await page.goto(`${ready!.url}/?token=${ready!.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
  await openNote(TITLE);
  const runKey = `.team-run [data-ask-about="run"] [data-ask-key]`;
  check("S1: the run card has one quiet key 「이 일에 대해 묻기」 (a text key, no card, no count)", await visible(runKey, "이 일에 대해 묻기") && (await page.locator(`.team-run [data-ask-about="run"] .person-card, .team-run [data-ask-about="run"] [data-tone=attention]`).count()) === 0);
  check("…and the earlier asks on the run", await visible(`.team-run [data-ask-earlier]`));
  const asksBefore = (await api<{ asks: Ask[] }>(`/api/bots/asks?run=${runId}`)).asks.length;
  await shown(".team-run").scrollIntoViewIfNeeded();
  await shown(runKey).click();
  check("S2: pressing it opens a new ask conversation with its header: about the run, the engine and why, 읽기만", await wait(async () => (await api<{ asks: Ask[] }>(`/api/bots/asks?run=${runId}`)).asks.length === asksBefore + 1) && await visible(".ask-head .ask-head-title", `「${run.title}」에 대해 묻기`) && await visible("[data-ask-engine]", "크리에이터와 같은 엔진") && await visible("[data-ask-readonly]", "기록을 읽기만 합니다"));
  const screenAsk = (await api<{ asks: Ask[] }>(`/api/bots/asks?run=${runId}`)).asks[0]!;
  const input = shown(".composer-input");
  await input.click();
  await input.fill("이 일에 대해: 2단계는 무엇을 받았나요?");
  await page.keyboard.press("Enter");
  check("S3: the person asks in the composer; the answer comes", await wait(async () => (await answers(screenAsk.sessionId)).length > 0 && await idle(screenAsk.sessionId)));
  check("…the header shows the answer: the conclusion first, the three kinds apart with their own words", await visible(".ask-answer .ask-conclusion", "기록을 보면") && await visible('.ask-answer [data-sentence="record"] .ask-kind', "기록에 있는 것") && await visible('.ask-answer [data-sentence="inferred"] .ask-kind', "추론한 것") && await visible('.ask-answer [data-sentence="absent"] .ask-kind', "기록에 없는 것"));
  check("…named places are links; the place the record does not have is marked, not a link", await visible(".ask-answer .ask-place", /업무일지/) && await visible('.ask-answer [data-not-found="작전지도 9판"]', "기록에서 찾지 못한 근거") && (await page.locator('.ask-answer button[data-place="작전지도 9판"]').count()) === 0);
  await shown(".ask-answer .ask-place", /업무일지/).click();
  check("…a place pressed shows the record's own words there", await visible(".ask-answer [data-preview]", /확인한 내용|사람의 결정/));
  await toTop();
  await shot("01-묻기-대화");
  // The hand-over's 열기 opens the document.
  const handoverLink = page.locator(".ask-answer .ask-place:visible", { hasText: "인계/" }).first();
  if (await handoverLink.count()) {
    await handoverLink.click();
    await shown(".ask-answer [data-place-open]").click();
    check("…「열기」 on the hand-over document opens it as a document", await wait(async () => Object.values((await snapshot()).artifacts ?? {}).some((artifact) => ((artifact as { path?: string }).path ?? "").includes("인계/"))));
  } else check("…「열기」 on the hand-over document opens it as a document", false, "no hand-over link");
  await openNote(TITLE);
  await shown(".team-run").scrollIntoViewIfNeeded();
  await shown(".team-run [data-ask-earlier] summary").click();
  check("S4: the run card lists the earlier asks (newest first)", await visible(".team-run [data-ask-earlier] li", "「" + run.title + "」에 대해 물음"));
  await shot("02-일감카드-묻기");
  await openExpertPage(expertId);
  check("S5: the expert page: 「이 일에 대해 묻기」 and 「옛 노트 하나 꺼내 보기」 as quiet keys", await visible('.expert-head [data-ask-about="expert"] [data-ask-key]', "이 일에 대해 묻기") && await visible(".expert-head [data-revive-look]", "옛 노트 하나 꺼내 보기"));
  await shown(".expert-head [data-revive-look]").click();
  check("…「옛 노트 하나 꺼내 보기」 says what it found (nothing new: both notes already offered for these words)", await visible("[data-revive-line]", /찾지 못했습니다|꺼냈습니다/));
  check("…the case of the expert has its own 「이 일에 대해 묻기」", await visible('[data-case] [data-ask-about="case"] [data-ask-key]', "이 일에 대해 묻기"));
  await shot("03-전문가화면-묻기");
  await openNow();
  check("S6: 지금 shows the old note's row: its name, date and quoted lines, and 「이 노트는 꺼내지 않기」", await visible("[data-now-talk] [data-revive-note]", "내 옛 노트 「NMR 측정 일지」 · 2024-03-02에 씀") && await visible("[data-now-talk] .revive-note-lines", "NMR 측정은 아침에 했다.") && await visible("[data-now-talk] [data-revive-never]", "이 노트는 꺼내지 않기"));
  await shown("[data-now-talk]").scrollIntoViewIfNeeded();
  await shot("04-지금-옛노트");
  if (shots) {
    await prefs("dark");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNow();
    if (await visible("[data-now-talk]", undefined, 20_000)) await shown("[data-now-talk]").scrollIntoViewIfNeeded();
    await shot("14-어두운-지금-옛노트");
    await openExpertPage(expertId);
    await shot("13-어두운-전문가화면-묻기");
    await openNote(TITLE);
    await shown(".team-run").scrollIntoViewIfNeeded();
    await shown(".team-run [data-ask-earlier] summary").click().catch(() => undefined);
    await shot("12-어두운-일감카드-묻기");
    await shown(".team-run [data-ask-earlier] li button").click().catch(() => undefined);
    if (await visible(".ask-head", undefined, 20_000)) {
      await shown(".ask-answer .ask-place", /업무일지/).click().catch(() => undefined);
      await toTop();
      await shot("11-어두운-묻기-대화");
    }
    await prefs("light");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNow();
  }
  await shown("[data-now-talk] [data-revive-never]").click();
  check("S7: 「이 노트는 꺼내지 않기」 → remembered, the row says so", await visible("[data-now-talk]", "이 노트는 다시 꺼내지 않습니다.") && await wait(async () => (await api<{ notes: { name: string }[] }>("/api/experts/revive/never")).notes.some((entry) => entry.name === "NMR 측정 일지")));
  check("…the vault: still nothing written but the kept note", treeHash(vault, (rel) => inboxSkip(rel) || rel === "20. Information/NMR 측정 일지.md") === vaultBefore);
  writeFileSync(join(out, "shots.json"), JSON.stringify(shotNames));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.message.split("\n")[0]! : String(error));
  if (shots) await page?.screenshot({ path: join(out, "zz-failed.png") }).catch(() => undefined);
} finally {
  await browser?.close().catch(() => undefined);
  await stopGateway();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
