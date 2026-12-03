import { afterEach, describe, expect, it } from "vitest";
import type { CardPlace, PersonCard } from "@workbench/contracts";
import { REFRAME_LABEL, reframeOffered } from "../bots/card-build.ts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { cleanMobileKits, mobileKit, press, type MobileKit } from "./cardmsg-kit.ts";
import type { FakeAdapter } from "./fake-adapter.ts";

// 0.5.8 51g item 4 (rule 16: whatever the PC offers): 「질문을 바꾼다」 on the messenger copy of the repeat-guard card and
// of a step that failed three times. Pressed there, the creator is called back for that step (as the PC's button does)
// and one line says where its conversation is; the card is not decided and keeps its buttons.

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

type Called = { runId: string; stepId: string; place: CardPlace }[];
async function kitWith(called: Called, options: { levels?: Parameters<typeof mobileKit>[0] extends infer O ? O extends { levels?: infer L } ? L : never : never } = {}) {
  return mobileKit({
    ...options,
    reframe: async (runId, stepId, place) => { called.push({ runId, stepId, place }); return `${place === "telegram" ? "텔레그램" : "Slack"}에서 「질문을 바꾼다」: 크리에이터를 다시 불렀습니다. 대화는 PC의 프로젝트 「HNMR」 대화 목록에 있는 「크리에이터 · 질문을 바꾼다」입니다.`; },
  });
}

/** The repeat guard (as cardmsg-hc22's setup). */
async function repeatGuard(k: MobileKit) {
  const { member } = await k.startedRun();
  const worker = member("자료 점검");
  for (let round = 0; round < 4; round += 1) {
    await k.t.runs.wait(worker, { for: "회신", until: null, key: "k", folder: null });
    await k.t.end(worker, k.t.sent.at(-1)!.commandId);
    await k.t.runs.hubDelivered("k", "같은 회신");
    await k.t.settle();
  }
  await k.settle();
}

/** A step that failed `times` times (다시 실행 pressed at the PC between the failures). */
async function failed(k: MobileKit, times: number) {
  const { member } = await k.startedRun();
  const worker = member("자료 점검");
  for (let attempt = 1; attempt <= times; attempt += 1) {
    await k.t.end(worker, k.t.sent.at(-1)!.commandId, "failed");
    await k.settle();
    if (attempt < times) {
      const card = (await k.cards.list()).cards.find((entry) => entry.kind === "step_failed")!;
      await k.cards.decideFrom("pc", card.id, { choiceId: "retry", revision: card.revision });
      await k.settle();
    }
  }
}

const cardOf = async (k: MobileKit, kind: PersonCard["kind"]) => (await k.cards.list()).cards.find((entry) => entry.kind === kind)!;
const labels = (adapter: FakeAdapter) => adapter.sent.flatMap((entry) => (entry.out.buttons ?? []).flat().map((button) => button.label));

describe("item 4: 「질문을 바꾼다」 in the messenger", () => {
  it.each(["telegram", "slack"] as const)("the repeat guard via %s: offered, pressed → the creator is called back, the card keeps waiting", async (which) => {
    const called: Called = [];
    const k = await kitWith(called);
    const adapter = which === "telegram" ? k.telegram : k.slack;
    await k.pair(adapter);
    await repeatGuard(k);
    const card = await cardOf(k, "limit_repeat");
    expect(reframeOffered(card)).toBe(true);
    expect(labels(adapter)).toContain(REFRAME_LABEL);
    // The card's text says what it does (rule 4: an effect for every key).
    expect(adapter.sent.map((entry) => entry.out.text).join("\n")).toContain("크리에이터를 다시 불러");
    await press(k, adapter, REFRAME_LABEL, { cardId: card.id });
    expect(called).toEqual([{ runId: card.subject.runId, stepId: card.subject.stepId, place: which }]);
    // One line says where the creator's conversation is.
    expect(adapter.sent.some((entry) => entry.out.text.includes("대화는 PC의 프로젝트"))).toBe(true);
    // Not decided: the same card (same revision) still waits, and its message has live buttons again.
    const after = await cardOf(k, "limit_repeat");
    expect(after.revision).toBe(card.revision);
    expect(k.t.store.cards.find(card.id, card.revision)).toBeNull();
    const binding = k.t.store.channels.bindings().find((entry) => entry.kind === which)!;
    expect(k.t.store.channels.mobile.openCards(binding.id).some((row) => row.cardId === card.id && row.revision === card.revision)).toBe(true);
    await press(k, adapter, "이어서 하기", { cardId: card.id });
    expect(k.t.store.cards.find(card.id, card.revision)?.choiceId).toBe("continue");
  });

  it.each([[1, false], [2, false], [3, true]] as const)("a step failed %i time(s): offered %s", async (times, offered) => {
    const called: Called = [];
    const k = await kitWith(called);
    await k.pair(k.telegram);
    await failed(k, times);
    const card = await cardOf(k, "step_failed");
    expect(card.id.endsWith(`:${times}`)).toBe(true);
    expect(reframeOffered(card)).toBe(offered);
    const shown = k.telegram.sent.filter((entry) => (entry.out.buttons ?? []).flat().some((button) => button.label === "다시 실행")).at(-1)!;
    expect((shown.out.buttons ?? []).flat().map((button) => button.label).includes(REFRAME_LABEL)).toBe(offered);
    if (offered) {
      await press(k, k.telegram, REFRAME_LABEL, { cardId: card.id });
      expect(called).toEqual([{ runId: card.subject.runId, stepId: card.subject.stepId, place: "telegram" }]);
    }
  });

  it("「읽기와 세우기만」: calling the creator is starting something — refused there, and nothing is called", async () => {
    const called: Called = [];
    const k = await mobileKit({ levels: { telegram: "read_stop" }, reframe: async (runId, stepId, place) => { called.push({ runId, stepId, place }); return "x"; } });
    await k.pair(k.telegram);
    await repeatGuard(k);
    const card = await cardOf(k, "limit_repeat");
    await press(k, k.telegram, REFRAME_LABEL, { cardId: card.id });
    expect(called).toEqual([]);
  });

  it("not offered when the gateway cannot call the creator back; refused on a card that does not offer it", async () => {
    const k = await mobileKit({});
    await k.pair(k.telegram);
    await repeatGuard(k);
    expect(labels(k.telegram)).not.toContain(REFRAME_LABEL);
    const called: Called = [];
    const other = await kitWith(called);
    await failed(other, 1);
    const card = await cardOf(other, "step_failed");
    await expect(other.cards.reframeFrom("telegram", card.id)).rejects.toMatchObject({ status: 409 });
    expect(called).toEqual([]);
  });
});
