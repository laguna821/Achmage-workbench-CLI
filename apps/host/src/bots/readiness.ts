import { isAbsolute, join, relative, resolve } from "node:path";
import { MORE_STEPS_QUESTION, NO_TOOL_LINE, PROVIDER_LABEL, hasPlanShape, isNoTeam, planLedger, type ProposalDraft, type ProposalRole, type Provider, type ReadinessItem, type RequestActor, type SkillReadiness } from "@workbench/contracts";
import { resultReadiness } from "./result-plan.ts";

// 실행 준비 상태 (0.5.7 B1), by rule, no model: for each engine a role uses — installed and signed in, and whether it
// takes requests a project team sends; for each skill a role names — registered (in the skill library), visible (found
// by THAT engine in THAT project) or ready (visible and switched on); the project folder writable; room to run.
// Every item that is not ok says how to fix it in one sentence.

/** A skill as the library lists it for a project (user-skills.ts), reduced to what readiness needs. */
export type SkillSighting = { name: string; dir: string; enabled: boolean; shadowed: boolean; problem: string | null };

export type ReadinessFacts = {
  /** The engine's status (null: no adapter for it). `loggedIn` null: not known yet. */
  engine(provider: Provider): { installed: boolean; loggedIn: boolean | null } | null;
  /** Why this engine does not take a request from this sender now (null: it does) — see `providerRefusal`. */
  refuses(provider: Provider, actor: RequestActor): string | null;
  /** The skills the library lists for a project root (the project's own and the home folders'). */
  skills(projectRoot: string | null, provider?: Provider): Promise<SkillSighting[]>;
  /** Whether Gemini's own home skill folder (`~/.gemini/config/skills/<name>/SKILL.md`) has it. */
  geminiHomeSkill(name: string): boolean;
  home: string;
  /** The project's folder (null: none yet, a new project). */
  folder: string | null;
  writable(path: string): boolean;
  /** The resource manager now: memory pressure, how many run and may run. */
  room(): { pressure: boolean; running: number; limit: number };
  /** 0.5.7 D2: an expert a role borrows (`ProposalRole.expertId`): its name and state, null when there is none. Absent: not checked. */
  expert?(expertId: string): { name: string; state: "active" | "paused" | "retired" } | null;
};

const inside = (path: string, root: string) => { const rel = relative(resolve(root), resolve(path)); return rel === "" || (!!rel && !rel.startsWith("..") && !isAbsolute(rel)); };

/**
 * The folders an engine finds skills in (its documentation): Claude — `~/.claude/skills`, its plugins, the project's
 * `.claude/skills`; Codex — `~/.codex/skills`, `~/.agents/skills`, the project's `.agents/skills`; Gemini (Antigravity)
 * — the project's `.agents/skills` and its own home folder `~/.gemini/config/skills` (not `~/.agents/skills`).
 */
export function engineSkillRoots(provider: Provider, home: string, projectRoot: string | null): string[] {
  const project = (folder: string) => (projectRoot ? [join(projectRoot, folder, "skills")] : []);
  switch (provider) {
    case "claude": return [join(home, ".claude", "skills"), join(home, ".claude", "plugins"), ...project(".claude")];
    case "codex": return [join(home, ".codex", "skills"), join(home, ".agents", "skills"), ...project(".agents")];
    case "gemini": return [join(home, ".gemini", "config", "skills"), ...project(".agents")];
  }
}

/** One skill of one role: registered → visible (that engine, that project) → ready (switched on, readable). */
export function skillReadiness(name: string, provider: Provider, sightings: SkillSighting[], facts: Pick<ReadinessFacts, "home" | "geminiHomeSkill">, projectRoot: string | null): SkillReadiness {
  const engine = PROVIDER_LABEL[provider] ?? provider;
  const found = sightings.filter((skill) => skill.name.toLowerCase() === name.toLowerCase() && !skill.problem);
  const roots = engineSkillRoots(provider, facts.home, projectRoot);
  const seen = found.filter((skill) => roots.some((root) => inside(skill.dir, root)));
  if (provider === "gemini" && facts.geminiHomeSkill(name)) return { name, state: "ready", note: null };
  if (seen.some((skill) => skill.enabled && !skill.shadowed)) return { name, state: "ready", note: null };
  if (seen.length) return { name, state: "visible", note: `${engine}에서 보이지만 Workbench 스킬 목록에서 꺼져 있거나 다른 판에 가려져 있습니다` };
  if (found.length) {
    const homeAgents = found.some((skill) => inside(skill.dir, join(facts.home, ".agents", "skills")));
    if (provider === "gemini" && homeAgents) return { name, state: "registered", note: "홈의 .agents/skills에만 있어 Gemini 대화에서는 보이지 않습니다" };
    return { name, state: "registered", note: `스킬 목록에는 있지만 ${engine}가 찾는 폴더에 없습니다` };
  }
  return { name, state: "missing", note: "이 PC의 스킬 목록에서 찾지 못했습니다" };
}

