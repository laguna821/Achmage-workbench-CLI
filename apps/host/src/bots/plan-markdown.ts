import { actorSpeaker } from "@workbench/contracts";
import { NOT_WRITTEN, NO_TEAM_LINE_PREFIX, NO_TOOL_LINE, PLAN_HEADING, PLAN_LADDER, PLAN_RUNG_LABEL, PLAN_USE_LABEL, PROVIDER_LABEL, STEP_NATURE_LABEL, hasPlanShape, isNoTeam, planLedger, type EvidenceRef, type GrantDraft, type OutsideEffect, type ProposalRevision, type ProposalStep, type SkillReadiness, type StepTool } from "@workbench/contracts";
import { resultFormLine } from "./result-plan.ts";

// 작전지도 (0.5.7 B1): a proposal revision as the Korean text a person reads before anything is made — what the
// creator understood (each sentence marked with its basis), the goal, when it is done, the roles in one table, the
// steps, the grant in plain words, readiness, and what is still to decide. No JSON and no ids a person cannot use.
//
// The structure is fixed so that unit B3 can put the same text into the project note's `## 작전지도` section and
// read it back: one `## 작전지도` heading, a hidden marker line naming the revision, then the `### …` sections of
// PLAN_SECTIONS in this order (an empty one says so in words; none is left out).

export const PLAN_SECTIONS = ["제가 이해한 것", "목표", "완료 기준", "역할", "단계", "허락 범위", "실행 준비 상태", "정할 것"] as const;
/**
 * 0.5.8 51d: the sections of a plan that carries the new shape (plan-shape.ts) — the 0.5.7 ones, with five more after
 * 목표. A revision without any new field renders exactly as before (PLAN_SECTIONS).
 */
export const PLAN_SECTIONS_SHAPED = ["제가 이해한 것", "목표", "목표(결과로)", "쓰임", "지금은 이렇게 한다 → 팀이 돌면 내가 하는 것", "없앤 것 · 합친 것", "고른 길", "완료 기준", "역할", "단계", "허락 범위", "실행 준비 상태", "정할 것"] as const;
/** The role table's columns after the role's name (plan § 2.3 step 5). */
export const ROLE_COLUMNS = ["맡길 책임", "읽을 자료", "쓸 방법", "남길 결과", "실행 시점", "사람이 판단할 부분", "다른 역할과의 연결"] as const;
export const BASIS_MARK = { record: "기록에서 확인", interpretation: "해석", unknown: "아직 모름" } as const;
export const SKILL_STATE_WORD: Record<SkillReadiness["state"], string> = { ready: "준비됨", visible: "보이지만 아직 준비 안 됨", registered: "등록만 됨", missing: "찾지 못함" };
const STEP_KIND_WORD = { work: "작업", review: "검토", verify: "확인" } as const;
const EFFECT_WORD: Record<OutsideEffect, string> = { send_message: "메시지 보내기", send_email: "메일 보내기", publish: "게시하기", delete_outside: "프로젝트 밖의 파일 지우기", purchase: "구매하기" };

/** What the plan names things by: the conversation's, the document's and the project's names (null: not found). */
export type PlanNames = {
  session?: (id: string) => string | null;
  document?: (artifactId: string) => string | null;
  work?: (id: string) => string | null;
  /** 0.5.7 D2: an expert's name (a role that borrows one says so in the role table). */
  expert?: (id: string) => string | null;
  /** The revision's number (1 for the first); shown as "판 N". */
  number?: number;
  /** For the hidden marker line B3 reads back. */
  proposalId?: string;
};

/** A table cell or a list line: one line, `|` kept as text. */
const cell = (text: string) => (text.trim() ? text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim() : "—");
const line = (text: string) => text.replace(/\s+/g, " ").trim();

function evidenceWords(ref: EvidenceRef, names: PlanNames): string {
  switch (ref.kind) {
    case "item": { const name = names.session?.(ref.sessionId); return name ? `대화 「${line(name)}」` : "이 프로젝트의 대화 기록"; }
    case "document": { const name = names.document?.(ref.artifactId); return `${name ? `문서 「${line(name)}」` : "문서"}${ref.revision ? ` ${ref.revision}판` : ""}`; }
    case "file": return `파일 ${line(ref.path.split(/[\\/]/).pop() ?? ref.path)}`;
    case "url": return `웹 ${line(ref.url)}`;
    case "external": return `${line(ref.system)} ${line(ref.ref)}`;
  }
}

