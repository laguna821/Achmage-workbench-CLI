import type { Session } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { toolLineWords } from "./policy-command.ts";
import { DONE_LESSON, RUN_LIMITS, ToolRefusal, type RunService } from "./run-service.ts";
import { TEAM_INSTRUCTIONS, TEAM_USAGE } from "./run-text.ts";
import type { ToolAnswer } from "./service.ts";
import { ConversationTool, type BotCommand, type BotToolOptions, type ConversationToolSpec } from "./tool.ts";

// `workbench-team` (0.5.7 B5): the member side of a project team's run. The transport, the per-conversation key and the
// MCP form are the proposals unit's (`ConversationTool` in tool.ts) — only a project team member's conversation whose
// team is not disbanded gets it. Everything an engine hands in is MATERIAL: bounded here (arguments, characters), and
// made one line, scrubbed and cut by the run service before it is kept or shown. No command approves, creates, ends a
// run or marks a criterion by itself: `verdict --met` is a verify step's claim with evidence files the gateway hashes.

const MAX_ARGS = 48, MAX_ARG = 1_000;

/** The wrapper's own part: the command line passes its arguments through; the MCP tools are turned into the same arguments. */
const TEAM_TAIL = String.raw`
import { closeSync, fstatSync, openSync, readSync, realpathSync } from "node:fs";

/** At most MAX_INPUT + 1 bytes from a file descriptor (null: more than that); waits on a pipe that is not ready yet. */
function readBounded(fd) {
  const chunks = [];
  const buffer = Buffer.alloc(65536);
  let total = 0;
  for (;;) {
    let read;
    try { read = readSync(fd, buffer, 0, buffer.length, null); }
    catch (error) { if (error && error.code === "EAGAIN") { Atomics.wait(sleeper, 0, 0, 20); continue; } if (error && error.code === "EOF") break; throw error; }
    if (!read) break;
    total += read;
    if (total > MAX_INPUT) return null;
    chunks.push(Buffer.from(buffer.subarray(0, read)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

const TOOLS = [
  { name: "team_status", description: "내 단계: 목표, 할 일, 넘길 것, 넘겨받은 인계 문서, 기다리는 것.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: "team_done", description: "작업 단계를 끝냈다고 알립니다. outputs: 프로젝트 폴더 안 결과 파일 경로들, handover: 인계 문서(Markdown) 경로. Workbench가 파일이 있는지 확인하고 해시를 뜹니다.", inputSchema: { type: "object", properties: { summary: { type: "string" }, outputs: { type: "array", items: { type: "string" } }, handover: { type: "string" }, lesson: { type: "string", description: "다음에도 쓸모 있을 교훈 한 줄(300자까지, 선택). 빌려온 전문가라면 일감이 끝나고 이 단계가 확인된 뒤 그 전문가의 기억 후보가 됩니다." } }, required: ["summary"], additionalProperties: false } },
  { name: "team_ask", description: "사람에게 묻습니다(보기를 줄 수 있음). 묻고 나면 턴을 마치세요.", inputSchema: { type: "object", properties: { question: { type: "string" }, choices: { type: "array", items: { type: "string" } } }, required: ["question"], additionalProperties: false } },
  { name: "team_wait", description: "도구 오류로 진행할 수 없으면 tool: true와 for로 기록합니다. 바깥 회신은 until: YYYY-MM-DD, key: 회신 열쇠, folder: 지켜볼 프로젝트 안 폴더. 그 뒤 턴을 마치세요.", inputSchema: { type: "object", properties: { for: { type: "string" }, tool: { type: "boolean" }, until: { type: "string" }, key: { type: "string" }, folder: { type: "string" } }, required: ["for"], additionalProperties: false } },
  { name: "team_lesson", description: "다음에도 쓸모 있을 교훈 후보를 남깁니다.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false } },
  { name: "team_verdict", description: "검토 · 확인 단계의 의견. pass: true(통과) 또는 false(다시 작업, note 필요). 확인 단계: met/unmet 완료 기준 번호, evidence 근거 파일 경로.", inputSchema: { type: "object", properties: { pass: { type: "boolean" }, note: { type: "string" }, met: { type: "array", items: { type: "integer" } }, unmet: { type: "array", items: { type: "integer" } }, evidence: { type: "array", items: { type: "string" } } }, required: ["pass"], additionalProperties: false } },
];

const text = (value) => (typeof value === "string" ? value : "");
const list = (value) => (Array.isArray(value) ? value : []);
function call(name, input) {
  const args = [];
  const add = (flag, value) => { if (typeof value === "string" && value !== "") args.push(flag, value); };
  if (name === "team_status") return ask(["status"], "");
  if (name === "team_done") { args.push("done"); add("--summary", text(input.summary)); for (const path of list(input.outputs)) add("--output", text(path)); add("--handover", text(input.handover)); add("--lesson", text(input.lesson)); }
  else if (name === "team_ask") { args.push("ask"); add("--question", text(input.question)); for (const choice of list(input.choices)) add("--choice", text(choice)); }
  else if (name === "team_wait") { args.push("wait"); if (input.tool === true) args.push("--tool"); add("--for", text(input.for)); add("--until", text(input.until)); add("--key", text(input.key)); add("--folder", text(input.folder)); }
  else if (name === "team_lesson") { args.push("lesson"); add("--text", text(input.text)); }
  else if (name === "team_verdict") {
    args.push("verdict", input.pass === true ? "--pass" : "--rework"); add("--note", text(input.note));
    for (const n of list(input.met)) add("--met", String(n));
    for (const n of list(input.unmet)) add("--unmet", String(n));
    for (const path of list(input.evidence)) add("--evidence", text(path));
  } else return { code: 1, stdout: "", stderr: "workbench-team: " + USAGE + "\n" };
  return ask(args, "");
}

if (argv[0] === "mcp" && argv.length === 1) mcp();
else if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
  say(argv.length ? 1 : 2, USAGE + "\n");
  process.exitCode = argv.length ? 0 : 2;
} else {
  // 0.5.8 53b: \`draft --file <초안.json>\` (or the JSON on standard input): read here, in the engine's own process, sent as
  // the request's input; nothing of the draft is on the command line.
  let result;
  if (argv[0] === "draft") {
    const rest = argv.slice(1);
    let input = null, error = null;
    if (rest.length === 2 && rest[0] === "--file") {
      // 0.5.8 53b (review F9): a regular file inside the working folder (the project), read at most MAX_INPUT + 1 bytes.
      let fd = null;
      try {
        const root = realpathSync(process.cwd());
        const real = realpathSync(rest[1]);
        if (!real.startsWith(root + "/")) error = "초안은 프로젝트 폴더 안의 보통 파일이어야 합니다: " + String(rest[1]).slice(0, 200);
        else {
          fd = openSync(real, "r");
          if (!fstatSync(fd).isFile()) error = "초안은 프로젝트 폴더 안의 보통 파일이어야 합니다: " + String(rest[1]).slice(0, 200);
          else { input = readBounded(fd); if (input === null) error = "초안 파일이 너무 큽니다(" + Math.floor(MAX_INPUT / 1024) + " KB까지)."; }
        }
      } catch { error = error ?? "초안은 프로젝트 폴더 안의 보통 파일이어야 합니다: " + String(rest[1]).slice(0, 200); }
      if (fd !== null) try { closeSync(fd); } catch {}
    } else if (rest.length) error = "알 수 없는 인자입니다. workbench-team draft --file <초안.json>";
    else if (process.stdin.isTTY) error = "초안 JSON을 --file 이나 표준 입력으로 주세요.";
    else {
      try { input = readBounded(0); if (input === null) error = "초안이 너무 큽니다."; } catch { error = "표준 입력을 읽지 못했습니다. --file 로 주세요."; }
    }
    if (error) input = null;
    result = error ? { code: 1, stdout: "", stderr: "workbench-team: " + error + "\n" } : ask(["draft"], input);
  } else result = ask(argv, "");
  say(1, result.stdout);
  say(2, result.stderr);
  process.exitCode = result.code;
}
`;