const SKILL_FIX: Record<Exclude<SkillReadiness["state"], "ready">, (name: string, provider: Provider) => string> = {
  visible: (name) => `설정 › 스킬에서 「${name}」 스킬을 켜 주세요.`,
  registered: (name, provider) => provider === "gemini"
    ? `「${name}」 스킬 폴더를 이 프로젝트의 .agents/skills나 ~/.gemini/config/skills로 복사해 주세요.`
    : provider === "claude" ? `「${name}」 스킬 폴더를 ~/.claude/skills나 이 프로젝트의 .claude/skills로 복사해 주세요.` : `「${name}」 스킬 폴더를 ~/.agents/skills나 이 프로젝트의 .agents/skills로 복사해 주세요.`,
  missing: (name) => `설정 › 스킬에서 「${name}」 스킬을 가져오거나, 이 역할에서 빼 주세요.`,
};

/** The engine's search order can shadow another copy differently for two members of the same team. */
export async function inspectRoleSkills(roles: ProposalRole[], facts: ReadinessFacts): Promise<ProposalRole[]> {
  const providers = new Set(roles.filter(role => role.skills.length).map(role => role.provider));
  const inventories = new Map(await Promise.all([...providers].map(async provider => [provider, await facts.skills(facts.folder, provider)] as const)));
  return roles.map(role => ({ ...role, skills: role.skills.map(skill =>
    skillReadiness(skill.name, role.provider, inventories.get(role.provider) ?? [], facts, facts.folder)) }));
}

/** The readiness list of a draft (roles' skills are filled in place with their state). */
export async function checkReadiness(draft: ProposalDraft, facts: ReadinessFacts): Promise<{ roles: ProposalRole[]; items: ReadinessItem[] }> {
  const items: ReadinessItem[] = [];
  const team: RequestActor = { kind: "team", runId: "readiness", stepId: "readiness" };
  const providers = [...new Set(draft.roles.map((role) => role.provider))];
  // 0.5.8 51d: a no-team answer (없애기 · 도구 하나) is complete without roles: nothing is made, a line goes into the note.
  if (isNoTeam(draft) && !draft.roles.length && !draft.steps.length) items.push({ id: "plan", label: "팀 없이 끝나는 답", ok: true, detail: "만들 팀이 없습니다. 받으면 프로젝트 노트에 한 줄로 남습니다", fix: null });
  else if (!draft.roles.length || !draft.steps.length) items.push({ id: "plan", label: "역할과 단계", ok: false, detail: !draft.roles.length ? "역할이 아직 없습니다" : "단계가 아직 없습니다", fix: "크리에이터와 대화를 이어 가 역할과 단계를 정해 주세요." });
  for (const provider of providers) {
    const label = PROVIDER_LABEL[provider] ?? provider;
    const status = facts.engine(provider);
    if (!status || !status.installed) items.push({ id: `engine:${provider}`, label: `${label} 설치·로그인`, ok: false, detail: `${label}가 설치되어 있지 않습니다`, fix: `설정 › AI 엔진에서 ${label}를 설치해 주세요.` });
    else if (status.loggedIn === false) items.push({ id: `engine:${provider}`, label: `${label} 설치·로그인`, ok: false, detail: `${label}에 로그인되어 있지 않습니다`, fix: `설정 › AI 엔진에서 ${label}에 로그인해 주세요.` });
    else items.push({ id: `engine:${provider}`, label: `${label} 설치·로그인`, ok: true, detail: status.loggedIn === null ? "로그인 상태는 첫 요청 때 확인합니다" : null, fix: null });
    const refusal = facts.refuses(provider, team);
    items.push(refusal
      ? { id: `policy:${provider}`, label: `${label}가 팀의 요청 받기`, ok: false, detail: refusal, fix: `이 역할의 엔진을 다른 엔진으로 바꾸거나, 설정 › AI 엔진에서 ${label}가 자동 요청을 받게 해 주세요.` }
      : { id: `policy:${provider}`, label: `${label}가 팀의 요청 받기`, ok: true, detail: null, fix: null });
  }
  const roles = await inspectRoleSkills(draft.roles, facts);
  for (const role of roles) for (const skill of role.skills) {
    const label = `「${role.name}」의 스킬 ${skill.name}`;
    items.push(skill.state === "ready"
      ? { id: `skill:${role.name}:${skill.name}`, label, ok: true, detail: null, fix: null }
      : { id: `skill:${role.name}:${skill.name}`, label, ok: false, detail: skill.note, fix: SKILL_FIX[skill.state](skill.name, role.provider) });
  }
  // 0.5.7 D2: a lent expert must be there and working (a paused one does not take new work; a retired one is closed).
  if (facts.expert) for (const role of draft.roles) {
    if (!role.expertId) continue;
    const found = facts.expert(role.expertId);
    const label = `「${role.name}」에 빌려올 전문가`;
    const id = `expert:${role.name}`;
    if (!found) items.push({ id, label, ok: false, detail: "그 전문가를 찾지 못했습니다", fix: "계획에서 이 역할의 전문가를 빼거나 있는 전문가로 바꿔 달라고 크리에이터에게 말해 주세요." });
    else if (found.state === "retired") items.push({ id, label: `${label} 「${found.name}」`, ok: false, detail: "퇴역한 전문가입니다", fix: `전문가 화면에서 「${found.name}」을 다시 불러오거나, 이 역할을 보통 팀원으로 바꿔 주세요.` });
    else if (found.state === "paused") items.push({ id, label: `${label} 「${found.name}」`, ok: false, detail: "잠시 멈춘 전문가입니다", fix: `전문가 화면에서 「${found.name}」을 다시 켜 주세요.` });
    else items.push({ id, label: `${label} 「${found.name}」`, ok: true, detail: null, fix: null });
  }
  if (facts.folder) items.push(facts.writable(facts.folder)
    ? { id: "folder", label: "프로젝트 폴더에 쓰기", ok: true, detail: null, fix: null }
    : { id: "folder", label: "프로젝트 폴더에 쓰기", ok: false, detail: "프로젝트 폴더에 쓸 수 없습니다", fix: "프로젝트 폴더의 쓰기 권한을 확인하거나 다른 폴더를 골라 주세요." });
  else items.push({ id: "folder", label: "프로젝트 폴더에 쓰기", ok: true, detail: "새 프로젝트의 폴더는 만들 때 정합니다", fix: null });
  items.push(...shapeReadiness(draft));
  // 0.5.8 53c: the receiver's form (a form nothing bundled makes is said plainly).
  items.push(...resultReadiness(draft));
  const room = facts.room();
  items.push(room.pressure
    ? { id: "room", label: "동시에 돌릴 여유", ok: false, detail: "메모리가 모자라 새 일을 시작하지 않고 있습니다", fix: "쓰지 않는 대화나 프로그램을 닫은 뒤 다시 확인해 주세요." }
    : { id: "room", label: "동시에 돌릴 여유", ok: true, detail: `지금 ${room.running}개 실행 중 · 한 번에 ${room.limit}개까지`, fix: null });
  return { roles, items };
}

