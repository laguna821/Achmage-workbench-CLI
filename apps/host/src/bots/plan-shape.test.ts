import { describe, expect, it } from "vitest";
import { MORE_STEPS_QUESTION, NOT_WRITTEN, planLedger, type ProposalRevision, type ReadinessItem } from "@workbench/contracts";
import { readDraft } from "./draft.ts";
import { revisionHash } from "./hash.ts";
import { PLAN_SECTIONS, PLAN_SECTIONS_SHAPED, planMarkdown, planSections } from "./plan-markdown.ts";
import { checkReadiness } from "./readiness.ts";
import { draftJson, facts } from "./test-kit.ts";
import { shapedJson } from "./plan-shape-kit.ts";

// The plan's new shape (0.5.8 51d, plan § 5 Z3 · Z4 · Z1's baseline): the contract fields and their validation with
// exact Korean lines, the plan as a person reads it (new sections; old revisions exactly as before), readiness by rule.

const read = (over: Record<string, unknown> = {}, context: { workId?: string | null } = {}) => readDraft(draftJson(over), { workId: context.workId === undefined ? "w-hnmr" : context.workId, scrub: (text) => text });
const errors = (over: Record<string, unknown>) => { const result = read(over); return result.ok ? [] : result.errors; };
const ok = (over: Record<string, unknown> = {}) => { const result = read(over); if (!result.ok) throw new Error(result.errors.join("\n")); return result.draft; };

