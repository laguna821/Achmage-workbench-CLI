import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "@workbench/contracts";
import type { BrowserEngineHooks } from "../browse.ts";
import { cmdLauncherSource, launcherSource } from "../browse-wrapper.ts";
import type { EventBus } from "../bus.ts";
import { findSessionName } from "../find-tool.ts";
import { readSpoolRequest, SpoolFolders, shownArg, writeSpoolAnswer } from "../spool-folders.ts";
import { CREATOR_INSTRUCTIONS } from "./creator.ts";
import { toolLineWords } from "./policy-command.ts";
import { CASE_USAGE, EXPERT_TOOL_INSTRUCTIONS, NOT_HERE } from "./case-text.ts";
import { DRAFT_LIMITS } from "./draft.ts";
import type { ToolAnswer } from "./service.ts";

// `workbench-bot` (0.5.7 B1): the engine side of proposals. The transport of the other spool tools (spool-folders.ts:
// the command writes its request into its conversation's folder, the gateway answers with a file — Codex's sandbox
// lets a command write into a folder it is given, not connect anywhere), with a key of the conversation's own as
// workbench-remote has (32 random bytes made by the gateway, kept in memory, new at every start, gone when the
// conversation is archived or loses its mark; compared in constant time; registered with the scrubber). Claude: the
// key is in that conversation's process environment; Codex: a 0600 file in this tool's 0700 folder, found by its
// thread; Gemini (ACP): the MCP form `workbench-bot mcp`, its environment set per conversation in session/new.
//
// Only a creator conversation of a proposal gets the tool (its folder, its key, its lines). The command table is
// small on purpose and there is no approve / create in it: approving is a person's, at the PC screen (bots/http.ts).
//
// The transport, keys and hooks are `ConversationTool`, shared with `workbench-team` (0.5.7 B5, team-tool.ts: project
// team members' conversations only); each tool brings its spec (name, folder, key, who may use it, its wrapper's part).

export type BotCommandContext = { sessionId: string; args: string[]; input: string };
export type BotCommand = { usage: string; input: boolean; run: (context: BotCommandContext) => ToolAnswer | Promise<ToolAnswer>;
  /** (0.5.7 D1) The kinds of conversation that may use it (the spec's `kindsOf`); absent: every eligible one. */
  kinds?: string[];
  /** The line for a conversation of another kind. */
  notHere?: string };

export const BOT_USAGE = `workbench-bot propose --file <제안.json>   (또는: workbench-bot propose < 제안.json)
workbench-bot status
팀 꾸리기 대화에서 씁니다. 승인과 만들기는 사람이 화면에서 합니다.
${CASE_USAGE}`;

const KEY_NAME = "Workbench 팀 꾸리기 키";
/** The whole request file: the draft (DRAFT_LIMITS.requestBytes) and the envelope around it. */
const MAX_REQUEST = DRAFT_LIMITS.requestBytes + 4 * 1024;
const REQUEST_FILE = /^[a-z0-9-]{4,40}\.req\.json$/;

/**
 * The wrapper every conversation tool of this kind shares (written by the gateway into its bin folder): finds its
 * conversation (its environment, or Codex's thread in `threads.json`), its key, and asks through the spool folder. The
 * tool's own commands and MCP tools follow it (`tail`): `__NAME__`, `__ENV__`, `__NOT_HERE__` are filled per tool.
 */