function skillWords(skill: SkillReadiness): string {
  return `${skill.name} (${SKILL_STATE_WORD[skill.state]}${skill.note ? `: ${line(skill.note)}` : ""})`;
}

export function grantLines(grant: GrantDraft): string[] {
  const out: string[] = [];
  out.push(`- 파일 쓰기: ${grant.files.write === "project" ? "이 프로젝트 폴더 안에서만" : grant.files.write.length ? `이 폴더만: ${grant.files.write.map(line).join(", ")}` : "하지 않음"}`);
  out.push(`- 파일 읽기: ${grant.files.read === "project" ? "이 프로젝트 폴더 안에서만" : "어디서나 읽기"}`);
  out.push(`- 묻지 않고 실행할 명령: ${grant.commands.allow.length ? grant.commands.allow.map((entry) => `\`${line(entry).replace(/`/g, "'")}\`${entry.startsWith("re:") ? "" : "로 시작하는 명령"}`).join(", ") : "없음(명령은 매번 물어봄)"}`);
  out.push(`- 인터넷: ${grant.network.fetch === "none" ? "쓰지 않음" : grant.network.fetch === "read" ? "읽기만" : `이 주소만 읽기: ${grant.network.fetch.map(line).join(", ")}`}`);
  out.push(`- 쓸 도구: ${grant.tools.length ? grant.tools.map(toolWords).join(", ") : "없음"}`);
  const asked = (Object.keys(EFFECT_WORD) as OutsideEffect[]).filter((effect) => grant.effects[effect] === "ask");
  const denied = (Object.keys(EFFECT_WORD) as OutsideEffect[]).filter((effect) => grant.effects[effect] !== "ask");
  out.push(`- 바깥으로 보내는 일: ${denied.length ? `하지 않음 — ${denied.map((effect) => EFFECT_WORD[effect]).join(", ")}` : ""}${denied.length && asked.length ? "; " : ""}${asked.length ? `팀원은 초안만 올리고, 보내는 것은 사람 — ${asked.map((effect) => EFFECT_WORD[effect]).join(", ")}` : ""}`); // 0.5.8 53b (C4)
  out.push(`- 엔진: ${grant.engines.length ? grant.engines.map((engine) => PROVIDER_LABEL[engine] ?? engine).join(", ") : "정하지 않음"}`);
  const { maxConcurrent, maxRunsPerDay, maxSteps, expiresAt } = grant.budget;
  out.push(`- 한도: 한 번에 ${maxConcurrent}개, 팀원에게 보내는 요청 하루 ${maxRunsPerDay}번, 단계 ${maxSteps}개까지, ${expiresAt ? `${day(expiresAt)}까지` : "끝나는 날 없음"}`);
  return out;
}

function toolWords(tool: string): string {
  if (tool === "workbench-peers") return "같은 프로젝트의 다른 대화 읽기";
  if (tool.startsWith("credential:")) return `비밀 보관함 항목 「${line(tool.slice(11))}」`;
  if (tool.startsWith("browser:")) return `웹 브라우저(${line(tool.slice(8))})`;
  if (tool.startsWith("mcp:")) return `MCP 도구 ${line(tool.slice(4))}`;
  return line(tool);
}

const pad = (value: number) => String(value).padStart(2, "0");
const day = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; };

/** The marker line under the heading: not shown in Obsidian's reading view; B3 reads which revision a note holds. */
export const planMarker = (proposalId: string, number: number, hash: string) => `<!-- workbench:plan proposal=${proposalId} revision=${number} hash=${hash} -->`;
export const PLAN_MARKER = /^<!-- workbench:plan proposal=([A-Za-z0-9-]+) revision=(\d+) hash=([a-f0-9]{64}) -->$/m;

/** The plan of one revision as Markdown (작전지도). */
export function planMarkdown(revision: ProposalRevision, names: PlanNames = {}): string {
  const out: string[] = [`## ${PLAN_HEADING}`];
  if (names.proposalId) out.push(planMarker(names.proposalId, names.number ?? 1, revision.hash));
  out.push("");
  const target = revision.targetWorkId ? names.work?.(revision.targetWorkId) : null;
  out.push(`**${cell(revision.title)}**${names.number ? ` · 판 ${names.number}` : ""}${target ? ` · 프로젝트 「${line(target)}」` : ""}`);
  if (revision.why.trim()) out.push("", line(revision.why));

  if (revision.understanding.length) {
    const source = revision.by?.kind === "relay" ? names.session?.(revision.by.fromSessionId) : null;
    out.push("", `이 판을 기록한 주체 · ${revision.by ? line(actorSpeaker(revision.by, source)) : "아직 모름"}`);
  }
  out.push("", `### ${PLAN_SECTIONS[0]}`);
  if (!revision.understanding.length) out.push("- 아직 적은 것이 없습니다.");
  for (const sentence of revision.understanding) {
    const basis = sentence.evidence.length ? ` (근거: ${sentence.evidence.map((ref) => evidenceWords(ref, names)).join(", ")})` : "";
    out.push(`- [${BASIS_MARK[sentence.basis]}] ${line(sentence.text)}${basis}`);
  }

  out.push("", `### ${PLAN_SECTIONS[1]}`, revision.goal.trim() ? line(revision.goal) : "아직 정하지 않았습니다.");
  const shaped = hasPlanShape(revision);
  const noTeam = shaped && isNoTeam(revision);
  if (shaped) out.push(...shapeSections(revision));

  out.push("", `### ${PLAN_SECTIONS[2]}`);
  if (!revision.doneCriteria.length) out.push("- 아직 정하지 않았습니다.");
  revision.doneCriteria.forEach((criterion, index) => {
    // 0.5.8 53c (C2): what to open to know it, when the plan names a file (absent: as 0.5.7).
    const open = revision.criteriaOpen?.find((entry) => entry.n === index + 1)?.open;
    out.push(`- [ ] ${line(criterion)}${open ? ` — 열어 볼 것: \`${line(open).replace(/`/g, "'")}\`` : ""}`);
  });

  out.push("", `### ${PLAN_SECTIONS[3]}`);
  if (!revision.roles.length) out.push(noTeam ? "팀 없이 끝나는 답이라 역할이 없습니다." : "아직 정한 역할이 없습니다.");
  else {
    out.push(`| 역할 | ${ROLE_COLUMNS.join(" | ")} |`, `|${" --- |".repeat(ROLE_COLUMNS.length + 1)}`);
    for (const role of revision.roles) {
      // 0.5.8 53c (A2): why these skills, one line, when written.
      const method = [`${PROVIDER_LABEL[role.provider] ?? role.provider}`, ...role.skills.map(skillWords)].join(" · ") + (role.skillWhy ? ` (고른 까닭: ${line(role.skillWhy)})` : "");
      const lent = role.expertId ? names.expert?.(role.expertId) ?? null : null;
      const who = role.expertId ? `${role.name} (전문가 「${lent ?? "찾지 못함"}」)` : role.name;
      out.push(`| ${cell(who)} | ${[role.duty, role.reads, method, role.leaves, role.when, role.humanDecides, role.linksTo].map(cell).join(" | ")} |`);
    }
  }

  if (revision.startReview) {
    out.push("", `팀 기본 권한 · ${revision.startReview.localAccess ? "내 PC 팀 풀오토" : "작전지도 범위"}`);
    if (revision.startReview.instructions) out.push(`팀 공통 지시 · ${line(revision.startReview.instructions)}`);
    for (const role of revision.roles) {
      const settings = role.startSettings;
      if (!settings) continue;
      out.push(`- ${cell(role.name)} · ${PROVIDER_LABEL[role.provider]} / ${line(settings.model ?? "기본 모델")} / ${line(settings.effort ?? "기본 강도")} · ${settings.access === "plan" ? "작전지도 범위" : "팀 권한 상속"} · 프로젝트 웹 탭 ${settings.browser ? "사용" : "끔"}`);
      if (settings.writePaths !== null) out.push(`  - 파일 편집 자동 허용 경로 · ${settings.writePaths.map(line).join(", ") || "없음"}`);
      if (settings.projectReadsOnly) out.push("  - 파일 읽기 자동 허용 · 프로젝트 안");
      if (settings.excludedMcp?.length) out.push(`  - 자동 허용에서 뺀 MCP 도구 · ${settings.excludedMcp.map(line).join(", ")}`);
      if (settings.instructions) out.push(`  - 개별 지시 · ${line(settings.instructions)}`);
    }
  }
  out.push("", `### ${PLAN_SECTIONS[4]}`);
  if (!revision.steps.length) out.push(noTeam ? "팀 없이 끝나는 답이라 단계가 없습니다." : "아직 정한 단계가 없습니다.");
  revision.steps.forEach((step, index) => {
    out.push(`${index + 1}. **${cell(step.role)}** · ${STEP_KIND_WORD[step.kind]} — ${line(step.instruction)}${step.handsOver.length ? ` → 넘기는 것: ${step.handsOver.map(line).join(", ")}` : ""}`);
    // 0.5.8 51d: each step's nature (and a rule step's tool) and why it is there.
    if (shaped) out.push(`   - 성격: ${step.nature ? STEP_NATURE_LABEL[step.nature] : NOT_WRITTEN}${step.nature === "rule" ? ` · 도구: ${step.tool ? toolWordsOf(step.tool) : NOT_WRITTEN}` : ""}`, `   - 왜 있는가: ${step.why ? line(step.why) : NOT_WRITTEN}`);
    // 0.5.8 53c (E5): the receiver's form, and whether Workbench makes it (only when the step names one).
    const form = resultFormLine(step, revision.steps);
    if (form) out.push(`   - ${form}`);
    // 0.5.8 54a (C3): a review / verify step given the 반대 심문 stance (only when the plan says so).
    if (step.stance === "cross_examine") out.push("   - 검토의 눈: 반대 심문 — 맞장구 대신 반례와 빠진 근거를 찾고, 무엇이 있으면 생각을 바꿀지 말합니다.");
  });

  out.push("", `### ${PLAN_SECTIONS[5]}`, ...grantLines(revision.grant));

  out.push("", `### ${PLAN_SECTIONS[6]}`);
  const failed = revision.readiness.filter((item) => !item.ok);
  if (!revision.readiness.length) out.push("- 아직 점검하지 않았습니다.");
  else if (!failed.length && !revision.readiness.some((item) => item.ask)) out.push("- 모두 됨");
  for (const item of revision.readiness) {
    // 0.5.8 51d: a question for the person is neither 됨 nor 안 됨.
    if (item.ask) out.push(`- 물어볼 것: ${line(item.ask)}${item.detail ? ` (${line(item.detail)})` : ""}`);
    // Capacity fluctuates between checks. The approval depends on whether a slot is available.
    else if (item.ok) out.push(`- 됨: ${line(item.label)}${item.id !== "room" && item.detail ? ` (${line(item.detail)})` : ""}`);
    else out.push(`- 안 됨: ${line(item.label)}${item.detail ? ` — ${line(item.detail)}` : ""}${item.fix ? ` → 고치는 길: ${line(item.fix)}` : ""}`);
  }

  out.push("", `### ${PLAN_SECTIONS[7]}`);
  if (!revision.openQuestions.length) out.push("- 정할 것이 없습니다.");
  for (const question of revision.openQuestions) {
    // 0.5.8 51d: an answer the gateway filled from what was already answered says so; an open question whose words
    // changed shows the earlier answer beside it (one press to confirm).
    if (question.answer) out.push(`- (답함) ${line(question.text)} → ${line(question.answer)}${question.answeredBy === "person" ? "" : question.answeredBy === "record" ? " (기록에서 확인: 앞에서 답하신 것)" : " (대화에서 받은 답)"}`);
    else out.push(`- ${line(question.text)}${question.recommended ? ` 권장: ${line(question.recommended)}.` : ""}${question.choices?.length ? ` 고를 것: ${question.choices.map(line).join(" / ")}` : ""}${question.earlierAnswer ? ` 전에 이렇게 답하셨습니다: ${line(question.earlierAnswer)}` : ""}`);
  }
  return `${out.join("\n")}\n`;
}

