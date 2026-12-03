import type { ChannelKind, Expert, MessengerCommand, Session, TableView } from "@workbench/contracts";
import type { StandInEngine } from "../channels/test-kit.ts";
import { attachTable, type TableWire } from "./table-wire.ts";
import { cleanTalkKits, settleTalk, talkKit, utcDay, type TalkKit } from "./talk-kit.ts";

// One gateway for the tests of bots/table-* and channels/table-*: the talk kit (real database, sessions, experts, the
// grant broker, the talk wire, the channel core with in-memory Telegram / Slack, stand-in engines) plus the 원탁 wire,
// as main.ts joins them. The clock is the kit's (injected); the day is the UTC date (a fixed rule).

export type TableKit = TalkKit & { table: TableWire; levels: Record<ChannelKind, MessengerCommand> };

export async function tableKit(options: { slack?: boolean; vault?: boolean } = {}): Promise<TableKit> {
  const kit = await talkKit({ ...(options.slack ? { slack: true } : {}), ...(options.vault ? { vault: true } : {}) });
  const levels: Record<ChannelKind, MessengerCommand> = { telegram: "all", slack: "all" };
  const table = attachTable({ bots: kit.bots, store: kit.store, manager: kit.manager, experts: kit.experts, grants: kit.grants, bus: kit.bus,
    scrub: (text) => text.replaceAll("sk-SECRET", "[숨김]"), talk: kit.wire.talk,
    channel: { addExtension: (extension) => kit.core.use(extension), level: (kind) => levels[kind] }, tickMs: 3_600_000, now: () => kit.clock.now, dayOf: utcDay });
  const stop = kit.stopAll;
  kit.stopAll = async () => { table.close(); await stop(); };
  return Object.assign(kit, { table, levels });
}

export const cleanTableKits = cleanTalkKits;

export async function settleTable(kit: TableKit) {
  for (let round = 0; round < 4; round += 1) {
    await settleTalk(kit);
    await kit.table.table.idle();
    await kit.table.messenger?.idle();
  }
}

/** An expert (Claude stand-in by default) with a role note. */
export function expertNamed(kit: TableKit, name: string, provider: "claude" | "codex" = "claude"): Expert {
  return kit.experts.create({ name, provider, model: null, effort: null, role: `# ${name}\n\n## 맡는 일\n- ${name}의 일을 합니다.` }).expert;
}

/** The stand-in engine of a seat's conversation. */
export function engineOf(kit: TableKit, session: Session): StandInEngine {
  return (session.provider === "codex" ? kit.codex : kit.claude) as StandInEngine;
}

/** The seat's conversation says `text` and its turn ends (completed unless told). */
export async function answer(kit: TableKit, view: TableView, seatIndex: number, text: string, status: "completed" | "interrupted" | "failed" = "completed") {
  const seat = view.room.seats[seatIndex]!;
  const session = kit.manager.view.sessions.get(seat.sessionId)!;
  const engine = engineOf(kit, session);
  engine.say(seat.sessionId, text);
  engine.finish(seat.sessionId, status);
  await settleTable(kit);
  return kit.table.table.view(view.room.id);
}

/** Whether a seat's conversation has a turn running now. */
export const speaking = (kit: TableKit, view: TableView, seatIndex: number) => engineOf(kit, kit.manager.view.sessions.get(view.room.seats[seatIndex]!.sessionId)!).running(view.room.seats[seatIndex]!.sessionId);

export { cleanTalkKits };