const WRAPPER_CORE = String.raw`// Achmage Workbench: __NAME__ (written by the gateway; see bots/tool.ts).
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

const ROOT = __ROOT__;
const USAGE = __USAGE__;
const MAX_INPUT = __MAX_INPUT__;
const argv = process.argv.slice(2);
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const say = (fd, text) => { if (text) writeSync(fd, text); };

function sessionName() {
  if (process.env.__ENV___SESSION) return process.env.__ENV___SESSION;
  const thread = process.env.CODEX_THREAD_ID;
  if (thread) {
    try { return JSON.parse(readFileSync(join(ROOT, "threads.json"), "utf8"))[thread] ?? null; } catch {}
  }
  return null;
}

function keyOf(name) {
  if (process.env.__ENV___KEY) return process.env.__ENV___KEY;
  try { return readFileSync(join(ROOT, "keys", name), "utf8").trim(); } catch { return ""; }
}

/** One request through the conversation's spool: { code, stdout, stderr }. */
function ask(args, input) {
  const name = sessionName();
  const dir = name && /^wf-[a-z0-9]+$/.test(name) ? join(ROOT, "spool", name) : null;
  if (!dir || !existsSync(dir)) return { code: 1, stdout: "", stderr: "__NAME__: __NOT_HERE__\n" };
  const id = Date.now().toString(36) + "-" + randomBytes(4).toString("hex");
  const request = join(dir, id + ".req.json");
  const response = join(dir, id + ".res.json");
  try {
    writeFileSync(request + ".tmp", JSON.stringify({ id, args, input, key: keyOf(name) }), { mode: 0o600 });
    renameSync(request + ".tmp", request);
  } catch {
    return { code: 1, stdout: "", stderr: "__NAME__: 이 턴은 읽기 전용이라 쓸 수 없습니다. 다음 요청에서 다시 해 보세요.\n" };
  }
  const deadline = Date.now() + __WAIT_MS__;
  while (Date.now() < deadline) {
    if (existsSync(response)) {
      let result;
      try { result = JSON.parse(readFileSync(response, "utf8")); } catch { Atomics.wait(sleeper, 0, 0, 30); continue; }
      rmSync(response, { force: true });
      return { code: typeof result.code === "number" ? result.code : 1, stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
    }
    Atomics.wait(sleeper, 0, 0, 30);
  }
  rmSync(request, { force: true });
  return { code: 1, stdout: "", stderr: "__NAME__: Workbench가 __WAIT_TEXT__ 동안 답하지 않았습니다. 사용자에게 알리세요.\n" };
}

/** MCP over stdio (newline-delimited JSON-RPC): initialize, tools/list, tools/call (the tail's TOOLS and call), ping. */
function mcp() {
  let buffer = "";
  const reply = (message) => process.stdout.write(JSON.stringify(message) + "\n");
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.id === undefined || message.id === null) continue;
      const { id, method, params } = message;
      if (method === "initialize") reply({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "__NAME__", version: "1" } } });
      else if (method === "ping") reply({ jsonrpc: "2.0", id, result: {} });
      else if (method === "tools/list") reply({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      else if (method === "tools/call") {
        const result = call(params?.name, params?.arguments ?? {});
        reply({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: result.code === 0 ? result.stdout : (result.stderr || result.stdout) }], isError: result.code !== 0 } });
      } else reply({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    }
  });
}
`;

/**
 * workbench-bot's own part of the wrapper: a JSON body (propose's draft, case file's filing) from a file or standard
 * input, its MCP tools (listed by the conversation's kinds when the gateway gave them: WORKBENCH_BOT_KINDS; the gateway
 * decides anyway), the command line. `case file` with flags and `remember` pass their arguments through.
 */
