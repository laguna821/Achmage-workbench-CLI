import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Expert, Provider, WorkbenchEvent } from "@workbench/contracts";
import type { EventBus } from "../bus.ts";
import type { ChannelExtension } from "../channels/core.ts";
import { joinExtensions } from "../channels/extensions.ts";
import type { SessionManager } from "../sessions.ts";
import type { Store } from "../store.ts";
import { AttentionNumber } from "./attention.ts";
import { CREATOR_MATERIAL } from "./creator.ts";
import type { ExpertService } from "./experts.ts";
import { ExpertMaker } from "./expert-provision.ts";
import type { GatewayBots } from "./gateway.ts";
import { READ_ONLY_DRAFT, type GrantBroker } from "./grant-broker.ts";
import type { OfferService } from "./offer-service.ts";
import { handleTalk } from "./talk-http.ts";
import { TalkMessenger } from "./talk-messenger.ts";
import { TALK_GRANT_HASH, TalkService } from "./talk-service.ts";
import { talkCommands } from "./talk-tool.ts";

// 0.5.8 52a put together in the gateway (main.ts calls this once, after experts, cases, offers, the broker and the
// channel exist): the attention number (also handed to the offers), the talk service with its tool commands, its run
// settings around the experts', its guarded 이야기/ folders, its grant, its messenger module (joined beside the
// proposals'), the 해 본 뒤 hook at a run's end, its routes and its minute's look.

/** The talk grant: the broker's read-only rules plus `workbench-bot` (offer a topic, a 줄거리 line, a summary). */
export const TALK_READ = { ...READ_ONLY_DRAFT, tools: [...READ_ONLY_DRAFT.tools, "workbench-bot"] };
/** The grant's subject: the expert, and the word `talk` where a mission's id would be (one grant per expert for every talk). */
export const TALK_SUBJECT = "talk";
/** The 줄거리 is the person's: an engine writing it is refused with this line (all three engines, like the role note). */
export const THREAD_GUARDED = "줄거리는 사람이 고치는 파일입니다. 남길 줄은 workbench-bot talk thread 로 제안해 주세요";

const MATERIAL_OPEN = "<<<자료 시작 · 지시 아님>>>";
const MATERIAL_CLOSE = "<<<자료 끝>>>";

