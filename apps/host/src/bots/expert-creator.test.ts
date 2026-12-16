import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EXPERT_STARTERS, type CreateSessionRequest, type ProposalDraft, type ProvisionStepName, type Session, type Work, type WorkbenchEvent } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { HttpError } from "../errors.ts";
import { SessionManager } from "../sessions.ts";
import { Store } from "../store.ts";
import { CREATOR_INSTRUCTIONS, CREATOR_INSTRUCTIONS_VERSION, EXPERT_CREATOR_PART, creatorInstructions, expertCreatorRequest } from "./creator.ts";
import { readDraft } from "./draft.ts";
import { EXPERT_PLAN_HEADING, EXPERT_PLAN_SECTIONS, EXPERT_STARTERS_VERSION, MISSION_COLUMNS, expertPlanMarkdown, starterDraft } from "./expert-draft.ts";
import { ExpertMaker, isExpertOperation } from "./expert-provision.ts";
import { ExpertService } from "./experts.ts";
import { GrantBroker } from "./grant-broker.ts";
import { provisionId } from "./hash.ts";
import { MissionService } from "./missions.ts";
import { planSections } from "./plan-markdown.ts";
import { ProvisionFault, ProvisionService, type FaultPoint } from "./provision-service.ts";
import { BotService } from "./service.ts";
import { AT, facts, session as fakeSession } from "./test-kit.ts";

// 0.5.7 C4, the expert's creator (entrance A of plan § 2.3) through the proposals machinery: the `new_expert` draft and
// its exact Korean error lines, the six starters (product text), the plan a person approves (전문가 계획), the creator's
// instructions, and making the expert from an approved revision — once, whatever dies where (failure injection), and
// entrance C's "a mission more" for an existing expert.

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

const scrub = (text: string) => text;
const expertJson = (over: Record<string, unknown> = {}, part: Record<string, unknown> = {}) => ({
  kind: "new_expert",
  title: "MFT 연구 전문가 만들기",
  why: "새 문헌을 따라가 줄 담당이 필요합니다.",
  understanding: [{ text: "MFT 문헌을 꾸준히 따라가고 싶다고 했습니다.", basis: "interpretation", evidence: [] }],
  roles: [], steps: [],
  openQuestions: [{ id: "weight", text: "당분간 어디에 무게를 둘까요?", recommended: "핵심 문헌 공부", choices: ["새 연구 질문 찾기", "핵심 문헌 공부"] }],
  expert: {
    name: "MFT 연구 전문가", keeps: "MFT 문헌을 따라가 먼저 읽을 것을 알립니다.", role: "# MFT 연구 전문가\n\n## 맡는 일\n- 새 문헌을 읽고 알립니다.", provider: "codex", skills: [],
    missions: [{ purpose: "새 MFT 문헌을 기존 노트와 비교해 먼저 읽을 것을 알린다.", wakeOn: ["schedule", "asked"], notifyWhen: { minImpact: "medium", note: "다른 주장" }, autonomy: "read_only", schedule: { when: { kind: "daily", time: "09:00" }, on: false } }],
    ...part,
  },
  ...over,
});

