import { describe, expect, it } from "vitest";
import type { Provider } from "@workbench/contracts";
import { readDraft } from "./draft.ts";
import { GEMINI_PERSON_ONLY, providerRefusal } from "../provider-policy.ts";
import { checkReadiness, type SkillSighting } from "./readiness.ts";
import { draftJson, facts, type FactsOver } from "./test-kit.ts";

// 실행 준비 상태 by rule (0.5.7 B1): a table of cases — engine missing, not signed in, the provider's policy for a team,
// skill missing / only registered / only in the home .agents folder for Gemini / switched off / ready, the folder not
// writable, no room. Every failed item has a fix in one sentence.

const HOME = "/home/person";
const PROJECT = "/projects/w-hnmr";
const skill = (name: string, dir: string, over: Partial<SkillSighting> = {}): SkillSighting => ({ name, dir, enabled: true, shadowed: false, problem: null, ...over });

function draftWith(provider: Provider, skills: string[] = []) {
  const roles = [{ ...(draftJson().roles as Record<string, unknown>[])[0], provider, skills }];
  const read = readDraft(draftJson({ roles, steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조합니다" }] }), { workId: "w-hnmr", scrub: (text) => text });
  if (!read.ok) throw new Error(read.errors.join("\n"));
  return read.draft;
}

type Case = { name: string; provider: Provider; skills?: string[]; over?: FactsOver; folder?: string | null; item: string; ok: boolean; detail?: string; fix?: string; state?: string };
const CASES: Case[] = [
  { name: "engine missing", provider: "codex", over: { engine: () => ({ installed: false, loggedIn: null }) }, item: "engine:codex", ok: false, detail: "Codex가 설치되어 있지 않습니다", fix: "설정 › AI 엔진에서 Codex를 설치해 주세요." },
  { name: "no adapter", provider: "gemini", over: { engine: () => null }, item: "engine:gemini", ok: false, fix: "설정 › AI 엔진에서 Gemini를 설치해 주세요." },
  { name: "not signed in", provider: "claude", over: { engine: () => ({ installed: true, loggedIn: false }) }, item: "engine:claude", ok: false, detail: "Claude에 로그인되어 있지 않습니다", fix: "설정 › AI 엔진에서 Claude에 로그인해 주세요." },
  { name: "sign-in not known yet", provider: "claude", over: { engine: () => ({ installed: true, loggedIn: null }) }, item: "engine:claude", ok: true },
  { name: "Gemini with the switch off takes only a person's requests (0.5.6's rule)", provider: "gemini", over: { refuses: (provider, actor) => providerRefusal(provider, actor, { geminiUnattended: false }) }, item: "policy:gemini", ok: false, detail: GEMINI_PERSON_ONLY, fix: "이 역할의 엔진을 다른 엔진으로 바꾸거나, 설정 › AI 엔진에서 Gemini가 자동 요청을 받게 해 주세요." },
  { name: "Gemini with the switch on takes a team's requests (0.5.7)", provider: "gemini", over: { refuses: (provider, actor) => providerRefusal(provider, actor, { geminiUnattended: true }) }, item: "policy:gemini", ok: true },
  { name: "Claude takes a team's requests", provider: "claude", item: "policy:claude", ok: true },
  { name: "skill missing", provider: "claude", skills: ["pdf2md"], over: { skills: async () => [] }, item: "skill:자료 점검:pdf2md", ok: false, state: "missing", fix: "설정 › 스킬에서 「pdf2md」 스킬을 가져오거나, 이 역할에서 빼 주세요." },
  { name: "skill ready for Claude in ~/.claude/skills", provider: "claude", skills: ["pdf2md"], over: { skills: async () => [skill("pdf2md", `${HOME}/.claude/skills/pdf2md`)] }, item: "skill:자료 점검:pdf2md", ok: true, state: "ready" },
  { name: "skill only in ~/.agents/skills: Codex sees it", provider: "codex", skills: ["pdf2md"], over: { skills: async () => [skill("pdf2md", `${HOME}/.agents/skills/pdf2md`)] }, item: "skill:자료 점검:pdf2md", ok: true, state: "ready" },
  { name: "skill only in ~/.agents/skills: Gemini does not", provider: "gemini", skills: ["pdf2md"], over: { skills: async () => [skill("pdf2md", `${HOME}/.agents/skills/pdf2md`)] }, item: "skill:자료 점검:pdf2md", ok: false, state: "registered", detail: "홈의 .agents/skills에만 있어 Gemini 대화에서는 보이지 않습니다", fix: "「pdf2md」 스킬 폴더를 이 프로젝트의 .agents/skills나 ~/.gemini/config/skills로 복사해 주세요." },
  { name: "skill in the project's .agents/skills: Gemini sees it", provider: "gemini", skills: ["pdf2md"], over: { skills: async () => [skill("pdf2md", `${PROJECT}/.agents/skills/pdf2md`)] }, item: "skill:자료 점검:pdf2md", ok: true, state: "ready" },
  { name: "skill in Gemini's home folder", provider: "gemini", skills: ["pdf2md"], over: { skills: async () => [], geminiHomeSkill: (name) => name === "pdf2md" }, item: "skill:자료 점검:pdf2md", ok: true, state: "ready" },
  { name: "skill only in Workbench's library: Claude does not find it", provider: "claude", skills: ["pdf2md"], over: { skills: async () => [skill("pdf2md", "/data/user-skills/pdf2md")] }, item: "skill:자료 점검:pdf2md", ok: false, state: "registered", detail: "스킬 목록에는 있지만 Claude가 찾는 폴더에 없습니다" },
  { name: "skill in the project's .claude/skills: not for Codex", provider: "codex", skills: ["pdf2md"], over: { skills: async () => [skill("pdf2md", `${PROJECT}/.claude/skills/pdf2md`)] }, item: "skill:자료 점검:pdf2md", ok: false, state: "registered", fix: "「pdf2md」 스킬 폴더를 ~/.agents/skills나 이 프로젝트의 .agents/skills로 복사해 주세요." },
  { name: "skill visible but switched off", provider: "claude", skills: ["pdf2md"], over: { skills: async () => [skill("pdf2md", `${HOME}/.claude/skills/pdf2md`, { enabled: false })] }, item: "skill:자료 점검:pdf2md", ok: false, state: "visible", fix: "설정 › 스킬에서 「pdf2md」 스킬을 켜 주세요." },
  { name: "unreadable skill counts as missing", provider: "claude", skills: ["pdf2md"], over: { skills: async () => [skill("pdf2md", `${HOME}/.claude/skills/pdf2md`, { problem: "읽지 못함" })] }, item: "skill:자료 점검:pdf2md", ok: false, state: "missing" },
  { name: "folder not writable", provider: "claude", over: { writable: () => false }, item: "folder", ok: false, detail: "프로젝트 폴더에 쓸 수 없습니다", fix: "프로젝트 폴더의 쓰기 권한을 확인하거나 다른 폴더를 골라 주세요." },
  { name: "a new project has no folder yet", provider: "claude", folder: null, item: "folder", ok: true },
  { name: "no room", provider: "claude", over: { room: () => ({ pressure: true, running: 3, limit: 0 }) }, item: "room", ok: false, fix: "쓰지 않는 대화나 프로그램을 닫은 뒤 다시 확인해 주세요." },
  { name: "room", provider: "claude", item: "room", ok: true, detail: "지금 0개 실행 중 · 한 번에 4개까지" },
];

describe("readiness by rule", () => {
  it.each(CASES)("$name", async (row) => {
    const draft = draftWith(row.provider, row.skills ?? []);
    const { roles, items } = await checkReadiness(draft, facts(row.over)(row.folder === undefined ? PROJECT : row.folder));
    const item = items.find((entry) => entry.id === row.item);
    expect(item, row.item).toBeDefined();
    expect(item!.ok).toBe(row.ok);
    if (row.detail !== undefined) expect(item!.detail).toBe(row.detail);
    if (row.fix !== undefined) expect(item!.fix).toBe(row.fix);
    if (!item!.ok) expect(item!.fix).toMatch(/\.$/);
    if (row.state) expect(roles[0]!.skills[0]!.state).toBe(row.state);
  });

  it("every failed item of every case has a one-sentence fix", async () => {
    for (const row of CASES) {
      const { items } = await checkReadiness(draftWith(row.provider, row.skills ?? []), facts(row.over)(PROJECT));
      for (const item of items.filter((entry) => !entry.ok)) {
        expect(item.fix, `${row.name}: ${item.id}`).toBeTruthy();
        expect(item.fix!.split(/[.?!]\s/).length, item.fix!).toBe(1);
      }
    }
  });

  it("a plan without roles or steps says so", async () => {
    const read = readDraft(draftJson({ roles: [], steps: [] }), { workId: "w-hnmr", scrub: (text) => text });
    if (!read.ok) throw new Error("draft");
    const { items } = await checkReadiness(read.draft, facts()(PROJECT));
    expect(items.find((item) => item.id === "plan")).toMatchObject({ ok: false, detail: "역할이 아직 없습니다" });
  });

  it("readiness asks the one provider policy: a person always, a team only while Gemini's switch is on", () => {
    const off = { geminiUnattended: false }, on = { geminiUnattended: true };
    expect(providerRefusal("gemini", { kind: "person" }, off)).toBeNull();
    expect(providerRefusal("gemini", { kind: "messenger", bindingId: "b" }, off)).toBeNull();
    expect(providerRefusal("gemini", { kind: "team", runId: "r", stepId: "s" }, off)).toBe(GEMINI_PERSON_ONLY);
    expect(providerRefusal("gemini", { kind: "team", runId: "r", stepId: "s" }, on)).toBeNull();
    expect(providerRefusal("claude", { kind: "team", runId: "r", stepId: "s" }, off)).toBeNull();
  });
});

it("resolves duplicate skill names in each role's provider search order", async () => {
  const draft = draftWith("claude", ["notes"]);
  draft.roles.push({ ...draft.roles[0]!, name: "검토", provider: "codex" });
  const { roles } = await checkReadiness(draft, facts({
    skills: async (_folder, provider) => [
      skill("notes", HOME + "/.claude/skills/notes", { shadowed: provider !== "claude" }),
      skill("notes", HOME + "/.codex/skills/notes", { shadowed: provider !== "codex" }),
    ],
  })(PROJECT));
  expect(roles.map(role => role.skills[0]?.state)).toEqual(["ready", "ready"]);
});