describe("contract fields and validation (exact Korean lines)", () => {
  it("a 0.5.7 draft stays valid and carries none of the new fields; its hash is as before", () => {
    const draft = ok();
    for (const key of ["goalAsResult", "use", "today", "removed", "way"]) expect(draft).not.toHaveProperty(key);
    for (const step of draft.steps) for (const key of ["nature", "why", "tool"]) expect(step).not.toHaveProperty(key);
    // The 0.5.7 content hash, pinned: computed with the released 0.5.7 hash.ts on this draft (2026-12-02).
    expect(revisionHash(draft)).toBe("0734f88f550250ec50327d2436e0f8ced61b4a656c4663f9ea6a2b29625ef292");
  });

  it("keeps every new field as given", () => {
    const result = readDraft(shapedJson(), { workId: "w-hnmr", scrub: (text) => text });
    if (!result.ok) throw new Error(result.errors.join("\n"));
    const draft = result.draft;
    expect(draft.goalAsResult).toBe("업체가 무엇을 고칠지 알게 되고, 재신청 요청서가 정해진다");
    expect(draft.use).toBe("repeated");
    expect(draft.today).toHaveLength(5);
    expect(draft.removed).toEqual([
      { what: "대조표를 한글로 옮기기", how: "removed", why: "받는 쪽이 Markdown 표로도 읽습니다" },
      { what: "회신 메일 열기", how: "merged", into: "자료 점검", why: "자료 점검이 회신을 직접 읽습니다" },
    ]);
    expect(draft.way).toEqual({ rung: "team", why: "대조와 검토를 다른 눈이 해야 합니다", notCheaper: "도구 하나로는 회신의 뜻을 요청표 항목에 맞출 수 없습니다" });
    expect(draft.steps.map((step) => [step.nature, step.why])).toEqual([["criteria", "빠진 항목이 업체에 가지 않게 하려고"], ["judgement", "근거 없는 항목이 그대로 나가지 않게 하려고"]]);
    // A new field enters the hash.
    expect(revisionHash({ ...draft, use: "once" })).not.toBe(revisionHash(draft));
  });

  it("today: a list or 모름", () => {
    expect(ok({ today: "unknown" }).today).toBe("unknown");
    expect(ok({ today: "모름" }).today).toBe("unknown");
    expect(errors({ today: 3 })).toEqual(["today: 사람이 말한 지금의 단계 목록([…])이거나 \"unknown\"(모름)이어야 합니다."]);
    expect(errors({ today: Array.from({ length: 21 }, (_, index) => `단계 ${index}`) })).toEqual(["today: 20개까지입니다(지금 21개)."]);
  });

  it("use, nature, rung: one of the words", () => {
    expect(errors({ use: "often" })).toEqual(["use: once(한 번 쓰고 끝), repeated(되풀이), handed(남에게 넘김 · 바깥으로) 중 하나여야 합니다."]);
    const steps = (draftJson().steps as Record<string, unknown>[]).map((step) => ({ ...step, nature: "hard" }));
    expect(errors({ steps })).toEqual([
      "steps[0].nature: rule(규칙으로 맞고 틀림이 갈리는 일), criteria(기준을 주면 되는 일), judgement(내 안목이 드는 일) 중 하나여야 합니다.",
      "steps[1].nature: rule(규칙으로 맞고 틀림이 갈리는 일), criteria(기준을 주면 되는 일), judgement(내 안목이 드는 일) 중 하나여야 합니다.",
    ]);
    expect(errors({ way: { rung: "pray", why: "x" } })).toEqual(["way.rung: remove(없애기), tool(도구 하나), skill(있는 전문가에 스킬 하나), team(이번만 쓰는 팀), expert(새 전문가) 중 하나여야 합니다."]);
  });

  it("removed: what, how, why; a merge says into what", () => {
    expect(errors({ removed: [{ what: "회의", how: "merged", why: "같은 결정을 두 번 합니다" }] })).toEqual(["removed[0].into: 합친 것에는 into(무엇으로 합쳤는지)가 있어야 합니다."]);
    expect(errors({ removed: [{ what: "회의", how: "gone", why: "x" }] })).toEqual(["removed[0].how: removed(없앰) 또는 merged(합침)여야 합니다."]);
    expect(errors({ removed: [{ what: "회의", how: "removed" }] })).toEqual(["removed[0].why: 빠졌습니다."]);
  });

  it("the ladder: above remove says why a cheaper rung does not do", () => {
    expect(errors({ way: { rung: "team", why: "검토가 따로 필요합니다" } })).toEqual(["way.notCheaper: 더 싼 답(없애기 → 도구 하나 → 있는 전문가에 스킬 하나)으로 안 되는 까닭을 한 줄로 적어 주세요."]);
    expect(ok({ way: { rung: "skill", why: "이미 하는 전문가가 있습니다", notCheaper: "도구 하나로는 문헌을 고를 수 없습니다" } }).way?.rung).toBe("skill");
  });

  it("a no-team answer (remove / tool): no roles, no steps, and the line that goes into the note", () => {
    const noTeam = { way: { rung: "tool", why: "변환기 하나면 됩니다", notCheaper: "형식을 바꾸는 일은 없앨 수 없습니다", instead: "요청표를 HWPX 변환기로 한 번에 바꿉니다" } };
    expect(errors(noTeam)).toEqual([
      "roles: 팀 없이 끝나는 답(없애기 · 도구 하나)에는 역할을 쓰지 않습니다(비워 두세요).",
      "steps: 팀 없이 끝나는 답(없애기 · 도구 하나)에는 단계를 쓰지 않습니다(비워 두세요).",
    ]);
    const draft = ok({ ...noTeam, roles: [], steps: [] });
    expect(draft.roles).toEqual([]);
    expect(draft.way?.instead).toBe("요청표를 HWPX 변환기로 한 번에 바꿉니다");
    expect(errors({ way: { rung: "remove", why: "아무도 읽지 않습니다" }, roles: [], steps: [] })).toEqual(["way.instead: 팀 없이 어떻게 하는지 한 줄을 적어 주세요(프로젝트 노트에 「이 일은 팀 없이: …」로 남습니다)."]);
  });

  it("a step's tool: only on a rule step; a command must be inside the grant", () => {
    const steps = (tool: unknown, nature = "rule") => [{ ...(draftJson().steps as Record<string, unknown>[])[0], nature, why: "형식이 틀리면 업체가 받지 않아서", tool }, (draftJson().steps as Record<string, unknown>[])[1]];
    expect(errors({ steps: steps({ kind: "none" }, "criteria") })).toEqual(["steps[0].tool: 도구는 규칙으로 갈리는 단계(nature: rule)에만 적습니다."]);
    expect(errors({ steps: steps({ kind: "command", line: "pandoc 요청표.md -o 요청표.docx" }) })).toEqual(["steps[0].tool.line: 허락 범위(grant.commands.allow)에 없는 명령입니다. 범위에 넣거나 다른 도구를 적어 주세요."]);
    expect(ok({ steps: steps({ kind: "command", line: "pandoc 요청표.md -o 요청표.docx" }), grant: { commands: { allow: ["pandoc "] } } }).steps[0]!.tool).toEqual({ kind: "command", line: "pandoc 요청표.md -o 요청표.docx" });
    expect(ok({ steps: steps({ kind: "converter", name: "md-to-hwpx" }) }).steps[0]!.tool).toEqual({ kind: "converter", name: "md-to-hwpx" });
    expect(ok({ steps: steps({ kind: "none" }) }).steps[0]!.tool).toEqual({ kind: "none" });
    expect(errors({ steps: steps("pandoc") })).toEqual(["steps[0].tool: { \"kind\": \"converter\", \"name\" } | { \"kind\": \"command\", \"line\" } | { \"kind\": \"none\" } 중 하나여야 합니다."]);
  });

  it("goalAsResult and why are bounded one-line texts", () => {
    expect(errors({ goalAsResult: "가".repeat(601) })).toEqual(["goalAsResult: 600자까지입니다(지금 601자)."]);
    const long = [{ ...(draftJson().steps as Record<string, unknown>[])[0], why: "왜".repeat(301) }, (draftJson().steps as Record<string, unknown>[])[1]];
    expect(errors({ steps: long })).toEqual(["steps[0].why: 300자까지입니다(지금 301자)."]);
    expect(ok({ goalAsResult: "줄\n바꿈 ## 제목" }).goalAsResult).toBe("줄 바꿈 ## 제목");
  });
});

