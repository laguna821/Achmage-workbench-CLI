import { memberToolLines } from "@workbench/contracts";
import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CARD_PLACE_LABEL, type Provider } from "@workbench/contracts";
import type { EventBus } from "../bus.ts";
import type { Projects } from "../project.ts";
import type { SessionManager } from "../sessions.ts";
import type { Store } from "../store.ts";
import type { CaseService } from "./case-service.ts";
import type { OfferService } from "./offer-service.ts";
import { CardService } from "./card-service.ts";
import { AmendService } from "./amend-service.ts";
import { handleAmend } from "./amend-http.ts";
import { placePlan } from "./provision-note.ts";
import { ROLE_NOTE_GUIDE } from "@workbench/contracts";
import { handleBots, REENTRY_APPROVED } from "./http.ts";
import { handleLedger } from "./ledger-http.ts";
import { KeptFiles } from "./hands-files.ts";
import { handsLedger } from "./hands-ledger.ts";
import { LedgerService } from "./ledger-service.ts";
import { ProvisionFault, ProvisionService, type ProvisionHooks } from "./provision-service.ts";
import { engineSkillRoots, type ReadinessFacts } from "./readiness.ts";
import { RunService, type RunHooks } from "./run-service.ts";
import { exportMaker, resultRuleStep } from "./result-convert.ts";
import { handleResults, ResultService } from "./result-service.ts";
import { BotService } from "./service.ts";
import { creatorBrief, type CreatorProject } from "./creator.ts";
import { noTeamNoteWriter } from "./no-team-note.ts";
import { teamCommands, TeamTool } from "./team-tool.ts";
import { OutwardService } from "./outward-service.ts";
import { botCommands, BotTool } from "./tool.ts";

// The proposals of 0.5.7 B1 put together in the gateway (main.ts calls this once): the service over the gateway's
// own records, the engine tool `workbench-bot`, and the `/api/bots` routes.

