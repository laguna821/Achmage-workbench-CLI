#!/usr/bin/env node
// A stand-in for the `claude` CLI as the Claude Agent SDK drives it (stream-json over stdio), for
// browser checks: answers `initialize`, streams a Markdown answer, asks `can_use_tool` before a
// command unless the permission mode lets it through, runs a request sent with priority "next"
// as the turn right after the current one (`queued_turn_count`), stops on `interrupt`, and reports
// rate limits, token use and compaction like Claude Code. No model is involved.
//
// What a request says decides what the fake does:
//   "길게"  a long answer (about 8 s)      "명령"  runs `ls -la` (asks first in "default" mode)
//   "압축" or "/compact"  compacts         anything else: a short answer
// Image and PDF blocks in a request are reported at the start of the answer ("받은 그림 1장 · 1234바이트").
// "스크린샷": like a browsing step, Bash saves a screenshot (Playwright CLI's output names it), then
// Read opens a second picture, which comes back as an image block.
// "/정리 …" runs the stand-in's one user skill (it says so); /compact compacts.
// "견본": a realistic turn for design screenshots: thinking, a todo plan, a command with output, a
// new file, then an answer with a heading, a list, a table, code and a quote (sample-reply.mjs).
// In plan mode ("계획 먼저") it writes a plan and ends with ExitPlanMode, which asks first; approved
// (with the mode it is set to) it goes ahead in the same turn, declined it waits.
//   "다른 세션 메시지"  after the answer another Claude Code session writes here (a cross-session
//                     message with origin "peer") and Claude Code answers it on its own
//   "[세션 잇기 k/m"  a linked-session hand-over: a reply of its own each time; with "합의:N" in the
//                     goal its last line is [[합의]] from message N on, with "되풀이" it repeats itself,
//                     "천천히" takes about 2 s and "길게" about 8 s
//   "브라우저" says whether this process was started with the agent browser's instructions (the
//          SDK sends them as `appendSystemPrompt` in initialize) and, when it was, runs
//          `playwright-cli -s=<name> open <address>` through Bash from its PATH like a model would
//   "찾아 줘: <질의>"  runs `workbench-find "<질의>"` through Bash from its PATH (leading --flags stay
//          flags), asking first unless the permission mode lets it through, and answers with the output
//   "비밀 필요: <args>"  runs `workbench-credential <args>` through Bash from its PATH (as a model asks
//          for something only the person has), and answers with its one line; a continuation
//          request ("[자동 이어 하기] '<이름>'가 준비되었습니다…") runs `workbench-credential need --name <이름>`
//   "화면 명령: <args>"  runs `playwright-cli -s=<name> <args>` after the above (with the browser's instructions)
//   "앱 창 명령: <args>"  runs `workbench-desktop <args>` through Bash from its PATH and names its status (0.6.2 E2)
//   "고쳐"  appends to the working copy the request names
//   "[[hold:<name>]]"  the turn lasts until the file <name> exists in $FAKE_ENGINE_HOLD_DIR (or a stop)
//   "[[tool <Name> <json>]]"  a tool use decided as Claude Code would (hooks, mode, can_use_tool) — grant checks
//   "[[marks]]"  steps as Claude Code reports them, nothing run: an MCP call refused with its reason, a search with
//          no match (not an error), workbench-team saying its step waits and a real error ("Exit code N" last)
//   "실패해"  the turn fails without an answer, as Claude Code reports an API error (is_error result)
// Vault notes attached to a request are named back ("받은 노트 사본: …").
//   In a messenger's own conversation (the remote's rules in the request): "<이름> 프로젝트에서 <일>" and the
//          rest of fake-remote.mjs — workbench-remote through Bash, then one line (or [[선택: …]])
//   "코덱스에서 한 작업 보고 이어서" (or 클로드 / 다른 대화): fake-peers.mjs — workbench-peers list and read
//          through Bash, then an answer naming what it read and whether it was told about the tool
//   "… 개념도 그려 줘" (a picture word and 그려 줘): fake-draw.mjs — workbench-draw through Bash when told about it
//          (and `wait` while it is drawing), then the saved file's path
//   "[[crash]]"  the process dies in the middle of the turn: it adds part of an edit to the working
//          copy the request names, streams a few lines (about 2.5 s), then exits without a result.
//          "[[crash-once]]", or "충돌:N" in a linked-session goal at hand-over N: the same, once per
//          request text (asked again with the same words, it answers; marks in $FAKE_ENGINE_STATE)
//   "[[node <script> [arg]]]"  runs `node <script> [arg]` through Bash with this engine's environment
//          (asking first in "default" mode): "a process an engine runs", for the security checks
//   "[[cp <from> <to>]]"  copies a file with a shell command (Bash, asking first in "default" mode),
//          as an engine writing a document through the shell would
//   "[팀 꾸리기 시작" / "질문에 답했습니다" (fake-creator.mjs): the bot creator writes its plan with workbench-bot propose
//   "[프로젝트 팀 단계" (fake-team.mjs): a project team member does its step with workbench-team
//   "[[case-file …]]" / "[[remember …]]" / "[[quiet]]" (fake-cases.mjs): an expert files cases or offers a lesson with workbench-bot
//   "맥락"  answers with the appended system prompt it was started with (the context card)
//   "볼트에 써: <path>"  tries the Write tool on that path; PreToolUse hooks registered by the SDK
//          are asked first (as Claude Code does) and a denial is reported; it only ever writes
//          inside the temporary folder.
// Login (setup checks): with FAKE_ENGINE_AUTH_DIR set, Claude Code is logged in only once
// <dir>/claude exists. `auth login` prints what Claude Code prints (an address for when the browser
// did not open, as an OSC 8 link) and serves it on this computer: that page shows a code, which
// logs in when typed on its input; the "automatic" address logs in when opened. It opens that
// address with WORKBENCH_OPEN_URL like Claude Code opens the browser, unless FAKE_CLAUDE_NO_BROWSER=1.

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { pagePng } from "./png.mjs";
import { remoteTurn } from "./fake-remote.mjs";
import { peerTurn } from "./fake-peers.mjs";
import { creatorTurn } from "./fake-creator.mjs";
import { teamTurn } from "./fake-team.mjs";
import { casesTurn } from "./fake-cases.mjs";
import { talkTurn } from "./fake-talk.mjs";
import { askTurn } from "./fake-ask.mjs";
import { tableTurn } from "./fake-table.mjs";
import { drawTurn } from "./fake-draw.mjs";
/** A talk or the creator 해 보자 starts (fake-talk.mjs): their words name 명령 and 맥락, so the demos leave them alone. */
const talkText = (text) => text.includes("[커피챗 · 대화 지침") || text.includes("입구: 커피챗에서") || /* 0.5.8 54a 원탁 (fake-table.mjs) */ text.includes("[원탁 · ");
import { SAMPLE_COMMAND, SAMPLE_FILE, SAMPLE_FILE_TEXT, SAMPLE_OUTPUT, SAMPLE_PLAN, SAMPLE_REPLY, SAMPLE_THINKING } from "./sample-reply.mjs";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("2.1.999 (Claude Code)");
  process.exit(0);
}
const authFile = process.env.FAKE_ENGINE_AUTH_DIR ? join(process.env.FAKE_ENGINE_AUTH_DIR, "claude") : null;
if (args[0] === "auth" && args[1] === "status") {
  if (authFile && !existsSync(authFile)) {
    console.log(JSON.stringify({ loggedIn: false, authMethod: "none", apiProvider: "firstParty" }));
    process.exit(1);
  }
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", email: process.env.WORKBENCH_FIXTURE_EMAIL || "fake@example.com", subscriptionType: "max" }));
  process.exit(0);
}
// `auth logout` removes <dir>/claude (only the stand-in's, in its temporary folder).
if (args[0] === "auth" && args[1] === "logout") {
  if (authFile) rmSync(authFile, { force: true });
  console.log("Successfully logged out from your Anthropic account.");
  process.exit(0);
}
const loginMode = args[0] === "auth" && args[1] === "login";
if (loginMode) {
  const state = randomUUID().slice(0, 8);
  const code = `CODE${state.slice(0, 4).toUpperCase()}#${state}`;
  const done = () => {
    mkdirSync(dirname(authFile ?? join(tmpdir(), "x")), { recursive: true });
    if (authFile) writeFileSync(authFile, "signed in");
    process.stdout.write("Login successful.\n");
    setTimeout(() => process.exit(0), 50);
  };
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (request.url?.startsWith("/oauth/manual")) {
      response.end(`<p>Paste this code into Claude Code:</p><code id="code">${code}</code>`);
      return;
    }
    response.end("<p>Login successful. You can close this window.</p>");
    if (request.url?.startsWith("/callback")) done();
  });
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    const manual = `http://127.0.0.1:${port}/oauth/manual?state=${state}`;
    const link = `\u001b]8;;${manual}\u0007${manual}\u001b]8;;\u0007`;
    process.stdout.write(`Opening browser to sign in… \nIf the browser didn't open, visit: ${link} \nPaste code here if prompted > `);
    const opener = process.env.WORKBENCH_OPEN_URL;
    if (opener && process.env.FAKE_CLAUDE_NO_BROWSER !== "1") spawn(process.execPath, [opener, `http://127.0.0.1:${port}/callback?code=auto&state=${state}`], { stdio: "ignore", detached: true }).unref();
  });
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim() === code) done();
    else process.stderr.write("Invalid code. Please make sure the full code was copied.\n");
  });
}

