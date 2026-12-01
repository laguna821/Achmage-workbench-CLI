import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Provider } from "@workbench/contracts";
import type { EventBus } from "../bus.ts";
import type { Projects } from "../project.ts";
import type { SessionManager } from "../sessions.ts";
import type { Store } from "../store.ts";
import type { CaseService } from "./case-service.ts";
import type { OfferService } from "./offer-service.ts";
import { handleBots } from "./http.ts";
import { ProvisionFault, ProvisionService, type ProvisionHooks } from "./provision-service.ts";
import { engineSkillRoots, type ReadinessFacts } from "./readiness.ts";
import { RunService, type RunHooks } from "./run-service.ts";
import { BotService } from "./service.ts";
import { creatorInstructions, type CreatorProject } from "./creator.ts";
import { teamCommands, TeamTool } from "./team-tool.ts";
import { botCommands, BotTool } from "./tool.ts";

// The proposals of 0.5.7 B1 put together in the gateway (main.ts calls this once): the service over the gateway's
// own records, the engine tool `workbench-bot`, and the `/api/bots` routes.

export type GatewayBots = { service: BotService; tool: BotTool; provisions: ProvisionService; runs: RunService; team: TeamTool; http: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** 0.5.7 D1: cases (사안), set by main.ts once experts and missions exist (bots/case-service.ts); their routes follow. */
  cases: CaseService | null;
  /** 0.5.7 D2: the proposals in the messenger (bots/offer-wire.ts sets it); its routes follow. */
  offers: OfferService | null };

