import { homedir } from "node:os";
import type { Provider, RequestActor } from "@workbench/contracts";
import type { EventBus } from "../bus.ts";
import type { ChannelExtension } from "../channels/core.ts";
import type { Projects } from "../project.ts";
import type { SessionManager } from "../sessions.ts";
import type { Store } from "../store.ts";
import { creatorRequest } from "./creator.ts";
import type { ExpertService } from "./experts.ts";
import type { GatewayBots } from "./gateway.ts";
import { LessonsBack, lendSettings } from "./offer-lend.ts";
import { OfferService } from "./offer-service.ts";
import { engineSkillRoots } from "./readiness.ts";

// 0.5.7 D2 put together in the gateway (main.ts calls this once, after experts, cases and the channel exist): the
// proposals in the messenger as a channel module beside the credential store's, its routes (through `bots.offers`), the
// lent expert's run settings for provisioning, and lessons back when a run ends done.

const inside = (path: string, root: string) => path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`);

export function attachOffers(options: {
  bots: GatewayBots; store: Store; manager: SessionManager; experts: ExpertService; projects: Projects; bus: EventBus; scrub: (text: string) => string;
  /** The messenger channel (absent in a one-off command-line gateway): the module is joined to its core. */
  channel?: { addExtension: (extension: ChannelExtension) => void } | null;
  home?: string; tickMs?: number; now?: () => number;
}): { offers: OfferService; lessons: LessonsBack; close: () => void } {
  const { bots, store, manager, experts, projects, bus } = options;
  const home = options.home ?? homedir();
  const expert = (id: string) => { try { return experts.get(id); } catch { return null; } };
  const offers = new OfferService({
    store: store.bots, channels: store.channels, service: bots.service, provisions: bots.provisions, runs: bots.runs, cases: () => bots.cases,
    quietUntil: workId => manager.notifications?.snoozedUntil?.(workId) ?? null,
    sessions: () => manager.view.sessions, works: () => manager.view.works, expert,
    createSession: (workId, request, activate) => manager.createSession(workId, request, activate),
    markCreator: (sessionId, proposalId) => manager.markCreator(sessionId, proposalId),
    send: (sessionId, requestId, text, engineText, actor: RequestActor | null) => manager.send(sessionId, requestId, text, [], null, null, "auto", { engineText, activate: false, ...(actor ? { actor } : {}) }),
    projectMaterial: async (work, provider: Provider) => {
      const roots = engineSkillRoots(provider, home, work.cwd);
      const skills = await manager.userSkills.list({ projectRoot: work.cwd, provider }).then((list) => list
        .filter((skill) => !skill.problem && !skill.shadowedBy && skill.state.enabled && roots.some((root) => inside(skill.dir, root)))
        .map((skill) => ({ name: skill.name, description: skill.description }))).catch(() => []);
      return creatorRequest({ entrance: "team", work, note: projects.note(work), documents: manager.documents.list().filter((artifact) => artifact.workId === work.id).map((artifact) => ({ name: artifact.name })), tabs: [], skills, scrub: options.scrub });
    },
    defaultProvider: (): Provider => { const engine = manager.prefs().engine; return engine === "codex" || engine === "gemini" ? engine : "claude"; },
    getMeta: (key) => store.getMeta(key),
    setMeta: (key, value) => store.setMeta(key, value),
    publish: (event) => bus.publish(event),
    scrub: options.scrub,
    subscribe: (listener) => bus.subscribe(listener),
    ...(options.now ? { now: options.now } : {}),
  });
  bots.offers = offers;
  bots.service.offerOf = (proposalId) => offers.offerOf(proposalId);
  manager.offersView = () => offers.setting();
  options.channel?.addExtension(offers);
  // Lending: a role that names a working expert becomes a member conversation in the project marked as that expert's.
  const lend = lendSettings({ expert, profile: (id) => { try { return manager.profiles.get(id); } catch { return null; } } });
  bots.provisions.hooks = { ...bots.provisions.hooks, expertRunSettings: (expertId, role) => lend(expertId, role) };
  // Lessons back: once per verified step with a lesson, when its run ends done (and again at start for a run that ended unheard).
  const lessons = new LessonsBack({
    store: store.bots.offers, team: (id) => store.bots.provisions.team(id), journal: (workId) => bots.runs.entries(workId),
    offer: (expertId, text, evidence, by) => experts.offer(expertId, text, evidence, by), runs: () => bots.runs.runs(null),
    ...(options.now ? { now: options.now } : {}),
  });
  bots.runs.hooks = { ...bots.runs.hooks, ended: (run) => { lessons.offered(run); } };
  try { lessons.resume(); } catch (error) { console.error("offers: lessons at start:", error instanceof Error ? error.message : error); }
  offers.start(options.tickMs);
  return { offers, lessons, close: () => offers.close() };
}
