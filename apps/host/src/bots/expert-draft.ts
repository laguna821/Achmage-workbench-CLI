import { INVISIBLE, LINE_BREAKERS_BUT_NEWLINE } from "./text-guard.ts";
import {
  EXPERT_STARTERS, EXPERT_STARTER_LABEL, PROVIDER_LABEL, TALK_FREQUENCIES, TALK_FREQUENCY_LABEL,
  type ExpertDraft, type ExpertMissionDraft, type ExpertStarter, type MissionWake, type ProposalDraft, type ProposalRevision, type Provider,
  type ReadinessItem, type RequestActor, type ScheduleWhen, type TalkFrequency, type Watch,
} from "@workbench/contracts";
import { cleanText, defaultGrant } from "./draft.ts";
import { skillReadiness, type ReadinessFacts } from "./readiness.ts";

// 전문가 만들기 (0.5.7 C4, plan § 2.3 entrance A): the expert part of a `new_expert` proposal. What the creator hands in
// is material from an engine, checked field by field with a Korean line that names the field (as draft.ts does for a
// team); the role note keeps its lines (it is a Markdown file a person reads), every other text is one line. The six
// starters are product text: a pre-filled draft the interview then corrects. The plan a person approves ("전문가 계획")
// is written here too, and readiness by rule (engine, policy, skills, room) — never a model.

export const EXPERT_LIMITS = {
  name: 80, keeps: 400, role: 8_000, model: 80, effort: 40, skills: 8, missions: 5,
  purpose: 600, sources: 10, path: 1_000, url: 500, note: 300, projects: 20, hours: 168,
} as const;