const inside = (path: string, root: string) => path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`);

export function gatewayBots(options: { dataDir: string; store: Store; bus: EventBus; manager: SessionManager; projects: Projects; scrub: (text: string) => string; hide: (id: string, name: string, value: string | null) => void; home?: string;
  /** 0.5.7 B3: the hooks later units provide (grant B2, run B5, experts C); also settable later on `provisions.hooks`. */
  provisionHooks?: ProvisionHooks;
  /**
   * 0.5.7 B5–B7: what the run needs from other units — THE one place they are wired (also settable later on `runs.hooks`):
   * `answerHold` / `readOnlyTurn` from the grants unit (B2), `offerLesson` from the experts unit, `present` from the
   * attention presence. The other direction (the broker calling the run): `runs.held(sessionId, holdId, request, decision)`
   * when it holds a request, `runs.unattended(sessionId)` to know a team step runs with nobody at that conversation.
   */
  runHooks?: RunHooks;
  /** A rig's injected stop (`WORKBENCH_PROVISION_FAULT=<step>/<before|between|after>`, scripts/provision-check.ts): once, then the rig kills the gateway. */
  provisionFault?: string;
  /** 0.5.7 D2: an expert's name and state (readiness of a lent expert; the plan's role table). */
  expertOf?: (expertId: string) => { name: string; state: "active" | "paused" | "retired" } | null }): GatewayBots {
  const { manager } = options;
  const home = options.home ?? homedir();
  const facts = (folder: string | null): ReadinessFacts => ({
    engine: (provider) => { const status = manager.engineStatus(provider); return status ? { installed: status.installed, loggedIn: status.loggedIn } : null; },
    refuses: (provider, actor) => manager.refusal({ provider }, actor),
    skills: async (root) => (await manager.userSkills.list(root ? { projectRoot: root } : {})).map((skill) => ({ name: skill.name, dir: skill.dir, enabled: skill.state.enabled, shadowed: Boolean(skill.shadowedBy), problem: skill.problem })),
    geminiHomeSkill: (name) => existsSync(join(home, ".gemini", "config", "skills", name, "SKILL.md")),
    home,
    folder,
    writable: (path) => { try { accessSync(path, constants.W_OK); return true; } catch { return false; } },
    room: () => { const state = manager.resources.state(); return { pressure: state.pressure, running: state.running.length, limit: state.limit }; },
    ...(options.expertOf ? { expert: options.expertOf } : {}),
  });
  const service = new BotService({
    store: options.store.bots,
    publish: (event) => options.bus.publish(event),
    sessions: () => manager.view.sessions,
    works: () => manager.view.works,
    createSession: (workId, request, activate) => manager.createSession(workId, request, activate),
    markCreator: (sessionId, proposalId) => manager.markCreator(sessionId, proposalId),
    // A request the person started at this PC (the screen's 팀 꾸리기); the conversation shows the short line.
    send: (sessionId, requestId, text, engineText) => manager.send(sessionId, requestId, text, [], null, null, "auto", { engineText }),
    note: (work) => options.projects.note(work),
    documents: (workId) => manager.documents.list().filter((artifact) => artifact.workId === workId).map((artifact) => ({ name: artifact.name })),
    items: (sessionId) => manager.items(sessionId).items,
    skills: async (provider, work) => {
      const roots = engineSkillRoots(provider, home, work.cwd);
      return (await manager.userSkills.list({ projectRoot: work.cwd, provider }))
        .filter((skill) => !skill.problem && !skill.shadowedBy && skill.state.enabled && roots.some((root) => inside(skill.dir, root)))
        .map((skill) => ({ name: skill.name, description: skill.description }));
    },
    facts,
    defaultProvider: (): Provider => { const engine = manager.prefs().engine; return engine === "codex" || engine === "gemini" ? engine : "claude"; },
    scrub: options.scrub,
    document: (artifactId) => manager.documents.find(artifactId)?.name ?? null,
    // 0.5.7 C4, 「전문가 만들기」: its managed place, and what it reads first (projects with their notes' goal, the experts
    // and their missions as the missions service lists them, the skills each installed engine finds outside a project).
    creatorHome: () => manager.ensureCreatorHome(),
    expertName: (id) => options.expertOf?.(id)?.name ?? manager.missions?.directory().find((entry) => entry.id === id)?.name ?? null,
    expertCatalog: async () => {
      const projects: CreatorProject[] = [...manager.view.works.values()]
        .filter((work) => !work.archivedAt && !work.messengerHome && !work.expertHome && !work.creatorHome)
        .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 40)
        .map((work) => ({ id: work.id, title: work.title, goal: goalOf(options.projects, work), lastActivity: work.updatedAt }));
      const experts = (manager.missions?.directory() ?? []).map((entry) => ({ id: entry.id, name: entry.name, state: entry.state === "active" ? "일하는 중" : entry.state === "paused" ? "잠시 멈춤" : "퇴역", missions: entry.missions.map((mission) => ({ purpose: mission.purpose, state: mission.state === "active" ? "켜짐" : mission.state === "paused" ? "멈춤" : "끝남" })) }));
      const skills: { provider: Provider; names: string[] }[] = [];
      for (const provider of ["claude", "codex", "gemini"] as const) {
        if (!manager.engineStatus(provider)?.installed) continue;
        const roots = engineSkillRoots(provider, home, null);
        const listed = await manager.userSkills.list({ provider }).catch(() => []);
        skills.push({ provider, names: listed.filter((skill) => !skill.problem && !skill.shadowedBy && skill.state.enabled && roots.some((root) => inside(skill.dir, root))).map((skill) => skill.name) });
      }
      return { projects, experts, skills };
    },
  });
  let faultAt = options.provisionFault ?? null;
  // 0.5.7 B3 / B4: provisioning from an approved revision, and teams. The plan text is the proposals service's (names resolved).
  const provisions = new ProvisionService({
    bots: options.store.bots,
    transaction: (run) => options.store.transaction(run),
    manager,
    projects: options.projects,
    publish: (event) => options.bus.publish(event),
    hooks: options.provisionHooks,
    planText: (proposalId, revision, number) => service.plan(proposalId, revision, number),
    ...(options.provisionFault ? { fault: (step, point) => {
      if (faultAt !== `${step}/${point}`) return;
      faultAt = null;
      console.error(`WORKBENCH_PROVISION_FAULT ${step}/${point}`);
      throw new ProvisionFault(`fault at ${step}/${point}`);
    } } : {}),
  });
  manager.releasedMember = (session) => provisions.releasedFor(session);
  manager.teamsView = () => provisions.teams();
  const tool = new BotTool({ dataDir: options.dataDir, sessions: () => manager.view.sessions, bus: options.bus, commands: botCommands(service), hide: options.hide });
  tool.creatorText = (session) => creatorInstructions(session.creator ? options.store.bots.record(session.creator.proposalId)?.entrance : null);
  // 0.5.7 B5–B7: the team's runs, advanced by the gateway; requests go in through tasks.submit (the team actor, never activating).
  const runs = new RunService({
    runs: options.store.bots.runs,
    team: (id) => options.store.bots.provisions.team(id),
    sessions: () => manager.view.sessions,
    works: () => manager.view.works,
    items: (sessionId) => manager.items(sessionId).items,
    submit: (input, actor) => {
      const session = manager.view.sessions.get(input.sessionId);
      return manager.tasks.submit({ commandId: input.commandId, hostId: session?.hostId ?? "", workspaceId: session?.workspaceId as string, sessionId: input.sessionId, text: input.text, mode: "queue" }, undefined, undefined, actor);
    },
    upsertItem: (sessionId, item) => manager.sink.upsertItem(sessionId, item),
    subscribe: (listener) => options.bus.subscribe(listener),
    publish: (event) => options.bus.publish(event),
    notes: { read: (work) => options.projects.note(work, true), write: (workId, summary, span, revision) => options.projects.writePlanSpan(workId, summary, span, revision) },
    names: {
      document: (artifactId) => manager.documents.list().find((artifact) => artifact.id === artifactId)?.name ?? null,
      session: (sessionId) => manager.view.sessions.get(sessionId)?.purpose ?? null,
    },
    documentAt: (workId, path) => { const found = manager.documents.list().find((artifact) => artifact.workId === workId && artifact.path === path); return found ? { artifactId: found.id, revision: found.revision } : null; },
    scrub: options.scrub,
    hooks: options.runHooks,
  });
  provisions.hooks = { ...provisions.hooks, startRun: provisions.hooks.startRun ?? ((team, revision) => runs.startRun(team, revision)) };
  manager.runsView = () => runs.recent();
  const team = new TeamTool({ dataDir: options.dataDir, sessions: () => manager.view.sessions, bus: options.bus, commands: teamCommands(runs), hide: options.hide, released: (session) => provisions.releasedFor(session) });
  const bots: GatewayBots = { service, tool, provisions, runs, team, cases: null, offers: null, http: (req, res, url) => handleBots(service, req, res, url, provisions, runs, bots.cases, bots.offers) };
  return bots;
}

/** (C4) A project's goal as its note states it: a "목표:" line, else the first line of the note's own words (one line, bounded). */
function goalOf(projects: Projects, work: import("@workbench/contracts").Work): string | null {
  try {
    const note = projects.note(work);
    if (!note.exists || note.problem) return null;
    const lines = (note.free ?? note.body ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#") && !line.startsWith("<!--"));
    const goal = lines.find((line) => /^목표\s*[:：]/.test(line))?.replace(/^목표\s*[:：]\s*/, "") ?? lines[0] ?? null;
    return goal ? goal.replace(/\s+/g, " ").slice(0, 200) : null;
  } catch { return null; }
}