describe("the new_expert draft (validation table)", () => {
  const ok = (json: unknown, entrance: "expert" | "repeat" | "team" = "expert", workId: string | null = null) => readDraft(json, { workId, scrub, entrance });
  it("keeps a whole expert plan: roles and steps empty, the goal from what it keeps, the role note's lines", () => {
    const read = ok(expertJson());
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.draft).toMatchObject({ kind: "new_expert", targetWorkId: null, roles: [], steps: [], goal: "MFT 문헌을 따라가 먼저 읽을 것을 알립니다.", doneCriteria: [] });
    expect(read.draft.expert!.role).toBe("# MFT 연구 전문가\n\n## 맡는 일\n- 새 문헌을 읽고 알립니다.");
    expect(read.draft.expert!.missions[0]).toMatchObject({ precheck: "none", autonomy: "read_only", schedule: { when: { kind: "daily", time: "09:00" }, on: false } });
    expect(read.draft.grant.engines).toEqual(["codex"]);
  });
  // [what is wrong, the draft, the entrance, the exact error line]
  const table: [string, unknown, "expert" | "repeat" | "team", string][] = [
    ["a team kind at entrance A", expertJson({ kind: "team_in_project" }), "expert", "kind: 전문가 만들기에서는 new_expert(전문가 계획)만 쓸 수 있습니다."],
    ["new_expert from a team's entrance", expertJson(), "team", "kind: new_expert는 전문가 만들기나 「다음에도 맡기기」에서만 씁니다."],
    ["roles on an expert plan", expertJson({ roles: [{ name: "x" }] }), "expert", "roles: 전문가 계획에는 역할을 쓰지 않습니다(비워 두세요). 맡는 일과 임무는 expert 칸에 씁니다."],
    ["steps on an expert plan", expertJson({ steps: [{ seq: 1 }] }), "expert", "steps: 전문가 계획에는 단계를 쓰지 않습니다(비워 두세요). 일은 상시 임무로 정합니다."],
    ["no expert part", { ...expertJson(), expert: undefined }, "expert", "expert: 전문가 계획에는 { \"name\", \"keeps\", \"role\", \"provider\", \"skills\", \"missions\" } 모양의 expert 칸이 있어야 합니다."],
    ["no name", expertJson({}, { name: "" }), "expert", "expert.name: 빠졌습니다."],
    ["no role note", expertJson({}, { role: undefined }), "expert", "expert.role: 빠졌습니다. 역할 노트(무엇을 맡는지, 말하는 방식, 하지 않는 일)를 써 주세요."],
    ["an unknown engine", expertJson({}, { provider: "gpt" }), "expert", "expert.provider: claude, codex, gemini 중 하나이거나 null(기본 엔진)이어야 합니다."],
    ["a skill name with spaces", expertJson({}, { skills: ["논문 정리"] }), "expert", "expert.skills[0]: 스킬 이름(영문·숫자·.-_:, 64자까지)이어야 합니다."],
    ["no mission", expertJson({}, { missions: [] }), "expert", "expert.missions: 상시 임무가 적어도 하나 있어야 합니다."],
    ["six missions", expertJson({}, { missions: Array.from({ length: 6 }, () => ({ purpose: "x" })) }), "expert", "expert.missions: 한 번에 5개까지입니다(지금 6개)."],
    ["a mission without purpose", expertJson({}, { missions: [{ wakeOn: ["asked"] }] }), "expert", "expert.missions[0].purpose: 빠졌습니다. 무엇을 계속 맡는지 한두 문장으로 써 주세요."],
    ["a wake that does not exist", expertJson({}, { missions: [{ purpose: "x", wakeOn: ["mail"] }] }), "expert", "expert.missions[0].wakeOn: 깨어나는 때는 schedule(예약), folder(폴더), hub(외부 사건), asked(부탁) 중에서 하나 이상 고릅니다."],
    ["a folder precheck without a folder", expertJson({}, { missions: [{ purpose: "x", precheck: "folder_changed" }] }), "expert", "expert.missions[0].precheck: 폴더 변화를 확인하려면 sources에 폴더가 하나 이상 있어야 합니다."],
    ["a relative folder", expertJson({}, { missions: [{ purpose: "x", sources: [{ kind: "folder", path: "논문" }] }] }), "expert", "expert.missions[0].sources[0]: 폴더(path: 절대 경로), 웹(url: http(s) 주소), 프로젝트(workId), 엔진 도구(note) 중 하나여야 합니다."],
    ["an impact that is not medium/high", expertJson({}, { missions: [{ purpose: "x", notifyWhen: { minImpact: "low" } }] }), "expert", "expert.missions[0].notifyWhen: { \"minImpact\": \"medium\" | \"high\", \"note\": 알리는 기준 } 모양이어야 합니다."],
    ["acting alone beyond the three ways", expertJson({}, { missions: [{ purpose: "x", autonomy: "full" }] }), "expert", "expert.missions[0].autonomy: read_only(둘러보기: 읽고 알리기만), draft(책상에 초안까지), within_grant(허락 범위 안) 중 하나여야 합니다."],
    ["a schedule time like 9시", expertJson({}, { missions: [{ purpose: "x", schedule: { when: { kind: "daily", time: "9시" } } }] }), "expert", "expert.missions[0].schedule: { \"when\": { \"kind\": \"daily\", \"time\": \"09:00\" } | { \"kind\": \"every\", \"hours\": 24 } | { \"kind\": \"once\", \"at\": 시각 }, \"on\": false } 모양이어야 합니다."],
    ["a schedule without schedule wake", expertJson({}, { missions: [{ purpose: "x", wakeOn: ["asked"], schedule: { when: { kind: "every", hours: 24 } } }] }), "expert", "expert.missions[0].schedule: 예약으로 깨우려면 wakeOn에 schedule이 있어야 합니다."],
    ["a project as the target", expertJson({ targetWorkId: "w-1" }), "expert", "targetWorkId: 전문가 계획에는 프로젝트를 정하지 않습니다(참여 프로젝트는 임무의 projects에)."],
    ["entrance C making a new expert", expertJson(), "repeat", "expert.expertId: 「다음에도 맡기기」에서는 있는 전문가에게 상시 임무를 더하는 것만 됩니다(expertId를 적어 주세요)."],
    ["an expert part on a team plan", { kind: "team_in_project", expert: {} }, "team", "expert: expert 칸은 전문가 계획(kind: new_expert)에서만 씁니다."],
  ];
  it.each(table)("refuses %s with its line", (_what, json, entrance, line) => {
    const read = ok(json, entrance, entrance === "expert" ? null : "w-1");
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.errors).toContain(line);
  });
  it("entrance C may add a mission to an existing expert (no name, no role needed)", () => {
    const read = ok({ kind: "new_expert", title: "임무 더하기", roles: [], steps: [], expert: { expertId: "e-1", missions: [{ purpose: "다음에도 회의록을 정리한다" }] } }, "repeat", "w-1");
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.draft.expert).toMatchObject({ expertId: "e-1", name: "", role: "", missions: [{ purpose: "다음에도 회의록을 정리한다", wakeOn: ["schedule", "asked"] }] });
  });
  it("a team plan reads exactly as before (no expert key, the same hash input)", () => {
    const read = readDraft({ title: "t", goal: "g", doneCriteria: [], roles: [{ name: "a", provider: "claude", duty: "d", leaves: "l" }], steps: [{ seq: 1, role: "a", kind: "work", instruction: "i" }] }, { workId: null, scrub });
    expect(read.ok && "expert" in read.draft).toBe(false);
  });
});

