import { afterEach, describe, expect, it } from "vitest";
import type { ProposalView, ReadinessItem, WorkbenchEvent } from "@workbench/contracts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { planMarkdown } from "../bots/plan-markdown.ts";
import { cleanMobileKits, mobileKit } from "./cardmsg-kit.ts";

// 0.5.8 51g item 3: a plan card's revision moves with readiness (an engine login, a free slot) without an event of its
// own; 지금 and the messenger copy then answered 「바뀌었습니다」 to a person who did nothing wrong. Now the card service's
// look (every 30 s in the gateway; called directly here — no timers, no wall clock) publishes `bots.changed` when the SAME
// plan revision shows another card revision, and the messenger copy follows.

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

const PLAN = "# 작전지도\n\n## 목표\n요청서를 완성한다";
const item = (ok: boolean): ReadinessItem => ({ id: "engine", label: "Claude 로그인", detail: ok ? null : "로그인이 필요합니다", fix: null, ok });

describe("item 3: readiness moves a plan card → bots.changed", () => {
  it("retires an unapprovable second team proposal on both messengers and restores it when the project can accept it", async () => {
    const k = await mobileKit({ providers: true });
    let blocked = false;
    k.stand!.proposals.teamCreationBlocker = () => blocked ? "이미 팀이 있습니다." : null;
    const bindings = [await k.pair(k.telegram), await k.pair(k.slack)];
    blocked = true;
    k.mobile.schedule(); await k.settle();
    // A second read distinguishes a disappearing proposal from a decision still being committed.
    k.mobile.schedule(); await k.settle();
    for (const b of bindings) expect(k.t.store.channels.mobile.openCards(b.id).some(c => c.cardId === "plan:p1")).toBe(false);
    blocked = false;
    k.mobile.schedule(); await k.settle();
    for (const b of bindings) expect(k.t.store.channels.mobile.openCards(b.id).some(c => c.cardId === "plan:p1")).toBe(true);
  });
  it("keeps one approval message per messenger when only the number of free slots changes", async () => {
    const k = await mobileKit({ providers: true });
    const proposals = k.stand!.proposals;
    let limit = 10;
    proposals.view = async () => {
      const readiness = [{ id: "room", label: "동시에 돌릴 여유", ok: true, detail: `지금 1개 실행 중 · 한 번에 ${limit}개까지`, fix: null }];
      const { revision } = proposals.current("p1")!;
      return { plan: planMarkdown({ ...revision, readiness }), readiness } as ProposalView;
    };
    const tg = await k.pair(k.telegram);
    const sl = await k.pair(k.slack);
    const sent = () => [tg, sl].map((binding) => k.t.store.channels.auditList({ bindingId: binding.id, limit: 100 })
      .filter((e) => e.target === "plan:p1" && (e.action === "card.sent" || e.action === "card.resent")).length);
    expect(sent()).toEqual([1, 1]);
    const original = (await k.cards.list()).cards.find((c) => c.id === "plan:p1")!;
    for (limit of [15, 16, 10]) {
      await k.cards.look();
      await k.settle();
    }
    expect(sent()).toEqual([1, 1]);
    expect((await k.cards.list()).cards.find((c) => c.id === original.id)?.revision).toBe(original.revision);
    await k.cards.decideFrom("pc", original.id, { choiceId: "snooze", revision: original.revision });
    await k.settle();
    for (const binding of [tg, sl]) {
      expect(k.t.store.channels.mobile.openCards(binding.id).some((c) => c.cardId === original.id)).toBe(false);
    }
  });

  it("published once per movement, only for the same plan revision; the messenger copy shows the new revision", async () => {
    const k = await mobileKit({ providers: true });
    let ready = false;
    k.stand!.proposals.view = async () => ({ plan: PLAN, readiness: [item(ready)] }) as unknown as ProposalView;
    await k.pair(k.telegram);
    const events: WorkbenchEvent[] = [];
    k.t.bus.subscribe((event) => { if (event.type === "bots.changed") events.push(event); });

    await k.cards.look(); // the first sight is the baseline: nothing to announce
    const first = (await k.cards.list()).cards.find((card) => card.kind === "plan_approval")!;
    await k.settle();
    expect(events).toEqual([]);

    ready = true; // the person logged in to the engine at the PC: no event comes from that
    await k.cards.look();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "bots.changed", proposalId: "p1", cards: true });
    const second = (await k.cards.list()).cards.find((card) => card.kind === "plan_approval")!;
    expect(second.revision).not.toBe(first.revision);
    await k.cards.look();
    expect(events).toHaveLength(1); // nothing moved again

    // The messenger copy follows the event: its open card row is the new revision.
    await k.settle();
    const binding = k.t.store.channels.bindings().find((entry) => entry.kind === "telegram")!;
    const rows = k.t.store.channels.mobile.openCards(binding.id).filter((row) => row.cardId === second.id);
    expect(rows.map((row) => row.revision)).toEqual([second.revision]);

    // A decision on the revision now shown goes through (the person did nothing wrong).
    const decision = await k.cards.decideFrom("pc", second.id, { choiceId: "snooze", revision: second.revision });
    expect(decision.choiceId).toBe("snooze");
  });

  it("a new plan revision (its own event) is not announced again by the look", async () => {
    const k = await mobileKit({ providers: true });
    const events: WorkbenchEvent[] = [];
    k.t.bus.subscribe((event) => { if (event.type === "bots.changed") events.push(event); });
    await k.cards.look();
    const current = k.stand!.proposals.current("p1")!;
    k.stand!.proposals.current = () => ({ ...current, revision: { ...current.revision, hash: "n".repeat(64), title: "새 판" }, number: 3 });
    await k.cards.look();
    expect(events).toEqual([]);
  });
});
