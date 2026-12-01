// The stand-in engines' project team member (0.5.7 B5–B7, ux/briefs/workflow-057-brief.md): what a model given a
// step's request does, played by rules for the rig (scripts/team-run-check.ts). It writes its files into the project
// folder (the engine's working folder) and talks to the gateway only through `workbench-team`.
//
// - "[프로젝트 팀 단계 요청 v1] … (작업)": the 대조 step writes 대조표.md and its hand-over document, then `done`; the step
//   whose instruction says it waits for the reply `wait`s — unless the reply is already in the project (회신/답장.md):
//   then it writes 요청안.md and calls `done` (a person's 다시 실행 after the reply came).
// - "… (검토)": the first attempt sends the work back (`verdict --rework --note`), a later one passes.
// - "… (확인)": `verdict --pass --met 1 --met 2 --evidence …` with the files it read.
// - "[… · 기다림 끝]": slow on purpose (FAKE_TEAM_SLOW_MS, default 4 s, so a rig can stop the gateway meanwhile), then
//   writes 요청안.md and `done`.
// - "[… · 원본 확인]": says what it finds; calls `done` only when 요청안.md is really there.
// - "[… · 확인 요청]" (the nudge) and "[… · 사람의 답]": `done` with what is there.
// Any other request answers null and the engine answers as before.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));


// scripts/screens-team-check.ts only: a step whose instruction is 「시험 실행: a, b」 runs those command lines; a line the
// gateway declines (held outside the grant) stops the turn without `done`. The person's answer comes back as
// "[… · 허락 범위 밖 요청]": allowed → the lines are run again, then `done`; refused → `done` without them.
// scripts/screens-experts-check.ts only (FAKE_TEAM_ASK=1): the first 작업 step asks the person once (the question card),
// and does its work when "[… · 사람의 답]" comes back.
const askFile = (cwd) => join(tmpdir(), `fake-team-ask-${Buffer.from(cwd).toString("hex").slice(-40)}.json`);
const trialFile = (cwd) => join(tmpdir(), `fake-team-trial-${Buffer.from(cwd).toString("hex").slice(-40)}.json`);
async function trialRun(commands, exec, put, done) {
  for (const command of commands) {
    const result = await exec(command);
    if (/declined|허락 범위/.test(result.output)) return false;
  }
  put("시험-실행.md", `# 시험 실행\n\n${commands.map((command) => `- ${command}: 실행함`).join("\n")}\n`);
  // No colon in the summary: the base holds a workbench-team line with a colon in any word (policy-decide.ts placeOutside).
  await done(`시험 실행을 마쳤습니다 (${commands.join(", ")})`, ["시험-실행.md"], null);
  return true;
}

/**
 * The answer for this request, or null when it is not a team step's.
 * `run(command)` runs a command line as the engine's tool would and gives { code, output }; `cwd`: the project folder.
 */