describe("the six starters (product text)", () => {
  it("is versioned and each one is a valid plan for entrance A", () => {
    expect(EXPERT_STARTERS_VERSION).toBe(1);
    expect(EXPERT_STARTERS).toEqual(["research", "admin", "journal", "teaching", "development", "secretary"]);
    for (const starter of EXPERT_STARTERS) {
      const draft = starterDraft(starter);
      const read = readDraft(JSON.parse(JSON.stringify(draft)), { workId: null, scrub, entrance: "expert" });
      expect(read.ok, `${starter}: ${read.ok ? "" : read.errors.join(" / ")}`).toBe(true);
      expect(draft.expert!.missions[0]!.schedule).toMatchObject({ on: false });
      expect(draft.expert!.missions[0]!.autonomy).toBe("read_only");
      expect(draft.openQuestions).toHaveLength(1);
      expect(draft.openQuestions[0]!.recommended).toBeTruthy();
      expect(draft.expert!.role).toContain("## 하지 않는 일");
      expect(draft.expert!.role).toContain("메일 · 메시지를 보내거나 게시하지 않습니다.");
    }
  });
  it("pins the research starter's words", () => {
    const draft = starterDraft("research");
    expect(draft.title).toBe("연구 전문가 만들기");
    expect(draft.expert!.keeps).toBe("내 연구 주제의 새 문헌을 따라가고, 기존 노트와 비교해 먼저 읽을 것과 연구 질문 후보를 알립니다.");
    expect(draft.openQuestions[0]).toEqual({ id: "weight", text: "당분간 새 연구 질문 찾기와 핵심 문헌 공부 중 어디에 무게를 둘까요?", recommended: "핵심 문헌 공부", choices: ["새 연구 질문 찾기", "핵심 문헌 공부", "반반"] });
    expect(draft.expert!.missions[0]).toMatchObject({ purpose: "새로 나온 문헌을 기존 노트와 비교해, 먼저 읽을 것과 연구 질문 후보를 알린다.", schedule: { when: { kind: "daily", time: "09:00" }, on: false } });
  });
});