/**
 * A plain `workbench-team <command> …` line (no shell syntax: words, or quoted text without `$`, backquotes or
 * backslashes in double quotes): the gateway lets it run without a card, as `workbench-bot status`.
 */
export function isPlainTeamCommand(line: string, platform: NodeJS.Platform = process.platform): boolean {
  // (0.5.8 51g fix round, finding 3) The same character rule as the grant path (policy-command.ts `toolLineWords`).
  const words = toolLineWords(line, platform);
  if (!words) return false;
  return words[0] === "workbench-team" && ["status", "done", "ask", "wait", "lesson", "verdict", "draft"].includes(words[1] ?? "");
}

/** The tool's spec: member conversations of a team that is not disbanded. `released` says why one may not (null: it may). */
export function teamSpec(released: (session: Session) => string | null): ConversationToolSpec {
  return {
    name: "workbench-team", folder: "team-tool", keyName: "Workbench 프로젝트 팀 키", keyPrefix: "team-key", env: "WORKBENCH_TEAM", usage: TEAM_USAGE,
    notHere: "프로젝트 팀원 대화에서만 쓸 수 있습니다.", tail: TEAM_TAIL, maxRequest: 200 * 1024, maxInput: 150 * 1024, maxArgs: MAX_ARGS, maxArg: MAX_ARG, takesArgs: true,
    eligible: (session) => Boolean(session.teamMember && !session.archivedAt && released(session) === null),
    instructions: () => TEAM_INSTRUCTIONS,
    plain: isPlainTeamCommand,
  };
}