const BOT_TAIL = String.raw`
/** A JSON body: --file <path> (read here, in the engine's own process) or standard input. */
function bodyOf(rest, what) {
  if (rest.length === 2 && rest[0] === "--file") {
    try {
      if (statSync(rest[1]).size > MAX_INPUT) return { error: what + " 파일이 너무 큽니다(" + Math.floor(MAX_INPUT / 1024) + " KB까지)." };
      return { input: readFileSync(rest[1], "utf8") };
    } catch { return { error: what + " 파일을 읽지 못했습니다: " + String(rest[1]).slice(0, 200) }; }
  }
  if (rest.length) return { error: "알 수 없는 인자입니다.\n" + USAGE };
  try {
    if (process.stdin.isTTY) return { error: what + " JSON을 --file 이나 표준 입력으로 주세요.\n" + USAGE };
    const input = readFileSync(0, "utf8");
    return input.length > MAX_INPUT ? { error: what + "이 너무 큽니다." } : { input };
  } catch { return { error: "표준 입력을 읽지 못했습니다. --file 로 주세요." }; }
}

const ALL_TOOLS = [
  { kind: "creator", name: "propose_plan", description: "작전지도(이 프로젝트에 꾸릴 팀의 계획)의 새 판을 씁니다. draft는 제안 JSON 객체입니다(칸은 안내문에 있음). 답: 판 번호, 해시, 실행 준비 상태, 고칠 칸. 승인과 만들기는 사람만 합니다.", inputSchema: { type: "object", properties: { draft: { type: "object" } }, required: ["draft"], additionalProperties: false } },
  { kind: "creator", name: "plan_status", description: "이 대화의 제안: 상태, 지금 판, 답을 기다리는 질문, 실행 준비 상태.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { kind: "expert", name: "case_file", description: "찾은 일을 사안으로 올립니다. filing: { matterKey(같은 일이면 같은 열쇠), title, summary, impact: low|medium|high, deadline?: YYYY-MM-DD, sources: [{ kind: file|document|url|message|event, ref }] (첫째가 주 자료) }. Workbench가 자료를 직접 읽고 같은 일을 하나로 묶습니다. 프로젝트로 만들거나 합치는 일은 사람이 합니다.", inputSchema: { type: "object", properties: { filing: { type: "object" } }, required: ["filing"], additionalProperties: false } },
  { kind: "expert", name: "remember", description: "다음에도 쓸모 있을 교훈 한 줄을 기억 후보로 올립니다. 기억에 넣는 것은 사람입니다. sources: 근거(파일 경로, https 주소, document:<id>).", inputSchema: { type: "object", properties: { text: { type: "string" }, sources: { type: "array", items: { type: "string" } } }, required: ["text"], additionalProperties: false } },
  { kind: "talk", name: "talk_offer", description: "사람과 이야기할 만한 이야깃거리 하나를 올립니다. kind: link(뜻밖의 연결) | counter(반례) | old_note(옛 노트) | now_possible(이제 가능해진 것), title(한 줄), body(두세 문장), evidence(근거 이름 목록, 이름=경로 가능). 초대할지는 사람이 정한 빈도에 따라 Workbench가 정합니다.", inputSchema: { type: "object", properties: { kind: { type: "string" }, title: { type: "string" }, body: { type: "string" }, evidence: { type: "array", items: { type: "string" } } }, required: ["kind", "title", "body"], additionalProperties: false } },
  { kind: "talk", name: "talk_thread", description: "커피챗 대화에서: 줄거리(우리가 어디까지 이야기했나)에 남길 한 줄을 제안합니다. 파일의 「AI가 적은 줄」 아래에 붙고 사람이 고칩니다.", inputSchema: { type: "object", properties: { line: { type: "string" } }, required: ["line"], additionalProperties: false } },
  { kind: "talk", name: "talk_summary", description: "커피챗 대화에서: 사람이 대화를 남길 때 쓸 AI의 짧은 정리를 올립니다(「AI 작성 · 내가 읽었다는 뜻이 아님」으로 따로 적힘).", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false } },
  { kind: "table", name: "remember", description: "다음에도 쓸모 있을 교훈 한 줄을 기억 후보로 올립니다. 기억에 넣는 것은 사람입니다. 원탁의 말을 방 밖으로 보내는 도구가 아닙니다.", inputSchema: { type: "object", properties: { text: { type: "string" }, sources: { type: "array", items: { type: "string" } } }, required: ["text"], additionalProperties: false } },
  { kind: "expert", name: "expert_status", description: "이 전문가의 열린 사안과 이번 실행에서 올린 사안.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
];
const KINDS = String(process.env.WORKBENCH_BOT_KINDS ?? "").split(",").filter(Boolean);
const TOOLS = ALL_TOOLS.filter((tool) => !KINDS.length || KINDS.includes(tool.kind)).map(({ kind, ...tool }) => tool);

function call(name, input) {
  if (name === "plan_status" || name === "expert_status") return ask(["status"], "");
  if (name === "propose_plan" && input && typeof input.draft === "object" && input.draft !== null) {
    const text = JSON.stringify(input.draft);
    return text.length > MAX_INPUT ? { code: 1, stdout: "", stderr: "workbench-bot: 제안이 너무 큽니다.\n" } : ask(["propose"], text);
  }
  if (name === "case_file" && input && typeof input.filing === "object" && input.filing !== null) {
    const text = JSON.stringify(input.filing);
    return text.length > MAX_INPUT ? { code: 1, stdout: "", stderr: "workbench-bot: 사안이 너무 큽니다.\n" } : ask(["case", "file"], text);
  }
  if (name === "remember" && input && typeof input.text === "string") {
    const sources = Array.isArray(input.sources) ? input.sources.filter((entry) => typeof entry === "string") : [];
    return ask(["remember", "--text", input.text, ...sources.flatMap((entry) => ["--source", entry])], "");
  }
  // (0.5.8 52a) The talk tools; any other talk_* name (a project, an approval …) reaches the gateway, which refuses it in one line.
  if (name === "talk_offer" && input && typeof input === "object") {
    const evidence = Array.isArray(input.evidence) ? input.evidence.filter((entry) => typeof entry === "string") : [];
    return ask(["talk", "offer", "--kind", String(input.kind ?? ""), "--title", String(input.title ?? ""), "--body", String(input.body ?? ""), ...evidence.flatMap((entry) => ["--evidence", entry])], "");
  }
  if (name === "talk_thread" && input && typeof input.line === "string") return ask(["talk", "thread", "--line", input.line], "");
  if (name === "talk_summary" && input && typeof input.text === "string") return ask(["talk", "summary", "--text", input.text], "");
  if (typeof name === "string" && /^talk_[a-z_]{1,40}$/.test(name)) return ask(["talk", name.slice(5)], "");
  // (0.5.8 54a) Any table_* name (call another seat, pass a turn …) reaches the gateway, which refuses it in one line.
  if (typeof name === "string" && /^table_[a-z_]{1,40}$/.test(name)) return ask(["table", name.slice(6)], "");
  return { code: 1, stdout: "", stderr: "workbench-bot: " + USAGE + "\n" };
}

const failed = (error) => ({ code: 1, stdout: "", stderr: "workbench-bot: " + error + "\n" });
if (argv[0] === "mcp" && argv.length === 1) mcp();
else if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
  say(argv.length ? 1 : 2, USAGE + "\n");
  process.exitCode = argv.length ? 0 : 2;
} else {
  let result;
  if (argv[0] === "propose") {
    const draft = bodyOf(argv.slice(1), "제안");
    result = draft.error ? failed(draft.error) : ask(["propose"], draft.input);
  } else if (argv[0] === "case" && argv[1] === "file" && (argv.length === 2 || (argv.length === 4 && argv[2] === "--file"))) {
    const filing = bodyOf(argv.slice(2), "사안");
    result = filing.error ? failed(filing.error) : ask(["case", "file"], filing.input);
  } else result = ask(argv, "");
  say(1, result.stdout);
  say(2, result.stderr);
  process.exitCode = result.code;
}
`;

