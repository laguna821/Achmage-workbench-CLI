import { UpdatePolicy } from "./update-policy.ts";
import { AppMemoryReader } from "./app-memory.ts";
import { EnginePrefs } from "./engine-prefs.ts";
import { AppUpdates, installedVersion } from "./app-update/service.ts";
import { detectInstall } from "./app-update/kind.ts";
import { fileURLToPath } from "node:url";
import { ServicePreviews } from "./service-previews.ts";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EventBus } from "./bus.ts";
import { createHttpServer } from "./http.ts";
import { ClaudeAdapter } from "./providers/claude.ts";
import { CodexAdapter } from "./providers/codex.ts";
import { GeminiAdapter } from "./providers/gemini.ts";
import { SessionManager } from "./sessions.ts";
import { attachmentsDir } from "./attachments.ts";
import { Store } from "./store.ts";
import { StoreMaintenance } from "./store-maintenance.ts";
import { appendLogLine, trimOpenLog } from "./log-rotate.ts";
import { Kordoc } from "./kordoc.ts";
import { IeumOffice, findIeum } from "./ieumoffice.ts";
import { OfficeCliInput } from "./office-cli-input.ts";
import { OfficeControl } from "./office-control.mjs";
import { OfficeMcp } from "./office-mcp.mjs";
import { OfficeDrive } from "./office-drive.mjs";
import { OfficeImport } from "./office-import.mjs";
import { installToolWrappers, withoutToolDir } from "./tool-bin.ts";
import { createEditorsServer, EditorGrants } from "./editors.ts";
import { OfficeRendererExecutors } from "./office-executors/renderer.ts";
import { OfficeExecutorOutputs } from "./office-executors/output.ts";
import { OfficeOutputs } from "./office-output.ts";
import { createOfficeSettingsServer } from "./office-settings-server.ts";
import { OfficeAi } from "./office-ai.ts";
import { OfficeKnowledge } from "./office-knowledge.mjs";
import { OfficeSkills } from "./office-skills.ts";
import { AgentBrowser } from "./browse.ts";
import { buildTimeline } from "./timeline.ts";
import { decodeCursor, readHistory } from "./history.ts";
import { DocImages } from "./doc-images.ts";
import { CalendarFeeds } from "./calendar-feeds.ts";
import { Pkm } from "./pkm.ts";
import { handlePkm } from "./pkm-http.ts";
import { Projects } from "./project.ts";
import { handleProject } from "./project-http.ts";
import { ExpertService } from "./bots/experts.ts";
import { handleExperts } from "./bots/expert-http.ts";
import { handleEntry, WorksDir } from "./entry.ts";
import { BookmarkStore, handleBookmarks } from "./bookmarks.ts";
import { thisPc } from "./bookmark-import.ts";
import { BookmarkIcons } from "./bookmark-icons.ts";
import { DropboxFolders } from "./dropbox.ts";
import { pdfLoader } from "./pdf-loader.ts";
import { FindTool, withFindTool } from "./find-tool.ts";
import { findToolInstructions } from "./search.ts";
import { adoptLoginShellPath } from "./shell-env.ts";
import { claimInstance } from "./daemon/instance.ts";
import { DeviceService } from "./devices/service.ts";
import { HostAutostart } from "./daemon/autostart.ts";
import { VoiceService } from "./voice.ts";
import { ExtensionService } from "./extensions/service.ts";
import { EventHub } from "./event-hub.ts";
import { gatewayChannels } from "./channels/gateway.ts";
import { RemoteTool } from "./channels/remote-tool.ts";
import { PeerDesk, PeerTool, peerScrub } from "./peer-read.ts";
import { gatewayBots } from "./bots/gateway.ts";
import { GrantBroker } from "./bots/grant-broker.ts";
import { handleGrants, type GrantRig } from "./bots/grant-http.ts";
import { homeDenyRoots, inside, type FixedDeny } from "./bots/policy-rules.ts";
import { MissionService } from "./bots/missions.ts";
import { clampUsage, hubWaitKeys, usageFull, usageLine, usageUntil } from "./bots/limit-rules.ts";
import { FolderWatcher } from "./bots/watch-service.ts";
import { attachCases } from "./bots/case-wire.ts";
import { attachOffers } from "./bots/offer-wire.ts";
import { ExpertMaker } from "./bots/expert-provision.ts";
import { realTarget } from "./providers/gemini-map.ts";
import { OfficeVault, vaultStatus } from "./office-vault.ts";
import { CredentialService } from "./credentials/service.ts";
import { CredentialTool } from "./credentials/tool.ts";
import { LoginFiller } from "./credentials/fill.ts";
import { installScrubber } from "./credentials/install.ts";
import { DesktopService } from "./desktop-adapter.ts";
import { DesktopTool } from "./desktop-tool.ts";
import { BrowserOutputs } from "./browser-outputs.ts";
import { guardDecision } from "./pkm-guard.ts";
import { HttpError } from "./errors.ts";
import { gatewayOnly, takeGatewayOnlyEnv, takeGatewayTicket } from "./gateway-env.ts";
import { systemNotifier } from "./system-notifications.ts";
import { PushDevices } from "./push/devices.ts";

// Local gateway: owns engine processes and state, serves the UI and an HTTP + SSE API on
// 127.0.0.1 only. Prints one `WORKBENCH_READY {json}` line once it accepts connections.