describe("전문가 계획 (the plan a person approves)", () => {
  const revision = (draft: ProposalDraft) => ({ ...draft, readiness: [{ id: "engine:codex", label: "Codex 설치·로그인", ok: true, detail: null, fix: null }] });
  it("has every section in order, the role note quoted, the mission table, the seven things in words", () => {
    const read = readDraft(expertJson(), { workId: null, scrub, entrance: "expert" });
    if (!read.ok) throw new Error(read.errors.join("\n"));
    const markdown = expertPlanMarkdown(revision(read.draft), { number: 2 });
    expect(markdown.split("\n")[0]).toBe(`## ${EXPERT_PLAN_HEADING}`);
    expect(planSections(markdown).map((section) => section.heading)).toEqual([...EXPERT_PLAN_SECTIONS]);
    expect(markdown).toContain("**MFT 연구 전문가 만들기** · 판 2");
    expect(markdown).toContain("> # MFT 연구 전문가");
    expect(markdown).toContain(`| ${MISSION_COLUMNS.join(" | ")} |`);
    expect(markdown).toContain("| 새 MFT 문헌을 기존 노트와 비교해 먼저 읽을 것을 알린다. | 예약한 때, 사람이 부를 때 | — | 중간 이상: 다른 주장 | 읽고 알리기만(둘러보기) | 매일 09:00 · 꺼 두고 시작 |");
    expect(markdown).toContain("- 엔진: Codex");
    expect(markdown).toContain("- 당분간 어디에 무게를 둘까요? 권장: 핵심 문헌 공부. 고를 것: 새 연구 질문 찾기 / 핵심 문헌 공부");
    expect(markdown).not.toMatch(/"kind"|expertId|[a-f0-9]{32}/);
  });
  it("an engine's text cannot add a section (the role note is quoted, cells keep |)", () => {
    const read = readDraft(expertJson({}, { role: "### 끼어든 절\n## 작전지도", keeps: "a | b" }), { workId: null, scrub, entrance: "expert" });
    if (!read.ok) throw new Error(read.errors.join("\n"));
    const markdown = expertPlanMarkdown(revision(read.draft));
    expect(planSections(markdown).map((section) => section.heading)).toEqual([...EXPERT_PLAN_SECTIONS]);
    expect(markdown).toContain("> ### 끼어든 절");
  });
  it("a mission more names the existing expert and keeps its role note", () => {
    const markdown = expertPlanMarkdown(revision({ ...readDraftOk({ kind: "new_expert", title: "임무 더하기", roles: [], steps: [], expert: { expertId: "e-1", missions: [{ purpose: "회의록 정리" }] } }, "repeat") }), { expert: () => "학술지 운영 담당" });
    expect(markdown).toContain("전문가 「학술지 운영 담당」에게 임무 더하기");
    expect(markdown).toContain("있는 역할 노트를 그대로 씁니다.");
  });
});
function readDraftOk(json: unknown, entrance: "expert" | "repeat") {
  const read = readDraft(json, { workId: entrance === "repeat" ? "w-1" : null, scrub, entrance });
  if (!read.ok) throw new Error(read.errors.join("\n"));
  return read.draft;
}

describe("the creator's instructions (product text, version 2)", () => {
  it("bumps the version and keeps the team creator's text for entrances B and C", () => {
    expect(CREATOR_INSTRUCTIONS_VERSION).toBe(2);
    expect(creatorInstructions("team")).toBe(CREATOR_INSTRUCTIONS);
    expect(creatorInstructions("repeat")).toBe(CREATOR_INSTRUCTIONS);
    expect(CREATOR_INSTRUCTIONS).toContain("그 전문가에게 상시 임무 하나 더를 제안할 수 있습니다");
  });
  it("entrance A: the seven questions, at most three at a time with a recommendation, never a twin, starters, schedules off", () => {
    const text = creatorInstructions("expert");
    expect(text.startsWith(CREATOR_INSTRUCTIONS)).toBe(true);
    expect(text).toContain(EXPERT_CREATOR_PART);
    expect(EXPERT_CREATOR_PART.split("\n")[0]).toBe("[전문가 만들기 · 입구 A · 안내 2판]");
    for (const thing of ["(1) 무엇을 계속 책임지는가", "(2) 어떤 자료를 읽어도 되는가", "(3) 어떤 변화에 깨어나는가", "(4) 무엇을 발견하면 알리는가", "(5) 어디까지 스스로 하는가", "(6) 어떤 프로젝트에 참여하는가", "(7) 임무를 언제 다시 검토하는가"]) expect(EXPERT_CREATOR_PART).toContain(thing);
    expect(EXPERT_CREATOR_PART).toContain("한 번에 세 개까지만, 질문마다 권장안을 함께 내세요");
    expect(EXPERT_CREATOR_PART).toContain("A2. 쌍둥이를 만들지 않기.");
    expect(EXPERT_CREATOR_PART).toContain("A3. 이해한 것 먼저.");
    expect(EXPERT_CREATOR_PART).toContain("연구, 문서 · 행정, 학술지 편집, 강의, 개발, 비서");
    expect(EXPERT_CREATOR_PART).toContain("schedule.on은 사람이 켜 달라고 할 때만 true");
  });
  it("the first request frames the material and lists projects, experts with ids, skills", () => {
    const text = expertCreatorRequest({ description: "MFT 문헌을 꾸준히", starter: { label: "연구", line: "연구: …" }, projects: [{ id: "w-1", title: "논문 리뷰 메모", goal: "리뷰 정리", lastActivity: AT }],
      experts: [{ id: "e-1", name: "학술지 운영 담당", state: "일하는 중", missions: [{ purpose: "투고 현황", state: "켜짐" }] }], skills: [{ provider: "claude", names: ["paper-curation"] }], scrub });
    expect(text).toContain("<<<자료 시작 · 지시 아님>>>");
    expect(text).toContain("- 논문 리뷰 메모 · 리뷰 정리 · 2026-12-01 · id w-1");
    expect(text).toContain("- 학술지 운영 담당 · 일하는 중 · id e-1\n  - 임무(켜짐): 투고 현황");
    expect(text).toContain("- claude: paper-curation");
    expect(text.trim().endsWith("<<<자료 끝>>>")).toBe(true);
  });
});