/**
 * A plain `workbench-bot …` line (no shell syntax: words, or quoted text without `$`, backquotes or backslashes in
 * double quotes) of a command the tool has: `status`, `propose --file <path>`, `case file --file <path>`, `case file
 * --flag value …`, `remember --text … [--source …]`. The gateway lets it run without a card in a conversation that may
 * use the tool (a conversation under a grant is decided by the broker instead).
 */
export function isPlainBotCommand(line: string, platform: NodeJS.Platform = process.platform): boolean {
  // (0.5.8 51g fix round, finding 3) The same character rule as the grant path (policy-command.ts `toolLineWords`).
  const words = toolLineWords(line, platform);
  if (!words) return false;
  if (words[0] !== "workbench-bot") return false;
  const [, command, ...rest] = words;
  const flags = (from: string[]) => from.length % 2 === 0 && from.every((word, index) => index % 2 === 1 || /^--[a-z][a-z-]*$/.test(word)) && from.every((word, index) => index % 2 === 0 || Boolean(word));
  if (command === "status") return rest.length === 0;
  if (command === "propose") return rest.length === 2 && rest[0] === "--file" && Boolean(rest[1]);
  if (command === "case") return rest[0] === "file" && rest.length > 1 && flags(rest.slice(1));
  if (command === "remember") return rest.length > 1 && flags(rest);
  // (0.5.8 54a) table … answers one refusing line whatever follows (no shell syntax still required above).
  if (command === "table") return true;
  // (0.5.8 52a) talk offer / thread / summary with flags (project and the like are refused by the gateway in one line).
  if (command === "talk") return ["offer", "thread", "summary", "project"].includes(rest[0] ?? "") && (rest[0] === "project" ? rest.length === 1 : rest.length > 1 && flags(rest.slice(1)));
  return false;
}

