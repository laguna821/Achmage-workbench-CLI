// The talk screens on the PC, end to end in the built UI (0.5.8 unit 52b, ux/briefs/talk-web-058-brief.md):
//   an expert offers a topic → a quiet row in 지금 (no count, no badge, not one of 「정할 것」) → 「이야기하기」 → the talk
//   opens in the expert's place with its slim header (kind, topic, evidence, 줄거리 / 내 말 남기기 / 해 보자, "읽기만") →
//   the person talks in the composer → 「줄거리」: the AI's line is marked apart; the person edits and saves (a new
//   revision) → 「내 말 남기기」 → the note in the fixture vault's inbox; its 「내 말」 is exactly what was typed; 「열기」
//   opens it → 「해 보자 — 프로젝트로」 → the creator's conversation opens; no team, no project made. The expert page's
//   이야깃거리 section (waiting topic, frequency saved at once, past talk, kept note) and settings › 메신저's number.
// Real parts: the built gateway (apps/host/dist) and its routes, the talk service, the broker, the built UI (apps/web/dist)
// in Chromium (headless shell). Stand-ins: the engines (fake-claude.mjs with fake-talk.mjs), the keyring. The vault is a
// fixture folder made here. No network. The gateway is stopped by its PID.
// Usage (through ux/run-isolated.sh, after the web and host builds): node scripts/talk-web-check.ts <out-dir> [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright-core";
import type { CardsList, ExpertTalkView, ExpertView, ProposalSummary, Session, Snapshot, Talk, TalkThread, TalkTopic, Team, TranscriptItem } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-talk-web")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const temp = mkdtempSync(join(tmpdir(), "wb-talk-web-"));
const dataDir = join(temp, "data"); mkdirSync(dataDir, { recursive: true });
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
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
  child = spawn(process.execPath, [process.env.TALK_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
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
const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });

let page = null as unknown as Page;
const shotNames: string[] = [];
const shot = async (name: string) => { if (!shots) return; await sleep(300); await page.screenshot({ path: join(out, `${name}.png`) }); shotNames.push(name); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);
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
async function openSettingsMessenger() {
  await page.keyboard.press("Control+,");
  await shown(".settings-nav").waitFor({ timeout: 30_000 });
  await shown('.settings-nav [data-section="messenger"]').click();
  await shown("[data-said-first]").waitFor({ timeout: 30_000 });
}
async function closeSettings() { await page.keyboard.press("Escape"); await sleep(300); }
async function say(sessionId: string, text: string) {
  const before = (await answers(sessionId)).length;
  const input = shown(".composer-input");
  await input.click();
  await input.fill(text);
  await page.keyboard.press("Enter");
  return wait(async () => (await answers(sessionId)).length > before && await idle(sessionId));
}

const EXPERT = "MFT 연구 전문가";
const TITLE = "MFT는 정말 짧아야 할까";
const INVITATION = `「${EXPERT}」가 이야깃거리를 가져왔습니다 · 반례: ${TITLE}`;
// What the person types in the talk. The bracketed part at the end is the stand-in engine's cue (it makes the
// stand-in offer a 줄거리 line / its summary through `workbench-bot`, as a model would); it is the person's text all the same.
const TYPED = [
  "학생이 처음 말을 꺼내기까지 시간이 걸렸어요. 짧게 끊었으면 놓쳤을 거예요. [[talk-thread 짧은 개입의 기준은 사례마다 달랐다]]",
  "그럼 '짧다'의 기준을 시간 말고 다른 걸로 잡아야 할까요? [[talk-summary 짧은 개입과 긴 개입을 견주어 봄]]",
];
let browser: import("playwright-core").Browser | null = null;

