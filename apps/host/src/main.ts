import { memberAccess } from "@workbench/contracts";
import { inspectRoleSkills } from "./bots/readiness.ts";
import { phoneBots } from "./devices/phone-bots.ts";
import { pcSideDeviceCheck } from "./devices/phone-pc.ts";
import { migrateAccessDefault } from "./access-default.ts";
import { UpdatePolicy } from "./update-policy.ts";
import { AppMemoryReader } from "./app-memory.ts";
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
import { personalStdio } from "./personal-tools.ts";
import { engineEnv } from "./engine-env.ts";
import { Connections } from "./connections.ts";
import { handleConnections } from "./connections-http.ts";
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
import { DrawTool } from "./draw-tool.ts";
import { resultFileHooks } from "./doc-shelf.ts";
import { gatewayBots } from "./bots/gateway.ts";
import { GrantBroker } from "./bots/grant-broker.ts";
import { handleGrants, type GrantRig } from "./bots/grant-http.ts";
import { deniedPath, homeDenyRoots, inside, type FixedDeny } from "./bots/policy-rules.ts";
import { MissionService } from "./bots/missions.ts";
import { clampUsage, hubWaitKeys, usageFull, usageLine, usageUntil } from "./bots/limit-rules.ts";
import { FolderWatcher } from "./bots/watch-service.ts";
import { attachCases } from "./bots/case-wire.ts";
import { attachOffers } from "./bots/offer-wire.ts";
import { attachMobile } from "./channels/cardmsg-wire.ts";
import { screenLinkWhen } from "./channels/service.ts";
import { attachTalk } from "./bots/talk-wire.ts";
import { attachSheets } from "./bots/sheet-wire.ts";
import { attachAsk } from "./bots/ask-wire.ts";
import { attachHandon } from "./bots/bundle-wire.ts";
import { attachTable } from "./bots/table-wire.ts";
import { ToolsMessenger } from "./bots/tools-messenger.ts";
import { AmendMessenger } from "./bots/amend-messenger.ts";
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
const statePath = join(dataDir, "state.sqlite");
const newProfile = !existsSync(statePath);
const store = new Store(statePath);
if (newProfile && !store.getMeta("ui.prefs")) store.setMeta("ui.prefs", JSON.stringify({ foldingSidebar: true }));
// 0.6.4: 전체 접근 is the default access; a profile from before is moved once (access-default.ts).
try {
  const moved = migrateAccessDefault(JSON.parse(store.getMeta("ui.prefs") ?? "{}") as Record<string, unknown>, { firstRun: newProfile });
  if (moved.changed) store.setMeta("ui.prefs", JSON.stringify(moved.prefs));
} catch { /* an unreadable prefs row stays as it is; the screen writes a fresh one */ }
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
const desktop = new DesktopService(dataDir, store, { session: id => manager.view.sessions.get(id), item: (id, item) => manager.sink.upsertItem(id, item), image: (data, name, mime) => { const attachment = manager.attachments.save(data, name, mime); return { attachment, path: manager.attachments.path(attachment.id) }; },
  // 0.6.2 E2: the window-picker card — one per request; a pick on it continues the conversation as the person's request.
  turn: id => manager.grantView(id)?.requestId ?? null,
  findItem: (id, itemId) => manager.items(id).items.find(item => item.id === itemId),
  resume: (id, text) => void manager.send(id, `desktop-${randomBytes(8).toString("hex")}`, text, [], null, null, "auto", { activate: false }).catch((error: unknown) => {
    manager.sink.upsertItem(id, { kind: "notice", id: `desktop-resume:${randomBytes(6).toString("hex")}`, level: "error", text: `앱 창은 연결했지만 이어서 하라는 요청을 보내지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, at: Date.now() });
  }) });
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
// 0.6.3 D: team steps' outputs (results go to 문서, hand-over files to AI 작업 산출물).
manager.teamOutputs = (workId) => bots.runs.runs(workId).flatMap((run) => run.steps.flatMap((step) => step.outputs));
// "그림을 말로" (0.6.2 B3, draw-tool.ts): workbench-draw for Claude and Gemini conversations (the work's Codex drawing session
// draws; the card shows where it was asked) and one line for Codex conversations, while Codex can draw.
const drawTool = new DrawTool({ dataDir, sessions: () => manager.view.sessions, bus, images: manager.images, codex: () => manager.engineStatus("codex"), engines: () => manager.drawEngines(),
  hide: (id, name, value) => (value ? credentials.scrubber.set(id, name, [value]) : credentials.scrubber.remove(id)) });
const engineHooks = resultFileHooks(drawTool.hooks(bots.team.hooks(bots.tool.hooks(peerTool.hooks(remoteTool.hooks(credentialTool.hooks(desktopTool.hooks(withFindTool(browse.engineHooks(), find.engineHooks())))))))));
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
  projectPreview: id => browse.hasProjectPreview(id),
  // The MCP servers the gateway hands a conversation (only Gemini takes Workbench's tools as MCP servers; Claude and Codex
  // run them as commands): a server is Workbench's by this registration, never by its name (fourth look F3).
  // 0.5.8 53b: an outside effect an engine under a grant tries itself is never run; its line points to the draft.
  outward: (sessionId) => bots.outward.lineFor(sessionId),
  localMember: (sessionId, teamId) => {
    const member = manager.view.sessions.get(sessionId)?.teamMember;
    if (member?.teamId !== teamId) return false;
    const team = store.bots.provisions.team(teamId);
    return Boolean(team?.localAccess && (team.state === "active" || team.state === "forming")
      && team.members.some((entry) => entry.id === member.memberId && entry.sessionId === sessionId && entry.state === "active" && memberAccess(entry) === "inherit"));
  },
  memberScope: (sessionId, teamId) => {
    const member = manager.view.sessions.get(sessionId)?.teamMember;
    if (member?.teamId !== teamId) return null;
    const entry = store.bots.provisions.team(teamId)?.members.find(row => row.id === member.memberId && row.sessionId === sessionId);
    return entry && memberAccess(entry) === "plan" ? entry.startSettings ?? null : null;
  },
  // 53b (review F2): a member's conversation gets the draft rule whatever its grant (revoked, expired, none).
  member: (sessionId) => Boolean(manager.view.sessions.get(sessionId)?.teamMember),
  gatewayServers: (sessionId) => {
    const session = manager.view.sessions.get(sessionId);
    return session?.provider === "gemini" ? [peerTool.mcpServer(session), ...bots.tool.mcpServers(session), ...bots.team.mcpServers(session), ...drawTool.mcpServers(session)].map((server) => server.name) : [];
  },
});
bots.provisions.hooks.inspectMembers = async (team, approvedRoles, memberId) => {
  const members = team.members.filter(member => member.state === "active" && !member.left && (!memberId || member.id === memberId));
  const byFolder = new Map<string, typeof approvedRoles>();
  for (const member of members) {
    const role = approvedRoles.find(entry => entry.name === member.name);
    const cwd = member.sessionId ? manager.grantView(member.sessionId)?.cwd : null;
    if (!role || !cwd) continue;
    const group = byFolder.get(cwd) ?? [];
    group.push({ ...role, provider: member.provider });
    byFolder.set(cwd, group);
  }
  const checked = (await Promise.all([...byFolder].map(([cwd, roles]) => inspectRoleSkills(roles, bots.facts(cwd))))).flat();
  return Promise.all(members.map(async member => {
    const session = member.sessionId ? manager.view.sessions.get(member.sessionId) : null;
    const bound = session?.teamMember?.teamId === team.id && session.teamMember.memberId === member.id && session.workId === team.workId ? session : null;
    const provider = manager.engineStatus(member.provider);
    const role = checked.find(entry => entry.name === member.name);
    return { memberId: member.id, reads: role?.reads ?? "",
      engine: !provider?.installed ? "missing" as const : provider.loggedIn === null ? "login_unknown" as const : provider.loggedIn ? "ready" as const : "needs_login" as const,
      teamRefusal: manager.refusal({ provider: member.provider }, { kind: "team", runId: "readiness", stepId: "readiness" }),
      grant: bound ? grantBroker.memberGrantMode(bound.id, team.id) : "unbound" as const,
      browser: bound ? manager.sharedBrowser.memberBrowser(bound.id) : "off" as const,
      skills: role?.skills ?? [],
      mcp: bound ? await manager.memberMcp(bound) : null,
    };
  }));
};
manager.grantGate = (sessionId) => grantBroker.governed(sessionId);
manager.previewReader = id => grantBroker.previewReader(id);
manager.observeSharedCommand = (id, args, cwd) => grantBroker.observeSharedCommand(id, args, cwd);
manager.takeBrowserApproval = (id, args, cwd) => grantBroker.browserApproval(id, args, cwd);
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
// 0.5.8 55a: an approved amended plan's grant is a new revision of the team's grant (in the same transaction as the run);
// a member it adds is bound to the grant; Z6 reads an expert's role note and the installed build.
bots.amend.set({
  grants: {
    get: (grantId) => grantBroker.get(grantId),
    revise: (grantId, draft, hash) => { grantBroker.widen(grantId, draft, hash); },
    bind: (sessionId, grantId) => { grantBroker.bindSession(sessionId, grantId); },
  },
  roleNote: (expertId) => { try { return experts.role(expertId).text; } catch { return null; } },
  build: () => installedVersion(),
});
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
bots.runs.hooks.requestHold = (sessionId, requestId) => store.grants.hold(sessionId, requestId);
bots.runs.hooks.permissionRetryRecorder = id => grantBroker.permissionRetryRecorder(id);
bots.runs.hooks.canRetryHold = (id) => grantBroker.canRetryHold(id);
bots.runs.hooks.clearHold = (holdId) => {
  const at = holdId.indexOf("|");
  if (at >= 0) grantBroker.clearHold(holdId.slice(0, at), holdId.slice(at + 1) || null);
};
bots.runs.hooks.answerHold = (holdId, choice) => {
  const at = holdId.indexOf("|");
  const answered = grantBroker.answerHold(holdId.slice(0, at), holdId.slice(at + 1) || null, choice);
  if (choice === "add" && answered.added.length === 0) throw new HttpError(409, "hold_not_addable", answered.notAdded[0]?.why ?? "이 요청을 허락 범위에 추가할 수 없습니다.");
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

// The person's own MCP servers, connectors and hooks per engine (0.6.2 C, engine-prefs.ts): off until the person says
// yes (the one-time question, 설정 › 연결 or 설정 › AI 엔진); personal-tools.ts turns the choice into engine options.
const enginePrefs = manager.enginePrefs;
const claudeIdleMs = env.WORKBENCH_CLAUDE_IDLE_MS ? Number(env.WORKBENCH_CLAUDE_IDLE_MS) : undefined;
// An idle engine of a conversation that is not on screen is closed after this (A11; default 2.5 min).
const offScreenIdleMs = env.WORKBENCH_ENGINE_OFFSCREEN_IDLE_MS ? Number(env.WORKBENCH_ENGINE_OFFSCREEN_IDLE_MS) : undefined;
manager.registerAdapter(
  new ClaudeAdapter(manager.sink, { idleMs: claudeIdleMs, offScreenIdleMs, personalTools: () => enginePrefs.personalFor("claude"), mcpConfigDir: join(dataDir, "engine-mcp"), modelCacheFile: join(dataDir, "claude-models.json"), attachmentsDir: attachmentsDir(dataDir), browser: engineHooks, launch: pkm.claudeLaunch, policy: grantBroker.hook }),
);
manager.registerAdapter(
  new CodexAdapter(manager.sink, {
    // Normally each session's access decides; these fix it for every session (tests).
    approvalPolicy: env.WORKBENCH_CODEX_APPROVAL,
    sandbox: env.WORKBENCH_CODEX_SANDBOX,
    idleMs: env.WORKBENCH_CODEX_IDLE_MS ? Number(env.WORKBENCH_CODEX_IDLE_MS) : undefined,
    offScreenIdleMs,
    personalTools: () => enginePrefs.personalFor("codex"),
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
    // (0.6.2 B3) workbench-draw too, while Codex can draw (draw_picture describes itself: agy's instructions stay two lines).
    mcpServers: (session) => [peerTool.mcpServer(session), ...bots.tool.mcpServers(session), ...bots.team.mcpServers(session), ...drawTool.mcpServers(session)],
    launch: pkm.codexLaunch,
    protectedRoots: () => pkm.protectedRoots(),
    vaultWrite: () => pkm.vaultWrite(),
    sessionRoots: (sessionId) => experts.sessionRoots(manager.view.sessions.get(sessionId)),
    policy: grantBroker.hook,
    // 0.6.2 C: the person's own stdio servers (Claude's user config, Codex's config) when they chose them for Gemini.
    // `${VAR}` in them is expanded from the engines' environment (billing keys blanked), as the engines themselves see it.
    personalTools: () => enginePrefs.personalFor("gemini"),
    personalStdio: () => personalStdio(manager.engineAdapter("codex")?.cli?.() ?? null, engineEnv()),
    browser: engineHooks,
    idleMs: env.WORKBENCH_GEMINI_IDLE_MS ? Number(env.WORKBENCH_GEMINI_IDLE_MS) : undefined,
    offScreenIdleMs,
    modelCacheFile: join(dataDir, "gemini-models.json"),
  }),
);

// 0.6.2 D·F: 설정 › 연결, the key button and the first-run question (connections.ts): the person's own servers, their live
// state and the connect keys. Nothing here loads a server into a conversation: personal-tools.ts does, from the choice.
const connections = new Connections({
  dataDir, prefs: enginePrefs, publish: (event) => { bus.publish(event); },
  claude: () => manager.engineAdapter("claude") as ClaudeAdapter | undefined,
  codex: () => manager.engineAdapter("codex") as CodexAdapter | undefined,
  gemini: () => manager.engineAdapter("gemini") as GeminiAdapter | undefined,
  terminal: (launch) => manager.setupTerminal(launch),
  changed: (provider) => { manager.personalToolsChanged(provider); },
});
connections.attach();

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
  const reason = guardDecision("Write", { file_path: path }, workspace.cwd, pkm.protectedRoots(), pkm.vaultWrite());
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
// 0.5.8 53b (review F1): a draft's attachments pass the chat's secret scan (the stored values) and never come from a place
// the fixed deny list keeps engines out of (read or write).
bots.outward.stored = () => channels?.log.stored() ?? [];
bots.outward.denied = (real, project) => { const fixed = fixedDeny(); const hit = deniedPath(real, "read", fixed, project) ?? deniedPath(real, "write", fixed, project); return hit?.reason ?? null; };
channelCore = channels?.core ?? null;
// 0.5.7 D2 (bots/offer-wire.ts): a case → a proposal → ONE messenger message the owner approves with one press (a module
// joined to the channel core beside the credential store's); lent experts in provisioning; lessons back at a run's end.
const offerWire = attachOffers({ bots, store, manager, experts, projects, bus, scrub: peerScrub(credentials.scrubber, () => channelCore), channel: channels ?? null });
// 0.5.8 51a (bots/card-service.ts): the person's cards read the cases, the experts' memory candidates and the grants'
// record; a held turn's every request comes from the broker. Each choice goes through the same call its 0.5.7 route uses.
bots.cards.heldRequests = (holdId) => {
  const at = holdId.indexOf("|");
  const requestId = holdId.slice(at + 1) || null;
  return grantBroker.held(holdId.slice(0, at)).find((hold) => (hold.requestId ?? null) === requestId)?.requests ?? null;
};
bots.cards.cases = {
  open: () => caseWire.cases.open(),
  expertName: (id) => store.experts.get(id)?.expert.name ?? null,
  snooze: (caseId, until) => { caseWire.cases.snooze(caseId, until); },
  dismiss: (caseId) => { caseWire.cases.close(caseId, "dismissed"); },
  ...(bots.offers ? { propose: async (caseId: string) => { const made = await bots.offers!.propose(caseId, { into: "new" }, { kind: "person" }); return made.problem ?? "크리에이터가 작전지도를 씁니다."; } } : {}),
};
bots.cards.memory = {
  waiting: () => store.experts.list().filter(({ expert }) => expert.state !== "retired").map(({ expert }) => ({ expertId: expert.id, name: expert.name, candidates: store.experts.candidates(expert.id) })),
  takeAll: (expertId) => { experts.takeAll(expertId); },
  drop: (expertId, candidateId) => { experts.drop(expertId, candidateId); },
};
bots.cards.rigPlaces = env.WORKBENCH_CARDS_RIG === "1";
bots.cards.grants = {
  list: () => grantBroker.list(),
  revisions: (grantId) => grantBroker.revisionRows(grantId),
  auditSince: (grantId, since) => grantBroker.auditSince(grantId, since),
  additionFor: (grantId, sessionId, request) => grantBroker.additionFor(grantId, sessionId, request),
  addFromRecord: (grantId, sessionId, request, place) => grantBroker.addFromRecord(grantId, sessionId, request, place),
  withdrawLine: (grantId, field, entry, place) => grantBroker.withdrawLine(grantId, field, entry, place),
};
// 0.5.8 52a (bots/talk-wire.ts): 이야깃거리 and 커피챗 — topics an expert offers, invitations by the person's frequency, the
// attention number for everything said first on a messenger (also the offers'), the talk's instructions and 줄거리, 내 말
// 남기기, 해 보자, and 해 본 뒤 at a run's end; its messenger module is joined beside the proposals'.
const talkWire = attachTalk({ bots, store, manager, experts, grants: grantBroker, bus, scrub: peerScrub(credentials.scrubber, () => channelCore), dataDir, offers: offerWire.offers,
  channel: channels && channelCore ? { keepsAll: true, addExtension: (extension) => channels.addExtension(extension), setPointer: (bindingId, sessionId) => { channelCore!.setPointer(bindingId, sessionId); } } : null,
  vaultRoot: () => pkm.vault.root ?? null });
// 0.5.8 54b (bots/ask-wire.ts): 이 일에 대해 묻기 — a read-only conversation about a run, a case or an expert, its record
// given framed by rule, named places turned into links; and 되살리기 — old notes of the vault as topics by rule, read
// only, through the talk's invitation rules. Its messenger module is added BEFORE the mobile one (it sees 「왜 …?」 first).
const askWire = attachAsk({ bots, store, manager, experts, grants: grantBroker, bus, scrub: peerScrub(credentials.scrubber, () => channelCore), dataDir,
  talk: talkWire.talk, cases: caseWire.cases,
  vault: { root: () => pkm.vault.root ?? null, hidden: (path, folder) => pkm.vault.isHidden(path) || (folder && pkm.vault.isHidden(`${path}/_.md`)) },
  channel: channels && channelCore ? { addExtension: (extension) => channels.addExtension(extension), mobileStore: channels.mobile.store, level: (kind) => channels.commandLevel(kind) } : null });
if (talkWire.messenger) talkWire.messenger.neverRevived = (topicId) => askWire.revive.never(topicId);
// 0.5.8 55b (bots/bundle-wire.ts): 건네기 (one file out, one file in — the plan arrives as a proposal the receiver approves),
// 쓰는 사람의 보기 (a view, not access control; the request line runs the approved plan) and 막힌 자리 (E3, by rule).
const handonWire = attachHandon({ bots, store, manager, experts, talk: talkWire.talk, bus, scrub: peerScrub(credentials.scrubber, () => channelCore), dataDir,
  // Review L2: a chosen save place is refused where the fixed deny list refuses a write, and in the installed app's folder.
  refuseSave: (real) => deniedPath(real, "write", fixedDeny(), null)?.reason ?? (webDir && inside(resolve(webDir, ".."), real) ? "Workbench 앱 폴더" : null) });
// 0.5.8 55c (bots/sheet-wire.ts): 넘겨주는 글 · 보여 줄 한 장 · 주간 돌아보기 — pages made by rule from the records (no
// model), saved as documents of the project; the weekly page (off by default) under the attention number. Its messenger
// module is added BEFORE the mobile one (it sees 「넘겨주는 글」 in a run's 줄기 first).
const sheetWire = attachSheets({ bots, store, manager, bus, scrub: peerScrub(credentials.scrubber, () => channelCore), dataDir, attention: talkWire.attention,
  vaultRoot: () => pkm.vault.root ?? null, rig: env.WORKBENCH_SHEETS_RIG === "1",
  channel: channels && channelCore ? { addExtension: (extension) => channels.addExtension(extension), mobileStore: channels.mobile.store, level: (kind) => channels.commandLevel(kind) } : null });
// 0.5.8 55a (bots/amend-messenger.ts): 「남은 계획 고치기: …」 in a run's 줄기 — joined before the mobile module, as the ask unit's.
if (channels && channelCore) channels.addExtension(new ToolsMessenger(bots.amend, store.bots, channels.mobile.store, (kind) => channels.commandLevel(kind)));
if (channels && channelCore) channels.addExtension(new AmendMessenger({ amend: bots.amend, bots: store.bots, store: channels.mobile.store, runs: () => bots.runs.runs(null), level: (kind) => channels.commandLevel(kind), sessions: () => manager.view.sessions }));
// 0.5.8 51c (channels/cardmsg.ts): the person's cards in Telegram and Slack — the same list, decided through the same
// function with the messenger as the place; topics / threads / channels per project, the 지금 판, 멈춰 / 이어.
const mobile = attachMobile({
  channel: channels ?? null, cards: bots.cards, bus, runs: () => bots.runs.runs(null), works: () => manager.view.works, dataDir,
  expertDesk: (expertId) => store.experts.get(expertId)?.expert.deskSessionId ?? null,
  // An expert's desk, or a talk (52a 커피챗) with that expert: its answers come back in the expert's topic.
  expertOfSession: (sessionId) => {
    const id = manager.view.sessions.get(sessionId)?.expert?.expertId;
    if (id && store.experts.get(id)?.expert.deskSessionId === sessionId) return id;
    return talkWire.talk.talkOfSession(sessionId)?.expertId ?? null;
  },
  expertName: (expertId) => store.experts.get(expertId)?.expert.name ?? null,
  // The stop word in an expert's topic stops that conversation's turn (security round, finding 1).
  interrupt: async (sessionId) => { const session = manager.view.sessions.get(sessionId); if (!session || session.status === "idle" || session.status === "error") return false; await manager.interrupt(sessionId); return true; },
  // Rule 14: what the system says first on a messenger is counted by 52a's attention number (waiting cards never are).
  snooze: { until: id => manager.notifications.snoozedUntil(id), tomorrow: id => manager.notifications.snoozeTomorrow(id) },
  saidFirst: talkWire.attention,
  log: channels?.log,
  // One message per plan (STEP 2c): a plan the 0.5.7 offers module puts in the messenger (case-born, or 그대로 진행 at the
  // PC) is that module's message; the card module sends every other plan as a card.
  offered: (proposalId) => Boolean(bots.offers?.ownsPlan(proposalId)),
  // 0.5.8 53a (M4): 「내가」, 「이렇게 고쳐서 넘겨」, 「다시: …」 go through the same run functions as the PC.
  hands: bots.runs,
  // 0.5.8 55b (HC-25): a line in a project's place is a request to its approved team (the PC's 「무엇을 맡길까요」).
  teams: () => bots.provisions.teams().filter(team => team.state === "active").flatMap(team => {
    const work = manager.view.works.get(team.workId);
    const members = team.members.filter(member => member.state === "active").map(member => member.name);
    return work && !work.archivedAt ? [{ workId: work.id, title: work.title, teamId: team.id, members }] : [];
  }),
  questions: {
    current: (id) => {
      const current = store.bots.current(id)?.revision;
      return current ? { hash: current.hash, questions: current.openQuestions.filter((question) => !question.answer).map((question) => ({ id: question.id, text: question.text })) } : null;
    },
    answer: (id, questionId, text, hash, place) => { bots.service.answer(id, { questionId, answer: text, hash }, place); },
  },
  request: (workId, line, place) => handonWire.views.requestTeam(workId, line, place),
  // 0.5.8 54c: 「화면에서 열기」 on each card when a paired phone's page address is known (`devices` is made below).
  // Review F8: only when the person turned the line on (설정 › 메신저); otherwise no address leaves.
  screenUrl: screenLinkWhen(() => Boolean(channels?.screenLink()), () => devices?.screenUrl() ?? null),
});
// 52a's invitations go to the expert's topic / thread (STEP 2b).
if (mobile && talkWire.messenger) talkWire.messenger.place = (bindingId, expertId) => mobile.placeTarget(bindingId, { kind: "expert", expertId });
const phoneRecords = phoneBots({ runs: () => bots.runs.runs(null), proposal: (id) => { const record = store.bots.record(id); return record ? { workId: record.workId ?? null } : null; }, grant: (id) => grantBroker.get(id), draft: (id) => store.outward.latest(id), shorten: (id) => store.amend.offer(id) });
// 0.5.8 54a (bots/table-wire.ts): 원탁 — two or three experts in their own read-only conversations, the person chairs,
// the gateway carries the words between the seats of one room and counts the turns between experts; its messenger
// module puts a room in one Telegram topic / Slack thread.
const tableWire = attachTable({ bots, store, manager, experts, grants: grantBroker, bus, scrub: peerScrub(credentials.scrubber, () => channelCore), talk: talkWire.talk,
  channel: channels ? { addExtension: (extension) => channels.addExtension(extension), level: (kind) => channels.commandLevel(kind) } : null });
const devicePcCheck = pcSideDeviceCheck({ manager, bots: () => phoneRecords, devices: () => devices?.registry });
const servicePreviews = new ServicePreviews({ store, services: manager.services, localOrigin: () => applicationOrigin, remote: () => devices?.previewEndpointState() ?? { enabled: false, appOrigin: null } });
const devices: DeviceService | undefined = env.WORKBENCH_CLI_INPUT ? undefined : new DeviceService({ dataDir, manager, bus, localOrigin: () => applicationOrigin, localToken: token, webDir,
  voice, servicePreviews, push: () => push, eventIngress: (req, res) => hub.handleIngress(req, res),
  // 0.5.8 54c: the phone screen's teams, cards and hands — whose project a run, a proposal or a card is (gateway records).
  bots: () => phoneRecords });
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
  // 0.5.8 54c (review F6): a device's request (marked by the device gateway) is admitted AGAIN here before every handler of
  // these families (ask, talk and table routes included): the same route list and the device's own projects (devices/phone-pc.ts).
  bots: async (req, res, url) => { devicePcCheck(req, url); return (await handonWire.http(req, res, url)) || (await askWire.http(req, res, url)) || (await sheetWire.http(req, res, url)) || bots.http(req, res, url); },
  grants: (req, res, url) => (devicePcCheck(req, url), handleGrants(grantBroker, (grantId) => store.grants.sessionsOf(grantId), req, res, url, grantRig)),
  experts: async (req, res, url) => { devicePcCheck(req, url); return (await askWire.expertsHttp(req, res, url)) || (await talkWire.http(req, res, url)) || (await tableWire.http(req, res, url)) || handleExperts(experts, req, res, url, { missions, missionsRig: env.WORKBENCH_MISSIONS_RIG === "1" }); },
  entry: (req, res, url) => handleEntry({ view: () => manager.view, worksDir }, req, res, url),
  // The app's own web bookmarks: one small file beside the state database; a browser's are read only when asked.
  bookmarks: (req, res, url) => handleBookmarks({ store: bookmarks, places: thisPc(), tempDir: tmpdir(), icons: bookmarkIcons }, req, res, url),
  connections: (req, res, url) => handleConnections(connections, req, res, url),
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
      // 0.5.8 55a: an amended plan approved but not yet applied when the gateway stopped is applied now (one transition).
      void bots.amend.resumeAll().catch(() => undefined);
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
  sheetWire.close();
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
  drawTool.close();
  talkWire.close();
  askWire.close();
  tableWire.close();
  bots.tool.close();
  bots.provisions.close();
  bots.runs.close();
  bots.cards.close();
  bots.amend.close();
  bots.team.close();
  caseWire.close();
  offerWire.close();
  mobile?.close();
  credentials.close();
  desktop.close();
  find.close();
  pkm.close();
  connections.close();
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