const PROVIDERS: Provider[] = ["claude", "codex", "gemini"];
const WAKES: MissionWake[] = ["schedule", "folder", "hub", "asked"];
const EXPERT_KEYS = new Set(["expertId", "name", "keeps", "role", "provider", "model", "effort", "skills", "missions", "starter", "talkFrequency"]);
const MISSION_KEYS = new Set(["purpose", "sources", "wakeOn", "precheck", "notifyWhen", "autonomy", "reviewAt", "projects", "schedule"]);
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const ID = /^[A-Za-z0-9_-]{1,80}$/;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A Markdown block as it is kept (the role note): scrubbed, no invisible or control characters but line breaks, no frame markers. */
export function cleanBlock(text: string, scrub: (text: string) => string): string {
  return scrub(text)
    .replace(INVISIBLE, "")
    .replace(/\r\n?/g, "\n")
    .replace(LINE_BREAKERS_BUT_NEWLINE, " ")
    .replace(/[<＜﹤](?:\s*[<＜﹤]){2,}/g, "‹‹‹")
    .replace(/[>＞﹥](?:\s*[>＞﹥]){2,}/g, "›››")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Checks the `expert` part of a draft. `mode`: `create` (a new expert: name, keeps, role, at least one mission) or
 * `more` (an existing expert by `expertId`: missions only). Problems go to `fail(path, line)`; null when it cannot be kept.
 */
export function readExpertPart(value: unknown, scrub: (text: string) => string, fail: (path: string, message: string) => void): ExpertDraft | null {
  if (!isObject(value)) { fail("expert", "전문가 계획에는 { \"name\", \"keeps\", \"role\", \"provider\", \"skills\", \"missions\" } 모양의 expert 칸이 있어야 합니다."); return null; }
  const before = { count: 0 };
  const failed = (path: string, message: string) => { before.count += 1; fail(path, message); };
  for (const key of Object.keys(value)) if (!EXPERT_KEYS.has(key)) failed(`expert.${key}`, `알 수 없는 칸입니다. 쓸 수 있는 칸: ${[...EXPERT_KEYS].join(", ")}.`);
  const more = value.expertId !== undefined && value.expertId !== null;
  let expertId: string | undefined;
  if (more) {
    if (typeof value.expertId !== "string" || !ID.test(value.expertId)) failed("expert.expertId", "있는 전문가의 id(영문·숫자, 80자까지)여야 합니다.");
    else expertId = value.expertId;
  }
  const text = (entry: unknown, path: string, limit: number, required: boolean): string | undefined => {
    if (entry === undefined || entry === null || entry === "") { if (required) failed(path, "빠졌습니다."); return undefined; }
    if (typeof entry !== "string") { failed(path, "글자여야 합니다."); return undefined; }
    if (entry.length > limit * 4) { failed(path, `${limit}자까지입니다.`); return undefined; }
    const kept = cleanText(entry, scrub);
    if (kept.length > limit) { failed(path, `${limit}자까지입니다(지금 ${kept.length}자).`); return undefined; }
    if (required && !kept) { failed(path, "비어 있습니다."); return undefined; }
    return kept || undefined;
  };
  const name = text(value.name, "expert.name", EXPERT_LIMITS.name, !more) ?? "";
  const keeps = text(value.keeps, "expert.keeps", EXPERT_LIMITS.keeps, !more) ?? "";
  let role = "";
  if (value.role !== undefined && value.role !== null) {
    if (typeof value.role !== "string") failed("expert.role", "글자(Markdown)여야 합니다.");
    else if (value.role.length > EXPERT_LIMITS.role * 2) failed("expert.role", `역할 노트는 ${EXPERT_LIMITS.role.toLocaleString("ko-KR")}자까지입니다.`);
    else {
      role = cleanBlock(value.role, scrub);
      if (role.length > EXPERT_LIMITS.role) failed("expert.role", `역할 노트는 ${EXPERT_LIMITS.role.toLocaleString("ko-KR")}자까지입니다(지금 ${role.length}자).`);
    }
  } else if (!more) failed("expert.role", "빠졌습니다. 역할 노트(무엇을 맡는지, 말하는 방식, 하지 않는 일)를 써 주세요.");
  let provider: Provider | null = null;
  if (value.provider !== undefined && value.provider !== null) {
    if (!PROVIDERS.includes(value.provider as Provider)) failed("expert.provider", "claude, codex, gemini 중 하나이거나 null(기본 엔진)이어야 합니다.");
    else provider = value.provider as Provider;
  }
  const model = text(value.model, "expert.model", EXPERT_LIMITS.model, false) ?? null;
  const effort = text(value.effort, "expert.effort", EXPERT_LIMITS.effort, false) ?? null;
  const skills: string[] = [];
  if (value.skills !== undefined && value.skills !== null) {
    if (!Array.isArray(value.skills)) failed("expert.skills", "목록([…])이어야 합니다.");
    else if (value.skills.length > EXPERT_LIMITS.skills) failed("expert.skills", `${EXPERT_LIMITS.skills}개까지입니다(지금 ${value.skills.length}개).`);
    else value.skills.forEach((skill, at) => {
      if (typeof skill !== "string" || !SKILL_NAME.test(skill)) failed(`expert.skills[${at}]`, "스킬 이름(영문·숫자·.-_:, 64자까지)이어야 합니다.");
      else if (!skills.includes(skill)) skills.push(skill);
    });
  }
  let starter: ExpertStarter | null = null;
  if (value.starter !== undefined && value.starter !== null) {
    if (!EXPERT_STARTERS.includes(value.starter as ExpertStarter)) failed("expert.starter", `${EXPERT_STARTERS.join(", ")} 중 하나이거나 null이어야 합니다.`);
    else starter = value.starter as ExpertStarter;
  }
  // (0.5.8 52a) How often it speaks first (이야깃거리): one of four words; absent → 부를 때만 when it is made.
  let talkFrequency: TalkFrequency | null = null;
  if (value.talkFrequency !== undefined && value.talkFrequency !== null) {
    if (!TALK_FREQUENCIES.includes(value.talkFrequency as TalkFrequency)) failed("expert.talkFrequency", `${TALK_FREQUENCIES.join(", ")} 중 하나이거나 null(부를 때만)이어야 합니다.`);
    else talkFrequency = value.talkFrequency as TalkFrequency;
  }
  const missions: ExpertMissionDraft[] = [];
  if (!Array.isArray(value.missions)) failed("expert.missions", "상시 임무 목록([…])이어야 합니다(적어도 하나).");
  else if (!value.missions.length) failed("expert.missions", "상시 임무가 적어도 하나 있어야 합니다.");
  else if (value.missions.length > EXPERT_LIMITS.missions) failed("expert.missions", `한 번에 ${EXPERT_LIMITS.missions}개까지입니다(지금 ${value.missions.length}개).`);
  else value.missions.forEach((entry, index) => { const mission = readMission(entry, `expert.missions[${index}]`, scrub, failed); if (mission) missions.push(mission); });
  if (before.count) return null;
  return { ...(expertId ? { expertId } : {}), name, keeps, role, provider, model, effort, skills, missions, starter, ...(talkFrequency ? { talkFrequency } : {}) };
}

function readMission(value: unknown, path: string, scrub: (text: string) => string, fail: (path: string, message: string) => void): ExpertMissionDraft | null {
  if (!isObject(value)) { fail(path, "임무 하나는 { \"purpose\", \"sources\", \"wakeOn\", \"notifyWhen\", \"autonomy\", \"projects\", \"reviewAt\", \"schedule\" } 모양이어야 합니다."); return null; }
  let ok = true;
  const bad = (at: string, message: string) => { ok = false; fail(at, message); };
  for (const key of Object.keys(value)) if (!MISSION_KEYS.has(key)) bad(`${path}.${key}`, "알 수 없는 칸입니다.");
  const purposeRaw = value.purpose;
  const purpose = typeof purposeRaw === "string" ? cleanText(purposeRaw, scrub) : "";
  if (!purpose) bad(`${path}.purpose`, "빠졌습니다. 무엇을 계속 맡는지 한두 문장으로 써 주세요.");
  else if (purpose.length > EXPERT_LIMITS.purpose) bad(`${path}.purpose`, `${EXPERT_LIMITS.purpose}자까지입니다(지금 ${purpose.length}자).`);
  const sources: Watch[] = [];
  if (value.sources !== undefined) {
    if (!Array.isArray(value.sources) || value.sources.length > EXPERT_LIMITS.sources) bad(`${path}.sources`, `읽는 자료는 목록이고 ${EXPERT_LIMITS.sources}개까지입니다.`);
    else value.sources.forEach((source, at) => {
      const where = `${path}.sources[${at}]`;
      if (!isObject(source)) return bad(where, "{ \"kind\": \"folder\" | \"url\" | \"project\" | \"engine_tool\", … } 모양이어야 합니다.");
      if (source.kind === "folder" && typeof source.path === "string" && source.path.trim() && source.path.length <= EXPERT_LIMITS.path && (source.path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(source.path) || source.path.startsWith("~"))) sources.push({ kind: "folder", path: source.path.trim() });
      else if (source.kind === "url" && typeof source.url === "string" && /^https?:\/\//i.test(source.url) && source.url.length <= EXPERT_LIMITS.url) sources.push({ kind: "url", url: source.url.trim() });
      else if (source.kind === "project" && typeof source.workId === "string" && ID.test(source.workId)) sources.push({ kind: "project", workId: source.workId });
      else if (source.kind === "engine_tool" && typeof source.note === "string" && cleanText(source.note, scrub) && source.note.length <= EXPERT_LIMITS.note * 2) sources.push({ kind: "engine_tool", note: cleanText(source.note, scrub).slice(0, EXPERT_LIMITS.note) });
      else bad(where, "폴더(path: 절대 경로), 웹(url: http(s) 주소), 프로젝트(workId), 엔진 도구(note) 중 하나여야 합니다.");
    });
  }
  let wakeOn: MissionWake[] = ["schedule", "asked"];
  if (value.wakeOn !== undefined) {
    if (!Array.isArray(value.wakeOn) || !value.wakeOn.length || value.wakeOn.some((wake) => !WAKES.includes(wake as MissionWake))) bad(`${path}.wakeOn`, "깨어나는 때는 schedule(예약), folder(폴더), hub(외부 사건), asked(부탁) 중에서 하나 이상 고릅니다.");
    else wakeOn = WAKES.filter((wake) => (value.wakeOn as unknown[]).includes(wake));
  }
  let precheck: ExpertMissionDraft["precheck"] = "none";
  if (value.precheck !== undefined) {
    if (value.precheck !== "none" && value.precheck !== "folder_changed" && value.precheck !== "url_changed") bad(`${path}.precheck`, "none, folder_changed, url_changed 중 하나여야 합니다.");
    else precheck = value.precheck;
  }
  if (precheck === "folder_changed" && !sources.some((source) => source.kind === "folder")) bad(`${path}.precheck`, "폴더 변화를 확인하려면 sources에 폴더가 하나 이상 있어야 합니다.");
  if (precheck === "url_changed" && !sources.some((source) => source.kind === "url")) bad(`${path}.precheck`, "웹 페이지 변화를 확인하려면 sources에 웹 주소가 하나 이상 있어야 합니다.");
  let notifyWhen = { minImpact: "medium" as "medium" | "high", note: "" };
  if (value.notifyWhen !== undefined) {
    const given = value.notifyWhen;
    if (!isObject(given) || (given.minImpact !== "medium" && given.minImpact !== "high")) bad(`${path}.notifyWhen`, "{ \"minImpact\": \"medium\" | \"high\", \"note\": 알리는 기준 } 모양이어야 합니다.");
    else {
      const note = typeof given.note === "string" ? cleanText(given.note, scrub) : "";
      if (note.length > EXPERT_LIMITS.note) bad(`${path}.notifyWhen.note`, `${EXPERT_LIMITS.note}자까지입니다.`);
      notifyWhen = { minImpact: given.minImpact, note };
    }
  }
  let autonomy: ExpertMissionDraft["autonomy"] = "read_only";
  if (value.autonomy !== undefined) {
    if (value.autonomy !== "read_only" && value.autonomy !== "draft" && value.autonomy !== "within_grant") bad(`${path}.autonomy`, "read_only(둘러보기: 읽고 알리기만), draft(책상에 초안까지), within_grant(허락 범위 안) 중 하나여야 합니다.");
    else autonomy = value.autonomy;
  }
  let reviewAt: number | null = null;
  if (value.reviewAt !== undefined && value.reviewAt !== null) {
    if (!Number.isSafeInteger(value.reviewAt) || (value.reviewAt as number) <= 0) bad(`${path}.reviewAt`, "다시 검토할 때는 시각(밀리초)이거나 null이어야 합니다.");
    else reviewAt = value.reviewAt as number;
  }
  const projects: string[] = [];
  if (value.projects !== undefined) {
    if (!Array.isArray(value.projects) || value.projects.length > EXPERT_LIMITS.projects || value.projects.some((id) => typeof id !== "string" || !ID.test(id))) bad(`${path}.projects`, `참여 프로젝트는 프로젝트 id 목록이고 ${EXPERT_LIMITS.projects}개까지입니다.`);
    else for (const id of value.projects as string[]) if (!projects.includes(id)) projects.push(id);
  }
  let schedule: ExpertMissionDraft["schedule"] = null;
  if (value.schedule !== undefined && value.schedule !== null) {
    const given = value.schedule;
    const when = isObject(given) ? readWhen(given.when) : null;
    if (!isObject(given) || !when) bad(`${path}.schedule`, "{ \"when\": { \"kind\": \"daily\", \"time\": \"09:00\" } | { \"kind\": \"every\", \"hours\": 24 } | { \"kind\": \"once\", \"at\": 시각 }, \"on\": false } 모양이어야 합니다.");
    else if (given.on !== undefined && typeof given.on !== "boolean") bad(`${path}.schedule.on`, "true 또는 false여야 합니다.");
    else schedule = { when, on: given.on === true };
    if (schedule && !wakeOn.includes("schedule")) bad(`${path}.schedule`, "예약으로 깨우려면 wakeOn에 schedule이 있어야 합니다.");
  }
  if (!ok) return null;
  return { purpose, sources, wakeOn, precheck, notifyWhen, autonomy, reviewAt, projects, ...(schedule ? { schedule } : {}) };
}

function readWhen(value: unknown): ScheduleWhen | null {
  if (!isObject(value)) return null;
  if (value.kind === "daily" && typeof value.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)) return { kind: "daily", time: value.time };
  if (value.kind === "every" && Number.isInteger(value.hours) && (value.hours as number) >= 1 && (value.hours as number) <= EXPERT_LIMITS.hours) return { kind: "every", hours: value.hours as number };
  if (value.kind === "once" && Number.isSafeInteger(value.at) && (value.at as number) > 0) return { kind: "once", at: value.at as number };
  return null;
}

// ── the plan a person reads (전문가 계획) ──────────────────────────────────────────────────────

export const EXPERT_PLAN_HEADING = "전문가 계획";
/** The `###` sections of an expert plan, in order (an empty one says so in words; none is left out). */
export const EXPERT_PLAN_SECTIONS = ["제가 이해한 것", "맡는 일", "읽는 자료", "깨어나는 때", "알리는 기준", "스스로 하는 범위", "참여 프로젝트", "다시 검토할 때", "역할 노트 미리보기", "상시 임무", "허락 범위", "실행 준비 상태", "정할 것"] as const;
export const MISSION_COLUMNS = ["임무", "깨어나는 때", "읽는 자료", "알리는 기준", "스스로 하는 범위", "예약"] as const;
const BASIS = { record: "기록에서 확인", interpretation: "해석", unknown: "아직 모름" } as const;
export const AUTONOMY_WORD = { read_only: "읽고 알리기만(둘러보기)", draft: "책상 폴더에 초안까지", within_grant: "허락 범위 안에서" } as const;
const WAKE_WORD: Record<MissionWake, string> = { schedule: "예약한 때", folder: "지켜보는 폴더가 바뀔 때", hub: "외부 사건이 올 때", asked: "사람이 부를 때" };
const IMPACT_WORD = { medium: "중간 이상", high: "큰 것만" } as const;

const cell = (text: string) => (text.trim() ? text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim() : "—");
const line = (text: string) => text.replace(/\s+/g, " ").trim();
const pad = (value: number) => String(value).padStart(2, "0");
const day = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; };

