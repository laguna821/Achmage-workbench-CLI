import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session, TranscriptItem } from "@workbench/contracts";
import { GrantBroker } from "./grant-broker.ts";
import { AT, openOfferKit, settleOffers, type OfferKit, type OfferKitOptions } from "./offer-kit.ts";
import { attachTalk, type TalkWire } from "./talk-wire.ts";

// One gateway for the tests of bots/talk-*: the offers' kit (real database, sessions, experts, proposals, runs, cases,
// the channel core with in-memory Telegram / Slack, the stand-in engines) plus the grant broker and the talk wire, as
// main.ts joins them. The clock is the kit's (injected); the day is the UTC date (a fixed rule, never today's date).

export const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const dirs: string[] = [];
const live: { stop: () => Promise<void> }[] = [];

export async function cleanTalkKits() {
  for (const kit of live.splice(0).reverse()) await kit.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export type TalkKit = OfferKit & { grants: GrantBroker; wire: TalkWire; vault: string | null; setVault: (path: string | null) => void; stopAll: () => Promise<void> };

export async function talkKit(options: OfferKitOptions & { vault?: boolean } = {}): Promise<TalkKit> {
  const dir = mkdtempSync(join(tmpdir(), "wb-talk-"));
  dirs.push(dir);
  const clock = { now: AT };
  const kit = openOfferKit(dir, clock, options);
  const { store, manager, bus, experts, bots, core } = kit;
  const grants = new GrantBroker({ store: store.grants, view: (id) => manager.grantView(id), fixed: () => ({ roots: experts.protectedRoots().map((root) => ({ path: root.path, access: "write" as const, rule: "deny:expert", reason: root.reason })), home: join(dir, "home"), gatewayPorts: [], needles: [] }),
    scrub: (text) => text, notice: (id, item) => manager.sink.upsertItem(id, item), workExists: (id) => manager.view.works.has(id), now: () => clock.now });
  manager.grantGate = (sessionId) => grants.governed(sessionId);
  // The connected vault: a fixture folder of the test's own (never a person's vault).
  let vault: string | null = null;
  if (options.vault) { vault = join(dir, "fixture-vault"); mkdirSync(join(vault, "01. Inbox"), { recursive: true }); mkdirSync(join(vault, "20. Information"), { recursive: true }); }
  const holder = { vault };
  const wire = attachTalk({ bots, store, manager, experts, grants, bus, scrub: (text) => text.replaceAll("sk-SECRET", "[숨김]"), dataDir: kit.dataDir, offers: kit.offers,
    channel: { addExtension: (extension) => core.use(extension), setPointer: (bindingId, sessionId) => { core.setPointer(bindingId, sessionId); } },
    vaultRoot: () => holder.vault, tickMs: 3_600_000, now: () => clock.now, dayOf: utcDay });
  await core.start();
  const stopAll = async () => { wire.close(); await kit.stop(); };
  const handle: TalkKit = Object.assign(kit, { grants, wire, vault, setVault: (path: string | null) => { holder.vault = path; }, stopAll });
  live.push({ stop: stopAll });
  return handle;
}

/** Everything set in motion settled (the core, the offers, the talk messenger). */
export async function settleTalk(kit: TalkKit) {
  for (let round = 0; round < 4; round += 1) {
    await settleOffers(kit);
    await kit.wire.messenger?.idle();
  }
}

export const userItems = (kit: TalkKit, sessionId: string) => kit.manager.items(sessionId).items.filter((item): item is Extract<TranscriptItem, { kind: "user" }> => item.kind === "user");
export const sessionOf = (kit: TalkKit, id: string): Session => kit.manager.view.sessions.get(id)!;

/** An expert with a desk conversation (Claude stand-in by default). */
export function expertWithDesk(kit: TalkKit, name = "MFT 연구 전문가", provider: "claude" | "codex" = "claude") {
  const view = kit.experts.create({ name, provider, model: null, effort: null, role: "# MFT 연구 전문가\n\n## 맡는 일\n- MFT 문헌을 따라갑니다." });
  const desk = kit.experts.desk(view.expert.id);
  return { expert: view.expert, desk };
}