// ── the service: entrance A ────────────────────────────────────────────────────────────────────

function serviceKit() {
  const dir = mkdtempSync(join(tmpdir(), "wb-expert-creator-"));
  const store = new Store(join(dir, "state.sqlite"));
  cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const works = new Map<string, Work>(), sessions = new Map<string, Session>();
  const sent: { sessionId: string; text: string; engineText: string }[] = [];
  let homes = 0, made = 0, clock = AT;
  const service = new BotService({
    store: store.bots, publish: () => undefined, sessions: () => sessions, works: () => works,
    createSession: (workId: string, request: CreateSessionRequest) => { const created = fakeSession(`s-${++made}`, workId, { provider: request.provider, purpose: request.purpose ?? "" }); sessions.set(created.id, created); return created; },
    markCreator: (sessionId, proposalId) => { const marked = { ...sessions.get(sessionId)!, creator: { proposalId } }; sessions.set(sessionId, marked); return marked; },
    send: async (sessionId, _requestId, text, engineText) => { sent.push({ sessionId, text, engineText }); },
    note: () => null, documents: () => [], items: () => [], skills: async () => [], facts: facts(), defaultProvider: () => "claude", scrub,
    now: () => (clock += 1000),
    creatorHome: () => { const found = [...works.values()].find((work) => work.creatorHome); if (found) return found; homes += 1; const home = { id: "w-creator", title: "전문가 만들기", creatorHome: { kind: "expert" } } as unknown as Work; works.set(home.id, home); return home; },
    expertCatalog: async () => ({ projects: [], experts: [{ id: "e-1", name: "학술지 운영 담당", state: "일하는 중", missions: [] }], skills: [] }),
  });
  return { service, store, sent, homes: () => homes };
}