// ── the plan as a person reads it ──────────────────────────────────────────────────────────────────

function revision(json: Record<string, unknown>, readiness: ReadinessItem[] = []): ProposalRevision {
  const result = readDraft(json, { workId: "w-hnmr", scrub: (text) => text });
  if (!result.ok) throw new Error(result.errors.join("\n"));
  return { ...result.draft, hash: revisionHash(result.draft), at: 0, by: { kind: "person" }, readiness };
}
const names = { work: () => "HNMR 재도전 준비", number: 3, proposalId: "6f1c2d3e-0000-4000-8000-000000000001" };
const section = (markdown: string, heading: string) => planSections(markdown).find((entry) => entry.heading === heading)?.body ?? null;

describe("planMarkdown, the new shape", () => {
  it("an old revision renders exactly as before: the 0.5.7 headings only", () => {
    const markdown = planMarkdown(revision(draftJson()), names);
    expect(planSections(markdown).map((entry) => entry.heading)).toEqual([...PLAN_SECTIONS]);
    expect(markdown).not.toContain("목표(결과로)");
    expect(markdown).not.toContain("성격:");
    expect(markdown).not.toContain(NOT_WRITTEN);
  });

  it("a shaped revision has the new sections in a stable order, plain words, no JSON", () => {
    const markdown = planMarkdown(revision(shapedJson()), names);
    expect(planSections(markdown).map((entry) => entry.heading)).toEqual([...PLAN_SECTIONS_SHAPED]);
    expect(PLAN_SECTIONS_SHAPED).toEqual(["제가 이해한 것", "목표", "목표(결과로)", "쓰임", "지금은 이렇게 한다 → 팀이 돌면 내가 하는 것", "없앤 것 · 합친 것", "고른 길", "완료 기준", "역할", "단계", "허락 범위", "실행 준비 상태", "정할 것"]);
    expect(section(markdown, "목표(결과로)")).toBe("업체가 무엇을 고칠지 알게 되고, 재신청 요청서가 정해진다");
    expect(section(markdown, "쓰임")).toBe("되풀이");
    expect(section(markdown, "지금은 이렇게 한다 → 팀이 돌면 내가 하는 것")).toBe([
      "지금 내가 하는 것 5가지 → 팀이 돌면 내가 하는 것 1가지",
      "- 지금: 회신 메일을 연다 / 요청표를 연다 / 항목마다 손으로 대조한다 / 대조표를 한글로 옮긴다 / 업체에 보낼 글을 쓴다",
      "- 팀이 돌면 내가 하는 것: 2번 단계 — 대조표의 근거를 확인합니다",
    ].join("\n"));
    expect(section(markdown, "없앤 것 · 합친 것")).toBe([
      "- 없앰: 대조표를 한글로 옮기기 — 왜: 받는 쪽이 Markdown 표로도 읽습니다",
      "- 합침: 회신 메일 열기 → 자료 점검 — 왜: 자료 점검이 회신을 직접 읽습니다",
    ].join("\n"));
    expect(section(markdown, "고른 길")).toBe([
      "싼 것부터: 없애기 → 도구 하나 → 있는 전문가에 스킬 하나 → **이번만 쓰는 팀** → 새 전문가",
      "- 고른 까닭: 대조와 검토를 다른 눈이 해야 합니다",
      "- 더 싼 답으로 안 되는 까닭: 도구 하나로는 회신의 뜻을 요청표 항목에 맞출 수 없습니다",
    ].join("\n"));
    expect(section(markdown, "단계")).toBe([
      "1. **자료 점검** · 작업 — 최신 회신 PDF 한 건으로 요청표 3개 항목을 대조합니다 → 넘기는 것: 대조표",
      "   - 성격: 기준을 주면 되는 일",
      "   - 왜 있는가: 빠진 항목이 업체에 가지 않게 하려고",
      "2. **검토** · 검토 — 대조표의 근거를 확인합니다 → 넘기는 것: 검토 의견",
      "   - 성격: 내 안목이 드는 일",
      "   - 왜 있는가: 근거 없는 항목이 그대로 나가지 않게 하려고",
    ].join("\n"));
    expect(markdown).not.toMatch(/[{}]/);
    expect(markdown).not.toMatch(/\b(once|repeated|handed|criteria|judgement|rule)\b/);
  });

  it("what is missing says 아직 안 적음; 모름 is said plainly; a rule step names its tool", () => {
    const steps = [
      { ...(draftJson().steps as Record<string, unknown>[])[0], nature: "rule", tool: { kind: "converter", name: "md-to-hwpx" } },
      { ...(draftJson().steps as Record<string, unknown>[])[1], nature: "rule", tool: { kind: "none" } },
    ];
    const markdown = planMarkdown(revision(draftJson({ use: "once", today: "unknown", steps })), names);
    expect(section(markdown, "목표(결과로)")).toBe(NOT_WRITTEN);
    expect(section(markdown, "쓰임")).toBe("한 번 쓰고 끝");
    expect(section(markdown, "지금은 이렇게 한다 → 팀이 돌면 내가 하는 것")).toBe("지금 내가 하는 것: 모름 → 팀이 돌면 내가 하는 것 0가지");
    expect(section(markdown, "없앤 것 · 합친 것")).toBe(NOT_WRITTEN);
    expect(section(markdown, "고른 길")).toBe(NOT_WRITTEN);
    expect(section(markdown, "단계")).toContain("   - 성격: 규칙으로 맞고 틀림이 갈리는 일 · 도구: 번들 변환기 md-to-hwpx\n   - 왜 있는가: 아직 안 적음");
    expect(section(markdown, "단계")).toContain("   - 성격: 규칙으로 맞고 틀림이 갈리는 일 · 도구: 도구 없음 — 엔진이 함");
  });

  it("steps without a nature are said, not counted", () => {
    const markdown = planMarkdown(revision(draftJson({ today: ["한 가지"] })), names);
    expect(section(markdown, "지금은 이렇게 한다 → 팀이 돌면 내가 하는 것")).toBe([
      "지금 내가 하는 것 1가지 → 팀이 돌면 내가 하는 것 0가지",
      "- 지금: 한 가지",
      "- 성격을 아직 안 적은 단계 2개는 세지 않았습니다.",
    ].join("\n"));
  });

  it("a no-team answer: 팀이 필요 없습니다, the note line, no roles", () => {
    const markdown = planMarkdown(revision(draftJson({ roles: [], steps: [], today: ["매주 회의를 연다", "회의록을 쓴다"], way: { rung: "remove", why: "회의에서 정할 것이 없습니다", instead: "결정 메모 한 장을 학과 게시판에 올립니다" }, removed: [{ what: "주간 회의", how: "removed", why: "정할 것이 없는 회의입니다" }] })), names);
    expect(section(markdown, "고른 길")).toBe([
      "싼 것부터: **없애기** → 도구 하나 → 있는 전문가에 스킬 하나 → 이번만 쓰는 팀 → 새 전문가",
      "- 고른 까닭: 회의에서 정할 것이 없습니다",
      "**팀이 필요 없습니다.** 받으면 프로젝트 노트에 이 한 줄이 남고, 팀은 만들어지지 않습니다:",
      "이 일은 팀 없이: 결정 메모 한 장을 학과 게시판에 올립니다",
    ].join("\n"));
    expect(section(markdown, "역할")).toBe("팀 없이 끝나는 답이라 역할이 없습니다.");
    expect(section(markdown, "단계")).toBe("팀 없이 끝나는 답이라 단계가 없습니다.");
    expect(section(markdown, "지금은 이렇게 한다 → 팀이 돌면 내가 하는 것")).toBe("지금 내가 하는 것 2가지 → 팀 없이 끝나는 답이라 팀이 돌지 않습니다\n- 지금: 매주 회의를 연다 / 회의록을 쓴다");
  });

  it("a question in readiness is shown as a question, not as 됨 or 안 됨", () => {
    const markdown = planMarkdown(revision(shapedJson(), [{ id: "ledger", label: "내가 할 일의 수", ok: true, detail: "지금 1가지 → 팀이 돌면 2가지", fix: null, ask: MORE_STEPS_QUESTION }]), names);
    expect(section(markdown, "실행 준비 상태")).toBe(`- 물어볼 것: ${MORE_STEPS_QUESTION} (지금 1가지 → 팀이 돌면 2가지)`);
  });
});

