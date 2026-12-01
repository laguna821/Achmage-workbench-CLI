// The stand-in engines' bot creator (0.5.7 B1, ux/briefs/proposals-057-brief.md): what a model given the creator's
// instructions does, played by rules instead of a model, for the rig (scripts/creator-check.ts).
//
// The gateway's first request ("[팀 꾸리기 시작 …]" with the project's record as material): it reads the goal and the
// decisions from the material, shows what it understood with basis marks (never asking for the goal the note states),
// writes the plan with `workbench-bot propose --file <a temp file>`, and asks the one question that changes the plan.
// "질문에 답했습니다. 「…」 → <answer>": it writes the plan again with that answer.
// Any other request answers null and the engine answers as before.

import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const QUESTION = { id: "end", text: "이번 목표는 요청서 준비까지인가요, 업체의 수정 완료 확인까지인가요?", recommended: "요청서 준비까지", choices: ["요청서 준비까지", "수정 완료 확인까지"] };
const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
const stateFile = () => join(tmpdir(), `fake-creator-${process.env.WORKBENCH_BOT_SESSION ?? process.env.CODEX_THREAD_ID ?? "x"}.json`);

/** The answer that takes the plan as far as the vendor's corrections being checked (0.5.7 B5 rig). */
const further = (answer) => answer === "수정 완료 확인까지";

function draftOf(goal, decisions, answer, trial = null) {
  return {
    title: "자료 점검과 검토 팀",
    why: "노트의 목표와 결정을 바탕으로 작게 시작합니다.",
    understanding: [
      { text: `목표는 ${goal}`, basis: "record", evidence: [{ kind: "external", system: "프로젝트 노트", ref: "목표" }] },
      ...decisions.map((decision) => ({ text: `이미 정한 결정: ${decision}`, basis: "record", evidence: [{ kind: "external", system: "프로젝트 노트", ref: "결정" }] })),
      { text: "결정한 것을 다시 찾는 일이 반복되는 것 같습니다.", basis: "interpretation", evidence: [] },
      { text: "첨부 PDF를 누가 확인할지는 아직 모릅니다.", basis: "unknown", evidence: [] },
    ],
    goal,
    doneCriteria: ["요청표의 모든 항목에 근거가 붙어 있다", ...(further(answer) ? ["업체 회신의 수정 내용을 요청표와 대조했다"] : [])],
    roles: [
      { name: "자료 점검", provider: "claude", duty: "업체 회신과 요청표를 대조합니다", reads: "업체 회신, 요청표", skills: [], leaves: "대조표 한 장", when: "팀을 만든 직후", humanDecides: "빠진 항목을 넣을지", linksTo: "검토에게 대조표를 넘깁니다" },
      { name: "검토", provider: "codex", duty: "대조표를 다른 눈으로 확인합니다", reads: "대조표", skills: [], leaves: "검토 의견", when: "대조표가 나온 뒤", humanDecides: "의견을 받아들일지", linksTo: "자료 점검에게 고칠 점을 돌려줍니다" },
    ],
    steps: [
      { seq: 1, role: "자료 점검", kind: "work", instruction: "최신 회신 한 건으로 요청표 세 항목을 대조합니다", handsOver: ["대조표"] },
      { seq: 2, role: "검토", kind: "review", instruction: "대조표의 근거를 확인합니다", handsOver: ["검토 의견"] },
      // 「수정 완료 확인까지」: the answer changes the plan — the vendor's reply is awaited, then checked against the request.
      // scripts/screens-team-check.ts only: a note line 「시험: 범위 밖 실행」 adds three steps whose member tries
      // commands outside the grant (fake-team.mjs 「시험 실행:」), before the wait.
      ...(further(answer) && trial?.outside ? [
        { seq: 3, role: "자료 점검", kind: "work", instruction: "시험 실행: make deploy", handsOver: [] },
        { seq: 4, role: "자료 점검", kind: "work", instruction: "시험 실행: make release", handsOver: [] },
        { seq: 5, role: "자료 점검", kind: "work", instruction: "시험 실행: make release, make deploy", handsOver: [] },
      ] : []),
      ...(further(answer) ? [
        { seq: 3, role: "자료 점검", kind: "work", instruction: "업체에 보낼 요청안을 만들고 M2PI의 회신을 기다립니다", handsOver: [] },
        { seq: 4, role: "검토", kind: "verify", instruction: "완료 기준을 실제 자료와 대조합니다", handsOver: [] },
      ] : []),
    ],
    openQuestions: [answer ? { ...QUESTION, answer } : QUESTION],
    // scripts/screens-team-check.ts only: a note line 「시험: 하루 요청 N번」 gives the team a grant with that daily limit.
    ...(trial?.perDay ? { grant: {
      files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: ["workbench-peers"],
      effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" },
      engines: ["claude", "codex"], budget: { maxConcurrent: 1, maxRunsPerDay: trial.perDay, maxSteps: 20, expiresAt: null },
    } } : {}),
  };
}