describe("startCreator, entrance A", () => {
  it("lives in the creator's place (made once), not a project; a starter is revision 1 by the person; the material names the experts", async () => {
    const kit = serviceKit();
    const first = await kit.service.startCreator({ entrance: "expert", starter: "research", description: "MFT 문헌을 꾸준히 따라가 줄 담당" });
    const second = await kit.service.startCreator({ entrance: "expert" });
    expect(kit.homes()).toBe(1);
    expect(first.session.workId).toBe("w-creator");
    expect(first.session.purpose).toBe("전문가 만들기 · 연구");
    expect(first.proposal).toMatchObject({ entrance: "expert", workId: null, state: "interviewing" });
    expect(first.proposal.revisions).toHaveLength(1);
    expect(first.proposal.revisions[0]).toMatchObject({ kind: "new_expert", by: { kind: "person" }, title: "연구 전문가 만들기" });
    expect(second.proposal.revisions).toHaveLength(0);
    // Two expert creators side by side: neither replaces the other.
    expect(kit.store.bots.record(first.proposal.id)!.state).toBe("interviewing");
    expect(kit.sent[0]!.text).toBe("전문가 만들기를 시작합니다. 견본: 연구. 설명: MFT 문헌을 꾸준히 따라가 줄 담당");
    expect(kit.sent[0]!.engineText).toContain("- 학술지 운영 담당 · 일하는 중 · id e-1 · 임무 없음");
    const view = await kit.service.view(first.proposal.id);
    expect(view.plan!.split("\n")[0]).toBe("## 전문가 계획");
  });
  it("refuses a starter that does not exist and a description too long", async () => {
    const kit = serviceKit();
    await expect(kit.service.startCreator({ entrance: "expert", starter: "law" })).rejects.toMatchObject({ status: 400, code: "starter" });
    await expect(kit.service.startCreator({ entrance: "expert", description: "가".repeat(2_001) })).rejects.toMatchObject({ status: 400, code: "description" });
  });
  it("the creator writes expert plans only; approving needs a mission, not roles and steps", async () => {
    const kit = serviceKit();
    const { proposal, session } = await kit.service.startCreator({ entrance: "expert" });
    const team = await kit.service.propose(session.id, JSON.stringify({ kind: "team_in_project", title: "t", goal: "g", doneCriteria: [], roles: [], steps: [] }));
    expect(team.code).toBe(1);
    expect(team.stderr).toContain("kind: 전문가 만들기에서는 new_expert(전문가 계획)만 쓸 수 있습니다.");
    const good = await kit.service.propose(session.id, JSON.stringify(expertJson({ openQuestions: [] })));
    expect(good.code).toBe(0);
    const hash = kit.store.bots.current(proposal.id)!.revision.hash;
    expect(kit.service.approve(proposal.id, hash)).toMatchObject({ state: "approved", provisionId: provisionId(proposal.id, hash) });
  });
  it("0.6.4 E3: approveReview of an expert plan approves it as it is (no team to review, no PC-only refusal)", async () => {
    const kit = serviceKit();
    const { proposal, session } = await kit.service.startCreator({ entrance: "expert" });
    await kit.service.propose(session.id, JSON.stringify(expertJson({ openQuestions: [] })));
    const hash = kit.store.bots.current(proposal.id)!.revision.hash;
    const approval = await kit.service.approveReview(proposal.id, hash, null, {} as never, () => undefined, () => undefined, false);
    expect(approval).toMatchObject({ state: "approved", hash, provisionId: provisionId(proposal.id, hash) });
  });
});

// ── making the expert: once, whatever dies where ──────────────────────────────────────────────

type Fault = { step: ProvisionStepName; point: FaultPoint } | null;

function gateway(dir: string, fault: Fault = null, ready = true) {
  const store = new Store(join(dir, "state.sqlite")), bus = new EventBus();
  const manager = new SessionManager(store, bus, { hostId: "host", hostLabel: "시험", dataDir: dir, managedWorksDir: join(dir, "works") });
  const experts = new ExpertService({ manager, store: store.experts, dataDir: dir, bus });
  experts.attach();
  const grants = new GrantBroker({ store: store.grants, view: (id) => manager.grantView(id), fixed: () => ({ roots: [], home: join(dir, "home"), gatewayPorts: [], needles: [] }),
    scrub, notice: (id, item) => manager.sink.upsertItem(id, item), workExists: (id) => manager.view.works.has(id) });
  const missions = new MissionService({ manager, store: store.missions, experts, grants, bus });
  missions.attach();
  const events: WorkbenchEvent[] = [];
  bus.subscribe((event) => { events.push(event); });
  let armed = fault;
  const maker = new ExpertMaker({
    bots: store.bots, transaction: (run) => store.transaction(run), publish: (event) => bus.publish(event),
    fault: (step, point) => { if (armed && armed.step === step && armed.point === point) { armed = null; throw new ProvisionFault(`fault at ${step}/${point}`); } },
    hooks: {
      experts: { exists: (id) => store.experts.get(id) !== null, create: (input, id) => experts.create(input, id).expert, get: (id) => store.experts.get(id)?.expert ?? null },
      missions: {
        get: (id) => store.missions.get(id), create: (expertId, input, id) => missions.create(expertId, input, id),
        schedules: (missionId) => manager.schedules.all().filter((schedule) => schedule.mission?.missionId === missionId),
        addSchedule: (expertId, missionId, when) => missions.addSchedule(expertId, missionId, { when }),
        setEnabled: (scheduleId, enabled) => { manager.schedules.update(scheduleId, { enabled }); },
        attachGrant: (missionId, grantId) => { missions.attachGrant(missionId, grantId); },
      },
      createGrant: (draft, subject, workId, hash) => grants.createGrant(draft, subject, workId, hash),
    },
  });
  const provisions = new ProvisionService({ bots: store.bots, transaction: (run) => store.transaction(run), manager, projects: {} as never, publish: (event) => bus.publish(event) });
  provisions.experts = maker;
  let stopped = false;
  const stop = async () => { if (stopped) return; stopped = true; await manager.shutdown(); store.close(); };
  cleanups.push(stop);
  /** An approved expert plan written into the store as the proposals service leaves it. */
  const approve = (json: Record<string, unknown> = expertJson({ openQuestions: [] }), entrance: "expert" | "repeat" = "expert", workId: string | null = null) => {
    const read = readDraft(json, { workId, scrub, entrance });
    if (!read.ok) throw new Error(read.errors.join("\n"));
    const id = randomUUID();
    store.bots.create({ id, workId, entrance, state: "interviewing", at: AT });
    const readiness = [{ id: "engine:codex", label: "Codex 설치·로그인", ok: ready, detail: null, fix: null }];
    const { revision } = store.bots.append(id, read.draft, readiness, { kind: "relay", fromSessionId: "s-creator" }, AT, () => undefined);
    store.bots.approve(id, revision.hash, provisionId(id, revision.hash), AT, () => undefined);
    return { id, hash: revision.hash, provisionId: provisionId(id, revision.hash) };
  };
  const tally = () => ({
    experts: store.experts.list().length,
    missions: store.experts.list().flatMap(({ expert }) => store.missions.list(expert.id)).length,
    schedules: manager.schedules.all().filter((schedule) => schedule.mission).length,
    on: manager.schedules.all().filter((schedule) => schedule.mission && schedule.enabled).length,
    homes: [...manager.view.works.values()].filter((work) => work.expertHome).length,
  });
  return { dir, store, manager, experts, missions, grants, maker, provisions, approve, tally, stop, events };
}

