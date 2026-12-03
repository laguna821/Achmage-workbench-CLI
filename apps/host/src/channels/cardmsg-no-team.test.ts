import { afterEach, describe, expect, it } from "vitest";
import { CARD_CHANGED, STOP_KINDS, type PersonCard, type ProposalRevision } from "@workbench/contracts";
import { planCard } from "../bots/card-build.ts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { basisFields, buttonLabel, unshown } from "./cardmsg-text.ts";
import { MARK, cleanMobileKits, mobileKit, press, scrub } from "./cardmsg-kit.ts";

// 0.5.8 51g item 2: a no-team answer (unit 51d: 없애기 · 도구 하나 — no roles, no steps) is a plan card too. It was
// skipped by `CardService.list()`, so an answer that was not case-born reached neither 지금 nor a messenger. Now: kind
// `plan_approval`, choices 「이대로 받기」 (→ acceptNoTeam bound to the hash) / 나중에 / 하지 않기. HC-01 (four lines, an
// effect per choice, the basis), HC-15 (the registry), HC-22 (each choice from Telegram and Slack as at the PC).

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

const NO_TEAM: Partial<ProposalRevision> = {
  kind: "team_in_project", title: `학과 공지 정리 ${MARK}`, roles: [], steps: [],
  way: { rung: "tool", why: "공지 양식 하나로 끝납니다", instead: "학과 공지 양식을 한 번 고쳐 두면 매주 손으로 옮길 일이 없습니다" },
};
const revision = (over: Partial<ProposalRevision> = {}): ProposalRevision => ({
  hash: "a".repeat(64), at: 1_000, by: { kind: "person" }, kind: "team_in_project", targetWorkId: "w1", title: "x", why: "y", understanding: [], goal: "공지를 매주 옮기지 않는다", doneCriteria: [], properties: {},
  roles: [], steps: [], grant: { files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } },
  readiness: [], openQuestions: [], ...NO_TEAM, ...over,
});
const PLAN = `# 작전지도\n\n## 가는 길\n도구 하나 — 학과 공지 양식 ${MARK}`;

function assertFour(card: PersonCard) {
  const def = STOP_KINDS[card.kind];
  expect(card.judgement).toBe(def.judgement);
  expect(card.prevents).toBe(def.prevents);
  for (const field of ["headline", "done", "stopped", "kept"] as const) expect(card[field].trim().length, field).toBeGreaterThan(10);
  for (const choice of card.choices) expect(choice.effect.trim().length, choice.id).toBeGreaterThan(10);
  expect(JSON.stringify(card)).not.toContain(MARK);
}

describe("HC-15: the registry knows 「이대로 받기」", () => {
  it("plan_approval has accept (not widening, not outward) and its judgement names the no-team answer", () => {
    const def = STOP_KINDS.plan_approval;
    expect(def.choices.map((choice) => choice.id)).toEqual(["approve", "accept", "snooze", "decline"]);
    expect(def.choices.find((choice) => choice.id === "accept")).toMatchObject({ label: "이대로 받기", widens: false, outward: false });
    expect(def.judgement).toContain("팀 없이 끝나는 답");
    expect(def.prevents).toContain("프로젝트 노트");
  });
});

describe("HC-01: the no-team plan card (generated: open questions × rung)", () => {
  const ROWS: [string, Partial<ProposalRevision>][] = [
    ["tool, nothing open", {}],
    ["remove, nothing open", { way: { rung: "remove", why: "아무도 읽지 않습니다", instead: "주간 보고를 없앱니다" } }],
    ["tool, two open", { openQuestions: [{ id: "a", text: "양식 이름?", recommended: "공지" }, { id: "b", text: "누가?" }] }],
    ["tool, one answered one open", { openQuestions: [{ id: "a", text: "양식 이름?", answer: "공지" }, { id: "b", text: "누가?" }] }],
  ];
  it.each(ROWS)("%s", (label, over) => {
    const card = planCard({ proposalId: "p1", workId: "w1", work: "학과", number: 3, revision: revision(over), plan: PLAN, readiness: [], at: 5, scrub });
    expect(card.kind).toBe("plan_approval");
    assertFour(card);
    expect(card.choices.map((choice) => choice.id)).toEqual(["accept", "snooze", "decline"]);
    expect(card.choices.every((choice) => !choice.widens && !choice.outward)).toBe(true);
    const accept = card.choices[0]!;
    const open = (over.openQuestions ?? []).filter((question) => !question.answer).length;
    expect(accept.label).toBe(open ? `이대로 받기(정할 것 ${open}개는 추천대로)` : "이대로 받기");
    expect(accept.effect).toContain("이 일은 팀 없이: ");
    expect(accept.effect).toContain("팀 · 허락 범위는 만들지 않습니다");
    expect(card.headline).toContain(label.startsWith("remove") ? "없애기" : "도구 하나");
    expect(card.basis.documents).toEqual([{ name: "작전지도", revision: 3 }]);
    expect(card.basis.lines.join("\n")).toContain("학과 공지 양식 [가림]");
    // Bound to the revision's hash: the same text under another hash is another card revision.
    const other = planCard({ proposalId: "p1", workId: "w1", work: "학과", number: 3, revision: revision({ ...over, hash: "b".repeat(64) }), plan: PLAN, readiness: [], at: 5, scrub });
    expect(other.revision).not.toBe(card.revision);
  });

  it("a team plan keeps its own card (승인 / 나중에 / 하지 않기)", () => {
    const team = planCard({ proposalId: "p1", workId: "w1", work: "학과", number: 1, revision: revision({ way: undefined, roles: [{ name: "정리", provider: "claude", duty: "", reads: "", skills: [], leaves: "", when: "", humanDecides: "", linksTo: "" }], steps: [{ seq: 1, role: "정리", kind: "work", instruction: "정리", handsOver: [] }] }), plan: PLAN, readiness: [], at: 5, scrub });
    expect(team.choices.map((choice) => choice.id)).toEqual(["approve", "snooze", "decline"]);
  });
});

