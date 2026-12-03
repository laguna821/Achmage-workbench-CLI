import {
  BUNDLE_EXPERT_ROLE, BUNDLE_ROLE_DIR, EXPERT_STARTER_LABEL, NEVER_IN_BUNDLE, PLAN_RUNG_LABEL, PLAN_USE_LABEL, PROVIDER_LABEL, RESULT_CONVERTERS, RESULT_FORM_LABEL, STEP_NATURE_LABEL,
  TALK_FREQUENCY_LABEL, TABLE_STANCE_LABEL, type BundleExpert, type BundleRole, type BundleTeam, type ProposalRole,
} from "@workbench/contracts";
import { memberInstructions } from "./provision-service.ts";

// The Markdown of a 건네기 bundle, format version 1 (0.5.8 unit 55b, E2; rule 13: a person reads it without Workbench).
// The SAME functions render the file at export and check it at import: a bundle whose Markdown is not exactly what its
// data renders to is refused (what a person reads outside Workbench is what comes in). Changing a line here changes the
// format: it needs a new BUNDLE_VERSION, and version 1 must keep rendering as it does (pinned by bundle.test.ts).

const KIND_WORD = { work: "일", review: "검토", verify: "확인" } as const;

/** The file of a team's n-th role note (1-based, two digits): names never come from the bundle's text. */
export const roleNotePath = (index: number) => `${BUNDLE_ROLE_DIR}/${String(index + 1).padStart(2, "0")}.md`;

/** A role as the provisioning reads it (so the role note shown is the instruction the engine will get, word for word). */
export const asProposalRole = (role: BundleRole): ProposalRole => ({
  name: role.name, provider: role.provider, duty: role.duty, reads: role.reads, leaves: role.leaves, when: role.when, humanDecides: role.humanDecides, linksTo: role.linksTo,
  skills: role.skills.map((name) => ({ name, state: "missing" as const, note: null })), ...(role.skillWhy ? { skillWhy: role.skillWhy } : {}),
});

/** The instruction a member of this role gets (provision-service.ts `memberInstructions`): the role note's body. */
export const roleInstruction = (role: BundleRole, title: string) => memberInstructions(asProposalRole(role), title);

export function renderRoleNote(role: BundleRole, title: string): string {
  return [`# 「${role.name}」의 역할 노트`, "", "아래 글이 이 역할의 팀원에게 그대로 지시로 갑니다.", "", roleInstruction(role, title), ""].join("\n");
}

const bullet = (items: string[]) => items.map((item) => `- ${item}`);

export function renderTeamMain(team: BundleTeam): string {
  const out: string[] = [`# ${team.title}`, "", "> Achmage Workbench에서 건넨 **프로젝트 팀의 방법**입니다. 이 글만 읽어도 무엇을 어떤 순서로 하는지 알 수 있게 썼습니다.", "> Workbench에서 들이면 이 계획이 제안으로 들어오고, 받는 사람이 자기 허락 범위로 승인합니다.", ""];
  out.push("## 왜 하는가", "", team.why || "(적지 않음)", "");
  out.push("## 목표", "", team.goal, "");
  if (team.goalAsResult) out.push(`결과로 말하면: ${team.goalAsResult}`, "");
  if (team.use) out.push("## 쓰임", "", PLAN_USE_LABEL[team.use], "");
  out.push("## 완료 기준", "");
  if (team.doneCriteria.length) team.doneCriteria.forEach((criterion, index) => {
    const opens = team.criteriaOpen?.find((entry) => entry.n === index + 1)?.open;
    out.push(`${index + 1}. ${criterion}${opens ? ` (열어 볼 것: ${opens})` : ""}`);
  });
  else out.push("(적지 않음)");
  out.push("", "## 단계", "");
  for (const step of team.steps) {
    out.push(`### ${step.seq}단계 · ${step.role} · ${KIND_WORD[step.kind]}`, "");
    out.push(`- 할 일: ${step.instruction}`);
    out.push(`- 넘길 것: ${step.handsOver.length ? step.handsOver.join(", ") : "따로 정한 것 없음"}`);
    if (step.nature) out.push(`- 성격: ${STEP_NATURE_LABEL[step.nature]}`);
    if (step.tool?.kind === "converter") out.push(`- 규칙 단계의 도구: ${step.tool.name}(Workbench에 들어 있는 변환기 — 엔진 없이 바꿈)`);
    else if (step.tool?.kind === "command") out.push(`- 규칙 단계의 명령: \`${step.tool.line}\``);
    if (step.why) out.push(`- 왜 있는가: ${step.why}`);
    if (step.resultForm) out.push(`- 받는 쪽의 꼴: ${RESULT_FORM_LABEL[step.resultForm]}`);
    if (step.stance) out.push(`- 검토 자세: ${TABLE_STANCE_LABEL[step.stance]}`);
    out.push("");
  }
  out.push("## 역할", "");
  team.roles.forEach((role, index) => {
    out.push(`### ${role.name} (${PROVIDER_LABEL[role.provider]})`, "");
    out.push(`- 맡은 책임: ${role.duty}`);
    if (role.skills.length) out.push(`- 쓰는 스킬(이름만): ${role.skills.join(", ")}${role.skillWhy ? ` — ${role.skillWhy}` : ""}`);
    out.push(`- 역할 노트: ${roleNotePath(index)}`, "");
  });
  if (team.removed?.length) {
    out.push("## 없앤 것 · 합친 것", "");
    for (const entry of team.removed) out.push(`- ${entry.how === "merged" ? "합침" : "없앰"}: ${entry.what}${entry.into ? ` → ${entry.into}` : ""} — ${entry.why}`);
    out.push("");
  }
  if (team.way) {
    out.push("## 고른 길", "", `${PLAN_RUNG_LABEL[team.way.rung]} — ${team.way.why}`);
    if (team.way.notCheaper) out.push(`더 싼 길이 안 되는 까닭: ${team.way.notCheaper}`);
    if (team.way.instead) out.push(`팀 없이: ${team.way.instead}`);
    out.push("");
  }
  out.push("## 받는 PC에 있어야 하는 것", "", ...bullet(teamNeeds(team)), "");
  out.push("## 이 묶음에 들어 있지 않은 것", "", ...bullet(NEVER_IN_BUNDLE.map((entry) => `${entry.what} — ${entry.why}`)), "");
  return out.join("\n");
}