/** 0.5.8 51d: the five sections of the new shape, after 목표. Plain words; "아직 안 적음" for what is missing. */
function shapeSections(revision: ProposalRevision): string[] {
  const out: string[] = [];
  const noTeam = isNoTeam(revision);
  out.push("", `### ${PLAN_SECTIONS_SHAPED[2]}`, revision.goalAsResult ? line(revision.goalAsResult) : NOT_WRITTEN);
  out.push("", `### ${PLAN_SECTIONS_SHAPED[3]}`, revision.use ? PLAN_USE_LABEL[revision.use] : NOT_WRITTEN);

  out.push("", `### ${PLAN_SECTIONS_SHAPED[4]}`);
  const ledger = planLedger(revision);
  const today = ledger.today === undefined ? null : ledger.today === null ? "지금 내가 하는 것: 모름" : `지금 내가 하는 것 ${ledger.today}가지`;
  if (!today && !noTeam && !revision.steps.length) out.push(NOT_WRITTEN);
  else {
    const after = noTeam ? "팀 없이 끝나는 답이라 팀이 돌지 않습니다" : `팀이 돌면 내가 하는 것 ${ledger.withTeam}가지`;
    out.push(`${today ?? `지금 내가 하는 것: ${NOT_WRITTEN}`} → ${after}`);
    if (Array.isArray(revision.today) && revision.today.length) out.push(`- 지금: ${revision.today.map(line).join(" / ")}`);
    const judged = revision.steps.map((step, index) => ({ step, index })).filter(({ step }) => step.nature === "judgement");
    if (!noTeam && judged.length) out.push(`- 팀이 돌면 내가 하는 것: ${judged.map(({ step, index }) => `${index + 1}번 단계 — ${line(step.instruction)}`).join(" / ")}`);
    if (!noTeam && ledger.unmarked) out.push(`- 성격을 아직 안 적은 단계 ${ledger.unmarked}개는 세지 않았습니다.`);
  }

  out.push("", `### ${PLAN_SECTIONS_SHAPED[5]}`);
  if (!revision.removed) out.push(NOT_WRITTEN);
  else if (!revision.removed.length) out.push("- 없앤 것도 합친 것도 없습니다.");
  for (const entry of revision.removed ?? []) {
    out.push(entry.how === "removed"
      ? `- 없앰: ${line(entry.what)} — 왜: ${line(entry.why)}`
      : `- 합침: ${line(entry.what)} → ${line(entry.into ?? "")} — 왜: ${line(entry.why)}`);
  }

  out.push("", `### ${PLAN_SECTIONS_SHAPED[6]}`);
  const way = revision.way;
  if (!way) out.push(NOT_WRITTEN);
  else {
    out.push(`싼 것부터: ${PLAN_LADDER.map((rung) => (rung === way.rung ? `**${PLAN_RUNG_LABEL[rung]}**` : PLAN_RUNG_LABEL[rung])).join(" → ")}`);
    out.push(`- 고른 까닭: ${line(way.why)}`);
    if (way.notCheaper) out.push(`- 더 싼 답으로 안 되는 까닭: ${line(way.notCheaper)}`);
    if (noTeam) out.push("**팀이 필요 없습니다.** 받으면 프로젝트 노트에 이 한 줄이 남고, 팀은 만들어지지 않습니다:", `${NO_TEAM_LINE_PREFIX}${line(way.instead ?? "")}`);
  }
  return out;
}

/** A rule step's tool in words. */
export function toolWordsOf(tool: StepTool): string {
  switch (tool.kind) {
    case "none": return NO_TOOL_LINE;
    case "converter": return `번들 변환기 ${line(tool.name)}`;
    case "command": return `허락 범위 안의 명령 \`${line(tool.line).replace(/`/g, "'")}\``;
  }
}

/** The steps a person judges in a plan (nature `judgement`), for lines elsewhere. */
export const judgementSteps = (steps: ProposalStep[]) => steps.filter((step) => step.nature === "judgement");

/** The `###` sections of a plan in order (tests, and unit B3 reading a note's plan back). */
export function planSections(markdown: string): { heading: string; body: string }[] {
  const sections: { heading: string; body: string }[] = [];
  for (const raw of markdown.split("\n")) {
    const heading = /^### (.+)$/.exec(raw);
    if (heading) sections.push({ heading: heading[1]!.trim(), body: "" });
    else if (/^## /.test(raw) && sections.length) break;
    else if (sections.length) sections[sections.length - 1]!.body += `${raw}\n`;
  }
  return sections.map((section) => ({ ...section, body: section.body.trim() }));
}