// The vault helper's and terminal worker's paths and the gateway's token: read once, then gone from
// the environment every child process copies (gateway-env.ts). Before anything is started.
takeGatewayOnlyEnv();
// The per-run vault ticket the app's binary wrote on stdin (gateway-env.ts): read first, kept in memory.
takeGatewayTicket();
// A same-user process could otherwise open Node's inspector in this gateway with SIGUSR1 and run
// code where the vault's key is (reproduced 2026-11-15, sec-vault). A listener keeps it closed.
process.on("SIGUSR1", () => {});
const env = process.env;
const dataDir = env.WORKBENCH_DATA_DIR ?? join(env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "achmage-workbench");
// The gateway's OWN PATH never holds `<data>/bin` (a folder any program of the person can write;
// the login unit of earlier builds put it first): engines get it (engine-env.ts), the gateway does not.
withoutToolDir(dataDir);
// One vault for the services that can take it, so the master key is opened (or made) once.
// (Office AI's engine, the Hub relationship and push devices make their own; all share the ticket.)
const vault = new OfficeVault(dataDir);
// The FIRST child process this gateway starts is the vault helper (sec-vault round 2, C1 b): before the
// login-shell check, the tool wrappers, any engine, listener or channel. A refusal is said, not swallowed.
await vault.register();
const lease = claimInstance(dataDir, env.WORKBENCH_HOST_ID ?? hostname(), env.WORKBENCH_HOST_MODE === "service" ? "service" : "shell");
process.on("exit", () => lease.release());
function localToken() {
  const file = join(dataDir, "host-auth");
  try { const saved = readFileSync(file, "utf8").trim(); if (/^[a-zA-Z0-9_-]{32,}$/.test(saved)) return saved; } catch { /* First service start. */ }
  const value = randomBytes(32).toString("base64url");
  writeFileSync(file, value, { mode: 0o600 }); return value;
}
const token = gatewayOnly("WORKBENCH_TOKEN") ?? (lease.instance.mode === "service" ? localToken() : randomBytes(24).toString("base64url"));
// The window's storage (drafts, screen choices) belongs to the page origin, so the gateway keeps
// the same port across launches: reuse the last one, and only fall back to a new one if it is taken.
const portFile = join(dataDir, "port");
// The office editors run on a second port (editors.ts), kept the same way: their unsaved-edit copies live in its storage.
const editorsPortFile = join(dataDir, "editors-port");
function preferredPort(fixed: string | undefined, file: string) {
  if (fixed) return Number(fixed);
  try {
    const saved = Number(readFileSync(file, "utf8").trim());
    return Number.isInteger(saved) && saved > 1024 && saved < 65536 ? saved : 0;
  } catch {
    return 0;
  }
}
const webDir = env.WORKBENCH_WEB_DIR ? resolve(env.WORKBENCH_WEB_DIR) : null;
const hostLabel = env.WORKBENCH_HOST_LABEL ?? "이 PC";

// Apps opened from the desktop get a short PATH: the login shell's folders are added before the
// engines are looked for (macOS, Linux).
const shellPath = adoptLoginShellPath();
const store = new Store(join(dataDir, "state.sqlite"));
// The document tools shipped with the app (or the user's own), and the names engines run them by.
const kordoc = new Kordoc();
const ieum = new IeumOffice(findIeum(), { dataDir });
const wrapped = installToolWrappers(dataDir, { kordoc: kordoc.runner, ieum: ieum.install, ieumAppWrapper: ieum.appWrapper });
if (wrapped.includes("kordoc")) kordoc.engineCommand = "kordoc";
if (wrapped.includes("ieumoffice")) ieum.engineCommand = "ieumoffice";
const bus = new EventBus(5000, lease.instance.instanceId);
// "새 프로젝트 폴더 위치": works started without a folder get theirs under the folder the user chose.
const worksDir: WorksDir = new WorksDir(store, join(dataDir, "works"), (): string | null => pkm.vault.root);
// Lightpanda background sessions by default; Chromium remains an explicit compatibility mode.
const browse = new AgentBrowser({
  dataDir,
  headless: env.WORKBENCH_BROWSER_HEADLESS === "1",
  cli: env.WORKBENCH_BROWSER_CLI ? resolve(env.WORKBENCH_BROWSER_CLI) : null,
  chrome: env.WORKBENCH_BROWSER_CHROME ? resolve(env.WORKBENCH_BROWSER_CHROME) : null,
});
const desktopNotifications = env.WORKBENCH_CLI_INPUT ? null : systemNotifier(env.WORKBENCH_APP_BIN ?? gatewayOnly("WORKBENCH_PTY_BIN") ?? null);
const manager = new SessionManager(store, bus, {
  browse,
  hostId: env.WORKBENCH_HOST_ID ?? hostname(),
  hostLabel,
  managedWorksDir: join(dataDir, "works"),
  worksDir: (): string => worksDir.root(),
  dataDir,
  kordoc,
  ieum,
  // Headless export owns a disposable gateway and must not create desktop alerts.
  ...(desktopNotifications ? { deliverNotification: desktopNotifications } : {}),
});
void manager.refreshTools();
// A saved revision's page pictures are made in the background, so a tab can show its first page while the editor opens.
manager.documents.enablePictures();
// "비밀 보관함": what only the person has, used without the AI seeing it; the scrubber keeps stored values out of every transcript.
const credentials = new CredentialService({ dataDir, vault, manager, log: (code) => console.error(`Credential store: ${code}`) });
installScrubber(store, manager, credentials.scrubber);
// Unit 9: a page shows a typed password in its snapshot; nothing the browser answers an engine carries a stored value.
browse.scrubOutput = (text) => credentials.scrubber.text(text);
browse.storedExact = (text) => credentials.scrubber.exact(text);
browse.storedNeedles = () => credentials.scrubber.needles();
// Unit 9: `workbench-credential fill / step`: the gateway types a stored login into the agent browser itself.
const logins = new LoginFiller({ service: credentials, dataDir, page: (sessionId) => browse.hostPage(sessionId) });
const loginInstructions = logins.install();
// The scrubber learns what is stored before any engine starts (R5); the gateway listens meanwhile, so
// the window does not wait on the keyring. A locked keyring is tried again only when something needs it.
manager.engineGate = credentials.warmUp();
const pkm = new Pkm(store, bus, manager, { dataDir });
// A work as a project note (project.ts): its note file, what its sessions did, what they were told.
const projects = new Projects(store, bus, manager, pkm);
// 전문가 (0.5.7, bots/experts.ts): records, their places and folders, role notes and memory; the guard of their two files.
const experts = new ExpertService({ manager, store: store.experts, dataDir, bus });
experts.attach(pkm);
bus.subscribe((event) => {
  if (event.type !== "work.upserted") return;
  const before = archived.get(event.work.id);
  const now = Boolean(event.work.archivedAt);
  archived.set(event.work.id, now);
  if (before !== undefined && before !== now) projects.workArchived(event.work, now);
});
const archived = new Map(manager.snapshot().works.map((work) => [work.id, Boolean(work.archivedAt)] as const));

