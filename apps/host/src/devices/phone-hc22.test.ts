import { afterEach, describe, expect, it } from "vitest";
import { CARD_CHANGED, type CardDecision, type CardsList, type PersonCard, type StopKind } from "@workbench/contracts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { cleanMobileKits, mobileKit } from "../channels/cardmsg-kit.ts";
import { cardOf, PROVIDED, SETUPS, state, TABLE, TEXT_ANSWER } from "../channels/cardmsg-hc22-table.ts";
import { cleanPhoneKits, phoneKit, type PhoneKit } from "./phone-kit.ts";

// 0.5.8 54c — HC-22 / HC-23 / HC-26 on the phone place, through the REAL device path (a paired RemotePeer → the device
// gateway's admission → the PC's own routes). Generated from the mobile unit's table (channels/cardmsg-hc22-table.ts):
// for every stop kind and every choice, deciding on the phone screen leaves the same run / grant / provider state as
// deciding on the PC (`decideFrom("pc", …)`), and the journal names the phone.

afterEach(async () => { await cleanPhoneKits(); await cleanMobileKits(); await cleanProvisionRigs(); });

const decidePath = (cardId: string) => `/api/bots/cards/${encodeURIComponent(cardId)}/decide`;

/** A phone gateway with the setup of `kind` made, and a phone holding every project (HC-26: the PC's whole list). */
async function phoneWith(kind: StopKind) {
  const p = await phoneKit({ providers: PROVIDED.has(kind) });
  // The stand-in grant names a project that does not exist; on the phone it must be one the device can hold.
  if (p.stand) { const work = p.t.manager.createWork({ title: "허락 범위의 프로젝트" }); (p.stand.grants.list()[0] as { workId: string }).workId = work.id; }
  await SETUPS[kind](p.k);
  await p.settle();
  const { peer, grant } = await p.enroll([...p.t.manager.view.works.keys()]);
  return { p, peer, grant };
}

async function viaPc(kind: StopKind, choiceId: string) {
  const k = await mobileKit({ providers: PROVIDED.has(kind) });
  await SETUPS[kind](k);
  await k.settle();
  const card = await cardOf(k, kind);
  const choice = card.choices.find((entry) => entry.id === choiceId)!;
  await k.cards.decideFrom("pc", card.id, { choiceId, revision: card.revision, ...(choice.text ? { text: TEXT_ANSWER } : {}) });
  await k.settle();
  return k;
}

async function phoneList(p: PhoneKit, peer: Parameters<PhoneKit["call"]>[0]) {
  const answer = await p.call(peer, "GET", "/api/bots/cards");
  expect(answer.status).toBe(200);
  return answer.value as unknown as CardsList;
}

describe("HC-22 on the phone place: every stop kind × every choice decides as the PC does", () => {
  it("the table covers the whole registry", () => { expect(new Set(TABLE.map(([kind]) => kind)).size).toBe(16); });

  it.each(TABLE)("%s / %s", async (kind, choiceId) => {
    const probe = await mobileKit({ providers: PROVIDED.has(kind) });
    await SETUPS[kind](probe);
    await probe.settle();
    const offered = (await cardOf(probe, kind)).choices.map((choice) => choice.id);
    if (!offered.includes(choiceId)) return;
    const expected = await state(await viaPc(kind, choiceId));

    const { p, peer } = await phoneWith(kind);
    const pcCard = await cardOf(p.k, kind);
    // HC-26 / HC-01: the phone is shown the PC's card itself (every basis field, every choice with its effect).
    const card = (await phoneList(p, peer)).cards.find((entry) => entry.id === pcCard.id) as PersonCard;
    expect(card).toEqual(pcCard);
    const choice = card.choices.find((entry) => entry.id === choiceId)!;
    // A body that names a place is not read: the place is the route's.
    const answer = await p.call(peer, "POST", decidePath(card.id), { choiceId, revision: card.revision, place: "pc", ...(choice.text ? { text: TEXT_ANSWER } : {}) });
    expect(answer.status, `${kind}/${choiceId} ${JSON.stringify(answer.value)}`).toBe(200);
    expect((answer.value as unknown as CardDecision).place).toBe("phone");
    await p.settle();
    expect(await state(p.k), `${kind}/${choiceId}`).toEqual(expected);
    if (!PROVIDED.has(kind)) {
      const last = p.t.runs.runs().flatMap((run) => p.t.store.bots.runs.journal(run.workId)).filter((entry) => entry.kind === "decided" || entry.kind === "ended").at(-1);
      expect(JSON.stringify(last ?? {}), `${kind}/${choiceId}`).toContain("휴대폰에서 정함");
    }
  });

  it("a member's question: each pick from the phone as at the PC", async () => {
    for (const pick of ["pick:0", "pick:1"]) {
      const expected = await state(await viaPc("question", pick));
      const { p, peer } = await phoneWith("question");
      const card = (await phoneList(p, peer)).cards.find((entry) => entry.kind === "question")!;
      expect((await p.call(peer, "POST", decidePath(card.id), { choiceId: pick, revision: card.revision })).status).toBe(200);
      await p.settle();
      expect(await state(p.k)).toEqual(expected);
    }
  });
});

