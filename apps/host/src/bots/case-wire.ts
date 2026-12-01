import { createHash } from "node:crypto";
import { join } from "node:path";
import type { EventBus } from "../bus.ts";
import type { SessionManager } from "../sessions.ts";
import { normaliseRef } from "./case-rules.ts";
import { CaseService, type CaseDeps, type CaseMissions } from "./case-service.ts";
import type { CaseStore } from "./case-store.ts";
import { expertCommands } from "./case-tool.ts";
import { DESK_DIR, type ExpertService } from "./experts.ts";
import type { GatewayBots } from "./gateway.ts";
import type { MissionStore } from "./mission-store.ts";
import { botCommands } from "./tool.ts";

// Cases (0.5.7 D1) put together in the gateway — main.ts calls this once, after the experts and the missions exist: the
// service over the gateway's records, the expert side of `workbench-bot` (one command table with the creator's), the
// `/api/bots/cases` routes (through `bots.cases`), the snapshot's open cases, and the minute's look (snoozes ending,
// notices waiting for the hourly cap, tombstones expiring).

const TICK_MS = 60_000;

/** What the case service reads and writes of missions: their record, the precheck's marks, the run rows. */
export function caseMissions(store: MissionStore, bus: EventBus): CaseMissions {
  return {
    get: (id) => store.get(id),
    list: (expertId) => store.list(expertId),
    urlMark: (missionId, url) => {
      const urls = store.baseline(missionId)?.urls ?? {};
      const key = Object.keys(urls).find((entry) => { try { return normaliseRef("url", entry) === url; } catch { return false; } });
      return key ? `mark:${createHash("sha256").update(JSON.stringify(urls[key])).digest("hex")}` : null;
    },
    filed: (missionId, requestId) => {
      let expertId: string | null = null;
      if (store.updateRun(requestId, (run) => { if (run.missionId !== missionId) return run; expertId = run.expertId; return { ...run, casesFiled: (run.casesFiled ?? 0) + 1, nothingNew: false }; }) && expertId) bus.publish({ type: "experts.changed", expertId, missionId });
    },
    nothingNew: (requestId) => {
      let changed: { expertId: string; missionId: string } | null = null;
      store.updateRun(requestId, (run) => { if ((run.casesFiled ?? 0) > 0 || run.nothingNew) return run; changed = { expertId: run.expertId, missionId: run.missionId }; return { ...run, nothingNew: true }; });
      if (changed) bus.publish({ type: "experts.changed", ...(changed as { expertId: string; missionId: string }) });
    },
  };
}

/** The case service's dependencies over the gateway's own records (also what tests build it from). */
export function caseDeps(options: { store: CaseStore; manager: SessionManager; experts: ExpertService; missions: MissionStore; bus: EventBus; scrub: (text: string) => string;
  placeProblem?: (path: string) => string | null; now?: () => number }): CaseDeps {
  const { manager, experts, bus } = options;
  return {
    store: options.store,
    sessions: () => manager.view.sessions,
    works: () => manager.view.works,
    items: (sessionId) => manager.items(sessionId).items,
    upsertItem: (sessionId, item) => manager.sink.upsertItem(sessionId, item),
    publish: (event) => bus.publish(event),
    subscribe: (listener) => bus.subscribe(listener),
    experts: {
      get: (id) => { try { return experts.get(id); } catch { return null; } },
      offer: (expertId, text, evidence, by) => experts.offer(expertId, text, evidence, by),
    },
    missions: caseMissions(options.missions, bus),
    deskOf: (expert) => manager.view.works.get(expert.homeWorkId)?.cwd ?? join(experts.root, expert.slug, DESK_DIR),
    document: (id) => { const found = manager.documents.find(id); return found ? { workId: found.workId, revision: found.revision, name: found.name } : null; },
    placeProblem: options.placeProblem,
    scrub: options.scrub,
    ...(options.now ? { now: options.now } : {}),
  };
}

export function attachCases(options: Parameters<typeof caseDeps>[0] & { bots: GatewayBots; tickMs?: number }): { cases: CaseService; close: () => void } {
  const { bots, manager } = options;
  const cases = new CaseService(caseDeps(options));
  bots.cases = cases;
  bots.tool.attachExperts((session) => cases.eligible(session), expertCommands(cases, botCommands(bots.service).status, (sessionId) => Boolean(manager.view.sessions.get(sessionId)?.creator)));
  manager.casesView = () => cases.open();
  const timer = setInterval(() => { try { cases.tick(); } catch (error) { console.error("cases tick:", error instanceof Error ? error.message : error); } }, options.tickMs ?? TICK_MS);
  timer.unref?.();
  return { cases, close: () => { clearInterval(timer); cases.stop(); } };
}