// "찾는 길": vault notes join the search index (and follow the mirror); engines search it with workbench-find.
void manager.finder.useVault(pkm.vault, bus);
const find = new FindTool({ dataDir, finder: manager.finder, sessions: () => manager.view.sessions, bus });
const desktop = new DesktopService(dataDir, store, { session: id => manager.view.sessions.get(id), item: (id, item) => manager.sink.upsertItem(id, item), image: (data, name, mime) => { const attachment = manager.attachments.save(data, name, mime); return { attachment, path: manager.attachments.path(attachment.id) }; } });
const desktopTool = new DesktopTool(dataDir, desktop, manager.view.sessions, bus);
const credentialTool = new CredentialTool({ dataDir, sessions: manager.view.sessions, bus, run: (sessionId, args) => credentials.run(sessionId, args), instructions: loginInstructions });
// "리모콘" (channels/remote-tool.ts): workbench-remote, only for the conversations of a messenger's place; it answers through the channel (made below).
let channelCore: import("./channels/core.ts").ChannelCore | null = null;
const remoteTool = new RemoteTool({
  dataDir, sessions: () => manager.view.sessions, works: () => manager.view.works, bus,
  run: (sessionId, args, input) => channelCore ? channelCore.remote(sessionId, args, input) : Promise.resolve({ code: 1, stdout: `${JSON.stringify({ ok: false, error: "channel_off", message: "휴대폰 채널이 없습니다." })}\n`, stderr: "workbench-remote: 휴대폰 채널이 없습니다.\n" }),
  hide: (id, name, value) => (value ? credentials.scrubber.set(id, name, [value]) : credentials.scrubber.remove(id)),
});
// "이 프로젝트의 다른 대화 읽기" (peer-read.ts): workbench-peers, read only, for every conversation, scoped to its own project.
const peerTool = new PeerTool({
  dataDir, sessions: () => manager.view.sessions, bus,
  desk: new PeerDesk({
    sessions: () => manager.view.sessions, works: () => manager.view.works, items: (id) => manager.items(id).items,
    document: (id) => manager.documents.find(id) ?? null,
    workspace: (id) => manager.workspaces.list().find((entry) => entry.id === id) ?? null,
    // The stored secrets and token shapes; with the messenger channel also its own redactor (its tokens in every form).
    scrub: peerScrub(credentials.scrubber, () => channelCore),
  }),
});
// 0.5.7 B1 "팀 꾸리기": proposals and their plans (bots/), the creator's workbench-bot (creator conversations only), /api/bots.
const bots = gatewayBots({ dataDir, store, bus, manager, projects, scrub: peerScrub(credentials.scrubber, () => channelCore), hide: (id, name, value) => (value ? credentials.scrubber.set(id, name, [value]) : credentials.scrubber.remove(id)), provisionFault: env.WORKBENCH_PROVISION_FAULT || undefined,
  // 0.5.7 D2: a lent expert's name and state (readiness, the plan's role table).
  expertOf: (expertId) => { try { const found = experts.get(expertId); return { name: found.name, state: found.state }; } catch { return null; } },
  // 0.5.7 B5–B7: a lent expert's lesson goes to its memory candidates; "unattended" = nobody looking at the member's conversation.
  // The grants unit (B2) adds `answerHold` / `readOnlyTurn` here and calls `bots.runs.held` / `bots.runs.unattended` from its broker.
  runHooks: {
    offerLesson: (expertId, text, evidence, by) => { experts.offer(expertId, text, evidence, by); return { name: experts.get(expertId).name }; },
    present: (sessionId) => manager.notifications.visible(sessionId),
  } });
const engineHooks = bots.team.hooks(bots.tool.hooks(peerTool.hooks(remoteTool.hooks(credentialTool.hooks(desktopTool.hooks(withFindTool(browse.engineHooks(), find.engineHooks())))))));
pkm.findInstructions = findToolInstructions;

