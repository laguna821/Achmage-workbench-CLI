import type { Case, CaseImpact } from "@workbench/contracts";
import { CASE_LIMITS, IMPACT_WORD } from "./case-rules.ts";
import { shownLine } from "./text-guard.ts";

// What a person and an engine read about cases (0.5.7 D1). Product text for humanities professors: plain words, short
// sentences. Titles and summaries are an engine's words: kept one line, scrubbed and with frame markers broken
// (cleanText) before they get here, and named inside 「 」 as material.

/** An engine tool's refusal: one line back to the engine (exit 1). */
export class CaseRefusal extends Error {}

export const CASE_USAGE = `workbench-bot case file --file <사안.json>   (또는: workbench-bot case file < 사안.json)
workbench-bot case file --key <사안 열쇠> --title "<제목>" --summary "<요약>" --impact medium|high|low --source <근거> [--source <근거>…] [--deadline YYYY-MM-DD]
   근거: 파일 경로(/… 또는 ./…), https://… 주소, document:<문서 id>, message:<메시지 id>, event:<사건 id>. 첫째가 주 자료입니다.
workbench-bot remember --text "<다음에도 쓸모 있을 한 줄>" [--source <근거>…]
workbench-bot status
전문가의 대화에서만 쓸 수 있습니다. 사안을 프로젝트로 만들거나 합치는 일은 사람이 화면에서 합니다.`;

export const EXPERT_TOOL_INSTRUCTIONS = `[Workbench 전문가 도구 · workbench-bot]
알릴 만한 일을 찾으면 하나씩 사안으로 올리세요. Workbench가 같은 일을 규칙으로 하나로 묶고, 사람에게 알릴지 정합니다.
${CASE_USAGE}
- 사안 열쇠: 같은 일이면 다음에도 같은 열쇠를 쓰세요(예: hnmr-재신청-2차). 비슷한 다른 일(다른 차수, 다른 신청)은 다른 열쇠와 그 일의 자료로 올리세요.
- 주 자료(첫째 근거)는 이 일을 가장 잘 가리키는 파일이나 주소입니다. Workbench가 직접 읽고 판을 매깁니다. 가리킬 수 없는 발견은 받지 않습니다.
- 명령줄로 올릴 때는 제목과 요약에 글자, 숫자, 띄어쓰기, 마침표, 쉼표만 쓰세요(괄호나 물음표는 빼세요).
- 다음에도 쓸모 있을 교훈은 workbench-bot remember 로 후보만 올립니다. 기억에 넣는 것은 사람입니다.
- 이 도구로 사안을 프로젝트로 만들거나, 합치거나, 닫을 수 없습니다. 그것은 사람이 합니다.`;

export const NOT_EXPERT = "전문가의 대화에서만 쓸 수 있습니다.";
export const NOT_HERE = "팀 꾸리기 대화나 전문가의 대화에서만 쓸 수 있습니다.";
export const EXPERT_GONE = "퇴역했거나 찾을 수 없는 전문가의 대화라 쓸 수 없습니다.";
export const PRIMARY_REFUSED = (line: string) => `주 자료(첫째 근거)를 가리킬 수 없어 사안을 받지 않았습니다: ${line}`;
export const PER_RUN = `한 번의 실행에서 사안은 ${CASE_LIMITS.perRun}개까지 올릴 수 있습니다. 나머지는 답에 적어 주세요.`;
export const TOO_MANY_OPEN = `모든 전문가의 열린 사안이 합쳐서 ${CASE_LIMITS.open}개라 더 받지 않았습니다. 사람이 정리한 뒤에 올려 주세요.`;
export const EXPERT_TOO_MANY_OPEN = (name: string) => `전문가 「${shownLine(name).slice(0, 40)}」이 연 사안이 ${CASE_LIMITS.openPerExpert}개라 더 받지 않았습니다. 사람이 정리한 뒤에 올려 주세요.`;
export const ATTEMPTS_PER_RUN = `한 번의 실행에서 사안 올리기는 ${CASE_LIMITS.attemptsPerRun}번까지 할 수 있습니다(받지 못한 것도 셉니다). 나머지는 답에 적어 주세요.`;
export const REMEMBERS_PER_RUN = `한 번의 실행에서 기억 후보는 ${CASE_LIMITS.remembersPerRun}개까지 올릴 수 있습니다.`;
export const LENT_REMEMBER = "프로젝트 팀원 대화에서는 기억 후보를 바로 올리지 않습니다. 교훈은 workbench-team done --lesson 으로 남기세요. 확인을 마친 단계의 교훈만 전문가의 기억 후보가 됩니다.";

export const impactWord = (impact: CaseImpact) => IMPACT_WORD[impact];
const short = (text: string, size: number) => { const shown = shownLine(text); return shown.length > size ? `${shown.slice(0, size - 1)}…` : shown; };
export const titleOf = (entry: Pick<Case, "title">) => `「${short(entry.title, 80)}」`;

/** The notice a person reads in the conversation that found it (one attention item). */
export function noticeText(entry: Case, input: { expertName: string; primary: string; changes: string[]; reopened: boolean }): string {
  const head = input.reopened ? `닫았던 사안을 다시 열었습니다: ${titleOf(entry)} (영향 ${impactWord(entry.impact)}).`
    : input.changes.length ? `사안의 자료가 바뀌었습니다: ${titleOf(entry)} (영향 ${impactWord(entry.impact)}).`
    : `새 사안: ${titleOf(entry)} (영향 ${impactWord(entry.impact)}).`;
  const changed = input.changes.length ? ` 바뀐 것: ${input.changes.slice(0, 3).map(shownLine).join(", ")}${input.changes.length > 3 ? ` 그 밖에 ${input.changes.length - 3}개` : ""}.` : "";
  return `${head} 찾은 전문가: 「${short(input.expertName, 40)}」. 근거: ${shownLine(input.primary)}.${changed} 사안 목록에서 정해 주세요: 프로젝트로, 기존 프로젝트에 넣기, 나중에, 넘기기, 끝남.`;
}

export const ACTION_WORD = {
  accept: "프로젝트로 만들기로 함", link: "기존 프로젝트에 넣음", snooze: "나중에 보기로 함", dismiss: "넘김", resolve: "끝남", merge: "다른 사안에 합침",
} as const;

/** The same notice once the person decided (the attention item is resolved). */
export const decidedText = (text: string, action: keyof typeof ACTION_WORD) => `${text.replace(/ 사안 목록에서 (?:다시 )?정해 주세요[^.]*\.$/, "")} → 사람이 정함: ${ACTION_WORD[action]}.`;

export const changeWords = (kind: string, shown: string) => (kind === "document" ? `${shown}이(가) 새 판으로 바뀜` : `${shown}의 내용이 바뀜`);
