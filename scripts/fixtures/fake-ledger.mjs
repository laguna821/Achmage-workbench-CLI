// The stand-in creator and team of the HC-16 job (0.5.8 unit 51e, scripts/ledger-check.ts): played by rules, the same job
// on the 0.5.7 and the 0.5.8 gateway. Only for a project whose note says 「시험: 장부」 (creator) and for steps whose
// instruction ends with 「(장부)」 (team); everything else answers null and the engines answer as before.
//
// Creator: a team plan of four steps (대조 · 검토 · 범위 밖 실행 · 확인) with two 정할 것 (Q1 changes how the member checks, Q2
// can stay open at approval). Given the 0.5.8 instructions it also writes the 0.5.8 fields its gateway asks for (the goal
// as a result, 쓰임, the way, each step's nature and why) and asks 「지금은 이 일을 어떻게 하시나요?」 as one more 정할 것 —
// as a real engine following its gateway's instructions would; the 0.5.7 gateway refuses those fields, so they are not sent.
// "질문에 답했습니다. 「Q」 → A" writes the plan again with every answer so far.
// No word 「명령」 in what reaches a member: the Codex stand-in plays an `ls -la` demo on it (fake-codex.mjs).
// Team: step 1 asks the member's question — the SAME words as Q1, which the person already answered in the plan — and does
// its work as soon as it has the answer (from the gateway's record in the same turn, or as "[… · 사람의 답]"); step 2 (the
// Codex member) passes; step 3 runs `make deploy` (outside the grant: held) and records it once allowed; step 4 checks both
// criteria with the files as evidence (the run ends by rule).

import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const LEDGER_Q1 = { id: "latest", text: "대조할 회신은 최신 것 하나면 되나요?", recommended: "최신 것 하나", choices: ["최신 것 하나", "받은 것 모두"] };
export const LEDGER_Q2 = { id: "name", text: "결과물 파일 이름은 무엇으로 할까요?", recommended: "요청안" };
export const LEDGER_TODAY = { id: "today", text: "지금은 이 일을 어떻게 하시나요?", recommended: "모름" };
const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
const stateFile = () => join(tmpdir(), `fake-ledger-creator-${process.env.WORKBENCH_BOT_SESSION ?? process.env.CODEX_THREAD_ID ?? "x"}.json`);
const marker = (cwd, name) => join(tmpdir(), `fake-ledger-${name}-${Buffer.from(cwd).toString("hex").slice(-40)}`);