// 허락 범위 (0.5.7 B2, bots/grant-broker.ts): grants, the conversations under them, the one rule function the three
// adapters ask before a card. createGrant / readOnlyGrant / bindSession / markUnattended / onHold are for the gateway's
// own callers (provisioning, teams, experts); /api/grants only reads, pauses, resumes and revokes.
const fixedDeny = (): FixedDeny => {
    const ports = [applicationOrigin, editorsOrigin, officeSettingsOrigin, env.WORKBENCH_PORT ? `http://127.0.0.1:${env.WORKBENCH_PORT}` : null]
      .map((origin) => { try { return origin ? Number(new URL(origin).port) : 0; } catch { return 0; } }).filter((port) => port > 0);
    return {
      home: homedir(),
      gatewayPorts: [...new Set(ports)],
      // The gateway's token and database named in a command's text (a path the broker could not resolve still names them).
      needles: ["host-auth", "state.sqlite", "credentials"].map((name) => ({ text: join(dataDir, name), rule: "deny:gateway", reason: "Workbench 자료 폴더" })),
      roots: [
        ...homeDenyRoots(homedir(), { claude: env.CLAUDE_CONFIG_DIR ?? null, codex: env.CODEX_HOME ?? null }),
        // The data folder, except the project folders Workbench makes there (새 프로젝트 폴더 위치 defaults to it);
        // a conversation's attached files are read from it.
        // (C3) An expert's own 책상/ too: a mission's run reads it and, as `draft`, writes its drafts there (its 역할.md,
        // 기억.md and 기억/ sit beside it, not in it, and stay denied below).
        { path: realTarget(dataDir, "/"), access: "any", rule: "deny:gateway", reason: "Workbench 자료 폴더", readable: [realTarget(attachmentsDir(dataDir), "/")], except: [...new Set([join(dataDir, "works"), worksDir.root(), ...store.experts.list().map(({ expert }) => join(experts.root, expert.slug, "책상"))])].map((folder) => realTarget(folder, "/")) },
        ...pkm.protectedRoots().map((root) => ({ path: realTarget(root, "/"), access: "write" as const, rule: "deny:vault", reason: "볼트(사람 원본)" })),
        ...experts.protectedRoots().map((root) => ({ path: realTarget(root.path, "/"), access: "write" as const, rule: "deny:expert", reason: root.reason })),
      ],
    };
};
const grantBroker = new GrantBroker({
  store: store.grants,
  view: (sessionId) => manager.grantView(sessionId),
  fixed: fixedDeny,
  scrub: (text) => credentials.scrubber.text(text),
  notice: (sessionId, item) => manager.sink.upsertItem(sessionId, item),
  workExists: (workId) => manager.view.works.has(workId),
  readable: [attachmentsDir(dataDir)],
  // The MCP servers the gateway hands a conversation (only Gemini takes Workbench's tools as MCP servers; Claude and Codex
  // run them as commands): a server is Workbench's by this registration, never by its name (fourth look F3).
  gatewayServers: (sessionId) => {
    const session = manager.view.sessions.get(sessionId);
    return session?.provider === "gemini" ? [peerTool.mcpServer(session), ...bots.tool.mcpServers(session), ...bots.team.mcpServers(session)].map((server) => server.name) : [];
  },
});
manager.grantGate = (sessionId) => grantBroker.governed(sessionId);
// 상시 임무 (0.5.7 C3, bots/missions.ts): missions wake through the schedules and the event hub, look before they run
// (no model), run under the broker's read-only grant (or their own), and are asked from the messenger remote.
// A folder the deny list keeps every engine out of is not watched either (its names would reach a request).
const watchPlaceProblem = (path: string) => {
  const real = realTarget(path, "/");
  const root = fixedDeny().roots.find((entry) => entry.access === "any" && inside(entry.path, real) && !(entry.except ?? []).some((folder) => inside(folder, real)));
  return root ? `이 폴더는 지켜볼 수 없습니다(${root.reason}).` : null;
};
const missions = new MissionService({
  manager, store: store.missions, experts, grants: grantBroker, bus,
  // 0.5.7 F1: kept wakes, and the engines' 5-hour usage as 세션 잇기 reads it.
  limits: store.limits, usage: (provider) => manager.engineUsage(provider),
  placeProblem: watchPlaceProblem,
});
missions.attach();
// 전문가 만들기 (0.5.7 C4, bots/expert-provision.ts): an approved expert plan makes the expert and its missions once, in
// the provisions table beside the teams' operations (the same id rule; a restart goes on: provisions.resumeAll).
bots.provisions.experts = new ExpertMaker({
  bots: store.bots, transaction: (run) => store.transaction(run), publish: (event) => bus.publish(event),
  hooks: {
    experts: { exists: (id) => store.experts.get(id) !== null, create: (input, id) => experts.create(input, id).expert, get: (id) => store.experts.get(id)?.expert ?? null },
    missions: {
      get: (id) => store.missions.get(id),
      create: (expertId, input, id) => missions.create(expertId, input, id),
      schedules: (missionId) => manager.schedules.all().filter((schedule) => schedule.mission?.missionId === missionId),
      addSchedule: (expertId, missionId, when) => missions.addSchedule(expertId, missionId, { when }),
      setEnabled: (scheduleId, enabled) => { manager.schedules.update(scheduleId, { enabled }); },
      attachGrant: (missionId, grantId) => { missions.attachGrant(missionId, grantId); },
    },
    createGrant: (draft, subject, workId, hash) => grantBroker.createGrant(draft, subject, workId, hash),
  },
});
// 사안 (0.5.7 D1, bots/case-wire.ts): experts' conversations file cases with workbench-bot; the gateway merges by rule,
// tells the person by rule, and keeps the person's actions at /api/bots/cases (a phone reads, snoozes, dismisses).
const caseWire = attachCases({
  bots, store: store.bots.cases, manager, experts, missions: store.missions, bus, scrub: peerScrub(credentials.scrubber, () => channelCore),
  // A file the deny list keeps every engine out of is not a source either (its name and hash would reach the person).
  placeProblem: (path) => {
    const real = realTarget(path, "/");
    const root = fixedDeny().roots.find((entry) => entry.access === "any" && inside(entry.path, real) && !(entry.except ?? []).some((folder) => inside(folder, real)));
    return root ? `이 파일은 근거로 쓸 수 없습니다(${root.reason})` : null;
  },
});
// Provisioning (bots/provision-service.ts) makes a team's grant here and binds every member's conversation to it; a
// disbanded team's grant is revoked. Both may be called again for the same key after a restart: same id, no error.
bots.provisions.hooks.createGrant = (draft, subject, workId, revisionHash) => {
  const grantId = grantBroker.createGrant(draft, subject, workId, revisionHash);
  if ("teamId" in subject) {
    for (const member of bots.provisions.teams().find((team) => team.id === subject.teamId)?.members ?? []) {
      if (member.sessionId && member.state === "active") grantBroker.bindSession(member.sessionId, grantId);
    }
  }
  return grantId;
};
bots.provisions.hooks.revokeGrant = (grantId) => {
  if (grantBroker.get(grantId)?.state !== "revoked") grantBroker.revoke(grantId);
};
// A team's run and the broker (bots/run-service.ts ↔ bots/grant-broker.ts):
//  - a request held outside the grant during a team step → that step waits for the person with ONE card (a hold of a
//    conversation that is not a team step in flight stays the broker's: its line in the conversation, /api/grants/holds);
//  - the person's choice on the card goes back to the broker (이번만 허용 / 범위에 추가 / 거절); the held turn was declined,
//    so the member is told the choice in a new request;
//  - the 원본 확인 턴 is decided by the read-only rules for that one request;
//  - budgets: the run asks before every dispatch and reports its use.
const holdKey = (sessionId: string, requestId: string | null) => `${sessionId}|${requestId ?? ""}`;
grantBroker.onHold((hold) => {
  const first = hold.requests[0];
  if (!first) return;
  const more = (hold.count ?? hold.requests.length) - 1;
  void bots.runs.held(hold.sessionId, holdKey(hold.sessionId, hold.requestId), first, {
    decision: "hold", grantId: hold.grantId, rule: "outside",
    // What was held, by target (the engines' own prompts name nothing): the first request and how many more of the turn.
    message: `허락 범위에 없는 요청입니다: ${first.targets.join(", ") || first.title}${more > 0 ? ` 외 ${more}건` : ""}`,
  }).catch(() => undefined);
});
bots.runs.hooks.answerHold = (holdId, choice) => {
  const at = holdId.indexOf("|");
  const answered = grantBroker.answerHold(holdId.slice(0, at), holdId.slice(at + 1) || null, choice);
  return { how: "request", notAdded: answered.notAdded.map((entry) => `${entry.request.targets.join(", ") || entry.request.title}: ${entry.why}`) };
};
bots.runs.hooks.readOnlyTurn = ({ sessionId, requestId }) => { grantBroker.readOnlyFor(sessionId, requestId); return true; };
bots.runs.hooks.budgetRefusal = (grantId) => grantBroker.budgetRefusal(grantId);
// 0.5.7 F1: the broker is told counts within the budget (the gate before a dispatch enforces it; a request a person let
// past it once must not make the broker hold that run's every tool request), and a member's engine with its 5-hour
// usage nearly used does not start a step nobody asked for now (세션 잇기's number).
bots.runs.hooks.reportUsage = (grantId, usage) => grantBroker.reportUsage(grantId, clampUsage(usage, grantBroker.get(grantId)?.budget));
bots.runs.hooks.usageFull = (sessionId) => {
  const session = manager.view.sessions.get(sessionId);
  const now = Date.now();
  const full = session ? usageFull(manager.engineUsage(session.provider), now) : null;
  return full ? { line: usageLine(full, now), until: usageUntil(full, now) } : null;
};
// 0.5.7 F3 (bots/watch-service.ts): an active mission's watched folders and the folders team steps wait on, watched the
// vault mirror's way (one watcher per folder, bounded); a new file wakes the mission ONCE per (real path, content hash)
// through its limits, or ends the team step's wait. The same place rule as the missions' folders (the deny list).
const folderWatch = new FolderWatcher({
  store: store.limits,
  missions: () => missions.watched(),
  wake: (missionId, files) => missions.folderWake(missionId, files),
  notice: (missionId, id, text) => missions.watchNotice(missionId, id, text),
  teamFolders: () => bots.runs.watchedFolders(),
  fileAppeared: (absPath) => bots.runs.fileAppeared(absPath),
  placeProblem: watchPlaceProblem,
  ...(env.WORKBENCH_WATCH_SETTLE_MS ? { settleMs: Number(env.WORKBENCH_WATCH_SETTLE_MS), burstMs: Number(env.WORKBENCH_WATCH_SETTLE_MS) } : {}),
});
missions.watchStates = (missionId) => folderWatch.states(missionId);
{
  let soon: ReturnType<typeof setTimeout> | null = null;
  bus.subscribe((event) => {
    if (event.type !== "experts.changed" && event.type !== "bots.changed") return;
    if (soon) clearTimeout(soon);
    soon = setTimeout(() => { soon = null; void folderWatch.sync(); }, 1_000);
    soon.unref?.();
  });
}

