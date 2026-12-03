import { afterEach, describe, expect, it } from "vitest";
import type { ProposalView, ReadinessItem, WorkbenchEvent } from "@workbench/contracts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { cleanMobileKits, mobileKit } from "./cardmsg-kit.ts";

// 0.5.8 51g item 3: a plan card's revision moves with readiness (an engine login, a free slot) without an event of its
// own; 지금 and the messenger copy then answered 「바뀌었습니다」 to a person who did nothing wrong. Now the card service's
// look (every 30 s in the gateway; called directly here — no timers, no wall clock) publishes `bots.changed` when the SAME
// plan revision shows another card revision, and the messenger copy follows.

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

const PLAN = "# 작전지도\n\n## 목표\n요청서를 완성한다";
const item = (ok: boolean): ReadinessItem => ({ id: "engine", label: "Claude 로그인", detail: ok ? null : "로그인이 필요합니다", fix: null, ok });

describe("item 3: readiness moves a plan card → bots.changed", () => {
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
