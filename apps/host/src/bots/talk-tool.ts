import { HttpError } from "../errors.ts";
import { CaseRefusal } from "./case-text.ts";
import { readFlags } from "./case-tool.ts";
import type { ToolAnswer } from "./service.ts";
import { TALK_LINES } from "./talk-text.ts";
import { TalkRefusal } from "./talk-rules.ts";
import type { TalkService } from "./talk-service.ts";
import type { BotCommand } from "./tool.ts";

// The talk side of `workbench-bot` (0.5.8 52a), added to the one command table beside `case`, `remember` (an expert's
// conversations only — the table's `kinds`). Every argument is MATERIAL: bounded by the transport, checked and scrubbed
// by the talk service. Nothing here invites, takes, keeps a note or starts a project: those are the person's.
// HC-12: `talk project` (and any word for starting one) answers ONE line and does nothing — on the command line
// (Claude, Codex) and through the MCP form (Gemini: the wrapper maps `talk_*` tools to these words).

export const TALK_USAGE = `workbench-bot talk offer --kind link|counter|old_note|now_possible --title "<한 줄 제목>" --body "<두세 문장>" [--evidence "<근거 이름>[=<경로·주소>]" …]
workbench-bot talk thread --line "<줄거리에 남길 한 줄>"     (커피챗 대화에서만)
workbench-bot talk summary --text "<AI의 짧은 정리>"          (커피챗 대화에서만)
전문가의 대화에서만 씁니다. 초대할지, 이야기를 열지, 노트를 남길지, 프로젝트로 할지는 사람이 정합니다.`;

const NOT_EXPERT = "이 명령은 전문가의 대화에서만 씁니다.";
/** Words an engine may use to ask for a project: each answers the one line. */
const PROJECT_WORDS = new Set(["project", "start", "create", "make", "approve", "send", "propose", "해보자", "해-보자", "프로젝트"]);

const answer = async (run: () => string | Promise<string>): Promise<ToolAnswer> => {
  try {
    return { code: 0, stdout: `${await run()}\n`, stderr: "" };
  } catch (error) {
    if (error instanceof TalkRefusal || error instanceof CaseRefusal || error instanceof HttpError) return { code: 1, stdout: "", stderr: `workbench-bot: ${error.message}\n` };
    throw error;
  }
};

export function talkCommands(talk: () => TalkService | null): Record<string, BotCommand> {
  return {
    // HC-12: `workbench-bot project` (or `해보자`) — the same one line; nothing happens.
    project: { usage: "workbench-bot project", input: false, kinds: ["talk"], notHere: NOT_EXPERT, run: () => answer(() => { throw new TalkRefusal(TALK_LINES.projectRefused); }) },
    해보자: { usage: "workbench-bot 해보자", input: false, kinds: ["talk"], notHere: NOT_EXPERT, run: () => answer(() => { throw new TalkRefusal(TALK_LINES.projectRefused); }) },
    talk: {
      usage: "workbench-bot talk …", input: false, kinds: ["talk"], notHere: NOT_EXPERT,
      run: ({ sessionId, args }) => answer(() => {
        const service = talk();
        if (!service) throw new TalkRefusal("커피챗 기능이 켜져 있지 않습니다.");
        const [word, ...rest] = args;
        if (word && PROJECT_WORDS.has(word.toLowerCase())) service.refuseProject();
        switch (word) {
          case "offer": {
            const flags = readFlags(rest, { kind: "one", title: "one", body: "one", evidence: "many" });
            return service.offer(sessionId, { kind: flags.one.kind, title: flags.one.title, body: flags.one.body, evidence: flags.many.evidence ?? [] });
          }
          case "thread": return service.threadLine(sessionId, readFlags(rest, { line: "one" }).one.line ?? "");
          case "summary": return service.summary(sessionId, readFlags(rest, { text: "one" }).one.text ?? "");
          default: throw new TalkRefusal(`talk 다음에는 offer, thread, summary 가운데 하나를 씁니다.\n${TALK_USAGE}`);
        }
      }),
    },
  };
}

/** The line HC-12 pins (also what the remote and the HTTP side say in their own words). */
export const PROJECT_REFUSED = TALK_LINES.projectRefused;