describe("the ledger by rule (Z1's baseline)", () => {
  it("counts today's steps and the plan's judgement steps", () => {
    expect(planLedger(ok({ today: ["a", "b", "c"] }))).toEqual({ today: 3, withTeam: 0, unmarked: 2, noTeam: false });
    const shaped = readDraft(shapedJson(), { workId: "w-hnmr", scrub: (text) => text });
    if (!shaped.ok) throw new Error("draft");
    expect(planLedger(shaped.draft)).toEqual({ today: 5, withTeam: 1, unmarked: 0, noTeam: false });
    expect(planLedger(ok({ today: "unknown" })).today).toBeNull();
    expect(planLedger(ok()).today).toBeUndefined();
  });
});

// ── readiness, by rule ─────────────────────────────────────────────────────────────────────────────

describe("readiness: the new items (never on an old draft)", () => {
  const items = async (json: Record<string, unknown>) => {
    const result = readDraft(json, { workId: "w-hnmr", scrub: (text) => text });
    if (!result.ok) throw new Error(result.errors.join("\n"));
    return (await checkReadiness(result.draft, facts()("/projects/w-hnmr"))).items;
  };
  const NEW_IDS = ["goal-result", "step-why", "rule-tool", "ledger"];
  const step = (index: number, over: Record<string, unknown>) => ({ ...(draftJson().steps as Record<string, unknown>[])[index], ...over });

  const table: { name: string; json: Record<string, unknown>; expect: Record<string, Partial<ReadinessItem> | null> }[] = [
    { name: "an old draft: none of the new items", json: draftJson(), expect: { "goal-result": null, "step-why": null, "rule-tool": null, ledger: null } },
    { name: "a whole 0.5.8 draft: goal, why, tool all fine; fewer judgement steps than today", json: shapedJson(), expect: { "goal-result": { ok: true }, "step-why": { ok: true }, "rule-tool": null, ledger: { ok: true, detail: "지금 5가지 → 팀이 돌면 1가지" } } },
    { name: "the goal only as an activity (no result)", json: shapedJson({ goalAsResult: undefined }), expect: { "goal-result": { ok: false, detail: "목표가 활동으로만 적혀 있습니다(누가 무엇을 알게 되고 무엇이 정해지는지가 없습니다)", fix: "크리에이터에게 목표를 결과로 다시 적어 달라고 해 주세요." } } },
    { name: "the result says the same as the activity", json: shapedJson({ goalAsResult: draftJson().goal }), expect: { "goal-result": { ok: false } } },
    { name: "a step without why", json: shapedJson({ steps: [step(0, { nature: "criteria" }), step(1, { nature: "judgement", why: "x" })] }), expect: { "step-why": { ok: false, detail: "1번 단계에 「왜 있는가」가 없습니다", fix: "단계마다 무엇을 막으려고 있는지 한 줄씩 적어 달라고 크리에이터에게 말해 주세요." } } },
    { name: "a rule step naming no tool", json: shapedJson({ steps: [step(0, { nature: "rule", why: "x" }), step(1, { nature: "judgement", why: "y" })] }), expect: { "rule-tool": { ok: false, detail: "1번 단계는 규칙으로 갈리는 일인데 어떤 도구가 하는지 적혀 있지 않습니다", fix: "도구를 적거나 「도구 없음 — 엔진이 함」이라고 적어 달라고 크리에이터에게 말해 주세요." } } },
    { name: "a rule step with 도구 없음: said, fine", json: shapedJson({ steps: [step(0, { nature: "rule", why: "x", tool: { kind: "none" } }), step(1, { nature: "judgement", why: "y" })] }), expect: { "rule-tool": { ok: true } } },
    { name: "more judgement steps than today: a question for the person, not a refusal", json: shapedJson({ today: ["한 가지"], steps: [step(0, { nature: "judgement", why: "x" }), step(1, { nature: "judgement", why: "y" })] }), expect: { ledger: { ok: true, ask: MORE_STEPS_QUESTION, detail: "지금 1가지 → 팀이 돌면 2가지" } } },
    { name: "today 모름: no comparison", json: shapedJson({ today: "unknown" }), expect: { ledger: null } },
    { name: "a no-team answer: ready, nothing to make", json: draftJson({ roles: [], steps: [], goalAsResult: "학과가 결정을 안다", way: { rung: "remove", why: "x", instead: "메모 한 장" } }), expect: { plan: { ok: true, label: "팀 없이 끝나는 답", detail: "만들 팀이 없습니다. 받으면 프로젝트 노트에 한 줄로 남습니다" }, "step-why": null } },
  ];
  for (const row of table) it(row.name, async () => {
    const list = await items(row.json);
    for (const [id, expected] of Object.entries(row.expect)) {
      const found = list.find((item) => item.id === id) ?? null;
      if (expected === null) expect(found, id).toBeNull();
      else expect(found, id).toMatchObject(expected);
    }
    if (row.name.startsWith("an old draft")) expect(list.some((item) => NEW_IDS.includes(item.id))).toBe(false);
  });
});