// scripts/grants-check.ts only (WORKBENCH_GRANTS_RIG=1): bind a stand-in conversation to a grant and send it a team's
// request — what provisioning and the team unit will do — and count the hold callbacks. Absent otherwise (404).
const grantRig: GrantRig | null = env.WORKBENCH_GRANTS_RIG === "1" ? (() => {
  let fired = 0;
  grantBroker.onHold(() => { fired += 1; });
  return {
    fired: () => fired,
    start: async (body: Record<string, unknown>) => {
      const sessionId = String(body.sessionId ?? "");
      const session = manager.view.sessions.get(sessionId);
      if (!session) throw new HttpError(404, "session_missing", "그 대화가 없습니다.");
      let grantId: string | null = null;
      if (body.draft !== undefined) {
        grantId = grantBroker.createGrant(body.draft, { teamId: "rig-team" }, session.workId, String(body.hash ?? "rig-hash"));
        grantBroker.bindSession(sessionId, grantId);
      }
      const requestId = String(body.requestId ?? `rig-${Date.now()}`);
      if (body.unattended === true) grantBroker.markUnattended(requestId);
      if (typeof body.text === "string") await manager.send(sessionId, requestId, body.text, [], null, null, "auto", body.actor === "team" ? { actor: { kind: "team", runId: "rig-run", stepId: "rig-step" }, actorName: "시험 팀" } : {});
      return { grantId, requestId };
    },
  };
})() : null;