/** `workbench-team`: project team members' conversations (0.5.7 B5). */
export class TeamTool extends ConversationTool {
  constructor(options: BotToolOptions & { released: (session: Session) => string | null }) { super(teamSpec(options.released), options); }
}

type FlagKind = "one" | "many" | "bool";

/** `--flag value` / `--flag` arguments by a table; an unknown flag, a missing value or a repeated single flag is refused. */
export function parseFlags(args: readonly string[], table: Record<string, FlagKind>): { one: Record<string, string>; many: Record<string, string[]>; bool: Set<string> } {
  const one: Record<string, string> = {}, many: Record<string, string[]> = {}, bool = new Set<string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const flag = arg.startsWith("--") ? arg.slice(2) : null;
    const kind = flag !== null && Object.hasOwn(table, flag) ? table[flag] : undefined;
    if (!flag || !kind) throw new ToolRefusal(`알 수 없는 인자입니다: ${arg.slice(0, 40)}\n${TEAM_USAGE}`);
    if (kind === "bool") { bool.add(flag); continue; }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new ToolRefusal(`--${flag} 뒤에 값이 필요합니다.`);
    index += 1;
    if (kind === "one") {
      if (Object.hasOwn(one, flag)) throw new ToolRefusal(`--${flag} 는 한 번만 쓸 수 있습니다.`);
      one[flag] = value;
    } else (many[flag] ??= []).push(value);
  }
  return { one, many, bool };
}

const numbers = (values: readonly string[] | undefined) => (values ?? []).map((value) => (/^\d{1,3}$/.test(value) ? Number(value) : Number.NaN));