const option = (name) => {
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name) return args[index + 1];
    if (args[index].startsWith(`${name}=`)) return args[index].slice(name.length + 1);
  }
  return undefined;
};

// 0.6.2 D: the person's MCP servers as Claude Code would report them (`mcp_status`, the init frame). FAKE_CLAUDE_MCP_FILE
// holds a JSON list [{ name, status, source?, error?, transport? }] (transport "connector" = a claude.ai connector); read
// at every request, so a check can change a state between two reads. `--strict-mcp-config` hides them all, and the
// flag settings' `deniedMcpServers` hide those names — as Claude Code does. `claude mcp login <name>` marks it connected.
const flagSettings = (() => {
  const raw = option("--settings");
  if (!raw) return {};
  try { return JSON.parse(raw.trim().startsWith("{") ? raw : readFileSync(raw, "utf8")); } catch { return {}; }
})();
function personalServers() {
  if (args.includes("--strict-mcp-config") || !process.env.FAKE_CLAUDE_MCP_FILE) return [];
  let list = [];
  try { list = JSON.parse(readFileSync(process.env.FAKE_CLAUDE_MCP_FILE, "utf8")); } catch { return []; }
  const denied = new Set((flagSettings.deniedMcpServers ?? []).map((entry) => entry.serverName));
  return list.filter((server) => !denied.has(server.name));
}
const statusOf = (server) => ({
  name: server.name, status: server.status, ...(server.source ? { source: server.source, scope: server.source } : {}), ...(server.error ? { error: server.error } : {}),
  ...(server.transport ? { config: server.transport === "connector" ? { type: "claudeai-proxy", url: "https://claude.ai/mcp/fake", id: server.name } : { type: server.transport } } : {}),
});
if (args[0] === "mcp" && args[1] === "login") {
  const file = process.env.FAKE_CLAUDE_MCP_FILE;
  if (file && existsSync(file)) {
    const list = JSON.parse(readFileSync(file, "utf8"));
    for (const server of list) if (server.name === args[2]) { server.status = "connected"; delete server.error; }
    writeFileSync(file, JSON.stringify(list));
  }
  console.log(`Authentication successful for ${args[2]} (stand-in).`);
  process.exit(0);
}

// FAKE_ENGINE_ARGS_LOG: one JSON line per conversation process started (its id, its arguments, the
// session variable Workbench gave it) — the checks of what an engine is started with.
if (process.env.FAKE_ENGINE_ARGS_LOG && !args.includes("--version") && args[0] !== "auth") {
  appendFileSync(process.env.FAKE_ENGINE_ARGS_LOG, `${JSON.stringify({ engine: "claude", pid: process.pid, args, session: process.env.WORKBENCH_SESSION ?? null })}\n`);
}

const MODEL = "claude-fake-1";
const CONTEXT_WINDOW = 200_000;
const sessionId = option("--resume") ?? randomUUID();
let permissionMode = option("--permission-mode") ?? "default";
let initialized = false;
let used = 14_000;
let rateUsed = 0.31;
let turn = null; // { interrupted }
let appendSystemPrompt = null; // from initialize: the context card
let preToolUse = []; // from initialize: [{ matcher, hookCallbackIds }]
const queue = []; // { text, uuid } user messages waiting to run
const waiting = new Map(); // control request id -> resolve
let browser = null; // { name } when started with the agent browser's instructions

function runCommand(line) {
  return new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", line], { cwd: process.cwd(), env: process.env });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("exit", (code) => resolve({ code: code ?? 1, output }));
    child.on("error", (error) => resolve({ code: 127, output: String(error) }));
  });
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