export type BotToolOptions = {
  dataDir: string;
  sessions: () => ReadonlyMap<string, Session>;
  bus: EventBus;
  /** The commands (bots/service.ts); the table is what the tool can do, nothing else. */
  commands: Record<string, BotCommand>;
  /** The scrubber learns a key (`value`), or forgets it (null). */
  hide: (id: string, name: string, value: string | null) => void;
  pollMs?: number;
};

/**
 * What makes one conversation tool of this kind (0.5.7: `workbench-bot` for creator conversations, `workbench-team` for
 * project team members): its name, folder, key, which conversations get it, its wrapper's own part, its limits.
 */
export type ConversationToolSpec = {
  /** The command's name (`workbench-bot`). */
  name: string;
  /** Its folder under the data folder (`bot-tool`). */
  folder: string;
  /** The scrubber's name for its keys, and their id prefix (`bot-key:<sessionId>`). */
  keyName: string;
  keyPrefix: string;
  /** Environment variables `<env>_SESSION`, `<env>_KEY`. */
  env: string;
  usage: string;
  /** The line for a conversation that may not use it. */
  notHere: string;
  /** The wrapper's own part (commands and MCP tools; see WRAPPER_CORE). */
  tail: string;
  /** Bytes of one request file; arguments of one request and characters of one argument. */
  maxRequest: number;
  maxInput: number;
  maxArgs: number;
  maxArg: number;
  /** Whether a command takes arguments after its name (the command parses them). */
  takesArgs: boolean;
  eligible: (session: Session) => boolean;
  /** Lines added to an eligible conversation's instructions. */
  instructions: (session: Session) => string | null;
  /** A plain line of this command the gateway lets run without a card. */
  plain: (line: string) => boolean;
  /** (0.5.7 D1) The kinds of an eligible conversation (a command may name the kinds that may use it). */
  kindsOf?: (session: Session) => string[];
  /** (0.5.7 D1) More environment for an eligible conversation (not authority: a listing hint for the wrapper). */
  moreEnv?: (session: Session) => Record<string, string>;
  /** (0.6.2) How long the command waits for the gateway's answer; absent: one minute (workbench-draw waits for a picture). */
  waitMs?: number;
};

/** A wait in the wrapper's words: "1분", "100초". */
const waitText = (ms: number) => (ms % 60_000 === 0 ? `${ms / 60_000}분` : `${Math.round(ms / 1000)}초`);

/** (0.5.7 D1) Which expert conversations the tool reaches: set by the cases unit (`BotTool.attachExperts`); none before. */
type ExpertReach = { eligible: ((session: Session) => boolean) | null;
  /** (0.5.8 52a) The talk commands are attached: an expert's conversation is also of the kind `talk` (its MCP tools are listed). */
  talk?: boolean;
  /** (0.5.8 54a) The 원탁 command is attached: a seat's conversation is of the kind `table` ONLY (remember, and a refusal). */
  table?: boolean;
  /** (0.5.7 C4) A creator conversation's instructions by its entrance (entrance A adds the expert part); absent: the team creator's. */
  creatorText?: ((session: Session) => string) | null };

/** The kinds of a conversation `workbench-bot` reaches: a creator's interview, an expert's conversation (or both). */
function botKinds(session: Session, experts: ExpertReach): string[] {
  // 0.5.8 54b: an ask (이 일에 대해 묻기) only reads — no workbench-bot there (no case, memory line, topic or plan from it).
  if (session.ask) return [];
  // (0.5.8 54a) A seat of a 원탁: `table` only — no case, no talk, no creator (nothing reaches out of the room).
  if (session.expert?.tableId) return experts.table && !session.archivedAt && experts.eligible?.(session) ? ["table"] : [];
  const kinds: string[] = [];
  if (session.creator && !session.archivedAt) kinds.push("creator");
  if (session.expert && !session.archivedAt && experts.eligible?.(session)) kinds.push("expert");
  if (kinds.includes("expert") && experts.talk) kinds.push("talk");
  return kinds;
}