/**
 * 0.5.8 51d, by rule, only for a draft that carries the new shape (a 0.5.7 draft gets none of these): the goal written
 * only as an activity; a step without "왜 있는가"; a rule step naming no tool; and — a question for the person, not a
 * refusal (`ok` stays true, `ask` set) — more steps where the person judges than the person does today.
 */
export function shapeReadiness(draft: ProposalDraft): ReadinessItem[] {
  if (!hasPlanShape(draft)) return [];
  const items: ReadinessItem[] = [];
  const same = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");
  items.push(!draft.goalAsResult || same(draft.goalAsResult, draft.goal)
    ? { id: "goal-result", label: "목표를 결과로", ok: false, detail: "목표가 활동으로만 적혀 있습니다(누가 무엇을 알게 되고 무엇이 정해지는지가 없습니다)", fix: "크리에이터에게 목표를 결과로 다시 적어 달라고 해 주세요." }
    : { id: "goal-result", label: "목표를 결과로", ok: true, detail: null, fix: null });
  if (draft.steps.length) {
    const missing = draft.steps.map((step, index) => ({ step, index })).filter(({ step }) => !step.why);
    items.push(missing.length
      ? { id: "step-why", label: "단계마다 왜 있는가", ok: false, detail: `${missing.map(({ index }) => `${index + 1}번`).join(" · ")} 단계에 「왜 있는가」가 없습니다`, fix: "단계마다 무엇을 막으려고 있는지 한 줄씩 적어 달라고 크리에이터에게 말해 주세요." }
      : { id: "step-why", label: "단계마다 왜 있는가", ok: true, detail: null, fix: null });
  }
  const rules = draft.steps.map((step, index) => ({ step, index })).filter(({ step }) => step.nature === "rule");
  if (rules.length) {
    const bare = rules.filter(({ step }) => !step.tool);
    items.push(bare.length
      ? { id: "rule-tool", label: "규칙으로 갈리는 단계의 도구", ok: false, detail: `${bare.map(({ index }) => `${index + 1}번`).join(" · ")} 단계는 규칙으로 갈리는 일인데 어떤 도구가 하는지 적혀 있지 않습니다`, fix: `도구를 적거나 「${NO_TOOL_LINE}」이라고 적어 달라고 크리에이터에게 말해 주세요.` }
      : { id: "rule-tool", label: "규칙으로 갈리는 단계의 도구", ok: true, detail: null, fix: null });
  }
  const ledger = planLedger(draft);
  if (typeof ledger.today === "number" && !ledger.noTeam) {
    const detail = `지금 ${ledger.today}가지 → 팀이 돌면 ${ledger.withTeam}가지`;
    items.push(ledger.withTeam > ledger.today
      ? { id: "ledger", label: "내가 할 일의 수", ok: true, detail, fix: null, ask: MORE_STEPS_QUESTION }
      : { id: "ledger", label: "내가 할 일의 수", ok: true, detail, fix: null });
  }
  return items;
}