export function whenWords(when: ScheduleWhen): string {
  if (when.kind === "daily") return `매일 ${when.time}`;
  if (when.kind === "every") return when.hours % 24 === 0 ? (when.hours === 24 ? "하루마다" : `${when.hours / 24}일마다`) : `${when.hours}시간마다`;
  const date = new Date(when.at);
  return `${day(when.at)} ${pad(date.getHours())}:${pad(date.getMinutes())} 한 번`;
}

function sourceWords(source: Watch, work: (id: string) => string | null): string {
  switch (source.kind) {
    case "folder": return `폴더 ${line(source.path)}`;
    case "url": return `웹 ${line(source.url)}`;
    case "project": return `프로젝트 「${line(work(source.workId) ?? "찾지 못한 프로젝트")}」`;
    case "engine_tool": return `엔진의 도구: ${line(source.note)}`;
  }
}

export type ExpertPlanNames = { work?: (id: string) => string | null; expert?: (id: string) => string | null; number?: number };

/** A `new_expert` revision as Markdown (전문가 계획): fixed sections, no ids a person cannot use, the role note quoted. */
export function expertPlanMarkdown(revision: Pick<ProposalRevision, "title" | "why" | "understanding" | "grant" | "readiness" | "openQuestions" | "expert">, names: ExpertPlanNames = {}): string {
  const expert = revision.expert;
  const work = (id: string) => names.work?.(id) ?? null;
  const missions = expert?.missions ?? [];
  const out: string[] = [`## ${EXPERT_PLAN_HEADING}`, ""];
  const existing = expert?.expertId ? names.expert?.(expert.expertId) ?? null : null;
  out.push(`**${cell(revision.title)}**${names.number ? ` · 판 ${names.number}` : ""}${expert?.expertId ? ` · 전문가 「${line(existing ?? expert.name ?? "있는 전문가")}」에게 임무 더하기` : ""}`);
  if (revision.why.trim()) out.push("", line(revision.why));
  const section = (index: number) => out.push("", `### ${EXPERT_PLAN_SECTIONS[index]}`);
  const perMission = (pick: (mission: ExpertMissionDraft) => string) => {
    if (!missions.length) out.push("- 아직 정한 상시 임무가 없습니다.");
    else if (missions.length === 1) out.push(`- ${pick(missions[0]!)}`);
    else missions.forEach((mission, index) => out.push(`- 임무 ${index + 1}: ${pick(mission)}`));
  };

  section(0);
  if (!revision.understanding.length) out.push("- 아직 적은 것이 없습니다.");
  for (const sentence of revision.understanding) out.push(`- [${BASIS[sentence.basis]}] ${line(sentence.text)}`);

  section(1);
  if (expert?.expertId) out.push(`있는 전문가 「${line(existing ?? expert.name ?? "")}」에게 상시 임무를 더합니다. 이름, 역할 노트, 엔진은 그대로입니다.`);
  else if (expert) {
    out.push(`- 이름: ${line(expert.name) || "아직 정하지 않았습니다"}`);
    out.push(`- 맡는 일: ${line(expert.keeps) || "아직 정하지 않았습니다"}`);
    out.push(`- 엔진: ${expert.provider ? PROVIDER_LABEL[expert.provider] ?? expert.provider : "기본 엔진"}${expert.model ? ` · 모델 ${line(expert.model)}` : ""}${expert.effort ? ` · 추론 ${line(expert.effort)}` : ""}`);
    out.push(`- 스킬: ${expert.skills.length ? expert.skills.join(", ") : "없음"}`);
    // (0.5.8 52a) The question the creator asks with a recommended answer: how often it speaks first. Approving the plan decides it.
    out.push(`- 먼저 말 거는 빈도(이야깃거리): ${TALK_FREQUENCY_LABEL[expert.talkFrequency ?? "on_call"]}${expert.talkFrequency ? "" : ` — 권장: ${TALK_FREQUENCY_LABEL[TALK_RECOMMENDED]}`} (고를 수 있는 것: ${TALK_FREQUENCIES.map((entry) => TALK_FREQUENCY_LABEL[entry]).join(" / ")}). 답하지 않은 이야깃거리는 사흘 뒤 사라집니다.`);
  } else out.push("아직 정하지 않았습니다.");

  section(2);
  perMission((mission) => (mission.sources?.length ? mission.sources.map((source) => sourceWords(source, work)).join(", ") : "따로 정한 자료 없음(부탁받은 것만)"));
  section(3);
  perMission((mission) => [...(mission.wakeOn ?? []).map((wake) => wake === "schedule" && mission.schedule ? `예약(${whenWords(mission.schedule.when)})` : WAKE_WORD[wake]), mission.precheck === "folder_changed" ? "폴더가 바뀌지 않았으면 엔진을 부르지 않음" : mission.precheck === "url_changed" ? "웹 페이지가 바뀌지 않았으면 엔진을 부르지 않음" : ""].filter(Boolean).join(", "));
  section(4);
  perMission((mission) => `영향이 ${IMPACT_WORD[mission.notifyWhen?.minImpact ?? "medium"]}인 사안${mission.notifyWhen?.note ? ` — ${line(mission.notifyWhen.note)}` : ""}`);
  section(5);
  perMission((mission) => AUTONOMY_WORD[mission.autonomy ?? "read_only"]);
  section(6);
  const projects = [...new Set(missions.flatMap((mission) => mission.projects ?? []))];
  if (!projects.length) out.push("- 정한 프로젝트가 없습니다(필요할 때 프로젝트 팀에 빌려 줄 수 있습니다).");
  for (const id of projects) out.push(`- 「${line(work(id) ?? "찾지 못한 프로젝트")}」`);
  section(7);
  perMission((mission) => (mission.reviewAt ? `${day(mission.reviewAt)}에 다시 봅니다` : "정하지 않음"));

  section(8);
  if (expert?.expertId) out.push("있는 역할 노트를 그대로 씁니다.");
  else if (expert?.role.trim()) for (const raw of expert.role.split("\n")) out.push(raw.trim() ? `> ${raw}` : ">");
  else out.push("아직 쓰지 않았습니다.");

  section(9);
  if (!missions.length) out.push("아직 정한 상시 임무가 없습니다.");
  else {
    out.push(`| ${MISSION_COLUMNS.join(" | ")} |`, `|${" --- |".repeat(MISSION_COLUMNS.length)}`);
    for (const mission of missions) {
      const wakes = (mission.wakeOn ?? []).map((wake) => WAKE_WORD[wake]).join(", ");
      const reads = (mission.sources ?? []).map((source) => sourceWords(source, work)).join(", ");
      const schedule = mission.schedule ? `${whenWords(mission.schedule.when)} · ${mission.schedule.on ? "켜고 시작" : "꺼 두고 시작"}` : "없음";
      out.push(`| ${[mission.purpose, wakes, reads, `${IMPACT_WORD[mission.notifyWhen?.minImpact ?? "medium"]}${mission.notifyWhen?.note ? `: ${mission.notifyWhen.note}` : ""}`, AUTONOMY_WORD[mission.autonomy ?? "read_only"], schedule].map(cell).join(" | ")} |`);
    }
  }

  section(10);
  if (!missions.some((mission) => mission.autonomy === "within_grant")) out.push("- 허락 범위 안에서 하는 임무가 없습니다. 둘러보기(읽기만)와 초안은 게이트웨이가 정한 좁은 범위로 돕니다.");
  else {
    const grant = revision.grant;
    out.push(`- 파일 쓰기: ${grant.files.write === "project" ? "전문가의 자리(책상) 안에서만" : grant.files.write.length ? `이 폴더만: ${grant.files.write.map(line).join(", ")}` : "하지 않음"}`);
    out.push(`- 묻지 않고 실행할 명령: ${grant.commands.allow.length ? grant.commands.allow.map(line).join(", ") : "없음"}`);
    out.push(`- 인터넷: ${grant.network.fetch === "none" ? "쓰지 않음" : grant.network.fetch === "read" ? "읽기만" : `이 주소만 읽기: ${grant.network.fetch.map(line).join(", ")}`}`);
    out.push("- 바깥으로 보내는 일(메일 · 메시지 · 게시 · 구매 · 밖의 파일 지우기): 하지 않음 — 보낼 글은 사람에게 보여 주고, 보내는 것은 사람"); // 0.5.8 53b (C4)
  }
  out.push("- 일은 늘 전문가의 자리에서 하고, 사람이 승인하지 않은 일은 하지 않습니다. 사안은 알리기만 하고 프로젝트는 사람이 정합니다.");

  section(11);
  const failed = revision.readiness.filter((item) => !item.ok);
  if (!revision.readiness.length) out.push("- 아직 점검하지 않았습니다.");
  else if (!failed.length) out.push("- 모두 됨");
  for (const item of revision.readiness) {
    if (item.ok) out.push(`- 됨: ${line(item.label)}${item.id !== "room" && item.detail ? ` (${line(item.detail)})` : ""}`);
    else out.push(`- 안 됨: ${line(item.label)}${item.detail ? ` — ${line(item.detail)}` : ""}${item.fix ? ` → 고치는 길: ${line(item.fix)}` : ""}`);
  }

  section(12);
  if (!revision.openQuestions.length) out.push("- 정할 것이 없습니다.");
  for (const question of revision.openQuestions) {
    if (question.answer) out.push(`- (답함) ${line(question.text)} → ${line(question.answer)}${question.answeredBy === "person" ? "" : question.answeredBy === "record" ? " (기록에서 확인)" : " (대화에서 받은 답)"}`);
    else out.push(`- ${line(question.text)}${question.recommended ? ` 권장: ${line(question.recommended)}.` : ""}${question.choices?.length ? ` 고를 것: ${question.choices.map(line).join(" / ")}` : ""}`);
  }
  return `${out.join("\n")}\n`;
}