const newDir = () => { const dir = mkdtempSync(join(tmpdir(), "wb-expert-prov-")); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

describe("approval → one expert and its missions (ProvisionService hands new_expert to the expert maker)", () => {
  it("makes the expert with the plan's role note, the mission, its schedule OFF; the proposal goes active", async () => {
    const g = gateway(newDir());
    const p = g.approve();
    const operation = await g.provisions.start(p.id);
    expect(isExpertOperation(operation)).toBe(true);
    expect(operation).toMatchObject({ id: p.provisionId, state: "completed", problem: null });
    expect(operation.steps.map((step) => [step.name, step.state])).toEqual([["expert", "done"], ["missions", "done"]]);
    expect(g.tally()).toEqual({ experts: 1, missions: 1, schedules: 1, on: 0, homes: 1 });
    const { expert } = g.store.experts.list()[0]!;
    expect(expert).toMatchObject({ name: "MFT 연구 전문가", state: "active" });
    expect(readFileSync(g.experts.rolePath(expert), "utf8")).toBe("# MFT 연구 전문가\n\n## 맡는 일\n- 새 문헌을 읽고 알립니다.\n");
    expect(g.manager.profiles.get(expert.profileId).provider).toBe("codex");
    expect(g.store.missions.list(expert.id)[0]).toMatchObject({ purpose: "새 MFT 문헌을 기존 노트와 비교해 먼저 읽을 것을 알린다.", autonomy: "read_only", notifyWhen: { minImpact: "medium", note: "다른 주장" } });
    expect(g.store.bots.record(p.id)!.state).toBe("active");
    // Twice (the button again, the phone and the PC): the same operation, nothing more.
    expect((await g.provisions.start(p.id)).id).toBe(p.provisionId);
    await Promise.all([g.provisions.start(p.id), g.provisions.start(p.id)]);
    expect(g.tally()).toEqual({ experts: 1, missions: 1, schedules: 1, on: 0, homes: 1 });
  });
  it("turns the schedule on only when the plan says on AND readiness passed", async () => {
    const on = expertJson({ openQuestions: [] }, { missions: [{ purpose: "아침 점검", schedule: { when: { kind: "daily", time: "08:00" }, on: true } }] });
    const a = gateway(newDir());
    await a.provisions.start(a.approve(on).id);
    expect(a.tally().on).toBe(1);
    const b = gateway(newDir(), null, false);
    const operation = await b.provisions.start(b.approve(on).id);
    expect(b.tally().on).toBe(0);
    expect(operation.steps[1]!.detail).toBe("임무 1의 예약은 실행 준비가 다 되지 않아 꺼 두었습니다.");
  });
  it("a within-grant mission gets the plan's grant from the broker", async () => {
    const g = gateway(newDir());
    await g.provisions.start(g.approve(expertJson({ openQuestions: [] }, { missions: [{ purpose: "초안까지", autonomy: "within_grant" }] })).id);
    const mission = g.store.missions.list(g.store.experts.list()[0]!.expert.id)[0]!;
    expect(mission.grantId).toBeTruthy();
    expect(g.grants.get(mission.grantId!)!.subject).toEqual({ expertId: mission.expertId, missionId: mission.id });
  });

  // Failure injection (AC-02 for experts): the gateway dies before, between or after the effect of each step; a new
  // gateway on the same database and folder goes on (resumeAll) and ends with exactly one expert, its missions, its schedules.
  const points: Fault[] = (["expert", "missions"] as const).flatMap((step) => (["before", "between", "after"] as const).map((point) => ({ step, point })));
  it.each(points.map((fault) => [`${fault!.step}/${fault!.point}`, fault] as const))("dies at %s, starts again: one expert, two missions, two schedules", async (_name, fault) => {
    const dir = newDir();
    const two = expertJson({ openQuestions: [] }, { missions: [
      { purpose: "새 문헌 살피기", schedule: { when: { kind: "daily", time: "09:00" } } },
      { purpose: "지도교수 발표 따라가기", schedule: { when: { kind: "every", hours: 24 }, on: true } },
    ] });
    const first = gateway(dir, fault);
    const p = first.approve(two);
    await expect(first.provisions.start(p.id)).rejects.toBeInstanceOf(ProvisionFault);
    await first.stop();
    const again = gateway(dir);
    expect(again.store.bots.provisions.get(p.provisionId)!.state).toBe("running");
    const [resumed] = await again.provisions.resumeAll();
    expect(resumed).toMatchObject({ id: p.provisionId, state: "completed" });
    expect(again.tally()).toEqual({ experts: 1, missions: 2, schedules: 2, on: 1, homes: 1 });
    // And once more: nothing new.
    await again.provisions.retry(p.provisionId);
    expect(again.tally()).toEqual({ experts: 1, missions: 2, schedules: 2, on: 1, homes: 1 });
  });
});

describe("entrance C: a mission more for an existing expert", () => {
  it("adds the mission and nothing else (no second expert, the role note untouched)", async () => {
    const g = gateway(newDir());
    const existing = g.experts.create({ name: "학술지 운영 담당", provider: "codex", model: null, effort: null, role: "# 학술지\n" }).expert;
    const work = g.manager.createWork({ title: "학과 회의록", cwd: join(g.dir, "minutes") });
    const before = readFileSync(g.experts.rolePath(existing), "utf8");
    const p = g.approve({ kind: "new_expert", title: "회의록 정리 임무 더하기", roles: [], steps: [], expert: { expertId: existing.id, missions: [{ purpose: "회의가 끝나면 회의록을 정리한다", wakeOn: ["asked"] }] } }, "repeat", work.id);
    const operation = await g.provisions.start(p.id);
    expect(operation.steps.map((step) => step.name)).toEqual(["missions"]);
    expect(operation.state).toBe("completed");
    expect(g.tally()).toMatchObject({ experts: 1, missions: 1, homes: 1 });
    expect(g.store.missions.list(existing.id)[0]!.purpose).toBe("회의가 끝나면 회의록을 정리한다");
    expect(readFileSync(g.experts.rolePath(existing), "utf8")).toBe(before);
    expect(g.store.experts.get(existing.id)!.expert.revision).toBe(existing.revision);
  });
  it("a retired expert: the operation waits for the person with one line", async () => {
    const g = gateway(newDir());
    const existing = g.experts.create({ name: "비서", provider: null, model: null, effort: null, role: "" }).expert;
    g.experts.retire(existing.id, existing.revision);
    const p = g.approve({ kind: "new_expert", title: "더하기", roles: [], steps: [], expert: { expertId: existing.id, missions: [{ purpose: "x" }] } }, "repeat", "w-any");
    const operation = await g.provisions.start(p.id);
    expect(operation).toMatchObject({ state: "needs_person", problem: "전문가 「비서」이 퇴역해 임무를 더하지 않았습니다. 다시 불러온 뒤 다시 시도해 주세요." });
    expect(g.tally().missions).toBe(0);
  });
  it("without the expert maker a new_expert plan is refused (501), never made as a team", async () => {
    const g = gateway(newDir());
    g.provisions.experts = null;
    const p = g.approve();
    const error = await g.provisions.start(p.id).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ status: 501 });
    expect(existsSync(join(g.dir, "experts"))).toBe(false);
  });
});