// "내 MCP 서버와 훅 불러오기" per engine (설정 › AI 엔진): off unless the person switches it on.
const enginePrefs = new EnginePrefs(dataDir);
const claudeIdleMs = env.WORKBENCH_CLAUDE_IDLE_MS ? Number(env.WORKBENCH_CLAUDE_IDLE_MS) : undefined;
// An idle engine of a conversation that is not on screen is closed after this (A11; default 2.5 min).
const offScreenIdleMs = env.WORKBENCH_ENGINE_OFFSCREEN_IDLE_MS ? Number(env.WORKBENCH_ENGINE_OFFSCREEN_IDLE_MS) : undefined;
manager.registerAdapter(
  new ClaudeAdapter(manager.sink, { idleMs: claudeIdleMs, offScreenIdleMs, personalTools: () => enginePrefs.personalTools("claude"), modelCacheFile: join(dataDir, "claude-models.json"), attachmentsDir: attachmentsDir(dataDir), browser: engineHooks, launch: pkm.claudeLaunch, policy: grantBroker.hook }),
);
manager.registerAdapter(
  new CodexAdapter(manager.sink, {
    // Normally each session's access decides; these fix it for every session (tests).
    approvalPolicy: env.WORKBENCH_CODEX_APPROVAL,
    sandbox: env.WORKBENCH_CODEX_SANDBOX,
    idleMs: env.WORKBENCH_CODEX_IDLE_MS ? Number(env.WORKBENCH_CODEX_IDLE_MS) : undefined,
    offScreenIdleMs,
    personalTools: () => enginePrefs.personalTools("codex"),
    browser: engineHooks,
    launch: pkm.codexLaunch,
    policy: grantBroker.hook,
  }),
);
// Gemini (0.5.6): an ACP client of the person's installed Antigravity CLI (providers/gemini.ts). Subscription login
// only, through agy's own sign-in (the owner, 2026-11-21); the opt-in is in engine-prefs.json.
manager.registerAdapter(
  new GeminiAdapter(manager.sink, {
    settings: () => enginePrefs.gemini(),
    // Workbench's own tools reach every engine as commands on its PATH (workbench-find, workbench-peers, …);
    // "이 프로젝트의 다른 대화 읽기" also goes to agy as an MCP server in session/new (list_conversations /
    // read_conversation, peer-read.ts), named for this conversation.
    mcpServers: (session) => [peerTool.mcpServer(session), ...bots.tool.mcpServers(session), ...bots.team.mcpServers(session)],
    launch: pkm.codexLaunch,
    protectedRoots: () => pkm.protectedRoots(),
    sessionRoots: (sessionId) => experts.sessionRoots(manager.view.sessions.get(sessionId)),
    policy: grantBroker.hook,
    browser: engineHooks,
    idleMs: env.WORKBENCH_GEMINI_IDLE_MS ? Number(env.WORKBENCH_GEMINI_IDLE_MS) : undefined,
    offScreenIdleMs,
    modelCacheFile: join(dataDir, "gemini-models.json"),
  }),
);

const grants = new EditorGrants();
const officeSkills = new OfficeSkills(manager, store);
const officeKnowledge = new OfficeKnowledge(dataDir, manager);
const officeAi = new OfficeAi(dataDir, undefined, manager.office, {
  install: (provider) => manager.installEngineAndWait(provider === "claude-code" ? "claude" : "codex"),
}, officeSkills, officeKnowledge);
const editors = createEditorsServer(manager.documents, grants, webDir && existsSync(webDir) ? webDir : null, officeAi);
const officeExecutors = new OfficeRendererExecutors(manager.documents, manager.office, grants, { binary: env.WORKBENCH_APP_BIN, webDir, scrub: (text) => credentials.scrubber.text(text) });
officeAi.executors = officeExecutors;
let editorsOrigin: string | null = null;
let officeSettingsOrigin: string | null = null, applicationOrigin: string | null = null;
const officeSettingsServer = createOfficeSettingsServer(webDir && existsSync(webDir) ? webDir : null, () => applicationOrigin);
// Images pasted into Markdown documents: the user's R2 bucket, or the work folder (doc-images.ts).
const docImages = new DocImages({ dataDir, documents: manager.documents, workCwd: (workId) => manager.workCwd(workId), endpoint: env.WORKBENCH_R2_ENDPOINT ?? null });
const officeControl = env.WORKBENCH_CLI_INPUT ? undefined : new OfficeControl(manager, bus, dataDir);
const officeMcp = officeControl ? new OfficeMcp(manager, officeControl, dataDir, { defaultSaveDir: () => worksDir.root(), ieum }) : undefined;
officeAi.executorOutputs = new OfficeExecutorOutputs(manager.documents, manager.office, officeMcp?.outputs ?? new OfficeOutputs(manager.documents, (...args) => manager.registerOfficeCopy(...args)));
const officeDrive = officeControl ? new OfficeDrive(manager, officeControl, dataDir, { vault }) : undefined;
const officeImport = officeControl ? new OfficeImport(manager.documents, manager.ieumDesktop, dataDir, { vault }) : undefined;
const bookmarks = new BookmarkStore(join(dataDir, "bookmarks.json"));
const bookmarkIcons = new BookmarkIcons(join(dataDir, "bookmark-icons"));
const dropbox = new DropboxFolders(store, manager, dataDir);
officeAi.drive = officeDrive;
const voice = new VoiceService({ dataDir, sessionExists: id => { const s = manager.view.sessions.get(id); return !!s && !s.archivedAt; } });
const extensions = new ExtensionService({ dataDir, manager, authorizeWrite: (workspace, path) => {
  const reason = guardDecision("Write", { file_path: path }, workspace.cwd, pkm.protectedRoots());
  if (reason) throw new HttpError(403, "extension_protected_file", reason);
} });
const hub: EventHub = new EventHub({ dataDir, store, manager, bus, ingress: () => devices?.hubIngressState() ?? { enabled: false, url: null } });
// 0.5.7 F3: a team step waiting with a key (`workbench-team wait --key`) ends when a SIGNED event arrives that the key
// names (limit-rules.ts `hubWaitKeys`) — once per delivery (a connector's retry of the same delivery is not a
// second signal). The event's words are not passed to the step (only which event it was).
hub.onDelivered = (event) => {
  const seenKey = `hub.signal:${event.connectorId}:${event.deliveryId}`;
  if (store.getMeta(seenKey)) return;
  store.setMeta(seenKey, String(Date.now()));
  const note = `${event.kind} 사건: ${event.source} · ${event.eventType}`.slice(0, 300);
  for (const key of hubWaitKeys(event)) void bots.runs.hubDelivered(key, note).catch(() => 0);
};
// "휴대폰 메신저": in the window's gateway and in the background service alike (channels/gateway.ts).
const channels = gatewayChannels(env, { dataDir, store, manager, bus, vault, projects, credentials, logins, vaultProblem: () => vaultStatus().state === "refused" ? vaultStatus().message : null });
channelCore = channels?.core ?? null;
// 0.5.7 D2 (bots/offer-wire.ts): a case → a proposal → ONE messenger message the owner approves with one press (a module
// joined to the channel core beside the credential store's); lent experts in provisioning; lessons back at a run's end.
const offerWire = attachOffers({ bots, store, manager, experts, projects, bus, scrub: peerScrub(credentials.scrubber, () => channelCore), channel: channels ?? null });
const servicePreviews = new ServicePreviews({ store, services: manager.services, localOrigin: () => applicationOrigin, remote: () => devices?.previewEndpointState() ?? { enabled: false, appOrigin: null } });
const devices: DeviceService | undefined = env.WORKBENCH_CLI_INPUT ? undefined : new DeviceService({ dataDir, manager, bus, localOrigin: () => applicationOrigin, localToken: token, webDir,
  voice, servicePreviews, push: () => push, eventIngress: (req, res) => hub.handleIngress(req, res) });