/** Lines of a reply to a linked-session hand-over (null for any other request). */
function linkReply(text, engine) {
  const hop = /\[세션 잇기 (\d+)\/(\d+)/.exec(text);
  if (!hop) return null;
  if (text.includes("되풀이")) return ["같은 말을 되풀이합니다. 더 보탤 것이 없습니다."];
  const k = Number(hop[1]);
  const lines = [`${engine}의 ${k}번째 의견입니다 (${k}/${hop[2]}).`, "", `- 받은 글 ${text.length}자를 읽었습니다.`, `- 제안 ${k}: ${["2주차와 3주차를 합칩니다", "3주차는 실습으로 바꿉니다", "평가 기준을 4주차로 옮깁니다", "사전 설문을 넣습니다", "토론 시간을 늘립니다", "마지막 주에 발표를 둡니다"][(k - 1) % 6]}.`];
  const agree = /합의:(\d+)/.exec(text);
  if (agree && k >= Number(agree[1])) lines.push("", "[[합의]]");
  return lines;
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Whether this request makes the process die mid-turn ("[[crash]]"; once per text for the others). */
function crashes(text) {
  if (text.includes("[[crash]]")) return true;
  const hop = /\[세션 잇기 (\d+)\//.exec(text)?.[1];
  const planned = /충돌:(\d+)/.exec(text)?.[1];
  if (!text.includes("[[crash-once]]") && !(hop && hop === planned)) return false;
  const dir = process.env.FAKE_ENGINE_STATE || join(tmpdir(), "fake-engine-state");
  mkdirSync(dir, { recursive: true });
  const mark = join(dir, `crashed-${createHash("sha1").update(text).digest("hex")}`);
  if (existsSync(mark)) return false;
  writeFileSync(mark, "");
  return true;
}
const base = () => ({ session_id: sessionId, uuid: randomUUID() });
const event = (payload) => send({ type: "stream_event", event: payload, parent_tool_use_id: null, ...base() });

function ask(request) {
  const id = randomUUID().slice(0, 12);
  send({ type: "control_request", request_id: id, request });
  return new Promise((done) => waiting.set(id, done));
}

function systemInit() {
  if (initialized) return;
  initialized = true;
  send({
    type: "system", subtype: "init", cwd: process.cwd(), tools: ["Bash", "Read", "Edit", "Write"], mcp_servers: personalServers().map(({ name, status }) => ({ name, status })), model: MODEL,
    permissionMode, slash_commands: ["compact"], apiKeySource: "none", claude_code_version: "2.1.999", output_style: "default",
    agents: [], skills: [], plugins: [], ...base(),
  });
}

// Like Claude Code, the conversation is kept as a session file (JSONL) — only when a check gives a
// temporary CLAUDE_CONFIG_DIR, never in the user's own ~/.claude. Resumed (a fork, an import), it
// says how many requests the file it continues already holds.
const recordDir = process.env.CLAUDE_CONFIG_DIR && process.env.CLAUDE_CONFIG_DIR.startsWith(`${tmpdir()}/`) ? join(process.env.CLAUDE_CONFIG_DIR, "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-")) : null;
const recordFile = recordDir ? join(recordDir, `${sessionId}.jsonl`) : null;
let lastRecord = null;
let resumedRequests = null;
if (recordFile && existsSync(recordFile)) {
  const lines = readFileSync(recordFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  resumedRequests = lines.filter((line) => line.type === "user" && (typeof line.message?.content === "string" || (line.message?.content ?? []).some((part) => part.type === "text"))).length;
  lastRecord = lines.at(-1)?.uuid ?? null;
}
function record(type, message) {
  if (!recordFile) return;
  mkdirSync(recordDir, { recursive: true });
  const uuid = randomUUID();
  appendFileSync(recordFile, `${JSON.stringify({ parentUuid: lastRecord, isSidechain: false, userType: "external", cwd: process.cwd(), sessionId, version: "2.1.999", gitBranch: "", entrypoint: "sdk-ts", type, message, uuid, timestamp: new Date().toISOString() })}\n`);
  lastRecord = uuid;
}

async function streamText(text, chunks) {
  const id = `msg_${randomUUID().slice(0, 8)}`;
  event({ type: "message_start", message: { id, type: "message", role: "assistant", model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: used } } });
  event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  let full = "";
  for (const chunk of chunks) {
    if (turn?.interrupted) break;
    full += chunk.text;
    event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunk.text } });
    await sleep(chunk.wait);
  }
  event({ type: "content_block_stop", index: 0 });
  event({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: full.length } });
  event({ type: "message_stop" });
  const final = { id, type: "message", role: "assistant", model: MODEL, content: [{ type: "text", text: full || text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: full.length, cache_creation_input_tokens: 0, cache_read_input_tokens: used } };
  send({ type: "assistant", message: final, parent_tool_use_id: null, ...base() });
  record("assistant", final);
  return full;
}

async function compact(trigger) {
  send({ type: "system", subtype: "status", status: "compacting", ...base() });
  await sleep(300);
  const before = used;
  used = Math.round(used * 0.2);
  send({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger, pre_tokens: before, post_tokens: used, duration_ms: 300 }, ...base() });
  send({ type: "system", subtype: "status", status: null, compact_result: "success", ...base() });
}

