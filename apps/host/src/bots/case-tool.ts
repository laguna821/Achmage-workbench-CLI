import { HttpError } from "../errors.ts";
import { sourceArg } from "./case-rules.ts";
import type { CaseService } from "./case-service.ts";
import { CASE_USAGE, CaseRefusal } from "./case-text.ts";
import type { ToolAnswer } from "./service.ts";
import type { BotCommand } from "./tool.ts";

// The expert side of `workbench-bot` (0.5.7 D1): `case file`, `remember`, and `status` for an expert's conversation,
// added to the creator's command table (bots/tool.ts) — one table, each command naming the kinds of conversation that
// may use it. Every argument is MATERIAL: bounded by the transport, checked and scrubbed by the case service. Nothing
// here accepts, links, merges, snoozes or closes a case: those are the person's (bots/case-http.ts).

const EXPERT_ONLY = "이 명령은 전문가의 대화에서만 씁니다.";

type Flags = { one: Record<string, string>; many: Record<string, string[]> };

/** `--flag value` arguments by a table; an unknown flag, a missing value or a repeated single flag is refused. */
export function readFlags(args: readonly string[], table: Record<string, "one" | "many">): Flags {
  const one: Record<string, string> = {}, many: Record<string, string[]> = {};
  for (let index = 0; index < args.length; index += 2) {
    const arg = args[index]!;
    const flag = arg.startsWith("--") ? arg.slice(2) : null;
    const kind = flag !== null && Object.hasOwn(table, flag) ? table[flag] : undefined;
    if (!flag || !kind) throw new CaseRefusal(`알 수 없는 인자입니다: ${arg.slice(0, 40)}\n${CASE_USAGE}`);
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new CaseRefusal(`--${flag} 뒤에 값이 필요합니다.`);
    if (kind === "one") {
      if (Object.hasOwn(one, flag)) throw new CaseRefusal(`--${flag} 는 한 번만 쓸 수 있습니다.`);
      one[flag] = value;
    } else (many[flag] ??= []).push(value);
  }
  return { one, many };
}

/** `case file --key … --title … --summary … --impact … --source … [--deadline …]` as the filing object the service checks. */
export function filingFromFlags(args: readonly string[]): Record<string, unknown> {
  const flags = readFlags(args, { key: "one", title: "one", summary: "one", impact: "one", deadline: "one", source: "many" });
  const sources = (flags.many.source ?? []).map((value) => {
    const source = sourceArg(value);
    if (!source) throw new CaseRefusal(`근거를 읽지 못했습니다: ${value.slice(0, 80)} (파일 경로, https://… 주소, document:<id>, message:<id>, event:<id>)`);
    return source;
  });
  return { matterKey: flags.one.key ?? "", title: flags.one.title ?? "", summary: flags.one.summary ?? "", impact: flags.one.impact ?? "", ...(flags.one.deadline ? { deadline: flags.one.deadline } : {}), sources };
}

const answer = async (run: () => string | Promise<string>): Promise<ToolAnswer> => {
  try {
    return { code: 0, stdout: `${await run()}\n`, stderr: "" };
  } catch (error) {
    if (error instanceof CaseRefusal || error instanceof HttpError) return { code: 1, stdout: "", stderr: `workbench-bot: ${error.message}\n` };
    throw error;
  }
};

/**
 * The expert commands; `status` becomes the shared one: a creator's interview reads its proposal (`creatorStatus`), an
 * expert's conversation its cases, a conversation that is both reads both.
 */
export function expertCommands(cases: CaseService, creatorStatus: BotCommand | undefined, isCreator: (sessionId: string) => boolean): Record<string, BotCommand> {
  return {
    case: {
      usage: "workbench-bot case file …", input: true, kinds: ["expert"], notHere: EXPERT_ONLY,
      run: ({ sessionId, args, input }) => answer(() => {
        if (args[0] !== "file") throw new CaseRefusal(`case 다음에는 file 을 씁니다.\n${CASE_USAGE}`);
        const rest = args.slice(1);
        return rest.length ? cases.file(sessionId, filingFromFlags(rest)) : cases.fileJson(sessionId, input);
      }),
    },
    remember: {
      // (0.5.8 54a) also a 원탁 seat (`table`): a memory candidate the person decides on, the talk rule.
      usage: "workbench-bot remember --text …", input: false, kinds: ["expert", "table"], notHere: EXPERT_ONLY,
      run: ({ sessionId, args }) => answer(() => {
        const flags = readFlags(args, { text: "one", source: "many" });
        return cases.remember(sessionId, flags.one.text ?? "", flags.many.source ?? []);
      }),
    },
    status: {
      usage: "workbench-bot status", input: false, kinds: ["creator", "expert"],
      run: async (context) => {
        if (context.args.length) return { code: 1, stdout: "", stderr: `workbench-bot: 알 수 없는 인자입니다.\n${CASE_USAGE}\n` };
        const creator = isCreator(context.sessionId) && creatorStatus ? await creatorStatus.run(context) : null;
        const expert = cases.eligibleSession(context.sessionId) ? await answer(() => cases.status(context.sessionId)) : null;
        if (creator && expert) return { code: creator.code || expert.code, stdout: `${creator.stdout}\n${expert.stdout}`, stderr: `${creator.stderr}${expert.stderr}` };
        return creator ?? expert ?? { code: 1, stdout: "", stderr: "workbench-bot: 이 대화에서는 쓸 수 없는 명령입니다.\n" };
      },
    },
  };
}