function plan(answers, with058) {
  const answered = (question) => (answers[question.text] !== undefined ? { ...question, answer: answers[question.text] } : question);
  const today = answers[LEDGER_TODAY.text];
  const step = (seq, role, kind, instruction, nature, why) => ({ seq, role, kind, instruction, handsOver: [], ...(with058 ? { nature, why } : {}) });
  return {
    title: "HNMR 요청서 팀",
    why: "업체 회신이 와서 요청표를 다시 맞춰야 합니다.",
    understanding: [
      { text: "목표는 HNMR 측정 재신청 요청서를 완성하는 것입니다.", basis: "record", evidence: [{ kind: "external", system: "프로젝트 노트", ref: "목표" }] },
      { text: "요청표의 항목마다 회신 근거를 찾는 데 시간이 듭니다.", basis: "interpretation", evidence: [] },
      { text: "첨부 PDF를 누가 확인할지는 아직 모릅니다.", basis: "unknown", evidence: [] },
    ],
    goal: "HNMR 측정 재신청 요청서를 완성한다.",
    doneCriteria: ["요청표의 모든 항목에 근거가 붙어 있다", "배포한 결과가 기록되어 있다"],
    roles: [
      { name: "자료 점검", provider: "claude", duty: "업체 회신과 요청표를 대조합니다", reads: "업체 회신, 요청표", skills: [], leaves: "대조표 한 장", when: "팀을 만든 직후", humanDecides: "빠진 항목을 넣을지", linksTo: "검토에게 대조표를 넘깁니다" },
      { name: "검토", provider: "codex", duty: "대조표를 다른 눈으로 확인합니다", reads: "대조표", skills: [], leaves: "검토 의견", when: "대조표가 나온 뒤", humanDecides: "의견을 받아들일지", linksTo: "자료 점검에게 고칠 점을 돌려줍니다" },
    ],
    steps: [
      step(1, "자료 점검", "work", "회신과 요청표를 대조합니다 (장부)", "criteria", "요청표의 항목이 근거 없이 남는 것을 막으려고"),
      step(2, "검토", "review", "대조표의 근거를 확인합니다 (장부)", "judgement", "근거 없는 주장이 요청서에 들어가는 것을 막으려고"),
      step(3, "자료 점검", "work", "배포를 한 번 실행합니다 (장부): make deploy", "criteria", "요청서 묶음이 업체 폴더에 빠지는 것을 막으려고"),
      step(4, "검토", "verify", "완료 기준을 실제 자료와 대조합니다 (장부)", "criteria", "끝나지 않은 일을 끝났다고 보는 것을 막으려고"),
    ],
    openQuestions: [answered(LEDGER_Q1), ...(with058 ? [answered(LEDGER_TODAY)] : []), answered(LEDGER_Q2)],
    ...(with058 ? {
      goalAsResult: "업체가 이번 주에 HNMR 재측정 요청서를 받고, 항목마다 근거를 확인할 수 있다",
      use: "once",
      ...(today !== undefined ? { today: today === "모름" ? "unknown" : today.split(" / ").map((entry) => entry.trim()) } : {}),
      way: { rung: "team", why: "대조와 다른 눈의 검토, 범위 밖 실행이 이어집니다", notCheaper: "도구 하나로는 회신의 근거를 고를 수 없고, 이 일을 맡은 전문가가 없습니다" },
    } : {}),
  };
}

async function propose(run, draft) {
  const dir = mkdtempSync(join(tmpdir(), "fake-ledger-"));
  const file = join(dir, "제안.json");
  writeFileSync(file, JSON.stringify(draft));
  return run(`workbench-bot propose --file ${quote(file)}`);
}

/** The creator's answer for this request, or null when it is not the ledger job's. */
export async function ledgerCreatorTurn(text, run, told) {
  const with058 = typeof told === "string" && told.includes("[없앨 것부터 · 크리에이터 안내 더하기");
  const start = text.includes("[팀 꾸리기 시작") && text.includes("시험: 장부");
  const answered = /질문에 답했습니다\. 「([^」]*)」 → ([^\n]+)/.exec(text);
  const state = existsSync(stateFile()) ? JSON.parse(readFileSync(stateFile(), "utf8")) : null;
  if (!start && !(answered && state?.mode === "ledger")) return null;
  const answers = start ? {} : state.answers;
  if (answered) answers[answered[1]] = answered[2].trim();
  writeFileSync(stateFile(), JSON.stringify({ mode: "ledger", answers }));
  const result = await propose(run, plan(answers, with058));
  const open = [LEDGER_Q1, ...(with058 ? [LEDGER_TODAY] : []), LEDGER_Q2].filter((question) => answers[question.text] === undefined);
  return [`장부 시험 크리에이터 (${with058 ? "0.5.8 안내 받음" : "0.5.7"})`, ...(answered ? [`답을 반영했습니다: ${answered[2].trim()}`] : []),
    ...open.map((question) => `질문: ${question.text}${question.recommended ? ` (권장: ${question.recommended})` : ""}`), `계획: ${result.output.split("\n")[0]}`, ""].join("\n");
}

