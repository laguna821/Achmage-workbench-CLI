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
import { ledgerCreatorTurn } from "./fake-ledger.mjs";
import { resultCreatorTurn } from "./fake-result.mjs";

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
    // scripts/outward-check.ts only (0.5.8 53b): a note line 「시험: 바깥으로 보내기」 is one step — a mail to the vendor,
    // drafted by the member and sent by the person — under a grant that says "ask" for every outside effect.
    steps: trial?.outward ? [{ seq: 1, role: "자료 점검", kind: "work", instruction: "보낼 글: M2PI에 HNMR 견적 요청 메일", handsOver: [] }] : [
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
    ...(trial?.outward ? { doneCriteria: ["사람이 업체에 견적 요청을 보냈다"], grant: {
      files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: ["workbench-peers"],
      effects: { send_message: "ask", send_email: "ask", publish: "ask", delete_outside: "ask", purchase: "ask" },
      engines: ["claude", "codex"], budget: { maxConcurrent: 1, maxRunsPerDay: 20, maxSteps: 20, expiresAt: null },
    } } : {}),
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
  // 0.5.8 51e (scripts/ledger-check.ts only): the HC-16 job, a project whose note says 「시험: 장부」.
  const turnLedger = await ledgerCreatorTurn(text, run, told);
  if (turnLedger !== null) return turnLedger;
  // 0.5.8 53c (scripts/result-check.ts only): a project whose note says 「시험: 결과」.
  const turnResult = await resultCreatorTurn(text, run);
  if (turnResult !== null) return turnResult;
  // 0.5.8 51d (scripts/creator-check.ts only): a project whose note says 「시험: 0.5.8」, and the creator called back.
  const turn058 = await creator058Turn(text, run, told);
  if (turn058 !== null) return turn058;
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
    trial = { perDay, outside: text.includes("시험: 범위 밖 실행"), outward: text.includes("시험: 바깥으로 보내기") };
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

// ── 0.5.8 51d, the creator that asks what to remove first (scripts/creator-check.ts) ─────────────────────────────────
// Only for material whose note says 「시험: 0.5.8」 (a team plan) or 「시험: 0.5.8 도구」 (a no-team answer), for the
// answers in such a conversation, and for "[다시 불려 옴 · 입구: …]". Played by the rules of the 0.5.8 instructions: it
// lifts the goal to a result first, shows what it removes, asks 「지금은 이 일을 어떻게 하시나요?」 only when the material
// does not already carry the answer, and gives every step its nature and why. With 「시험: 다시 묻기」 among the handed-in
// lines it first tries a plan that asks that question again (the gateway fills it with the recorded answer), then writes it without.
const TODAY_Q = "지금은 이 일을 어떻게 하시나요?";
const RESULT_GOAL = "학과 교수들이 이번 주에 정할 두 가지를 미리 알고, 회의에서 그 둘을 정한다";

function plan058(today) {
  return {
    title: "학과 회의 결정 메모 팀",
    why: "보고서 발표 대신 정할 것만 남깁니다.",
    understanding: [
      { text: `결과로 적은 목표: ${RESULT_GOAL}`, basis: "interpretation", evidence: [] },
      { text: "노트의 목표는 보고서를 발표하는 일(활동)로 적혀 있습니다.", basis: "record", evidence: [{ kind: "external", system: "프로젝트 노트", ref: "목표" }] },
    ],
    goal: "매주 학과 회의 보고서를 발표한다.",
    goalAsResult: RESULT_GOAL,
    use: "repeated",
    ...(today ? { today } : {}),
    removed: [
      { what: "보고서를 슬라이드로 옮기기", how: "removed", why: "회의에서 정할 것만 메모 한 장으로 보면 됩니다" },
      { what: "회의 자료 모으기", how: "merged", into: "정리", why: "정리 역할이 노트와 메일을 함께 읽습니다" },
    ],
    way: { rung: "team", why: "매주 되풀이되고 메모와 회신 기다리기가 이어집니다", notCheaper: "도구 하나로는 무엇을 정할지 고를 수 없고, 이 일을 맡은 전문가가 없습니다" },
    doneCriteria: ["정할 것 두 가지가 메모에 적혀 있다"],
    roles: [{ name: "정리", provider: "claude", duty: "이번 주 정할 것을 메모 한 장으로 씁니다", reads: "프로젝트 노트, 회의 자료", skills: [], leaves: "결정 메모", when: "매주 월요일", humanDecides: "메모에 올릴 두 가지", linksTo: "없음" }],
    steps: [
      { seq: 1, role: "정리", kind: "work", instruction: "이번 주 정할 것을 결정 메모 초안 한 장으로 묶습니다", handsOver: ["결정 메모 초안"], nature: "criteria", why: "회의에서 정할 것이 빠지지 않게 하려고" },
      { seq: 2, role: "정리", kind: "work", instruction: "학과장의 회신을 기다립니다", handsOver: [], nature: "judgement", why: "정할 것 두 가지를 사람이 고르지 않고 회의에 가지 않게 하려고" },
    ],
    openQuestions: today ? [{ id: "today", text: TODAY_Q, recommended: "모름", answer: today.join(" / ") }] : [{ id: "today", text: TODAY_Q, recommended: "모름" }],
  };
}

function toolPlan() {
  return {
    title: "강의계획서 변환",
    why: "꼴 바꾸기는 규칙으로 갈리는 일입니다.",
    understanding: [{ text: "학과는 HWPX 파일을 받습니다.", basis: "record", evidence: [{ kind: "external", system: "프로젝트 노트", ref: "목표" }] }],
    goal: "강의계획서를 HWPX로 학과에 낸다.",
    goalAsResult: "학과 사무실이 이번 학기 강의계획서를 HWPX 파일로 받는다",
    use: "once",
    today: ["Markdown으로 쓴다", "한글에 붙여 넣는다", "표를 손으로 고친다"],
    removed: [{ what: "한글에 붙여 넣고 표를 손으로 고치기", how: "removed", why: "변환기가 표까지 한 번에 바꿉니다" }],
    way: { rung: "tool", why: "Markdown → HWPX 변환은 규칙으로 갈리는 일입니다", notCheaper: "학과가 HWPX를 요구해 꼴 바꾸기를 없앨 수는 없습니다", instead: "강의계획서.md를 번들 변환기 md-to-hwpx로 한 번에 HWPX로 바꿉니다" },
    doneCriteria: [], roles: [], steps: [], openQuestions: [],
  };
}

async function propose058(run, draft) {
  const dir = mkdtempSync(join(tmpdir(), "fake-creator-"));
  const file = join(dir, "제안.json");
  writeFileSync(file, JSON.stringify(draft));
  return run(`workbench-bot propose --file ${quote(file)}`);
}

async function creator058Turn(text, run, told) {
  const told058 = typeof told === "string" && told.includes("[없앨 것부터 · 크리에이터 안내 더하기");
  const back = /\[다시 불려 옴 · 입구: ([^\]]+)\]/.exec(text);
  const answered = /질문에 답했습니다\. 「[^」]*」 → ([^\n]+)/.exec(text);
  const state = existsSync(stateFile()) ? JSON.parse(readFileSync(stateFile(), "utf8")) : null;
  const lines = [`0.5.8 안내: ${told058 ? "받음" : "없음"}`];
  if (back) {
    const label = back[1].trim();
    const part = typeof told === "string" ? /\[다시 불려 옴 · ([^·\]]+) ·/.exec(told)?.[1]?.trim() ?? "없음" : "없음";
    lines.push(`다시 불려 옴: ${label}`, `다시 불려 옴 안내: ${part}`);
    lines.push(`앞에서 이미 답한 것: ${text.includes("## 앞에서 이미 답한 것") ? "있음" : "없음"}`);
    const has = (heading) => text.includes(heading);
    lines.push(`받은 자료: ${[["승인된 계획", "## 승인된 계획(작전지도)\n## 작전지도"], ["지금까지의 실행", "## 지금까지의 실행"], ["막힌 단계", "## 막힌 단계"], ["넘겨받은 기록", "## 이번 실행에서 넘겨받은 기록"], ["바뀐 것", "## 바뀐 것"]].filter(([, heading]) => has(heading)).map(([name]) => name).join(", ") || "없음"}`);
    const handed = /## (?:이번 실행에서 넘겨받은 기록|바뀐 것)\n- ([^\n]+)/.exec(text)?.[1];
    if (handed) lines.push(`첫 줄: ${handed}`);
    const failed = [...text.matchAll(/^- 실패 \d+: (.+)$/gm)].map((match) => match[1]);
    if (failed.length) lines.push(`실패 ${failed.length}번: ${failed.join(" | ")}`, `이 단계의 목표를 결과로: 학과장이 정할 두 가지를 받는다 — 네 번째 같은 시도 대신 회신 없이 메모를 바로 보냅니다`);
    const knownToday = /- 「지금은 이 일을 어떻게 하시나요\?」 → ([^\n]+)/.exec(text)?.[1] ?? null;
    if (label === "도구가 바뀐 뒤 다시 보기" || label === "남은 계획 고치기") {
      if (text.includes("시험: 다시 묻기")) {
        const tried = await propose058(run, { ...plan058(null), title: "다시 묻는 계획" });
        lines.push(`다시 물으려 한 계획: ${tried.code === 0 ? `받음 — ${/이미 답한 질문 \d+개[^\n]*/.exec(tried.output)?.[0] ?? "채운 것 없음"}` : `받지 않음(${tried.output.split("\n")[0].slice(0, 120)})`}`);
      }
      const today = knownToday ? knownToday.split(" / ").map((step) => step.trim()) : null;
      const draft = plan058(today);
      if (label === "남은 계획 고치기") draft.steps[1] = { ...draft.steps[1], instruction: "학과장의 회신을 기다립니다 · 사흘 안에 오지 않으면 메모를 그대로 보냅니다" };
      // 0.5.8 55a (scripts/amend-check.ts): a note saying 「시험: 넓히기」 gets an amended plan whose grant allows one command
      // more than the default grant — the widening the approval card shows apart.
      if (label === "남은 계획 고치기" && text.includes("시험: 넓히기")) draft.grant = { files: { write: "project", read: "project" }, commands: { allow: ["pandoc --version"] }, network: { fetch: "none" }, tools: ["workbench-peers"], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 10, maxSteps: 2, expiresAt: null } };
      const result = await propose058(run, draft);
      lines.push(`계획: ${result.output.split("\n")[0]}`);
    }
    return `${lines.join("\n")}\n`;
  }
  const start = text.includes("[팀 꾸리기 시작") && /시험: 0\.5\.8/.test(text);
  if (!start && !(answered && state?.mode === "058")) return null;
  if (start) {
    const tool = text.includes("시험: 0.5.8 도구");
    writeFileSync(stateFile(), JSON.stringify({ mode: "058", tool }));
    lines.push(`목표를 이렇게 적어도 될까요? → ${tool ? toolPlan().goalAsResult : RESULT_GOAL}`);
    if (tool) {
      const result = await propose058(run, toolPlan());
      lines.push("팀이 필요 없습니다. 변환기 하나로 끝납니다.", `계획: ${result.output.split("\n")[0]}`);
      return `${lines.join("\n")}\n`;
    }
    const knownToday = /- 「지금은 이 일을 어떻게 하시나요\?」 → ([^\n]+)/.exec(text)?.[1] ?? null;
    const result = await propose058(run, plan058(knownToday ? knownToday.split(" / ") : null));
    lines.push("없앨 것: 보고서를 슬라이드로 옮기기", knownToday ? "지금의 방법은 앞에서 들었습니다." : `질문: ${TODAY_Q} (권장: 모름)`, `계획: ${result.output.split("\n")[0]}`);
    return `${lines.join("\n")}\n`;
  }
  // The person's answer: the plan again with it; no new question (HC-17).
  const today = answered[1].trim().split(" / ").map((step) => step.trim());
  const result = await propose058(run, plan058(today));
  lines.push(`답을 반영했습니다: ${today.length}가지`, `계획: ${result.output.split("\n")[0]}`);
  return `${lines.join("\n")}\n`;
}
