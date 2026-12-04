import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChannelKind, Expert, MessengerCommand, WorkbenchEvent } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { EventBus } from "../bus.ts";
import type { ChannelExtension } from "../channels/core.ts";
import { TableMessenger } from "../channels/table-messenger.ts";
import type { SessionManager } from "../sessions.ts";
import type { Store } from "../store.ts";
import type { ExpertService } from "./experts.ts";
import type { GatewayBots } from "./gateway.ts";
import type { GrantBroker } from "./grant-broker.ts";
import { handleTable } from "./table-http.ts";
import { TableService, TableWithdrawn } from "./table-service.ts";
import { tableCommands } from "./table-tool.ts";
import type { TalkService } from "./talk-service.ts";
import { TALK_GRANT_HASH } from "./talk-service.ts";
import { TALK_READ, TALK_SUBJECT } from "./talk-wire.ts";

// 0.5.8 54a put together in the gateway (main.ts calls this once, after the talk wire): the 원탁 service, its seats'
// run settings around the experts' (and the talk's), its `workbench-bot` kind, its grant (the talk's read-only one), its
// messenger module (added to the channel's list), its routes (inside /api/experts) and its minute's look (quiet rooms).

export function attachTable(options: {
  bots: GatewayBots; store: Store; manager: SessionManager; experts: ExpertService; grants: GrantBroker; bus: EventBus; scrub: (text: string) => string;
  talk: TalkService;
  /** The messenger: its module door, its command level (absent in a one-off command-line gateway). */
  channel?: { addExtension: (extension: ChannelExtension) => void; level: (kind: ChannelKind) => MessengerCommand } | null;
  tickMs?: number; now?: () => number; dayOf?: (at: number) => string;
}): { table: TableService; messenger: TableMessenger | null; http: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>; close: () => void } {
  const { bots, store, manager, experts, grants, bus, talk } = options;
  const publish = (event: WorkbenchEvent) => bus.publish(event);
  const expertOf = (id: string): Expert | null => { try { return experts.get(id); } catch { return null; } };

  const table = new TableService({
    store: store.table,
    experts: { get: expertOf, folder: (expert) => experts.folder(expert) },
    expertsRoot: experts.root,
    sessions: () => manager.view.sessions,
    items: (sessionId) => manager.items(sessionId).items,
    createSession: (workId, request, activate) => manager.createSession(workId, request, activate),
    markTable: (sessionId, tableId) => manager.markTable(sessionId, tableId),
    // The talk's grant: the broker's read-only rules + workbench-bot, one per expert (the same one its 커피챗 use).
    bindGrant: (sessionId, expert) => {
      const grantId = grants.createGrant(TALK_READ, { expertId: expert.id, missionId: TALK_SUBJECT }, expert.homeWorkId, TALK_GRANT_HASH);
      if (grants.get(grantId)?.state !== "active") return false;
      grants.bindSession(sessionId, grantId);
      return grants.governed(sessionId);
    },
    // Never unattended: a request outside the grant is the ordinary approval card in that seat's conversation, for the person.
    // Every request: the seat is under the read-only grant now — the person may have revoked it meanwhile: then the turn is
    // `refused` and nothing is sent (a revoked grant is never re-made here; a paused one holds every request, the broker's rule).
    send: async (sessionId, requestId, shown, engineText, actor, stillWanted) => {
      if (!grants.governed(sessionId)) throw new HttpError(409, "table_grant", "이 자리의 읽기만 하는 허락 범위가 거두어져 보내지 않았습니다.");
      // The last moment before the hand-over (review F1): 그만 / 마치기 since the turn was recorded → nothing goes.
      if (!stillWanted()) throw new TableWithdrawn("그만");
      return manager.send(sessionId, requestId, shown, [], null, null, "auto", { engineText, requireGrant: true, activate: false, ...(actor ? { actor } : {}) });
    },
    cancelQueued: (sessionId, requestId) => { manager.cancelQueued(sessionId, requestId); },
    // All or nothing (review F4): the grant asked before any conversation is made; a conversation of a room that did not
    // open is unbound and archived (0.5.7 has no way to delete a conversation).
    grantReady: (expert) => { try { const grantId = grants.createGrant(TALK_READ, { expertId: expert.id, missionId: TALK_SUBJECT }, expert.homeWorkId, TALK_GRANT_HASH); return grants.get(grantId)?.state === "active"; } catch { return false; } },
    discard: (sessionId) => { grants.unbindSession(sessionId); manager.updateSession(sessionId, { archived: true }); },
    interrupt: (sessionId) => { const session = manager.view.sessions.get(sessionId); return session && session.status !== "idle" && session.status !== "error" ? manager.interrupt(sessionId) : Promise.resolve(); },
    defaultProvider: (expert) => { try { return manager.profiles.get(expert.profileId).provider ?? experts.defaultEngine(); } catch { return experts.defaultEngine(); } },
    subscribe: (listener) => bus.subscribe(listener),
    publish,
    scrub: options.scrub,
    // The talk unit's places and template: the vault's inbox folder when there is one; the person's front matter.
    inbox: () => { const any = experts.list()[0]; if (!any) return null; const place = talk.keepPlace(any); return place.where === "vault" ? place.dir : null; },
    template: () => talk.template().text,
    ...(options.now ? { now: options.now } : {}),
    ...(options.dayOf ? { dayOf: options.dayOf } : {}),
  });

  // A seat's request: role note and memory (experts), then the room's instructions, its stance and the room's head.
  const base = manager.expertSettings;
  if (base) manager.expertSettings = (session, access) => table.settingsFor(session, base(session, access));
  bots.tool.attachTable(tableCommands());

  let messenger: TableMessenger | null = null;
  if (options.channel) {
    const channel = options.channel;
    messenger = new TableMessenger({ table, store: store.table, channels: store.channels, level: channel.level, experts: () => experts.list(), scrub: options.scrub, ...(options.now ? { now: options.now } : {}) });
    table.onNews = (room, news) => messenger!.news(room, news);
    table.announce();
    channel.addExtension(messenger);
  }
  table.start(options.tickMs);
  const bindings = () => store.channels.bindings().filter((binding) => !binding.revokedAt).map((binding) => binding.id);
  return {
    table, messenger,
    http: (req, res, url) => handleTable(table, bindings, req, res, url),
    close: () => table.close(),
  };
}

export type TableWire = ReturnType<typeof attachTable>;
