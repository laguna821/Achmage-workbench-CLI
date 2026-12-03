import { afterEach, describe, expect, it } from "vitest";
import { CARD_LINK_KEY, cardScreenUrl, type DeviceGrant, type SequencedEvent } from "@workbench/contracts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { cleanMobileKits } from "../channels/cardmsg-kit.ts";
import { SETUPS } from "../channels/cardmsg-hc22-table.ts";
import { cardParts } from "../channels/cardmsg-text.ts";
import type { SessionManager } from "../sessions.ts";
import { cleanPhoneKits, phoneKit } from "./phone-kit.ts";
import { phoneBots } from "./phone-bots.ts";
import { scopedEvent } from "./scope.ts";

// 0.5.8 54c — 「화면에서 열기」 on a messenger card (only when the gateway knows a phone's address), the phone's events,
// and whose project a card is (the resolver agrees with the card's own subject for every kind the builders make).

afterEach(async () => { await cleanPhoneKits(); await cleanMobileKits(); await cleanProvisionRigs(); });

describe("「화면에서 열기」", () => {
  it("a card's address on the phone screen; no address → no line", async () => {
    expect(cardScreenUrl("https://desk.tail1a2b.ts.net/", "hold:s1:1")).toBe(`https://desk.tail1a2b.ts.net/#${CARD_LINK_KEY}=hold%3As1%3A1`);
    const p = await phoneKit();
    await SETUPS.hold(p.k);
    await p.settle();
    const card = (await p.cards.list()).cards[0]!;
    expect(cardParts(card, null).text).not.toContain("화면에서 열기");
    expect(cardParts(card, null, cardScreenUrl("https://desk.tail1a2b.ts.net", card.id)).text.trimEnd().endsWith(`화면에서 열기: https://desk.tail1a2b.ts.net/#card=${encodeURIComponent(card.id)}`)).toBe(true);
  });

  it("the gateway knows the address only while remote access is on, the address is a phone's and a device is paired", async () => {
    const p = await phoneKit();
    const config = (publicUrl: string) => p.local("/api/devices/config", { method: "PUT", body: JSON.stringify({ enabled: true, listenHost: "127.0.0.1", port: 0, publicUrl }) });
    expect(p.devices.screenUrl()).toBeNull(); // on, nobody paired, no page address
    const work = p.t.manager.createWork({ title: "연결 검사" });
    const { peer } = await p.enroll([work.id], ["read"]);
    peer.close();
    expect(p.devices.screenUrl()).toBeNull(); // paired, but no page address
    await config("https://desk.tail1a2b.ts.net");
    expect(p.devices.screenUrl()).toBe("https://desk.tail1a2b.ts.net");
    await config("http://127.0.0.1:9");
    expect(p.devices.screenUrl()).toBeNull(); // this PC's own address is not a phone's
  });
});

describe("the phone's events", () => {
  const grant = { workIds: ["w1"] } as DeviceGrant;
  const manager = { view: { sessions: new Map() }, documents: { find: () => null } } as unknown as SessionManager;
  const event = (fields: Record<string, unknown>) => ({ seq: 1, epoch: "e", type: "bots.changed", proposalId: "p", workId: null, teamId: "t", runId: "r", ...fields }) as unknown as SequencedEvent;
  it("a change of one of its projects as it is; of no project without ids; of another project never", () => {
    expect(scopedEvent(event({ workId: "w1" }), manager, grant)).toMatchObject({ workId: "w1", runId: "r" });
    expect(scopedEvent(event({ workId: null }), manager, grant)).toMatchObject({ workId: null, runId: null, proposalId: null, teamId: null });
    expect(scopedEvent(event({ workId: "w2" }), manager, grant)).toBeNull();
    expect(scopedEvent(event({ workId: "w2", caseId: "k" }), manager, grant)).toMatchObject({ workId: null, runId: null, caseId: "k" });
  });
});

describe("whose project a card is", () => {
  it("the resolver agrees with every listed card's subject (and an unknown id is nobody's)", async () => {
    const p = await phoneKit({ providers: true });
    for (const kind of ["hold", "question", "needs_check", "step_failed", "outward"] as const) await SETUPS[kind](p.k);
    await p.settle();
    const list = await p.cards.list();
    expect(list.cards.length).toBeGreaterThan(5);
    for (const card of list.cards) expect(p.records.cardWork(card.id), card.id).toBe(card.subject.workId);
    for (const entry of list.passages) expect(p.records.cardWork(entry.id), entry.id).toBe(entry.subject.workId);
    const bare = phoneBots({ runs: () => [], proposal: () => null, grant: () => null, draft: () => null });
    for (const id of ["", "hold", "hold:", "plan:nope", "widen:nope:k", "outward:nope", "something:else"]) expect(bare.cardWork(id), id).toBeUndefined();
  });
});