// ── readiness (rule) ───────────────────────────────────────────────────────────────────────────

/** 실행 준비 상태 of an expert plan: engine installed and signed in, takes an expert's requests, skills, room. */
export async function checkExpertReadiness(draft: Pick<ProposalDraft, "expert">, facts: ReadinessFacts, defaultProvider: Provider): Promise<ReadinessItem[]> {
  const items: ReadinessItem[] = [];
  const expert = draft.expert;
  if (!expert) return [{ id: "plan", label: "전문가 계획", ok: false, detail: "전문가가 아직 정해지지 않았습니다", fix: "크리에이터와 대화를 이어 가 주세요." }];
  if (!expert.missions.length) items.push({ id: "plan", label: "상시 임무", ok: false, detail: "상시 임무가 아직 없습니다", fix: "크리에이터와 대화를 이어 가 임무를 정해 주세요." });
  const provider = expert.provider ?? defaultProvider;
  const label = PROVIDER_LABEL[provider] ?? provider;
  if (!expert.expertId) {
    const status = facts.engine(provider);
    if (!status || !status.installed) items.push({ id: `engine:${provider}`, label: `${label} 설치·로그인`, ok: false, detail: `${label}가 설치되어 있지 않습니다`, fix: `설정 › AI 엔진에서 ${label}를 설치하거나, 계획의 엔진을 바꿔 주세요.` });
    else if (status.loggedIn === false) items.push({ id: `engine:${provider}`, label: `${label} 설치·로그인`, ok: false, detail: `${label}에 로그인되어 있지 않습니다`, fix: `설정 › AI 엔진에서 ${label}에 로그인해 주세요.` });
    else items.push({ id: `engine:${provider}`, label: `${label} 설치·로그인`, ok: true, detail: status.loggedIn === null ? "로그인 상태는 첫 요청 때 확인합니다" : null, fix: null });
    const actor: RequestActor = { kind: "expert", expertId: "readiness" };
    const refusal = facts.refuses(provider, actor);
    items.push(refusal
      ? { id: `policy:${provider}`, label: `${label}가 전문가의 자동 요청 받기`, ok: false, detail: refusal, fix: `계획의 엔진을 바꾸거나, 설정 › AI 엔진에서 ${label}가 자동 요청을 받게 해 주세요.` }
      : { id: `policy:${provider}`, label: `${label}가 전문가의 자동 요청 받기`, ok: true, detail: null, fix: null });
    const sightings = expert.skills.length ? await facts.skills(null) : [];
    for (const name of expert.skills) {
      const skill = skillReadiness(name, provider, sightings, facts, null);
      items.push(skill.state === "ready"
        ? { id: `skill:${name}`, label: `스킬 ${name}`, ok: true, detail: null, fix: null }
        : { id: `skill:${name}`, label: `스킬 ${name}`, ok: false, detail: skill.note, fix: `설정 › 스킬에서 「${name}」 스킬을 가져오거나 켜 주세요. 없어도 전문가는 만들어집니다.` });
    }
  }
  const scheduled = expert.missions.filter((mission) => mission.schedule);
  if (scheduled.length) items.push({ id: "schedules", label: "예약", ok: true, detail: scheduled.some((mission) => mission.schedule?.on) ? "켜고 시작하는 예약은 준비가 모두 됐을 때만 켭니다" : "예약은 꺼 둔 채 만들고, 전문가 화면에서 켭니다", fix: null });
  const room = facts.room();
  items.push(room.pressure
    ? { id: "room", label: "동시에 돌릴 여유", ok: false, detail: "메모리가 모자라 새 일을 시작하지 않고 있습니다", fix: "쓰지 않는 대화나 프로그램을 닫은 뒤 다시 확인해 주세요." }
    : { id: "room", label: "동시에 돌릴 여유", ok: true, detail: `지금 ${room.running}개 실행 중 · 한 번에 ${room.limit}개까지`, fix: null });
  return items;
}

