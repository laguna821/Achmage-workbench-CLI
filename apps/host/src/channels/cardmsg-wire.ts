import type { ChannelKind, MessengerCommand, WorkbenchEvent, WorkflowRun, Work } from "@workbench/contracts";
import type { EventBus } from "../bus.ts";
import { MobileCards, type CardsApi, type SaidFirstGate } from "./cardmsg.ts";
import type { HandsRuns } from "./cardmsg-hands.ts";
import type { ChannelLog } from "./log.ts";
import type { ChannelService } from "./service.ts";

// 0.5.8 51c put together in the gateway (main.ts calls this once, after the cards, the experts and the offers exist):
// the mobile command module joined to the channel core beside the credential store's and the offers', reading THE card
// list and deciding through THE function. Without a channel (a one-off command-line gateway) nothing is made.

export function attachMobile(options: {
  channel: ChannelService | null | undefined;
  cards: CardsApi;
  bus: EventBus;
  runs: () => WorkflowRun[];
  works: () => ReadonlyMap<string, Work>;
  dataDir: string;
  expertDesk?: (expertId: string) => string | null;
  expertOfSession?: (sessionId: string) => string | null;
  expertName?: (expertId: string) => string | null;
  interrupt?: (sessionId: string) => Promise<boolean>;
  offered?: (proposalId: string) => boolean;
  /** Rule 14: 52a's attention number (`talkWire.attention`), wired at the merge; absent: everything is said. */
  snooze?: import("./cardmsg.ts").MobileCardsOptions["snooze"];
  saidFirst?: SaidFirstGate;
  teams?: import("./cardmsg.ts").MobileCardsOptions["teams"];
  questions?: import("./cardmsg.ts").MobileQuestions;
  log?: ChannelLog;
  /** 0.5.8 53a (M4): the run service's hand functions (take over, hand in, again, a corrected hand-over). */
  hands?: HandsRuns;
  /** 0.5.8 54c: the phone screen's address (「화면에서 열기」 on each card), when known. */
  screenUrl?: () => string | null;
  /** 0.5.8 55b (HC-25): a line in a project's place → a request to its approved team. */
  request?: (workId: string, line: string, place: import("@workbench/contracts").CardPlace) => import("@workbench/contracts").RequestStarted;
}): MobileCards | null {
  const channel = options.channel;
  if (!channel) return null;
  const mobile = new MobileCards({
    resultDelivery: channel.resultDelivery, cards: options.cards, store: channel.mobile.store, bindings: channel.mobile.bindings,
    level: (kind: ChannelKind): MessengerCommand => channel.commandLevel(kind),
    runs: options.runs, works: options.works, dataDir: options.dataDir,
    ...(options.screenUrl ? { screenUrl: options.screenUrl } : {}),
    ...(options.expertDesk ? { expertDesk: options.expertDesk } : {}),
    ...(options.expertOfSession ? { expertOfSession: options.expertOfSession } : {}),
    ...(options.expertName ? { expertName: options.expertName } : {}),
    ...(options.interrupt ? { interrupt: options.interrupt } : {}),
    retire: (bindingId, messageId, at) => channel.mobile.retire(bindingId, messageId, at),
    ...(options.teams ? { teams: options.teams } : {}),
    ...(options.questions ? { questions: options.questions } : {}),
    ...(options.offered ? { offered: options.offered } : {}),
    ...(options.snooze ? { snooze: options.snooze } : {}),
    ...(options.saidFirst ? { saidFirst: options.saidFirst } : {}),
    ...(options.hands ? { hands: options.hands, handStore: channel.mobile.hands } : {}),
    ...(options.request ? { request: options.request } : {}),
    subscribe: (listener: (event: WorkbenchEvent) => void) => options.bus.subscribe(listener),
    note: (what, error) => { options.log?.note(what, error); },
  });
  channel.addExtension(mobile);
  channel.onCommand = () => mobile.schedule();
  channel.onScopes = () => mobile.rescope();
  mobile.start();
  return mobile;
}
