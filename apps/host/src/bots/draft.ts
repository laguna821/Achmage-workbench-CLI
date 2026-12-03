import { readExpertPart } from "./expert-draft.ts";
import { breakFrames, INVISIBLE, LINE_BREAKERS } from "./text-guard.ts";
import { readPlanShape, readStepShape, checkStepTools } from "./plan-shape-read.ts";
import { readCriteriaOpen, readResultForm, readSkillWhy } from "./result-plan.ts";
import { OUTSIDE_EFFECTS, type EvidenceRef, type GrantDraft, type OutsideEffect, type ProposalDraft, type ProposalQuestion, type ProposalRole, type ProposalStep, type Provider, type Understanding } from "@workbench/contracts";

// What a creator hands in with `workbench-bot propose` (0.5.7 B1) is material from an engine: every field is checked
// against the contract (ProposalDraft) with a Korean line that names the field, every text is bounded, made one line,
// scrubbed of stored secrets and token shapes and of frame markers, so it can be shown in the plan and in the tool's
// answers. Nothing here decides authority: `answeredBy` is never taken from the engine as "person".

export const DRAFT_LIMITS = {
  title: 120, why: 600, goal: 600,
  understanding: 20, understandingText: 400, evidence: 5,
  doneCriteria: 10, criterion: 300,
  properties: 20, propertyKey: 40, propertyValues: 10, propertyValue: 200,
  roles: 8, roleName: 40, roleText: 400, roleSkills: 8, skillName: 64, id: 80,
  steps: 20, instruction: 600, handsOver: 5, handOver: 200,
  questions: 10, openAtOnce: 3, questionId: 40, questionText: 300, recommended: 200, choices: 5, choice: 100, answer: 400,
  grantPaths: 10, grantPath: 300, commands: 20, command: 200, hosts: 20, host: 200, tools: 20, tool: 120,
  maxConcurrent: 4, maxRunsPerDay: 50, maxSteps: 50,
  /** Bytes of one `propose` request (the JSON as the wrapper hands it over). */
  requestBytes: 64 * 1024,
  /** Errors listed in one answer. */
  errorsShown: 12,
} as const;

const PROVIDERS: Provider[] = ["claude", "codex", "gemini"];
const PROVIDER_WORDS = "claude, codex, gemini 중 하나여야 합니다.";
const TOP_KEYS = new Set(["kind", "targetWorkId", "title", "why", "understanding", "goal", "doneCriteria", "properties", "roles", "steps", "grant", "openQuestions", "expert",
  // 0.5.8 51d (plan-shape.ts): all optional.
  "goalAsResult", "use", "today", "removed", "way",
  // 0.5.8 53c (result-plan.ts): optional.
  "criteriaOpen"]);
const ROLE_KEYS = new Set(["name", "profileId", "expertId", "provider", "duty", "reads", "skills", "leaves", "when", "humanDecides", "linksTo", /* 0.5.8 53c */ "skillWhy"]);
const STEP_KEYS = new Set(["seq", "role", "kind", "instruction", "handsOver", "nature", "why", "tool", /* 0.5.8 53c */ "resultForm", /* 0.5.8 54a */ "stance"]);
const QUESTION_KEYS = new Set(["id", "text", "recommended", "choices", "answer"]);
const UNDERSTANDING_KEYS = new Set(["text", "basis", "evidence"]);
const GRANT_KEYS = new Set(["files", "commands", "network", "tools", "effects", "engines", "budget"]);
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const QUESTION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const HEX64 = /^[a-f0-9]{64}$/;


export type DraftContext = {
  /** The project the proposal is for (entrances B and C); the draft's kind is then `team_in_project` on it. */
  workId: string | null;
  /** Stored secrets and token shapes hidden (the same scrubber as workbench-peers). */
  scrub: (text: string) => string;
  /**
   * (C4) How the creator was started: `expert` (entrance A) makes `new_expert` only; `repeat` (entrance C) may also make
   * `new_expert` with `expert.expertId` (a mission more for an existing expert). Absent: as before (team kinds only).
   */
  entrance?: import("@workbench/contracts").ProposalEntrance | null;
};