/** The commands of `workbench-team`: parse, then the run service decides. 0.5.8 53b: `draft` through the outward service. */
export function teamCommands(runs: RunService, outward: { draft(sessionId: string, input: string): Promise<string> } | null = null, toolStatus?: (sessionId: string) => Promise<string[]>): Record<string, BotCommand> {
  const wrap = (run: (sessionId: string, args: string[]) => string | Promise<string>): BotCommand["run"] => async ({ sessionId, args }): Promise<ToolAnswer> => {
    try {
      return { code: 0, stdout: `${await run(sessionId, args)}\n`, stderr: "" };
    } catch (error) {
      if (error instanceof ToolRefusal || error instanceof HttpError) return { code: 1, stdout: "", stderr: `workbench-team: ${error.message}\n` };
      throw error;
    }
  };
  return {
    status: { usage: "workbench-team status", input: false, run: wrap(async (sessionId, args) => {
      parseFlags(args, {});
      const status = runs.status(sessionId);
      const lines = await toolStatus?.(sessionId);
      return lines?.length ? [status, ...lines].join("\n") : status;
    }) },
    done: { usage: "workbench-team done --summary … --output … [--lesson …]", input: false, run: wrap((sessionId, args) => {
      const flags = parseFlags(args, { summary: "one", output: "many", handover: "one", lesson: "one" });
      // 0.5.7 D2: one lesson line with the step's result (bounded); a lent expert's becomes a memory candidate only after the run ends done with this step verified.
      if ((flags.one.lesson ?? "").length > DONE_LESSON * 2) throw new ToolRefusal(`--lesson 은 ${DONE_LESSON}자 안으로 적어 주세요.`);
      return runs.done(sessionId, { summary: flags.one.summary ?? "", outputs: flags.many.output ?? [], handover: flags.one.handover ?? null, lesson: flags.one.lesson ?? null });
    }) },
    ask: { usage: "workbench-team ask --question …", input: false, run: wrap((sessionId, args) => {
      const flags = parseFlags(args, { question: "one", choice: "many" });
      return runs.ask(sessionId, { question: flags.one.question ?? "", choices: flags.many.choice ?? [] });
    }) },
    wait: { usage: "workbench-team wait --for … [--tool]", input: false, run: wrap((sessionId, args) => {
      const flags = parseFlags(args, { for: "one", tool: "bool", until: "one", key: "one", folder: "one" });
      return runs.wait(sessionId, { tool: flags.bool.has("tool"), for: flags.one.for ?? "", until: flags.one.until ?? null, key: flags.one.key ?? null, folder: flags.one.folder ?? null });
    }) },
    lesson: { usage: "workbench-team lesson --text …", input: false, run: wrap((sessionId, args) => {
      const flags = parseFlags(args, { text: "one" });
      if ((flags.one.text ?? "").length > RUN_LIMITS.lesson * 2) throw new ToolRefusal(`교훈은 ${RUN_LIMITS.lesson}자 안으로 적어 주세요.`);
      return runs.lesson(sessionId, { text: flags.one.text ?? "" });
    }) },
    ...(outward ? { draft: { usage: "workbench-team draft --file <초안.json>", input: true, run: async ({ sessionId, args, input }: { sessionId: string; args: string[]; input: string }) => {
      if (args.length) return { code: 1, stdout: "", stderr: "workbench-team: 초안은 --file 이나 표준 입력으로 주세요(명령 줄에는 아무것도 넣지 않습니다).\n" };
      return wrap((sessionId_) => outward.draft(sessionId_, input))({ sessionId, args, input });
    } } satisfies BotCommand } : {}),
    verdict: { usage: "workbench-team verdict --pass | --rework --note …", input: false, run: wrap((sessionId, args) => {
      const flags = parseFlags(args, { pass: "bool", rework: "bool", note: "one", met: "many", unmet: "many", evidence: "many" });
      if (flags.bool.has("pass") === flags.bool.has("rework")) throw new ToolRefusal("--pass 와 --rework 중 하나만 주세요.");
      const met = numbers(flags.many.met), unmet = numbers(flags.many.unmet);
      if ([...met, ...unmet].some((n) => Number.isNaN(n))) throw new ToolRefusal("--met / --unmet 에는 완료 기준 번호를 주세요.");
      return runs.verdict(sessionId, { pass: flags.bool.has("pass"), note: flags.one.note ?? null, met, unmet, evidence: flags.many.evidence ?? [] });
    }) },
  };
}