// ── the six starters (product text) ────────────────────────────────────────────────────────────

/** The version of the starters' text (tests pin it; a change of the words is a new version). */
export const EXPERT_STARTERS_VERSION = 1;

type StarterText = { name: string; keeps: string; role: string; purpose: string; reads: string; notify: string; time: string; question: { id: string; text: string; recommended: string; choices: string[] } };

const ROLE_TAIL = "\n\n## 말하는 방식\n- 짧고 쉬운 문장으로 씁니다. 확인한 것과 짐작한 것을 나눠 씁니다.\n- 근거(문서 이름, 대화 이름, 주소)를 함께 적습니다.\n\n## 하지 않는 일\n- 메일 · 메시지를 보내거나 게시하지 않습니다.\n- 원본 파일을 고치지 않고, 정리는 책상 폴더에 초안으로 남깁니다.\n- 사람이 정하지 않은 것을 정했다고 쓰지 않습니다.";

const STARTER_TEXT: Record<ExpertStarter, StarterText> = {
  research: {
    name: "연구 전문가", keeps: "내 연구 주제의 새 문헌을 따라가고, 기존 노트와 비교해 먼저 읽을 것과 연구 질문 후보를 알립니다.",
    role: "# 연구 전문가\n\n## 맡는 일\n- 내 연구 주제의 새 논문과 발표를 따라갑니다.\n- 기존 노트와 비교해 먼저 읽을 것, 다른 주장, 연구 질문 후보를 골라 알립니다.",
    purpose: "새로 나온 문헌을 기존 노트와 비교해, 먼저 읽을 것과 연구 질문 후보를 알린다.", reads: "논문 PDF를 모아 두는 폴더", notify: "기존 노트와 다른 주장이나 꼭 읽을 논문", time: "09:00",
    question: { id: "weight", text: "당분간 새 연구 질문 찾기와 핵심 문헌 공부 중 어디에 무게를 둘까요?", recommended: "핵심 문헌 공부", choices: ["새 연구 질문 찾기", "핵심 문헌 공부", "반반"] },
  },
  admin: {
    name: "문서 · 행정 담당", keeps: "학과와 학교의 공문 · 양식 · 마감을 따라가고, 해야 할 일과 기한을 알립니다.",
    role: "# 문서 · 행정 담당\n\n## 맡는 일\n- 공문, 양식, 회의록에서 내가 해야 할 일과 기한을 찾습니다.\n- 서류 초안을 책상 폴더에 만들어 두고 알립니다.",
    purpose: "새로 받은 공문과 양식에서 해야 할 일과 기한을 찾아 알린다.", reads: "공문과 양식을 모아 두는 폴더", notify: "일주일 안에 기한이 오는 일", time: "08:30",
    question: { id: "drafts", text: "서류 초안까지 만들어 둘까요, 할 일과 기한만 알릴까요?", recommended: "할 일과 기한만 알리기", choices: ["할 일과 기한만 알리기", "초안까지 만들어 두기"] },
  },
  journal: {
    name: "학술지 편집 담당", keeps: "학술지의 투고 · 심사 · 발간 일정을 따라가고, 늦어지는 것과 정할 것을 알립니다.",
    role: "# 학술지 편집 담당\n\n## 맡는 일\n- 투고 현황, 심사 진행, 발간 일정을 따라갑니다.\n- 늦어지는 심사와 편집위원회가 정할 것을 정리해 알립니다.",
    purpose: "투고와 심사 현황을 살펴 늦어지는 것과 편집위원회가 정할 것을 알린다.", reads: "투고 · 심사 기록을 모아 두는 폴더", notify: "기한을 넘긴 심사나 정할 것이 생긴 원고", time: "09:30",
    question: { id: "cadence", text: "현황은 얼마나 자주 살펴볼까요?", recommended: "매일 아침", choices: ["매일 아침", "일주일에 한 번", "부를 때만"] },
  },
  teaching: {
    name: "강의 준비 담당", keeps: "이번 학기 강의의 자료와 일정을 따라가고, 다음 주 준비할 것을 알립니다.",
    role: "# 강의 준비 담당\n\n## 맡는 일\n- 강의 계획과 자료 폴더를 보고 다음 주 준비할 것을 정리합니다.\n- 학생 질문과 과제에서 되풀이되는 것을 모아 알립니다.",
    purpose: "강의 자료와 일정을 살펴 다음 주에 준비할 것을 알린다.", reads: "강의 자료 폴더", notify: "다음 주 수업에 빠진 자료나 바뀐 일정", time: "18:00",
    question: { id: "scope", text: "슬라이드 초안까지 만들어 둘까요, 준비할 것 목록만 알릴까요?", recommended: "준비할 것 목록만", choices: ["준비할 것 목록만", "슬라이드 초안까지"] },
  },
  development: {
    name: "개발 담당", keeps: "내 프로그램 저장소의 변경과 문제를 따라가고, 고칠 것과 확인할 것을 알립니다.",
    role: "# 개발 담당\n\n## 맡는 일\n- 저장소의 새 변경과 실패한 검사를 살펴봅니다.\n- 고칠 것과 사람이 확인할 것을 나눠 알립니다.",
    purpose: "저장소의 새 변경과 실패한 검사를 살펴 고칠 것과 확인할 것을 알린다.", reads: "프로그램 저장소 폴더", notify: "실패한 검사나 되돌려야 할 변경", time: "10:00",
    question: { id: "fix", text: "고치는 초안까지 책상에 만들어 둘까요, 알리기만 할까요?", recommended: "알리기만", choices: ["알리기만", "고치는 초안까지"] },
  },
  secretary: {
    name: "비서", keeps: "일정과 할 일을 따라가고, 오늘과 이번 주에 챙길 것을 짧게 알립니다.",
    role: "# 비서\n\n## 맡는 일\n- 일정, 할 일, 프로젝트 노트의 다음 단계를 보고 오늘 챙길 것을 정리합니다.\n- 겹치는 일정과 놓칠 수 있는 기한을 먼저 알립니다.",
    purpose: "일정과 할 일을 살펴 오늘과 이번 주에 챙길 것을 짧게 알린다.", reads: "할 일과 일정을 적어 두는 폴더", notify: "오늘이나 내일 기한인 일, 겹치는 일정", time: "08:00",
    question: { id: "time", text: "아침 몇 시에 알려 드릴까요?", recommended: "08:00", choices: ["07:30", "08:00", "09:00"] },
  },
};

