import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChannelKind, MessengerCommand, PersonCard } from "@workbench/contracts";
import type { EventBus } from "../bus.ts";
import type { ChannelExtension } from "../channels/core.ts";
import type { MobileStore } from "../channels/cardmsg-store.ts";
import type { SessionManager } from "../sessions.ts";
import type { Store } from "../store.ts";
import type { AttentionNumber } from "./attention.ts";
import type { GatewayBots } from "./gateway.ts";
import { handleSheets } from "./sheet-http.ts";
import { SheetMessenger } from "./sheet-messenger.ts";
import { SheetService } from "./sheet-service.ts";

// 0.5.8 55c put together in the gateway (main.ts calls this once, after the talk's attention number exists and BEFORE the
// mobile messenger module, so 「넘겨주는 글」 in a run's 줄기 is seen first): the sheet service over the gateway's records,
// its routes, its minute's look for the weekly page, and its messenger module.

export function attachSheets(options: {
  bots: GatewayBots; store: Store; manager: SessionManager; bus: EventBus; scrub: (text: string) => string; dataDir: string;
  attention: AttentionNumber;
  vaultRoot: () => string | null;
  channel?: { addExtension: (extension: ChannelExtension) => void; mobileStore: MobileStore; level: (kind: ChannelKind) => MessengerCommand } | null;
  tickMs?: number; now?: () => number;
  /** scripts/sheets-check.ts: the rig-only route that makes a week at once. */
  rig?: boolean;
}): { sheets: SheetService; messenger: SheetMessenger | null; http: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>; close: () => void } {
  const { bots, store, manager } = options;
  const sheets = new SheetService({
    store: store.sheets,
    bots: store.bots,
    works: () => manager.view.works,
    ledger: (runId) => bots.ledger.runLedger(runId),
    results: (runId) => bots.results.results(runId),
    cards: async (): Promise<readonly PersonCard[]> => (await bots.cards.list()).cards,
    documents: manager.documents,
    talks: () => store.talk.talks(null, 1_000),
    attention: options.attention,
    dataDir: options.dataDir,
    vaultRoot: options.vaultRoot,
    scrub: options.scrub,
    publish: (event) => options.bus.publish(event),
    ...(options.now ? { now: options.now } : {}),
  });
  sheets.rig = options.rig === true;
  let messenger: SheetMessenger | null = null;
  if (options.channel) {
    messenger = new SheetMessenger({ sheets, store: store.sheets, mobile: options.channel.mobileStore, channels: store.channels, runs: () => bots.runs.runs(null), level: options.channel.level, dataDir: options.dataDir });
    sheets.onWeekly = (page) => messenger!.weeklyChanged(page);
    options.channel.addExtension(messenger);
  }
  sheets.start(options.tickMs);
  void sheets.tick().catch(() => undefined);
  return { sheets, messenger, http: (req, res, url) => handleSheets(sheets, req, res, url), close: () => sheets.stop() };
}