function botSpec(experts: ExpertReach): ConversationToolSpec {
  return {
    name: "workbench-bot", folder: "bot-tool", keyName: KEY_NAME, keyPrefix: "bot-key", env: "WORKBENCH_BOT", usage: BOT_USAGE,
    notHere: NOT_HERE, tail: BOT_TAIL, maxRequest: MAX_REQUEST, maxInput: DRAFT_LIMITS.requestBytes, maxArgs: 32, maxArg: 1_200, takesArgs: true,
    // A conversation that may use the tool: a creator conversation, or an expert's (0.5.7 D1), not archived.
    eligible: (session) => botKinds(session, experts).length > 0,
    instructions: (session) => {
      const kinds = botKinds(session, experts);
      return [kinds.includes("creator") ? experts.creatorText?.(session) ?? CREATOR_INSTRUCTIONS : null, kinds.includes("expert") ? EXPERT_TOOL_INSTRUCTIONS : null].filter(Boolean).join("\n\n");
    },
    plain: isPlainBotCommand,
    kindsOf: (session) => botKinds(session, experts),
    moreEnv: (session) => ({ WORKBENCH_BOT_KINDS: botKinds(session, experts).join(",") }),
  };
}

/** The transport, keys and hooks of one conversation tool (see the head of this file). */
export class ConversationTool {
  readonly root: string;
  readonly bin: string;
  readonly spec: ConversationToolSpec;
  private readonly options: BotToolOptions;
  private readonly keys = new Map<string, string>();
  private readonly threads = new Map<string, string>();
  private readonly folders: SpoolFolders;
  private readonly unsubscribe: () => void;

