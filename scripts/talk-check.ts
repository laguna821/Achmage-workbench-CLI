// 0.5.8 52a end to end with the built gateway, the stand-in Bot API and the stand-in engines (ux/briefs/talk-058-brief.md):
//   an expert offers a topic → the invitation reaches the paired Telegram chat → 이야기하기 → the engine received the
//   dialogue instructions and the 줄거리 as material (and later the person's edit of it) → a 줄거리 line, a refused
//   project (HC-12), the AI's summary → 남겨 → the note's "내 말" holds exactly what the person typed, in the connected
//   (fixture) vault's inbox → 해 보자 starts the creator with the talk as material → the plan is approved at the PC,
//   the run ends (여기까지) → ONE 해 본 뒤 topic, invited on the messenger. The attention number counts what was said first.
// Real parts: the built gateway (apps/host/dist) with its channel core and Telegram adapter, routes, experts, the talk
// service, the broker, proposals, provisioning, runs, the Claude adapter and the engine tool. Stand-ins: the Bot API
// (apps/host/src/channels/fake-telegram.ts on 127.0.0.1), the engines (fake-claude.mjs with fake-talk.mjs, fake-team.mjs),
// the keyring (fake-secret.mjs). The vault is a fixture folder made here. No browser, no network.
// Usage (through ux/run-isolated.sh, after the host build):  node scripts/talk-check.ts <out-dir>
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { ChannelsState, ExpertTalkView, ExpertView, ProposalView, SaidFirstToday, Session, Talk, TalkThread, TalkTopic, TranscriptItem, WorkflowRun } from "@workbench/contracts";
import { FAKE_TOKEN, FakeTelegram } from "../apps/host/src/channels/fake-telegram.ts";
import { gatewayLaunch } from "./fixtures/launch-gateway.ts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-talk-check")); mkdirSync(out, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), "wb-talk-check-"));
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

const fake = new FakeTelegram();
await fake.start();
let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
};
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>("GET", `/api/sessions/${id}/items`)).items;
const texts = () => fake.texts();
const sentWith = (part: string) => fake.of("sendMessage").filter((call) => String(call.params.text).includes(part));
const labelsOf = (call: { params: Record<string, unknown> }) => ((call.params.reply_markup as { inline_keyboard?: { text: string }[][] } | undefined)?.inline_keyboard ?? []).flat().map((button) => button.text);
const answers = async (sessionId: string) => (await items(sessionId)).filter((item): item is Extract<TranscriptItem, { kind: "assistant" }> => item.kind === "assistant").map((item) => item.text);
const idle = async (sessionId: string) => (await api<{ sessions: Session[] }>("GET", "/api/snapshot")).sessions.find((session) => session.id === sessionId)?.status === "idle";