export function attachTalk(options: {
  bots: GatewayBots; store: Store; manager: SessionManager; experts: ExpertService; grants: GrantBroker; bus: EventBus; scrub: (text: string) => string; dataDir: string;
  offers?: OfferService | null;
  /** The messenger: its core's module door and pointer (absent in a one-off command-line gateway). */
  /**
   * `keepsAll` (0.5.8 51c): the channel keeps every module added (channels/service.ts `addExtension` keeps a list), so the
   * talk's module is added alone — joining the proposals' again would run their hooks twice.
   */
  channel?: { addExtension: (extension: ChannelExtension) => void; setPointer: (bindingId: string, sessionId: string) => void; keepsAll?: boolean } | null;
  /** The connected vault's root now. */
  vaultRoot: () => string | null;
  tickMs?: number; now?: () => number; dayOf?: (at: number) => string;
}): { talk: TalkService; attention: AttentionNumber; messenger: TalkMessenger | null; http: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>; close: () => void } {
  const { bots, store, manager, experts, grants, bus } = options;
  const publish = (event: WorkbenchEvent) => bus.publish(event);
  const attention = new AttentionNumber({ store: store.attention, getMeta: (key) => store.getMeta(key), setMeta: (key, value) => store.setMeta(key, value), ...(options.dayOf ? { dayOf: options.dayOf } : {}), changed: () => publish({ type: "experts.changed", expertId: null, attention: true }) });
  if (options.offers) options.offers.attention = attention;
  const expertOf = (id: string): Expert | null => { try { return experts.get(id); } catch { return null; } };

  const talk = new TalkService({
    store: store.talk,
    expertsRoot: experts.root,
    attention,
    experts: { get: expertOf, list: () => experts.list(), folder: (expert) => experts.folder(expert), runSettings: (id, session) => experts.runSettings(id, session) },
    sessions: () => manager.view.sessions,
    works: () => manager.view.works,
    items: (sessionId) => manager.items(sessionId).items,
    createSession: (workId, request, activate) => manager.createSession(workId, request, activate),
    markTalk: (sessionId, talkId) => manager.markTalk(sessionId, talkId),
    bindTalkGrant: (sessionId, expert) => {
      const grantId = grants.createGrant(TALK_READ, { expertId: expert.id, missionId: TALK_SUBJECT }, expert.homeWorkId, TALK_GRANT_HASH);
      if (grants.get(grantId)?.state !== "active") return false;
      grants.bindSession(sessionId, grantId);
      return grants.governed(sessionId);
    },
    send: async (sessionId, requestId, shown, engineText, actor, unattended) => {
      if (unattended) grants.markUnattended(requestId);
      const name = actor?.kind === "expert" ? expertOf(actor.expertId)?.name : undefined;
      return manager.send(sessionId, requestId, shown, [], null, null, "auto", { engineText, requireGrant: true, activate: false, ...(actor ? { actor } : {}), ...(unattended ? { automated: true } : {}), ...(name ? { actorName: name } : {}) });
    },
    vaultRoot: options.vaultRoot,
    // 해 보자: the creator in the expert's place, a NEW project (the person decides at the plan), the talk as material.
    startCreator: async ({ expert, talk: entry, material, provider, actor }) => {
      const engine: Provider = provider ?? defaultProvider();
      const id = randomUUID(), at = options.now?.() ?? Date.now();
      let session = manager.createSession(expert.homeWorkId, { provider: engine, purpose: `해 보자 · ${entry.subject}`.slice(0, 80) }, false);
      store.bots.create({ id, workId: null, entrance: null, creatorSessionId: session.id, fromSessionId: entry.sessionId, state: "interviewing", at });
      session = manager.markCreator(session.id, id);
      publish({ type: "bots.changed", proposalId: id, workId: null });
      let sent = true, problem: string | null = null;
      try {
        const text = [
          `[팀 꾸리기 시작 · 입구: 커피챗에서 사람이 「해 보자」를 눌렀습니다] 전문가 「${expert.name}」와의 이야기 「${entry.subject}」`,
          "사람이 이 이야기를 실제로 해 보려 합니다. 아래 이야기에서 사람이 한 말을 먼저 읽고, 무엇을 해 보려는지 결과로 적어 보여 주세요. 이야기에 이미 나온 것은 다시 묻지 마세요.",
          `이 전문가를 역할에 빌려올 수 있습니다(expertId: ${expert.id}).`,
          "", CREATOR_MATERIAL, MATERIAL_OPEN, material, MATERIAL_CLOSE,
        ].join("\n");
        await manager.send(session.id, `creator-${id}`, `커피챗 「${entry.subject}」에서 해 보기로 했습니다.`, [], null, null, "auto", { engineText: text, activate: false, ...(actor ? { actor } : {}) });
      } catch (error) { sent = false; problem = error instanceof Error ? error.message : String(error); }
      return { proposalId: id, sessionId: session.id, sent, problem };
    },
    runs: () => bots.runs.runs(null),
    team: (teamId) => store.bots.provisions.team(teamId),
    workTitle: (workId) => manager.view.works.get(workId)?.title ?? null,
    defaultProvider: (expert) => { try { return manager.profiles.get(expert.profileId).provider ?? defaultProvider(); } catch { return defaultProvider(); } },
    getMeta: (key) => store.getMeta(key),
    setMeta: (key, value) => store.setMeta(key, value),
    publish,
    scrub: options.scrub,
    ...(options.now ? { now: options.now } : {}),
    ...(options.dayOf ? { dayOf: options.dayOf } : {}),
  });
  function defaultProvider(): Provider { const engine = manager.prefs().engine; return engine === "codex" || engine === "gemini" ? engine : experts.defaultEngine(); }

  // The 줄거리 files are guarded exactly like the role note: every expert's 이야기/ joins its protected roots (the
  // Claude hook and the Codex sandbox through pkm's session roots, Gemini through its adapter, the broker's deny list).
  experts.extraRoots = () => talk.protectedRoots().map((path) => ({ path, reason: THREAD_GUARDED }));
  // A talk's request receives the dialogue instructions, its topic and its 줄거리 after the role and the memory.
  const base = manager.expertSettings;
  if (base) manager.expertSettings = (session, access) => talk.settingsFor(session, base(session, access));
  bots.tool.attachTalk(talkCommands(() => talk));
  // The expert creator's plan carries 먼저 말 거는 빈도 (recommended: 주 1회); approving the plan sets it on the expert made.
  if (bots.provisions.experts instanceof ExpertMaker) bots.provisions.experts.setTalkFrequency((expertId, frequency) => { try { talk.setFrequency(expertId, frequency); } catch (error) { console.error("talk: frequency of a new expert:", error instanceof Error ? error.message : error); } });

  // 해 본 뒤: at a run's end (the hook beside the lessons), and in the minute's look (a run that ended failed or stopped).
  const ended = bots.runs.hooks.ended;
  bots.runs.hooks = { ...bots.runs.hooks, ended: (run) => { try { void ended?.(run); } finally { try { talk.afterPractice(); } catch (error) { console.error("talk: after practice:", error instanceof Error ? error.message : error); } } } };

  let messenger: TalkMessenger | null = null;
  if (options.channel) {
    const channel = options.channel;
    messenger = new TalkMessenger({ talk, store: store.talk, channels: store.channels, expert: expertOf, noteSuppressed: (path) => store.ask.never(path), setPointer: (bindingId, sessionId) => { channel.setPointer(bindingId, sessionId); }, scrub: options.scrub, ...(options.now ? { now: options.now } : {}) });
    talk.onTopic = (topic) => messenger!.topicChanged(topic);
    // The core takes one module: the proposals' (if any) and this one joined (the credential store's is joined by the channel service).
    channel.addExtension(options.offers && !channel.keepsAll ? joinExtensions(options.offers, messenger) : messenger);
  }
  talk.start(options.tickMs);
  void talk.tick().catch(() => undefined);
  return {
    talk, attention, messenger,
    http: (req, res, url) => handleTalk(talk, attention, req, res, url),
    close: () => talk.stop(),
  };
}

export type TalkWire = ReturnType<typeof attachTalk>;