const push: PushDevices | undefined = devices ? new PushDevices({ dataDir, registry: devices.registry, notifications: manager.notifications, hostId: manager.snapshot().hostId }) : undefined;
const browserOutputs = new BrowserOutputs({ store, browser: manager.sharedBrowser, workspaces: manager.workspaces, documents: manager.documents, attachments: manager.attachments, hostId: env.WORKBENCH_HOST_ID ?? hostname(), session: id => manager.view.sessions.get(id) });
const autostart = new HostAutostart(dataDir);
const updatePolicy = new UpdatePolicy(manager, store, () => manager.schedules.start(Number(env.WORKBENCH_SCHEDULE_TICK_MS) || 30_000));
// "Stop all work" (SIGTERM, /api/host/stop): the channel closes before turns are interrupted.
updatePolicy.beforeInterrupt = async () => { await channels?.close(); };
// 설정 › 정보 › 업데이트 (app-update): check, download and verification here; the install by the detached helper.
// The login unit is restarted with the system's systemctl by absolute path (never a PATH lookup in the helper);
// WORKBENCH_UPDATE_SYSTEMCTL is for the rig's stand-in (scripts/update-rig.ts) and runs as the person anyway.
const systemctl = env.WORKBENCH_UPDATE_SYSTEMCTL || ["/usr/bin/systemctl", "/bin/systemctl"].find(file => existsSync(file)) || null;
const appUpdates = env.WORKBENCH_CLI_INPUT ? undefined : new AppUpdates({ dataDir, installed: installedVersion(),
  install: detectInstall({ hostEntry: fileURLToPath(import.meta.url), platform: process.platform, appBin: env.WORKBENCH_APP_BIN, appImage: env.WORKBENCH_APPIMAGE_SOURCE }),
  systemctl,
  policy: updatePolicy,
  loginUnit: async () => process.platform === "linux" && (await autostart.status()).enabled ? autostart.unitName() : null,
  // The existing drain stop: nothing is running (the drain said so) and no new work is admitted.
  stopForInstall: () => { void updatePolicy.stop("drain").then(() => stop()).catch(error => { console.error("Update stop:", error instanceof Error ? error.message : String(error)); try { updatePolicy.cancel(); } catch { /* stopping */ } }); },
});
const server = createHttpServer(manager, bus, {
  // The window records itself in the data folder (workbench-service --desktop): found there when its program's path cannot tell it (an AppImage).
  memory: new AppMemoryReader({ engines: () => manager.engineSources(), dataDir }),
  enginePrefs,
  updatePolicy,
  appUpdates,
  devices, voice, extensions, hub, channels, desktop, browserOutputs, push, servicePreviews,
  autostart,
  host: { instance: lease.instance, stopping: () => stopping, stop: () => { void stop(); } },
  vault,
  officeImport,
  dropbox,
  officeDrive,
  officeKnowledge,
  officeControl,
  officeMcp,
  ...(env.WORKBENCH_CLI_INPUT ? { officeCliInput: new OfficeCliInput(env.WORKBENCH_CLI_INPUT, dataDir, ieum).prepare } : {}),
  token,
  officeAi,
  officeSkills,
  officeSettingsOrigin: () => officeSettingsOrigin,
  webDir: webDir && existsSync(webDir) ? webDir : null,
  // UI errors stay on this machine, next to the state database.
  // Size-bounded: past 5 MiB the file becomes client.log.1 (one previous file kept; log-rotate.ts).
  onClientLog: (message) => appendLogLine(join(dataDir, "client.log"), `${new Date().toISOString()} ${message}`),
  editors: { grants, origin: () => editorsOrigin },
  browse,
  timeline: (since, until) => buildTimeline(store.turnMarks(since, until), store.revisionMarks(since, until), since, until),
  history: (query) => readHistory(store, { ...query, before: decodeCursor(query.before) }),
  docImages,
  // Calendars subscribed by their iCal address; the address stays in the data folder (0600).
  calendar: new CalendarFeeds({ dataDir }),
  pkm: (req, res, url) => handlePkm(pkm, req, res, url),
  projects: (req, res, url) => handleProject(projects, req, res, url),
  bots: bots.http,
  grants: (req, res, url) => handleGrants(grantBroker, (grantId) => store.grants.sessionsOf(grantId), req, res, url, grantRig),
  experts: (req, res, url) => handleExperts(experts, req, res, url, { missions, missionsRig: env.WORKBENCH_MISSIONS_RIG === "1" }),
  entry: (req, res, url) => handleEntry({ view: () => manager.view, worksDir }, req, res, url),
  // The app's own web bookmarks: one small file beside the state database; a browser's are read only when asked.
  bookmarks: (req, res, url) => handleBookmarks({ store: bookmarks, places: thisPc(), tempDir: tmpdir(), icons: bookmarkIcons }, req, res, url),
});