export type GatewayBots = { service: BotService; tool: BotTool; provisions: ProvisionService; runs: RunService; team: TeamTool; http: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** 0.5.7 D1: cases (사안), set by main.ts once experts and missions exist (bots/case-service.ts); their routes follow. */
  cases: CaseService | null;
  /** 0.5.7 D2: the proposals in the messenger (bots/offer-wire.ts sets it); its routes follow. */
  offers: OfferService | null;
  /** 0.5.8 51a: the person's cards — one list and one decide function for every surface (bots/card-service.ts). */
  cards: CardService;
  /** 0.5.8 53b: members' drafts of what goes outside. */
  outward: OutwardService;
  /** 0.5.8 51e: the person's ledger (사람의 장부) — counted by rule from the records, its note section, the outside row. */
  ledger: LedgerService;
  /** 0.5.8 53c: the four facts beside a result, the opened fact, 「이 결과로 넘긴다」 (bots/result-service.ts). */
  results: ResultService;
  /** 0.5.8 55a: amended plans applied to running teams, 「더 짧게」, tools-changed (bots/amend-service.ts). */
  amend: AmendService;
  /** 0.5.8 55b: the facts readiness is checked against (a bundle's preview checks this machine with them). */
  facts: (folder: string | null) => ReadinessFacts };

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
    skills: async (root, provider) => (await manager.userSkills.list({ ...(root ? { projectRoot: root } : {}), provider })).map((skill) => ({ name: skill.name, dir: skill.dir, enabled: skill.state.enabled, shadowed: Boolean(skill.shadowedBy), problem: skill.problem })),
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
    send: (sessionId, requestId, text, engineText, origin) => manager.send(sessionId, requestId, text, [], null, null, "auto", { engineText, ...(origin ? { origin, activate: false } : {}) }),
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
    // 0.5.8 51d: a no-team answer taken — its line goes into the project note (added at the end, never overwriting).
    writeNoTeam: noTeamNoteWriter(options.projects),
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
    reviewCatalog: () => ({ hostId: manager.workspaces.hostId, engines: (["claude", "codex", "gemini"] as const).map(provider => {
      const status = manager.engineStatus(provider);
      return { provider, installed: status?.installed ?? false, loggedIn: status?.loggedIn ?? null, modelDefault: manager.enginePrefs.modelDefault(provider), models: status?.models ?? [] };
    }) }),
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
  // 0.5.8 51d: the 0.5.7 instructions, the 0.5.8 part ("없앨 것부터") and a re-entry's paragraph (creator.ts `creatorBrief`).
  // 0.5.8 55a (Z6): one sentence more — new role notes in two parts (오래 남길 것 / 다시 살필 절차); old notes are not rewritten.
  tool.creatorText = (session) => `${creatorBrief(session.creator ? options.store.bots.record(session.creator.proposalId)?.entrance : null)}\n\n${ROLE_NOTE_GUIDE}`;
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
    // 0.5.8 53a: an attempt set aside keeps its files by hash here; a person's / member's file recorded as a document revision.
    kept: new KeptFiles(join(options.dataDir, "runs", "kept")),
    touchDocument: (workId, absPath, by, sessionId, note) => {
      const work = manager.view.works.get(workId);
      if (!work) return null;
      try { manager.documents.track(workId, work.cwd, absPath, by === "person" ? "user" : "engine", sessionId, note); } catch { return null; }
      const found = manager.documents.list().find((artifact) => artifact.workId === workId && artifact.path === absPath);
      return found ? { artifactId: found.id, revision: found.revision } : null;
    },
  });
  // 0.5.8 53c (E5, HC-18): a converter step of the plan is done by the gateway with the converters 내보내기 already runs.
  runs.hooks.ruleStep ??= resultRuleStep({
    root: (workId) => manager.view.works.get(workId)?.cwd ?? "",
    make: exportMaker((text, source, root, exportOptions) => manager.hangulConvert.exportBytes(text, source, root, exportOptions), () => manager.documents.ieum),
    documents: manager.documents,
  });
  // 0.5.8 53a: a member's turn is stopped when the person takes its step over or asks for it again (after the record moved).
  runs.hooks.interrupt ??= async (sessionId) => { const session = manager.view.sessions.get(sessionId); if (!session || session.status === "idle" || session.status === "error") return false; await manager.interrupt(sessionId); return true; };
  provisions.hooks = { ...provisions.hooks, reassignMember: (team, memberId, replacement) => runs.reassignMember(team, memberId, replacement), startRun: provisions.hooks.startRun ?? ((team, revision) => runs.startRun(team, revision)) };
  manager.runsView = () => runs.recent();
  // 0.5.8 53b: members draft what goes outside; the person reads it on a card and sends it themselves (nothing is sent here).
  const outward = new OutwardService({
    store: options.store.outward, runs, works: () => manager.view.works, sessions: () => manager.view.sessions,
    team: (id) => options.store.bots.provisions.team(id), scrub: options.scrub, filesDir: join(options.dataDir, "outward"),
    documentAt: (workId, path) => { const found = manager.documents.list().find((artifact) => artifact.workId === workId && artifact.path === path); return found ? { name: found.name, revision: found.revision } : null; },
    changed: (draft) => options.bus.publish({ type: "bots.changed", proposalId: null, workId: draft.workId, runId: draft.runId, cards: true }),
  });
  const team = new TeamTool({ dataDir: options.dataDir, sessions: () => manager.view.sessions, bus: options.bus, commands: teamCommands(runs, outward, async sessionId => {
    const member = manager.view.sessions.get(sessionId)?.teamMember;
    if (!member || !provisions.hooks.inspectMembers) return [];
    const [row] = await provisions.memberReadiness(member.teamId, member.memberId);
    return row ? memberToolLines(row) : [];
  }), hide: options.hide, released: (session) => provisions.releasedFor(session) });
  // 0.5.8 51a: the cards over the runs and the proposals (cases, memory and grants are handed in by main.ts).
  const OPEN = new Set(["draft", "offered", "interviewing"]);
  const cards = new CardService({
    store: options.store.cards, runs, team: (id) => options.store.bots.provisions.team(id), works: () => manager.view.works, scrub: options.scrub,
    publish: (event) => options.bus.publish(event),
    // 51g: a look every 30 s, so a plan card moved by readiness (no event of its own) is announced with bots.changed.
    lookEveryMs: 30_000,
    outward,
    // 51g: 「질문을 바꾼다」 from the messenger, as the PC's POST /api/bots/creators { entrance: "reframe" } (not focused on
    // the PC: the person is elsewhere); the line says where the creator's conversation is.
    reframe: async (runId, stepId, place) => {
      const started = await service.startCreator({ entrance: "reframe", runId, stepId, activate: false });
      const work = started.proposal.workId ? manager.view.works.get(started.proposal.workId)?.title ?? null : null;
      const where = `PC의 ${work ? `프로젝트 「${work}」` : "프로젝트"} 대화 목록에 있는 「${started.session.purpose ?? "크리에이터"}」`;
      return `${CARD_PLACE_LABEL[place]}에서 「질문을 바꾼다」: 크리에이터를 다시 불렀습니다. 대화는 ${where}입니다. 새 판은 승인해야 바뀌고, 이 카드는 그대로 기다립니다.${started.problem ? ` (${started.problem})` : ""}`;
    },
    documentAt: (workId, path) => { const found = manager.documents.list().find((artifact) => artifact.workId === workId && (artifact.path === path || artifact.path.endsWith(`/${path}`))); return found ? { name: found.name, revision: found.revision } : null; },
    // 0.6.4 E3: the access of the team a plan made, from the messenger (as POST /api/bots/teams/:id/access does it).
    teamAccess: async (proposalId, local) => {
      const team = provisions.teams().find((entry) => entry.proposalId === proposalId && entry.state === "active");
      return team ? provisions.setLocalAccess(team.id, local, team.revision) : null;
    },
    proposals: {
      open: () => options.store.bots.list(null).filter((record) => OPEN.has(record.state)).map((record) => ({ id: record.id, workId: record.workId ?? null, snoozedUntil: record.snoozedUntil ?? null, state: record.state })),
      current: (id) => options.store.bots.current(id),
      view: (id) => service.view(id),
      teamCreationBlocker: (id, workId, revision) => service.reentryOf(id) ? null : provisions.teamCreationBlocker(id, workId, revision),
      // As POST /api/bots/proposals/:id/approve does it: refused first when the project has another team, approved bound to
      // the hash, then the provisioning started (its problem is said, the approval stands).
      approve: async (id, hash, proceed, localAccess = false) => {
        // 51f: a re-entry (남은 계획 고치기 …) is approved and kept, never provisioned — as the approve route does it (the
        // running team would otherwise refuse it as "another team" in precheck).
        if (service.reentryOf(id)) { service.approve(id, hash, proceed); return REENTRY_APPROVED; }
        provisions.precheck(id, hash);
        service.approve(id, hash, proceed);
        try { await provisions.start(id, localAccess); return "만드는 중입니다."; } catch (error) { return `만들기를 시작하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`; }
      },
      // 51g: 「이대로 받기」 as POST /api/bots/proposals/:id/accept does it (a no-team answer; bound to the hash).
      accept: (id, hash, proceed) => {
        const taken = service.acceptNoTeam(id, hash, proceed);
        return taken.problem ? `노트에는 아직 적지 못했습니다: ${taken.problem}` : `프로젝트 노트에 남겼습니다: ${taken.line}`;
      },
      snooze: (id) => { service.snooze(id); },
      decline: (id) => { service.decline(id); },
    },
  });
  // 0.5.8 51e: the person's ledger over the same records (runs, journal, plans, card decisions, the grants' record).
  const ledger = new LedgerService({
    store: options.store.ledger, bots: options.store.bots, cards: options.store.cards, grants: options.store.grants,
    team: (id) => options.store.bots.provisions.team(id), works: () => manager.view.works,
    notes: { read: (work) => options.projects.note(work, true), write: (workId, summary, span, revision) => options.projects.writePlanSpan(workId, summary, span, revision) },
    publish: (event) => options.bus.publish(event), subscribe: (listener) => options.bus.subscribe(listener), now: () => Date.now(),
  });
  // 0.5.8 53c: results where they will be used — facts, the opened fact (from the document routes), the hand-over mark.
  const results = new ResultService({
    store: options.store.results, runs: options.store.bots.runs, documents: () => manager.documents.list(),
    root: (workId) => manager.view.works.get(workId)?.cwd ?? null, project: (workId) => { void runs.project(workId); }, publish: (event) => options.bus.publish(event),
  });
  manager.documentOpened = (artifactId, revision, place, how) => { results.opened(artifactId, revision, place, how); };
  ledger.extraSources.push(results.ledgerSource);
  // 0.5.8 53a: 넘겨받은 것 / 고친 것 — the units 51e reserved (B1 / B2), read from the steps' hands log.
  ledger.extraSources.push(handsLedger);
  void Promise.resolve().then(() => ledger.sweep()).catch(() => undefined);
  // 0.5.8 55a: an approved re-entry revision applied to the running team (B3), 「더 짧게」 (Z5), 도구가 바뀌면 (Z6).
  const amend = new AmendService({
    store: options.store.amend, bots: options.store.bots, service, runs, provisions, transaction: (run) => options.store.transaction(run),
    works: () => manager.view.works, sessions: () => manager.view.sessions, publish: (event) => options.bus.publish(event), subscribe: (listener) => options.bus.subscribe(listener),
    scrub: options.scrub, ledger,
    // scripts/amend-check.ts only: the rig kills the gateway between an approval and its apply.
    ...(process.env.WORKBENCH_AMEND_FAULT === "approved" ? { fault: (point: "approved") => { if (point === "approved") { console.error("WORKBENCH_AMEND_FAULT approved"); process.kill(process.pid, "SIGKILL"); } } } : {}),
    notice: (sessionId, item) => manager.sink.upsertItem(sessionId, item),
    say: (sessionId, requestId, text) => manager.send(sessionId, requestId, text, [], null, null, "auto"),
    // The note's 작전지도 becomes the applied revision (our marked span only; a person's own section is never written into).
    writePlan: (workId, proposalId, revision, number) => {
      const work = manager.view.works.get(workId);
      if (!work) return { written: false, problem: "프로젝트를 찾지 못해 작전지도를 노트에 넣지 못했습니다." };
      const note = options.projects.note(work, true);
      const plan = service.plan(proposalId, revision, number);
      const place = placePlan(note.source ?? "", plan, revision.hash, "");
      if (place.kind === "foreign") return { written: false, problem: "노트에 사람이 쓴 「## 작전지도」 절이 있어 고친 판을 넣지 않았습니다." };
      if (place.kind === "same") return { written: true, problem: null };
      try {
        options.projects.writePlanSpan(work.id, "작전지도 고친 판", (text) => { const now = placePlan(text, plan, revision.hash, ""); return now.kind === "write" ? now.span : null; }, note.exists ? note.revision : null);
        return { written: true, problem: null };
      } catch (error) { return { written: false, problem: `노트를 고치는 중이라 작전지도는 다음에 다시 넣습니다(${error instanceof Error ? error.message : String(error)}).` }; }
    },
  });
  cards.amend = amend;
  const bots: GatewayBots = { service, tool, provisions, runs, team, cases: null, offers: null, cards, ledger, results, outward, amend, facts,
    http: async (req, res, url) => (await handleAmend(amend, cards, req, res, url)) || (await handleLedger(ledger, req, res, url)) || (await handleResults(results, req, res, url)) || handleBots(service, req, res, url, provisions, runs, bots.cases, bots.offers, cards) };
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