/** (0.5.8 52a) The recommended answer to "how often does it speak first": once a week — an invitation, not a duty. */
export const TALK_RECOMMENDED: TalkFrequency = "weekly";

/** One starter as a draft: the expert, its first mission (read-only, a daily schedule kept off), one question with a recommended answer. */
export function starterDraft(starter: ExpertStarter, provider: Provider | null = null): ProposalDraft {
  const text = STARTER_TEXT[starter];
  return {
    kind: "new_expert", targetWorkId: null,
    title: `${text.name} 만들기`,
    why: `「${EXPERT_STARTER_LABEL[starter]}」 견본에서 시작했습니다. 대화에서 고치면 새 판이 됩니다.`,
    understanding: [{ text: `견본의 맡는 일: ${text.keeps}`, basis: "interpretation", evidence: [] }, { text: `읽을 자료(${text.reads})의 실제 위치는 아직 모릅니다.`, basis: "unknown", evidence: [] }],
    goal: text.keeps, doneCriteria: [], properties: {}, roles: [], steps: [],
    grant: { ...defaultGrant([], []), engines: provider ? [provider] : [] },
    openQuestions: [{ ...text.question }],
    expert: {
      name: text.name, keeps: text.keeps, role: `${text.role}${ROLE_TAIL}`, provider, model: null, effort: null, skills: [], starter, talkFrequency: TALK_RECOMMENDED,
      missions: [{
        purpose: text.purpose, sources: [], wakeOn: ["schedule", "asked"], precheck: "none",
        notifyWhen: { minImpact: "medium", note: text.notify }, autonomy: "read_only", reviewAt: null, projects: [],
        schedule: { when: { kind: "daily", time: text.time }, on: false },
      }],
    },
  };
}

/** What a starter is, in one line (the sheet and the creator's first request). */
export const starterLine = (starter: ExpertStarter) => `${EXPERT_STARTER_LABEL[starter]}: ${STARTER_TEXT[starter].keeps}`;