async function runTurn(text) {
  const started = Date.now();
  turn = { interrupted: false };
  systemInit();
  send({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600, rateLimitType: "five_hour", utilization: rateUsed }, ...base() });
  let answer = "";
  if (text.includes("실패해")) {
    await sleep(150);
    turn = null;
    const usage = { input_tokens: 12, cache_creation_input_tokens: 0, cache_read_input_tokens: used, output_tokens: 0, server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 }, service_tier: "standard" };
    send({ type: "result", subtype: "success", is_error: true, result: "API Error: 가짜 오류로 응답을 끝내지 못했습니다", stop_reason: null, duration_ms: Date.now() - started, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage, modelUsage: {}, permission_denials: [], queued_turn_count: queue.length, ...base() });
    return;
  }
  // "[[hold:<name>]]": the turn runs until the file <name> appears in $FAKE_ENGINE_HOLD_DIR (a rig decides
  // how long a turn takes), or until it is stopped.
  const hold = /\[\[hold:([A-Za-z0-9_-]+)\]\]/.exec(text);
  if (hold && process.env.FAKE_ENGINE_HOLD_DIR) {
    while (!turn.interrupted && !existsSync(join(process.env.FAKE_ENGINE_HOLD_DIR, hold[1]))) await sleep(100);
  }
  if (crashes(text)) {
    // Part of an edit lands in the working copy, part of an answer streams, then the process dies.
    const working = text.match(/작업 사본만 수정하세요: (.+)/);
    if (working) appendFileSync(resolve(process.cwd(), working[1].trim()), "\n\n끊기기 전에 고친 문단입니다.\n");
    const id = `msg_${randomUUID().slice(0, 8)}`;
    event({ type: "message_start", message: { id, type: "message", role: "assistant", model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: used } } });
    event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    for (let index = 0; index < 25 && !turn.interrupted; index += 1) {
      event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `${index}번째 줄을 쓰는 중입니다.\n\n` } });
      await sleep(100);
    }
    process.exit(1);
  }
  // 이 일에 대해 묻기 (fake-ask.mjs, 0.5.8 54b): answered by its own rules from the record it received; no demo word in its
  // instructions or material ("명령", "고쳐" …) starts anything.
  const askAnswer = askTurn(text);
  if (askAnswer !== null) text = "[ask]";
  if (text.trim() === "/compact" || text.includes("압축")) {
    await compact(text.trim() === "/compact" ? "manual" : "auto");
  }
  const copy = /\[\[cp (\S+) (\S+)\]\]/.exec(text);
  if (copy) {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: `cp '${copy[1]}' '${copy[2]}'`, description: "파일 복사" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(input.command) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output || "(복사함)", is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
  }
  const script = /\[\[node (\S+)(?: (\S+))?\]\]/.exec(text);
  if (script) {
    // A Node script run through Bash with this engine's own environment, as a model (or a page that
    // steers it) would run one — the security checks use it to act as "a process an engine runs".
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: `node '${script[1]}'${script[2] ? ` '${script[2]}'` : ""}`, description: "스크립트 실행" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(input.command) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output || "(끝남)", is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
  }
  // A project team's request (fake-team.mjs), a creator called back (fake-creator.mjs, 0.5.8: its material carries the
  // approved plan, whose grant lines say "명령") and a talk (fake-talk.mjs: its instructions name 명령) are played by their
  // own rules, never by the "명령" demo.
  if (text.includes("명령") && !text.includes("[프로젝트 팀 단계") && !text.includes("[다시 불려 옴 · 입구:") && !talkText(text)) {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: "ls -la", description: "폴더 내용 확인" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls -la" }], behavior: "allow", destination: "localSettings" }], decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: allowed ? "total 0" : "The user declined this action.", is_error: !allowed }] }, parent_tool_use_id: null, ...base() });
  }
  if (permissionMode === "plan" && text.trim() !== "/compact") {
    const plan = "## 계획\n\n1. 지금 상태 살펴보기\n2. 고칠 곳 고치기\n3. 결과 확인하기";
    await streamText("", [{ text: "살펴보고 계획을 세웠습니다.\n\n", wait: 30 }]);
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { plan };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "ExitPlanMode", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    const decided = await ask({ subtype: "can_use_tool", tool_name: "ExitPlanMode", input, tool_use_id: toolId, decision_reason: "계획 확인" });
    const approved = decided?.behavior === "allow";
    const setMode = (decided?.updatedPermissions ?? []).find((update) => update.type === "setMode");
    if (approved) permissionMode = setMode?.mode ?? "default";
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: approved ? "User has approved your plan." : decided?.message ?? "declined", is_error: !approved }] }, parent_tool_use_id: null, ...base() });
    const reply = approved ? `계획대로 진행합니다 (권한: ${permissionMode}).\n\n` : "계획을 더 다듬겠습니다. 바꿀 점을 알려 주세요.\n\n";
    answer = await streamText("", [{ text: reply, wait: 30 }]);
    used += 3_000;
    const usage = { input_tokens: 12, cache_creation_input_tokens: 0, cache_read_input_tokens: used, output_tokens: 40, server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 }, service_tier: "standard" };
    const interrupted = turn.interrupted;
    turn = null;
    send({ type: "result", subtype: interrupted ? "error_during_execution" : "success", is_error: interrupted, ...(interrupted ? { errors: ["Request interrupted by user"] } : { result: answer }), stop_reason: interrupted ? null : "end_turn", duration_ms: Date.now() - started, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0.01, usage, modelUsage: {}, permission_denials: [], queued_turn_count: queue.length, ...base() });
    return;
  }
  if (text.includes("스크린샷")) {
    const step = (name, input, content) => {
      const toolId = `toolu_${randomUUID().slice(0, 8)}`;
      send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name, input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
      send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content }] }, parent_tool_use_id: null, ...base() });
    };
    const folder = join(process.cwd(), ".playwright-cli");
    mkdirSync(folder, { recursive: true });
    const stamp = Date.now();
    writeFileSync(join(folder, `page-${stamp}.png`), pagePng());
    step("Bash", { command: "playwright-cli screenshot", description: "화면 찍기" }, `### Result\n- [Screenshot of viewport](.playwright-cli/page-${stamp}.png)\n`);
    await sleep(60);
    const full = pagePng(300, 260, [31, 158, 117]);
    writeFileSync(join(folder, `full-${stamp}.png`), full);
    step("Read", { file_path: join(folder, `full-${stamp}.png`) }, [{ type: "image", source: { type: "base64", media_type: "image/png", data: full.toString("base64") } }]);
  }
  if (text.includes("[[marks]]")) {
    // Steps as Claude Code reports them (0.6.2 A3/A4), nothing run: an MCP call refused with its reason; a search with
    // no match (its exit code 1 is not an error to Claude Code); a team tool saying its step waits and a real error,
    // both failed Bash calls whose output ends with "Exit code N".
    const step = (name, input, content, failed) => {
      const toolId = `toolu_${randomUUID().slice(0, 8)}`;
      send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name, input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
      send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content, is_error: failed }] }, parent_tool_use_id: null, ...base() });
    };
    step("mcp__achmage__research_record", { spec: { tags: ["근거"] } }, [{ type: "text", text: "Unknown research request fields: tags" }], true);
    step("Bash", { command: "rg -n '없는 말' .", description: "찾기" }, "", false);
    step("Bash", { command: "workbench-team done --note 초안", description: "단계 끝내기" }, "workbench-team: 이 단계는 지금 기다리는 중입니다. 답이나 회신이 오면 Workbench가 요청을 보냅니다.\nExit code 1", true);
    step("Bash", { command: "rg -n '(' .", description: "찾기" }, "rg: regex parse error:\n    (?:()\n       ^\nerror: unclosed group\nExit code 2", true);
  }
  let browserLine = null;
  if (text.includes("브라우저")) {
    if (!browser) {
      browserLine = "브라우저 지침: 없음";
    } else {
      const address = /https?:\/\/\S+/.exec(text)?.[0] ?? "https://example.com";
      const toolId = `toolu_${randomUUID().slice(0, 8)}`;
      const input = { command: `playwright-cli -s=${browser.name} open ${address}`, description: "브라우저로 열기" };
      send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
      let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
      if (!allowed) {
        const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
        allowed = answerToTool?.behavior === "allow";
      }
      const result = allowed ? await runCommand(input.command) : { code: 1, output: "The user declined this action." };
      send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
      const title = /Page Title: (.*)/.exec(result.output)?.[1]?.trim();
      const refusal = result.output.split("\n").find((entry) => entry.startsWith("playwright-cli: "));
      browserLine = `브라우저 지침: 받음 (${browser.name}) · ${title ? `제목: ${title}` : `실패: ${refusal ?? result.output}`}`;
    }
  }
  let findLine = null;
  if (text.includes("찾아 줘:")) {
    const asked = /찾아 줘:\s*([^\n]+)/.exec(text)?.[1]?.trim() ?? "";
    const words = asked.split(/\s+/);
    const flags = [];
    while (words[0]?.startsWith("--")) flags.push(words.shift());
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: `workbench-find ${flags.length ? `${flags.join(" ")} ` : ""}"${words.join(" ").replace(/"/g, "")}"`, description: "Workbench 기록 찾기" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(input.command) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    findLine = allowed ? `workbench-find 결과 (종료 코드 ${result.code}):\n\n\`\`\`text\n${result.output.trimEnd()}\n\`\`\`` : "workbench-find: 거절됨";
  }
  let credentialLine = null;
  const credentialArgs = /비밀 필요:\s*([^\n]+)/.exec(text)?.[1]?.trim() ?? (/'([^'\n]+)'가 준비되었습니다\. 멈춘 곳에서 이어 하세요\./.exec(text) ? `need --name "${/'([^'\n]+)'가 준비되었습니다/.exec(text)[1].replace(/"/g, "")}"` : null);
  if (credentialArgs) {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: `workbench-credential ${credentialArgs}`, description: "사람만 가진 값 넘겨받기" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(input.command) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    credentialLine = allowed ? `workbench-credential: ${result.output.trim().split("\n")[0]}` : "workbench-credential: 거절됨";
  }
  // "앱 창 명령: <args>": `workbench-desktop <args>` through Bash from its PATH, as a model working an app window would
  // (0.6.2 E2: with no window chosen for the conversation, the tool answers that it waits for the person's pick).
  let desktopLine = null;
  const desktopArgs = /앱 창 명령:\s*([^\n]+)/.exec(text)?.[1]?.trim();
  if (desktopArgs) {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: `workbench-desktop ${desktopArgs}`, description: "외부 앱 창" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(input.command) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    const status = /"status":"([a-z_]+)"/.exec(result.output)?.[1];
    desktopLine = allowed ? `workbench-desktop (종료 코드 ${result.code})${status ? ` · ${status}` : ""}: ${status === "waiting_for_window" ? "앱 창을 골라 주시면 이어서 진행하겠습니다." : result.output.trim().split("\n")[0]}` : "workbench-desktop: 거절됨";
  }
  // "화면 명령: <args>": one more agent browser command after the above (a snapshot after a fill), as a model would.
  let pageLine = null;
  const pageArgs = /화면 명령:\s*([^\n]+)/.exec(text)?.[1]?.trim();
  if (pageArgs && browser) {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: `playwright-cli -s=${browser.name} ${pageArgs}`, description: "브라우저 명령" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    const result = await runCommand(input.command);
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    pageLine = `화면 명령: 종료 코드 ${result.code}`;
  }
  // A document edit: the gateway names the working copy to change; the file itself stays as it is.
  const working = text.match(/작업 사본만 수정하세요: (.+)/);
  if (text.includes("고쳐") && working) appendFileSync(resolve(process.cwd(), working[1].trim()), "\n\n고친 문단입니다. 도입부를 질문 하나로 시작하게 바꿨습니다.\n");
  // "노트에 적어: <path>": a line appended to that file through the Edit tool, as Claude Code edits.
  const noteTarget = /노트에 적어: ([^\n]+)/.exec(text)?.[1]?.trim();
  if (noteTarget) {
    const editId = `toolu_${randomUUID().slice(0, 8)}`;
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: editId, name: "Edit", input: { file_path: noteTarget, old_string: "", new_string: "엔진이 적은 줄" } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    appendFileSync(noteTarget, "\n엔진이 적은 줄\n");
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: editId, content: "edited", is_error: false }] }, parent_tool_use_id: null, ...base() });
  }
  let guardNote = "";
  const target = /볼트에 써: ([^\n]+)/.exec(text)?.[1]?.trim();
  if (target) {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { file_path: target, content: "테스트" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Write", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let denied = null;
    for (const matcher of preToolUse) {
      if (matcher.matcher && !new RegExp(`^(?:${matcher.matcher})$`).test("Write")) continue;
      for (const callbackId of matcher.hookCallbackIds ?? []) {
        const output = await ask({ subtype: "hook_callback", callback_id: callbackId, input: { session_id: sessionId, transcript_path: "", cwd: process.cwd(), hook_event_name: "PreToolUse", tool_name: "Write", tool_input: input, tool_use_id: toolId }, tool_use_id: toolId });
        if (output?.hookSpecificOutput?.permissionDecision === "deny") denied = output.hookSpecificOutput.permissionDecisionReason ?? "denied";
      }
    }
    if (!denied && target.startsWith(`${tmpdir()}/`)) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, input.content);
    }
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: denied ?? "written", is_error: Boolean(denied) }] }, parent_tool_use_id: null, ...base() });
    guardNote = denied ? `쓰기 거부: ${denied}\n\n` : `썼습니다: ${target}\n\n`;
  }
  // Grant checks (0.5.7 B2): "[[tool <Name> <json input>]]" (any number, in order), as Claude Code decides a tool use:
  // PreToolUse hooks first (deny ends it; ask goes to can_use_tool); then the permission mode — bypassPermissions runs
  // everything, acceptEdits runs Edit/Write/MultiEdit/NotebookEdit, read tools (Read/Glob/Grep/LS) never ask — and
  // anything else asks can_use_tool. An allowed Write/Edit under the temp folder writes its file; nothing else runs.
  for (const [, name, raw] of text.matchAll(/\[\[tool (\S+) (\{.*?\})\]\]/g)) {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    let input = {};
    try { input = JSON.parse(raw); } catch { /* an empty input */ }
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name, input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let verdict = null;
    let reason = null;
    for (const matcher of preToolUse) {
      if (matcher.matcher && !new RegExp(`^(?:${matcher.matcher})$`).test(name)) continue;
      for (const callbackId of matcher.hookCallbackIds ?? []) {
        const output = await ask({ subtype: "hook_callback", callback_id: callbackId, input: { session_id: sessionId, transcript_path: "", cwd: process.cwd(), hook_event_name: "PreToolUse", tool_name: name, tool_input: input, tool_use_id: toolId }, tool_use_id: toolId });
        const decision = output?.hookSpecificOutput?.permissionDecision;
        if (decision === "deny") { verdict = "deny"; reason = output.hookSpecificOutput.permissionDecisionReason ?? "denied"; }
        else if (decision === "ask" && verdict !== "deny") verdict = "ask";
        else if (decision === "allow" && verdict === null) verdict = "allow";
      }
    }
    let allowed = verdict === "allow";
    if (verdict !== "deny" && verdict !== "allow") {
      const edits = ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name);
      const reads = ["Read", "Glob", "Grep", "LS"].includes(name);
      allowed = verdict !== "ask" && (permissionMode === "bypassPermissions" || (permissionMode === "acceptEdits" && edits) || reads);
      if (!allowed) {
        const answer = await ask({ subtype: "can_use_tool", tool_name: name, input, tool_use_id: toolId, decision_reason: "확인이 필요합니다" });
        allowed = answer?.behavior === "allow";
        if (!allowed) reason = answer?.message ?? "declined";
      }
    }
    if (allowed && (name === "Write" || name === "Edit") && typeof input.file_path === "string" && input.file_path.startsWith(`${tmpdir()}/`)) {
      mkdirSync(dirname(input.file_path), { recursive: true });
      writeFileSync(input.file_path, "grant\n");
    }
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: allowed ? "done" : reason ?? "denied", is_error: !allowed }] }, parent_tool_use_id: null, ...base() });
    guardNote += `도구 ${name}: ${allowed ? "실행함" : "거절됨"}\n\n`;
  }
  // 0.6.2 E1: "[[mcp-auth <server>]]" — Claude Code's own `authenticate` stand-in for a server that needs a sign-in
  // (it answers with an address, as Claude Code does); "[[mcp-401 <server>]]" — the server's tool fails with a 401.
  for (const [, kind, server] of text.matchAll(/\[\[mcp-(auth|401) ([^\]]+)\]\]/g)) {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const name = `mcp__${server.replace(/[^A-Za-z0-9_-]/g, "_")}__${kind === "auth" ? "authenticate" : "search"}`;
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name, input: {} }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: kind === "auth" ? `Ask the user to open https://auth.example.test/${encodeURIComponent(server)} to authorize.` : "HTTP 401 Unauthorized: the access token expired", is_error: kind !== "auth" }] }, parent_tool_use_id: null, ...base() });
    guardNote += `MCP ${server}: 로그인 필요\n\n`;
  }
  const sample = text.includes("견본");
  if (sample) {
    const thinking = `msg_${randomUUID().slice(0, 8)}`;
    event({ type: "message_start", message: { id: thinking, type: "message", role: "assistant", model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: used } } });
    event({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
    event({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: SAMPLE_THINKING } });
    event({ type: "content_block_stop", index: 0 });
    event({ type: "message_stop" });
    const tool = (name, input, result) => {
      const toolId = `toolu_${randomUUID().slice(0, 8)}`;
      send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name, input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
      send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result }] }, parent_tool_use_id: null, ...base() });
    };
    tool("TodoWrite", { todos: SAMPLE_PLAN.map((step) => ({ content: step.step, activeForm: step.step, status: "completed" })) }, "Todos have been modified successfully.");
    tool("Bash", { command: SAMPLE_COMMAND, description: "평가 기준 찾기" }, SAMPLE_OUTPUT);
    await sleep(60);
    writeFileSync(join(process.cwd(), SAMPLE_FILE), SAMPLE_FILE_TEXT);
    tool("Write", { file_path: join(process.cwd(), SAMPLE_FILE), content: SAMPLE_FILE_TEXT }, `File created successfully at: ${join(process.cwd(), SAMPLE_FILE)}`);
  }
  // The remote (fake-remote.mjs): in a messenger's own conversation, work named for a project is handed over with workbench-remote.
  const remoteAnswer = await remoteTurn(text, async (line) => {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: line, description: "Workbench 리모콘" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(line) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    return result;
  }, process.env.WORKBENCH_REMOTE_SESSION ?? "claude");
  // "방금 코덱스에서 한 작업 보고 이어서 해 줘" (fake-peers.mjs): workbench-peers through Bash, then what it read.
  const peerAnswer = remoteAnswer === null ? await peerTurn(text, async (line) => {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: line, description: "같은 프로젝트의 다른 대화 읽기" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(line) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    return result;
  }, appendSystemPrompt) : null;
  // 원탁 (fake-table.mjs, 0.5.8 54a): a seat says what it received, by rules.
  const tableAnswer = remoteAnswer === null && peerAnswer === null ? await tableTurn(text) : null;
  // 커피챗 (fake-talk.mjs, 0.5.8 52a): a talk says what it received and runs workbench-bot talk …; 해 보자's creator writes a plan.
  const talkAnswer = remoteAnswer === null && peerAnswer === null ? await talkTurn(text, async (line) => {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: line, description: "커피챗 도구" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(line) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    return result;
  }) : null;
  // The bot creator (fake-creator.mjs, 0.5.7 B1): reads the material, writes the plan with workbench-bot propose.
  const creatorAnswer = remoteAnswer === null && peerAnswer === null && talkAnswer === null ? await creatorTurn(text, async (line) => {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: line, description: "작전지도 쓰기" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(line) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    return result;
  }, appendSystemPrompt) : null;
  // A project team member (fake-team.mjs, 0.5.7 B5): a step's request, played with workbench-team through Bash.
  const teamAnswer = remoteAnswer === null && peerAnswer === null && talkAnswer === null && creatorAnswer === null ? await teamTurn(text, async (line) => {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: line, description: "프로젝트 팀 단계" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(line) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    return result;
  }, process.cwd()) : null;
  // An expert (fake-cases.mjs, 0.5.7 D1): workbench-bot case file / remember through Bash, decided as any Bash line.
  const casesAnswer = remoteAnswer === null && peerAnswer === null && talkAnswer === null && creatorAnswer === null && teamAnswer === null ? await casesTurn(text, async (line) => {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: line, description: "전문가 도구" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(line) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    return result;
  }) : null;
  // "… 개념도 그려 줘" (fake-draw.mjs, 0.6.2 B3): workbench-draw through Bash when told about it, then the saved path.
  const drawAnswer = remoteAnswer === null && peerAnswer === null && talkAnswer === null && creatorAnswer === null && teamAnswer === null && casesAnswer === null ? await drawTurn(text, async (line) => {
    const toolId = `toolu_${randomUUID().slice(0, 8)}`;
    const input = { command: line, description: "그림 그리기" };
    send({ type: "assistant", message: { id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model: MODEL, content: [{ type: "tool_use", id: toolId, name: "Bash", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: used } }, parent_tool_use_id: null, ...base() });
    let allowed = permissionMode === "bypassPermissions" || permissionMode === "dontAsk";
    if (!allowed) {
      const answerToTool = await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: toolId, decision_reason: "명령 실행은 확인이 필요합니다" });
      allowed = answerToTool?.behavior === "allow";
    }
    const result = allowed ? await runCommand(line) : { code: 1, output: "The user declined this action." };
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: result.output, is_error: result.code !== 0 }] }, parent_tool_use_id: null, ...base() });
    return result;
  }, appendSystemPrompt) : null;
  if (!(text.trim() === "/compact")) {
    const steer = text.startsWith("[steer]") ? `이어서 받은 요청을 반영합니다: ${text.slice(7)}\n\n` : "";
    const skill = text.match(/^\/정리(?:\s+(.*))?$/s);
    const seen = !steer && text.match(/ \((받은 [^)]*)\)$/);
    // Vault notes attached as read-only references: name the copies, as an engine reading them would.
    const notes = [...text.matchAll(/읽기 전용 사본: ([^\n]+)/g)].map((match) => match[1].trim());
    const long = text.includes("길게");
    const lines = long ? 160 : 6;
    const chunks = [];
    if (browserLine) chunks.push({ text: `${browserLine}\n\n`, wait: 30 });
    if (findLine) chunks.push({ text: `${findLine}\n\n`, wait: 30 });
    if (credentialLine) chunks.push({ text: `${credentialLine}\n\n`, wait: 30 });
    if (desktopLine) chunks.push({ text: `${desktopLine}\n\n`, wait: 30 });
    if (pageLine) chunks.push({ text: `${pageLine}\n\n`, wait: 30 });
    if (steer) chunks.push({ text: steer, wait: 30 });
    if (text.includes("작업 폴더")) chunks.push({ text: `작업 폴더: ${process.cwd()}\n\n`, wait: 30 });
    if (resumedRequests !== null) {
      chunks.push({ text: `이어 받은 기록: 요청 ${resumedRequests}개\n\n`, wait: 30 });
      resumedRequests = null;
    }
    if (notes.length) chunks.push({ text: `받은 노트 사본: ${notes.join(" | ")}\n\n`, wait: 30 });
    if (guardNote) chunks.push({ text: guardNote, wait: 30 });
    if (text.includes("맥락") && !talkText(text)) chunks.push({ text: `맥락 카드:\n${appendSystemPrompt ?? "(없음)"}\n\n`, wait: 30 });
    if (text.includes("받은 글 보여줘")) chunks.push({ text: `받은 글:\n${text}\n\n`, wait: 30 });
    // 0.5.4 (Slack smoke): a table too wide for a messenger's monospace block.
    if (text.includes("넓은 표")) chunks.push({ text: `| 이름 | 설명 |\n|---|---|\n| 가 | ${"아주 긴 설명 ".repeat(8).trim()} |\n\n`, wait: 30 });
    if (skill) chunks.push({ text: `스킬 /정리를 실행했습니다: ${skill[1] ?? ""}\n\n`, wait: 30 });
    if (seen) chunks.push({ text: `요청을 받았습니다 (${seen[1]}).\n\n`, wait: 30 });
    const linked = linkReply(text, "Claude");
    if (askAnswer !== null) {
      chunks.push({ text: askAnswer, wait: 30 });
    } else if (remoteAnswer !== null) {
      chunks.push({ text: remoteAnswer, wait: 30 });
    } else if (peerAnswer !== null) {
      chunks.push({ text: peerAnswer, wait: 30 });
    } else if (tableAnswer !== null) {
      chunks.push({ text: tableAnswer, wait: 30 });
    } else if (talkAnswer !== null) {
      chunks.push({ text: talkAnswer, wait: 30 });
    } else if (creatorAnswer !== null) {
      chunks.push({ text: creatorAnswer, wait: 30 });
    } else if (teamAnswer !== null) {
      chunks.push({ text: teamAnswer, wait: 30 });
    } else if (casesAnswer !== null) {
      chunks.push({ text: casesAnswer, wait: 30 });
    } else if (drawAnswer !== null) {
      chunks.push({ text: drawAnswer, wait: 30 });
    } else if (linked) {
      for (const line of linked) chunks.push({ text: `${line}\n`, wait: 40 });
      // "천천히" / "길게": the same reply, then a tail (about 2 s / 8 s) to have time to act meanwhile.
      const tail = long ? 150 : text.includes("천천히") ? 30 : 0;
      for (let index = 0; index < tail; index += 1) chunks.push({ text: `\n덧붙임 ${index + 1}.`, wait: 50 });
    } else if (sample) {
      for (const paragraph of SAMPLE_REPLY) chunks.push({ text: paragraph, wait: 20 });
    } else if (text.includes("도식")) {
      // A Mermaid mind map, sent in pieces like any reply.
      for (const piece of "여기 마인드맵입니다.\n\n```mermaid\nmindmap\n  root((Achmage))\n    대화\n      끼어들기\n      끝나면 보내기\n    문서\n      워드\n      한글\n    도식\n      Pele\n```\n".match(/[^\n]*\n/g)) chunks.push({ text: piece, wait: 30 });
    } else {
      for (let index = 0; index < lines; index += 1) {
        chunks.push({ text: index % 20 === 0 ? `\n## ${index / 20 + 1}. 단락\n\n` : `${index}번째 줄입니다. 응답이 계속 이어지는 동안 위로 올려 읽을 수 있어야 합니다.\n\n`, wait: long ? 50 : 30 });
      }
    }
    answer = await streamText("", chunks);
  }
  used += 6_000 + answer.length;
  rateUsed = Math.min(1, rateUsed + 0.02);
  const interrupted = turn.interrupted;
  turn = null;
  const usage = { input_tokens: 12, cache_creation_input_tokens: 500, cache_read_input_tokens: used, output_tokens: answer.length, server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 }, service_tier: "standard" };
  const modelUsage = { [MODEL]: { inputTokens: 12, outputTokens: answer.length, cacheReadInputTokens: used, cacheCreationInputTokens: 500, webSearchRequests: 0, costUSD: 0.01, contextWindow: CONTEXT_WINDOW, maxOutputTokens: 32_000 } };
  const common = { duration_ms: Date.now() - started, duration_api_ms: Date.now() - started, num_turns: 1, total_cost_usd: 0.01, usage, modelUsage, permission_denials: [], queued_turn_count: queue.length, ...base() };
  if (interrupted) {
    send({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["Request interrupted by user"], stop_reason: null, ...common });
  } else {
    send({ type: "result", subtype: "success", is_error: false, result: answer, stop_reason: "end_turn", ...common });
  }
}

