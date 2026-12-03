import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, join, relative } from "node:path";
import type { Expert, Provider, Session, WorkbenchEvent } from "@workbench/contracts";
import type { EventBus } from "../bus.ts";
import type { ChannelExtension } from "../channels/core.ts";
import type { MobileStore } from "../channels/cardmsg-store.ts";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { SessionManager } from "../sessions.ts";
import type { Store } from "../store.ts";
import { handleAsks } from "./ask-http.ts";
import { AskMessenger } from "./ask-messenger.ts";
import { AskService } from "./ask-service.ts";
import type { CaseService } from "./case-service.ts";
import type { ExpertService } from "./experts.ts";
import type { GatewayBots } from "./gateway.ts";
import type { GrantBroker } from "./grant-broker.ts";
import { ReviveService } from "./revive-service.ts";
import type { VaultReader } from "./revive-vault.ts";
import type { TalkService } from "./talk-service.ts";

// 0.5.8 54b put together in the gateway (main.ts calls this once, after the talk unit and BEFORE the mobile command
// module, so that the ask's messenger module sees a run place's 「왜 …?」 first): the ask service with its run settings
// and its unattended mark (sessions.ts `asks`), its routes inside /api/bots, its messenger module; and 되살리기 with its
// minute's look and its routes inside /api/experts.
//
//   POST /api/experts/revive/experts/:id/look        → { topic: TalkTopic | null, line }   (「옛 노트 하나 꺼내 보기」)
//   POST /api/experts/revive/topics/:topicId/never   → ReviveNever                         (「이 노트는 꺼내지 않기」)
//   GET  /api/experts/revive/never                   → { notes: ReviveNever[] }

const inside = (path: string, root: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
const readText = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };

/** A project file's text (read-only, no link out of the project, at most 256 KB), or null. */
export function readInside(root: string, path: string, max = 256 * 1024): string | null {
  try {
    const realRoot = realpathSync(root);
    const abs = isAbsolute(path) ? path : join(realRoot, path);
    if (!inside(realpathSync(abs), realRoot)) return null;
    const fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return null;
      const buffer = Buffer.alloc(Math.min(max, stat.size));
      const read = buffer.length ? readSync(fd, buffer, 0, buffer.length, 0) : 0;
      return buffer.subarray(0, read).toString("utf8");
    } finally { closeSync(fd); }
  } catch { return null; }
}