describe("HC-23 on the phone: stale, replay, the journal", () => {
  it("an old revision decides nothing (409 「바뀌었습니다」); the same revision twice is the first result; the journal says 휴대폰", async () => {
    const { p, peer } = await phoneWith("hold");
    const card = (await phoneList(p, peer)).cards.find((entry) => entry.kind === "hold")!;
    const stale = await p.call(peer, "POST", decidePath(card.id), { choiceId: "once", revision: "0".repeat(64) });
    expect(stale.status).toBe(409);
    expect(stale.value.message).toBe(CARD_CHANGED);
    expect(p.answers).toEqual([]);
    const first = await p.call(peer, "POST", decidePath(card.id), { choiceId: "once", revision: card.revision });
    expect(first.status).toBe(200);
    await p.settle();
    const again = await p.call(peer, "POST", decidePath(card.id), { choiceId: "deny", revision: card.revision });
    expect(again.status).toBe(200);
    expect(again.value).toMatchObject({ again: true, choiceId: "once", place: "phone" });
    expect(p.answers).toEqual(["once"]);
    const journal = p.t.runs.runs().flatMap((run) => p.t.store.bots.runs.journal(run.workId)).filter((entry) => entry.kind === "decided");
    expect(journal.at(-1)?.decision).toMatch(/· 휴대폰에서 정함$/);
  });
});

describe("HC-26 on the phone: the list is the PC's, cut only to the device's projects", () => {
  it("every project granted → the PC's list; one project → that project's cards only (none of no project)", async () => {
    const p = await phoneKit({ providers: true });
    const other = p.t.manager.createWork({ title: "휴대폰에 허용하지 않은 프로젝트" });
    (p.stand!.grants.list()[0] as { workId: string }).workId = other.id;
    await SETUPS.hold(p.k);
    await p.settle();
    const pc = await p.cards.list();
    const run = p.t.runs.runs()[0]!;
    const all = await p.enroll([...p.t.manager.view.works.keys()]);
    const shown = await phoneList(p, all.peer);
    expect(shown.cards.map((card) => card.id)).toEqual(pc.cards.map((card) => card.id));
    expect(shown.passages.map((entry) => entry.id)).toEqual(pc.passages.map((entry) => entry.id));
    const one = await p.enroll([run.workId]);
    const cut = await phoneList(p, one.peer);
    // Review F4: a device that does not hold every project sees no card of no project (an expert's case, memory, a plan).
    expect(cut.cards.map((card) => card.id)).toEqual(pc.cards.filter((card) => card.subject.workId === run.workId).map((card) => card.id));
    expect(pc.cards.some((card) => card.subject.workId === null)).toBe(true);
    expect(cut.cards.some((card) => card.subject.workId === other.id)).toBe(false);
    // A card of a project it does not hold is refused, also by a guessed id.
    const foreign = pc.cards.find((card) => card.subject.workId === other.id)!;
    const refused = await p.call(one.peer, "POST", decidePath(foreign.id), { choiceId: foreign.choices[0]!.id, revision: foreign.revision });
    expect(refused.status).toBe(403);
    expect(p.calls).toEqual([]);
  });
});

describe("what the person allowed the device is its command level (one concept with the messengers')", () => {
  it("읽기만 decides nothing; 읽기와 세우기만 refuses but never approves; 전부 approves — and 멈춤 / 이어 가기 follow the same rule", async () => {
    const p = await phoneKit();
    await SETUPS.hold(p.k);
    await p.settle();
    const workId = p.t.runs.runs()[0]!.workId;
    const card = (await p.cards.list()).cards.find((entry) => entry.kind === "hold")!;
    const readOnly = await p.enroll([workId], ["read"]);
    const r1 = await p.call(readOnly.peer, "POST", decidePath(card.id), { choiceId: "deny", revision: card.revision });
    expect(r1.status).toBe(403);
    expect(r1.value.message).toContain("PC에서 정해 주세요");
    const stopper = await p.enroll([workId], ["read", "cancel"]);
    const r2 = await p.call(stopper.peer, "POST", decidePath(card.id), { choiceId: "once", revision: card.revision });
    expect(r2.status).toBe(403);
    expect(p.answers).toEqual([]);
    const runId = p.t.runs.runs()[0]!.id;
    expect((await p.call(stopper.peer, "POST", `/api/bots/runs/${runId}/pause`, {})).status).toBe(200);
    expect((await p.call(stopper.peer, "POST", `/api/bots/runs/${runId}/resume`, {})).status).toBe(403);
    const all = await p.enroll([workId], ["read", "approve"]);
    expect((await p.call(all.peer, "POST", `/api/bots/runs/${runId}/resume`, {})).status).toBe(200);
    await p.settle();
    const fresh = (await p.cards.list()).cards.find((entry) => entry.kind === "hold")!;
    expect((await p.call(stopper.peer, "POST", decidePath(fresh.id), { choiceId: "deny", revision: fresh.revision })).status).toBe(200);
    await p.settle();
    expect(p.answers).toEqual(["deny"]);
    const pauses = p.t.store.bots.runs.journal(workId).filter((entry) => /멈춤|이어/.test(entry.decision ?? ""));
    expect(pauses.map((entry) => entry.decision)).toEqual(expect.arrayContaining([expect.stringMatching(/휴대폰에서 정함$/)]));
  });
});