/**
 * The answer for this request, or null when it is not one of the creator's.
 * `run(command)` runs a command line as the engine's tool would and gives { code, output };
 * `told`: the instructions the engine was started with.
 */
export async function creatorTurn(text, run, told) {
  // 0.5.7 D2, entrance D (a case an expert found): the plan of a new project with the finder lent to the checking role,
  // written at once without a question (the case's record answers what this stand-in would ask).
  const fromCase = /\[팀 꾸리기 시작 · 입구: 전문가가 찾은 사안\] 사안 「([^」]+)」/.exec(text);
  if (fromCase && !text.includes("이 계획은 프로젝트 「")) {
    const expertId = /\(expertId: ([A-Za-z0-9_-]+)\)/.exec(text)?.[1] ?? null;
    const draft = draftOf(`사안 「${fromCase[1]}」을 확인하고 요청서를 준비한다`, [], "요청서 준비까지");
    draft.kind = "new_project";
    draft.title = `${fromCase[1]} 대응`;
    draft.why = "전문가가 찾은 회신을 기록과 대조했습니다.";
    draft.properties = { 분류: ["연구"] };
    draft.understanding = [{ text: `사안: ${fromCase[1]}`, basis: "record", evidence: [{ kind: "external", system: "사안", ref: fromCase[1] }] }];
    draft.openQuestions = [];
    if (expertId) draft.roles[0].expertId = expertId;
    const dir = mkdtempSync(join(tmpdir(), "fake-creator-"));
    const file = join(dir, "제안.json");
    writeFileSync(file, JSON.stringify(draft));
    const result = await run(`workbench-bot propose --file ${quote(file)}`);
    return `크리에이터 안내: ${typeof told === "string" && told.includes("팀 꾸리기 도우미") ? "받음" : "없음"}\n사안의 근거를 확인했습니다.\n계획: ${result.output.split("\n")[0]}\n`;
  }
  const start = text.includes("[팀 꾸리기 시작");
  const answered = /질문에 답했습니다\. 「[^」]*」 → ([^\n]+)/.exec(text);
  if (text.includes("[전문가 만들기 시작") || (answered && existsSync(stateFile()) && JSON.parse(readFileSync(stateFile(), "utf8")).expert)) return expertTurn(text, run, told, answered?.[1]?.trim() ?? null);
  if (!start && !answered) return null;
  const lines = [`크리에이터 안내: ${typeof told === "string" && told.includes("팀 꾸리기 도우미") ? "받음" : "없음"}`];
  let goal, decisions, trial = null;
  if (start) {
    goal = /^목표: (.+)$/m.exec(text)?.[1]?.trim() ?? null;
    const block = /### 결정\n([\s\S]*?)\n\n/.exec(text)?.[1] ?? "";
    decisions = [...block.matchAll(/^- (.+)$/gm)].map((match) => match[1].trim()).filter((line) => !line.startsWith("("));
    lines.push(`받은 자료: 프로젝트 노트 ${goal ? "있음" : "없음"}`);
    const perDay = Number(/시험: 하루 요청 (\d+)번/.exec(text)?.[1] ?? 0) || null;
    trial = { perDay, outside: text.includes("시험: 범위 밖 실행") };
    writeFileSync(stateFile(), JSON.stringify({ goal, decisions, trial }));
  } else {
    if (!existsSync(stateFile())) return "계획을 처음부터 다시 써야 합니다.\n";
    ({ goal, decisions, trial = null } = JSON.parse(readFileSync(stateFile(), "utf8")));
  }
  if (!goal) {
    // Only when the record does not say it: then (and only then) the goal is asked.
    lines.push("노트에 목표가 없습니다. 이 프로젝트의 목표는 무엇인가요?");
    return `${lines.join("\n")}\n`;
  }
  const dir = mkdtempSync(join(tmpdir(), "fake-creator-"));
  const file = join(dir, "제안.json");
  const draft = draftOf(goal, decisions, answered?.[1]?.trim(), trial);
  draft.steps = draft.steps.map((step, index) => ({ ...step, seq: index + 1 }));
  writeFileSync(file, JSON.stringify(draft));
  const result = await run(`workbench-bot propose --file ${quote(file)}`);
  const head = result.output.split("\n")[0];
  if (start) {
    lines.push("제가 파악한 프로젝트:", `- [기록에서 확인] 목표는 ${goal} (근거: 프로젝트 노트)`);
    for (const decision of decisions) lines.push(`- [기록에서 확인] 이미 정한 결정: ${decision} (근거: 프로젝트 노트)`);
    lines.push("- [해석] 결정한 것을 다시 찾는 일이 반복되는 것 같습니다.", "- [아직 모름] 첨부 PDF를 누가 확인할지는 아직 모릅니다.", "틀리거나 빠진 것을 한마디로 고쳐 주세요.", `질문: ${QUESTION.text} (권장: ${QUESTION.recommended})`);
  } else lines.push(`답을 반영했습니다: ${answered[1].trim()}`);
  lines.push(`계획: ${head}`);
  return `${lines.join("\n")}\n`;
}