export function attachAsk(options: {
  bots: GatewayBots; store: Store; manager: SessionManager; experts: ExpertService; grants: GrantBroker; bus: EventBus; scrub: (text: string) => string; dataDir: string;
  talk: TalkService; cases: CaseService | null;
  vault: VaultReader;
  /** The messenger: its module door, the mobile module's tables, the command level (absent in a one-off gateway). */
  channel?: { addExtension: (extension: ChannelExtension) => void; mobileStore: MobileStore; level: (kind: "telegram" | "slack") => import("@workbench/contracts").MessengerCommand } | null;
  tickMs?: number; now?: () => number; dayOf?: (at: number) => string;
}) {
  const { bots, store, manager, experts, grants, bus, talk } = options;
  const publish = (event: WorkbenchEvent) => bus.publish(event);
  const expertOf = (id: string): Expert | null => { try { return experts.get(id); } catch { return null; } };
  const defaultProvider = (): Provider => { const engine = manager.prefs().engine; return engine === "codex" || engine === "gemini" || engine === "claude" ? engine : experts.defaultEngine(); };
  const providerOf = (expert: Expert): Provider => { try { return manager.profiles.get(expert.profileId).provider ?? defaultProvider(); } catch { return defaultProvider(); } };
  /** The 줄거리 files of an expert's talks (each file once). */
  const threads = (expert: Expert) => {
    const seen = new Set<string>(), out: { name: string; path: string; text: string }[] = [];
    for (const entry of talk.talks(expert.id)) {
      if (seen.has(entry.threadFile)) continue;
      seen.add(entry.threadFile);
      const path = join(experts.folder(expert), "이야기", entry.threadFile);
      if (existsSync(path)) out.push({ name: entry.threadFile.replace(/\.md$/, ""), path, text: readText(path).slice(0, 20_000) });
    }
    return out;
  };

  const asks = new AskService({
    store: store.ask,
    runs: { run: (id) => bots.runs.run(id), entries: (workId) => bots.runs.entries(workId), reasons: (runId) => bots.runs.reasons(runId) },
    proposal: (id) => store.bots.get(id),
    ledger: (runId) => bots.ledger.runLedger(runId),
    results: (runId) => bots.results.results(runId),
    cases: (id) => options.cases ? store.bots.cases.get(id) : null,
    experts: {
      get: expertOf,
      role: (id) => { try { return experts.view(id).role; } catch { return null; } },
      folder: (expert) => experts.folder(expert),
      provider: providerOf,
      missions: (expertId) => store.missions.list(expertId).map((mission) => ({ mission, runs: store.missions.runs(mission.id, 50) })),
      threads,
    },
    works: () => manager.view.works,
    sessions: () => manager.view.sessions,
    items: (sessionId) => manager.items(sessionId).items,
    createSession: (workId, request, activate) => manager.createSession(workId, request, activate),
    markAsk: (sessionId, askId) => manager.markAsk(sessionId, askId),
    bindGrant: (sessionId, subject, workId) => {
      const grantId = grants.readOnlyGrant(workId, subject);
      if (grants.get(grantId)?.state !== "active") return false;
      grants.bindSession(sessionId, grantId);
      return grants.governed(sessionId);
    },
    unattended: (requestId) => grants.markUnattended(requestId),
    defaultProvider,
    readProjectFile: (workId, path) => { const root = manager.view.works.get(workId)?.cwd; return root ? readInside(root, path) : null; },
    vaultRoot: options.vault.root,
    dataDir: options.dataDir,
    publish,
    scrub: options.scrub,
    ...(options.now ? { now: options.now } : {}),
    ...(options.dayOf ? { dayOf: options.dayOf } : {}),
  });
  manager.asks = { settings: (session, base) => asks.settingsFor(session, base), admit: (session, requestId) => asks.admit(session, requestId) };

  const revive = new ReviveService({
    store: store.ask,
    vault: options.vault,
    experts: { list: () => experts.list(), get: expertOf },
    talk: {
      settings: (expertId) => talk.settings(expertId),
      topics: (expertId) => talk.view(expertId).topics,
      talks: (expertId) => talk.talks(expertId),
      mine: (entry) => talk.mine(entry),
      threads: (expert) => threads(expert).map(({ name, text }) => ({ name, text })),
      offerByRule: (expertId, input) => talk.offerByRule(expertId, input),
      setAside: (topicId) => talk.setAside(topicId),
      topic: (topicId) => talk.topicOf(topicId),
    },
    runs: () => bots.runs.runs(null),
    proposal: (id) => store.bots.get(id),
    ...(options.now ? { now: options.now } : {}),
  });

  let messenger: AskMessenger | null = null;
  let unsubscribe: (() => void) | null = null;
  if (options.channel) {
    const channel = options.channel;
    messenger = new AskMessenger({ asks, store: channel.mobileStore, runs: () => bots.runs.runs(null), level: channel.level, sessions: () => manager.view.sessions, items: (sessionId) => manager.items(sessionId).items });
    channel.addExtension(messenger);
    const busy = new Set<string>();
    const listener = (event: WorkbenchEvent) => {
      if (event.type !== "session.upserted" || !event.session.ask) return;
      const session: Session = event.session;
      if (session.status !== "idle" && session.status !== "error") { busy.add(session.id); return; }
      if (!busy.delete(session.id)) return;
      void messenger!.ended(session).catch((error: unknown) => console.error("ask messenger:", error instanceof Error ? error.message : error));
    };
    unsubscribe = bus.subscribe(listener) as unknown as () => void;
  }

  const timer = setInterval(() => { try { revive.tick(); } catch (error) { console.error("revive:", error instanceof Error ? error.message : error); } }, options.tickMs ?? 60_000);
  timer.unref?.();

  const expertsHttp = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (!/^\/api\/experts\/revive(\/|$)/.test(url.pathname)) return false;
    const method = req.method ?? "GET";
    const parts = url.pathname.replace(/^\/api\/experts\/revive\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
    if (req.headers["x-workbench-device"] !== undefined && method !== "GET") throw new HttpError(403, "pc_only", "옛 노트 되살리기는 이 PC의 화면에서 다룹니다.");
    await readBody(req, 4_000).catch(() => Buffer.alloc(0));
    if (parts[0] === "never" && parts.length === 1 && method === "GET") return (sendJson(res, 200, { notes: revive.nevers() }), true);
    if (parts[0] === "experts" && parts[1] && parts[2] === "look" && method === "POST") {
      if (!options.vault.root()) return (sendJson(res, 200, { topic: null, line: "연결된 볼트가 없어 옛 노트를 찾지 않았습니다." }), true);
      const topic = revive.look(parts[1], true);
      return (sendJson(res, 200, { topic, line: topic ? `옛 노트 「${topic.note?.name ?? ""}」를 이야깃거리로 꺼냈습니다.` : "지금 하는 일과 닿는 옛 노트를 찾지 못했습니다(이미 꺼낸 노트와 같은 까닭은 다시 꺼내지 않습니다)." }), true);
    }
    if (parts[0] === "topics" && parts[1] && parts[2] === "never" && method === "POST") return (sendJson(res, 200, revive.never(parts[1])), true);
    throw new HttpError(404, "not_found", "없는 경로입니다.");
  };

  return {
    asks, revive, messenger,
    http: (req: IncomingMessage, res: ServerResponse, url: URL) => handleAsks(asks, req, res, url),
    expertsHttp,
    close: () => { clearInterval(timer); unsubscribe?.(); },
  };
}

export type AskWire = ReturnType<typeof attachAsk>;