/** What the receiving machine needs, in words (engines to sign in, skills and tools by name). */
export function teamNeeds(team: BundleTeam): string[] {
  const out: string[] = [];
  for (const provider of [...new Set(team.roles.map((role) => role.provider))]) out.push(`${PROVIDER_LABEL[provider]} 로그인`);
  for (const skill of [...new Set(team.roles.flatMap((role) => role.skills))]) out.push(`스킬 「${skill}」 — 이름만 갑니다. 받는 쪽에서 직접 마련합니다`);
  for (const step of team.steps) {
    if (step.tool?.kind === "converter") out.push(`변환기 「${step.tool.name}」 — Workbench에 들어 있으면 그대로 씁니다`);
    else if (step.tool?.kind === "command") out.push(`명령 \`${step.tool.line}\` — 그 프로그램이 받는 PC에 있어야 합니다`);
    if (step.resultForm) out.push(`${RESULT_FORM_LABEL[step.resultForm]}로 바꾸기 — ${RESULT_CONVERTERS[step.resultForm] ? "Workbench가 합니다" : "팀원이 만들거나 사람이 바꿉니다"}`);
  }
  out.push("프로젝트 폴더 — 승인하면 이 PC에 새로 만듭니다");
  return [...new Set(out)];
}

export function renderExpertMain(expert: BundleExpert): string {
  const out: string[] = [`# 전문가 「${expert.name}」`, "", "> Achmage Workbench에서 건넨 **전문가의 방법**입니다. 역할 노트는 가고, 기억과 대화는 가지 않습니다.", ""];
  out.push("## 맡는 일", "", expert.keeps || "(적지 않음)", "");
  out.push("## 엔진", "", expert.provider ? PROVIDER_LABEL[expert.provider] : "받는 PC의 기본 엔진", "");
  if (expert.starter) out.push("## 만든 틀", "", EXPERT_STARTER_LABEL[expert.starter], "");
  out.push("## 먼저 말 거는 빈도", "", expert.talkFrequency ? TALK_FREQUENCY_LABEL[expert.talkFrequency] : TALK_FREQUENCY_LABEL.on_call, "");
  if (expert.skills.length) out.push("## 쓰는 스킬(이름만)", "", ...bullet(expert.skills), "");
  out.push("## 역할 노트", "", `${BUNDLE_EXPERT_ROLE} — 이 전문가가 받는 지시입니다.`, "");
  out.push("## 받는 PC에 있어야 하는 것", "", ...bullet(expertNeeds(expert)), "");
  out.push("## 이 묶음에 들어 있지 않은 것", "", ...bullet([...NEVER_IN_BUNDLE.map((entry) => `${entry.what} — ${entry.why}`), "상시 임무 — 살펴볼 폴더 · 프로젝트가 보내는 사람의 것입니다"]), "");
  return out.join("\n");
}

export function expertNeeds(expert: BundleExpert): string[] {
  const out = [expert.provider ? `${PROVIDER_LABEL[expert.provider]} 로그인` : "엔진 하나 로그인(받는 PC의 기본 엔진)"];
  for (const skill of expert.skills) out.push(`스킬 「${skill}」 — 이름만 갑니다. 받는 쪽에서 직접 마련합니다`);
  return out;
}

/** The role note file of an expert: its text as it is (the person's Markdown), ending in one newline. */
export const renderExpertRole = (expert: BundleExpert) => `${expert.role.replace(/\s+$/, "")}\n`;