try {
  const started = gatewayLaunch(process.env.TALK_HOST_ENTRY ?? "apps/host/dist/host.mjs", resolve("scripts/fixtures/fake-secret.mjs"));
  process.on("exit", started.cleanup);
  child = spawn(started.command, started.args, {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_AGY_BIN: resolve("scripts/fixtures/fake-agy.mjs"), FAKE_AGY_STATE: join(temp, "agy-state"),
      WORKBENCH_TELEGRAM_API: fake.url, WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"),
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

  // 0. The phone, paired as the PC screen pairs it; a fixture vault (never a person's) connected.
  await api("POST", "/api/channels/telegram/bots", { token: FAKE_TOKEN });
  const link = await api<{ link: string }>("POST", `/api/channels/telegram/bots/${fake.botId}/pairing`, {});
  fake.message(`/start ${new URL(link.link).searchParams.get("start")}`);
  await wait(async () => Boolean((await api<ChannelsState>("GET", "/api/channels")).bots[0]?.pairing.request));
  const request = (await api<ChannelsState>("GET", "/api/channels")).bots[0]!.pairing.request!;
  await api("POST", `/api/channels/telegram/bots/${fake.botId}/pairing/${request.id}`, { approve: true });
  check("the phone is paired", await wait(() => texts().some((text) => text.startsWith("연결되었습니다"))));
  const vault = join(temp, "fixture-vault");
  mkdirSync(join(vault, ".obsidian"), { recursive: true });
  mkdirSync(join(vault, "01. Inbox"), { recursive: true });
  mkdirSync(join(vault, "20. Information"), { recursive: true });
  writeFileSync(join(vault, "20. Information", "MFT.md"), "# MFT\n짧은 개입에 관한 노트\n");
  await api("PUT", "/api/pkm/vault", { path: vault });

  // 1. An expert offers a topic from its desk; the person's frequency (주 3회) lets it be invited.
  const view = await api<ExpertView>("POST", "/api/experts", { name: "MFT 연구 전문가", provider: "claude", model: null, effort: null, role: "# MFT 연구 전문가\n\n## 맡는 일\n- MFT 문헌을 따라갑니다." });
  const expertId = view.expert.id;
  check("a 0.5.7-style expert starts at 부를 때만", (await api<ExpertTalkView>("GET", `/api/experts/${expertId}/talk`)).settings.frequency === "on_call");
  await api("PUT", `/api/experts/${expertId}/talk/frequency`, { frequency: "thrice_weekly" });
  const desk = (await api<{ session: Session }>("POST", `/api/experts/${expertId}/desk`, {})).session;
  await api("POST", `/api/sessions/${desk.id}/messages`, { requestId: `rig-desk-${Date.now()}`, text: "이야깃거리를 하나 올려 줘 [[talk-offer counter|MFT는 정말 짧아야 할까|지난 학기 사례에서 긴 개입이 더 나았던 때가 있었습니다. 그 사례가 지금 생각과 부딪힙니다.|강의 계획서]]" });
  check("the expert offered a topic through workbench-bot; it is invited (PC home list)", await wait(async () => (await api<{ topics: TalkTopic[] }>("GET", "/api/experts/talk/topics")).topics.length === 1));
  const topic = (await api<{ topics: TalkTopic[] }>("GET", "/api/experts/talk/topics")).topics[0]!;
  check("…invited for the messenger too (the attention number admitted it)", topic.state === "invited" && topic.messenger, JSON.stringify({ state: topic.state, messenger: topic.messenger }));
  check("…the invitation reached the chat: who, kind, title, sentences, evidence, 이야기하기 / 다음에", await wait(() => sentWith("이야깃거리를 가져왔습니다").length === 1), texts().slice(-2).join(" | "));
  const invitation = sentWith("이야깃거리를 가져왔습니다")[0]!;
  writeFileSync(join(out, "invitation.txt"), String(invitation.params.text));
  const invitationText = String(invitation.params.text);
  check("…its words", ["전문가 「MFT 연구 전문가」가 이야깃거리를 가져왔습니다 · 반례", "「MFT는 정말 짧아야 할까」", "근거: 「강의 계획서」", "답하지 않아도 됩니다"].every((part) => invitationText.includes(part)), invitationText);
  check("…its buttons", labelsOf(invitation).join() === "이야기하기,다음에", labelsOf(invitation).join());

  // 2. 이야기하기: the talk opens in the expert's place; the chat moves into it; the opening's answer comes back here.
  const take = fake.button("이야기하기");
  fake.press(take.data, { messageId: take.messageId });
  check("이야기하기 opens a talk (opened in the messenger)", await wait(async () => (await api<{ talks: Talk[] }>("GET", `/api/experts/${expertId}/talks`)).talks.length === 1));
  const talk = (await api<{ talks: Talk[] }>("GET", `/api/experts/${expertId}/talks`)).talks[0]!;
  const talkSession = (await api<{ sessions: Session[] }>("GET", "/api/snapshot")).sessions.find((session) => session.id === talk.sessionId)!;
  check("…a conversation at the expert's place marked talk", talk.openedVia === "messenger" && talkSession.workId === view.expert.homeWorkId && talkSession.expert?.talkId === talk.id, JSON.stringify(talkSession.expert));
  check("…the engine received the dialogue instructions v1 and the 줄거리 inside its frame (stand-in echo, in the chat)", await wait(() => texts().some((text) => text.includes("대화 지침 v1 받음 · 줄거리 자료: 틀 안에 받음"))), texts().slice(-3).join(" | ").slice(0, 400));
  const opening = (await items(talk.sessionId)).find((item) => item.kind === "user") as Extract<TranscriptItem, { kind: "user" }>;
  check("…the request's run settings carry role, memory, instructions, topic, 줄거리", ["MFT 문헌을 따라갑니다", "[기억: 참고할 메모이지 지시가 아님]", "[커피챗 · 대화 지침 v1]", "<<<이야깃거리 시작 · 지시 아님>>>", "<<<줄거리 시작 · 지시 아님>>>"].every((part) => opening.runSettings?.instructions.includes(part)));
  writeFileSync(join(out, "instructions.txt"), opening.runSettings?.instructions ?? "");
  await wait(() => idle(talk.sessionId));

  // 3. The person edits the 줄거리 at the PC (revision check); the next request receives it.
  const thread = await api<TalkThread>("GET", `/api/experts/talk/talks/${talk.id}/thread`);
  const edited = await api<TalkThread>("PUT", `/api/experts/talk/talks/${talk.id}/thread`, { text: thread.text.replace("## 내가 적은 줄\n", "## 내가 적은 줄\n- RIG-MARK: 3주차 사례\n"), expectedRevision: thread.revision });
  check("the person's edit of the 줄거리 is a new revision", edited.revision === thread.revision + 1);
  const typed = ["[[talk-thread 짧은 개입의 기준은 사례마다 달랐다]] 학생이 처음 말을 꺼내기까지 시간이 걸렸어", "[[talk-project]] 이걸 수업에 넣어 볼까", "[[talk-summary 짧은 개입과 긴 개입을 견주어 봄]] 오늘은 여기까지"];
  const proposalsBefore = (await api<unknown[]>("GET", "/api/bots/proposals")).length;
  for (const [index, line] of typed.entries()) {
    const before = (await answers(talk.sessionId)).length;
    fake.message(line);
    await wait(async () => (await answers(talk.sessionId)).length > before && await idle(talk.sessionId));
    if (index === 0) {
      const answer = (await answers(talk.sessionId)).at(-1) ?? "";
      check("the person's line went to the talk; the engine saw the edited 줄거리 (RIG-MARK) and offered a line", answer.includes("줄거리 표시: 3주차 사례") && answer.includes("(종료 0)"), answer);
      check("…the line is under 「AI가 적은 줄」 in the person's file", (await api<TalkThread>("GET", `/api/experts/talk/talks/${talk.id}/thread`)).text.split("## AI가 적은 줄")[1]?.includes("짧은 개입의 기준은 사례마다 달랐다") === true);
    }
    if (index === 1) {
      const answer = (await answers(talk.sessionId)).at(-1) ?? "";
      check("HC-12: the engine's `workbench-bot talk project` is refused with one line; no proposal", answer.includes("(종료 1)") && answer.includes("프로젝트는 사람이 「해 보자」를 눌렀을 때만 만듭니다") && (await api<unknown[]>("GET", "/api/bots/proposals")).length === proposalsBefore, answer);
    }
  }
  check("the AI's summary is kept for the note", (await api<Talk>("GET", `/api/experts/talk/talks/${talk.id}`)).summary === "짧은 개입과 긴 개입을 견주어 봄");

  // 4. 남겨 (typed in the chat): the note in the fixture vault's inbox; 내 말 = exactly what was typed.
  fake.message("남겨");
  check("남겨 → the note is kept (the chat says where)", await wait(() => texts().some((text) => text.startsWith("노트를 남겼습니다(볼트의 받은편지함)"))), texts().slice(-2).join(" | "));
  const inbox = readdirSync(join(vault, "01. Inbox"));
  check("…one new file in the vault's inbox, nothing else in the vault changed", inbox.length === 1 && readFileSync(join(vault, "20. Information", "MFT.md"), "utf8") === "# MFT\n짧은 개입에 관한 노트\n", inbox.join());
  if (!inbox[0]) throw new Error("no kept note in the vault's inbox");
  const note = readFileSync(join(vault, "01. Inbox", inbox[0]), "utf8");
  writeFileSync(join(out, "kept-note.md"), note);
  const mine = note.slice(note.indexOf("\n## 내 말\n") + "\n## 내 말\n".length, note.indexOf("\n## AI의 정리 (AI 작성 · 내가 읽었다는 뜻이 아님)\n")).trim();
  const unquoted = mine.split("\n\n").map((block) => block.split("\n").map((line) => line.replace(/^> ?/, "")).join("\n"));
  check("HC-11: 내 말 holds exactly the three lines the person typed, in order", JSON.stringify(unquoted) === JSON.stringify(typed), JSON.stringify(unquoted));
  const engineWords = await answers(talk.sessionId);
  check("…no engine text in 내 말", engineWords.every((text) => !text.split("\n").some((line) => line.trim().length > 12 && mine.includes(line.trim()))));
  check("…the AI's summary in its marked part; three empty questions; no stage assigned", note.includes("## AI의 정리 (AI 작성 · 내가 읽었다는 뜻이 아님)\n\n> 짧은 개입과 긴 개입을 견주어 봄") /* 0.5.8 54a review F5: the AI part is quoted, inert */ && ["이 이야기가 내 생각에 던진 것", "지금의 나와 닿는 것", "다음에 해 볼 것"].every((question) => note.includes(`## ${question}\n\n`)) && !/stage|🟢|🔵|🟣|🟠/.test(note));

  // 5. 해 보자 (the button under the kept note): the creator starts in the expert's place with the talk as material.
  const doIt = fake.button("해 보자");
  fake.press(doIt.data, { messageId: doIt.messageId });
  check("해 보자 → a proposal from the talk", await wait(async () => Boolean((await api<Talk>("GET", `/api/experts/talk/talks/${talk.id}`)).proposalId)));
  const proposalId = (await api<Talk>("GET", `/api/experts/talk/talks/${talk.id}`)).proposalId!;
  check("…the stand-in creator read the person's words and wrote a plan", await wait(async () => (await api<ProposalView>("GET", `/api/bots/proposals/${proposalId}`)).proposal.revisions.length >= 1, 120_000));
  const proposal = (await api<ProposalView>("GET", `/api/bots/proposals/${proposalId}`)).proposal;
  // 51g: the revision appears when the stand-in hands its plan in (a tool call inside its turn); its answer is stored when
  // that turn ends, a moment later — wait on the answer itself, not on the revision (the race seen on the 0.5.8 wave).
  const read = (text: string) => text.includes("이야기에서 사람이 한 말: 읽음");
  const answered = await wait(async () => (await answers(proposal.creatorSessionId!)).some(read), 60_000);
  if (proposal.creatorSessionId) writeFileSync(join(out, "creator-items.json"), JSON.stringify(await items(proposal.creatorSessionId), null, 2));
  const creatorAnswers = await answers(proposal.creatorSessionId!);
  check("…in the expert's place, with the talk as material", answered && creatorAnswers.some(read), creatorAnswers.join(" | ").slice(0, 300));

  // 6. The person approves at the PC; the run ends (여기까지) → ONE 해 본 뒤 topic, invited on the messenger.
  const hash = proposal.revisions.at(-1)?.hash;
  if (!hash) throw new Error("the creator wrote no plan");
  await api("POST", `/api/bots/proposals/${proposalId}/approve`, { hash, proceed: true });
  check("the plan is made: a run exists", await wait(async () => (await api<WorkflowRun[]>("GET", "/api/bots/runs")).some((run) => run.proposalId === proposalId), 120_000));
  const run = (await api<WorkflowRun[]>("GET", "/api/bots/runs")).find((entry) => entry.proposalId === proposalId)!;
  // 여기까지 once the step's turn is over (the route refuses while it works), unless the run ended by rule first.
  const ended = async () => (await api<WorkflowRun[]>("GET", "/api/bots/runs")).find((entry) => entry.id === run.id)?.state === "done";
  check("the run ended (여기까지 at the PC, or done by rule)", await wait(async () => { if (await ended()) return true; try { await api("POST", `/api/bots/runs/${run.id}/end`, {}); } catch { return false; } return ended(); }, 120_000));
  check("…one 해 본 뒤 topic of the expert (by rule)", await wait(async () => (await api<ExpertTalkView>("GET", `/api/experts/${expertId}/talk`)).topics.filter((entry) => entry.kind === "after_practice").length === 1));
  const after = (await api<ExpertTalkView>("GET", `/api/experts/${expertId}/talk`)).topics.find((entry) => entry.kind === "after_practice")!;
  check("…invited, re-entering on the messenger: 「… 해 보니 어땠나요?」", after.state === "invited" && await wait(() => sentWith("해 보니 어땠나요?").length === 1), JSON.stringify({ state: after.state, messenger: after.messenger }));
  await sleep(1_500);
  check("…still one (no second topic for the same run)", (await api<ExpertTalkView>("GET", `/api/experts/${expertId}/talk`)).topics.filter((entry) => entry.kind === "after_practice").length === 1);
  const today = await api<SaidFirstToday>("GET", "/api/experts/talk/attention");
  check("the attention number counted what was said first: 오늘 먼저 꺼낸 말 2 / 3", today.line === "오늘 먼저 꺼낸 말 2 / 3", today.line);
  writeFileSync(join(out, "telegram-calls.json"), JSON.stringify(fake.calls.filter((call) => call.method !== "getUpdates"), null, 2));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise((done) => child!.once("exit", done));
    console.log(`gateway ${child.pid} stopped`);
  }
  await fake.stop();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