export type DraftResult = { ok: true; draft: ProposalDraft } | { ok: false; errors: string[] };

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A text as it is kept: scrubbed, no invisible or control characters, one line, no frame markers. */
export function cleanText(text: string, scrub: (text: string) => string): string {
  // The shared list (text-guard.ts): also U+0085 and the C1 controls, U+061C and the bidi isolates U+2066–2069.
  return breakFrames(scrub(text).replace(INVISIBLE, "").replace(LINE_BREAKERS, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** Checks a draft as the engine handed it; the draft as it is kept, or every problem (each naming its field). */
export function readDraft(input: unknown, context: DraftContext): DraftResult {
  const errors: string[] = [];
  const fail = (path: string, message: string) => { errors.push(`${path}: ${message}`); };
  if (!isObject(input)) return { ok: false, errors: ["제안: JSON 객체 하나여야 합니다({ \"title\": … } 모양)."] };

  for (const key of Object.keys(input)) if (!TOP_KEYS.has(key)) fail(key, `알 수 없는 칸입니다. 쓸 수 있는 칸: ${[...TOP_KEYS].join(", ")}.`);
  const unknownKeys = (value: Raw, allowed: Set<string>, path: string) => { for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${path}.${key}`, "알 수 없는 칸입니다."); };

  /** A text field: required (or optional → undefined), bounded. */
  const text = (value: unknown, path: string, limit: number, required = true): string | undefined => {
    if (value === undefined || value === null) { if (required) fail(path, "빠졌습니다."); return undefined; }
    if (typeof value !== "string") { fail(path, "글자여야 합니다."); return undefined; }
    if (value.length > limit * 4) { fail(path, `${limit}자까지입니다.`); return undefined; }
    const kept = cleanText(value, context.scrub);
    if (kept.length > limit) { fail(path, `${limit}자까지입니다(지금 ${kept.length}자).`); return undefined; }
    if (required && !kept) { fail(path, "비어 있습니다."); return undefined; }
    return kept;
  };
  const list = (value: unknown, path: string, limit: number, required = true): unknown[] | undefined => {
    if (value === undefined || value === null) { if (required) fail(path, "빠졌습니다(없으면 []로)."); return undefined; }
    if (!Array.isArray(value)) { fail(path, "목록([…])이어야 합니다."); return undefined; }
    if (value.length > limit) { fail(path, `${limit}개까지입니다(지금 ${value.length}개).`); return undefined; }
    return value;
  };
  const texts = (value: unknown, path: string, count: number, limit: number, required = true): string[] =>
    (list(value, path, count, required) ?? []).map((entry, index) => text(entry, `${path}[${index}]`, limit)).filter((entry): entry is string => entry !== undefined);

  // kind and the project: entrances B and C make a team in THIS project; entrance A an expert (C4).
  const entrance = context.entrance ?? null;
  let kind: ProposalDraft["kind"] = entrance === "expert" ? "new_expert" : context.workId ? "team_in_project" : "new_project";
  if (input.kind !== undefined) {
    if (input.kind !== "new_project" && input.kind !== "join_existing" && input.kind !== "team_in_project" && input.kind !== "new_expert") fail("kind", "new_project, join_existing, team_in_project, new_expert 중 하나여야 합니다.");
    else if (entrance === "expert" && input.kind !== "new_expert") fail("kind", "전문가 만들기에서는 new_expert(전문가 계획)만 쓸 수 있습니다.");
    else if (input.kind === "new_expert" && entrance !== "expert" && entrance !== "repeat") fail("kind", "new_expert는 전문가 만들기나 「다음에도 맡기기」에서만 씁니다.");
    else if (context.workId && input.kind !== "team_in_project" && input.kind !== "new_expert") fail("kind", "이 제안은 이 프로젝트의 팀(team_in_project)만 될 수 있습니다.");
    else kind = input.kind;
  }
  const forExpert = kind === "new_expert";
  let targetWorkId: string | null = forExpert ? null : context.workId;
  if (forExpert && input.targetWorkId !== undefined && input.targetWorkId !== null) fail("targetWorkId", "전문가 계획에는 프로젝트를 정하지 않습니다(참여 프로젝트는 임무의 projects에).");
  else if (!forExpert && input.targetWorkId !== undefined) {
    if (input.targetWorkId !== null && typeof input.targetWorkId !== "string") fail("targetWorkId", "글자나 null이어야 합니다.");
    else if (context.workId && input.targetWorkId !== context.workId) fail("targetWorkId", "이 제안의 프로젝트와 다릅니다(비워 두면 이 프로젝트가 됩니다).");
    else if (!context.workId) targetWorkId = input.targetWorkId as string | null;
  }

  const title = text(input.title, "title", DRAFT_LIMITS.title);
  const why = text(input.why ?? "", "why", DRAFT_LIMITS.why, false) ?? "";
  // An expert plan's goal is what the expert keeps responsibility for (filled from expert.keeps when absent).
  const expertKeeps = forExpert && input.expert && typeof input.expert === "object" && typeof (input.expert as Raw).keeps === "string" ? (input.expert as Raw).keeps as string : "";
  const goal = text(input.goal ?? (forExpert ? expertKeeps || "전문가에게 맡길 일" : undefined), "goal", DRAFT_LIMITS.goal);

  const understanding: Understanding[] = [];
  (list(input.understanding ?? (forExpert ? [] : undefined), "understanding", DRAFT_LIMITS.understanding) ?? []).forEach((entry, index) => {
    const path = `understanding[${index}]`;
    if (!isObject(entry)) return fail(path, "{ \"text\", \"basis\", \"evidence\" } 모양이어야 합니다.");
    unknownKeys(entry, UNDERSTANDING_KEYS, path);
    const sentence = text(entry.text, `${path}.text`, DRAFT_LIMITS.understandingText);
    const basis = entry.basis;
    if (basis !== "record" && basis !== "interpretation" && basis !== "unknown") fail(`${path}.basis`, "record(기록에서 확인), interpretation(해석), unknown(아직 모름) 중 하나여야 합니다.");
    const evidence = (list(entry.evidence ?? [], `${path}.evidence`, DRAFT_LIMITS.evidence) ?? []).map((ref, at) => evidenceOf(ref, `${path}.evidence[${at}]`, fail)).filter((ref): ref is EvidenceRef => ref !== null);
    if (basis === "record" && Array.isArray(entry.evidence) && entry.evidence.length === 0) fail(`${path}.evidence`, "기록에서 확인한 문장에는 근거가 하나 이상 있어야 합니다.");
    if (sentence !== undefined && (basis === "record" || basis === "interpretation" || basis === "unknown")) understanding.push({ text: sentence, basis, evidence });
  });

  const doneCriteria = texts(input.doneCriteria ?? (forExpert ? [] : undefined), "doneCriteria", DRAFT_LIMITS.doneCriteria, DRAFT_LIMITS.criterion);

  const properties: Record<string, string[]> = {};
  if (input.properties !== undefined) {
    if (!isObject(input.properties)) fail("properties", "{ \"이름\": [\"값\"] } 모양이어야 합니다.");
    else {
      const keys = Object.keys(input.properties);
      if (keys.length > DRAFT_LIMITS.properties) fail("properties", `${DRAFT_LIMITS.properties}개까지입니다.`);
      else for (const key of keys) {
        const name = cleanText(key, context.scrub);
        if (!name || name.length > DRAFT_LIMITS.propertyKey || /[:#]/.test(name) || name.startsWith("-")) { fail(`properties.${key.slice(0, 40)}`, `속성 이름은 1~${DRAFT_LIMITS.propertyKey}자이고 ':' '#'으로 쓰지 않습니다.`); continue; }
        properties[name] = texts(input.properties[key], `properties.${name}`, DRAFT_LIMITS.propertyValues, DRAFT_LIMITS.propertyValue);
      }
    }
  }

  // 0.5.8 51d: the plan's new shape (optional; a 0.5.7 draft has none of it). A no-team answer has no roles or steps.
  const shape = readPlanShape(input, { text, list, fail, isObject, unknownKeys });
  const noTeam = Boolean(shape.way && (shape.way.rung === "remove" || shape.way.rung === "tool"));
  if (noTeam && !forExpert && Array.isArray(input.roles) && input.roles.length) fail("roles", "팀 없이 끝나는 답(없애기 · 도구 하나)에는 역할을 쓰지 않습니다(비워 두세요).");
  if (noTeam && !forExpert && Array.isArray(input.steps) && input.steps.length) fail("steps", "팀 없이 끝나는 답(없애기 · 도구 하나)에는 단계를 쓰지 않습니다(비워 두세요).");

  const roles: ProposalRole[] = [];
  const roleNames = new Set<string>();
  if (forExpert && Array.isArray(input.roles) && input.roles.length) fail("roles", "전문가 계획에는 역할을 쓰지 않습니다(비워 두세요). 맡는 일과 임무는 expert 칸에 씁니다.");
  if (forExpert && Array.isArray(input.steps) && input.steps.length) fail("steps", "전문가 계획에는 단계를 쓰지 않습니다(비워 두세요). 일은 상시 임무로 정합니다.");
  (forExpert ? [] : list(input.roles, "roles", DRAFT_LIMITS.roles) ?? []).forEach((entry, index) => {
    const path = `roles[${index}]`;
    if (!isObject(entry)) return fail(path, "역할 하나는 { \"name\", \"provider\", \"duty\", … } 모양이어야 합니다.");
    unknownKeys(entry, ROLE_KEYS, path);
    const name = text(entry.name, `${path}.name`, DRAFT_LIMITS.roleName);
    if (name && roleNames.has(name)) fail(`${path}.name`, `「${name}」 역할이 두 번 나옵니다.`);
    const provider = entry.provider;
    if (!PROVIDERS.includes(provider as Provider)) fail(`${path}.provider`, PROVIDER_WORDS);
    const id = (key: "profileId" | "expertId") => {
      const value = entry[key];
      if (value === undefined || value === null) return undefined;
      if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) { fail(`${path}.${key}`, "영문·숫자 id(80자까지)여야 합니다."); return undefined; }
      return value;
    };
    const profileId = id("profileId"), expertId = id("expertId");
    const field = (key: "duty" | "reads" | "leaves" | "when" | "humanDecides" | "linksTo", required: boolean) => text(entry[key] ?? (required ? undefined : ""), `${path}.${key}`, DRAFT_LIMITS.roleText, required);
    const duty = field("duty", true), reads = field("reads", false), leaves = field("leaves", true), when = field("when", false), humanDecides = field("humanDecides", false), linksTo = field("linksTo", false);
    const skills = (list(entry.skills ?? [], `${path}.skills`, DRAFT_LIMITS.roleSkills) ?? []).map((skill, at) => {
      const name = typeof skill === "string" ? skill : isObject(skill) && typeof skill.name === "string" ? skill.name : null;
      if (name === null || !SKILL_NAME.test(name)) { fail(`${path}.skills[${at}]`, "스킬 이름(영문·숫자·.-_:, 64자까지)이어야 합니다."); return null; }
      return name;
    }).filter((skill): skill is string => skill !== null);
    const skillWhy = readSkillWhy(entry, path, { text, fail, isObject });
    if (name && duty !== undefined && leaves !== undefined && PROVIDERS.includes(provider as Provider)) {
      roleNames.add(name);
      roles.push({
        name, ...(profileId ? { profileId } : {}), ...(expertId ? { expertId } : {}), provider: provider as Provider,
        duty, reads: reads ?? "", skills: [...new Set(skills)].map((skill) => ({ name: skill, state: "missing" as const, note: null })),
        leaves, when: when ?? "", humanDecides: humanDecides ?? "", linksTo: linksTo ?? "", ...skillWhy,
      });
    }
  });

  const steps: ProposalStep[] = [];
  let lastSeq = 0;
  (forExpert ? [] : list(input.steps, "steps", DRAFT_LIMITS.steps) ?? []).forEach((entry, index) => {
    const path = `steps[${index}]`;
    if (!isObject(entry)) return fail(path, "단계 하나는 { \"seq\", \"role\", \"kind\", \"instruction\", \"handsOver\" } 모양이어야 합니다.");
    unknownKeys(entry, STEP_KEYS, path);
    const seq = entry.seq;
    if (!Number.isInteger(seq) || (seq as number) <= lastSeq || (seq as number) > 99) fail(`${path}.seq`, "앞 단계보다 큰 정수(1~99)여야 합니다.");
    const role = text(entry.role, `${path}.role`, DRAFT_LIMITS.roleName);
    if (role !== undefined && !roleNames.has(role)) fail(`${path}.role`, `roles에 없는 역할입니다: 「${role}」.`);
    const kind = entry.kind;
    if (kind !== "work" && kind !== "review" && kind !== "verify") fail(`${path}.kind`, "work(작업), review(검토), verify(확인) 중 하나여야 합니다.");
    const instruction = text(entry.instruction, `${path}.instruction`, DRAFT_LIMITS.instruction);
    const handsOver = texts(entry.handsOver ?? [], `${path}.handsOver`, DRAFT_LIMITS.handsOver, DRAFT_LIMITS.handOver);
    // 0.5.7 D2 (security round, finding 9): a review / verify step is another role's eyes on the work before it — never
    // the role that did that work (its conversation would hand in `done` and then pass its own output).
    if ((kind === "review" || kind === "verify") && role !== undefined) {
      const work = [...steps].reverse().find((earlier) => earlier.kind === "work");
      if (work && work.role === role) fail(`${path}.role`, `${kind === "review" ? "검토" : "확인"} 단계는 그 일을 한 역할과 다른 역할이 맡아야 합니다: ${Number.isInteger(seq) ? `${seq}번` : "이"} 단계의 역할 「${role}」이 ${work.seq}번 작업 단계를 했습니다.`);
    }
    // 0.5.8 54a (C3): a review / verify step may sit as 반대 심문 (optional; a work step may not).
    let stance: { stance?: "cross_examine" } = {};
    if (entry.stance !== undefined && entry.stance !== null && entry.stance !== "plain") {
      if (entry.stance !== "cross_examine") fail(`${path}.stance`, "\"cross_examine\"(반대 심문)만 적습니다.");
      else if (kind !== "review" && kind !== "verify") fail(`${path}.stance`, "반대 심문은 검토(review) · 확인(verify) 단계에만 붙입니다.");
      else stance = { stance: "cross_examine" };
    }
    const stepShape = { ...readStepShape(entry, path, { text, fail, isObject }), ...readResultForm(entry, path, { text, fail, isObject }), ...stance };
    if (Number.isInteger(seq)) lastSeq = Math.max(lastSeq, seq as number);
    if (Number.isInteger(seq) && role !== undefined && roleNames.has(role) && (kind === "work" || kind === "review" || kind === "verify") && instruction !== undefined) steps.push({ seq: seq as number, role, kind, instruction, handsOver, ...stepShape });
  });

  const openQuestions: ProposalQuestion[] = [];
  const questionIds = new Set<string>();
  (list(input.openQuestions ?? [], "openQuestions", DRAFT_LIMITS.questions) ?? []).forEach((entry, index) => {
    const path = `openQuestions[${index}]`;
    if (!isObject(entry)) return fail(path, "질문 하나는 { \"id\", \"text\", \"recommended\", \"choices\" } 모양이어야 합니다.");
    unknownKeys(entry, QUESTION_KEYS, path);
    const id = entry.id;
    if (typeof id !== "string" || !QUESTION_ID.test(id)) fail(`${path}.id`, "영문·숫자 id(40자까지)여야 합니다.");
    else if (questionIds.has(id)) fail(`${path}.id`, `같은 id가 두 번 나옵니다: ${id}.`);
    const question = text(entry.text, `${path}.text`, DRAFT_LIMITS.questionText);
    const recommended = text(entry.recommended, `${path}.recommended`, DRAFT_LIMITS.recommended, false);
    const choices = entry.choices === undefined ? undefined : texts(entry.choices, `${path}.choices`, DRAFT_LIMITS.choices, DRAFT_LIMITS.choice);
    const answer = text(entry.answer, `${path}.answer`, DRAFT_LIMITS.answer, false);
    if (typeof id === "string" && QUESTION_ID.test(id) && !questionIds.has(id) && question !== undefined) {
      questionIds.add(id);
      openQuestions.push({ id, text: question, ...(recommended ? { recommended } : {}), ...(choices?.length ? { choices } : {}), ...(answer ? { answer, answeredBy: "creator" as const } : {}) });
    }
  });
  const open = openQuestions.filter((question) => !question.answer).length;
  if (open > DRAFT_LIMITS.openAtOnce) fail("openQuestions", `답을 기다리는 질문은 한 번에 ${DRAFT_LIMITS.openAtOnce}개까지입니다(지금 ${open}개). 실행을 바꾸는 것만 물어 주세요.`);

  let grant = grantOf(input.grant, roles, steps, fail, context.scrub);
  // 0.5.8 51d: a rule step's command must be one the grant lets run without asking.
  if (grant) checkStepTools(steps, grant, input.steps, fail);

  // (C4) The expert part: required for new_expert, refused elsewhere. Entrance C may only add missions to an expert.
  let expert: ProposalDraft["expert"];
  if (forExpert) {
    expert = readExpertPart(input.expert, context.scrub, fail) ?? undefined;
    if (expert && entrance === "repeat" && !expert.expertId) fail("expert.expertId", "「다음에도 맡기기」에서는 있는 전문가에게 상시 임무를 더하는 것만 됩니다(expertId를 적어 주세요).");
    if (expert && grant && input.grant === undefined && expert.provider) grant = { ...grant, engines: [expert.provider] };
  } else if (input.expert !== undefined) fail("expert", "expert 칸은 전문가 계획(kind: new_expert)에서만 씁니다.");

  // 0.5.8 53c (C2): what to open to know each criterion (optional).
  const criteriaOpen = readCriteriaOpen(input, doneCriteria.length, { text, fail, isObject, list });
  if (errors.length) return { ok: false, errors };
  return { ok: true, draft: { kind, targetWorkId, title: title!, why, understanding, goal: goal!, doneCriteria, properties, roles, steps, grant: grant!, openQuestions, ...(expert ? { expert } : {}), ...shape, ...criteriaOpen } };
}

function evidenceOf(value: unknown, path: string, fail: (path: string, message: string) => void): EvidenceRef | null {
  const shapes = "item(sessionId,itemId), document(artifactId,revision), file(path,sha256), url(url,readAt), external(system,ref) 중 하나여야 합니다.";
  if (!isObject(value)) { fail(path, shapes); return null; }
  const id = (key: string, limit = 120) => typeof value[key] === "string" && (value[key] as string).length > 0 && (value[key] as string).length <= limit && !/[\u0000-\u001f]/.test(value[key] as string);
  switch (value.kind) {
    case "item": if (id("sessionId") && id("itemId")) return { kind: "item", sessionId: value.sessionId as string, itemId: value.itemId as string }; break;
    case "document": if (id("artifactId") && (value.revision === null || value.revision === undefined || Number.isInteger(value.revision))) return { kind: "document", artifactId: value.artifactId as string, revision: (value.revision as number | undefined) ?? null }; break;
    case "file": if (id("path", 400) && typeof value.sha256 === "string" && HEX64.test(value.sha256)) return { kind: "file", path: value.path as string, sha256: value.sha256 }; break;
    case "url": if (id("url", 500) && /^https?:\/\//i.test(value.url as string) && Number.isFinite(value.readAt)) return { kind: "url", url: value.url as string, readAt: value.readAt as number }; break;
    case "external": if (id("system", 40) && id("ref", 200)) return { kind: "external", system: value.system as string, ref: value.ref as string }; break;
  }
  fail(path, shapes);
  return null;
}

/** The narrowest grant: this project's folder, no commands, no network, reading the project's other conversations, nothing sent outside. */
export function defaultGrant(roles: ProposalRole[], steps: ProposalStep[]): GrantDraft {
  return {
    files: { write: "project", read: "project" },
    commands: { allow: [] },
    network: { fetch: "none" },
    tools: ["workbench-peers"],
    effects: Object.fromEntries(OUTSIDE_EFFECTS.map((effect) => [effect, "deny"])) as Record<OutsideEffect, "deny" | "ask">,
    engines: [...new Set(roles.map((role) => role.provider))],
    // `maxRunsPerDay` counts the requests sent to members in a day (a step's first request, a rework, a check turn, a
    // resume after a wait) — three per step leaves room for send-backs; five for four steps stopped a run at its first rework.
    budget: {
      maxConcurrent: 1,
      maxRunsPerDay: Math.min(DRAFT_LIMITS.maxRunsPerDay, Math.max(10, (steps.length || 4) * 3)),
      maxSteps: Math.max(1, Math.min(DRAFT_LIMITS.maxSteps, steps.length || 10)),
      expiresAt: null,
    },
  };
}

/**
 * A grant on its own (0.5.7 B2: `createGrant`, "범위에 추가"): the same checks as a proposal's grant, without roles to
 * compare the engines with. Errors as `<field path>: <line>`.
 */
export function readGrant(value: unknown, scrub: (text: string) => string = (text) => text): { ok: true; grant: GrantDraft } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isObject(value)) return { ok: false, errors: ["grant: { \"files\", \"commands\", \"network\", \"tools\", \"effects\", \"engines\", \"budget\" } 모양이어야 합니다."] };
  const grant = grantOf(value, [], [], (path, message) => errors.push(`${path}: ${message}`), scrub);
  return grant && !errors.length ? { ok: true, grant } : { ok: false, errors };
}

function grantOf(value: unknown, roles: ProposalRole[], steps: ProposalStep[], fail: (path: string, message: string) => void, scrub: (text: string) => string): GrantDraft | null {
  const base = defaultGrant(roles, steps);
  if (value === undefined || value === null) return base;
  if (!isObject(value)) { fail("grant", "{ \"files\", \"commands\", \"network\", \"tools\", \"effects\", \"engines\", \"budget\" } 모양이어야 합니다."); return null; }
  for (const key of Object.keys(value)) if (!GRANT_KEYS.has(key)) fail(`grant.${key}`, "알 수 없는 칸입니다.");
  const strings = (entry: unknown, path: string, count: number, limit: number): string[] | null => {
    if (!Array.isArray(entry)) { fail(path, "목록([…])이어야 합니다."); return null; }
    if (entry.length > count) { fail(path, `${count}개까지입니다.`); return null; }
    const bad = entry.findIndex((item) => typeof item !== "string" || !item.trim() || item.length > limit || /[\u0000-\u001f]/.test(item));
    if (bad >= 0) { fail(`${path}[${bad}]`, `한 줄 글자(${limit}자까지)여야 합니다.`); return null; }
    return (entry as string[]).map((item) => cleanText(item, scrub));
  };
  const grant: GrantDraft = { ...base, files: { ...base.files }, budget: { ...base.budget }, effects: { ...base.effects } };
  if (value.files !== undefined) {
    const files = value.files;
    if (!isObject(files)) fail("grant.files", "{ \"write\", \"read\" } 모양이어야 합니다.");
    else {
      if (files.write !== undefined) {
        if (files.write === "project") grant.files.write = "project";
        else { const paths = strings(files.write, "grant.files.write", DRAFT_LIMITS.grantPaths, DRAFT_LIMITS.grantPath); if (paths) grant.files.write = paths; }
      }
      if (files.read !== undefined) {
        if (files.read === "project" || files.read === "anywhere") grant.files.read = files.read;
        else fail("grant.files.read", "project 또는 anywhere여야 합니다.");
      }
      if (files.readPaths !== undefined) { const paths = strings(files.readPaths, "grant.files.readPaths", DRAFT_LIMITS.grantPaths, DRAFT_LIMITS.grantPath); if (paths) grant.files.readPaths = paths; }
      // (B2) `exact:<path>` (that path only) and `tree:<path>` (the folder and what is under it) need a path.
      for (const [field, list] of [["write", Array.isArray(grant.files.write) ? grant.files.write : []], ["readPaths", grant.files.readPaths ?? []]] as const) {
        const bad = list.findIndex((entry) => /^(exact|tree):\s*$/.test(entry));
        if (bad >= 0) fail(`grant.files.${field}[${bad}]`, "exact: / tree: 뒤에 경로가 있어야 합니다.");
      }
    }
  }
  if (value.commands !== undefined) {
    if (!isObject(value.commands)) fail("grant.commands", "{ \"allow\": [] } 모양이어야 합니다.");
    else {
      const allow = strings(value.commands.allow ?? [], "grant.commands.allow", DRAFT_LIMITS.commands, DRAFT_LIMITS.command);
      // (B2) `exact:[<folder>] <line>`: one exact line from one folder (what "범위에 추가" stores).
      const bad = allow?.findIndex((entry) => entry.startsWith("exact:") && !/^exact:\[[^\]]*\] .+$/.test(entry)) ?? -1;
      if (bad >= 0) fail(`grant.commands.allow[${bad}]`, "exact: 항목은 exact:[폴더] 명령 모양이어야 합니다.");
      else if (allow) grant.commands = { allow };
    }
  }
  if (value.network !== undefined) {
    if (!isObject(value.network)) fail("grant.network", "{ \"fetch\": \"none\" | \"read\" | [주소] } 모양이어야 합니다.");
    else if (value.network.fetch === "none" || value.network.fetch === "read") grant.network = { fetch: value.network.fetch };
    else { const hosts = strings(value.network.fetch, "grant.network.fetch", DRAFT_LIMITS.hosts, DRAFT_LIMITS.host); if (hosts) grant.network = { fetch: hosts }; }
  }
  if (value.tools !== undefined) { const tools = strings(value.tools, "grant.tools", DRAFT_LIMITS.tools, DRAFT_LIMITS.tool); if (tools) grant.tools = tools; }
  if (value.effects !== undefined) {
    if (!isObject(value.effects)) fail("grant.effects", "{ \"send_email\": \"deny\" | \"ask\", … } 모양이어야 합니다.");
    else for (const [key, entry] of Object.entries(value.effects)) {
      if (!OUTSIDE_EFFECTS.includes(key as OutsideEffect)) { fail(`grant.effects.${key}`, `알 수 없는 칸입니다. 쓸 수 있는 칸: ${OUTSIDE_EFFECTS.join(", ")}.`); continue; }
      if (entry !== "deny" && entry !== "ask") { fail(`grant.effects.${key}`, "바깥으로 보내는 일은 deny(하지 않음) 또는 ask(매번 물어봄)만 됩니다."); continue; }
      grant.effects[key as OutsideEffect] = entry;
    }
  }
  if (value.engines !== undefined) {
    const engines = Array.isArray(value.engines) ? value.engines : null;
    if (!engines || engines.some((engine) => !PROVIDERS.includes(engine as Provider))) fail("grant.engines", `목록이고 하나하나가 ${PROVIDER_WORDS}`);
    else grant.engines = [...new Set(engines as Provider[])];
  }
  for (const role of roles) if (!grant.engines.includes(role.provider)) fail("grant.engines", `「${role.name}」 역할의 엔진(${role.provider})이 빠졌습니다.`);
  if (value.budget !== undefined) {
    const budget = value.budget;
    if (!isObject(budget)) fail("grant.budget", "{ \"maxConcurrent\", \"maxRunsPerDay\", \"maxSteps\", \"expiresAt\" } 모양이어야 합니다.");
    else {
      const count = (key: "maxConcurrent" | "maxRunsPerDay" | "maxSteps", max: number) => {
        if (budget[key] === undefined) return;
        if (!Number.isInteger(budget[key]) || (budget[key] as number) < 1 || (budget[key] as number) > max) fail(`grant.budget.${key}`, `1~${max} 사이의 정수여야 합니다.`);
        else grant.budget[key] = budget[key] as number;
      };
      count("maxConcurrent", DRAFT_LIMITS.maxConcurrent); count("maxRunsPerDay", DRAFT_LIMITS.maxRunsPerDay); count("maxSteps", DRAFT_LIMITS.maxSteps);
      if (budget.expiresAt !== undefined) {
        if (budget.expiresAt !== null && (!Number.isSafeInteger(budget.expiresAt) || (budget.expiresAt as number) <= 0)) fail("grant.budget.expiresAt", "null 또는 시각(밀리초)이어야 합니다.");
        else grant.budget.expiresAt = budget.expiresAt as number | null;
      }
      for (const key of Object.keys(budget)) if (!["maxConcurrent", "maxRunsPerDay", "maxSteps", "expiresAt"].includes(key)) fail(`grant.budget.${key}`, "알 수 없는 칸입니다.");
      // A budget the plan cannot finish under is a plan that stops half-way with a card: refused while it is still a draft.
      if (steps.length > 0 && grant.budget.maxRunsPerDay < steps.length) fail("grant.budget.maxRunsPerDay", `하루에 팀원에게 보내는 요청 수입니다. 단계가 ${steps.length}개이니 ${steps.length} 이상이어야 합니다(되돌림까지 생각하면 ${Math.min(DRAFT_LIMITS.maxRunsPerDay, steps.length * 3)}쯤).`);
      if (steps.length > 0 && grant.budget.maxSteps < steps.length) fail("grant.budget.maxSteps", `끝낼 수 있는 단계 수입니다. 단계가 ${steps.length}개이니 ${steps.length} 이상이어야 합니다.`);
    }
  }
  return grant;
}