try {
  await startGateway();
  await prefs("light");
  const vault = join(temp, "fixture-vault");
  mkdirSync(join(vault, ".obsidian"), { recursive: true });
  mkdirSync(join(vault, "01. Inbox"), { recursive: true });
  mkdirSync(join(vault, "20. Information"), { recursive: true });
  writeFileSync(join(vault, "20. Information", "MFT.md"), "# MFT\n짧은 개입에 관한 노트\n");
  await api("/api/pkm/vault", "PUT", { path: vault });

  // 1. An expert (주 3회) offers a topic from its desk.
  const view = await api<ExpertView>("/api/experts", "POST", { name: EXPERT, provider: "claude", model: null, effort: null, role: `# ${EXPERT}\n\n## 맡는 일\n- MFT 문헌을 따라갑니다.` });
  const expertId = view.expert.id;
  await api(`/api/experts/${expertId}/talk/frequency`, "PUT", { frequency: "thrice_weekly" });
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
  page = await context.newPage();
  await page.goto(`${ready!.url}/?token=${ready!.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
  await openNow();
  await sleep(1_500);
  const railBefore = (await page.locator(".nav-rail").textContent()) ?? "";
  const desk = (await api<{ session: Session }>(`/api/experts/${expertId}/desk`, "POST", {})).session;
  await api(`/api/sessions/${desk.id}/messages`, "POST", { requestId: `rig-desk-${Date.now()}`, text: `이야깃거리를 하나 올려 줘 [[talk-offer counter|${TITLE}|지난 학기 사례에서 긴 개입이 더 나았던 때가 있었습니다. 그 사례가 지금 생각과 부딪힙니다.|강의 계획서]]` });
  check("the expert offered a topic; it is invited", await wait(async () => (await api<{ topics: TalkTopic[] }>("/api/experts/talk/topics")).topics.length === 1));
  await wait(() => idle(desk.id));


  // 2. 지금: the quiet row.
  await openNow();
  const row = "[data-now-talk] .talk-topic";
  check("지금 shows the invitation as a quiet row with the exact words", await visible(`${row} [data-invitation-line]`, INVITATION), (await page.locator("[data-now-talk]").textContent().catch(() => "")) ?? "");
  check("…with 「이야기하기」 / 「다음에」 and the line that it goes away by itself", await visible(`${row} [data-topic-key="take"]`, "이야기하기") && await visible(`${row} [data-topic-key="later"]`, "다음에") && await visible(`${row} [data-lapse-line]`, /답하지 않아도 됩니다\. 그대로 두면 .+에 저절로 사라집니다\./));
  const cards = await api<CardsList>("/api/bots/cards");
  const railText = (await page.locator(".nav-rail").textContent()) ?? "";
  check("…no badge, no count: not in 「정할 것」 (no card), the rail unchanged, nothing counted in the row", cards.cards.length === 0 && railText === railBefore && (await page.locator("[data-now-talk] .nav-count, [data-now-talk] .now-count, [data-now-talk] [data-tone=attention]").count()) === 0 && (await page.locator("[data-now-cards] .cards-now-head", { hasText: "정할 것" }).count()) === 0, `${railBefore.slice(0, 80)} → ${railText.slice(0, 80)}`);
  await shown("[data-now-talk]").scrollIntoViewIfNeeded();
  await shot("01-지금-이야깃거리");

  // 3. 이야기하기 → the talk with its header.
  await shown(`${row} [data-topic-key="take"]`).click();
  check("이야기하기 opens the talk's conversation with the slim header", await visible(".talk-head") && await visible(".talk-head [data-talk-kind]", "반례") && await visible(".talk-head .talk-head-title", TITLE));
  const talk = (await api<{ talks: Talk[] }>(`/api/experts/${expertId}/talks`)).talks[0]!;
  check("…a talk in the expert's place, marked talk (gateway)", Boolean(talk) && (await snapshot()).sessions.find((session) => session.id === talk.sessionId)?.expert?.talkId === talk.id);
  check("…header: evidence, 줄거리, 내 말 남기기, 해 보자 — 프로젝트로, plan-first line and 읽기만", await visible(".talk-head-evidence", "「강의 계획서」") && await visible('[data-talk-key="thread"]', "줄거리") && await visible('[data-talk-key="keep"]', "내 말 남기기")
    && await visible('[data-talk-key="project"]', "해 보자 — 프로젝트로") && await visible("[data-talk-hint]", "계획을 먼저 보여 드립니다. 아직 아무것도 만들지 않습니다.") && await visible("[data-talk-readonly]", "이 대화는 읽기만 합니다 — 파일을 고치거나 명령을 실행하지 않습니다."));
  check("…the row is gone from 지금 (taken)", (await api<{ topics: TalkTopic[] }>("/api/experts/talk/topics")).topics.length === 0);
  check("…the opening turn ended", await wait(() => idle(talk.sessionId)));

  // 4. The person talks (in the composer).
  for (const line of TYPED) check(`the person said: ${line.slice(0, 18)}… (answered)`, await say(talk.sessionId, line));

  // 5. 줄거리: the AI's line marked apart; the person edits and saves.
  await shown('[data-talk-key="thread"]').click();
  check("「줄거리」 opens: the AI's line in its marked part, not in the person's", await visible('[data-thread-part="ai"]', "짧은 개입의 기준은 사례마다 달랐다") && await visible('[data-thread-part="ai"]', "AI가 적은 줄 — 전문가가 제안한 것을 Workbench가 붙였습니다")
    && !((await shown('[data-thread-part="mine"]').textContent()) ?? "").includes("짧은 개입의 기준"));
  const before = await api<TalkThread>(`/api/experts/talk/talks/${talk.id}/thread`);
  await shown('[data-thread-key="edit"]').click();
  const box = shown(".talk-thread-input");
  const text = await box.inputValue();
  await box.fill(text.replace("## 내가 적은 줄\n", "## 내가 적은 줄\n- 3주차 사례: 침묵이 길었다\n"));
  await shown('[data-thread-key="save"]').click();
  check("…the person's edit is saved as a new revision (revision check)", await visible(".talk-thread .talk-said", "저장했습니다.") && await wait(async () => (await api<TalkThread>(`/api/experts/talk/talks/${talk.id}/thread`)).revision === before.revision + 1));
  check("…and shows in the person's part", await visible('[data-thread-part="mine"]', "3주차 사례: 침묵이 길었다"));
  await page.evaluate(() => { let element = document.querySelector(".talk-head")?.parentElement ?? null; while (element && element.scrollHeight <= element.clientHeight) element = element.parentElement; if (element) element.scrollTop = 0; });
  await shot("03-대화-줄거리");

  // 6. 내 말 남기기 → the note in the vault's inbox; 내 말 = what was typed; 열기 opens it.
  await shown('[data-talk-key="keep"]').click();
  check("「내 말 남기기」 says where the note was written", await visible(".talk-head-kept", /노트를 남겼습니다 — 볼트의 받은편지함: .+\.md/));
  const inbox = readdirSync(join(vault, "01. Inbox"));
  check("…one new file in the vault's inbox; nothing else in the vault changed", inbox.length === 1 && readFileSync(join(vault, "20. Information", "MFT.md"), "utf8") === "# MFT\n짧은 개입에 관한 노트\n", inbox.join());
  const note = inbox[0] ? readFileSync(join(vault, "01. Inbox", inbox[0]), "utf8") : "";
  writeFileSync(join(out, "kept-note.md"), note);
  const mine = note.slice(note.indexOf("\n## 내 말\n") + "\n## 내 말\n".length, note.indexOf("\n## AI의 정리 (AI 작성 · 내가 읽었다는 뜻이 아님)\n")).trim();
  const unquoted = mine.split("\n\n").map((block) => block.split("\n").map((line) => line.replace(/^> ?/, "")).join("\n"));
  check("HC-11: the note's 「내 말」 equals exactly what was typed, in order", JSON.stringify(unquoted) === JSON.stringify(TYPED), JSON.stringify(unquoted));
  const engine = await answers(talk.sessionId);
  check("…no engine text in 「내 말」", engine.every((answer) => !answer.split("\n").some((line) => line.trim().length > 12 && mine.includes(line.trim()))));
  await shown("[data-kept-open]").click();
  check("「열기」 opens the kept note as a document (its 「내 말」 and its questions)", await visible("body", "이 이야기가 내 생각에 던진 것", 60_000) && await wait(async () => Object.values((await snapshot()).artifacts ?? {}).some((artifact) => (artifact as { path?: string }).path?.endsWith(inbox[0] ?? "@@")), 30_000));
  await shot("04-남긴-노트-열림");

  // 7. 해 보자 → the creator's conversation; no project yet.
  const worksBefore = (await snapshot()).works.filter((work) => !work.expertHome && !work.creatorHome).length;
  // Back to the talk (the note opened beside it), then 해 보자.
  if (!(await page.locator('[data-talk-key="project"]:visible').count())) await page.getByText(TITLE).first().click().catch(() => undefined);
  await shown('[data-talk-key="project"]').click();
  check("…a proposal from the talk (no project of its own)", await wait(async () => Boolean((await api<Talk>(`/api/experts/talk/talks/${talk.id}`)).proposalId)));
  const proposalId = (await api<Talk>(`/api/experts/talk/talks/${talk.id}`)).proposalId!;
  const creatorId = (await api<Talk>(`/api/experts/talk/talks/${talk.id}`)).creatorSessionId ?? "";
  check("…the creator's conversation opens on screen", await visible(".work-view .transcript", /해 보자 · /, 60_000));
  check("…the stand-in creator read the talk", await wait(async () => (await answers(creatorId)).some((answer) => answer.includes("이야기에서 사람이 한 말: 읽음")), 120_000));
  check("…its plan is shown first; the key to make the team waits for the person (nothing made)", await visible(".team-plan-foot .button.primary", /팀 만들기|승인/, 60_000));
  const proposal = (await api<ProposalSummary[]>("/api/bots/proposals")).find((entry) => entry.id === proposalId);
  const teams = await api<Team[]>("/api/bots/teams");
  check("…no project exists yet: the proposal is not approved, no team, no new project", Boolean(proposal) && proposal!.workId === null && !proposal!.approvedHash && teams.length === 0 && (await snapshot()).works.filter((work) => !work.expertHome && !work.creatorHome).length === worksBefore, JSON.stringify({ state: proposal?.state, workId: proposal?.workId, teams: teams.length }));
  await shot("05-해보자-크리에이터");

  // 8. A second topic (주 3회: the second of three) → 지금 again; the expert page section.
  await api(`/api/sessions/${desk.id}/messages`, "POST", { requestId: `rig-desk2-${Date.now()}`, text: "하나 더 [[talk-offer link|강의 평가의 침묵 문항|학생 강의 평가에 「말할 시간이 충분했다」 문항이 있습니다. 오늘 이야기와 닿아 있습니다.|강의 평가 2026-1]]" });
  const second = await wait(async () => (await api<{ topics: TalkTopic[] }>("/api/experts/talk/topics")).topics.length === 1);
  check("a second topic is invited", second, second ? "" : JSON.stringify((await api<ExpertTalkView>(`/api/experts/${expertId}/talk`)).topics.map((entry) => [entry.title, entry.state])) + " " + JSON.stringify({ desk: (await snapshot()).sessions.find((session) => session.id === desk.id), users: (await items(desk.id)).filter((item) => item.kind === "user").length }).slice(0, 1500));
  await openExpertPage(expertId);
  const section = '[data-expert-talk]';
  check("the expert page: 이야깃거리 with the waiting topic, 커피챗 시작, 지금 이야깃거리 하나", await visible(`${section} .talk-topic`, "강의 평가의 침묵 문항") && await visible(`${section} [data-talk-key="coffee"]`, "커피챗 시작") && await visible(`${section} [data-talk-key="now"]`, "지금 이야깃거리 하나"));
  check("…the past talk by its title and the kept note as a link", await visible(`${section} [data-past-talk]`, TITLE) && await visible(`${section} [data-kept-note]`, ".md"));
  check("…the frequency shows 주 3회", await visible(`${section} [data-frequency="thrice_weekly"][aria-checked="true"]`));
  check("…today's count, small", await visible(`${section} [data-said-first-small]`, /오늘 먼저 꺼낸 말 \d+ \/ 3/));
  check("…no count on the section", (await page.locator(`${section} .ui-section-count`).count()) === 0);
  await shown(`${section} [data-frequency="weekly"]`).click();
  check("the frequency is saved at once (one press)", await visible(`${section} .talk-said`, "저장했습니다 — 주 1회.") && await wait(async () => (await api<ExpertTalkView>(`/api/experts/${expertId}/talk`)).settings.frequency === "weekly"));
  await shown(section).scrollIntoViewIfNeeded();
  await shot("02-전문가화면-이야깃거리");

  // 9. Settings › 메신저: the number.
  await openSettingsMessenger();
  check("settings › 메신저: 하루에 먼저 꺼내는 말 N개, today's count and what happens over it", await visible("[data-said-first]", "하루에 먼저 꺼내는 말") && await visible("[data-said-first-today]", /오늘 먼저 꺼낸 말 \d+ \/ 3/) && await visible("[data-said-first]", "이 수를 넘는 말은 PC에만 남고 메신저로는 보내지 않습니다. 팀이 내 결정을 기다린다는 알림은 여기에 들지 않습니다."));
  await page.locator('[data-said-first] select').selectOption("2");
  check("…a change is saved at once", await visible("[data-said-first-today]", /\/ 2$/) && await wait(async () => (await api<{ daily: number }>("/api/experts/talk/attention")).daily === 2));
  await shown("[data-said-first]").scrollIntoViewIfNeeded();
  await shot("06-설정-먼저-꺼내는-말");
  await page.locator('[data-said-first] select').selectOption("3");
  await wait(async () => (await api<{ daily: number }>("/api/experts/talk/attention")).daily === 3);
  await closeSettings();

  // 10. 다음에 on 지금: the second topic is set aside and gone.
  await openNow();
  if (shots) {
    // Dark: the same places, before the second topic is set aside.
    await prefs("dark");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNow();
    if (await visible("[data-now-talk]", undefined, 20_000)) await shown("[data-now-talk]").scrollIntoViewIfNeeded();
    await shot("11-어두운-지금-이야깃거리");
    await openExpertPage(expertId);
    await shown(section).scrollIntoViewIfNeeded();
    await shot("12-어두운-전문가화면-이야깃거리");
    await shown(`${section} [data-past-talk] button`).click().catch(() => undefined);
    if (await visible(".talk-head", undefined, 20_000)) {
      await shown('[data-talk-key="thread"]').click();
      await visible('[data-thread-part="ai"]', undefined, 20_000);
      await page.evaluate(() => { let element = document.querySelector(".talk-head")?.parentElement ?? null; while (element && element.scrollHeight <= element.clientHeight) element = element.parentElement; if (element) element.scrollTop = 0; });
      await shot("13-어두운-대화-줄거리");
      await shown(".talk-head-kept-old button").click().catch(() => undefined);
      await visible("body", "이 이야기가 내 생각에 던진 것", 20_000);
      await shot("14-어두운-남긴-노트-열림");
      await shown(".side-row", "해 보자 · ").click().catch(() => undefined);
      await visible(".team-plan-foot", undefined, 20_000);
      await shot("15-어두운-해보자-크리에이터");
    }
    await openSettingsMessenger();
    await shown("[data-said-first]").scrollIntoViewIfNeeded();
    await shot("16-어두운-설정-먼저-꺼내는-말");
    await closeSettings();
    await prefs("light");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNow();
  }
  const cardsBefore = (await api<CardsList>("/api/bots/cards")).cards.length;
  await shown("[data-now-talk] [data-topic-key=\"later\"]").click();
  check("「다음에」 → the row is gone; the topic is set aside, counted nowhere (no card added)", await wait(async () => (await page.locator("[data-now-talk]:visible").count()) === 0) && (await api<ExpertTalkView>(`/api/experts/${expertId}/talk`)).topics.some((entry) => entry.state === "set_aside") && (await api<CardsList>("/api/bots/cards")).cards.length === cardsBefore && (await api<{ topics: TalkTopic[] }>("/api/experts/talk/topics")).topics.length === 0);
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
