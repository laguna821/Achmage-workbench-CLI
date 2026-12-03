import { afterEach, describe, expect, it } from "vitest";
import type { StopKind } from "@workbench/contracts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { basisFields, buttonLabel, unshown } from "./cardmsg-text.ts";
import { MARK, cleanMobileKits, mobileKit, press } from "./cardmsg-kit.ts";
import { cardOf, PROVIDED, SETUPS, state, TABLE, TEXT_ANSWER } from "./cardmsg-hc22-table.ts";
import type { FakeAdapter } from "./fake-adapter.ts";

// HC-22, generated: for every stop kind and every choice, deciding through each messenger (the in-memory Telegram and
// Slack, through the real channel core and the mobile module) leaves the same run / grant / provider state as deciding
// on the PC route (`decideFrom("pc", …)`), and the concatenated messenger text carries every basis field of the PC card
// verbatim. The fixed deny list is not a card (it is never offered anywhere).

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

const flat = (text: string) => text.replace(/\s+/g, "");

async function viaMessenger(kind: StopKind, choiceId: string, which: "telegram" | "slack") {
  const k = await mobileKit({ providers: PROVIDED.has(kind) });
  const adapter: FakeAdapter = which === "telegram" ? k.telegram : k.slack;
  await k.pair(adapter);
  await SETUPS[kind](k);
  await k.settle();
  const card = await cardOf(k, kind);
  const chat = which === "slack" ? "U0HONG" : "555";
  // HC-22 ②: the messenger text carries every basis field of the PC card verbatim (whitespace where a message was cut aside).
  // The expected side is the RAW card (nothing cleaned); the shown side read back (quote prefixes off, ⟦U+…⟧ read).
  const all = flat(unshown(adapter.sent.filter((entry) => entry.chat.chatId === chat || entry.chat.chatId.startsWith("C")).map((entry) => entry.out.text).join("\n")));
  for (const field of basisFields(card)) expect(all, `${kind}: basis field ${field.slice(0, 40)}`).toContain(flat(field));
  expect(all).not.toContain(MARK);
  const choice = card.choices.find((entry) => entry.id === choiceId)!;
  if (choice.text) {
    await press(k, adapter, buttonLabel(choice), { cardId: card.id });
    // The answer is said where the card is (its topic / thread): a line elsewhere is not taken (finding 10).
    const row = k.t.store.channels.mobile.openCards(k.t.store.channels.bindings().find((binding) => binding.kind === which)!.id).find((entry) => entry.cardId === card.id)!;
    await adapter.deliver({ ...adapter.message(TEXT_ANSWER, { userId: chat }), ...(row.thread ? { thread: row.thread } : {}) });
  } else await press(k, adapter, buttonLabel(choice), { cardId: card.id });
  await k.settle();
  return { k, card };
}

async function viaPc(kind: StopKind, choiceId: string) {
  const k = await mobileKit({ providers: PROVIDED.has(kind) });
  await SETUPS[kind](k);
  await k.settle();
  const card = await cardOf(k, kind);
  const choice = card.choices.find((entry) => entry.id === choiceId)!;
  await k.cards.decideFrom("pc", card.id, { choiceId, revision: card.revision, ...(choice.text ? { text: TEXT_ANSWER } : {}) });
  await k.settle();
  return { k, card };
}

describe("HC-22: every stop kind × every choice — the messenger decides as the PC does", () => {
  it("the table covers the whole registry", () => {
    // 0.5.8 53b: 13 with the outward card; 55a: 16 with the amend unit's three.
    expect(new Set(TABLE.map(([kind]) => kind)).size).toBe(16);
  });

  it.each(TABLE)("%s / %s", async (kind, choiceId) => {
    const probe = await mobileKit({ providers: PROVIDED.has(kind) });
    await SETUPS[kind](probe);
    await probe.settle();
    const offered = (await cardOf(probe, kind)).choices.map((choice) => choice.id);
    // A member's question offers its picks too; the registry's fixed choice is what the table walks.
    if (!offered.includes(choiceId)) return;
    const pc = await viaPc(kind, choiceId);
    const expected = await state(pc.k);
    for (const which of ["telegram", "slack"] as const) {
      const { k } = await viaMessenger(kind, choiceId, which);
      const got = await state(k);
      expect(got, `${kind}/${choiceId} via ${which}`).toEqual(expected);
      // The journal names the place (HC-23).
      if (!PROVIDED.has(kind)) {
        const last = k.t.runs.runs().flatMap((run) => k.t.store.bots.runs.journal(run.workId)).filter((entry) => entry.kind === "decided" || entry.kind === "ended").at(-1);
        expect(JSON.stringify(last ?? {}), `${kind}/${choiceId}`).toContain(which === "telegram" ? "텔레그램에서 정함" : "Slack에서 정함");
      } else expect(k.calls.length, `${kind}/${choiceId}`).toBe(pc.k.calls.length);
      // The decided message lost its buttons and says what was decided, where.
      const adapter = which === "telegram" ? k.telegram : k.slack;
      expect(adapter.edits.some((edit) => edit.out.text.startsWith("정함: ") && edit.out.text.includes(which === "telegram" ? "(텔레그램에서" : "(Slack에서") && !(edit.out.buttons ?? []).length), `${kind}/${choiceId} edited`).toBe(true);
    }
  });

  it("a member's question: each pick is decided from the messenger as at the PC", async () => {
    for (const pick of ["pick:0", "pick:1"]) {
      const pc = await viaPc("question", pick);
      for (const which of ["telegram", "slack"] as const) {
        const { k } = await viaMessenger("question", pick, which);
        expect(await state(k)).toEqual(await state(pc.k));
      }
    }
  });
});