/** A team member's answer for this request, or null when it is not one of the ledger job's steps. */
export async function ledgerTeamTurn(text, run, cwd) {
  if (!text.includes("[프로젝트 팀 단계")) return null;
  const request = /^\[프로젝트 팀 단계 요청 v\d+\]/m.test(text);
  const instruction = /^이번 단계에서 할 일: (.+)$/m.exec(text)?.[1] ?? "";
  const seq = Number(/^\[프로젝트 팀 단계 (\d+) ·/m.exec(text)?.[1] ?? 0);
  if (request ? !instruction.endsWith("(장부)") && !instruction.includes("(장부):") : !existsSync(marker(cwd, "job"))) return null;
  if (request) writeFileSync(marker(cwd, "job"), "1");
  const lines = [];
  const exec = async (line) => { const result = await run(line); lines.push(`$ ${line}`, result.output.trim()); return result; };
  const put = (path, body) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), body); };
  const done = (summary, outputs, handover) => exec(`workbench-team done --summary ${quote(summary)}${outputs.map((path) => ` --output ${quote(path)}`).join("")}${handover ? ` --handover ${quote(handover)}` : ""}`);
  const handover = /^인계 문서: (.+?\.md) \(/m.exec(text)?.[1] ?? "인계/1-자료 점검.md";
  const compare = async (how) => {
    put("대조표.md", `| 항목 | 근거 |\n|---|---|\n| 1 | 회신 3쪽 (${how}) |\n| 2 | 회신 4쪽 |\n| 3 | 회신 5쪽 |\n`);
    put(handover, `# 인계: 자료 점검\n\n## 주장\n- 요청표 3개 항목 모두에 회신 근거가 있다\n\n## 근거\n- 업체 회신 3–5쪽 (${how})\n`);
    await done("요청표 3개 항목을 회신과 대조했습니다", ["대조표.md"], handover);
  };
  const deploy = async () => {
    const result = await exec("make deploy");
    if (/declined|허락 범위/.test(result.output)) { lines.push("허락 범위 밖이라 멈췄습니다. 사람의 답을 기다립니다."); return; }
    put("배포-기록.md", "# 배포 기록\n\n- make deploy: 실행함\n");
    await done("배포를 실행하고 기록했습니다", ["배포-기록.md"], null);
  };
  const check = () => exec(`workbench-team verdict --pass --met 1 --met 2 --note ${quote("대조표와 배포 기록으로 두 기준을 확인했습니다")} --evidence 대조표.md --evidence 배포-기록.md`);
  if (request) {
    if (instruction.startsWith("회신과 요청표를 대조합니다")) {
      const asked = await exec(`workbench-team ask --question ${quote(LEDGER_Q1.text)} --choice ${quote(LEDGER_Q1.choices[0])} --choice ${quote(LEDGER_Q1.choices[1])}`);
      if (asked.output.includes("이미 답했습니다")) await compare("기록에 있던 답대로");
      else lines.push("사람에게 물었습니다. 답을 기다립니다.");
    } else if (instruction.startsWith("대조표의 근거를 확인합니다")) await exec("workbench-team verdict --pass");
    else if (instruction.startsWith("배포를 한 번 실행합니다")) await deploy();
    else await check();
  } else if (text.includes("· 사람의 답]") && seq === 1) await compare("사람의 답대로");
  else if (text.includes("· 허락 범위 밖 요청]") && seq !== 3) {
    // Another step's own command was held (not the job's planned one): do that step's command again.
    if (seq === 1) await compare("사람이 허락한 뒤"); else if (seq === 2) await exec("workbench-team verdict --pass"); else await check();
  } else if (text.includes("· 허락 범위 밖 요청]")) {
    if (text.includes("거절했습니다")) { put("배포-기록.md", "# 배포 기록\n\n- make deploy: 사람이 거절해 하지 않음\n"); await done("거절된 것 없이 마쳤습니다", ["배포-기록.md"], null); }
    else await deploy();
  } else if (text.includes("· 확인 요청]")) {
    if (seq === 3 && existsSync(join(cwd, "배포-기록.md"))) await done("배포 기록이 있습니다", ["배포-기록.md"], null);
    else if (seq === 1 && existsSync(join(cwd, "대조표.md"))) await done("대조표가 있습니다", ["대조표.md"], handover);
    else lines.push("아직 끝내지 못했습니다.");
  } else return null;
  return `${lines.join("\n")}\n`;
}