/** Listen on the port used last time, or on any free one when it is taken; remember the one bound. */
function listen(target: typeof server, fixed: string | undefined, file: string, onBound: (port: number) => void) {
  const port = preferredPort(fixed, file);
  target.once("listening", () => {
    const address = target.address();
    const bound = typeof address === "object" && address ? address.port : 0;
    if (!fixed) {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file, String(bound));
    }
    onBound(bound);
  });
  target.once("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE" || fixed || port === 0) throw error;
    target.listen(0, "127.0.0.1");
  });
  target.listen(port, "127.0.0.1");
}

// The editors first, so a document opened right away finds them.
await officeControl?.start();
await officeMcp?.start();
await officeDrive?.start();
dropbox.start();
await devices?.start();
await extensions.start();
hub.start();
listen(editors, env.WORKBENCH_EDITORS_PORT, editorsPortFile, (editorsPort) => {
  editorsOrigin = `http://127.0.0.1:${editorsPort}`;
  officeExecutors.bind(editorsOrigin);
  officeSettingsServer.listen(0, "127.0.0.1", () => {
    const address = officeSettingsServer.address();
    if (!address || typeof address === "string") throw new Error("Office settings server has no address");
    officeSettingsOrigin = `http://127.0.0.1:${address.port}`;
    listen(server, env.WORKBENCH_PORT, portFile, (boundPort) => {
      applicationOrigin = `http://127.0.0.1:${boundPort}`;
      const connection = { url: applicationOrigin, port: boundPort, token, dataDir, editorsUrl: editorsOrigin };
      lease.ready(connection);
      if (lease.instance.mode === "service") void autostart.refreshEnabled().catch(() => {});
      if (lease.instance.mode === "shell") process.stdout.write(`WORKBENCH_READY ${JSON.stringify({ ...connection, instance: lease.instance })}\n`);
      const providers = shellPath.then(() => manager.engineGate).then(() => manager.initProviders());
      // After the engines are known, so the first conversation a phone makes gets the installed one.
      void providers.catch(() => undefined).then(() => stopping ? undefined : channels?.start())
        .catch((error: unknown) => { console.error("Messenger channel could not start:", error instanceof Error ? error.message : String(error)); })
        // After the channel: a hand-over that became ready before a stop goes on through its chat.
        .then(() => stopping ? undefined : credentials.start()).catch(() => undefined);
      // Desktop installation includes a standalone IeumOffice app and its OS registration.
      // Keep the UI responsive while the official installer runs; failures stay visible there.
      if (env.WORKBENCH_IEUM_BOOTSTRAP === "1") void manager.ieumDesktop.bootstrap().catch(() => {});
      // "예약 작업": sends what is due every half minute (checks use a shorter tick).
      manager.schedules.start(Number(env.WORKBENCH_SCHEDULE_TICK_MS) || 30_000);
      // 0.5.7 B3: provisioning that was running when the gateway stopped goes on (steps found half done are reconciled).
      void bots.provisions.resumeAll().catch(() => undefined);
      // 0.5.7 B5: steps that were in flight are marked 결과 확인 필요 (never sent again); dated waits looked at; the journal catches up.
      void bots.runs.resumeAll().catch(() => undefined);
      // 0.5.7 F1 / F3: mission wakes kept for later go when their time comes (once, also one that was being sent at the
      // stop); watched folders are watched.
      void missions.firePending().catch(() => undefined);
      void folderWatch.sync().catch(() => undefined);
      // The quiet check: one request for the signed manifest at most once a day, while the switch is on.
      appUpdates?.startDailyCheck();
      maintenance.start();
    });
  });
});

/**
 * The state database's idle upkeep (store-maintenance.ts): only while nothing is at work — no conversation turn,
 * no task, no unsaved document or office execution (the update policy's blockers, without live terminals, which
 * write nothing during it), no update being prepared or installed, not stopping.
 */
const maintenance = new StoreMaintenance({
  store,
  terminals: manager.terminals,
  quiet: () => {
    if (stopping) return "stopping";
    const update = updatePolicy.status();
    if (update.state !== "running") return `update ${update.state}`;
    const blocker = update.blockers.find((entry) => entry.kind !== "terminal");
    if (blocker) return `${blocker.kind} ${blocker.id}`;
    const turn = [...manager.view.sessions.values()].find((session) => !["idle", "error"].includes(session.status));
    return turn ? `session ${turn.id}` : null;
  },
  // The service's own stdout and stderr (daemon/lifecycle.ts opened it before this process started).
  logs: () => Number(lease.instance.mode === "service" && trimOpenLog(join(dataDir, "service.log"))),
  onError: (error) => console.error("Store maintenance:", error instanceof Error ? error.message : String(error)),
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  maintenance.stop();
  appUpdates?.close();
  if (updatePolicy.status().state !== "stopping") await updatePolicy.stop("interrupt");
  dropbox.close();
  servicePreviews.close();
  push?.close();
  devices?.close();
  await hub.close();
  folderWatch.close();
  missions.close();
  // Not waiting for the channel's start (engines, answers owed from before): close cancels it.
  await channels?.close();
  voice.close();
  await extensions.close();
  await pdfLoader(dataDir).close();
  officeImport?.close();
  officeDrive?.close();
  officeControl?.close();
  await officeMcp?.close();
  server.close();
  officeExecutors.close();
  officeAi.close();
  officeKnowledge.close();
  editors.close();
  officeSettingsServer.close();
  desktopTool.close();
  credentialTool.close();
  remoteTool.close();
  peerTool.close();
  bots.tool.close();
  bots.provisions.close();
  bots.runs.close();
  bots.team.close();
  caseWire.close();
  offerWire.close();
  credentials.close();
  desktop.close();
  find.close();
  pkm.close();
  await manager.shutdown().catch(() => undefined);
  desktopNotifications?.close();
  await officeAi.shutdownProviders();
  store.close();
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
// When the desktop shell or the launcher (the app's binary, which holds this stdin) dies, stdin
// closes; do not outlive it.
if (env.WORKBENCH_EXIT_ON_STDIN_CLOSE === "1") {
  process.stdin.on("end", stop);
  process.stdin.resume();
}