let running = false;
async function drain() {
  if (running) return;
  running = true;
  while (queue.length) {
    const next = queue.shift();
    if (next.peer) {
      // As the harness delivers it: the envelope as the content, the decoded body and sender in origin.
      const body = next.text;
      send({
        type: "user",
        message: { role: "user", content: `<cross-session-message from="${next.peer.from}" from-name="${next.peer.name}">\n${body}\n</cross-session-message>` },
        parent_tool_use_id: null,
        origin: { kind: "peer", from: next.peer.from, name: next.peer.name, body },
        ...base(),
      });
    }
    await runTurn(next.text);
    if (next.text.includes("다른 세션 메시지") && !next.peer) {
      setTimeout(() => {
        queue.push({ text: "표 2의 출처를 확인해 주세요", uuid: null, peer: { from: "local_fake-peer", name: "리서치 세션" } });
        void drain();
      }, 300);
    }
  }
  running = false;
}

function textOf(message) {
  const content = message.message?.content;
  if (typeof content === "string") return content;
  return (content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n") + received(content ?? []);
}

/** What the fake saw of the pictures and PDFs it was given (decoded, so a bad block shows). */
function received(content) {
  const seen = [];
  const images = content.filter((part) => part.type === "image");
  const pdfs = content.filter((part) => part.type === "document");
  if (images.length) seen.push(`받은 그림 ${images.length}장 · ${images.map((part) => `${Buffer.from(part.source.data, "base64").length}바이트`).join(", ")}`);
  if (pdfs.length) seen.push(`받은 PDF ${pdfs.length}개 · ${pdfs.map((part) => `${Buffer.from(part.source.data, "base64").length}바이트`).join(", ")}`);
  const named = namedFiles(content.map((part) => part.text ?? "").join("\n"));
  if (named.length) seen.push(`받은 파일 경로 ${named.length}개 · ${named.map((path) => (existsSync(path) ? `${statSync(path).size}바이트` : "없는 파일")).join(", ")}`);
  return seen.length ? ` (${seen.join(" / ")})` : "";
}

/** Paths listed under "첨부한 파일:" (files the engine is to open itself). */
function namedFiles(text) {
  const at = text.indexOf("첨부한 파일:\n");
  if (at < 0) return [];
  return text.slice(at).split("\n").slice(1).map((line) => line.match(/^- .+?: (\/.+)$/)?.[1]).filter(Boolean);
}

if (!loginMode) createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.type === "control_response") {
    waiting.get(message.response.request_id)?.(message.response.response);
    waiting.delete(message.response.request_id);
    return;
  }
  if (message.type === "control_request") {
    const { request_id: id, request } = message;
    const reply = (response) => send({ type: "control_response", response: { subtype: "success", request_id: id, response } });
    switch (request.subtype) {
      case "initialize":
        appendSystemPrompt = request.appendSystemPrompt ?? null;
        preToolUse = request.hooks?.PreToolUse ?? [];
        // The agent browser's instructions arrive appended to the system prompt.
        if (typeof request.appendSystemPrompt === "string" && request.appendSystemPrompt.includes("[Achmage Workbench · 브라우저]")) {
          browser = { name: /-s=(wb-[a-z0-9]+)/.exec(request.appendSystemPrompt)?.[1] ?? "wb-unknown" };
        }
        return reply({ commands: [{ name: "compact", description: "대화 압축", argumentHint: "", builtin: true }, { name: "정리", description: "글을 짧게 정리하는 스킬(가짜)", argumentHint: "[주제]" }], models: [{ value: "default", displayName: "Fake (기본)", description: "가짜 모델", supportedEffortLevels: ["low", "medium", "high"] }], account: { email: process.env.WORKBENCH_FIXTURE_EMAIL || "fake@example.com", subscriptionType: "max" }, output_style: "default", available_output_styles: ["default"] });
      case "interrupt": {
        if (turn) turn.interrupted = true;
        // Like Claude Code: queued requests survive a plain interrupt (still_queued) and are
        // dropped with cancel_queued.
        const uuids = queue.map((entry) => entry.uuid).filter(Boolean);
        if (request.cancel_queued) {
          queue.length = 0;
          return reply({ still_queued: [], cancelled: uuids });
        }
        return reply({ still_queued: uuids });
      }
      case "cancel_async_message": {
        const index = queue.findIndex((entry) => entry.uuid === request.message_uuid);
        if (index >= 0) queue.splice(index, 1);
        return reply({ cancelled: index >= 0 });
      }
      case "set_permission_mode":
        permissionMode = request.mode;
        return reply({});
      case "get_usage": {
        const iso = (hours) => new Date(Date.now() + hours * 3600_000).toISOString();
        return reply({
          session: { total_cost_usd: 0.01, total_api_duration_ms: 1, total_duration_ms: 1, total_lines_added: 0, total_lines_removed: 0, model_usage: {} },
          subscription_type: "max",
          rate_limits_available: true,
          rate_limits: { five_hour: { utilization: Math.round(rateUsed * 100), resets_at: iso(3) }, seven_day: { utilization: 12, resets_at: iso(90) } },
        });
      }
      case "mcp_status":
        return reply({ mcpServers: personalServers().map(statusOf) });
      case "mcp_reconnect":
        return reply({});
      case "get_context_usage":
        return reply({ categories: [{ name: "Messages", tokens: used, color: "blue", kind: "used" }], totalTokens: used, maxTokens: CONTEXT_WINDOW, rawMaxTokens: CONTEXT_WINDOW, percentage: Math.round((used / CONTEXT_WINDOW) * 1000) / 10, gridRows: [], model: MODEL, memoryFiles: [], mcpTools: [], agents: [], isAutoCompactEnabled: true, autoCompactThreshold: Math.round(CONTEXT_WINDOW * 0.92) });
      default:
        return reply({});
    }
  }
  if (message.type === "user") {
    record("user", message.message);
    // A request sent while a turn runs waits for the next turn, as Claude Code does when the turn
    // has no further tool step to fold it into.
    queue.push({ text: running && message.priority ? `[steer]${textOf(message)}` : textOf(message), uuid: message.uuid ?? null });
    void drain();
  }
});