// ── 0.5.7 C4, the expert creator (entrance A): "[전문가 만들기 시작 …]" with the description, the starter and the lists as
// material. It shows what it understood, writes an expert plan (kind new_expert) with one question that changes how the
// expert works, and writes it again with the person's answer. With FAKE_EXPERT_WATCH (a folder the rig made), the
// mission watches that folder and its purpose carries the stand-in expert's directives (fake-cases.mjs), so 「지금 한 번
// 살펴보기」 files one case and offers one memory candidate (scripts/screens-experts-check.ts).
const WEIGHT = { id: "weight", text: "당분간 새 연구 질문 찾기와 핵심 문헌 공부 중 어디에 무게를 둘까요?", recommended: "핵심 문헌 공부", choices: ["새 연구 질문 찾기", "핵심 문헌 공부", "반반"] };

function expertDraft(answer) {
  const watch = process.env.FAKE_EXPERT_WATCH || null;
  const directives = watch ? ` [[case-file --key k-mfq-2026 --title '새 K-MFQ 타당도 논문 2편' --summary '기존 노트의 측정 도구 비교와 다른 결과가 있습니다' --impact medium --source ${watch}/kim2026.md]] [[remember K-MFQ는 2019년 판을 기준으로 비교한다]]` : "";
  const focus = answer === "새 연구 질문 찾기" ? "새 연구 질문 후보를 먼저" : "먼저 읽을 핵심 문헌을 먼저";
  return {
    kind: "new_expert",
    title: "MFT 연구 전문가 만들기",
    why: "연구 견본에서 시작해, 설명에 맞게 고쳤습니다.",
    understanding: [
      { text: "MFT 관련 새 문헌을 꾸준히 따라가 주기를 바랍니다.", basis: "interpretation", evidence: [] },
      { text: "논문을 모아 두는 폴더의 실제 위치는 견본에 없어 지켜볼 폴더로 넣었습니다.", basis: "interpretation", evidence: [] },
    ],
    roles: [], steps: [],
    openQuestions: [answer ? { ...WEIGHT, answer } : WEIGHT],
    expert: {
      name: "MFT 연구 전문가", keeps: `새 MFT 문헌을 기존 노트와 비교해 ${focus} 알립니다.`, provider: "claude", skills: [], starter: "research",
      role: `# MFT 연구 전문가\n\n## 맡는 일\n- 새 MFT 문헌을 기존 노트와 비교합니다.\n- ${focus} 알립니다.\n\n## 말하는 방식\n- 짧고 쉬운 문장으로, 확인한 것과 짐작한 것을 나눠 씁니다.\n\n## 하지 않는 일\n- 메일 · 메시지를 보내거나 게시하지 않습니다.`,
      missions: [{
        purpose: `새로 나온 MFT 문헌을 기존 노트와 비교해 ${focus} 알린다.${directives}`,
        sources: watch ? [{ kind: "folder", path: watch }] : [], wakeOn: ["schedule", "asked"], precheck: "none",
        notifyWhen: { minImpact: "medium", note: "기존 노트와 다른 주장" }, autonomy: "read_only", projects: [],
        schedule: { when: { kind: "daily", time: "09:00" }, on: false },
      }],
    },
  };
}

async function expertTurn(text, run, told, answer) {
  writeFileSync(stateFile(), JSON.stringify({ expert: true }));
  const lines = [`크리에이터 안내: ${typeof told === "string" && told.includes("전문가 만들기 · 입구 A") ? "전문가 부분까지 받음" : "없음"}`];
  const dir = mkdtempSync(join(tmpdir(), "fake-creator-"));
  const file = join(dir, "제안.json");
  writeFileSync(file, JSON.stringify(expertDraft(answer)));
  const result = await run(`workbench-bot propose --file ${quote(file)}`);
  if (!answer) {
    lines.push("제가 이해한 것:", "- [해석] MFT 관련 새 문헌을 꾸준히 따라가 주기를 바랍니다.", "- [아직 모름] 논문 폴더의 위치", `질문: ${WEIGHT.text} (권장: ${WEIGHT.recommended})`);
  } else lines.push(`답을 반영했습니다: ${answer}`);
  lines.push(`계획: ${result.output.split("\n")[0]}`);
  return `${lines.join("\n")}\n`;
}