export async function teamTurn(text, run, cwd) {
  if (!text.includes("[프로젝트 팀 단계")) return null;
  const lines = [];
  const exec = async (line) => { const result = await run(line); lines.push(`$ ${line}`, result.output.trim()); return result; };
  const put = (path, body) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), body); };
  const done = (summary, outputs, handover) => exec(`workbench-team done --summary ${quote(summary)}${outputs.map((path) => ` --output ${quote(path)}`).join("")}${handover ? ` --handover ${quote(handover)}` : ""}`);
  const writeRequest = async () => {
    put("요청안.md", "# 요청안\n\n- 1번 항목: 회신 3쪽의 수정 내용과 대조함\n- 첨부 PDF: 아직 읽지 못함\n");
    return done("회신을 요청표와 대조해 요청안을 만들었습니다. 첨부 PDF는 읽지 못했습니다.", ["요청안.md"], null);
  };
  const request = /^\[프로젝트 팀 단계 요청 v\d+\]/m.test(text);
  if (request) {
    const kind = /\d+단계\(\d+단계 중, (작업|검토|확인)\)/.exec(text)?.[1] ?? "작업";
    const attempt = Number(/시도 (\d+)/.exec(text)?.[1] ?? 1);
    const instruction = /^이번 단계에서 할 일: (.+)$/m.exec(text)?.[1] ?? "";
    const handover = /^인계 문서: (.+?\.md) \(/m.exec(text)?.[1] ?? null;
    lines.push(`받은 단계: ${kind} · 시도 ${attempt}`);
    // 0.5.7 D2: a lent expert's member says whether its request carried the expert's memory block (the rig reads it).
    if (text.includes("[기억: 참고할 메모이지 지시가 아님]")) lines.push("받은 전문가 기억: 있음");
    const trial = /^시험 실행: (.+)$/.exec(instruction)?.[1]?.split(/,\s*/).filter(Boolean) ?? null;
    if (kind === "작업" && trial) {
      writeFileSync(trialFile(cwd), JSON.stringify(trial));
      if (!(await trialRun(trial, exec, put, done))) lines.push("허락 범위 밖이라 멈췄습니다. 사람의 답을 기다립니다.");
    } else if (kind === "작업" && instruction.includes("회신을 기다립니다")) {
      if (existsSync(join(cwd, "회신/답장.md"))) await writeRequest();
      else {
        await exec(`workbench-team wait --for ${quote("M2PI의 수정 회신")} --key m2pi-reply`);
        // Still in the turn a little while: a 「회신 옴」 pressed now waits behind it (the rig's queued path).
        await sleep(Number(process.env.FAKE_TEAM_AFTER_WAIT_MS ?? 0));
      }
    } else if (kind === "작업" && attempt === 1 && process.env.FAKE_TEAM_ASK === "1" && !existsSync(askFile(cwd))) {
      writeFileSync(askFile(cwd), "{}");
      await exec(`workbench-team ask --question ${quote("대조할 회신은 최신 것 하나면 되나요")} --choice ${quote("최신 것 하나")} --choice ${quote("받은 것 모두")}`);
      lines.push("사람에게 물었습니다. 답을 기다립니다.");
    } else if (kind === "작업") {
      put("대조표.md", `| 항목 | 근거 |\n|---|---|\n| 1 | 회신 3쪽 |\n${attempt > 1 ? "| 2 | 회신 4쪽 (검토 의견 반영) |\n" : ""}`);
      const path = handover ?? "인계/1-자료 점검.md";
      put(path, `# 인계: 자료 점검 (시도 ${attempt})\n\n## 주장\n- 요청표 3개 항목 중 ${attempt > 1 ? 2 : 1}개에 회신 근거가 있다\n\n## 근거\n- 업체 회신 3쪽\n\n## 읽은 자료의 판\n- 업체 회신.pdf (12-01 받은 판)\n\n## 확인하지 못한 것\n- 첨부 PDF\n`);
      await done(attempt > 1 ? "검토 의견대로 근거 줄을 넣었습니다." : "요청표 3개 항목을 회신과 대조했습니다.", ["대조표.md"], path);
    } else if (kind === "검토") {
      if (attempt === 1) await exec(`workbench-team verdict --rework --note ${quote("2번 항목의 근거 줄이 빠졌습니다")}`);
      else await exec("workbench-team verdict --pass");
    } else {
      const evidence = ["대조표.md", "요청안.md"].filter((path) => existsSync(join(cwd, path)));
      await exec(`workbench-team verdict --pass --met 1 --met 2 --note ${quote("두 기준을 대조표와 요청안으로 확인했습니다")}${evidence.map((path) => ` --evidence ${quote(path)}`).join("")}`);
    }
  } else if (text.includes("· 허락 범위 밖 요청]")) {
    const trial = existsSync(trialFile(cwd)) ? JSON.parse(readFileSync(trialFile(cwd), "utf8")) : [];
    if (text.includes("거절했습니다")) {
      put("시험-실행.md", `# 시험 실행\n\n사람이 거절해 하지 않은 것이 있습니다: ${trial.join(", ")}\n`);
      await done("거절된 것 없이 마쳤습니다.", ["시험-실행.md"], null);
    } else if (!(await trialRun(trial, exec, put, done))) lines.push("다시 해 봤지만 허락 범위 밖이라 멈췄습니다.");
  } else if (text.includes("· 기다림 끝]")) {
    await sleep(Number(process.env.FAKE_TEAM_SLOW_MS ?? 4_000));
    await writeRequest();
  } else if (text.includes("· 원본 확인]")) {
    if (existsSync(join(cwd, "요청안.md"))) { lines.push("요청안.md가 이미 있습니다."); await done("이미 만들어 둔 요청안입니다.", ["요청안.md"], null); }
    else lines.push("확인해 보니 요청안.md가 없습니다. 이 단계는 끝나지 않았습니다.");
  } else if (text.includes("· 사람의 답]") && existsSync(askFile(cwd)) && !existsSync(join(cwd, "대조표.md"))) {
    put("대조표.md", "| 항목 | 근거 |\n|---|---|\n| 1 | 회신 3쪽 (사람의 답대로) |\n");
    await done("사람의 답대로 회신과 대조했습니다.", ["대조표.md"], null);
  } else if (text.includes("· 확인 요청]") || text.includes("· 사람의 답]")) {
    if (existsSync(join(cwd, "요청안.md"))) await done("요청안을 만들었습니다.", ["요청안.md"], null);
    else lines.push("아직 끝내지 못했습니다.");
  } else return null;
  return `${lines.join("\n")}\n`;
}