  constructor(spec: ConversationToolSpec, options: BotToolOptions) {
    this.spec = spec;
    this.options = options;
    this.root = join(options.dataDir, spec.folder);
    this.bin = join(this.root, "bin");
    for (const dir of [this.root, this.bin, join(this.root, "spool"), join(this.root, "keys")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(this.root, 0o700);
    chmodSync(join(this.root, "keys"), 0o700);
    // Keys of an earlier run of the gateway are worth nothing now.
    for (const file of readdirSync(join(this.root, "keys"))) rmSync(join(this.root, "keys", file), { force: true });
    const script = join(this.bin, `${spec.name}.mjs`);
    const source = (WRAPPER_CORE + spec.tail)
      .replace("__ROOT__", () => JSON.stringify(this.root)).replace("__USAGE__", () => JSON.stringify(spec.usage)).replace("__MAX_INPUT__", () => String(spec.maxInput))
      .replace("__WAIT_MS__", () => String(spec.waitMs ?? 60_000)).replace("__WAIT_TEXT__", () => waitText(spec.waitMs ?? 60_000))
      .replaceAll("__NAME__", () => spec.name).replaceAll("__ENV__", () => spec.env).replaceAll("__NOT_HERE__", () => spec.notHere);
    writeFileSync(script, source);
    writeFileSync(join(this.bin, spec.name), launcherSource(process.execPath, script), { mode: 0o755 });
    chmodSync(join(this.bin, spec.name), 0o755);
    writeFileSync(join(this.bin, `${spec.name}.cmd`), cmdLauncherSource(process.execPath, script));
    writeFileSync(join(this.root, "threads.json"), "{}", { mode: 0o600 });
    this.folders = new SpoolFolders(join(this.root, "spool"), { request: REQUEST_FILE, take: (sessionId, dir, file) => void this.take(sessionId, dir, file), pollMs: options.pollMs });
    for (const session of options.sessions().values()) this.changed(session);
    this.unsubscribe = options.bus.subscribe((event) => { if (event.type === "session.upserted") this.changed(event.session); });
  }

  /** A conversation that may use the tool now. */
  eligible(session: Session): boolean {
    return this.spec.eligible(session);
  }

  private changed(session: Session) {
    const name = findSessionName(session.id);
    if (this.eligible(session)) {
      if (session.provider === "codex" && session.nativeSessionId && this.threads.get(session.nativeSessionId) !== name) this.mapThread(session.nativeSessionId, name);
      return;
    }
    if (this.keys.delete(session.id)) this.options.hide(`${this.spec.keyPrefix}:${session.id}`, this.spec.keyName, null);
    rmSync(join(this.root, "keys", name), { force: true });
    if (this.folders.names.includes(name)) {
      this.folders.close(name);
      // The folder goes too: the command then says at once that it cannot be used here.
      rmSync(join(this.root, "spool", name), { recursive: true, force: true });
    }
  }

  private key(session: Session): string {
    let key = this.keys.get(session.id);
    if (!key) {
      key = randomBytes(32).toString("base64url");
      this.keys.set(session.id, key);
      this.options.hide(`${this.spec.keyPrefix}:${session.id}`, this.spec.keyName, key);
    }
    return key;
  }

  private mapThread(thread: string, name: string) {
    this.threads.set(thread, name);
    writeFileSync(join(this.root, "threads.json.tmp"), JSON.stringify(Object.fromEntries(this.threads)), { mode: 0o600 });
    renameSync(join(this.root, "threads.json.tmp"), join(this.root, "threads.json"));
  }

  /** The folder of an eligible conversation (made, watched); for Codex also its key file and its thread's name. */
  private spool(session: Session): string {
    const name = findSessionName(session.id);
    const key = this.key(session);
    if (session.provider === "codex") {
      writeFileSync(join(this.root, "keys", name), key, { mode: 0o600 });
      if (session.nativeSessionId && this.threads.get(session.nativeSessionId) !== name) this.mapThread(session.nativeSessionId, name);
    }
    return this.folders.open(name, session.id);
  }

  /** Whether `given` is this conversation's key now (constant time). */
  private matches(sessionId: string, given: unknown): boolean {
    const key = this.keys.get(sessionId);
    if (!key || typeof given !== "string") return false;
    const a = Buffer.from(key), b = Buffer.from(given);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private async take(sessionId: string, dir: string, file: string) {
    const { spec } = this;
    // A regular file only, never blocking (a FIFO, a link to /dev/zero): spool-folders.ts.
    const request = readSpoolRequest(join(dir, file), spec.maxRequest) as { id: unknown; args: unknown; input: unknown; key: unknown } | null | undefined;
    if (request === undefined) return;
    const id = file.slice(0, -".req.json".length);
    const fail = (message: string): ToolAnswer => ({ code: 1, stdout: "", stderr: `${spec.name}: ${message}\n` });
    if (!request || typeof request !== "object" || request.id !== id || !Array.isArray(request.args) || request.args.length > spec.maxArgs || request.args.some((arg) => typeof arg !== "string" || arg.length > spec.maxArg)) {
      writeSpoolAnswer(dir, id, fail(`요청을 읽지 못했습니다(너무 크거나 형식이 맞지 않습니다: ${Math.floor(spec.maxInput / 1024)} KB, 인자 ${spec.maxArgs}개 · 하나에 ${spec.maxArg}자까지).`));
      return;
    }
    const session = this.options.sessions().get(sessionId);
    if (!session || !this.eligible(session) || !this.matches(sessionId, request.key)) {
      writeSpoolAnswer(dir, id, fail(spec.notHere));
      return;
    }
    const [name, ...rest] = request.args as string[];
    const command = name ? Object.hasOwn(this.options.commands, name) ? this.options.commands[name] : undefined : undefined;
    if (!command) { writeSpoolAnswer(dir, id, fail(`${name ? `알 수 없는 명령입니다: ${shownArg(name)}\n` : ""}${spec.usage}`)); return; }
    if (command.kinds && !(spec.kindsOf?.(session) ?? []).some((kind) => command.kinds!.includes(kind))) { writeSpoolAnswer(dir, id, fail(command.notHere ?? `이 대화에서는 쓸 수 없는 명령입니다: ${shownArg(name!)}`)); return; }
    if (rest.length && !spec.takesArgs) { writeSpoolAnswer(dir, id, fail(`알 수 없는 인자입니다.\n${spec.usage}`)); return; }
    let answer: ToolAnswer;
    try {
      answer = await command.run({ sessionId, args: rest, input: command.input && typeof request.input === "string" ? request.input : "" });
    } catch {
      answer = fail("처리하지 못했습니다.");
    }
    writeSpoolAnswer(dir, id, answer);
  }

  /** For an engine that takes its tools as MCP servers (Gemini's ACP session/new): only an eligible conversation gets one. */
  mcpServers(session: Session): { name: string; command: string; args: string[]; env: { name: string; value: string }[] }[] {
    if (!this.eligible(session)) return [];
    this.spool(session);
    const more = Object.entries(this.spec.moreEnv?.(session) ?? {}).map(([name, value]) => ({ name, value }));
    return [{ name: this.spec.name, command: join(this.bin, this.spec.name), args: ["mcp"], env: [{ name: `${this.spec.env}_SESSION`, value: findSessionName(session.id) }, { name: `${this.spec.env}_KEY`, value: this.key(session) }, ...more] }];
  }

  /** The other engine tools' hooks with this one added: only an eligible conversation gets its folder, key and lines. */
  hooks(base: BrowserEngineHooks): BrowserEngineHooks {
    return {
      ...base,
      pathDirs: () => [...base.pathDirs(), this.bin],
      sessionEnv: (session) => {
        if (!this.eligible(session)) return base.sessionEnv(session);
        this.spool(session);
        return { ...base.sessionEnv(session), [`${this.spec.env}_SESSION`]: findSessionName(session.id), [`${this.spec.env}_KEY`]: this.key(session), ...this.spec.moreEnv?.(session) };
      },
      writableRoots: (session) => (this.eligible(session) ? [...base.writableRoots(session), this.spool(session)] : base.writableRoots(session)),
      allowsCommand: (id, command) => base.allowsCommand(id, command) || (this.spec.plain(command) && Boolean(this.options.sessions().get(id) && this.eligible(this.options.sessions().get(id)!))),
      extraInstructions: (session) => (this.eligible(session) ? [base.extraInstructions?.(session), this.spec.instructions(session)].filter(Boolean).join("\n\n") : base.extraInstructions?.(session) ?? null),
    };
  }

  /** (0.5.7 D1) Commands added to the table after the tool was made (a later unit's). */
  addCommands(commands: Record<string, BotCommand>) { Object.assign(this.options.commands, commands); }

  close() { this.folders.stop(); this.unsubscribe(); }
}

/** `workbench-bot`: creator conversations of proposals (0.5.7 B1) and, once attached, experts' conversations (D1). */
export class BotTool extends ConversationTool {
  private readonly experts: ExpertReach;
  constructor(options: BotToolOptions) {
    const experts: ExpertReach = { eligible: null };
    super(botSpec(experts), options);
    this.experts = experts;
  }

  /** (0.5.7 C4) What a creator conversation is told, by its entrance (the expert creator reads the entrance-A part too). */
  set creatorText(text: ((session: Session) => string) | null) { this.experts.creatorText = text; }

  /** (0.5.7 D1) The expert conversations it reaches and their commands (`case`, `remember`, the shared `status`). */
  attachExperts(eligible: (session: Session) => boolean, commands: Record<string, BotCommand>) {
    this.experts.eligible = eligible;
    this.addCommands(commands);
  }

  /** (0.5.8 52a) The talk commands (`talk offer | thread | summary`, bots/talk-tool.ts) for the experts' conversations. */
  attachTalk(commands: Record<string, BotCommand>) {
    this.experts.talk = true;
    this.addCommands(commands);
  }

  /** (0.5.8 54a) The 원탁 command (bots/table-tool.ts: always one refusing line) for the seats' conversations. */
  attachTable(commands: Record<string, BotCommand>) {
    this.experts.table = true;
    this.addCommands(commands);
  }
}

const noArgs = (args: string[]): ToolAnswer | null => (args.length ? { code: 1, stdout: "", stderr: `workbench-bot: 알 수 없는 인자입니다.\n${BOT_USAGE}\n` } : null);

/** The creator's commands (0.5.7 B1); the cases unit adds `case`, `remember` (bots/case-tool.ts). Approve / create are never added. */
export function botCommands(service: { propose(sessionId: string, input: string): Promise<ToolAnswer>; status(sessionId: string): ToolAnswer }): Record<string, BotCommand> {
  const creatorOnly = "이 명령은 팀 꾸리기 대화에서만 씁니다.";
  return {
    propose: { usage: "workbench-bot propose --file <제안.json>", input: true, kinds: ["creator"], notHere: creatorOnly, run: ({ sessionId, args, input }) => noArgs(args) ?? service.propose(sessionId, input) },
    status: { usage: "workbench-bot status", input: false, kinds: ["creator"], notHere: creatorOnly, run: ({ sessionId, args }) => noArgs(args) ?? service.status(sessionId) },
  };
}