describe("the list and the one decide function", () => {
  it("a no-team answer is listed (지금 and the messenger read this list) and 「이대로 받기」 is bound to the hash", async () => {
    const k = await mobileKit({ providers: true, plan: NO_TEAM });
    const card = (await k.cards.list()).cards.find((entry) => entry.kind === "plan_approval");
    expect(card, "the no-team plan is a card").toBeDefined();
    expect(card!.choices.map((choice) => choice.id)).toEqual(["accept", "snooze", "decline"]);
    // A stale revision answers 「바뀌었습니다」 and accepts nothing.
    await expect(k.cards.decideFrom("pc", card!.id, { choiceId: "accept", revision: "0".repeat(32) })).rejects.toMatchObject({ status: 409, message: CARD_CHANGED });
    expect(k.calls).toEqual([]);
    const decision = await k.cards.decideFrom("pc", card!.id, { choiceId: "accept", revision: card!.revision });
    expect(decision.line).toBe("PC에서 이대로 받았습니다. 프로젝트 노트에 남겼습니다");
    expect(k.calls).toEqual(["accept:p1:hhhh:false"]);
    // 「승인」 is not a choice of this card (a no-team answer is never made into a team).
    await expect(k.cards.decideFrom("pc", card!.id, { choiceId: "approve", revision: card!.revision })).resolves.toMatchObject({ again: true, choiceId: "accept" });
  });

  it("without the accept call (a gateway that cannot take it) the answer is not offered as a card", async () => {
    const k = await mobileKit({ providers: true, plan: NO_TEAM });
    delete (k.stand!.proposals as { accept?: unknown }).accept;
    expect((await k.cards.list()).cards.some((entry) => entry.kind === "plan_approval")).toBe(false);
  });
});

describe("HC-22: each choice of the no-team card from Telegram and Slack as at the PC", () => {
  const state = async (k: Awaited<ReturnType<typeof mobileKit>>) => ({ calls: [...k.calls], open: (await k.cards.list()).cards.map((card) => card.kind).sort() });
  it.each(["accept", "snooze", "decline"])("%s", async (choiceId) => {
    const pc = await mobileKit({ providers: true, plan: NO_TEAM });
    const card = (await pc.cards.list()).cards.find((entry) => entry.kind === "plan_approval")!;
    await pc.cards.decideFrom("pc", card.id, { choiceId, revision: card.revision });
    await pc.settle();
    const expected = await state(pc);
    for (const which of ["telegram", "slack"] as const) {
      const k = await mobileKit({ providers: true, plan: NO_TEAM });
      const adapter = which === "telegram" ? k.telegram : k.slack;
      await k.pair(adapter);
      await k.settle();
      const shown = (await k.cards.list()).cards.find((entry) => entry.kind === "plan_approval")!;
      const chat = which === "slack" ? "U0HONG" : "555";
      const all = unshown(adapter.sent.filter((entry) => entry.chat.chatId === chat || entry.chat.chatId.startsWith("C")).map((entry) => entry.out.text).join("\n")).replace(/\s+/g, "");
      for (const field of basisFields(shown)) expect(all, `${which}: ${field.slice(0, 40)}`).toContain(field.replace(/\s+/g, ""));
      await press(k, adapter, buttonLabel(shown.choices.find((entry) => entry.id === choiceId)!), { cardId: shown.id });
      await k.settle();
      expect(await state(k), `${choiceId} via ${which}`).toEqual(expected);
      expect(adapter.edits.some((edit) => edit.out.text.startsWith("정함: ") && !(edit.out.buttons ?? []).length)).toBe(true);
    }
  });
});
