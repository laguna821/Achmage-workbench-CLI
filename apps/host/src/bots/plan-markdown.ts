import { PLAN_HEADING, PROVIDER_LABEL, type EvidenceRef, type GrantDraft, type OutsideEffect, type ProposalRevision, type SkillReadiness } from "@workbench/contracts";

// 작전지도 (0.5.7 B1): a proposal revision as the Korean text a person reads before anything is made — what the
// creator understood (each sentence marked with its basis), the goal, when it is done, the roles in one table, the
// steps, the grant in plain words, readiness, and what is still to decide. No JSON and no ids a person cannot use.
//
// The structure is fixed so that unit B3 can put the same text into the project note's `## 작전지도` section and
// read it back: one `## 작전지도` heading, a hidden marker line naming the revision, then the `### …` sections of
// PLAN_SECTIONS in this order (an empty one says so in words; none is left out).

export const PLAN_SECTIONS = ["제가 이해한 것", "목표", "완료 기준", "역할", "단계", "허락 범위", "실행 준비 상태", "정할 것"] as const;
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
  out.push(`- 바깥으로 보내는 일: ${denied.length ? `하지 않음 — ${denied.map((effect) => EFFECT_WORD[effect]).join(", ")}` : ""}${denied.length && asked.length ? "; " : ""}${asked.length ? `할 때마다 물어봄 — ${asked.map((effect) => EFFECT_WORD[effect]).join(", ")}` : ""}`);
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

  out.push("", `### ${PLAN_SECTIONS[0]}`);
  if (!revision.understanding.length) out.push("- 아직 적은 것이 없습니다.");
  for (const sentence of revision.understanding) {
    const basis = sentence.evidence.length ? ` (근거: ${sentence.evidence.map((ref) => evidenceWords(ref, names)).join(", ")})` : "";
    out.push(`- [${BASIS_MARK[sentence.basis]}] ${line(sentence.text)}${basis}`);
  }

  out.push("", `### ${PLAN_SECTIONS[1]}`, revision.goal.trim() ? line(revision.goal) : "아직 정하지 않았습니다.");

  out.push("", `### ${PLAN_SECTIONS[2]}`);
  if (!revision.doneCriteria.length) out.push("- 아직 정하지 않았습니다.");
  for (const criterion of revision.doneCriteria) out.push(`- [ ] ${line(criterion)}`);

  out.push("", `### ${PLAN_SECTIONS[3]}`);
  if (!revision.roles.length) out.push("아직 정한 역할이 없습니다.");
  else {
    out.push(`| 역할 | ${ROLE_COLUMNS.join(" | ")} |`, `|${" --- |".repeat(ROLE_COLUMNS.length + 1)}`);
    for (const role of revision.roles) {
      const method = [`${PROVIDER_LABEL[role.provider] ?? role.provider}`, ...role.skills.map(skillWords)].join(" · ");
      const lent = role.expertId ? names.expert?.(role.expertId) ?? null : null;
      const who = role.expertId ? `${role.name} (전문가 「${lent ?? "찾지 못함"}」)` : role.name;
      out.push(`| ${cell(who)} | ${[role.duty, role.reads, method, role.leaves, role.when, role.humanDecides, role.linksTo].map(cell).join(" | ")} |`);
    }
  }

  out.push("", `### ${PLAN_SECTIONS[4]}`);
  if (!revision.steps.length) out.push("아직 정한 단계가 없습니다.");
  revision.steps.forEach((step, index) => {
    out.push(`${index + 1}. **${cell(step.role)}** · ${STEP_KIND_WORD[step.kind]} — ${line(step.instruction)}${step.handsOver.length ? ` → 넘기는 것: ${step.handsOver.map(line).join(", ")}` : ""}`);
  });

  out.push("", `### ${PLAN_SECTIONS[5]}`, ...grantLines(revision.grant));

  out.push("", `### ${PLAN_SECTIONS[6]}`);
  const failed = revision.readiness.filter((item) => !item.ok);
  if (!revision.readiness.length) out.push("- 아직 점검하지 않았습니다.");
  else if (!failed.length) out.push("- 모두 됨");
  for (const item of revision.readiness) {
    if (item.ok) out.push(`- 됨: ${line(item.label)}${item.detail ? ` (${line(item.detail)})` : ""}`);
    else out.push(`- 안 됨: ${line(item.label)}${item.detail ? ` — ${line(item.detail)}` : ""}${item.fix ? ` → 고치는 길: ${line(item.fix)}` : ""}`);
  }

  out.push("", `### ${PLAN_SECTIONS[7]}`);
  if (!revision.openQuestions.length) out.push("- 정할 것이 없습니다.");
  for (const question of revision.openQuestions) {
    if (question.answer) out.push(`- (답함) ${line(question.text)} → ${line(question.answer)}${question.answeredBy === "person" ? "" : " (대화에서 받은 답)"}`);
    else out.push(`- ${line(question.text)}${question.recommended ? ` 권장: ${line(question.recommended)}.` : ""}${question.choices?.length ? ` 고를 것: ${question.choices.map(line).join(" / ")}` : ""}`);
  }
  return `${out.join("\n")}\n`;
}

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
