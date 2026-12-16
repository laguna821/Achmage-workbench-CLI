import { withParticle, shelfPlace, type DocSortScope
} from "@workbench/contracts";
import { recentFramesFor, warmTabsFor } from "./editor-pool.ts";
import { DesktopTargetPicker } from "./components/DesktopTargetPicker.tsx";
import { DesktopPickContext } from "./components/DesktopPickCard.tsx";
import { createShownReporter, SHOWN_CLIENT } from "./engine-shown.ts";
import { teamApi } from "./team/team-api.ts";
import { PLAN_MIN, PlanPanel } from "./team/PlanPanel.tsx";
import { takeCardLink } from "./phone/card-link.ts";
import { ExpertPage } from "./experts/ExpertPage.tsx";
import { ExpertViews } from "./handon/Views.tsx";
import { OffersSwitch } from "./experts/OffersSwitch.tsx";
import { SaidFirstSetting } from "./talk/SaidFirst.tsx";
import { WeeklySetting } from "./sheets/Sheets.tsx";
import { expertsApi } from "./experts/experts-api.ts";
import { forgetUnread, keepUnread } from "./kept-unread.ts";
import { MobilePushSettings } from "./components/MobilePushSettings.tsx";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { GLOBAL_LAYOUT, PROVIDER_LABEL, isLegacyFormat, isUnseen, type AccessMode, type Artifact, type Attachment, type CreateTarget, type DocRef, type DocumentRemovalPlan, type ProjectPick, type Proposal, type Provider, type Session, type SessionStatus, type UiPrefs, type Work, type Workspace } from "@workbench/contracts";
import { Api, ApiRequestError, readToken } from "./api.ts";
import { saveBlobAs } from "./mobile-platform.ts";
import { VoiceEnvironment } from "./voice/context.ts";
import { ExtensionLibrary } from "./components/ExtensionLibrary.tsx";
import { EventHub } from "./components/EventHub.tsx";
import { PhoneMessenger } from "./components/PhoneMessenger.tsx";
import { VaultPanel } from "./components/VaultPanel.tsx";
import { AttentionInbox, CompletionNotifications, EngineDrawings, ShownPanels, ShownPanelsContext, completionSurface, sessionsOnScreen, visibleSessionIds, watchAttentionPresence } from "./completion-notifications.ts";
import { SharedBrowser, isPagePress, type BrowserNativeCommand } from "./browser-state.ts";
import { BrowserView, NewBrowserDialog, openBrowserTab, type BrowserTarget } from "./components/BrowserView.tsx";
import type { AttentionPayload, SequencedEvent } from "@workbench/contracts";
import { useOfficeControl } from "./office-control.ts";
import { configureDesign } from "./design.ts";
import { initialState, isBusy, reducer, sessionsOf } from "./state.ts";
import { enterWhileBusyOf, queuedSendNotice, sendNotice } from "./cut-in.ts";
import { createEventPump } from "./live-events.ts";
import { becomesActive, lookingChangesState, opensBeside, restoreRefusal, restoredAgentPlan, sessionEntries, sessionRoute } from "./session-route.ts";
import { applyDrawnPreset, applyPanePreset, type PanePreset } from "./layout-presets.ts";
import { WorkspaceLayoutTools, PaneStart, WorkLinkDialog } from "./components/WorkspaceLayoutTools.tsx";
import { newRequestId, titleFrom, statusText } from "./format.ts";
import { folderChoices, readOpenState, sessionHidden, workSessions, type Move, type Row, type SortMode } from "./tree.ts";
import { AboutSection, AdvancedSection, DevicesSection, DocumentsSection, EditorAiRow, EnginesSection, GeneralSection } from "./components/Connections.tsx";
import { FeatureDialog } from "./components/FeatureDialog.tsx";
import type { GeminiActions } from "./components/GeminiSetup.tsx";
import { engineChoices } from "./engines.ts";
import { AppUpdateRows, updateMarked, useAppUpdate } from "./components/AppUpdate.tsx";
import { SettingsSheet, SETTINGS_SECTIONS, readSettingsSection, type SettingsSection } from "./components/SettingsSheet.tsx";
import { OnboardingModelCache } from "./components/onboarding/ModelCache.tsx";
import type { BrowserActions } from "./components/BrowserPill.tsx";
import { TopTitle } from "./components/TopTitle.tsx";
import { Icon } from "./components/Icon.tsx";
import { attentionPlace } from "./attention-place.ts";
import { WindowKeys, readWindowKeysPref, useWindowShell, windowKeysNote, windowKeysShown } from "./components/WindowKeys.tsx";
import { TopNotice } from "./components/TopNotice.tsx";
import { EMPTY_NOTICES, asSlot, failure, noticeReducer, type Notify } from "./top-notice.ts";
import { APP_NOTICE_TITLE, noticeSaid, noticesToSay, readNoticesSaid, writeNoticesSaid, type AppNotice, type AppNoticeId } from "./app-notices.ts";
import { ACCESS_DEFAULT_NOTICE, showsAccessNotice } from "./access-default.ts";
import { Wordmark, BrandSymbol, useBrandGreeting } from "./components/BrandMark.tsx";
import { Popover } from "./components/Popover.tsx";
import { Sidebar, type SidebarActions, type SidebarPending } from "./components/Sidebar.tsx";
import { usePrefsSaver } from "./prefs-save.ts";
import type { WebRowActions } from "./components/nav/WebRows.tsx";
import { Rail, type RailPlace } from "./components/nav/Rail.tsx";
import { useFoldingSidebar, useNavBodyWidth } from "./components/nav/folding.ts";
import { TopSearch } from "./components/nav/TopSearch.tsx";
import { REMOTE_RAIL_OMIT, FILE_OUTSIDE_PROJECTS, OUTSIDE_PHONE_PROJECTS, folderOf, localPathOf, phoneUploads } from "./remote-links.ts";
import { compactInput, usePhoneWidth } from "./mobile-layout.ts";
import { markNewDocument } from "./doc-new.ts";
import { DoneSounds, SoundLimiter, doneSoundPrefs, soundPlayer } from "./done-sound.ts";
import { DoneSoundSettings } from "./components/DoneSoundSettings.tsx";
import { SIDE_WIDTH, readNavigator, type RailDest } from "./components/nav/model.ts";
import { STARTS_AT_NOW, litPlace, placePrefix, useListFollows, useNavPlace } from "./components/nav/place.ts";
import { renameFirst } from "./components/nav/menu-order.ts";
import { DocSortDialog } from "./components/DocSortDialog.tsx";
import { docsSplit } from "./shelf.ts";
import { homeMenu } from "./messenger-home.ts";
import { RightSidebar, sideNoteOf, useRightSidebar } from "./components/right/RightSidebar.tsx";
import { requestNavigatorFocus } from "./components/nav/focus.ts";
import { FromMenu } from "./components/nav/dialogs.tsx";
import type { DocModes } from "./components/note/ConversationHead.tsx";
import { addShortcuts, readShortcuts, sameShortcut } from "./components/nav/model.ts";
import { RenameDialog } from "./components/RenameDialog.tsx";
import { DocRenameDialog } from "./components/docs/DocRenameDialog.tsx";
import { HangulImportDialog, type ImportTarget } from "./components/docs/HangulImportDialog.tsx";
import { HangulExportDialog } from "./components/docs/HangulExportDialog.tsx";
import { openConverted } from "./components/docs/LegacyConvert.tsx";
import type { ImportedFile } from "./api.ts";

/** Documents "Markdown 문서로 변환" reads (hangul-convert.ts; .xls is not a listed format). */
const CONVERTIBLE = new Set(["hwp", "hwpx", "docx", "pdf", "xlsx"]);
const IMPORTABLE = /\.(hwp|hwpx|docx|pdf|xlsx|xls)$/i;
import { EDITOR_MIN_WIDTH, documentAttentionSession, type AgentReveal } from "./components/docs/document-modes.ts";
import { ContextMenu, type MenuEntry, type MenuRequest } from "./components/ContextMenu.tsx";
import { createActions, creationWorkspace, type CreateAction } from "./create-actions.ts";
import { NewDirectoryDialog } from "./components/NewDirectoryDialog.tsx";
import { SearchPalette, type PaletteCommand, type PaletteMode } from "./components/SearchPalette.tsx";
import { ArchiveView } from "./components/ArchiveView.tsx";
import { ProjectDeleteDialog } from "./components/ProjectDeleteDialog.tsx";
import { ConfirmDialog } from "./components/ConfirmDialog.tsx";
import { EditorRegistry, leaveEditors, removeAfterSaving, type EditorHandle } from "./doc-editors.ts";
import { StartView, useEngineChoice } from "./components/StartView.tsx";
import { WorkView, type WorkActions } from "./components/WorkView.tsx";
import { requestVia, type DrawState } from "./components/ImageGen.tsx";
import { drawEnginesNow } from "./imagegen.ts";
import { AppearancePanel, type SheetTarget } from "./components/AppearanceSheet.tsx";
import { BookmarkSettings } from "./components/BookmarkImport.tsx";
import { EngineMenu } from "./components/EngineMenu.tsx";
import { Switcher, UnseenContext } from "./components/SessionCards.tsx";
import { DocContext, FormatBadge, type DocActions } from "./components/DocCards.tsx";
import { GroupTabs } from "./components/GroupTabs.tsx";
import { TaskPanel } from "./components/TaskPanel.tsx";
import { AttentionCenter } from "./components/AttentionCenter.tsx";
import { TerminalDialog } from "./components/TerminalDialog.tsx";
import { WorkspaceServices } from "./components/WorkspaceServices.tsx";
import { WorkspacePreparationDialog } from "./components/WorkspacePreparationDialog.tsx";
import { SourceControlDialog } from "./components/SourceControlDialog.tsx";
import { IntegrationsSheet } from "./components/IntegrationsSheet.tsx";
import { ConnectionsSection } from "./components/ConnectionsSection.tsx";
import { KeyButton } from "./components/KeyButton.tsx";
import { PersonalToolsQuestion } from "./components/PersonalToolsQuestion.tsx";
import { ConnectionsContext, useConnections } from "./connections.ts";
import type { ConnectStart } from "@workbench/contracts";
import { ImageUploadRow, ImageUploadSheet } from "./components/ImageUploadSheet.tsx";
import { OfficeSettings } from "./components/OfficeSettings.tsx";
import { BackgroundHost } from "./components/BackgroundHost.tsx";
import { OfficeDrive } from "./components/OfficeDrive.tsx";
import { DropboxDialog } from "./components/DropboxDialog.tsx";
import { KnowledgeLibrary } from "./components/KnowledgeLibrary.tsx";
import { Onboarding } from "./components/Onboarding.tsx";
import { ItemIcon } from "./components/ItemIcon.tsx";
import { UsageLine } from "./components/UsageCard.tsx";
import { MemoryReadout, useAppMemory } from "./components/MemoryReadout.tsx";
import { ResourceLine, ResourceSettingsRows, ResourcesContext } from "./components/ResourceManager.tsx";
import { readChatWidth, readDensity, readMemoryShown, setRootChatWidth, setRootDensity } from "./theme.ts";
import { LicenceList } from "./components/LicenceList.tsx";
import type { EngineActions } from "./components/EngineSetup.tsx";
import { SessionPicker } from "./components/SessionPicker.tsx";
import { LinkLayer } from "./components/LinkCards.tsx";
import { ImportDialog } from "./components/ImportDialog.tsx";
import { ScheduleDialog } from "./components/ScheduleDialog.tsx";
import { WorktreeReview } from "./components/WorktreeReview.tsx";
import { LoadingView } from "./components/Skeleton.tsx";
import { writeDraft } from "./components/Composer.tsx";
import { comboOf, shortcutsOf } from "./shortcuts.ts";
import { ShortcutSettings } from "./components/ShortcutSettings.tsx";
import { TemplateDialog } from "./components/project/TemplateDialog.tsx";
import { FolderTemplateDialog } from "./components/project/FolderTemplateDialog.tsx";
import { LinkContext, hopsText, linkOfSession, useLinkApi } from "./links.ts";
import { Beside, useBesideRoom } from "./components/companion/Beside.tsx";
import { heldPageMayClose } from "./held-page.ts";
import { projectChoiceMoves, useOverlayKeep } from "./overlay-keep.ts";
import { BESIDE_SHARE, besideOf, besideRatioKey, isCompanion, readBesideRatio, readMinimum, oneViewPerDocument, upgradeStoredLayout, viewDocument, viewPage, viewsOfDocument, viewsOfPage, withoutCompanion, type Companion } from "./companion.ts";
import { createDesk, settleLayout } from "./companion-desk.ts";
import { MoveQuestion } from "./components/companion/MoveQuestion.tsx";
import { keepPosition, keptPosition, modeDocument, modeOf, readingPosition, restorePosition, reviewProposal, useWorkModeKeys, type ModeProps, type ReadingPosition, type WorkMode } from "./workmodes.ts";
import { detachSession, showInWindow, windowSession } from "./windows.ts";
import { PkmProvider, type PkmApi } from "./components/pkm/PkmContext.tsx";
import { VaultDialogHost, VaultSettingsRow } from "./components/pkm/VaultDialog.tsx";
import { PkmCenter, pkmTitle } from "./components/pkm/PkmCenter.tsx";
import { ProjectView } from "./components/project/ProjectView.tsx";
import type { PkmTarget } from "./pkm.ts";
import { entryClient, homeTarget, sessionToOpen, unseenFailure } from "./entry.ts";
import { isWorking, needsCount, readHomeMode, rowState } from "./overview.ts";
import { WorksDirRow } from "./components/WorksDirRow.tsx";
import { EngineMark } from "./components/EngineMark.tsx";
import { LeaveGate } from "./leave-gate.ts";
import { LayoutPersistence, keepChosen, layoutKey, skippedNotice } from "./layout-persistence.ts";
import { activeTab, activateTab, addBackgroundTab, closeTab, contentKey, drawnLayout, dropTabs, findTab, followScope, lastTabOf, moveTab, projectOfTab, setTabKeeper, storedTabs, stripScopes, tabsOf, updateTabUi, updateTabView, withTabs } from "./tabs.ts";
import { PaneLayout, type PaneHead, type PaneScope, type TabSleep } from "./components/Panes.tsx";
import { SLEEP_SAVE_WAIT_MS, tabAtWork } from "./tab-sleep.ts";
import { NewDocumentDialog, type NewDocumentTarget } from "./components/NewDocumentButton.tsx";
import { IeumAppDialog } from "./components/IeumAppDialog.tsx";
import { OfficeImportDialog } from "./components/OfficeImportDialog.tsx";
import { closePane, effectAt, focusPane, focusedPane, movePane, otherPane, paneById, placeAt, readLayout, resizeSplit, restoreLayout, setPane, shownElsewhere, singleLayout, splitPane, treeOf, minimumSize, MAX_PANES, MIN_PANE, type Layout, type ParkedTab, type Pane, type PaneContent, type PaneId, type PaneItem, type PaneTab, type PaneTarget, type Side, type TabUiState } from "./panes.ts";
import { PaneActionsContext, type PaneActions } from "./panedrag.ts";

// Editors (CodeMirror, PDF.js) load only when a document opens.
const DocumentView = lazy(() => import("./components/docs/DocumentView.tsx"));
const Reader = lazy(() => import("./components/Reader.tsx"));
const TerminalView = lazy(() => import("./components/TerminalView.tsx"));
import { AppearanceContext, DEFAULT_APPEARANCE, engineTheme, lookStyle, patchLook, readAppearance, withDensity, type AppearanceApi } from "./appearance.ts";
import { finishPreference, isThemePref, readFinish, readFinishPaint, readHigPalettes, readPalettes, readUiFont, readUsagePlace, resolveTheme, setRootFinish, setRootPalette, setRootTheme, setRootUiFont, useSystemTheme, type PaletteSet, type ThemePref } from "./theme.ts";

const PREFS_CACHE_KEY = "workbench.prefsCache";
/** The shell's two widths (Hallmark U4): the sidebar lies over the work below 60rem, and narrows below 75rem. */
const COMPACT_SHELL = "(width < 60rem)";
const MEDIUM_SHELL = "(width < 75rem)";
/** N1: the rail goes icon-only below this. */
const NARROW_RAIL = "(width < 50rem)";

function readCachedPrefs(key = PREFS_CACHE_KEY): UiPrefs {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as UiPrefs;
  } catch {
    return {};
  }
}
const desktopRuntime = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
async function sharedBrowserNative<T>(command: BrowserNativeCommand): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>("shared_browser", { command });
}

/**
 * An OS notification (desktop app). On Linux the shell's own one opens its session when clicked;
 * elsewhere (or without a notification server that says so) the plugin's, which only shows.
 */
async function notify(title: string, body: string, sessionId: string) {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("notify_session", { title, body, sessionId });
    return;
  } catch {
    // Not Linux: the plugin's notification below.
  }
  const { isPermissionGranted, requestPermission, sendNotification } = await import("@tauri-apps/plugin-notification");
  if (!(await isPermissionGranted()) && (await requestPermission()) !== "granted") return;
  sendNotification({ title, body });
}

/** Claimed host fallback: generic copy and an opaque attention id, never local titles or text. */
async function notifyAttention(payload: AttentionPayload, onOpen: (id: string) => void) {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("notify_attention", { title: payload.title, body: payload.body, attentionId: payload.attentionId });
  } catch (error) {
    // Only an explicit unsupported result permits another adapter. Unknown delivery is not retried.
    if (String(error) !== "unsupported") throw error;
    if (typeof Notification === "undefined") throw new Error("이 화면에서는 시스템 알림을 표시할 수 없습니다. 알림 목록에서 확인해 주세요.");
    const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    if (permission !== "granted") throw new Error("시스템 알림 권한이 없습니다. 알림 목록에서 확인해 주세요.");
    const notification = new Notification(payload.title, { body: payload.body, tag: payload.attentionId });
    notification.onclick = () => { window.focus(); notification.close(); onOpen(payload.attentionId); };
  }
}

async function pickFolderNative(title = "작업 폴더 선택", defaultPath?: string): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false, title, defaultPath });
  return typeof picked === "string" ? picked : null;
}

/** 0.6.4 E1: any one file of this PC (an expert's 참고 자료). */
async function pickAnyFileNative(title = "파일 선택"): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: false, multiple: false, title });
  return typeof picked === "string" ? picked : null;
}

async function pickFileNative(folder: string): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({
    directory: false,
    multiple: false,
    defaultPath: folder,
    title: "문서 열기",
    filters: [{ name: "문서", extensions: ["md", "markdown", "html", "htm", "pdf", "hwpx", "hwp", "txt", "docx", "pptx", "xlsx", "xlsm", "xmind", "epub", "doc", "ppt", "ods"] }],
  });
  return typeof picked === "string" ? picked : null;
}

/** Where to save a Markdown export (desktop save dialog); null when cancelled. */
async function pickSavePath(defaultPath: string): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({ title: "마크다운으로 내보내기", defaultPath, filters: [{ name: "Markdown", extensions: ["md"] }] });
}

/** The window closes itself for an update: the gateway has stopped and the helper waits for this (app-update). */
async function quitForUpdate() {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("quit_for_update").catch(() => undefined);
}

/**
 * A Drive document is reopened in the PC's own Office window; anything else opens here. A phone joined
 * to the PC never asks (its channel refuses the question, and the document did not open at all — the
 * rig's finding): it opens the document in its own page view.
 */
export function driveReopen(api: Api | null | undefined, artifactId: string): Promise<{ handled: boolean; ok?: boolean }> {
  if (!api) return Promise.resolve({ handled: false });
  if (api.isRemote === true) return Promise.resolve({ handled: false });
  return api.request<{ handled: boolean; ok?: boolean }>("POST", "/api/office-drive/reopen", { artifactId });
}

export async function openExternal(url: string) {
  if (desktopRuntime) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}

/** Copy text: the clipboard API, or a hidden text area where it is not allowed. */
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

/** The command that resumes this conversation in a terminal (the engine's own resume). */
function resumeCommand(session: Session, work: Work) {
  if (!session.nativeSessionId) return null;
  const quoted = `'${work.cwd.replace(/'/g, `'\\''`)}'`;
  // Gemini: agy's ACP session id is not known to be the id its terminal resumes; no command rather than a wrong one.
  if (session.provider === "gemini") return null;
  return session.provider === "claude" ? `cd ${quoted} && claude --resume ${session.nativeSessionId}` : `cd ${quoted} && codex resume ${session.nativeSessionId}`;
}

type View =
  /** A conversation; `beside`: the document or web page open beside it, in its tab (곁 화면). */
  | { kind: "work"; beside?: Companion }
  /** `project`: an empty pane made inside that project — its tab, drawn only with it (tabs.ts `projectOfTab`). Home (지금) has none. */
  | { kind: "new"; folderId: string | null; project?: string }
  | { kind: "archive" }
  | { kind: "terminal"; terminalId: string; workspaceId: string; label: string }
  | { kind: "browser"; pageId: string }
  | { kind: "document"; artifactId: string; proposalId: string | null }
  | { kind: "presentation"; id: string; artifactId: string; ownerTabId: string }
  /** Cards of a vault folder, an app folder, a work or a saved view; or one vault note (pkm). */
  | { kind: "pkm"; target: PkmTarget }
  /** A work as a project note (project page). */
  | { kind: "project"; workId: string };


function isView(value: unknown): value is View {
  if (!value || typeof value !== "object") return false;
  const view = value as View;
  if (view.kind === "work") return view.beside === undefined || isCompanion(view.beside);
  if (view.kind === "archive") return true;
  if (view.kind === "new") return (view.folderId === null || typeof view.folderId === "string") && (view.project === undefined || typeof view.project === "string");
  if (view.kind === "project") return typeof view.workId === "string";
  if (view.kind === "terminal") return typeof view.terminalId === "string" && typeof view.workspaceId === "string" && typeof view.label === "string";
  if (view.kind === "browser") return typeof view.pageId === "string";
  if (view.kind === "document") return typeof view.artifactId === "string" && (view.proposalId === null || typeof view.proposalId === "string");
  if (view.kind === "presentation") return typeof view.id === "string" && typeof view.artifactId === "string" && typeof view.ownerTabId === "string";
  if (view.kind !== "pkm" || !view.target || typeof view.target !== "object") return false;
  const target = view.target;
  return target.kind === "note" || target.kind === "vault" ? typeof target.path === "string" : ["folder", "work", "view"].includes(target.kind) && "id" in target && typeof target.id === "string";
}

/** The document body in the focused pane (with two panes, the other may show a document too). */
const FOCUSED_DOC = '.pane[data-pane-active="true"][data-tab-active="true"] .document-view .doc-body';
const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const SORT_MODES: SortMode[] = ["manual", "recent", "name"];

export function App({ apiOverride, onConnections, devicePanel, connectionsOpen = false, messengerRequest = 0, connectionLabel, registerHostSwitchGuard, attentionRequest, onAttentionOpened }: { apiOverride?: Api | null; onConnections?: () => void; /** 기기 연결 in 설정 › 휴대폰과 다른 기기 (ConnectedWorkbench owns its state). */ devicePanel?: () => ReactNode; connectionsOpen?: boolean; messengerRequest?: number; connectionLabel?: string; registerHostSwitchGuard?: (guard: (() => Promise<void>) | null) => void; attentionRequest?: { id: string; nonce: string } | null; onAttentionOpened?: (id: string) => void } = {}) {
  const api = useMemo(() => {
    if (apiOverride !== undefined) return apiOverride;
    const token = readToken();
    if (token) configureDesign(token);
    return token ? new Api(token) : null;
  }, [apiOverride]);
  const inDesktop = desktopRuntime && !api?.isRemote;
  // The PC's folder chooser: the desktop app's own; in a browser on the PC only a check's stand-in
  // (window.__workbenchPickFolder, set by scripts/composer-056-check.ts), else none.
  const rigPicker = typeof window !== "undefined" ? (window as { __workbenchPickFolder?: (title: string) => Promise<string | null> }).__workbenchPickFolder : undefined;
  const pickPcFolder = inDesktop ? pickFolderNative : !api?.isRemote && rigPicker ? (title: string, _at?: string) => rigPicker(title) : null;
  // 설정 › 정보 › 업데이트: this PC's own window only (a phone or another PC never asks).
  const appUpdate = useAppUpdate(api, !!api && !api.isRemote);
  const storagePrefix = api?.remoteHostId ? "host:" + api.remoteHostId + ":" : "";
  const LAST_WORK_KEY = storagePrefix + "workbench.lastWork", PREFS_CACHE_KEY = storagePrefix + "workbench.prefsCache",
    PANE_LAYOUT_KEY = storagePrefix + "workbench.paneLayout.v1", OPEN_DOCS_KEY = storagePrefix + "workbench.openDocs", MRU_KEY = storagePrefix + "workbench.recentSessions";
  const cachedPrefs = () => readCachedPrefs(PREFS_CACHE_KEY);
  const [state, dispatch] = useReducer(reducer, initialState);
  useEffect(() => {
    if (!api) return;
    api.onProviderStatus = status => dispatch({ type: "provider", status });
    return () => { api.onProviderStatus = undefined; };
  }, [api]);
  const [pushSettingsOpen, setPushSettingsOpen] = useState(false);
  const attentionInbox = useMemo(() => new AttentionInbox(api), [api]);
  const shownPanels = useMemo(() => new ShownPanels(), []);
  const attentionState = useSyncExternalStore(attentionInbox.subscribe, attentionInbox.getState);
  const stateRef = useRef(state);
  stateRef.current = state;
  // Perf G1 (live-events.ts): live events are applied once per frame; a conversation not on screen gets its
  // status only — its items wait aside until its tab is shown (the layout effect after `onScreen` below).
  const onScreenIds = useRef<ReadonlySet<string>>(new Set());
  const eventPump = useMemo(() => createEventPump({
    apply: (events, shown) => dispatch({ type: "events", events, shown }),
    onAside: (sessionId) => dispatch({ type: "aside", sessionId }),
    parked: (id) => {
      const current = stateRef.current, session = current.sessions[id];
      // A document's or a web page's AI stays live: its column and the drawing waiting for its pictures read it.
      return Boolean(current.transcripts[id]) && !onScreenIds.current.has(id) && !session?.documentAgent && !session?.pageAgent;
    },
  }), []);
  const layoutPersistence = useMemo(() => api ? new LayoutPersistence(api) : null, [api]);
  const [layoutReady, setLayoutReady] = useState(false);
  const [layoutScope, setLayoutScope] = useState(GLOBAL_LAYOUT);
  const layoutScopeRef = useRef(GLOBAL_LAYOUT);
  const layoutSwitching = useRef(false);
  const layoutSaveTimer = useRef<number | undefined>(undefined);
  const [layoutProblem, setLayoutProblem] = useState<{ key: string; message: string } | null>(null);
  const openWorkspaceRef = useRef<(workspace: Workspace | null) => Promise<boolean>>(async () => false);
  const [terminalWorkspace, setTerminalWorkspace] = useState<Workspace | null>(null);
  const [serviceWorkspace, setServiceWorkspace] = useState<Workspace | null>(null);
  const [preparationWorkspace, setPreparationWorkspace] = useState<Workspace | null>(null);
  const [scmWorkspace, setScmWorkspace] = useState<Workspace | null>(null);
  // A window of its own for one session (`?session=`, "새 창으로 떼어 내기"): no sidebar, no home.
  const [single, setSingle] = useState<string | null>(() => windowSession());
  const sharedBrowser = useMemo(() => new SharedBrowser(api?.sharedBrowser ?? null, inDesktop && !single ? sharedBrowserNative : null), [api, Boolean(single)]);
  const browserState = useSyncExternalStore(sharedBrowser.subscribe, sharedBrowser.getState);
  const seenAgentPages = useRef(new Set<string>());
  const lastNativeInteraction = useRef(0), lastDomInteraction = useRef(0);
  useEffect(() => {
    // A press inside a native page, replayed for the outside-press handlers, is not the person using the app's own DOM.
    const remember = (event: Event) => { if (!isPagePress(event)) lastDomInteraction.current = Date.now(); };
    window.addEventListener("pointerdown", remember, true); window.addEventListener("keydown", remember, true);
    return () => { window.removeEventListener("pointerdown", remember, true); window.removeEventListener("keydown", remember, true); };
  }, []);
  useEffect(() => sharedBrowser.start(), [sharedBrowser]);
  const openBrowserRef = useRef<(paneId: PaneId, target: BrowserTarget & { workId?: string | null }) => Promise<boolean>>(async () => false);
  const browserOpening = useRef(false);
  const [newBrowser, setNewBrowser] = useState<{ paneId: PaneId; workspaceId?: string; profileId?: string; url?: string } | null>(null);
  // One pane on a new profile; an existing layout is restored from gateway preferences after
  // the snapshot. Sidebar/search actions route into the focused pane.
  const [layout, setLayout] = useState<Layout<View>>(() => {
    const fallback = singleLayout<View>(
      windowSession() || (cachedPrefs().startScreen === "last" && localStorage.getItem(LAST_WORK_KEY)) ? { kind: "work" } : { kind: "new", folderId: null },
      localStorage.getItem(LAST_WORK_KEY),
    );
    return oneViewPerDocument(withTabs(windowSession() ? fallback : restoreLayout(upgradeStoredLayout(readJson(PANE_LAYOUT_KEY, null)), isView, fallback)));
  });
  // The layout as last asked for, so changes made in one handler build on each other.
  const layoutRef = useRef(layout);
  // Preview capabilities are transient. The persisted tab stores only its source identity.
  const presentations = useRef(new Map<string, { url: string; title: string }>());
  // Project tabs: true while "모든 프로젝트의 탭 보기" is on (set where the preferences are read): no pane is hidden or made to follow.
  const scopeAll = useRef(true);
  const updateLayout = useCallback((change: (current: Layout<View>) => Layout<View>, restored = false, gone?: string) => {
    const changed = change(layoutRef.current);
    if (changed === layoutRef.current) return;
    // A conversation gone to again keeps its companion; a document never has two views; the window stays one project
    // (`restored`: a stored layout read, not a close; `gone`: the project being deleted).
    const next = settleLayout(changed, layoutRef.current, { all: scopeAll.current, home: { view: { kind: "new", folderId: null }, workId: null, sessionId: null }, restored, gone });
    layoutRef.current = next;
    setLayout(next);
  }, []);
  const { view, workId } = focusedPane(layout);
  // The last project looked at: what a pane on home keeps on its strip while "모든 프로젝트의 탭 보기" is on.
  const scopeOwner = projectOfTab(activeTab(focusedPane(layout)));
  const [scopeWorkId, setScopeWorkId] = useState<string | null>(() => scopeOwner);
  useEffect(() => { if (scopeOwner) setScopeWorkId(scopeOwner); }, [scopeOwner]);
  useEffect(() => {
    const tabs = layout.panes.flatMap(tabsOf), owners = new Set(tabs.map(tab => tab.id));
    const shown = new Set(tabs.flatMap(tab => tab.view.kind === "presentation" ? [tab.view.id] : []));
    for (const id of presentations.current.keys()) if (!shown.has(id)) presentations.current.delete(id);
    let next = layout;
    for (const pane of layout.panes) for (const tab of tabsOf(pane)) {
      if (tab.view.kind === "presentation" && (!owners.has(tab.view.ownerTabId) || !presentations.current.has(tab.view.id)))
        next = closeTab(next, pane.id, tab.id, { view: { kind: "new", folderId: null }, workId: null, sessionId: null });
    }
    if (next !== layout) updateLayout(current => current === layout ? next : current);
  }, [layout, updateLayout]);
  // A document view holding edits only it can save (the Word editor) saves them before it is replaced (one per pane).
  const leaveGate = useRef(new LeaveGate());
  /** The tabs showing a document (set each render; read from the event stream). */
  const documentTabsRef = useRef<(artifactId: string) => { pane: Pane<View>; tab: PaneTab<View> }[]>(() => []);
  const leaveGuards = useRef<Partial<Record<PaneId, (reason?: "close" | "discard") => Promise<void>>>>({});
  const guardOf = useMemo(() => {
    const keep = (id: PaneId) => (guard: ((reason?: "close" | "discard") => Promise<void>) | null) => {
      if (guard) leaveGuards.current[id] = guard;
      else delete leaveGuards.current[id];
    };
    return Object.fromEntries(layout.panes.flatMap((pane) => tabsOf(pane).map((tab) => [tab.id, keep(tab.id)])));
  }, [layout.panes.flatMap((pane) => tabsOf(pane).map((tab) => tab.id)).sort().join(",")]);
  useEffect(() => {
    registerHostSwitchGuard?.(async () => {
      for (const guard of Object.values(leaveGuards.current)) await guard?.();
    });
    return () => registerHostSwitchGuard?.(null);
  }, [registerHostSwitchGuard]);
  useEffect(() => {
    const closed = new Set(browserState.closedPageIds ?? []);
    if (!closed.size) return;
    updateLayout(current => {
      let next = current;
      for (const pane of current.panes) for (const tab of tabsOf(pane)) {
        const pageId = tab.view.kind === "browser" ? tab.view.pageId : undefined;
        if (pageId && closed.has(pageId)) next = closeTab(next, pane.id, tab.id, { view: { kind: "new", folderId: null }, workId: null, sessionId: null });
        // A closed page beside a conversation: the conversation stays, alone.
        const beside = besideOf(tab.view);
        if (beside?.kind === "browser" && closed.has(beside.pageId)) next = withoutCompanion(next, tab.id);
      }
      return next;
    });
  }, [browserState.closedPageIds, state.sessions, updateLayout]);
  // Skin 2 · B: a page whose tab was closed while its AI worked stays open until that AI is done.
  useEffect(() => {
    for (const pageId of browserState.heldPageIds ?? []) {
      if (findTab(layout, `browser:${pageId}`)) { void sharedBrowser.releaseHeld(pageId, true); continue; }
      // Not while its AI works, nor while its answer is unseen (it shows as 새 답 first; W1).
      if (heldPageMayClose(pageId, state.sessions)) void sharedBrowser.releaseHeld(pageId).catch(fail);
    }
  }, [browserState.heldPageIds, state.sessions, layout, sharedBrowser]);
  const uiOf = useMemo(() => Object.fromEntries(layout.panes.flatMap((pane) => tabsOf(pane).map((tab) => [tab.id, (ui: TabUiState) => updateLayout((current) => updateTabUi(current, tab.id, ui))]))), [updateLayout, layout.panes.flatMap((pane) => tabsOf(pane).map((tab) => tab.id)).sort().join(",")]);
  // 곁 화면's wiring (companion-desk.ts): how a view is left, shown, put beside a conversation and
  // closed. Nothing saves or closes a document's other view by itself; a move is the person's
  // act, asked about first when the view that goes holds an editor.
  /**
   * The person (or the app for them) went somewhere since the window opened: the start-up restore
   * keeps it. Never reset: the start-up restore runs once per window.
   */
  const navigated = useRef(false);
  const selectTabRef = useRef<(paneId: PaneId, tabId: string, then?: () => void) => void>(() => undefined);
  const [moveAsk, setMoveAsk] = useState<{ name: string; certain: boolean; same: boolean; go: () => Promise<void>; drop: () => Promise<void> } | null>(null);
  /** Tabs whose conversation is covered by its companion, for callbacks made once. */
  const coveredRef = useRef<Record<string, boolean>>({});
  const desk = useMemo(() => createDesk<View>({
    layout: () => layoutRef.current,
    update: updateLayout,
    guard: (tabId) => leaveGuards.current[tabId],
    gate: leaveGate.current,
    select: (paneId, tabId, then) => selectTabRef.current(paneId, tabId, then),
    editors: (artifactId) => editors.current.states(artifactId),
    looksSaved: (artifactId) => editors.current.looksSaved(artifactId),
    ask: (artifactId, { certain, same }, go, drop) => setMoveAsk({ name: stateRef.current.artifacts[artifactId]?.name ?? "문서", certain, same, go, drop }),
    covered: (tabId) => Boolean(coveredRef.current[tabId]),
    onNavigate: () => { navigated.current = true; },
    fail: (error) => showNotice({ type: "show", slot: asSlot(failure(error)) }),
    home: { view: { kind: "new", folderId: null }, workId: null, sessionId: null },
    conversation: (beside) => ({ kind: "work", beside }),
    page: (pageId) => {
      const page = sharedBrowser.getState().pages.find((entry) => entry.pageId === pageId);
      return page && page.status !== "closed" ? { view: { kind: "browser", pageId }, workId: page.workId, sessionId: page.sessionId } : null;
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [updateLayout, sharedBrowser]);
  /** `then`, after the pane's view saved what only it can save (see `desk.leave`). `move`: the person's explicit move of a document. */
  const afterLeaving = useCallback((id: PaneId, next: View | null, then: () => void, destination: string | null = null, move = false) => desk.leave(id, next, then, { destination, move }), [desk]);
  const setViewOf = useCallback(
    (id: PaneId, next: View | ((current: View) => View), openedScope?: Pick<Artifact, "workId" | "workspaceId"> & { preserveSource?: boolean }, move = false) => {
      const pane = paneById(layoutRef.current, id);
      if (!pane) return;
      const resolved = typeof next === "function" ? next(pane.view) : next;
      if (resolved === pane.view) return;
      const artifact = resolved.kind === "document" || resolved.kind === "presentation" ? stateRef.current.artifacts[resolved.artifactId] ?? openedScope : undefined;
      const currentSession = pane.sessionId ? stateRef.current.sessions[pane.sessionId] : undefined;
      const changedScope = artifact && (artifact.workId !== pane.workId || artifact.workspaceId && artifact.workspaceId !== currentSession?.workspaceId);
      const content = { view: resolved, workId: artifact?.workId ?? pane.workId, sessionId: changedScope ? null : pane.sessionId };
      const existing = resolved.kind === "new" ? null : findTab(layoutRef.current, contentKey(content));
      const targetId = existing?.pane.id ?? id;
      const show = () => updateLayout((current) => ({ ...setPane(current, targetId, content), focus: targetId }));
      // A completed export may open a new tab after preserving the source's recovery
      // buffer. withTabs keeps that source mounted; opening a conversion is not Save.
      if (openedScope?.preserveSource && targetId === id && (resolved.kind === "document" || resolved.kind === "presentation") && viewDocument(pane.view) !== null) leaveGate.current.run(id, null, show, () => {});
      else afterLeaving(targetId, resolved, show, existing?.tab.id ?? null, move);
    },
    [afterLeaving, updateLayout],
  );
  const setView = useCallback((next: View | ((current: View) => View)) => setViewOf(layoutRef.current.focus, next), [setViewOf]);
  // Pane routing for callbacks made once (menus, actions): filled in below on every render.
  const panesRef = useRef<{ focusIfShown: (key: string) => boolean; placeItem: (item: PaneItem, side: Side) => void }>({ focusIfShown: () => false, placeItem: () => undefined });
  const [integrationsOpen, setIntegrationsOpen] = useState(false);
  const [imageUploadOpen, setImageUploadOpen] = useState(false);
  const [officeSettingsOpen, setOfficeSettingsOpen] = useState(false);
  const [desktopOpen, setDesktopOpen] = useState(false);
  const [extensionsOpen, setExtensionsOpen] = useState(false), [eventHubOpen, setEventHubOpen] = useState(false);
  // 설정 (release unit B): one dialog with a left list of sections; it reopens on the section seen last.
  const [settingsAt, setSettingsAt] = useState<SettingsSection | null>(null);
  // Opened as "설정" (rail, ⋯, Ctrl+, the palette) rather than on a named section: on a phone the
  // section list is its first screen (SettingsSheet listFirst).
  const [settingsListFirst, setSettingsListFirst] = useState(false);
  // The device panel's "휴대폰 메신저 열기" (it lives outside the app; each press raises the counter): 설정 › 메신저.
  useEffect(() => { if (messengerRequest > 0) setSettingsAt("messenger"); }, [messengerRequest]);
  // Ctrl+, (⌘, on a Mac) opens 설정 on the section seen last (j1).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "," || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.defaultPrevented) return;
      event.preventDefault();
      setSettingsAt((current) => { if (!current) setSettingsListFirst(true); return current ?? readSettingsSection(prefsRef.current.settingsSection); });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [taskPanelOpen, setTaskPanelOpen] = useState(false);
  const [workLinksOpen, setWorkLinksOpen] = useState(false);
  const [paneFocus, setPaneFocus] = useState(false);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const [pendingAttentionId, setPendingAttentionId] = useState<string | null>(null);
  const [dropboxOpen, setDropboxOpen] = useState(false);
  const [officeImportOpen, setOfficeImportOpen] = useState(false);
  const [ieumAppOpen, setIeumAppOpen] = useState(false);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [knowledgeMounted, setKnowledgeMounted] = useState(false);
  const openKnowledge = () => { setKnowledgeMounted(true); setKnowledgeOpen(true); };
  /** A terminal tab the person sees (Gemini's setup; 0.6.2: an engine's own MCP sign-in or add, with its own line). */
  const [setupTerminal, setSetupTerminal] = useState<{ id: string; label: string; description?: string } | null>(null);
  const [onboardingAgain, setOnboardingAgain] = useState(false);
  /** The messenger the first run asked 설정 › 메신저 to open (ux/two-messengers adds the prop that takes it). */
  const [messengerKind, setMessengerKind] = useState<"telegram" | "slack" | null>(null);
  // Documents opened in each work, shown as tabs and offered first by "@".
  const [openDocs, setOpenDocs] = useState<Record<string, string[]>>(() => readJson(OPEN_DOCS_KEY, {}));
  // One status slot in the top bar, in the title's place: completions, action results and errors.
  const [notices, showNotice] = useReducer(noticeReducer, EMPTY_NOTICES);
  const closeNotice = useCallback(() => showNotice({ type: "close" }), []);
  const setToast = useCallback<Notify>((next) => showNotice({ type: "show", slot: asSlot(next) }), []);
  // The settings menu (⋯): opened from the top bar or from the rail's foot (N1), one at a time.
  const [menuAt, setMenuAt] = useState<"top" | "rail" | null>(null);
  const menuOpen = menuAt !== null;
  const setMenuOpen = useCallback((open: boolean) => setMenuAt(open ? "top" : null), []);
  const [editingTitle, setEditingTitle] = useState(false);
  // A rename in progress is never hidden: notices wait (their clocks too) until it commits or cancels.
  const shownNotice = editingTitle ? null : notices.current;
  const standingNotice = editingTitle ? null : layoutProblem;
  // The vault refused this gateway (sec-vault round 2, I3): said on its own standing row until it opens.
  const [vaultProblem, setVaultProblem] = useState<string | null>(null);
  // Whether the gateway has said how its secret store is: until then "no problem" is not known (app-notices.ts).
  const [vaultKnown, setVaultKnown] = useState(false);
  useEffect(() => {
    if (!api) return;
    let live = true;
    void api.hostStatus().then((host) => { if (live) { setVaultProblem(host.vault?.state === "refused" ? host.vault.message ?? "" : null); setVaultKnown(true); } }).catch(() => undefined);
    return () => { live = false; };
  }, [api]);
  const retryVault = useCallback(async () => {
    if (!api) return;
    try {
      const next = await api.request<import("@workbench/contracts").HostVaultStatus>("POST", "/api/host/vault/retry");
      setVaultProblem(next.state === "refused" ? next.message ?? "" : null);
      setVaultKnown(true);
    } catch (error) { setVaultProblem(error instanceof Error ? error.message : String(error)); }
  }, [api]);
  const standingVault = editingTitle || layoutProblem ? null : vaultProblem;
  const [engine, setEngine] = useEngineChoice();
  const [engineMenu, setEngineMenu] = useState<{ provider: Provider; x: number; y: number } | null>(null);
  const [sheet, setSheet] = useState<SheetTarget | null>(null);
  const [contextMenu, setContextMenu] = useState<MenuRequest | null>(null);
  const [newDocument, setNewDocument] = useState<(NewDocumentTarget & { paneId: PaneId }) | null>(null);
  const [newDirectory, setNewDirectory] = useState<string | null>(null);
  const openCreate = useRef<(anchor?: HTMLElement) => void>(() => undefined);
  // Ctrl+K opens the search box ("palette"); Ctrl+Shift+F opens it for contents only ("content").
  const [paletteOpen, setPaletteOpen] = useState<PaletteMode | null>(null);
  // What the top bar's search field passed on to the palette (release unit A, item 4).
  const [paletteSeed, setPaletteSeed] = useState("");
  // A message to bring into view after opening its conversation (from search).
  const [focusItem, setFocusItem] = useState<{ sessionId: string; itemId: string; nonce: number } | null>(null);
  // Inline rename or folder creation asked from a menu, handled by the sidebar.
  const [sidebarPending, setSidebarPending] = useState<SidebarPending | null>(null);
  const closeMenu = useCallback(() => setMenuAt(null), []);
  // The PKM layer's dialogs and calls, for the menus built here (pkm/PkmContext.tsx).
  const pkmHandle = useRef<PkmApi | null>(null);
  const closeEngineMenu = useCallback(() => setEngineMenu(null), []);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  /** Go to `content` (the pane that has it in a tab, else the focused one). `move`: a document beside a conversation is given its own tab for it. */
  const navigateTo = useCallback((content: PaneContent<View>, opened?: () => void, move = false) => {
    desk.show(layoutRef.current.focus, content, { move, then: () => {
      if (content.workId) localStorage.setItem(LAST_WORK_KEY, content.workId);
      opened?.();
    } });
  }, [desk]);

  const fail = useCallback((error: unknown) => {
    showNotice({ type: "show", slot: asSlot(failure(error)) });
  }, []);
  // 0.6.2 C·D·E1: the person's own tools — ONE copy for the window (설정 › 연결, the key button, the first-run question,
  // the sign-in card). A connect key's address opens on the person's click; a terminal tab shows like Gemini's setup.
  const onConnectStart = useCallback((start: ConnectStart) => {
    if (start.kind === "url") void openExternal(start.url).catch(fail);
    else if (start.kind === "terminal") setSetupTerminal({ id: start.terminalId, label: start.label, description: start.message });
  }, [fail]);
  const engineKey = (["claude", "codex", "gemini"] as const).map((provider) => `${state.providers[provider]?.installed ?? "-"}:${state.providers[provider]?.loggedIn ?? "-"}`).join("|");
  const connections = useConnections(api, `${state.pkm.connections ?? 0}|${engineKey}`, onConnectStart);
  const [connectionsNew, setConnectionsNew] = useState(false);
  const [toolsCardClosed, setToolsCardClosed] = useState(false);
  /** Tabs whose conversation is covered by its companion (no room for both): it is not on screen. */
  const [coveredTabs, setCoveredTabs] = useState<Record<string, boolean>>({});
  coveredRef.current = coveredTabs;
  /** Opening beside the focused conversation, for the actions made once (filled in below on every render). */
  const besideRef = useRef<{ open: (artifactId: string, proposalId?: string | null) => boolean; openPage: (pageId: string) => boolean }>({ open: () => false, openPage: () => false });
  /** Per document, the latest request to show one of its AIs, kept until a view acts on it. */
  const [revealAgents, setRevealAgents] = useState<Record<string, AgentReveal | null>>({});
  /**
   * The one opener of a conversation (session-route.ts): every row, menu, notice and card goes
   * through it, so a live document AI always ends beside its document with its conversation out.
   */
  const showConversation = useRef<(session: Session, work?: { id: string }, opened?: () => void) => void>(() => undefined);
  const entries = useMemo(() => sessionEntries({
    find: (sessionId) => stateRef.current.sessions[sessionId],
    hasDocument: (artifactId) => Boolean(stateRef.current.artifacts[artifactId]),
    // A document's or page's AI is shown in the document's or page's own tab: one that is beside a
    // conversation (read there, nothing to save) is given its tab for it.
    navigate: (content, opened) => navigateTo(content, opened, true),
    // Asked for only once the pane has moved to that AI (a refused leave asks for nothing).
    reveal: (artifactId, request) => setRevealAgents((current) => ({ ...current, [artifactId]: request })),
    conversation: (session, work, opened) => showConversation.current(session, work, opened),
  }), [navigateTo]);
  const openSession = entries.open;
  // 0.5.7 the creator (「팀 꾸리기」 entrance B, 「이 작업을 다음에도 맡기기」 entrance C): the gateway makes its
  // conversation and sends the first request; the project's open web pages go with it as its tab list. Opened at once.
  // The gateway's answer can arrive before the event that tells this window about the new conversation (and, the first
  // time an expert is made, about the creator's place itself): opening it then showed Home instead. Open once both are known.
  const openWhenKnown = (session: Session) => {
    const started = Date.now();
    const attempt = () => {
      const current = stateRef.current;
      if ((current.works[session.workId] && current.sessions[session.id]) || Date.now() - started > 5_000) { openSession(session); return; }
      window.setTimeout(attempt, 50);
    };
    attempt();
  };
  const startCreatorRef = useRef<(input: { entrance: "team"; work: Work } | { entrance: "repeat"; session: Session }) => void>(() => undefined);
  startCreatorRef.current = (input) => {
    if (!api) return;
    const workId = input.entrance === "team" ? input.work.id : input.session.workId;
    const tabs = sharedBrowser.getState().pages.filter((page) => page.workId === workId && page.status !== "closed" && /^https?:\/\//i.test(page.url)).slice(0, 20).map((page) => ({ title: page.title, url: page.url }));
    void teamApi(api).startCreator(input.entrance === "team" ? { entrance: "team", workId, tabs } : { entrance: "repeat", sessionId: input.session.id, tabs }).then((answer) => {
      openWhenKnown(answer.session);
      if (answer.problem) setToast({ kind: "error", text: answer.problem });
    }, fail);
  };
  // 0.5.7 C4 「전문가 만들기」 (entrance A): the creator's conversation in its managed place, opened with its plan beside it.
  const startExpertRef = useRef<(input: { description?: string; starter?: import("@workbench/contracts").ExpertStarter | null }) => void>(() => undefined);
  startExpertRef.current = (input) => {
    if (!api) return;
    void expertsApi(api).startCreator(input).then((answer) => {
      openWhenKnown(answer.session);
      if (answer.problem) setToast({ kind: "error", text: answer.problem });
    }, fail);
  };
  // Office control waits for an editable view: the document's own tab (desk.edit — beside a
  // conversation it is only read, so its own tab is opened, and the request is always answered).
  const notifyOfficeControl = useOfficeControl(api, !single, artifact => new Promise((resolve, reject) => {
    desk.edit(layoutRef.current.focus, { workId: artifact.workId, sessionId: null, view: { kind: "document", artifactId: artifact.id, proposalId: null } }, resolve, reject);
  }), fail);
  // Only this window's explicit creation requests open result tabs. Replayed events open once.
  const creatingRequests = useRef(new Map<string, { workId: string; sessionId: string; tabId: string }>());
  const completedTurns = useRef(new CompletionNotifications());
  const engineDrawings = useRef(new EngineDrawings());
  const tellCompletion = useRef<(event: SequencedEvent) => void>(() => {});
  // 완료 소리: played by this (main) window's web view, also while it is hidden; one sound per ~1.5 s.
  const playSound = useRef(soundPlayer());
  const doneSounds = useRef<DoneSounds | null>(null);
  // "설치" and "로그인" of the engines (onboarding and the connection panel); progress comes as status events.
  const engineActions = useMemo<EngineActions>(
    () => ({
      install: (provider) => void api?.installEngine(provider).catch(fail),
      login: (provider) => void api?.login(provider).catch(fail),
      loginCode: async (provider, code) => {
        await api?.loginCode(provider, code);
      },
      cancelLogin: (provider) => void api?.cancelLogin(provider).catch(fail),
      logout: async (provider) => { await api?.logout(provider).then(() => setToast(`${PROVIDER_LABEL[provider]}에서 로그아웃했습니다.`)).catch(fail); },
      checkLogin: (provider) => void api?.refreshProviders(provider).catch(fail),
      openUrl: (url) => void openExternal(url).catch(fail),
      copy: (text) => void copyText(text).then(() => setToast("복사했습니다.")),
    }),
    [api, fail, setToast],
  );


  // Snapshot, then live events; a resync reloads the snapshot.
  useEffect(() => {
    if (!api) return;
    let stop = () => {};
    let cancelled = false;
    const load = async () => {
      try {
        const snapshot = await api.snapshot();
        if (cancelled) return;
        attentionInbox.snapshot(snapshot);
        // Events received before this snapshot come first, as they did one dispatch each; what waited aside is reloaded.
        eventPump.flush(); eventPump.reset();
        dispatch({ type: "snapshot", snapshot });
        stop();
        stop = api.events(
          snapshot.seq,
          (event) => {
            attentionInbox.event(event);
            eventPump.push(event);
            tellCompletion.current(event);
            if (event.type === "session.removed") updateLayout(current => {
              let next = current;
              for (const pane of current.panes) for (const tab of tabsOf(pane)) if (tab.view.kind === "work" && tab.sessionId === event.sessionId)
                next = closeTab(next, pane.id, tab.id, { workId: event.workId, sessionId: null, view: { kind: "project", workId: event.workId } });
              return next;
            }, false, event.workId);
            if (event.type === "work.removed") updateLayout(current => {
              let next = current;
              for (const pane of current.panes) for (const tab of tabsOf(pane)) if (tab.workId === event.workId || (tab.view.kind === "project" && tab.view.workId === event.workId)) next = closeTab(next, pane.id, tab.id, { view: { kind: "new", folderId: null }, workId: null, sessionId: null });
              return next;
            }, false, event.workId);
            // A document taken out of its project: its tabs close; a conversation beside it stays.
            // No save check runs here: the gateway refuses a removal while any view reports unsaved
            // edits (the app saves first, through each editor's leave path), and a removed document
            // takes no more saves. Running the check made the closing editor wait for a frame that
            // was already going: the tab stayed on 문서를 찾을 수 없습니다 and its pane stopped (U38).
            if (event.type === "artifact.removed") for (const { pane, tab } of documentTabsRef.current(event.artifact.id)) {
              leaveGate.current.run(pane.id, null, () => updateLayout(current => dropTabs(current, view =>
                viewDocument(view) === event.artifact.id ? (view.kind === "document" ? "close" : { kind: "work" }) : null,
                { view: { kind: "new", folderId: null }, workId: null, sessionId: null })), fail, tab.id);
            }
            if (event.type === "office.control") notifyOfficeControl();
            if (event.type === "office.note.ready") window.dispatchEvent(new CustomEvent("workbench:note-ready", { detail: event.artifactId }));
            if (event.type === "item.upserted" && event.item.kind === "artifact" && event.item.id.startsWith("artifact:create:")) {
              const requestId = event.item.id.slice("artifact:create:".length), origin = creatingRequests.current.get(requestId);
              if (origin && event.sessionId === origin.sessionId) {
                creatingRequests.current.delete(requestId);
                // Made for the person a moment ago: it opens in its editor, not 쪽 보기 (doc-default, point a).
                markNewDocument(event.item.artifactId);
                const content: PaneContent<View> = { workId: origin.workId, sessionId: origin.sessionId, view: { kind: "document", artifactId: event.item.artifactId, proposalId: null } };
                const source = layoutRef.current.panes.find((pane) => tabsOf(pane).some((tab) => tab.id === origin.tabId));
                if (source && layoutRef.current.focus === source.id && activeTab(source).id === origin.tabId) navigateTo(content);
                else if (source) updateLayout((current) => addBackgroundTab(current, source.id, content));
              }
            }
          },
          () => void load(),
          (connected) => { dispatch({ type: "connected", connected }); if (connected) notifyOfficeControl(); },
        );
      } catch (error) {
        fail(error);
        window.setTimeout(() => void load(), 2000);
      }
    };
    void load();
    return () => {
      cancelled = true;
      stop();
    };
  }, [api, fail, navigateTo, updateLayout, attentionInbox, eventPump]);

  // Screen preferences: kept by the gateway, edited optimistically, cached for the first frame.
  // Every change builds on the latest preferences, also one asked by a callback made renders ago (prefs-save.ts).
  const { local: localPrefs, save: savePrefs } = usePrefsSaver(state.prefs, api ? api.savePrefs.bind(api) : null, (saved) => dispatch({ type: "prefs", prefs: saved }), fail);
  const prefs = localPrefs ?? (state.ready ? state.prefs : cachedPrefs());
  // "홈 로고 움직임": the logo's entrance of this launch, on the top bar's mark (home shows no logo now).
  const [brandGreet, brandGreeted] = useBrandGreeting(prefs.brandMotion !== false);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  // 0.6.4: the access default changed with the upgrade; said in this PC's own window until acknowledged.
  const accessNotice = state.ready && !single && !editingTitle && Boolean(api) && !api!.isRemote && showsAccessNotice(prefs);
  // The app's standing notices (app-notices.ts) are listed in 알림, not on rows of their own under the bar: those rows
  // pushed the whole window down for as long as they lasted. The bar says once that a new one is there.
  const appNoticeIds = [standingNotice ? "layout" : "", accessNotice ? "access" : "", standingVault !== null ? "vault" : ""].filter(Boolean).join(",");
  // The bell counts what waits: unread notifications and the app's own standing notices.
  const bellCount = attentionState.list.unread + (appNoticeIds ? appNoticeIds.split(",").length : 0);
  // Said once for as long as its cause lasts, also across restarts: what stands whether or not the screen shows it at
  // this moment (a title being edited holds notices back), and what the app can tell yet (nothing is forgotten before).
  const standingIds = [layoutProblem ? "layout" : "", showsAccessNotice(prefs) ? "access" : "", vaultProblem !== null ? "vault" : ""].filter(Boolean).join(",");
  const knownIds = ["layout", state.ready ? "access" : "", vaultKnown ? "vault" : ""].filter(Boolean).join(",");
  useEffect(() => {
    const ids = (list: string) => list.split(",").filter(Boolean) as AppNoticeId[];
    const next = noticesToSay(readNoticesSaid(), ids(appNoticeIds), ids(standingIds), ids(knownIds));
    writeNoticesSaid(next.said);
    if (next.fresh.length) showNotice({ type: "show", slot: { ...noticeSaid(next.fresh), action: { label: "알림 열기", run: () => setAttentionOpen(true) } } });
  }, [appNoticeIds, standingIds, knownIds]);
  // Project tabs: the window shows ONE project — the focused tab's, or none (home): its tabs on every strip, its
  // panes on screen (tabs.ts). Off for "모든 프로젝트의 탭 보기", a window of one session, and until the preferences are read.
  const everyProject = Boolean(single) || !state.ready || readNavigator(prefs.navigator).tabsAll;
  scopeAll.current = everyProject;
  const scopes = useMemo(() => stripScopes(layout, scopeWorkId, everyProject), [layout, scopeWorkId, everyProject]);
  /** The layout as drawn: only the panes of the window's project (the others stay mounted, as a tab behind another is). */
  const drawn = useMemo(() => drawnLayout(layout, everyProject), [layout, everyProject]);
  // Warm at restore (editor pool, guarantee 8): once the gateway's state is in, per pooled kind with open tabs, the tab of
  // it shown last is mounted behind so its editor starts; decided once per window, nothing else is warmed.
  const warmTabs = useRef<string[] | null>(null);
  const docTabIds = layout.panes.flatMap((pane) => tabsOf(pane).map((tab) => viewDocument(tab.view))).filter((id): id is string => Boolean(id));
  // Decided once the documents of the open tabs are known (their kinds).
  // Memory short (the resource manager's pressure): nothing is warmed.
  if (warmTabs.current === null && layoutReady && state.connected && !state.resources?.pressure && docTabIds.every((id) => state.artifacts[id])) {
    const front = new Set(drawn.panes.map((pane) => activeTab(pane).id));
    warmTabs.current = warmTabsFor(layout.panes.flatMap((pane) => tabsOf(pane).map((tab) => {
      const artifactId = viewDocument(tab.view), recency = (pane.recentTabIds ?? []).indexOf(tab.id);
      return { id: tab.id, format: artifactId ? state.artifacts[artifactId]?.format : undefined, onScreen: front.has(tab.id), recency: recency < 0 ? 999 : recency };
    })));
  }
  useEffect(() => { updateLayout((current) => followScope(current, everyProject)); }, [everyProject, updateLayout]);
  useEffect(() => {
    if (state.ready) localStorage.setItem(PREFS_CACHE_KEY, JSON.stringify(state.prefs));
  }, [state.ready, state.prefs]);
  const systemTheme = useSystemTheme();
  const themePref: ThemePref = isThemePref(prefs.theme) ? prefs.theme : "system";
  const appTheme = resolveTheme(themePref, systemTheme);
  // 색 조합 (설정 › 화면, the first run): one light set and one dark set, stored with the theme in this PC's screen
  // preferences; a record of before the sets reads as it looked (theme.ts readPalettes).
  const { light: paletteLight, dark: paletteDark } = readPalettes(prefs);
  const palette = useMemo(() => ({ light: paletteLight, dark: paletteDark }), [paletteLight, paletteDark]);
  const { light: higLight, dark: higDark } = readHigPalettes(prefs, palette);
  const higPaletteChoice = useMemo(() => ({ light: higLight, dark: higDark }), [higLight, higDark]);
  const finish = readFinish(prefs.finish);
  // Picking a set chooses it for its mode and shows that mode, so the person sees what they picked.
  const pickPalette = (set: PaletteSet) => {
    const key = finish === "hig" ? (set.mode === "light" ? "higPaletteLight" : "higPaletteDark") : (set.mode === "light" ? "paletteLight" : "paletteDark");
    savePrefs({ [key]: set.id, theme: set.mode });
  };
  // 글꼴 (설정 › 화면): the app's UI face through the one font token; old records = Pretendard.
  const uiFont = readUiFont(prefs.uiFont);
  useEffect(() => setRootUiFont(uiFont), [uiFont]);
  // 마감 (unit G): 클래식 or HIG, and 투명 효과 줄이기; old records = 클래식.
  const reduceTransparency = prefs.reduceTransparency === true;
  const finishPaint = readFinishPaint(prefs.finishPaint);
  useLayoutEffect(() => {
    setRootPalette(palette, higPaletteChoice, finish);
    setRootFinish(finish, reduceTransparency, finishPaint);
  }, [palette, higPaletteChoice, finish, reduceTransparency, finishPaint]);
  const chatWidth = readChatWidth(prefs.chatWidth);
  useEffect(() => setRootChatWidth(chatWidth), [chatWidth]);
  // 사용 한도 표시 (설정 › 화면): 목록 칸 아래 (old records), 창 아래 줄, 숨기기.
  const usagePlace = readUsagePlace(prefs.usagePlace);
  // 메모리 표시 (설정 › 화면): the app's memory at the right end of the window's bottom line (old records: on).
  const memoryShown = readMemoryShown(prefs.memoryShown);
  // 창 단추 (설정 › 화면, 0.5.3): 내려놓기 / 전체 화면 / 닫기 at the top bar's right end where the window has no title bar.
  const windowKeysPref = readWindowKeysPref(prefs.windowKeys);
  const windowShell = useWindowShell(inDesktop);
  const [memoryAgain, setMemoryAgain] = useState(0);
  const memory = useAppMemory(api && memoryShown && !single && !api.isRemote ? api.memory : null, memoryAgain);
  const closeIdleEngines = useCallback(async () => {
    const { closed } = await api!.closeIdleEngines();
    setMemoryAgain((value) => value + 1);
    return closed;
  }, [api]);
  // 0.6.4 W3: 화면 밀도 (촘촘하게 by default); the chat text a person did not set follows it.
  const density = readDensity(prefs.density);
  useLayoutEffect(() => setRootDensity(density), [density]);
  const appearance = useMemo(() => withDensity(readAppearance(prefs.appearance), density), [prefs.appearance, density]);
  // The sidebar is where many sessions live: open unless the user closed it (decision 2026-10-28).
  const [expandedEditorTab, setExpandedEditorTab] = useState<string | null>(null);
  const focusedTabId = activeTab(focusedPane(layout)).id;
  // Tabs whose home wordmark is on screen: one wordmark per screen, so the top bar then shows the symbol.
  const [, setHeroTabs] = useState<ReadonlySet<string>>(() => new Set());
  const heroIn = useCallback((tabId: string, shown: boolean) => setHeroTabs(current => {
    if (current.has(tabId) === shown) return current;
    const next = new Set(current);
    if (shown) next.add(tabId); else next.delete(tabId);
    return next;
  }), []);
  const editorFocus = view.kind === "presentation" || view.kind === "document" && !layout.grid && expandedEditorTab !== focusedTabId;
  // Below 60rem (about 960px) the sidebar lies over the work instead of taking a third of the window.
  const [compactShell, setCompactShell] = useState(() => window.matchMedia(COMPACT_SHELL).matches);
  // Release unit A: under 40rem the bar keeps the list key, the place's name, 확인 N and ⋯ (the rest is in ⋯).
  const phoneBar = usePhoneWidth();
  const [compactSidebar, setCompactSidebar] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(COMPACT_SHELL);
    const update = () => { setCompactShell(media.matches); setCompactSidebar(false); };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  // 264 by default; under 75rem (a 1000px window) at most 240, so the work keeps two thirds of the window.
  // N1: under 50rem (about 800px) the rail shows its icons only; "지금" stays lit while chosen on home.
  const [narrowRail, setNarrowRail] = useState(() => window.matchMedia(NARROW_RAIL).matches);
  useEffect(() => {
    const media = window.matchMedia(NARROW_RAIL);
    const update = () => setNarrowRail(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const [railAtNow, setRailAtNow] = useState(STARTS_AT_NOW);
  const [mediumShell, setMediumShell] = useState(() => window.matchMedia(MEDIUM_SHELL).matches);
  useEffect(() => {
    const media = window.matchMedia(MEDIUM_SHELL);
    const update = () => setMediumShell(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const storedSidebarWidth = typeof prefs.sidebarWidth === "number" ? Math.min(SIDE_WIDTH.max, Math.max(SIDE_WIDTH.min, prefs.sidebarWidth)) : SIDE_WIDTH.reset;
  const sidebarWidth = mediumShell ? Math.min(240, storedSidebarWidth) : storedSidebarWidth;
  // The right sidebar (개요 · 연결) of the note in the focused pane: closed unless opened, per window.
  // Docked only while the panes keep their least width beside it (one pane when zoomed).
  // A pane holding a conversation and its companion side by side needs both columns' minimums.
  const besideExtra = useBesideRoom();
  // A document side by side asks for its editor's width (Hallmark U4); the right sidebar docks only where that is kept.
  const paneNeed = (pane: Pane<View>) => activeTab(pane).view.kind === "document" ? EDITOR_MIN_WIDTH + 2 : 0;
  const needOf = !drawn.grid && drawn.panes.length > 1 ? (id: string) => { const pane = drawn.panes.find((entry) => entry.id === id); return pane ? paneNeed(pane) : 0; } : undefined;
  const paneMinimum = (editorFocus || paneFocus ? MIN_PANE : minimumSize(treeOf(drawn), !!drawn.grid, needOf).width) + besideExtra;
  const right = useRightSidebar({ prefs, savePrefs, scope: single ? "window" : "main", compact: compactShell, minimum: paneMinimum, ready: layoutReady && state.ready });
  const bodyRef = useRef<HTMLDivElement>(null);
  const folding = !single && prefs.foldingSidebar === true;
  const foldHover = prefs.foldingSidebarHover !== false;
  const width = useNavBodyWidth(bodyRef, folding);
  const [draggedNavWidth, setDraggedNavWidth] = useState<number | null>(null);
  const foldedPanelWidth = typeof prefs.sidebarWidth !== "number" && !mediumShell ? 276 : sidebarWidth;
  const foldWidth = draggedNavWidth ?? foldedPanelWidth;
  const reserveRight = right.shown && !right.sidebarProps.overlay ? right.sidebarProps.width + 12 : 0;
  const foldOverlay = compactShell || width < paneMinimum + foldWidth + reserveRight + 16;
  const fold = useFoldingSidebar(folding && !editorFocus && state.ready, foldHover, foldOverlay);
  const foldList = fold.visible && fold.panel === "list";
  const sidebarOpen = !single && !editorFocus && (folding ? foldList : compactShell ? compactSidebar : prefs.sidebar !== false);
  const overlay = useOverlayKeep(`${focusedTabId}|${view.kind}|${workId}|${focusedPane(layout).sessionId}`, () => {
    if (folding && foldOverlay) fold.close();
    setCompactSidebar(false);
  });
  const showSidebar = () => {
    if (folding) fold.list(true);
    else { setCompactSidebar(true); savePrefs({ sidebar: true }); }
  };
  const showSidebarRef = useRef(showSidebar);
  showSidebarRef.current = showSidebar;
  const toggleSidebar = () => folding ? fold.toggle(false) : compactShell ? setCompactSidebar(!compactSidebar) : savePrefs({ sidebar: !sidebarOpen });
  const heavyPane = folding && (drawn.grid || drawn.panes.some((pane) => {
    const kind = activeTab(pane).view.kind;
    return kind === "browser" || kind === "document" || kind === "presentation";
  }));
  const toggleRight = useRef(right.toggle);
  toggleRight.current = right.toggle;
  const readArtifactText = useCallback((artifactId: string) => api ? api.artifactText(artifactId).then((result) => result.text) : Promise.reject(new Error("no api")), [api]);
  const sortMode: SortMode = SORT_MODES.includes(prefs.treeSort as SortMode) ? (prefs.treeSort as SortMode) : "manual";
  const treeOpen = useMemo(() => readOpenState(prefs.tree), [prefs.tree]);

  const singleSession = single ? state.sessions[single] : undefined;
  const work = singleSession ? state.works[singleSession.workId] : workId ? state.works[workId] : undefined;
  /** The session a work shows: its active one (unless archived), else its latest. */
  const activeOf = (owner: Work) =>
    (owner.activeSessionId && state.sessions[owner.activeSessionId] && !state.sessions[owner.activeSessionId]!.archivedAt && !state.sessions[owner.activeSessionId]!.documentAgent && !state.sessions[owner.activeSessionId]!.pageAgent && state.sessions[owner.activeSessionId]) ||
    workSessions(state, owner.id).filter((entry) => !entry.documentAgent && !entry.pageAgent).at(-1) ||
    sessionsOf(state, owner.id).filter((entry) => !entry.documentAgent && !entry.pageAgent).at(-1);
  const restoredSession = focusedPane(layout).sessionId ? state.sessions[focusedPane(layout).sessionId!] : null;
  const activeSession = singleSession ?? (restoredSession && restoredSession.workId === work?.id && !restoredSession.archivedAt ? restoredSession : work && activeOf(work));
  // ── two panes (panes.ts): the other pane keeps the session it showed when it lost the focus ──
  const sessionIn = (pane: Pane<View>): Session | undefined => {
    if (pane.view.kind === "browser") {
      const pageId = pane.view.pageId;
      const page = browserState.pages.find(entry => entry.pageId === pageId);
      const child = state.sessions[page?.sessionId ?? pane.sessionId ?? ""];
      return child?.pageAgent?.pageId === pageId ? child : undefined;
    }
    const owner = pane.workId ? state.works[pane.workId] : undefined;
    if (!owner) return undefined;
    const kept = pane.sessionId ? state.sessions[pane.sessionId] : undefined;
    const candidate = kept && kept.workId === owner.id ? kept : pane.id === layout.focus && activeSession?.workId === owner.id ? activeSession : activeOf(owner) || undefined;
    if (pane.view.kind === "document") {
      const document = state.artifacts[pane.view.artifactId];
      // An external citation has its own workspace. Null must not silently
      // reattach the project conversation from a different workspace.
      if (!document || candidate?.workId !== document.workId || candidate?.workspaceId !== document.workspaceId) return undefined;
    }
    return candidate;
  };
  const layoutLoaded = useRef(false);
  const layoutSaved = useRef("");
  const tabsLeftTold = useRef(0);
  /** Tabs of the stored record this window cannot show (a newer view kind): written back as they were. */
  const parkedTabs = useRef<ParkedTab[]>([]);
  const restoreWorkspaceLayout = (raw: unknown, fallback: Layout<View>) => {
    const latest = stateRef.current;
    // Skin 2 · B: a tab that cannot be read (or whose item is gone) is skipped, not the whole layout.
    let ofGoneProjects = 0;
    const gone = (tab: PaneTab<View>) => {
      const owner = projectOfTab(tab);
      const projectGone = (owner !== null && !latest.works[owner]) || (tab.view.kind === "project" && !latest.works[tab.view.workId]);
      if (projectGone) ofGoneProjects++;
      return projectGone || (tab.view.kind === "work" && !!tab.sessionId && !latest.sessions[tab.sessionId]) || (tab.view.kind === "document" && !latest.artifacts[tab.view.artifactId]);
    };
    const reading = readLayout(upgradeStoredLayout(raw), isView, fallback, (tab) => !gone(tab));
    const restored = reading.layout;
    parkedTabs.current = reading.parked;
    const notice = skippedNotice(reading.skipped, ofGoneProjects);
    if (notice) setToast(notice);
    const panes = restored.panes.map((pane) => {
      const missingWork = pane.workId && !latest.works[pane.workId];
      const at = pane.view;
      const missingDoc = at.kind === "document" && !latest.artifacts[at.artifactId];
      const missingProject = at.kind === "project" && !latest.works[at.workId];
      return missingWork || missingDoc || missingProject ? { ...pane, view: { kind: "new" as const, folderId: null }, workId: null, sessionId: null } : pane;
    });
    // A companion whose document is gone is closed; its conversation stays.
    let upgraded = withTabs({ ...restored, panes });
    for (const tab of upgraded.panes.flatMap(tabsOf)) {
      const beside = besideOf(tab.view);
      if (beside?.kind === "document" && !latest.artifacts[beside.artifactId]) upgraded = withoutCompanion(upgraded, tab.id);
    }
    upgraded = oneViewPerDocument(upgraded);
    if (!restored.panes.some((pane) => pane.tabs)) {
      for (const pane of upgraded.panes) for (const artifactId of openDocs[pane.workId ?? ""] ?? []) {
        const artifact = latest.artifacts[artifactId];
        if (artifact) upgraded = addBackgroundTab(upgraded, pane.id, { view: { kind: "document", artifactId, proposalId: null }, workId: artifact.workId, sessionId: null });
      }
    }
    return upgraded;
  };
  useEffect(() => {
    if (!state.ready || layoutLoaded.current) return;
    layoutLoaded.current = true;
    if (single) { setLayoutReady(true); return; }
    const key = layoutKey({ remote: Boolean(api?.isRemote), scope: state.prefs.layoutScope, workspaces: state.workspaces });
    void layoutPersistence?.read(key).then((record) => {
      const upgraded = restoreWorkspaceLayout(record?.layout ?? state.prefs.paneLayout ?? readJson(PANE_LAYOUT_KEY, null), layoutRef.current);
      layoutScopeRef.current = key; setLayoutScope(key);
      // A choice made on this device's copy while the record was read is not undone (keepChosen).
      updateLayout((current) => keepChosen(upgraded, current, navigated.current), true); setLayoutReady(true);
    }).catch((error: unknown) => setLayoutProblem({ key, message: error instanceof Error ? error.message : String(error) }));
  }, [state.ready, single, layoutPersistence]);
  useEffect(() => {
    if (!layoutReady || single || layoutSwitching.current || !layoutPersistence) return;
    // Never more than the gateway keeps (M11): past 128 the oldest are left out of the record, said once.
    const { layout: stored, left, keptUnsaved, unsavedLeft } = storedTabs(layout, workId);
    if (left > tabsLeftTold.current) setToast(`열린 탭이 128개를 넘어 오래된 탭 ${left}개는 다음에 열 때 다시 열리지 않습니다.${keptUnsaved && !unsavedLeft ? " 고치던 문서의 탭은 모두 남겨 두었습니다." : ""} 대화와 문서는 그대로 있습니다.`);
    tabsLeftTold.current = left;
    const saved = { version: 2, ...stored, ...(parkedTabs.current.length ? { parked: parkedTabs.current } : {}) };
    const json = JSON.stringify(saved);
    if (layoutSaved.current === json) return;
    layoutSaved.current = json;
    const key = layoutScopeRef.current;
    window.clearTimeout(layoutSaveTimer.current);
    layoutSaveTimer.current = window.setTimeout(() => {
      void layoutPersistence.write(key, saved).then(() => {
        if (layoutScopeRef.current === key && (prefsRef.current.layoutScope !== key || prefsRef.current.paneLayout !== undefined)) savePrefs({ layoutScope: key, paneLayout: undefined });
      }).catch((error: unknown) => setLayoutProblem({ key, message: error instanceof Error ? error.message : String(error) }));
    }, 200);
    try { localStorage.setItem(PANE_LAYOUT_KEY, json); } catch { /* Gateway remains authoritative. */ }
  }, [layout, layoutReady, layoutScope, single, layoutPersistence]);
  useEffect(() => () => window.clearTimeout(layoutSaveTimer.current), []);

  // A document shown becomes a tab of its work (at most 8, the oldest goes).
  useEffect(() => {
    const artifact = state.artifacts[viewDocument(view) ?? ""];
    if (!artifact) return;
    setOpenDocs((current) => {
      const list = current[artifact.workId] ?? [];
      return list.includes(artifact.id) ? current : { ...current, [artifact.workId]: [...list, artifact.id].slice(-8) };
    });
  }, [view, state.artifacts]);
  useEffect(() => localStorage.setItem(OPEN_DOCS_KEY, JSON.stringify(openDocs)), [openDocs]);
  const docsOf = (owner: Work | undefined) => owner ? [...new Set(layout.panes.flatMap(tabsOf).filter((tab) => tab.workId === owner.id).flatMap((tab) => viewDocument(tab.view) ?? []).concat(openDocs[owner.id] ?? []))].filter((id) => state.artifacts[id]) : [];
  const openDocIds = docsOf(work);

  // Load the transcript of the visible session once.
  useEffect(() => {
    if (!api || !activeSession || state.transcripts[activeSession.id]) return;
    let cancelled = false;
    api
      .items(activeSession.id)
      .then((result) => !cancelled && dispatch({ type: "transcript", sessionId: activeSession.id, transcript: result }))
      .catch(fail);
    return () => {
      cancelled = true;
    };
  }, [api, activeSession, state.transcripts, fail]);
  // An archived conversation shown on purpose (보관함, the right sidebar's 연결) is not the work's
  // active one, but its pane shows it: load its transcript too.
  const shownArchived = restoredSession?.archivedAt && restoredSession.workId === work?.id ? restoredSession : null;
  useEffect(() => {
    if (!api || !shownArchived || state.transcripts[shownArchived.id]) return;
    let cancelled = false;
    api.items(shownArchived.id).then((result) => !cancelled && dispatch({ type: "transcript", sessionId: shownArchived.id, transcript: result })).catch(fail);
    return () => { cancelled = true; };
  }, [api, shownArchived?.id, state.transcripts, fail]); // eslint-disable-line react-hooks/exhaustive-deps

  // "어느 세션에 보낼까요?" picker, answered through a promise.
  const [picker, setPicker] = useState<{ workId: string; excludeSessionId: string | null; resolve: (session: Session | null) => void } | null>(null);

  // The agent browser: the pill under the input and the connections menu.
  const browserActions: BrowserActions = useMemo(
    () => ({
      engine: (engine) => void api?.browser.engine(engine).catch(fail),
      setOn: (session, on) => {
        void api?.updateSession(session.id, { browser: on }).catch(fail);
        if (on) setToast("브라우저를 켰습니다. 다음 요청부터 AI가 웹을 탐색할 수 있습니다.");
      },
      install: () => void api?.browser.install().catch(fail),
      login: (url) => void api?.browser.login(url).catch(fail),
      closeLogin: () => void api?.browser.closeLogin().catch(fail),
      focus: () =>
        void api?.browser
          .focus()
          .then((result) => {
            if (!result.ok) setToast(failure(result.message));
          })
          .catch(fail),
      pause: (session, paused) => void api?.browser.pause(session.id, paused).catch(fail),
    }),
    [api, fail, setToast],
  );

  // A conversation shown as itself: a chat, or a read-only one (archived, or an AI whose document is gone).
  showConversation.current = (session, work, opened) => {
    const target = stateRef.current.works[session.workId] ?? (work ? stateRef.current.works[work.id] : undefined);
    if (!target) return;
    if (single) {
      // A detached window stays one window: it switches to the session picked in it.
      navigateTo({ workId: target.id, sessionId: session.id, view: { kind: "work" } }, () => {
        setSingle(session.id);
        showInWindow(session.id);
        opened?.();
      });
      return;
    }
    // Already shown in the other pane: the focus goes there (never the same conversation twice).
    panesRef.current.focusIfShown(`session:${session.id}`);
    // The row names the conversation: where its companion lies over it, the conversation comes back.
    desk.conversation(layoutRef.current.focus, { workId: target.id, sessionId: session.id, view: { kind: "work" } }, () => {
      // An archived one is only looked at (its pane keeps it): it does not become the project's active conversation.
      if (becomesActive(target, session)) {
        dispatch({ type: "focus", work: target, session });
        void api?.updateWork(target.id, { activeSessionId: session.id }).catch(fail);
      }
      opened?.();
    });
  };
  // Document AIs being restored (되돌리기, or their document coming back from 보관함) while a tab
  // shows them read-only: once live again, that tab gives way to the document with the AI beside
  // it — never to another conversation of the project.
  const awaitingBeside = useRef(new Set<string>());
  useEffect(() => {
    for (const id of [...awaitingBeside.current]) {
      const session = state.sessions[id];
      if (!session || (!session.documentAgent && !session.pageAgent)) { awaitingBeside.current.delete(id); continue; }
      if (!opensBeside(session) || (session.documentAgent && !state.artifacts[session.documentAgent.artifactId])) continue;
      awaitingBeside.current.delete(id);
      const plan = restoredAgentPlan(layoutRef.current, session, (artifactId) => Boolean(state.artifacts[artifactId]));
      if (plan.kind === "none") continue;
      const artifactId = session.documentAgent!.artifactId;
      const reveal = () => setRevealAgents((current) => ({ ...current, [artifactId]: { sessionId: session.id } }));
      const close = () => updateLayout((current) => closeTab(current, plan.paneId, plan.tabId, { view: { kind: "new", folderId: null }, workId: null, sessionId: null }));
      if (plan.kind === "replace") {
        updateLayout((current) => updateTabView(current, plan.tabId, () => plan.content.view));
        if (plan.shown) reveal();
      } else if (plan.shown) navigateTo(plan.content, () => { reveal(); close(); });
      else close();
    }
  }, [state.sessions, state.artifacts, navigateTo, updateLayout]);
  /** 되돌리기 of a document: its AIs shown read-only in a tab follow it back (above). */
  const restoreDocument = useCallback((artifactId: string) => {
    if (!api) return Promise.reject(new Error("연결되지 않았습니다."));
    const shown = Object.values(stateRef.current.sessions).filter((session) => session.documentAgent?.artifactId === artifactId && findTab(layoutRef.current, `session:${session.id}`)).map((session) => session.id);
    for (const id of shown) awaitingBeside.current.add(id);
    return api.restoreDocument(artifactId).catch((error: unknown) => { for (const id of shown) awaitingBeside.current.delete(id); throw error; });
  }, [api]);

  /** A document the phone does not hold (another project's, named in a conversation): one plain line, no tab. */
  const outsidePhone = (artifactId: string) => {
    if (!api?.isRemote || stateRef.current.artifacts[artifactId]) return false;
    setToast(failure(OUTSIDE_PHONE_PROJECTS));
    return true;
  };
  const actions: WorkActions = useMemo(
    () => ({
      send: async (session: Session, text: string, refs: DocRef[] = [], create: CreateTarget | null = null, mode: "auto" | "queue" | "interrupt" = "auto", attachments: Attachment[] = [], plan = false, omitChanges: string[] = [], notes: string[] = []) => {
        if (!api) return false;
        const requestId = newRequestId();
        if (create) creatingRequests.current.set(requestId, { workId: session.workId, sessionId: session.id, tabId: activeTab(focusedPane(layoutRef.current)).id });
        try {
          const result = await api.send(session.id, requestId, text, refs, create, mode, attachments, plan, { omitChanges, ...(notes.length ? { notes } : {}) });
          // 0.6.4 K2: a cut-in that waits says why (and when it goes); one that went in shows only its transcript line.
          const notice = sendNotice(result, mode);
          if (notice) setToast(notice);
          return true;
        } catch (error) {
          creatingRequests.current.delete(requestId);
          fail(error);
          return false;
        }
      },
      queued: {
        send: (session, queuedId) => void api?.sendQueued(session.id, queuedId).then((result) => { const notice = queuedSendNotice(result, "steer"); if (notice) setToast(notice); }).catch(fail),
        interrupt: (session, queuedId) => void api?.sendQueued(session.id, queuedId, "interrupt").then((result) => { const notice = queuedSendNotice(result, "interrupt"); if (notice) setToast(notice); }).catch(fail),
        runNow: (session, queuedId) => void api?.runNow(session.id, queuedId).catch(fail),
        edit: (session, queuedId, text) => void api?.updateQueued(session.id, queuedId, text).catch(fail),
        cancel: (session, queuedId) => { creatingRequests.current.delete(queuedId); void api?.cancelQueued(session.id, queuedId).catch(fail); },
      },
      clipboardPicture: () => (api ? api.clipboardPicture().catch(() => null) : Promise.resolve(null)),
      reviewWorktree: (session: Session) => setReviewing(session.id),
      fork: (session: Session, itemId: string) => {
        if (!api) return;
        void api
          .forkBefore(session.id, itemId)
          .then(({ session: forked, text }) => {
            // The request goes back into the new session's input, to be edited and sent again.
            writeDraft(`work:${forked.workId}:${forked.id}`, text);
            navigateTo({ workId: forked.workId, sessionId: forked.id, view: { kind: "work" } });
            setToast("이 요청 앞까지의 대화로 갈래를 만들었습니다. 요청을 고쳐 보내세요.");
          })
          .catch(fail);
      },
      commands: async (session: Session) => {
        if (!api) return [];
        try {
          return (await api.commands(session.id)).commands;
        } catch (error) {
          fail(error);
          return [];
        }
      },
      upload: async (file: File, workId: string) => {
        if (!api) return null;
        try {
          return await api.uploadAttachment(file, workId);
        } catch (error) {
          fail(error);
          return null;
        }
      },
      handoff: async (source: Session, target: Session, text: string, refs: DocRef[] = [], attachments: Attachment[] = []) => {
        if (!api) return false;
        try {
          await api.handoff({ requestId: newRequestId(), sourceSessionId: source.id, targetSessionId: target.id, text, refs, attachments });
          return true;
        } catch (error) {
          fail(error);
          return false;
        }
      },
      draw: async (session: Session, brief: string, draw: DrawState) => {
        if (!api) return false;
        try {
          await api.draw(session.id, { requestId: newRequestId(), brief, templateId: draw.choice.templateId, aspect: draw.choice.aspect, transparent: draw.choice.transparent, via: requestVia(draw, drawEnginesNow(), session.provider), engine: draw.engine });
          return true;
        } catch (error) {
          fail(error);
          return false;
        }
      },
      pickSession: (work: Work, exclude: Session | null) =>
        new Promise<Session | null>((resolve) => setPicker({ workId: work.id, excludeSessionId: exclude?.id ?? null, resolve })),
      // From a conversation (the note's ⋯, a file just made or opened there): beside that conversation.
      repeatLater: (session: Session) => startCreatorRef.current({ entrance: "repeat", session }),
      openArtifact: (artifactId: string) => {
        if (outsidePhone(artifactId)) return;
        void driveReopen(api, artifactId).then(result => {
          if (!result.handled) { if (!besideRef.current.open(artifactId)) setView({ kind: "document", artifactId, proposalId: null }); }
          else if (!result.ok) throw new Error("Drive 문서를 열지 못했습니다. 연결 상태를 확인해 주세요.");
        }).catch(fail);
      },
      // A card in the conversation, a 연결 row: beside it; with no conversation there, a tab of its own.
      openBeside: (artifactId: string, proposalId?: string) => {
        if (outsidePhone(artifactId)) return;
        const show = () => { if (!besideRef.current.open(artifactId, proposalId ?? null)) docTabRef.current(artifactId, proposalId); };
        if (proposalId) { show(); return; }
        void driveReopen(api, artifactId).then(result => {
          if (!result.handled) show();
          else if (!result.ok) throw new Error("Drive 문서를 열지 못했습니다. 연결 상태를 확인해 주세요.");
        }).catch(fail);
      },
      openPageBeside: (pageId: string) => besideRef.current.openPage(pageId),
      openFile: async (target: Work, path: string, workspaceId?: string) => {
        if (!api) return;
        try {
          const artifact = await api.openFile(target.id, path, workspaceId);
          setView({ kind: "document", artifactId: artifact.id, proposalId: null });
        } catch (error) {
          fail(error);
        }
      },
      newDesign: async (target: Work, preset: string, workspaceId?: string) => {
        if (!api) return;
        try {
          const artifact = await api.createDesign(target.id, "새 디자인", preset, workspaceId);
          setView({ kind: "document", artifactId: artifact.id, proposalId: null });
        } catch (error) {
          fail(error);
        }
      },
      interrupt: (session) => void api?.interrupt(session.id).catch(fail),
      answer: (session, itemId, decision, response) => void api?.answer(session.id, itemId, decision, response).catch(fail),
      newSession: async (target: Work, provider: Provider, choice, options) => {
        if (!api) return null;
        try {
          const workspaceId = options?.workspaceId ?? (target.activeSessionId ? stateRef.current.sessions[target.activeSessionId]?.workspaceId : undefined);
          // The browser is on unless switched off before the first message (0.6.2 B1: no value is on).
          const session = await api.createSession(target.id, provider, { workspaceId, model: choice?.model ?? null, effort: choice?.effort ?? null, ...(typeof options?.browser === "boolean" ? { browser: options.browser } : {}), ...(options?.worktree ? { worktree: true } : {}) });
          dispatch({ type: "focus", work: target, session });
          updateLayout((current) => setPane(current, current.focus, { workId: target.id, sessionId: session.id }));
          return session;
        } catch (error) {
          fail(error);
          return null;
        }
      },
      // 작업 폴더 바꾸기 (첨부, composer-056): the PC's folder chooser; not on the phone page (no PC folder to choose there).
      changeSessionFolder: pickPcFolder ? async (session) => {
        if (!api) return;
        const owner = stateRef.current.works[session.workId];
        const at = stateRef.current.workspaces[session.workspaceId ?? ""]?.cwd ?? owner?.cwd;
        const picked = await pickPcFolder("작업 폴더 선택", at).catch((error: unknown) => { fail(error); return null; });
        if (!picked || !owner) return;
        const name = `「${picked.split(/[\\/]/).filter(Boolean).at(-1) ?? picked}」`;
        try {
          const { session: next, moved } = await api.sessionFolder(session.id, picked);
          if (moved) { setToast(`이 대화의 작업 폴더를 ${withParticle(name, "으로/로")} 바꿨습니다.`); return; }
          // Started already: it stays where it ran; the new conversation in the folder chosen takes this pane.
          dispatch({ type: "focus", work: owner, session: next });
          updateLayout((current) => setPane(current, current.focus, { workId: owner.id, sessionId: next.id }));
          setToast(`시작한 대화는 그대로 두고, ${name}에서 새 대화를 열었습니다.`);
        } catch (error) { fail(error); }
      } : undefined,
      createWorkspace: async (target, cwd) => {
        if (!api) return null;
        try { return await api.createWorkspace(target.id, cwd); } catch (error) { fail(error); return null; }
      },
      updateWorkspace: async (workspace, patch) => {
        if (!api) return null;
        try { return await api.updateWorkspace(workspace.id, patch); } catch (error) { fail(error); return null; }
      },
      openWorkspace: (workspace) => openWorkspaceRef.current(workspace),
      openTerminals: (workspace) => setTerminalWorkspace(workspace),
      openServices: (workspace) => setServiceWorkspace(workspace),
      openBrowser: (workspace) => { void openBrowserRef.current(layoutRef.current.focus, { workspaceId: workspace.id, workId: workspace.workId }); },
      prepareWorkspace: (workspace) => setPreparationWorkspace(workspace),
      reviewWorkspace: (workspace) => setScmWorkspace(workspace),
      workspaceGit: {
        workspaceRepository: async (...args) => { if (!api) throw new Error("연결을 기다려 주세요."); return api.workspaceRepository(...args); },
        connectWorktree: async (...args) => { if (!api) throw new Error("연결을 기다려 주세요."); return api.connectWorktree(...args); },
        worktreeCreations: async (...args) => { if (!api) throw new Error("연결을 기다려 주세요."); return api.worktreeCreations(...args); },
        createWorktreeWorkspace: async (...args) => { if (!api) throw new Error("연결을 기다려 주세요."); return api.createWorktreeWorkspace(...args); },
        cancelWorktreeCreation: async (...args) => { if (!api) throw new Error("연결을 기다려 주세요."); return api.cancelWorktreeCreation(...args); },
      },
      selectSession: (target, session) => entries.select(target, session),
      renameSession: (session, purpose) => void api?.updateSession(session.id, { purpose }).catch(fail),
      setModel: (session, choice) => void api?.updateSession(session.id, { model: choice.model, effort: choice.effort }).catch(fail),
      setAccess: async (session, provider, mode) => {
        if (session) {
          if (!api) return;
          try { await api.updateSession(session.id, { access: mode }); }
          catch (error) { fail(error); return; }
        }
        // Only an accepted pick becomes the default for other conversations of this engine.
        const remembered = (prefsRef.current.access ?? {}) as Partial<Record<Provider, AccessMode>>;
        savePrefs({ access: { ...remembered, [provider]: mode } });
        if (mode === "full") setToast(`${PROVIDER_LABEL[provider]}: 이제 묻지 않고 진행합니다(전체 접근). 입력창 아래에서 다시 바꿀 수 있습니다.`);
      },
      compact: (session) =>
        void api
          ?.compact(session.id)
          .then(() => setToast("대화를 요약해 압축하는 중입니다."))
          .catch(fail),
      // Into a folded folder it would vanish from the list: the folder unfolds and the row is shown (composer-056).
      moveWork: (target, folderId) => { if (folderId) setSidebarPending({ reveal: target.id, unfold: folderId }); void api?.updateWork(target.id, { folderId }).catch(fail); },
      openProject: (target) => {
        panesRef.current.focusIfShown(`project:${target.id}`);
        navigateTo({ workId: target.id, sessionId: null, view: { kind: "project", workId: target.id } });
      },
      openSidebar: showSidebar,
      openArchive: () => setView({ kind: "archive" }),
      restore: (target) => {
        if (!api) return;
        // A document AI restored while a tab shows it read-only goes beside its document (below).
        if (target.kind === "session") awaitingBeside.current.add(target.id);
        const request =
          target.kind === "folder" ? api.updateFolder(target.id, { archived: false }) : target.kind === "work" ? api.updateWork(target.id, { archived: false }) : api.updateSession(target.id, { archived: false });
        void request.then(() => setToast("되돌렸습니다.")).catch((error) => { awaitingBeside.current.delete(target.id); fail(error); });
      },
      browser: browserActions,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, fail, savePrefs, setToast, setView, browserActions, single, entries],
  );

  /** A document in a tab of its own (from the navigator, home, a project note, the palette). */
  const docTabRef = useRef<(artifactId: string, proposalId?: string) => void>(() => undefined);
  docTabRef.current = (artifactId, proposalId) => {
    panesRef.current.focusIfShown(`doc:${artifactId}`);
    const artifact = stateRef.current.artifacts[artifactId];
    if (artifact) navigateTo({ workId: artifact.workId, sessionId: null, view: { kind: "document", artifactId, proposalId: proposalId ?? null } });
  };
  const docActions: DocActions = useMemo(
    () => ({
      openArtifact: (artifactId, proposalId) => {
        if (outsidePhone(artifactId)) return;
        const show = () => docTabRef.current(artifactId, proposalId);
        if (proposalId) { show(); return; }
        void driveReopen(api, artifactId).then(result => {
          if (!result.handled) show();
          else if (!result.ok) throw new Error("Drive 문서를 열지 못했습니다. 연결 상태를 확인해 주세요.");
        }).catch(fail);
      },
      applyProposal: (proposal: Proposal) =>
        void api
          ?.applyProposal(proposal.id)
          .then((result) => setToast(`수정안을 적용했습니다 → ${result.artifact.name} r${result.artifact.revision}`))
          .catch(fail),
      discardProposal: (proposal: Proposal) => void api?.discardProposal(proposal.id).catch(fail),
      retryProposal: async (proposal: Proposal) => {
        if (!api) return;
        const session = state.sessions[proposal.sessionId];
        const artifact = state.artifacts[proposal.artifactId];
        if (!session || !artifact) return;
        try {
          // The same request again, on the latest revision; the old proposal is set aside.
          const { items } = await api.items(session.id);
          const original = items.find((item) => item.kind === "user" && item.id === `user:${proposal.requestId}`);
          const text = original && original.kind === "user" ? original.text : `${withParticle(`${artifact.name}`, "을/를")} 최신 판 기준으로 다시 고쳐 주세요.`;
          await api.discardProposal(proposal.id);
          await api.send(session.id, newRequestId(), text, [{ artifactId: artifact.id, revision: artifact.revision, mode: "edit", selection: null }]);
          setToast(`r${artifact.revision} 기준으로 다시 요청했습니다.`);
        } catch (error) {
          fail(error);
        }
      },
      openSession: (sessionId, itemId) => {
        const target = stateRef.current.sessions[sessionId];
        if (target && itemId) entries.openThen(target, () => setFocusItem({ sessionId, itemId, nonce: Date.now() }));
        else entries.byId(sessionId);
      },
      // A file link in an answer on a phone: the document it names, a file of one of the phone's projects, or one line why not.
      ...(api?.isRemote ? { openLink: (href: string) => {
        const path = localPathOf(href);
        if (!path) return false;
        const now = stateRef.current;
        const known = Object.values(now.artifacts).find((artifact) => artifact.path === path);
        if (known) { docTabRef.current(known.id); return true; }
        const folders = [...Object.values(now.works).filter((work) => !work.archivedAt).map((work) => ({ workId: work.id, cwd: work.cwd })),
          ...Object.values(now.workspaces).filter((space) => !space.archivedAt && !space.removedAt).map((space) => ({ workId: space.workId, workspaceId: space.id, cwd: space.cwd }))];
        const inside = folderOf(path, folders);
        if (!inside) { setToast(failure(FILE_OUTSIDE_PROJECTS)); return true; }
        void api.openFile(inside.workId, inside.relative, inside.workspaceId).then((artifact) => docTabRef.current(artifact.id)).catch(fail);
        return true;
      } } : {}),
      renameDocument: (artifactId) => setRenamingDoc(stateRef.current.artifacts[artifactId] ?? null),
      ...(api ? { setShelf: (ids: string[], place: "docs" | "work") => { void api.setShelf(ids, place).then(() => setToast(place === "docs" ? "문서로 올렸습니다." : "AI 작업 산출물로 내렸습니다."), fail); } } : {}),
      ...(sharedBrowser.available ? { openWeb: (url: string, workId?: string) => { void openBrowserRef.current(layoutRef.current.focus, { url, ...(workId ? { workId } : {}) }); } } : {}),
      resendHandoff: async (handoff) => {
        if (!api) return;
        try {
          await api.resendHandoff(handoff.id, newRequestId());
          setToast("같은 내용을 다시 보냈습니다.");
        } catch (error) {
          fail(error);
        }
      },
    }),
    [api, fail, state.artifacts, state.sessions, state.works, actions, setToast, setView, entries],
  );

  const startWork = async (
    text: string,
    provider: Provider,
    cwd: string | null,
    folderId: string | null,
    choice: { model: string | null; effort: string | null },
    pick: ProjectPick = { kind: "auto" },
    originPane = layoutRef.current.focus,
  ) => {
    if (!api) return false;
    try {
      // The project chip: an existing work gets a new session; otherwise a new work (project).
      const existing = await homeTarget(state, pick, cwd, entryClient(api).workAt);
      const created = existing ?? (await api.createWork(titleFrom(text), folderId, cwd));
      // A new project in a folder (이 폴더에 새 작업): its folder unfolds, so the list shows it there (composer-056).
      if (!existing && folderId) setSidebarPending({ reveal: created.id, unfold: folderId });
      const session = await api.createSession(created.id, provider, choice);
      dispatch({ type: "focus", work: created, session });
      updateLayout((current) => setPane(current, originPane, { workId: created.id, view: { kind: "work" }, sessionId: session.id }));
      await api.send(session.id, newRequestId(), text);
      // Home's input is gone from the screen by now and cannot clear itself: the sent text must not come back there.
      writeDraft(originPane === "a" ? `new:${folderId ?? "root"}` : `new:${originPane}:${folderId ?? "root"}`, "");
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  /** The AI each open document view draws, as it reports (what counts as looked at). */
  const [drawnAgents, setDrawnAgents] = useState<Record<string, string | null>>({});
  const onRevealDone = useCallback((artifactId: string, request: AgentReveal) => setRevealAgents((current) => (current[artifactId] === request ? { ...current, [artifactId]: null } : current)), []);
  const onAgentDrawn = useCallback((artifactId: string, sessionId: string | null) => setDrawnAgents((current) => (current[artifactId] === sessionId ? current : { ...current, [artifactId]: sessionId })), []);
  // A document's AI drawn in a view has its conversation loaded: its column beside the document
  // shows it, and the main conversation's line about it opens it.
  const loadingTranscripts = useRef(new Set<string>());
  const drawnIds = Object.values(drawnAgents).filter((id): id is string => Boolean(id)).sort().join(",");
  useEffect(() => {
    if (!api) return;
    for (const id of drawnIds ? drawnIds.split(",") : []) {
      if (state.transcripts[id] || loadingTranscripts.current.has(id) || !state.sessions[id]) continue;
      loadingTranscripts.current.add(id);
      // Asked once: a failure is said and not repeated; a loaded one may be asked again after a reconnect clears it.
      void api.items(id).then((transcript) => { dispatch({ type: "transcript", sessionId: id, transcript }); loadingTranscripts.current.delete(id); }).catch(fail);
    }
  }, [api, drawnIds, state.transcripts, state.sessions, fail]);
  const pendingApprovals = Object.values(state.sessions).filter((session) => session.status === "awaitingApproval" && !session.archivedAt);
  // Where the list column is belongs to this window (nav/place.ts); it follows what is opened.
  const [navPlace, setNavPlace] = useNavPlace(placePrefix(api?.remoteHostId), prefs.navigator);
  const listWorkId = view.kind === "project" ? view.workId : view.kind === "work" || view.kind === "document" ? work?.id ?? null : null;
  useListFollows(placePrefix(api?.remoteHostId), single ? null : listWorkId, state.ready && layoutReady && !single, prefs.navigator);
  // 확인 필요, one story (Hallmark merge): while home's 지금 ledger is the focused view it lists what
  // waits as entries under its own count, so the top bar's 확인 N steps back and the sidebar's 지금
  // keeps only counts. Everywhere else the sidebar lists them and 확인 N jumps to the first.
  const homeLedgerShown = view.kind === "new" && view.folderId === null && !view.project && readHomeMode(prefs.homeMode) === "now";

  // New replies: kept by the gateway, so every window agrees. Looking at a session marks it seen,
  // except right after the user marked it unread while looking at it.
  const visibleSession = view.kind === "work" && activeSession ? activeSession : null;
  const attentionSessionId = view.kind === "document"
    ? documentAttentionSession(view.artifactId, drawnAgents[view.artifactId] ?? null, activeSession, state.sessions)
    : view.kind === "browser" ? browserState.pages.find(page => page.pageId === view.pageId)?.sessionId ?? null
    // A conversation its companion lies over is not what the person is looking at.
    : (coveredTabs[focusedTabId] ? null : visibleSession?.id) ?? null;
  const attentionSession = useRef<string | null>(null); attentionSession.current = attentionSessionId;
  const presenceWatcher = useRef<ReturnType<typeof watchAttentionPresence> | null>(null);
  useEffect(() => {
    if (attentionState.supported !== true) return;
    const watcher = watchAttentionPresence(attentionInbox, () => attentionSession.current); presenceWatcher.current = watcher;
    return () => { watcher.close(); presenceWatcher.current = null; };
  }, [attentionInbox, attentionState.supported]);
  useEffect(() => { presenceWatcher.current?.update(); }, [attentionSessionId]);
  useEffect(() => {
    if (inDesktop && !single && prefs.notify !== false && attentionState.supported === true) void attentionInbox.fallback(payload => notifyAttention(payload, setPendingAttentionId));
  }, [attentionInbox, attentionState.list, attentionState.supported, prefs.notify, single]);
  // The other pane's conversation is on screen too (unless the window is too narrow to show it).
  const [narrowPanes, setNarrowPanes] = useState(false);
  // Everything a completion could be watched in: pane tabs on screen, and a document's or web page's AI column beside it.
  const panelKey = useSyncExternalStore(shownPanels.subscribe, shownPanels.getSnapshot);
  const onScreen = sessionsOnScreen(drawn, { narrow: narrowPanes, sessionOf: (pane) => (coveredTabs[activeTab(pane).id] ? undefined : sessionIn(pane)?.id), panels: shownPanels.ids() });
  const visibleSessions = [...onScreen].map((id) => state.sessions[id]).filter((session): session is Session => Boolean(session));
  const visibleIds = `${visibleSessions.map((session) => session.id).join(",")}|${panelKey}`;
  const onScreenRef = useRef(onScreen); onScreenRef.current = onScreen;
  onScreenIds.current = onScreen;
  // A conversation shown again: what arrived while it was off screen is drawn before this frame is painted.
  const onScreenKey = [...onScreen].sort().join(",");
  useLayoutEffect(() => { for (const id of onScreenIds.current) eventPump.unpark(id); }, [onScreenKey, eventPump]);
  const noticeSession = notices.current?.kind === "completion" ? notices.current.completion.id : null;
  const waitingSession = notices.waiting?.kind === "completion" ? notices.waiting.completion.id : null;
  useEffect(() => { showNotice({ type: "seen", onScreen: onScreenRef.current }); }, [visibleIds, noticeSession, waitingSession]);
  // The gateway closes an idle engine sooner when its conversation is not on screen (A11).
  const shownReporter = useMemo(() => createShownReporter(async (ids) => { await api?.reportOnScreen?.(SHOWN_CLIENT, ids); }), [api]);
  useEffect(() => { shownReporter.report(onScreenRef.current); }, [visibleIds, shownReporter]);
  useEffect(() => { if (state.connected) shownReporter.again(); }, [state.connected, shownReporter]);
  const keptUnread = useRef<string | null>(null);
  useEffect(() => {
    if (keptUnread.current && !visibleSessions.some((session) => session.id === keptUnread.current)) keptUnread.current = null;
  }, [visibleIds]);
  const seenAsked = useRef(new Map<string, string>());
  useEffect(() => {
    if (!api) return;
    for (const shown of visibleSessions) {
      // An archived conversation is only looked at: it stays as it was (unseen too).
      if (!shown || !lookingChangesState(shown)) continue;
      // A failure counts as seen too once looked at (opening the work then goes elsewhere, entry.ts).
      const failed = unseenFailure(shown);
      if (!(isUnseen(shown) || failed) || keptUnread.current === shown.id) continue;
      const key = `${shown.previewAt}:${shown.unread}${failed ? `:${shown.updatedAt}` : ""}`;
      if (seenAsked.current.get(shown.id) === key) continue;
      seenAsked.current.set(shown.id, key);
      void api.updateSession(shown.id, { seen: true }).catch(() => undefined);
    }
  }, [api, visibleIds, state.sessions]);
  const unseen = useMemo(
    () => new Set(Object.values(state.sessions).filter((session) => isUnseen(session) && !visibleSessions.some((shown) => shown.id === session.id) && !session.archivedAt).map((session) => session.id)),
    [state.sessions, visibleIds],
  );

  // Sessions in the order they were last looked at, for Ctrl+Tab.
  const [recent, setRecent] = useState<string[]>(() => readJson<string[]>(MRU_KEY, []));
  useEffect(() => {
    if (!visibleSession) return;
    setRecent((list) => {
      if (list[0] === visibleSession.id) return list;
      const next = [visibleSession.id, ...list.filter((id) => id !== visibleSession.id)].slice(0, 24);
      localStorage.setItem(MRU_KEY, JSON.stringify(next));
      return next;
    });
  }, [visibleSession?.id]);
  const switchable = recent.map((id) => state.sessions[id]).filter((session): session is Session => Boolean(session && !session.archivedAt)).slice(0, 8);
  const [switcher, setSwitcher] = useState<number | null>(null);
  const switcherRef = useRef<number | null>(null);
  const openAttention = useCallback(async (id: string, onOpened?: () => void) => {
    if (!api) return;
    const target = await attentionInbox.target(id);
    let current = stateRef.current;
    if (!current.sessions[target.sessionId] || !current.works[target.workId] || (target.artifactId && !current.artifacts[target.artifactId])) {
      const snapshot = await api.snapshot(); attentionInbox.snapshot(snapshot); dispatch({ type: "snapshot", snapshot });
      current = reducer(current, { type: "snapshot", snapshot });
    }
    const session = current.sessions[target.sessionId];
    if (!session || session.hostId !== target.hostId || session.workId !== target.workId || !current.works[target.workId] || (target.artifactId && !current.artifacts[target.artifactId])) throw new Error("알림의 원문을 찾을 수 없습니다. 호스트 연결과 알림을 확인해 주세요.");
    if (!current.transcripts[target.sessionId]?.items.some(item => item.id === target.itemId)) {
      const transcript = await api.items(target.sessionId); dispatch({ type: "transcript", sessionId: target.sessionId, transcript });
    }
    setAttentionOpen(false);
    const shown = () => {
      if (target.taskRef.executorKind === "native_agent") setTaskPanelOpen(true);
      else setFocusItem({ sessionId: target.sessionId, itemId: target.itemId, nonce: Date.now() });
      void attentionInbox.read(id).catch(attentionInbox.reportError);
      onOpened?.();
    };
    // A document's or web tab's AI goes through the one opener: beside its document with its
    // conversation out while live, the read-only conversation itself once archived.
    const place = attentionPlace(target, session);
    if (place.kind === "agent") entries.openThen(session, shown);
    else navigateTo({ workId: place.workId, sessionId: place.sessionId, view: place.view }, shown);
  }, [api, attentionInbox, navigateTo, entries]);
  const openingAttention = useRef<string | null>(null);
  useEffect(() => { if (attentionRequest) setPendingAttentionId(attentionRequest.id); }, [attentionRequest]);
  useEffect(() => {
    if (!pendingAttentionId || !state.ready || attentionState.supported !== true || openingAttention.current === pendingAttentionId) return;
    const id = pendingAttentionId; openingAttention.current = id;
    void openAttention(id, () => onAttentionOpened?.(id)).catch(error => { attentionInbox.reportError(error); setAttentionOpen(true); }).finally(() => {
      openingAttention.current = null; setPendingAttentionId(current => current === id ? null : current);
    });
  }, [pendingAttentionId, state.ready, attentionState.supported, openAttention, attentionInbox, onAttentionOpened]);
  // "다른 곳의 대화 가져오기": the imported session opens at once (its work may be new, so by id).
  const [importOpen, setImportOpen] = useState(false);
  // "예약 작업" of the session whose dialog is open.
  const [scheduling, setScheduling] = useState<string | null>(null);
  // "변경 검토" of the worktree session whose dialog is open.
  const [reviewing, setReviewing] = useState<string | null>(null);
  const openImported = useCallback(
    (session: Session) => {
      // The gateway made it the work's active session.
      navigateTo({ workId: session.workId, sessionId: session.id, view: { kind: "work" } });
    },
    [],
  );
  /** A page just made: its work's documents unfold in the tree, and it opens. */
  const revealPage = useCallback(
    (artifact: Artifact) => {
      const open = readOpenState(prefsRef.current.tree);
      const workId = artifact.workId;
      savePrefs({
        tree: { ...open, openWorks: [...new Set([...open.openWorks, workId])], closedWorks: open.closedWorks.filter((id) => id !== workId), openDocs: [...new Set([...open.openDocs, workId])] },
      });
      navigateTo({ workId, sessionId: null, view: { kind: "document", artifactId: artifact.id, proposalId: null } });
    },
    [savePrefs, navigateTo],
  );
  /** Notion's "+": a Markdown page in the work folder, shown in the tree and opened at once. */
  const newPage = useCallback(
    (owner: Work) => {
      if (!api) return;
      void api.createPage(owner.id).then(revealPage).catch(fail);
    },
    [api, fail, revealPage],
  );
  const startNew = useCallback(
    (folderId: string | null = null) => {
      if (single) return;
      setView({ kind: "new", folderId });
      // Already on the start screen: make the press visibly do something.
      window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".composer-input")?.focus());
    },
    [setView, single],
  );
  // Completion follows the actual event, even when a quick running→idle transition
  // is batched into one render. Main and document chats use the same notification path.
  tellCompletion.current = event => {
    // (0.6.2) A picture another conversation's engine asked for: that conversation, still at work, tells it.
    if (engineDrawings.current.quiet(event, (id) => { const asker = stateRef.current.sessions[id]; return Boolean(asker && asker.status !== "idle" && asker.status !== "error"); })) return;
    const session = event.type === "item.upserted" ? stateRef.current.sessions[event.sessionId] : undefined;
    // A detached window stays quiet (the main one sounds); a browser on a phone has its own push sound.
    if (!single && (desktopRuntime || !compactInput())) {
      doneSounds.current ??= new DoneSounds(new SoundLimiter(kind => { const chosen = doneSoundPrefs(prefsRef.current); playSound.current(chosen[kind], chosen.volume); }));
      doneSounds.current.take(event, session, doneSoundPrefs(prefsRef.current), { windowShown: !document.hidden && document.hasFocus(), onScreen: onScreenRef.current });
    }
    const alert = completedTurns.current.take(event, session, session ? stateRef.current.works[session.workId]?.title ?? "" : "", !single && prefsRef.current.notify !== false);
    if (!alert) return;
    // An answer the user is watching arrives with nothing laid over it; any other one says so
    // on its tab and sidebar row (unseen dot) and in the top bar, next to the bell.
    const windowShown = !document.hidden && document.hasFocus();
    if (windowShown && completionSurface(alert.session.id, visibleSessionIds(onScreenRef.current, windowShown)) === "toast") {
      showNotice({ type: "show", slot: { kind: "completion", completion: { id: alert.session.id, provider: alert.session.provider, text: `${alert.body}: 새 답`, others: [] } } });
    }
    // The host owns OS notifications.
    if (inDesktop && attentionInbox.getState().supported === false) void notify("Achmage Workbench", "작업이 완료되었습니다.", alert.session.id).catch(() => undefined);
  };
  // Approval/error attention still follows status transitions.
  const statuses = useRef(new Map<string, SessionStatus>());
  useEffect(() => {
    const seen = statuses.current;
    const away = !document.hasFocus() || document.hidden;
    for (const session of Object.values(state.sessions)) {
      const before = seen.get(session.id);
      seen.set(session.id, session.status);
      // Only the main window tells; a detached one would say the same thing twice.
      if (attentionInbox.getState().supported !== false || !before || before === session.status || !inDesktop || !away || prefsRef.current.notify === false || single || session.muted) continue;
      if (session.status === "awaitingApproval") void notify("Achmage Workbench", "확인이 필요한 작업이 있습니다.", session.id).catch(() => undefined);
      else if (session.status === "error") void notify("Achmage Workbench", "작업을 마치지 못했습니다.", session.id).catch(() => undefined);
    }
  }, [state.sessions, state.works]);

  // The tray's "확인 필요 N" follows the sessions waiting for the user (main window only).
  const attention = useRef(-1);
  useEffect(() => {
    if (!inDesktop || single) return;
    const count = attentionState.supported === true ? attentionState.list.unread : Object.values(state.sessions).filter((session) => session.status === "awaitingApproval" && !session.archivedAt).length;
    if (count === attention.current) return;
    attention.current = count;
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke("set_attention", { count })).catch(() => undefined);
  }, [state.sessions, attentionState.supported, attentionState.list.unread]);

  // A clicked notification, or the tray's "확인 필요", opens its session.
  const opener = useRef<{ open: (sessionId: string | null) => void; attention: (id: string | null) => void }>({ open: () => undefined, attention: () => undefined });
  opener.current.open = (sessionId) => {
    const target = sessionId ? state.sessions[sessionId] : Object.values(state.sessions).find((session) => session.status === "awaitingApproval" && !session.archivedAt);
    if (target) openSession(target);
  };
  opener.current.attention = id => { if (id) setPendingAttentionId(id); else opener.current.open(null); };
  useEffect(() => {
    if (!inDesktop || single) return;
    let stop = false;
    const unlisten: (() => void)[] = [];
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const handlers = [
        await listen<string>("workbench://open-session", (event) => opener.current.open(event.payload)),
        await listen<string | null>("workbench://open-attention", event => {
          const id = typeof event.payload === "string" ? event.payload : null;
          if (id) void import("@tauri-apps/api/core").then(({ invoke }) => invoke("take_open_attention")).catch(() => undefined);
          opener.current.attention(id);
        }),
      ];
      if (stop) handlers.forEach((handler) => handler());
      else {
        unlisten.push(...handlers);
        void import("@tauri-apps/api/core").then(({ invoke }) => invoke<string | null>("take_open_attention")).then(id => { if (!stop && id) opener.current.attention(id); }).catch(() => undefined);
      }
    });
    return () => {
      stop = true;
      unlisten.forEach((handler) => handler());
    };
  }, []);

  // "앱을 열면: 마지막 작업" set elsewhere (another window, a cleared cache): honoured once the
  // gateway's prefs arrive, if the user has not moved away from home meanwhile.
  const shortcuts = useMemo(() => shortcutsOf(state.prefs), [state.prefs]);
  /** Moves the focus to the other pane (set where the panes are; false with one pane). */
  const focusOtherPane = useRef<() => boolean>(() => false);
  /** True while ⋯ › 단축키 waits for a combination: the app's own shortcuts stand aside. */
  const recordingShortcut = useRef(false);
  /** ⋯ › 프로젝트 속성 템플릿… */
  const [propertyTemplateOpen, setPropertyTemplateOpen] = useState(false);
  const [folderTemplateId, setFolderTemplateId] = useState<string | null>(null);
  const setRecordingShortcut = useCallback((on: boolean) => {
    recordingShortcut.current = on;
  }, []);
  const startSettled = useRef(false);
  useEffect(() => {
    if (startSettled.current || !state.ready) return;
    startSettled.current = true;
    if (state.prefs.paneLayout) return;
    if (state.prefs.startScreen === "last" && view.kind === "new" && view.folderId === null && !view.project && workId && state.works[workId]) setView({ kind: "work" });
  }, [state.ready, state.prefs.startScreen, state.works, view, workId, setView]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.ctrlKey && event.key === "Tab") {
        event.preventDefault();
        if (switchable.length < 2) return;
        const count = switchable.length;
        const step = event.shiftKey ? -1 : 1;
        const current = switcherRef.current;
        const next = current === null ? (step === 1 ? 1 : count - 1) : (current + step + count) % count;
        switcherRef.current = next;
        setSwitcher(next);
      } else {
        // The person's combinations (⋯ › 단축키), else Ctrl+K, Ctrl+Shift+F, Ctrl+N.
        const combo = comboOf(event);
        if (!combo || recordingShortcut.current) return;
        if (combo === shortcuts.palette) {
          event.preventDefault();
          setPaletteOpen((open) => (open === "palette" ? null : "palette"));
        } else if (combo === shortcuts.content) {
          event.preventDefault();
          setPaletteOpen((open) => (open === "content" ? null : "content"));
        } else if (combo === shortcuts.newWork) {
          event.preventDefault();
          openCreate.current();
        } else if (combo === shortcuts.otherPane && focusOtherPane.current()) {
          event.preventDefault();
        } else if (combo === shortcuts.navigator && !single) {
          // "내비게이터로": the navigator's list takes the focus; a hidden sidebar opens first.
          event.preventDefault();
          showSidebarRef.current();
          requestNavigatorFocus();
        } else if (combo === shortcuts.rightSidebar) {
          event.preventDefault();
          toggleRight.current(true);
        }
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Control" || switcherRef.current === null) return;
      const target = switchable[switcherRef.current];
      switcherRef.current = null;
      setSwitcher(null);
      if (target) openSession(target);
    };
    const onBlur = () => {
      switcherRef.current = null;
      setSwitcher(null);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [switchable, openSession, startNew, shortcuts, single, savePrefs]);

  // The engine in focus dresses the conversation: the visible session's engine, else the engine
  // picked for a new request. While the appearance sheet is open, the look being edited is shown.
  const startScreen = view.kind === "new" || (view.kind === "work" && !work);
  const focusedProvider: Provider = sheet?.provider ?? (!startScreen && activeSession ? activeSession.provider : engine);
  const focusedTheme = sheet?.theme ?? engineTheme(appearance[focusedProvider], appTheme);
  const focusedLook = appearance[focusedProvider][focusedTheme];
  const shellTheme = finish === "hig" ? appTheme : focusedTheme;
  useLayoutEffect(() => setRootTheme(shellTheme), [shellTheme]);
  useEffect(() => {
    if (single) document.title = singleSession ? `${singleSession.purpose} — Achmage Workbench` : "Achmage Workbench";
  }, [single, singleSession?.purpose]);

  // ── work screen modes (design 3.2): 대화 · 문서 · 검토 · 나란히 · 읽기, while a document is open ──
  const lastDoc = useRef<Record<string, string>>({});
  const shownDoc = viewDocument(view);
  useEffect(() => {
    if (work && shownDoc) lastDoc.current[work.id] = shownDoc;
  }, [work, shownDoc]);
  /** The project's documents open in a tab now, in any pane (not the ones only remembered as once opened). */
  const tabDocsOf = (owner: Work | undefined) => owner ? [...new Set(layout.panes.flatMap(tabsOf).filter((tab) => tab.workId === owner.id).flatMap((tab) => viewDocument(tab.view) ?? []))].filter((id) => state.artifacts[id]) : [];
  /** The document a pane's modes are about (workmodes.ts); none open, no modes. */
  const modeDocFor = (at: View, owner: Work | undefined) => modeDocument(at, tabDocsOf(owner), owner ? lastDoc.current[owner.id] : undefined);
  const modeDocId = modeDocFor(view, work);
  const [reading, setReading] = useState<{ artifactId: string; start: ReadingPosition } | null>(null);
  const workMode: WorkMode | null = work && modeDocId && !startScreen ? modeOf(view, Boolean(reading)) : null;
  const reviewTarget = modeDocId ? reviewProposal(state, modeDocId) : null;
  // ── 곁 화면: a document or web page beside its conversation, in that conversation's tab ──
  /** Close what is beside a conversation (a web page stays listed as a tab behind it). */
  const closeCompanion = (paneId: PaneId, tabId: string) => desk.closeBeside(paneId, tabId);
  /** The conversation a pane's document goes back to: the one its AI was started from, else the pane's own. */
  const conversationOf = (pane: Pane<View>): PaneContent<View> => {
    const shown = sessionIn(pane);
    return { workId: pane.workId, sessionId: shown?.documentAgent ? shown.documentAgent.parentSessionId : pane.sessionId, view: { kind: "work" } };
  };
  /** "대화 옆에" (나란히): the person moves a document beside the conversation `at`. Its tab saves — after the question, when it holds an editor — and closes. */
  const showBeside = (paneId: PaneId, at: PaneContent<View>, beside: Companion) =>
    desk.moveBeside(paneId, { workId: at.workId, sessionId: at.sessionId }, beside, () => showSessionOf(at.workId, at.sessionId));
  /**
   * A document opened from a conversation (a file card, the note's ⋯, a 연결 row) comes beside that
   * conversation — unless it already has a view (a tab of its own, another conversation's
   * companion): then the app goes to that view, and nothing is saved or closed. False: the focused
   * pane shows no conversation of the document's project.
   */
  const openBeside = (artifactId: string, proposalId: string | null = null) => {
    const pane = focusedPane(layoutRef.current);
    const artifact = stateRef.current.artifacts[artifactId];
    if (!artifact || pane.view.kind !== "work" || pane.workId !== artifact.workId || !sessionIn(pane)) return false;
    return desk.openBeside(pane.id, { kind: "document", artifactId, proposalId });
  };
  /** A web page opened from a conversation's 연결 comes beside it (the page keeps running wherever it is shown). */
  const openPageBeside = (pageId: string) => {
    const pane = focusedPane(layoutRef.current);
    if (pane.view.kind !== "work" || !pane.workId || !sessionIn(pane)) return false;
    return desk.openBeside(pane.id, { kind: "browser", pageId });
  };
  besideRef.current = { open: openBeside, openPage: openPageBeside };

  const setWorkMode = (mode: WorkMode) => {
    if (!work || !modeDocId || mode === workMode) return;
    if (mode === "read") {
      // Start reading where the document is read now (or was, when it is not on screen).
      const body = workMode === "doc" || workMode === "review" || workMode === "split" ? document.querySelector<HTMLElement>(FOCUSED_DOC) : null;
      setReading({ artifactId: modeDocId, start: body ? readingPosition(body) : (keptPosition(`doc:${modeDocId}`) ?? { page: null, fraction: 0 }) });
      return;
    }
    if (mode === "review" && !reviewTarget) return setToast(failure("검토할 수정안이 없습니다."));
    setReading(null);
    const pane = focusedPane(layoutRef.current);
    if (mode === "chat") {
      // 대화: the conversation alone — its companion closes; from a document's tab, its conversation.
      if (besideOf(pane.view)) closeCompanion(pane.id, activeTab(pane).id);
      else { const back = conversationOf(pane); if (back.sessionId !== pane.sessionId) navigateTo(back); else setViewOf(pane.id, { kind: "work" }); }
    } else if (mode === "split") {
      // 나란히: the document beside its conversation, in that conversation's tab.
      showBeside(pane.id, pane.view.kind === "work" ? { workId: pane.workId, sessionId: pane.sessionId, view: pane.view } : conversationOf(pane), { kind: "document", artifactId: modeDocId, proposalId: null });
    // 문서 · 검토: the document's own tab (one beside the conversation is given its tab: it only read there).
    } else setViewOf(pane.id, { kind: "document", artifactId: modeDocId, proposalId: mode === "review" ? reviewTarget?.id ?? null : null }, undefined, true);
  };
  useWorkModeKeys(workMode !== null, setWorkMode);
  /** 읽기 and 검토 from the focused conversation, by pointer (the note's ⋯), while a document of its project is open. */
  const conversationModes = (here: boolean): DocModes | undefined => {
    const artifact = here && workMode !== null && modeDocId ? state.artifacts[modeDocId] : undefined;
    return artifact ? { artifactId: artifact.id, name: artifact.name, onRead: () => setWorkMode("read"), onReview: reviewTarget ? () => setWorkMode("review") : null } : undefined;
  };
  const closeReader = (position: ReadingPosition) => {
    if (!reading) return;
    keepPosition(`doc:${reading.artifactId}`, position);
    setReading(null);
    // Back to the same page in the document, when it is on screen.
    window.requestAnimationFrame(() => {
      const body = document.querySelector<HTMLElement>(FOCUSED_DOC);
      if (body) restorePosition(body, position);
    });
  };
  // Reading ends with its work (another work, home, a closed tab).
  const readingWork = reading ? state.artifacts[reading.artifactId]?.workId : undefined;
  useEffect(() => {
    if (reading && (!workMode || readingWork !== work?.id)) setReading(null);
  }, [reading, workMode, readingWork, work?.id]);
  // The compare view of a proposal is "검토"; closing it is "문서" again (in the pane showing it).
  const reviewOf = useMemo(() => {
    const review = (id: string) => (proposalId: string | null) =>
      updateLayout((current) => updateTabView(current, id, (view) => {
        if (view.kind === "document") return view.proposalId !== proposalId ? { ...view, proposalId } : view;
        const beside = besideOf(view);
        return view.kind === "work" && beside?.kind === "document" && beside.proposalId !== proposalId ? { ...view, beside: { ...beside, proposalId } } : view;
      }));
    return Object.fromEntries(layout.panes.flatMap((pane) => tabsOf(pane).map((tab) => [tab.id, review(tab.id)])));
  }, [updateLayout, layout.panes.flatMap((pane) => tabsOf(pane).map((tab) => tab.id)).sort().join(",")]);
  const appearanceApi: AppearanceApi = {
    appearance,
    appTheme,
    themeOf: (provider) => engineTheme(appearance[provider], appTheme),
    lookOf: (provider) => appearance[provider][engineTheme(appearance[provider], appTheme)],
    updateLook: (provider, theme, patch) => {
      const next = patchLook(appearance[provider][theme], patch);
      savePrefs({ appearance: { ...appearance, [provider]: { ...appearance[provider], [theme]: next } } });
    },
    setMode: (provider, mode) => savePrefs({ appearance: { ...appearance, [provider]: { ...appearance[provider], mode } } }),
    resetLook: (provider, theme) =>
      savePrefs({ appearance: { ...appearance, [provider]: { ...appearance[provider], [theme]: DEFAULT_APPEARANCE[provider][theme] } } }),
    openMenu: (event, provider) => {
      // Text fields and selected text keep the system menu (copy, paste).
      const target = event.target as HTMLElement;
      if (target.closest("textarea, input, a, [contenteditable=true]") || window.getSelection()?.toString()) return;
      event.preventDefault();
      event.stopPropagation();
      setEngineMenu({ provider, x: event.clientX, y: event.clientY });
    },
    openSettings: (provider, theme) => {
      const target = provider ?? focusedProvider;
      setSheet({ provider: target, theme: theme ?? engineTheme(appearance[target], appTheme) });
      // 설정 › 화면 is where a look is chosen now (release unit B).
      setSettingsAt("screen");
    },
  };

  // ── what sidebar rows and menus do ──────────────────────────────────────
  const [sessionDelete, setSessionDelete] = useState<{ session: Session; messages: number; schedules: number } | null>(null);
  const askDeleteSession = async (session: Session) => {
    if (!api) return;
    try {
      const plan = await api.sessionRemoval(session.id);
      if (plan.reason) { setToast({ text: plan.reason, ...(plan.busy ? { action: { label: "멈추기", run: () => actions.interrupt(session) } } : {}) }); return; }
      setSessionDelete({ session, ...plan });
    } catch (error) { fail(error); }
  };
  const [deletingWork, setDeletingWork] = useState<Work | null>(null);
  // 0.6.3 D: 「문서 정리…」 (every project, a folder's or one project's).
  const [docSort, setDocSort] = useState<DocSortScope | null>(null);
  const docSortTitle = (scope: DocSortScope) => scope.kind === "all" ? "모든 프로젝트" : scope.kind === "folder" ? `「${stateRef.current.folders[scope.id]?.name ?? "폴더"}」 폴더` : `「${stateRef.current.works[scope.id]?.title ?? "프로젝트"}」`;
  /** A document AI being renamed (it has no sidebar row to rename in place). */
  const [renamingSession, setRenamingSession] = useState<Session | null>(null);
  const [renamingDoc, setRenamingDoc] = useState<Artifact | null>(null);
  // 불러오기 / 내보내기 (hangul-convert): the files to convert, the Markdown document to export.
  const [importing, setImporting] = useState<ImportTarget | null>(null);
  // `editor`: the Word editor's own "한글 문서로 내보내기" sends its document as it is open (with unsaved edits).
  const [exporting, setExporting] = useState<{ artifact: Artifact; editor?: { bytes: ArrayBuffer; passwordSet: boolean }; settle?: (result: { ok: boolean; path?: string }) => void } | null>(null);
  const exportingRef = useRef(exporting);
  exportingRef.current = exporting;
  // The editors' own menu items (OfficeEditor relays them): the Word editor's and the Markdown editor's "한글 문서로 내보내기".
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ artifactId: string; bytes?: ArrayBuffer; passwordSet?: boolean; settle?: (result: { ok: boolean; path?: string }) => void }>).detail;
      const artifact = state.artifacts[detail.artifactId];
      if (!artifact) { detail.settle?.({ ok: false }); return; }
      // A dialog already open for another editor's request ends as not done.
      exportingRef.current?.settle?.({ ok: false });
      setExporting({ artifact, ...(detail.bytes ? { editor: { bytes: detail.bytes, passwordSet: Boolean(detail.passwordSet) } } : {}), ...(detail.settle ? { settle: detail.settle } : {}) });
    };
    window.addEventListener("workbench:hangul-export", open);
    return () => window.removeEventListener("workbench:hangul-export", open);
  }, [state.artifacts]);
  const deleteProject = async (owner: Work) => {
    if (!api) return;
    for (const pane of layoutRef.current.panes) for (const tab of tabsOf(pane)) if (tab.workId === owner.id) await leaveGuards.current[tab.id]?.();
    await api.deleteWork(owner.id);
    setToast("프로젝트를 삭제했습니다. 문서 파일과 작업 폴더는 보존했습니다.");
  };
  const archive = useCallback(
    (target: { kind: "folder" | "work" | "session"; id: string }) => {
      if (!api) return;
      const request =
        target.kind === "folder" ? api.updateFolder(target.id, { archived: true }) : target.kind === "work" ? api.updateWork(target.id, { archived: true }) : api.updateSession(target.id, { archived: true });
      void request
        .then(() =>
          setToast({
            text: "보관함으로 옮겼습니다.",
            action: {
              label: "되돌리기",
              run: () => actions.restore(target),
            },
          }),
        )
        .catch(fail);
    },
    [api, actions, fail, setToast],
  );

  const exportSession = useCallback(
    async (session: Session, target: "work" | "path" | "text") => {
      if (!api) return;
      const owner = state.works[session.workId];
      try {
        if (target === "text") {
          const { markdown } = await api.exportMarkdown(session.id, { target: "text" });
          await copyText(markdown);
          setToast("대화를 마크다운으로 복사했습니다.");
          return;
        }
        if (target === "path") {
          if (!inDesktop) {
            // In a browser: a download of the same text.
            const { markdown } = await api.exportMarkdown(session.id, { target: "text" });
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
            link.download = `${session.purpose.replace(/[\\/:*?"<>|]/g, "_")}.md`;
            link.click();
            URL.revokeObjectURL(link.href);
            return;
          }
          const name = `${session.purpose.replace(/[\\/:*?"<>|]/g, "_")}.md`;
          const path = await pickSavePath(owner ? `${owner.cwd}/${name}` : name);
          if (!path) return;
          const saved = await api.exportMarkdown(session.id, { target: "path", path });
          setToast({
            text: `저장했습니다: ${saved.path}`,
            action: saved.artifactId ? { label: "열기", run: () => docActions.openArtifact(saved.artifactId!) } : undefined,
          });
          return;
        }
        const saved = await api.exportMarkdown(session.id, { target: "work" });
        const name = saved.path?.split(/[\\/]/).slice(-2).join("/") ?? "";
        setToast({
          text: `${withParticle(`${name}`, "으로/로")} 저장했습니다.`,
          action: saved.artifactId ? { label: "열기", run: () => docActions.openArtifact(saved.artifactId!) } : undefined,
        });
      } catch (error) {
        fail(error);
      }
    },
    [api, state.works, docActions, fail, setToast],
  );

  // "세션 잇기": its actions, the start dialog and "주고받은 내용" (links.ts).
  const linkApi = useLinkApi({
    api,
    state,
    visibleSessionId: visibleSession?.id ?? null,
    fail,
    toast: setToast,
    openSession: docActions.openSession,
    openArtifact: docActions.openArtifact,
    copyText,
    pickSavePath: inDesktop ? pickSavePath : null,
  });

  const openPath = useCallback(
    async (path: string, reveal = false) => {
      if (!inDesktop) {
        await copyText(path);
        setToast(`경로를 복사했습니다: ${path}`);
        return;
      }
      try {
        const opener = await import("@tauri-apps/plugin-opener");
        if (reveal) await opener.revealItemInDir(path);
        else await opener.openPath(path);
      } catch (error) {
        fail(error);
      }
    },
    [fail, setToast],
  );

  const detachSessionWindow = useCallback((session: Session) => {
    if (api?.isRemote) {
      setToast(failure("원격 호스트의 대화는 새 창으로 열 수 없습니다. 현재 창의 탭이나 나란히 보기를 사용하세요."));
      return;
    }
    void detachSession(session.id, session.purpose, inDesktop).catch(fail);
  }, [api, inDesktop, fail, setToast]);

  const creationTarget = useCallback((paneId: PaneId, owner?: Work | null): NewDocumentTarget => {
    const pane = paneById(layoutRef.current, paneId);
    const at = pane?.view;
    const artifact = stateRef.current.artifacts[viewDocument(at) ?? ""];
    const page = at?.kind === "browser" ? sharedBrowser.getState().pages.find(entry => entry.pageId === at.pageId) : undefined;
    const workId = owner?.id ?? artifact?.workId ?? page?.workId ?? (at?.kind === "project" ? at.workId : pane?.workId);
    const session = pane?.sessionId ? stateRef.current.sessions[pane.sessionId] : undefined;
    const project = workId ? stateRef.current.works[workId] : undefined;
    return { workId, workspaceId: creationWorkspace(project, [artifact?.workspaceId, page?.workspaceId, session?.workspaceId, layoutScope], stateRef.current.workspaces) };
  }, [layoutScope, sharedBrowser]);
  openBrowserRef.current = async (paneId, target) => {
    if (!api || browserOpening.current) return false;
    browserOpening.current = true;
    try {
      const at = paneById(layoutRef.current, paneId)?.view;
      const source = at?.kind === "browser" ? sharedBrowser.getState().pages.find(page => page.pageId === at.pageId) : undefined;
      const page = await openBrowserTab(sharedBrowser, api, stateRef.current, { profileId: source?.profileId, ...target });
      const content: PaneContent<View> = { view: { kind: "browser", pageId: page.pageId }, workId: page.workId, sessionId: page.sessionId };
      const targetId = findTab(layoutRef.current, contentKey(content))?.pane.id ?? paneId;
      afterLeaving(targetId, content.view, () => {
        updateLayout(current => ({ ...setPane(current, targetId, content), focus: targetId }));
        sharedBrowser.focusPage(page.pageId);
      }, findTab(layoutRef.current, contentKey(content))?.tab.id ?? null);
      return true;
    } catch (error) { fail(error); return false; }
    finally { browserOpening.current = false; }
  };
  // B1: a link a web page opens in a new tab (target=_blank) opens as a web tab in that page's pane, one after another.
  useEffect(() => {
    let queue: Promise<unknown> = Promise.resolve();
    return sharedBrowser.onOpenTab((pageId, url) => {
      queue = queue.then(() => {
        const page = sharedBrowser.getState().pages.find(entry => entry.pageId === pageId);
        const paneId = findTab(layoutRef.current, `browser:${pageId}`)?.pane.id ?? layoutRef.current.focus;
        return openBrowserRef.current(paneId, { workspaceId: page?.workspaceId, profileId: page?.profileId, url, ...(page?.workId ? { workId: page.workId } : {}) });
      }).catch(() => {});
    });
  }, [sharedBrowser]);
  /**
   * "새 프로젝트…" makes the project at once (it used to lead to home's input, where nothing visibly happened; the owner,
   * 2026-11-15): it opens, and its row in the list waits for its name. In a folder (a folder's "이 폴더에 새 프로젝트",
   * 0.6.2 A2) it is made there and the folder unfolds.
   */
  const createProject = useCallback((folderId: string | null) => {
    if (!api) return;
    void api.createWork("새 프로젝트", folderId, null).then(async (work) => {
      // On a phone the project arrives with the view it reloads (the gateway adds it to the phone's projects): wait longer there.
      for (let end = Date.now() + (api.isRemote ? 15_000 : 3_000); Date.now() < end && !stateRef.current.works[work.id];) await new Promise((done) => setTimeout(done, 30));
      if (!stateRef.current.works[work.id]) return;
      navigateTo({ workId: work.id, sessionId: null, view: { kind: "project", workId: work.id } });
      // After the list has followed the opened project: back to the list of projects, the new row being named.
      // `reveal`: in a folder, its folders unfold and the row is named at level 1 (composer-056).
      window.setTimeout(() => { showSidebarRef.current(); setSidebarPending({ rename: work.id, reveal: work.id }); }, 120);
    }).catch(fail);
  }, [api, navigateTo, fail]);
  const runCreateAction = useCallback((paneId: PaneId, action: CreateAction) => {
    const { target } = action;
    if (action.kind === "document") { setNewDocument({ ...target, paneId, format: action.format }); return; }
    if (action.kind === "directory") { if (target.workspaceId) setNewDirectory(target.workspaceId); return; }
    if (action.kind === "browser") { void openBrowserRef.current(paneId, target); return; }
    if (action.kind === "folder") {
      showSidebar();
      setExpandedEditorTab(paneById(layoutRef.current, paneId)?.activeTabId ?? null);
      setSidebarPending({ createIn: target.folderId });
      return;
    }
    const project = target.workId ? stateRef.current.works[target.workId] : undefined;
    if (action.kind === "project") { createProject(target.folderId); return; }
    if (!project || !action.provider) { setViewOf(paneId, { kind: "new", folderId: target.folderId }); return; }
    if (!api) return;
    void api.createSession(project.id, action.provider, { workspaceId: target.workspaceId }).then(session => {
      dispatch({ type: "focus", work: project, session });
      afterLeaving(paneId, { kind: "work" }, () => updateLayout(current => ({ ...setPane(current, paneId, { workId: project.id, sessionId: session.id, view: { kind: "work" } }), focus: paneId })));
    }).catch(fail);
  }, [api, afterLeaving, updateLayout, setViewOf, fail, savePrefs, createProject]);
  const creationMenu = useCallback((paneId: PaneId, owner: Work | null, x: number, y: number, folderId?: string | null, leadProject = false): MenuRequest => {
    const target = creationTarget(paneId, owner);
    const project = target.workId ? stateRef.current.works[target.workId] : undefined;
    const at = paneById(layoutRef.current, paneId)?.view;
    const commands = createActions({ ...target, folderId: folderId !== undefined ? folderId : project?.folderId ?? (at?.kind === "new" ? at.folderId : null) }, { remote: Boolean(api?.isRemote), engines: engineChoices(stateRef.current.providers) });
    // 0.6.2 A2: asked for a folder (a right-click in an open folder of the list), the new project goes there and says so.
    const folder = folderId ? stateRef.current.folders[folderId] : undefined;
    // Skin 2 · B: a new web page belongs to the project; the menu says which.
    const entry = (action: CreateAction): MenuEntry => ({ kind: "item", label: action.kind === "browser" && project ? `「${project.title}」에 새 웹 페이지` : action.kind === "project" && folder ? `「${folder.name}」에 새 프로젝트` : action.label, icon: action.icon, onSelect: () => runCreateAction(paneId, action) });
    // 0.6.3 (the owner): on the list of projects (its blank area, an open folder) 새 프로젝트 만들기 leads, in the key colour.
    const newProject = leadProject ? commands.find(action => action.kind === "project") : undefined;
    const lead: MenuEntry[] = newProject ? [{ kind: "item", label: "새 프로젝트 만들기", icon: "project", accent: true, ...(folder ? { hint: `「${folder.name}」에` } : {}), onSelect: () => runCreateAction(paneId, newProject) }, { kind: "separator" }] : [];
    return { x, y, title: project ? project.title : "새로 만들기", items: [
      ...lead,
      { kind: "submenu", label: "새 문서", icon: "file", items: commands.filter(action => action.kind === "document").map(entry) },
      ...commands.filter(action => action.kind === "session" || action.kind === "browser").map(entry), { kind: "separator" },
      ...commands.filter(action => action.kind === "directory" || action.kind === "folder" || (action.kind === "project" && !newProject)).map(entry),
      // 0.6.3 D: sort the documents of every project here (or of the folder under the pointer).
      ...(newProject && !api?.isRemote ? [{ kind: "separator" as const }, { kind: "item" as const, label: "문서 정리…", icon: "sort" as const, hint: folder ? `「${folder.name}」` : "모든 프로젝트", onSelect: () => setDocSort(folder ? { kind: "folder", id: folder.id } : { kind: "all" }) }] : []),
    ] };
  }, [creationTarget, runCreateAction, api]);
  openCreate.current = anchor => {
    const button = anchor ?? document.querySelector<HTMLElement>(".shell-create");
    const box = button?.getBoundingClientRect();
    setContextMenu(creationMenu(layoutRef.current.focus, null, box?.left ?? 24, box?.bottom ?? 56));
  };

  const menuFor = useCallback(
    (row: Row, x: number, y: number, removal?: DocumentRemovalPlan): MenuRequest | null => {
      if (!api) return null;
      if (row.type === "docs" || row.type === "section" && row.workId) {
        const owner = row.type === "docs" ? row.work : state.works[row.workId!];
        return creationMenu(layoutRef.current.focus, owner ?? null, x, y);
      }
      const copy = (text: string, done: string) => () => void copyText(text).then(() => setToast(done));
      // A session's actions: on its row, and for a document AI (no row of its own) under its
      // document row's menu and in its conversation's head beside the document.
      const sessionItems = (session: Session, owner: Work): MenuEntry[] => {
        const busy = isBusy(session);
        const shortcuts = readShortcuts(state.prefs.navShortcuts) ?? [];
        const shortcut = { kind: "session" as const, id: session.id };
        const pinned = session.pinned || shortcuts.some((other) => sameShortcut(other, shortcut));
        const resume = resumeCommand(session, { ...owner, cwd: state.workspaces[session.workspaceId ?? ""]?.cwd ?? session.worktree?.cwd ?? owner.cwd });
        const unseenNow = isUnseen(session);
        const linked = linkOfSession(state, session.id);
        const exports: MenuEntry = {
          kind: "submenu",
          label: "마크다운으로 내보내기",
          icon: "markdown",
          items: [
            { kind: "item", label: "작업 폴더에 저장", icon: "download", hint: "세션 기록/", onSelect: () => void exportSession(session, "work") },
            { kind: "item", label: inDesktop ? "다른 곳에 저장…" : "내려받기", icon: "folderOpen", onSelect: () => void exportSession(session, "path") },
            { kind: "item", label: "마크다운 복사", icon: "copy", onSelect: () => void exportSession(session, "text") },
          ],
        };
        // An archived conversation takes nothing: its menu keeps what still works on it (opening it to
        // read, its name, its place in the list, reading it out) and offers 되돌리기 for 보관; what the
        // gateway refuses for it (sending, a schedule, a link that sends, stopping) is not offered.
        const archived = Boolean(session.archivedAt);
        const items: (MenuEntry | null)[] = [
          { kind: "item", label: "열기", icon: "chat", hint: "Enter", onSelect: () => openSession(session) },
          ...(single ? [] : [{ kind: "item" as const, label: "오른쪽에 열기", icon: "columns" as const, hint: "Ctrl+클릭", onSelect: () => panesRef.current.placeItem({ kind: "session", id: session.id }, "right") }]),
          ...(single === session.id ? [] : [{ kind: "item" as const, label: "새 창으로 떼어 내기", icon: "openNew" as const, disabled: api.isRemote, disabledReason: "원격 연결에서는 현재 창의 탭이나 나란히 보기를 사용하세요.", onSelect: () => detachSessionWindow(session) }]),
          { kind: "item", label: "이름 바꾸기", icon: "edit", hint: session.documentAgent ? undefined : "F2", onSelect: () => (session.documentAgent ? setRenamingSession(session) : setSidebarPending({ rename: session.id })) },
          ...(session.pageAgent ? [{ kind: "item" as const, label: "웹 탭 닫기", icon: "x" as const, hint: "대화는 보관함에 유지", onSelect: () => void sharedBrowser.close(session.pageAgent!.pageId).catch(fail) }] : []),
          { kind: "separator" },
          // A pinned session is kept in 바로가기 (`pinned` follows).
          { kind: "item", label: pinned ? "고정 풀기" : "고정", icon: "pin", hint: "바로가기", onSelect: () => {
            savePrefs({ navShortcuts: pinned ? shortcuts.filter((other) => !sameShortcut(other, shortcut)) : addShortcuts(shortcuts, [shortcut]) });
            void api.updateSession(session.id, { pinned: !pinned }).catch(fail);
          } },
          ...(archived ? [] : [{
            kind: "item" as const,
            label: "예약 작업…",
            icon: "clock" as const,
            hint: (() => {
              const count = state.schedules.filter((entry) => entry.sessionId === session.id && entry.enabled).length;
              return count ? `${count}개` : undefined;
            })(),
            onSelect: () => setScheduling(session.id),
          }]),
          { kind: "item", label: session.muted ? "알림 켜기" : "알림 끄기", icon: "bell", hint: session.muted ? "이 대화는 알리지 않음" : undefined, onSelect: () => void api.updateSession(session.id, { muted: !session.muted }).catch(fail) },
          {
            kind: "item",
            label: unseenNow ? "읽음으로 표시" : "읽지 않음으로 표시",
            icon: unseenNow ? "eye" : "bell",
            onSelect: () => {
              if (!unseenNow && visibleSessions.some((shown) => shown.id === session.id)) keptUnread.current = session.id;
              // 지금's open row keeps it unread too (until a newer answer); marking it read forgets that.
              if (unseenNow) forgetUnread(session.id); else keepUnread(session.id, session.previewAt);
              void api.updateSession(session.id, { seen: unseenNow }).catch(fail);
            },
          },
          { kind: "separator" },
          archived ? null : linked
            ? {
                kind: "submenu",
                label: `대화 잇기 ⇄ ${hopsText(linked)}${linked.state === "paused" ? " · 멈춤" : ""}`,
                icon: "link",
                items: [
                  linked.state === "active"
                    ? { kind: "item", label: "멈춤", onSelect: () => linkApi.pause(linked) }
                    : { kind: "item", label: "이어 가기", onSelect: () => linkApi.resume(linked) },
                  { kind: "item", label: "+1왕복", onSelect: () => linkApi.extend(linked) },
                  { kind: "item", label: "주고받은 내용", onSelect: () => linkApi.openView(linked.id) },
                  { kind: "separator" },
                  { kind: "item", label: "끊기", danger: true, onSelect: () => linkApi.stop(linked) },
                ],
              }
            : { kind: "item", label: "다른 대화와 잇기…", icon: "link", hint: "두 대화가 답을 주고받습니다", onSelect: () => linkApi.openDialog([session.id]) },
          exports,
          { kind: "separator" },
          ...(inDesktop ? [{ kind: "item" as const, label: "작업 폴더 열기", icon: "folderOpen" as const, onSelect: () => void openPath(owner.cwd) }] : []),
          { kind: "item", label: "작업 폴더 경로 복사", icon: "copy", onSelect: copy(owner.cwd, "경로를 복사했습니다.") },
          ...(resume && !archived
            ? [{ kind: "submenu" as const, label: "고급", icon: "terminal" as const, items: [{ kind: "item" as const, label: "터미널에서 이어 하기 명령 복사", icon: "terminal" as const, onSelect: copy(resume, "명령을 복사했습니다. 터미널에 붙여 넣으면 같은 대화를 이어 갑니다.") }] }]
            : []),
          { kind: "item", label: `${PROVIDER_LABEL[session.provider]} 외형…`, icon: "palette", onSelect: () => appearanceApi.openSettings(session.provider) },
          { kind: "separator" },
          ...(busy && !archived ? [{ kind: "item" as const, label: "멈추기", icon: "stop" as const, onSelect: () => actions.interrupt(session) }] : []),
          archived
            ? { kind: "item", label: "되돌리기", icon: "restore", disabled: restoreRefusal(session, (id) => Boolean(state.artifacts[id])) !== null, disabledReason: restoreRefusal(session, (id) => Boolean(state.artifacts[id])) ?? undefined, onSelect: () => actions.restore({ kind: "session", id: session.id }) }
            : { kind: "item", label: "보관", icon: "archive", hint: "Delete", disabled: busy, disabledReason: "진행 중인 대화를 멈춘 뒤 보관할 수 있습니다.", onSelect: () => archive({ kind: "session", id: session.id }) },
          ...(!session.creator && !session.documentAgent && !session.pageAgent && (!session.expert || session.teamMember) ? [{ kind: "item" as const, icon: "trash" as const, label: "이 대화 삭제…", danger: true, onSelect: () => void askDeleteSession(session) }] : []),
        ];
        return items.filter((entry): entry is MenuEntry => entry !== null);
      };
      if (row.type === "session") return { x, y, title: row.session.purpose, items: renameFirst(sessionItems(row.session, row.work)) };
      if (row.type === "work") {
        const owner = row.work;
        const busy = row.sessions.some((session) => isBusy(session));
        const folders = folderChoices(state);
        const items: MenuEntry[] = [
          { kind: "item", label: "열기", icon: "project", hint: "Enter", onSelect: () => openWorkNow(owner) },
          ...(single ? [] : [{ kind: "item" as const, label: "오른쪽에 열기", icon: "columns" as const, hint: "Ctrl+클릭", onSelect: () => panesRef.current.placeItem({ kind: "work", id: owner.id }, "right") }]),
          { kind: "submenu", label: "새로 만들기", icon: "plus", items: creationMenu(layoutRef.current.focus, owner, 0, 0).items },
          { kind: "item", label: "새 페이지", icon: "page", onSelect: () => newPage(owner) },
          ...(api.isRemote ? [] : [{ kind: "item" as const, label: "템플릿으로 새 페이지…", icon: "page" as const, onSelect: () => pkmHandle.current?.setDialog({ kind: "template", workId: owner.id, parentId: null }) }]),
          { kind: "item", label: "이름 바꾸기", icon: "edit", hint: "F2", onSelect: () => setSidebarPending({ rename: owner.id }) },
          { kind: "separator" },
          { kind: "item", label: owner.pinned ? "고정 풀기" : "고정", icon: "pin", onSelect: () => void api.updateWork(owner.id, { pinned: !owner.pinned }).catch(fail) },
          {
            kind: "submenu",
            label: "옮기기",
            icon: "folder",
            items: [
              { kind: "item", label: "분류 없음", checked: !owner.folderId, onSelect: () => actions.moveWork(owner, null) },
              ...(folders.length ? [{ kind: "separator" as const }] : []),
              ...folders.map((folder) => ({
                kind: "item" as const,
                label: `${" ".repeat(folder.depth)}${folder.name}`,
                checked: owner.folderId === folder.id,
                onSelect: () => actions.moveWork(owner, folder.id),
              })),
            ],
          },
          { kind: "separator" },
          ...(inDesktop ? [{ kind: "item" as const, label: "작업 폴더 열기", icon: "folderOpen" as const, onSelect: () => void openPath(owner.cwd) }] : []),
          { kind: "item", label: "작업 폴더 경로 복사", icon: "copy", onSelect: copy(owner.cwd, "경로를 복사했습니다.") },
          { kind: "separator" },
          // 0.6.3 D: this project's documents into 문서 and AI 작업 산출물, from its records.
          ...(api.isRemote ? [] : [{ kind: "item" as const, label: "문서 정리…", icon: "sort" as const, onSelect: () => setDocSort({ kind: "work", id: owner.id }) }, { kind: "separator" as const }]),
          { kind: "item", label: "보관", icon: "archive", hint: "Delete", disabled: busy, disabledReason: "진행 중인 대화가 끝나면 보관할 수 있습니다.", onSelect: () => archive({ kind: "work", id: owner.id }) },
          // Deleting a project (and, on the PC, its folder's files to the trash) is the PC's: shown on a phone with the one line why.
          api.isRemote
            ? { kind: "item", label: "프로젝트 삭제…", icon: "trash", disabled: true, disabledReason: "프로젝트 삭제는 PC에서 합니다. 휴대폰에서는 보관할 수 있습니다.", onSelect: () => undefined }
            : { kind: "item", label: "프로젝트 삭제…", icon: "trash", disabled: busy, disabledReason: "진행 중인 대화가 끝나면 삭제할 수 있습니다.", onSelect: () => setDeletingWork(owner) },
        ];
        items.splice(1, 0, { kind: "item", label: "프로젝트 페이지", icon: "project", onSelect: () => actions.openProject(owner) }, ...(api.isRemote ? [] : [{ kind: "item" as const, label: "카드로 보기", icon: "grid" as const, onSelect: () => setView({ kind: "pkm", target: { kind: "work", id: owner.id } }) }]));
        // A messenger's place: its place entries kept while its messenger is registered; renamed, 이름 지우기 brings back its first name.
        return { x, y, title: owner.title, items: homeMenu(owner, renameFirst(items), () => void api.updateWork(owner.id, { title: "" }).catch(fail)) };
      }
      if (row.type === "folder") {
        const folder = row.folder;
        const items: MenuEntry[] = [
          ...(api.isRemote ? [] : [{ kind: "item" as const, label: "카드로 보기", icon: "grid" as const, onSelect: () => setView({ kind: "pkm", target: { kind: "folder", id: folder.id } }) }]),
          ...(single || api.isRemote ? [] : [{ kind: "item" as const, label: "오른쪽에 카드로 보기", icon: "columns" as const, hint: "Ctrl+클릭", onSelect: () => panesRef.current.placeItem({ kind: "folder", id: folder.id }, "right") }]),
          { kind: "item", label: "이 폴더에 새 작업", icon: "plus", onSelect: () => startNew(folder.id) },
          ...(api.isRemote ? [] : [{ kind: "item" as const, label: "폴더 노트 템플릿…", icon: "page" as const, onSelect: () => setFolderTemplateId(folder.id) }]),
          { kind: "item", label: "하위 정리 폴더 만들기", icon: "folder", onSelect: () => setSidebarPending({ createIn: folder.id }) },
          // 0.6.3 D: the documents of the projects in this folder (and its subfolders).
          ...(api.isRemote ? [] : [{ kind: "item" as const, label: "문서 정리…", icon: "sort" as const, onSelect: () => setDocSort({ kind: "folder", id: folder.id }) }]),
          { kind: "item", label: "이름 바꾸기", icon: "edit", hint: "F2", onSelect: () => setSidebarPending({ rename: folder.id }) },
          // Archiving a folder with what is in it (other projects too) stays on the PC.
          ...(api.isRemote ? [] : [{ kind: "separator" as const }, { kind: "item" as const, label: "보관 (안의 것 포함)", icon: "archive" as const, hint: "Delete", onSelect: () => archive({ kind: "folder", id: folder.id }) }]),
        ];
        // 0.6.3 (the owner): 새 프로젝트 만들기 leads, in the key colour; made at once in this folder (0.6.2 A2), its row waiting for a name.
        return { x, y, title: folder.name, items: [{ kind: "item", label: "새 프로젝트 만들기", icon: "project", accent: true, hint: "이 폴더에", onSelect: () => createProject(folder.id) }, { kind: "separator" }, ...renameFirst(items)] };
      }
      if (row.type === "doc") {
        const artifact = row.artifact;
        const items: MenuEntry[] = [
          { kind: "item", label: "열기", icon: "file", hint: "Enter", onSelect: () => docActions.openArtifact(artifact.id) },
          { kind: "item", label: "이름 바꾸기", icon: "edit", onSelect: () => setRenamingDoc(artifact) },
          // 불러오기 / 내보내기 (hangul-convert): a NEW document beside this one, never over it.
          ...(CONVERTIBLE.has(artifact.format) ? [{ kind: "item" as const, label: "Markdown 문서로 변환", icon: "markdown" as const, onSelect: () => setImporting({ workId: artifact.workId, files: [{ path: artifact.path, name: artifact.name, artifactId: artifact.id }] }) }] : []),
          ...(artifact.format === "markdown" || artifact.format === "docx" ? [{ kind: "item" as const, label: "한글 문서로 내보내기…", icon: "download" as const, onSelect: () => setExporting({ artifact }) }] : []),
          // An old .doc/.ppt or an .ods (office-convert.ts): a NEW .docx/.pptx/.xlsx beside it, opened; the original kept.
          ...(isLegacyFormat(artifact.format) ? [{ kind: "item" as const, label: "변환해서 열기", icon: "refresh" as const, onSelect: () => { if (api) void openConverted(api, artifact, (id) => docActions.openArtifact(id), setToast).catch(fail); } }] : []),
          ...(single ? [] : [{ kind: "item" as const, label: "오른쪽에 열기", icon: "columns" as const, hint: "Ctrl+클릭", onSelect: () => panesRef.current.placeItem({ kind: "doc", id: artifact.id }, "right") }]),
          ...(artifact.format === "markdown"
            ? [
                { kind: "item" as const, label: "하위 페이지", icon: "plus" as const, onSelect: () => sidebarActions.newSubpage?.(artifact) },
                ...(api.isRemote ? [] : [{ kind: "item" as const, label: "템플릿으로 하위 페이지…", icon: "page" as const, onSelect: () => pkmHandle.current?.setDialog({ kind: "template", workId: artifact.workId, parentId: artifact.id }) }]),
              ]
            : []),
          // Its AI conversations have no rows of their own: each opens beside the document here.
          // Its AI conversations have no rows of their own: each carries every action its row had.
          ...(row.agents.length ? [{ kind: "separator" as const }, ...row.agents.map((agent): MenuEntry => ({ kind: "submenu", label: `문서 AI, ${PROVIDER_LABEL[agent.provider]}${statusText(agent) ? `, ${statusText(agent)}` : ""}`, icon: "chat", items: sessionItems(agent, row.work) }))] : []),
          { kind: "separator" },
          // 다른 앱으로 열기 opens an app on the PC's own screen: not offered on a phone.
          ...(api.isRemote ? [] : [{ kind: "item" as const, label: "다른 앱으로 열기", icon: "arrowRight" as const, onSelect: () => void api.openExternal(artifact.id).catch(fail) }]),
          ...(inDesktop ? [{ kind: "item" as const, label: "폴더에서 보기", icon: "folderOpen" as const, onSelect: () => void openPath(artifact.path, true) }] : []),
          { kind: "item", label: "경로 복사", icon: "copy", onSelect: copy(artifact.path, "경로를 복사했습니다.") },
          // 0.6.3 D: between 문서 and AI 작업 산출물 (kept from then on; the file stays where it is).
          ...(docsSplit() && artifact.role !== "project-note" ? [{ kind: "separator" as const }, shelfPlace(artifact) === "work"
            ? { kind: "item" as const, label: "문서로 올리기", icon: "chevronUp" as const, onSelect: () => void api.setShelf([artifact.id], "docs").then(() => setToast("문서로 올렸습니다."), fail) }
            : { kind: "item" as const, label: "작업 산출물로 내리기", icon: "chevronDown" as const, hint: "AI 작업 산출물", onSelect: () => void api.setShelf([artifact.id], "work").then(() => setToast("AI 작업 산출물로 내렸습니다."), fail) }] : []),
          { kind: "separator" },
          // What the gateway says can be done with this file, asked as the menu opened. Each item
          // sends exactly its own action; 목록에서 빼기 never touches the file.
          ...(removal && !removal.actions.length
            ? [{ kind: "item" as const, label: "목록에서 빼기", icon: "x" as const, disabled: true, disabledReason: removal.reason ?? "지금은 뺄 수 없습니다.", onSelect: () => undefined }]
            : [{ kind: "item" as const, label: "목록에서 빼기", icon: "x" as const, hint: "파일은 그대로", onSelect: () => void removeDoc(artifact, "unlisted") }]),
          ...(!api.isRemote && removal?.actions.includes("system-trash") ? [{ kind: "item" as const, label: "원본 파일을 시스템 휴지통으로…", icon: "trash" as const, danger: true, onSelect: () => setSystemTrashDoc(artifact) }] : []),
          ...(removal?.actions.includes("trash") ? [{ kind: "item" as const, label: "휴지통으로 옮기기", icon: "trash" as const, hint: "보관함에서 되돌림", danger: true, onSelect: () => void removeDoc(artifact, "trash") }] : []),
        ];
        return { x, y, title: artifact.name, items };
      }
      return null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, state, actions, archive, exportSession, openPath, openSession, visibleIds, startNew, docActions, fail, setToast, linkApi, single, creationMenu, detachSessionWindow, sharedBrowser, savePrefs, createProject],
  );

  /**
   * 목록에서 빼기 / 휴지통으로 옮기기, both undone by 되돌리기 (here, or in 보관함). The open editors are
   * asked first for unsaved edits; the gateway then does exactly the chosen action or refuses. A
   * refused trash (the file is no longer the app's to move) offers 목록에서 빼기 instead.
   */
  const editors = useRef(new EditorRegistry());
  const onEditorHandle = useCallback((artifactId: string, viewId: string, handle: EditorHandle | null) => editors.current.set(artifactId, viewId, handle), []);
  // Skin 2 · B: at the shared tab cap a tab with unsaved edits (or an editor that cannot tell) never steps back.
  const tabUnsaved = useCallback(<V,>(tab: PaneTab<V>) => { const artifactId = viewDocument(tab.view as View); return Boolean(artifactId && editors.current.states(artifactId).some((dirty) => dirty !== false)); }, []);
  useEffect(() => {
    setTabKeeper(tabUnsaved);
    return () => setTabKeeper(null);
  }, [tabUnsaved]);
  // Tab sleep (tab-sleep.ts): the same keeper; what is at work, from the app's state; and what comes before a view is
  // taken down — a web page's native page is released (the gateway keeps its record: shown again, it loads its address
  // again), unsaved edits are saved by the tab's own leave guard, the one run when a person leaves the tab. Neither
  // asks anything of the person: it is done, or it is refused and the tab stays awake.
  // How many tabs this window has put to sleep (Panes tells it): shown beside the memory readout.
  const [sleepingTabs, setSleepingTabs] = useState(0);
  // The resource manager's bottom line (0.5.3): only while something runs or waits, or memory is short; not in a remote window.
  const resourcesShown = Boolean(api && !api.isRemote && state.resources && (state.resources.running.length || state.resources.waiting.length || state.resources.pressure));
  const tabSleep = useMemo<TabSleep<View>>(() => ({
    unsaved: tabUnsaved,
    atWork: (tab) => { const web = sharedBrowser.getState(); return tabAtWork(tab, { sessions: stateRef.current.sessions, proposals: stateRef.current.proposals, pages: web.pages, heldPageIds: web.heldPageIds, pending: web.pending }); },
    before: (tab) => {
      const pageId = viewPage(tab.view);
      if (pageId) return sharedBrowser.available ? () => sharedBrowser.rest(pageId) : null;
      const guard = leaveGuards.current[tab.id];
      return guard ? () => leaveEditors([() => guard()], SLEEP_SAVE_WAIT_MS) : null;
    },
  }), [tabUnsaved, sharedBrowser]);
  documentTabsRef.current = (artifactId: string) => documentTabs(artifactId);
  const [unsavedAsk, setUnsavedAsk] = useState<{ name: string; certain: boolean; answer: (go: boolean) => void } | null>(null);
  /** The tabs (in every pane) showing a document, alone or beside its conversation. */
  const documentTabs = (artifactId: string) => layoutRef.current.panes.flatMap((pane) => tabsOf(pane)
    .filter((tab) => viewDocument(tab.view) === artifactId).map((tab) => ({ pane, tab })));
  const [systemTrashDoc, setSystemTrashDoc] = useState<Artifact | null>(null);
  const [refusedTrash, setRefusedTrash] = useState<{ artifact: Artifact; reason: string } | null>(null);
  async function removeDoc(artifact: Artifact, action: "trash" | "unlisted" | "system-trash"): Promise<void> {
    if (!api) return;
    try {
      const result = await removeAfterSaving(editors.current.states(artifact.id),
        (certain) => new Promise<boolean>((answer) => setUnsavedAsk({ name: artifact.name, certain, answer })),
        () => leaveEditors(documentTabs(artifact.id).flatMap(({ tab }) => (leaveGuards.current[tab.id] ? [() => leaveGuards.current[tab.id]!()] : []))),
        () => api.removeDocument(artifact.id, action));
      if (result === "cancelled") return;
      setToast({
        text: result.removed?.systemTrash ? "원본 파일을 시스템 휴지통으로 옮겼습니다." : result.removed?.kind === "trash" ? "문서를 앱 휴지통으로 옮겼습니다" : "목록에서 뺐습니다. 파일은 그대로입니다",
        ...(result.removed?.systemTrash ? {} : { action: { label: "되돌리기", run: () => void restoreDocument(artifact.id).catch(fail) } }),
      });
    } catch (error) {
      if (action === "trash" && error instanceof ApiRequestError && error.code === "removal_changed") return setRefusedTrash({ artifact, reason: error.message });
      fail(error);
    }
  }

  function openWorkNow(target: Work) {
    // The session that needs the user: 확인 필요 › 오류 › 새 답 › the one looked at last (entry.ts),
    // shown at once (no other session flashes by and gets marked read).
    const latest = state.works[target.id] ?? target;
    const chosen = sessionToOpen(state, latest);
    // A detached window stays one window: it switches to that session.
    if (single) {
      if (chosen) actions.selectSession(latest, chosen);
      return;
    }
    panesRef.current.focusIfShown(chosen ? `session:${chosen.id}` : `work:${latest.id}`);
    navigateTo({ workId: target.id, sessionId: chosen?.id ?? null, view: { kind: "work" } }, () => {
      if (chosen && becomesActive(latest, chosen)) {
        dispatch({ type: "focus", work: latest, session: chosen });
        void api?.updateWork(latest.id, { activeSessionId: chosen.id }).catch(fail);
      }
    });
  }

  const move = useCallback(
    (next: Move) => {
      if (!api) return;
      // A project or folder moved into a folded folder (Alt+↑/↓, a drag in the tree) stays in sight.
      if (next.kind === "work" && next.folderId) setSidebarPending({ reveal: next.id, unfold: next.folderId });
      if (next.kind === "folder" && next.parentId) setSidebarPending({ reveal: next.id, unfold: next.parentId });
      const request =
        next.kind === "folder"
          ? api.updateFolder(next.id, { parentId: next.parentId, sort: next.sort })
          : next.kind === "work"
            ? api.updateWork(next.id, { folderId: next.folderId, sort: next.sort })
            : api.updateSession(next.id, { sort: next.sort });
      void request.catch(fail);
    },
    [api, fail],
  );

  /** Skin 2 · B: a browser page as tab content (one tab per page: `browser:<pageId>`). */
  const pageContent = (page: { pageId: string; workId: string; sessionId: string | null }): PaneContent<View> => ({ view: { kind: "browser", pageId: page.pageId }, workId: page.workId, sessionId: page.sessionId });
  const focusedTab = activeTab(focusedPane(layout));
  const webRows: WebRowActions = {
    pages: browserState.pages, closedPages: browserState.closedPages ?? [],
    currentId: focusedTab.view.kind === "browser" ? contentKey(focusedTab) : null,
    open: (item) => {
      const page = item.pageId ? browserState.pages.find((entry) => entry.pageId === item.pageId && entry.status !== "closed") : undefined;
      if (!page || !item.id.startsWith("browser:")) {
        if (item.agent) { openSession(item.agent); chosen(); }
        return;
      }
      chosen();
      void sharedBrowser.releaseHeld(page.pageId, true);
      navigateTo(pageContent(page), () => sharedBrowser.focusPage(page.pageId));
    },
    reopen: (item) => {
      if (!item.pageId) return;
      chosen();
      void sharedBrowser.reopen(item.pageId).then((page) => navigateTo(pageContent(page), () => sharedBrowser.focusPage(page.pageId))).catch(fail);
    },
    close: (item) => {
      if (!item.pageId) return;
      const shown = findTab(layoutRef.current, `browser:${item.pageId}`);
      if (shown) closeTabNow(shown.pane.id, shown.tab.id);
      else void sharedBrowser.close(item.pageId).catch(fail);
    },
    forget: (item) => { if (item.pageId) void sharedBrowser.forget(item.pageId).catch(fail); },
    openAgent: (item) => { if (item.agent) { openSession(item.agent); chosen(); } },
    create: (owner) => { chosen(); void openBrowserRef.current(layoutRef.current.focus, { workId: owner.id }); },
  };
  // Laid over the work (a narrow window, the phone), the column leaves once an item is chosen — also
  // when it is the one already on screen (nothing else changes then, so the view's effect cannot close it).
  const chosen = () => {
    if (folding && fold.mode === "peek") fold.close();
    if (folding ? foldOverlay : compactShell) overlay.chosen();
  };
  /**
   * "문서 불러오기…" (the native chooser, many files) or files dropped from the computer onto the
   * project's 문서: each copied into the project folder by the gateway (never moved), then 변환.
   */
  const importDocuments = async (target: Work, dropped?: File[]) => {
    if (!api) return;
    try {
      let files: ImportedFile[] = [];
      if (dropped) {
        const wanted = dropped.filter((file) => IMPORTABLE.test(file.name));
        if (wanted.length < dropped.length) setToast({ kind: "error", text: "한글·워드·엑셀·PDF 파일만 불러옵니다. 다른 파일은 건너뛰었습니다." });
        const { send, line } = api.isRemote ? phoneUploads(wanted) : { send: wanted, line: null };
        if (line) setToast({ kind: "error", text: line });
        for (const file of send) files.push(...(await api.importUpload(target.id, file)).files);
      } else if ("__TAURI_INTERNALS__" in window) {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const picked = await open({ directory: false, multiple: true, defaultPath: target.cwd, title: "문서 불러오기", filters: [{ name: "한글·워드·엑셀·PDF", extensions: ["hwp", "hwpx", "docx", "xlsx", "xls", "pdf"] }] });
        const paths = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
        if (!paths.length) return;
        files = (await api.importDocuments(target.id, paths)).files;
      } else {
        // A browser page (a phone joined to the PC) has no native chooser: the page's own file picker.
        const input = Object.assign(document.createElement("input"), { type: "file", multiple: true, accept: ".hwp,.hwpx,.docx,.xlsx,.xls,.pdf" });
        const chosen = await new Promise<File[]>((done) => { input.onchange = () => done(Array.from(input.files ?? [])); input.click(); });
        // A phone sends at most 25 MB a file (the device channel's limit); the rest is said in one line.
        const { send, line } = phoneUploads(chosen);
        if (line) setToast({ kind: "error", text: line });
        for (const file of send) files.push(...(await api.importUpload(target.id, file)).files);
      }
      if (files.length) setImporting({ workId: target.id, files });
    } catch (error) { fail(error); }
  };

  const sidebarActions: SidebarActions = {
    // A web page is the PC's browser: a phone gets no 「…」에 새 웹 페이지 (nor its rows).
    web: api?.isRemote ? undefined : webRows,
    closeWebTab: session => { if (session.pageAgent) void sharedBrowser.close(session.pageAgent.pageId).catch(fail); },
    openSession: (session) => { openSession(session); chosen(); },
    openWork: (target) => { actions.openProject(target); chosen(); },
    startTeam: api?.isRemote ? undefined : (target) => { startCreatorRef.current({ entrance: "team", work: target }); chosen(); },
    startExpert: api?.isRemote ? undefined : (input) => { startExpertRef.current(input); chosen(); },
    openDoc: (artifact: Artifact) => { docActions.openArtifact(artifact.id); chosen(); },
    docRemoval: (artifact) => api ? api.documentRemoval(artifact.id) : Promise.reject(new Error("연결되지 않았습니다.")),
    // The pane's session names the AI; the document view draws that one (also when already open)
    // and opens its conversation.
    // Like every other choice in the laid-over column, opening a document with its AI closes the column (fix 1:
    // on a phone, a document already on screen with its AI left the column open over it).
    openDocAgent: (...args: Parameters<typeof entries.documentRow>) => { const result = entries.documentRow(...args); chosen(); return result; },
    newSession: ({ folderId, work: owner, provider }) => {
      if (owner) void actions.newSession(owner, provider ?? engine).then(session => { if (session) actions.selectSession(owner, session); });
      else startNew(folderId ?? null);
    },
    creationMenu: (owner, x, y, folderId, options) => setContextMenu(creationMenu(layoutRef.current.focus, owner, x, y, folderId, options?.leadProject === true)),
    ...(api && !api.isRemote ? { docSort: (scope: DocSortScope) => setDocSort(scope) } : {}),
    createFolder: async (name, parentId) => {
      await api?.createFolder(name, parentId).catch(fail);
    },
    rename: (target, name) => {
      if (!api) return;
      const request =
        target.kind === "folder" ? api.updateFolder(target.id, { name }) : target.kind === "work" ? api.updateWork(target.id, { title: name }) : api.updateSession(target.id, { purpose: name });
      void request.catch(fail);
    },
    move,
    menuFor,
    openMenu: setContextMenu,
    refreshUsage: () => api?.refreshProviders().catch(fail) ?? Promise.resolve(),
    openHome: () => startNew(null),
    newPage,
    newSubpage: (artifact) => void pkmHandle.current?.client.subpage(artifact.id, "").then(revealPage).catch(fail),
    sessionPage: (session, target) =>
      void pkmHandle.current?.client
        .sessionPage(session.id, target.id)
        .then((page) => setToast({ text: `「${target.title}」에 대화 기록 페이지를 만들었습니다: ${page.name}`, action: { label: "열기", run: () => revealPage(page) } }))
        .catch(fail),
    archive,
    openSearch: () => setPaletteOpen("palette"),
    openArchive: () => { setView({ kind: "archive" }); chosen(); },
    linkSessions: (pair) => linkApi.openDialog(pair.map((session) => session.id)),
    importConversations: () => setImportOpen(true),
    importDocuments: (target, files) => void importDocuments(target, files),
    openRight: single ? undefined : (item) => placeItem(item, "right"),
    // N1: a project chosen in the list brings back the tab the person had open in it (the focused
    // pane's most recent, else another pane's), else its project note. Nothing else moves or stops.
    chooseProject: (target) => {
      const found = lastTabOf(layoutRef.current, target.id);
      overlay.keepOpen(projectChoiceMoves({ focusedTabId, focusedWorkId: workId, viewKind: view.kind }, target.id, found ? found.tab.id : null));
      if (found) selectTabNow(found.pane.id, found.tab.id);
      else actions.openProject(target);
    },
    openNotifications: () => setAttentionOpen(true),
    openTasks: () => setTaskPanelOpen(true),
    // 활동 › 기록: a line opens its conversation at that point (as a search hit or a notice does).
    openSessionAt: (session, itemId) => { openSession(session); setFocusItem({ sessionId: session.id, itemId, nonce: Date.now() }); chosen(); },
    // The existing home views (HomeModes "프로젝트" board/table, "흐름" calendar), opened in the centre.
    openHomeView: (mode) => { savePrefs({ homeMode: mode }); startNew(null); },
  };

  const visibleLink = visibleSession ? linkOfSession(state, visibleSession.id) : null;
  const paletteCommands: PaletteCommand[] = [
    // A detached window stays on its session: no home, no new session there.
    ...(single
      ? []
      : [
          { id: "new", label: "새로 만들기", icon: "plus" as const, hint: shortcuts.newWork, run: () => openCreate.current() },
          // One name for the place (the rail, the page, the tab, the bar): 지금; "홈" still finds it.
          { id: "home", label: "지금", aliases: ["홈"], icon: "home" as const, run: () => startNew(null) },
        ]),
    ...(visibleSession
      ? [
          { id: "export-work", label: "지금 대화를 마크다운으로 저장 (작업 폴더)", icon: "markdown" as const, run: () => void exportSession(visibleSession, "work") },
          { id: "export-copy", label: "지금 대화를 마크다운으로 복사", icon: "copy" as const, run: () => void exportSession(visibleSession, "text") },
          ...(single || api?.isRemote
            ? []
            : [{ id: "detach", label: "지금 대화를 새 창으로 떼어 내기", icon: "openNew" as const, run: () => detachSessionWindow(visibleSession) }]),
        ]
      : []),
    visibleLink
      ? { id: "link-view", label: `주고받은 내용 보기 (대화 잇기 ${hopsText(visibleLink)})`, icon: "link" as const, run: () => linkApi.openView(visibleLink.id) }
      : { id: "link", label: "다른 대화와 잇기… (두 대화가 답을 주고받습니다)", icon: "link" as const, run: () => linkApi.openDialog(visibleSession ? [visibleSession.id] : []) },
    ...(single ? [] : [{ id: "import", label: "다른 곳의 대화 가져오기 (터미널·다른 앱의 Claude Code·Codex)", icon: "restore" as const, run: () => setImportOpen(true) }]),
    { id: "archive", label: "보관함 열기", icon: "archive", run: () => setView({ kind: "archive" }) },
    { id: "sidebar", label: sidebarOpen ? "사이드바 숨기기" : "사이드바 보이기", icon: "sidebar", run: toggleSidebar },
    { id: "theme", label: focusedTheme === "dark" ? "라이트 화면으로" : "다크 화면으로", icon: focusedTheme === "dark" ? "sun" : "moon", run: () => savePrefs({ theme: focusedTheme === "dark" ? "light" : "dark" }) },
    { id: "appearance", label: "엔진 외형 설정", icon: "palette", run: () => appearanceApi.openSettings() },
    { id: "settings", label: "설정", icon: "settings", run: () => { setSettingsListFirst(true); setSettingsAt(readSettingsSection(prefsRef.current.settingsSection)); } },
    { id: "integrations", label: "MCP·스킬 보기", icon: "tool", run: () => setIntegrationsOpen(true) },
    ...(api && !api.isRemote ? [{ id: "connections-settings", label: "연결 보기 (내 MCP 서버, 계정 커넥터)", icon: "key" as const, run: () => { setSettingsListFirst(false); setSettingsAt("connections"); } }] : []),
    { id: "office-settings", label: "문서 AI 설정", icon: "tool", run: () => setOfficeSettingsOpen(true) },
    { id: "dropbox", label: "Dropbox 폴더 연결", icon: "folder", run: () => setDropboxOpen(true) },
    { id: "office-import", label: "이음오피스 설정 가져오기", icon: "folder", run: () => setOfficeImportOpen(true) },
    { id: "office-knowledge", label: "지식베이스", icon: "tool", run: () => openKnowledge() },
    { id: "connections", label: "더 보기 메뉴", icon: "dots", run: () => setMenuOpen(true) },
    { id: "onboarding", label: "처음 안내 다시 보기", icon: "eye", run: () => setOnboardingAgain(true) },
  ];


  // ── two panes: what each shows, opening on a side, focus, close, swap (panes.ts, Panes.tsx) ──
  const pkmKey = (target: PkmTarget) => (target.kind === "vault" || target.kind === "note" ? `${target.kind}:${target.path}` : `cards-${target.kind}:${target.id}`);
  /** What a pane shows, as keys: the same conversation or document is never in both panes. */
  const keysOf = (pane: Pane<View>): string[] => {
    const at = pane.view;
    if (at.kind === "work") {
      const shown = sessionIn(pane);
      const beside = besideOf(at);
      return [...(shown ? [`session:${shown.id}`] : pane.workId ? [`work:${pane.workId}`] : []), ...(beside ? [beside.kind === "document" ? `doc:${beside.artifactId}` : `browser:${beside.pageId}`] : [])];
    }
    if (at.kind === "document") return [`doc:${at.artifactId}`];
    if (at.kind === "presentation") return [`presentation:${at.id}`];
    if (at.kind === "project") return [`project:${at.workId}`];
    if (at.kind === "terminal") return [`terminal:${at.terminalId}`];
    if (at.kind === "browser") return [`browser:${at.pageId}`];
    if (at.kind === "pkm") return [pkmKey(at.target)];
    if (at.kind === "archive") return ["archive"];
    return [`home:${at.folderId ?? ""}`];
  };
  const itemKey = (item: PaneItem): string => {
    if (item.kind === "session" && state.sessions[item.id]?.pageAgent && !state.sessions[item.id]?.archivedAt) return `browser:${state.sessions[item.id]!.pageAgent!.pageId}`;
    if (item.kind === "session" && state.sessions[item.id]?.documentAgent) return `doc:${state.sessions[item.id]!.documentAgent!.artifactId}`;
    if (item.kind === "work") {
      const owner = state.works[item.id];
      const chosen = owner ? sessionToOpen(state, owner) : null;
      return chosen ? `session:${chosen.id}` : `work:${item.id}`;
    }
    if (item.kind === "note" || item.kind === "vault") return pkmKey({ kind: item.kind, path: item.path });
    if (item.kind === "folder") return pkmKey({ kind: "folder", id: item.id });
    return `${item.kind}:${item.id}`;
  };
  const showsItem = (item: PaneItem) => {
    const key = itemKey(item);
    return (pane: Pane<View>) => keysOf(pane).includes(key);
  };
  /** What a pane opened for an item shows. */
  const contentOf = (item: PaneItem): PaneContent<View> | null => {
    if (item.kind === "session") {
      // The opener's route: a live document AI beside its document, an archived one as itself.
      const session = state.sessions[item.id];
      return session ? sessionRoute(session, (artifactId) => Boolean(state.artifacts[artifactId])).content : null;
    }
    if (item.kind === "work") {
      const owner = state.works[item.id];
      return owner ? { view: { kind: "work" }, workId: owner.id, sessionId: sessionToOpen(state, owner)?.id ?? null } : null;
    }
    if (item.kind === "doc") {
      const artifact = state.artifacts[item.id];
      return artifact ? { view: { kind: "document", artifactId: artifact.id, proposalId: null }, workId: artifact.workId, sessionId: null } : null;
    }
    if (item.kind === "project") return state.works[item.id] ? { view: { kind: "project", workId: item.id }, workId: item.id, sessionId: null } : null;
    if (item.kind === "note" || item.kind === "vault") return { view: { kind: "pkm", target: { kind: item.kind, path: item.path, ...(item.kind === "note" ? { location: item.location } : {}) } }, workId: null, sessionId: null };
    if (item.kind === "folder") return { view: { kind: "pkm", target: { kind: "folder", id: item.id } }, workId: null, sessionId: null };
    return null;
  };
  /** The session a pane taking the focus shows becomes its work's active one, as opening it does. */
  const showSessionOf = (ownerId: string | null, sessionId: string | null) => {
    const owner = ownerId ? state.works[ownerId] : undefined;
    const session = sessionId ? state.sessions[sessionId] : undefined;
    if (owner && session && becomesActive(owner, session)) {
      dispatch({ type: "focus", work: owner, session });
      void api?.updateWork(owner.id, { activeSessionId: session.id }).catch(fail);
    }
    if (ownerId && !single) localStorage.setItem(LAST_WORK_KEY, ownerId);
  };
  const flushEditors = async () => { await Promise.all(Object.values(leaveGuards.current).filter((guard) => !!guard).map((guard) => guard())); };
  const persistCurrentLayout = async () => {
    if (!layoutPersistence || !layoutReady || single) return;
    window.clearTimeout(layoutSaveTimer.current);
    const key = layoutScopeRef.current;
    try { await layoutPersistence.write(key, { version: 2, ...layoutRef.current, ...(parkedTabs.current.length ? { parked: parkedTabs.current } : {}) }); }
    catch (error) { setLayoutProblem({ key, message: error instanceof Error ? error.message : String(error) }); throw error; }
  };
  openWorkspaceRef.current = async (workspace) => {
    if (!api || !layoutPersistence || !layoutReady || layoutSwitching.current) return false;
    const key = workspace?.id ?? GLOBAL_LAYOUT;
    // A remote client keeps its one device record (skin 2 · B): a workspace chosen there opens its conversation.
    if (key === layoutScopeRef.current && !api.isRemote) return true;
    layoutSwitching.current = true;
    try {
      await flushEditors();
      if (single || api.isRemote) {
        if (!workspace) return false;
        const owner = stateRef.current.works[workspace.workId];
        if (!owner || workspace.removedAt || workspace.archivedAt) return false;
        const chosen = Object.values(stateRef.current.sessions).filter((entry) => entry.workspaceId === workspace.id && !entry.archivedAt).sort((a, b) => b.updatedAt - a.updatedAt)[0]
          ?? await api.createSession(owner.id, engine, { workspaceId: workspace.id });
        actions.selectSession(owner, chosen);
        return true;
      }
      await persistCurrentLayout();
      const record = await layoutPersistence.read(key);
      let fallback = singleLayout<View>({ kind: "new", folderId: null }, null);
      if (workspace && !record) {
        const owner = stateRef.current.works[workspace.workId];
        if (!owner || workspace.removedAt || workspace.archivedAt) throw new Error("이 작업 폴더를 열 수 없습니다. 먼저 보관 상태와 폴더를 확인해 주세요.");
        const candidates = Object.values(stateRef.current.sessions).filter((entry) => entry.workspaceId === workspace.id && !entry.archivedAt).sort((a, b) => b.updatedAt - a.updatedAt);
        const chosen = candidates[0] ?? await api.createSession(owner.id, engine, { workspaceId: workspace.id });
        dispatch({ type: "focus", work: owner, session: chosen });
        fallback = { ...singleLayout<View>({ kind: "work" }, owner.id), panes: [{ id: "a", view: { kind: "work" }, workId: owner.id, sessionId: chosen.id }] };
      }
      const restored = restoreWorkspaceLayout(record?.layout, fallback);
      layoutScopeRef.current = key; setLayoutScope(key); layoutSaved.current = "";
      updateLayout(() => restored, true);
      const focused = focusedPane(restored);
      showSessionOf(focused.workId, focused.sessionId);
      savePrefs({ layoutScope: key, paneLayout: undefined });
      setLayoutProblem(null);
      return true;
    } catch (error) { fail(error); return false; }
    finally { layoutSwitching.current = false; }
  };
  const resolveLayoutProblem = async (keepLocal: boolean) => {
    if (!layoutProblem || !layoutPersistence || layoutSwitching.current) return;
    layoutSwitching.current = true;
    window.clearTimeout(layoutSaveTimer.current);
    try {
      if (!keepLocal) await flushEditors();
      const key = layoutProblem.key;
      const record = await layoutPersistence.read(key);
      if (keepLocal && layoutReady) await layoutPersistence.write(key, { version: 2, ...layoutRef.current, ...(parkedTabs.current.length ? { parked: parkedTabs.current } : {}) });
      else {
        const restored = restoreWorkspaceLayout(record?.layout ?? prefsRef.current.paneLayout, singleLayout<View>({ kind: "new", folderId: null }, null));
        layoutScopeRef.current = key; setLayoutScope(key); layoutSaved.current = "";
        updateLayout(() => restored, true); setLayoutReady(true);
      }
      savePrefs({ layoutScope: key, paneLayout: undefined });
      setLayoutProblem(null);
    } catch (error) { setLayoutProblem({ key: layoutProblem.key, message: error instanceof Error ? error.message : String(error) }); }
    finally { layoutSwitching.current = false; }
  };
  /** The conversation the focused pane keeps showing once it loses the focus. */
  const keptOf = (pane: Pane<View>) => (pane.view.kind === "work" ? (sessionIn(pane)?.id ?? null) : null);
  const focusPaneNow = (id: PaneId) => {
    const current = layoutRef.current;
    const target = paneById(current, id);
    if (current.focus === id || !target) return;
    updateLayout((latest) => focusPane(latest, id, keptOf(focusedPane(current))));
    showSessionOf(target.workId, target.sessionId);
  };
  // ⋯ › 단축키 "다른 칸으로": the keyboard handler above calls the current one (false: one pane).
  focusOtherPane.current = () => {
    const other = otherPane(drawnLayout(layoutRef.current, scopeAll.current));
    if (!other) return false;
    focusPaneNow(other.id);
    return true;
  };
  /** Already shown in the other pane: the focus goes there (true). */
  const focusIfShown = (key: string) => {
    const existing = findTab(layoutRef.current, key);
    if (existing) {
      selectTabNow(existing.pane.id, existing.tab.id);
      return true;
    }
    // Beside the conversation on screen in the focused pane: it is shown already.
    if (keysOf(focusedPane(layoutRef.current)).includes(key)) return true;
    const id = shownElsewhere(layoutRef.current, (pane) => keysOf(pane).includes(key));
    if (id) focusPaneNow(id);
    return id !== null;
  };
  /** The document on screen dragged to a side of its only pane: it moves there, its conversation stays beside. */
  const movesOut = (current: Layout<View>, item: PaneItem) => {
    const only = current.panes.length === 1 ? current.panes[0]! : null;
    return Boolean(only && item.kind === "doc" && only.view.kind === "document" && only.view.artifactId === item.id && only.workId);
  };
  const effectOf = (item: PaneItem, target: PaneTarget) => item.kind === "tab" ? "swap" : (target.side !== "center" && movesOut(layoutRef.current, item) ? "split" : effectAt(layoutRef.current, target, showsItem(item)));
  const placeItemAt = (item: PaneItem, target: PaneTarget) => {
    // 오른쪽에 열기 / a drag places without going through the desk: still the person's choice.
    navigated.current = true;
    if (item.kind === "tab") {
      const source = layoutRef.current.panes.flatMap(tabsOf).find((tab) => tab.id === item.id);
      const run = () => updateLayout((current) => moveTab(current, item.id, target, target.tabIndex));
      if (source && target.side === "center") afterLeaving(target.paneId, source.view, run, item.id);
      else run();
      return;
    }
    const content = single ? null : contentOf(item);
    if (!content) return;
    const current = layoutRef.current;
    // A document beside a conversation is not opened a second time by dragging it: the app goes to it.
    const besideHolder = item.kind === "doc" ? viewsOfDocument(current, item.id).find((holder) => holder.beside) : undefined;
    if (besideHolder) { selectTabNow(besideHolder.paneId, besideHolder.tabId); return; }
    const existingTab = findTab(current, contentKey(content));
    // A document AI placed in a pane has its conversation brought out there, as when it is opened.
    const placed = item.kind === "session" ? state.sessions[item.id] : undefined;
    const reveal = placed ? sessionRoute(placed, (artifactId) => Boolean(state.artifacts[artifactId])).reveal : null;
    const askReveal = () => { if (reveal) setRevealAgents((latest) => ({ ...latest, [reveal.artifactId]: { sessionId: reveal.sessionId } })); };
    if (existingTab) {
      updateLayout((latest) => {
        const moved = moveTab(latest, existingTab.tab.id, target, target.tabIndex);
        const holder = reveal ? findTab(moved, contentKey(content)) : null;
        // Its document's tab names this AI once it is the one on screen there.
        return holder && activeTab(holder.pane).id === holder.tab.id ? setPane(moved, holder.pane.id, content) : moved;
      });
      showSessionOf(content.workId, content.sessionId);
      askReveal();
      return;
    }
    const shows = showsItem(item);
    const leaving = focusedPane(current);
    const conversation = target.side !== "center" && movesOut(current, item);
    const effect = conversation ? "split" : effectAt(current, target, shows);
    const holder = current.panes.find(shows);
    const shown = holder ? { workId: holder.workId, sessionId: sessionIn(holder)?.id ?? holder.sessionId } : content;
    // The document dragged out of its only pane leaves its conversation behind in that pane.
    const unsplit: View | null = conversation ? { kind: "work" } : null;
    const keep = conversation ? (sessionIn(leaving)?.id ?? null) : keptOf(leaving);
    const run = () => {
      updateLayout((latest) => placeAt(unsplit ? setPane(latest, leaving.id, { view: unsplit }) : latest, content, target, keep, shows));
      if (shown) showSessionOf(shown.workId, shown.sessionId);
      askReveal();
    };
    if (effect === "replace") afterLeaving(target.paneId, content.view, run);
    else if (unsplit) afterLeaving(leaving.id, unsplit, run);
    else run();
  };
  const placeItem = (item: PaneItem, side: Side) => placeItemAt(item, { paneId: layoutRef.current.focus, side });
  const splitPaneNow = (id: PaneId, side: Side) => {
    if (single) return;
    const current = layoutRef.current;
    if (current.panes.length >= MAX_PANES) return setToast(failure(`한 창에는 최대 ${MAX_PANES}칸을 열 수 있습니다.`));
    const source = paneById(current, id);
    if (source?.view.kind === "terminal" && api) {
      void api.createTerminal(source.view.workspaceId, { requestId: crypto.randomUUID() }).then((entry) => {
        updateLayout((latest) => paneById(latest, id) ? splitPane(latest, id, side, { view: { kind: "terminal", terminalId: entry.id, workspaceId: entry.workspaceId, label: entry.label }, workId: entry.workId, sessionId: null }, keptOf(focusedPane(latest))) : latest);
      }).catch(fail);
      return;
    }
    updateLayout((latest) => splitPane(latest, id, side, { view: { kind: "new", folderId: null }, workId: null, sessionId: null }, keptOf(focusedPane(current))));
  };
  /** What a tab's × runs first: its view's leave guard — or, for a web page asleep (no view of it is mounted), the closing of its record. */
  const closeGuardOf = (tab: PaneTab<View>) => leaveGuards.current[tab.id] ?? (tab.view.kind === "browser" ? (() => { const { pageId } = tab.view; return async (reason?: "close" | "discard") => { if (reason === "close") await sharedBrowser.closeResting(pageId); }; })() : undefined);
  const closePaneNow = (id: PaneId) => {
    const current = layoutRef.current;
    if (current.panes.length < 2) return;
    const next = closePane(current, id);
    const rest = focusedPane(next);
    const previous = paneById(current, rest.id);
    const guards = tabsOf(paneById(current, id)!).map(closeGuardOf).filter((guard) => !!guard);
    leaveGate.current.run(id, async () => { await Promise.all(guards.map((guard) => guard("close"))); }, () => {
      updateLayout((latest) => closePane(latest, id));
      if (rest.id !== current.focus && previous) showSessionOf(previous.workId, previous.sessionId);
    }, fail, `close-group:${id}`);
  };
  const selectTabNow = (paneId: string, tabId: string, then?: () => void, focusWeb = false) => {
    const group = paneById(layoutRef.current, paneId);
    const tab = group && tabsOf(group).find((entry) => entry.id === tabId);
    if (!tab) return;
    afterLeaving(paneId, tab.view, () => {
      updateLayout((current) => activateTab(current, paneId, tabId));
      if (focusWeb && tab.view.kind === "browser") sharedBrowser.focusPage(tab.view.pageId);
      showSessionOf(tab.workId, tab.sessionId);
      then?.();
    }, tabId);
  };
  selectTabRef.current = selectTabNow;
  const closeTabNow = (paneId: string, tabId: string) => {
    const tab = layoutRef.current.panes.flatMap(tabsOf).find((entry) => entry.id === tabId);
    const guard = tab ? closeGuardOf(tab) : leaveGuards.current[tabId];
    leaveGate.current.run(paneId, guard ? () => guard("close") : null, () => {
      updateLayout((current) => closeTab(current, paneId, tabId, { view: { kind: "new", folderId: null }, workId: null, sessionId: null }));
    }, fail, tabId);
  };
  panesRef.current = { focusIfShown, placeItem };
  const paneActions = useMemo<PaneActions>(() => ({ openBeside: (item) => panesRef.current.placeItem(item, "right") }), []);
  /** A pane's header: what it shows, and what dragging the header carries. */
  /** An answer that landed off screen, until it is looked at. */
  const unseenAnswer = (session: Session | undefined) => Boolean(session && unseen.has(session.id) && !isWorking(session));
  const paneHead = (pane: Pane<View>): PaneHead => {
    const at = pane.view;
    if (at.kind === "presentation") return { title: `${state.artifacts[at.artifactId]?.name ?? "HTML"} · 발표`, icon: <FormatBadge format="html" />, item: null };
    const owner = pane.workId ? state.works[pane.workId] : undefined;
    const artifact = at.kind === "document" ? state.artifacts[at.artifactId] : undefined;
    if (artifact) {
      const agent = Object.values(state.sessions).filter(entry => entry.documentAgent?.artifactId === artifact.id && !entry.archivedAt).sort((a, b) => b.createdAt - a.createdAt)[0];
      return { project: owner?.title, kindLabel: "문서", title: artifact.name, icon: <FormatBadge format={artifact.format} />, hint: artifact.path, unseen: unseenAnswer(agent), state: agent ? rowState(agent) : null, item: { kind: "doc", id: artifact.id } };
    }
    if (at.kind === "work" && owner) {
      const shown = sessionIn(pane);
      return {
        title: shown?.purpose ?? owner.title,
        project: owner.title, kindLabel: shown?.pageAgent ? "웹 AI" : shown?.documentAgent ? "문서 AI" : "대화", status: shown ? statusText(shown) : undefined, unseen: unseenAnswer(shown), state: shown ? rowState(shown) : null,
        icon: shown ? <EngineMark provider={shown.provider} size={14} /> : <ItemIcon kind="project" size={14} />,
        hint: owner.cwd,
        item: shown ? { kind: "session", id: shown.id } : { kind: "work", id: owner.id },
      };
    }
    if (at.kind === "project") return { kindLabel: state.works[at.workId]?.expertHome ? "전문가" : "프로젝트", title: state.works[at.workId]?.title ?? "프로젝트", icon: <ItemIcon kind="project" size={14} />, item: { kind: "project", id: at.workId } };
    if (at.kind === "terminal") return { project: owner?.title, kindLabel: "터미널", title: at.label, icon: <Icon name="terminal" size={14} />, hint: state.workspaces[at.workspaceId]?.cwd, item: null };
    if (at.kind === "browser") {
      const page = browserState.pages.find(entry => entry.pageId === at.pageId);
      return { project: owner?.title, kindLabel: "웹", title: page?.title || "웹 탭", icon: <ItemIcon kind="web" size={14} />, hint: page?.url, unseen: unseenAnswer(sessionIn(pane)), state: sessionIn(pane) ? rowState(sessionIn(pane)!) : null, item: null };
    }
    if (at.kind === "pkm") {
      const target = at.target;
      const viewName = target.kind === "view" ? pkmHandle.current?.pkmState?.views.find((entry) => entry.id === target.id)?.name : null;
      return {
        title: pkmTitle(state, target, pkmHandle.current?.tree?.status.name ?? null, viewName),
        icon: <Icon name={target.kind === "note" ? "book" : target.kind === "vault" || target.kind === "folder" ? "folder" : "grid"} size={14} />,
        hint: target.kind === "note" || target.kind === "vault" ? target.path : undefined,
        item: target.kind === "note" || target.kind === "vault" ? { kind: target.kind, path: target.path } : target.kind === "folder" ? { kind: "folder", id: target.id } : null,
      };
    }
    if (at.kind === "archive") return { title: "보관함", icon: <Icon name="archive" size={14} />, item: null };
    // A project's empty pane (made by a split or a 화면 배치 preset inside it) is not home.
    if (at.kind === "new" && at.project) return { title: "빈 칸", icon: <Icon name="grid" size={14} />, hint: "이 프로젝트의 빈 칸: 여기에 대화나 문서를 엽니다", item: null, home: true };
    return { title: at.kind === "new" && at.folderId ? "새 작업" : "지금", icon: <Icon name="home" size={14} />, item: null, home: !(at.kind === "new" && at.folderId) };
  };

  useEffect(() => {
    if (!layoutReady || single || !sharedBrowser.available || layoutSwitching.current) return;
    const pages = browserState.pages.filter(page => page.agentSessionId && page.driverId === sharedBrowser.driverId && page.status === "ready" && !seenAgentPages.current.has(page.pageId));
    if (!pages.length) return;
    updateLayout(current => {
      let next = current;
      for (const page of pages) {
        const key = `browser:${page.pageId}`;
        if (!findTab(next, key) && !viewsOfPage(next, page.pageId).length) {
          const owner = next.panes.find(pane => tabsOf(pane).some(tab => tab.view.kind === "work" && tab.sessionId === page.agentSessionId));
          next = addBackgroundTab(next, owner?.id ?? next.focus, { view: { kind: "browser", pageId: page.pageId }, workId: page.workId, sessionId: page.sessionId });
        }
        // Keep a deliberate user close final; polling must not reopen an already offered page.
        if (findTab(next, key)) seenAgentPages.current.add(page.pageId);
      }
      return next;
    });
  }, [browserState.pages, sharedBrowser, layoutReady, single, layout, updateLayout]);

  useEffect(() => {
    const latest = browserState.pages.reduce<(typeof browserState.pages)[number] | null>((found, page) => (page.native?.interactionAt ?? 0) > (found?.native?.interactionAt ?? 0) ? page : found, null);
    const at = latest?.native?.interactionAt ?? 0;
    if (!latest || at <= lastNativeInteraction.current) return;
    lastNativeInteraction.current = at;
    if (at <= lastDomInteraction.current) return;
    const found = findTab(layoutRef.current, `browser:${latest.pageId}`);
    if (found && (layoutRef.current.focus !== found.pane.id || activeTab(found.pane).id !== found.tab.id)) updateLayout(current => activateTab(current, found.pane.id, found.tab.id));
    // Keep focus inside the native page: only the surrounding pane selection changes.
  }, [browserState.pages, updateLayout]);

  if (!api) {
    return (
      <div className="fatal">
        <h1>Achmage Workbench</h1>
        <p>앱 내부 연결 정보가 없습니다. 데스크톱 앱에서 다시 열어 주세요.</p>
      </div>
    );
  }

  const showStart = startScreen;
  // The first-run wizard sets up engines on THIS PC; a phone joined to a PC never sees it (M01: it landed there).
  const onboardingUp = Boolean(state.ready && api && !api.isRemote && (prefs.onboarding !== "done" || onboardingAgain));
  // (N1: the brand mark lives on the rail; the top bar keeps it only in a window of its own.)
  /** A work's open documents as tabs, in a pane. */
  // The conversation, alone or beside a document ("나란히"). A detached window shows its own
  // session, whichever one the work has in front elsewhere; so does a pane without the focus.
  const workView = (shown: Work, session: Session | undefined, pinned: boolean, paneTabs: ReactNode, ids: string[], modes: ModeProps, docModes?: DocModes) => (
    <WorkView
      api={api!}
      onToast={setToast}
      state={state}
      work={session && (pinned || session.id !== shown.activeSessionId) ? { ...shown, activeSessionId: session.id } : shown}
      actions={actions}
      engine={engine}
      setEngine={setEngine}
      pickFile={inDesktop ? pickFileNative : null}
      tabs={paneTabs}
      openDocIds={ids}
      focusItem={focusItem && focusItem.sessionId === session?.id ? focusItem : null}
      onFocusDone={() => setFocusItem(null)}
      sidebarOpen={sidebarOpen}
      prefs={prefs}
      modes={{ ...modes, groupedTabs: !single }}
      pages={browserState.pages}
      docModes={docModes}
    />
  );
  /** Each pane wears its own engine's paper; the focused one the look in focus (and the one being edited). */
  const paneScope = (pane: Pane<View>, focused: boolean): PaneScope => {
    const owner = pane.workId ? state.works[pane.workId] : undefined;
    const shown = sessionIn(pane);
    const home = pane.view.kind === "new" || (pane.view.kind === "work" && !owner);
    const provider: Provider = focused ? focusedProvider : !home && shown ? shown.provider : engine;
    const theme = focused ? focusedTheme : engineTheme(appearance[provider], appTheme);
    const look = focused ? focusedLook : appearance[provider][theme];
    return { theme, bubble: look.bubble, frame: look.frame, glow: look.glow, style: lookStyle(look) };
  };
  /** What a pane shows: the focused one exactly as the main area always has; the other with its own work, session and tabs. */
  const paneView = (pane: Pane<View>, focused: boolean, split: boolean, tabId: string, tabActive: boolean): ReactNode => {
    const at = pane.view;
    const owner = focused ? work : pane.workId ? state.works[pane.workId] : undefined;
    const session = sessionIn(pane);
    const ids = focused ? openDocIds : docsOf(owner);
    const paneTabs = null;
    const pinned = focused ? Boolean(single) : true;
    const tabUi = tabsOf(pane).find((tab) => tab.id === tabId)?.ui;
    const start = at.kind === "new" || (at.kind === "work" && !owner);
    if (at.kind === "presentation") {
      const presentation = presentations.current.get(at.id);
      return presentation ? <iframe data-office-presentation={at.ownerTabId} title={`${presentation.title || "HTML"} 발표`} src={presentation.url} sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" allowFullScreen style={{ width: "100%", height: "100%", border: 0, display: "block" }} /> : null;
    }
    if (at.kind === "terminal") return <Suspense fallback={<LoadingView label="터미널을 여는 중…" shape="work" />}><TerminalView api={api} id={at.terminalId} focused={focused && tabActive} visible={tabActive && (!narrowPanes || focused)} uiState={tabUi} onUiState={uiOf[tabId]} onList={() => { const space = state.workspaces[at.workspaceId]; if (space) setTerminalWorkspace(space); }} /></Suspense>;
    const closeThisTab = () => updateLayout((current) => closeTab(current, pane.id, tabId, { view: { kind: "new", folderId: null }, workId: null, sessionId: null }));
    /** A web page: in a tab of its own with its AI beside it, or (`hosted`) beside a conversation. */
    const browserView = (pageId: string, hosted?: { onClose: () => void; onWide: () => void; over: boolean; back: string | null }) => (
      <BrowserView key={pageId} browser={sharedBrowser} api={api} state={state} pageId={pageId} visible={tabActive && (!narrowPanes || focused)} parentSessionId={owner ? activeOf(owner)?.id ?? null : null} actions={actions}
        engine={engine}
        hosted={hosted}
        onStart={(text, provider, choice) => {
          const page = sharedBrowser.getState().pages.find(page => page.pageId === pageId);
          return startWork(text, provider, null, null, choice, page ? { kind: "work", workId: page.workId } : { kind: "new" }, pane.id);
        }}
        onNew={target => setNewBrowser({ ...target, paneId: pane.id })}
        onOpenUrl={url => { const page = sharedBrowser.getState().pages.find(page => page.pageId === pageId); void openBrowserRef.current(pane.id, { workspaceId: page?.workspaceId, profileId: page?.profileId, url }); }}
        onNotify={setToast}
        onClosed={hosted ? () => updateLayout((current) => withoutCompanion(current, tabId)) : closeThisTab} onOpenSession={openSession} onLeaveGuard={guardOf[tabId]}
        onSessionMenu={(agent, x, y) => {
          const request = menuFor({ type: "session", id: agent.id, depth: 0, session: agent, work: state.works[agent.workId] }, x, y);
          if (request) setContextMenu(request);
        }}
        onTranscript={(sessionId, transcript) => dispatch({ type: "transcript", sessionId, transcript })}
        focusItem={!hosted && focusItem && state.sessions[focusItem.sessionId]?.pageAgent?.pageId === pageId ? focusItem : null} onFocusDone={() => setFocusItem(null)} />
    );
    if (at.kind === "browser" || (singleSession?.pageAgent && !singleSession.archivedAt && at.kind === "work")) return browserView(at.kind === "browser" ? at.pageId : singleSession!.pageAgent!.pageId);
    /** A document: in a tab of its own with its AI beside it, or (`hosted`) beside a conversation. */
    const documentView = (project: Work, artifactId: string, proposalId: string | null, shown: Session | null, hosted?: { onClose: () => void; onWide: () => void; onAgent: (agent: Session) => void; over: boolean; back: string | null }) => (
      <DocumentView
        key={artifactId}
        api={api}
        state={state}
        artifactId={artifactId}
        focusProposalId={proposalId}
        focusItem={!hosted && focusItem && state.sessions[focusItem.sessionId]?.documentAgent?.artifactId === artifactId ? focusItem : null}
        onFocusDone={() => setFocusItem(null)}
        work={project}
        session={shown}
        visible={tabActive && (!narrowPanes || focused)}
        tabs={paneTabs}
        openDocIds={ids}
        onLeaveGuard={guardOf[tabId]}
        onMcpClose={hosted ? () => updateLayout((current) => withoutCompanion(current, tabId)) : closeThisTab}
        // The conversation's tab keeps the conversation's place; a companion's view is not its to remember.
        uiState={hosted ? undefined : tabUi}
        onUiState={hosted ? undefined : uiOf[tabId]}
        onAgentDrawn={onAgentDrawn}
        onEditorHandle={onEditorHandle}
        revealAgent={hosted ? null : revealAgents[artifactId] ?? null}
        onRevealDone={onRevealDone}
        hosted={hosted}
        queued={actions.queued}
        onReview={reviewOf[tabId]}
        onRead={() => setWorkMode("read")}
        onBeside={hosted ? undefined : () => showBeside(pane.id, conversationOf(pane), { kind: "document", artifactId, proposalId: null })}
        onSessionMenu={(agent, x, y) => {
          const request = menuFor({ type: "session", id: agent.id, depth: 0, session: agent, work: project }, x, y);
          if (request) setContextMenu(request);
        }}
        onBack={() => {
          if (hosted) return hosted.onClose();
          const back = conversationOf(pane);
          if (back.sessionId !== pane.sessionId) navigateTo(back);
          else setViewOf(pane.id, { kind: "work" });
        }}
        onToast={setToast}
        onOpenArtifact={(opened, scope) => setViewOf(pane.id, { kind: "document", artifactId: opened, proposalId: null }, scope)}
        onPresent={(value) => {
          const id = crypto.randomUUID(); presentations.current.set(id, value);
          setViewOf(pane.id, { kind: "presentation", id, artifactId, ownerTabId: tabId }, { workId: project.id, workspaceId: state.artifacts[artifactId]?.workspaceId, preserveSource: true });
        }}
        pickFile={inDesktop ? pickFileNative : null}
        onPickTarget={() => actions.pickSession(project, shown)}
        onAiSettings={() => setOfficeSettingsOpen(true)}
        onExternalSetup={() => setIeumAppOpen(true)}
        onAnswer={(answered, itemId, decision, response) => actions.answer(answered, itemId, decision, response)}
        onSend={async (target, text, refs, handoffTo, create, attachments, mode = "auto") => {
          let source = target;
          if (!source) source = await actions.newSession(project, engine);
          if (!source) return false;
          if (handoffTo) return actions.handoff(source, handoffTo, text, refs, attachments);
          // 0.6.4 D2: the mode the column's key showed is the one sent (it was always "auto").
          return actions.send(source, text, refs, create, mode, attachments);
        }}
        onStop={(agent) => actions.interrupt(agent)}
        onAccess={(agent, mode) => actions.setAccess(agent, agent.provider, mode)}
      />
    );
    if (at.kind === "document" && owner) return <Suspense fallback={<LoadingView label="문서를 여는 중…" shape="document" />}>{documentView(owner, at.artifactId, at.proposalId, session ?? null)}</Suspense>;
    if (at.kind === "project" && state.works[at.workId]?.expertHome && api) {
      // 0.5.7 C4: an expert's place opens as the expert's page (its row in 전문가 leads here).
      // 0.5.8 55b: 쓰는 사람의 보기 · 만드는 사람의 보기 of the expert (a view, not access control), 건네기.
      return (
        <ExpertViews key={`views:${at.workId}`} api={api} state={state} expertId={state.works[at.workId]!.expertHome!.expertId} onOpenSession={(target) => openWhenKnown(target)} onToast={(text) => setToast(text)}>
        <ExpertPage key={at.workId} api={api} state={state} work={state.works[at.workId]!}
          // A creator the propose route just made may not have reached this window yet: open it once it is known.
          onOpenSession={(target, itemId) => { openWhenKnown(target); if (itemId) setFocusItem({ sessionId: target.id, itemId, nonce: Date.now() }); }}
          onOpenDocument={(artifactId) => docActions.openArtifact(artifactId)}
          onOpenProject={actions.openProject}
          onAddMission={api.isRemote ? undefined : (expert) => startExpertRef.current({ description: `「${expert.name}」 전문가에게 상시 임무를 하나 더 맡기려고 합니다(새 전문가가 아니라 이 전문가에게 더하기). 무엇을 맡길지는 이 대화에서 말하겠습니다.` })}
          // 0.6.4 E1: 참고 자료 — the PC's own folder chooser (as the composer's 작업 폴더) and a file chooser beside it.
          pickFolder={pickPcFolder} pickFile={inDesktop ? pickAnyFileNative : null}
          onToast={(text) => setToast(text)} />
        </ExpertViews>
      );
    }
    if (at.kind === "project") {
      return (
        <ProjectView
          // One page per note: a tab that goes on to another project starts that project's page anew.
          key={at.workId}
          api={api}
          state={state}
          workId={at.workId}
          onLeaveGuard={guardOf[tabId]}
          onOpenSession={(target, itemId) => {
            openSession(target);
            if (itemId) setFocusItem({ sessionId: target.id, itemId, nonce: Date.now() });
          }}
          onOpenProject={actions.openProject}
          onShowInList={single ? undefined : (section) => showProjectSection(at.workId, section)}
          onOpenNote={(path) => setView({ kind: "pkm", target: { kind: "note", path } })}
          onOpenDocument={(artifactId, proposalId) => {
            const artifact = state.artifacts[artifactId];
            if (artifact) navigateTo({ workId: artifact.workId, sessionId: null, view: { kind: "document", artifactId, proposalId } });
          }}
          onToast={setToast}
          onError={fail}
          openMenu={setContextMenu}
          onOpenFolder={inDesktop ? (path) => void openPath(path) : undefined}
          onCreate={anchor => { const box = anchor.getBoundingClientRect(); setContextMenu(creationMenu(pane.id, state.works[at.workId] ?? null, box.left, box.bottom)); }}
        />
      );
    }
    if (at.kind === "pkm") return <PkmCenter target={at.target} active={focused && tabActive} onNavigate={target => updateLayout(current => updateTabView(current, tabId, () => ({ kind: "pkm", target })))} />;
    if (at.kind === "archive") return <ArchiveView state={state} onRestore={actions.restore} onOpenSession={openSession} onOpenWork={openWorkNow} onDeleteWork={setDeletingWork} onDeleteSession={s => void askDeleteSession(s)}
      onRestoreDoc={(artifact) => void restoreDocument(artifact.id).then(() => setToast(`${withParticle(`「${artifact.name}」`, "을/를")} 되돌렸습니다.`)).catch(fail)}
      onSaveDocElsewhere={(artifact) => void (async () => {
        if (!api) return;
        if (!inDesktop) {
          // A browser cannot pick a place: the file is downloaded; the trash keeps its own.
          saveBlobAs(await api.trashFile(artifact.id), artifact.name);
          setToast("내려받았습니다. 보관함의 기록은 그대로입니다.");
          return;
        }
        const path = await pickSavePath(artifact.name);
        if (!path) return;
        const saved = await api.saveDocumentCopy(artifact.id, path);
        setToast(`${withParticle(`「${artifact.name}」`, "을/를")} 저장했습니다: ${saved.path}`);
      })().catch(fail)}
      onPurgeDoc={(artifact) => api ? artifact.removed?.kind === "unlisted" ? api.forgetDocument(artifact.id) : api.purgeDocument(artifact.id) : Promise.resolve()}
      onClose={() => setView({ kind: "work" })} />;
    if (start) {
      return (
        <PaneStart split={split} works={Object.values(state.works).filter(work => !work.archivedAt).sort((a, b) => b.updatedAt - a.updatedAt)} onProject={id => placeItemAt({ kind: "project", id }, { paneId: pane.id, side: "center" })}>
        <StartView
          state={state}
          // Under the first run the composer does not take the focus (I1); it does once the first run is done.
          autoFocus={focused && !onboardingUp}
          folderId={at.kind === "new" ? at.folderId : null}
          draftKey={pane.id === "a" ? `new:${at.kind === "new" ? at.folderId ?? "root" : "root"}` : `new:${pane.id}:${at.kind === "new" ? at.folderId ?? "root" : "root"}`}
          onClearFolder={() => setView({ kind: "new", folderId: null })}
          onStart={(text, provider, cwd, choice, pick) => startWork(text, provider, cwd, at.kind === "new" ? at.folderId : null, choice, pick, pane.id)}
          onOpenBrowser={sharedBrowser.available ? address => openBrowserRef.current(pane.id, { ...creationTarget(pane.id), url: address }) : undefined}
          onOpenWork={openWorkNow}
          onOpenProject={actions.openProject}
          onOpenSession={(session, itemId) => {
            openWhenKnown(session);
            if (itemId) setFocusItem({ sessionId: session.id, itemId, nonce: Date.now() });
          }}
          onOpenDoc={(artifactId) => docActions.openArtifact(artifactId)}
          api={api}
          homeMode={prefs.homeMode}
          onHomeMode={(mode) => savePrefs({ homeMode: mode })}
          homeViews={prefs.homeViews}
          onHomeViews={(views) => savePrefs({ homeViews: views })}
          motion={prefs.brandMotion !== false}
          onHero={shown => heroIn(tabId, shown)}
          pickFolder={inDesktop ? pickFolderNative : null}
          engine={engine}
          setEngine={setEngine}
          onConnectEngine={() => setSettingsAt("engines")}
        />
        </PaneStart>
      );
    }
    if (!owner) return null;
    // 곁 화면: the conversation keeps its place and its input; what it opened is beside it. Asking
    // there goes to this conversation (it is its document, its page).
    const beside = besideOf(at);
    // Laid over its conversation, the way back says that conversation's one state (rowState: e.g. 확인 필요; nothing when 완료).
    const backState = session && !session.archivedAt ? rowState(session) : null;
    const hosted = { onClose: () => closeCompanion(pane.id, tabId), over: Boolean(coveredTabs[tabId]), back: backState && backState.id !== "done" ? backState.word : null };
    const besideDoc = beside?.kind === "document" ? state.artifacts[beside.artifactId] : undefined;
    const companion = besideDoc && beside?.kind === "document"
      ? (
        <Suspense fallback={<LoadingView label="문서를 여는 중…" shape="document" />}>
          {documentView(state.works[besideDoc.workId] ?? owner, besideDoc.id, beside.proposalId,
            // An external citation has its own workspace: the conversation is not its AI's parent.
            session && session.workId === besideDoc.workId && session.workspaceId === besideDoc.workspaceId ? session : null,
            // 탭으로 열어 고치기 / 문서 AI: the person's move to the document's own tab (beside the conversation it only read).
            { ...hosted, onWide: () => setViewOf(pane.id, { kind: "document", artifactId: besideDoc.id, proposalId: null }, undefined, true), onAgent: (agent) => openSession(agent) })}
        </Suspense>
      )
      : beside?.kind === "browser"
        ? browserView(beside.pageId, { ...hosted, onWide: () => {
          const page = sharedBrowser.getState().pages.find((entry) => entry.pageId === beside.pageId);
          if (page) navigateTo({ view: { kind: "browser", pageId: page.pageId }, workId: page.workId, sessionId: page.sessionId }, undefined, true);
        } })
        : null;
    // 0.5.7: the creator's conversation has its live 작전지도 beside it (plan § 2.3-4). It is the conversation that
    // gives way when both do not fit: one at a time with the pane's 대화 | 작전지도 key, never the plan over the talk.
    const planOf = !companion && api && session?.creator && !session.archivedAt ? session.creator.proposalId : null;
    const plan = planOf && api ? (
      <PlanPanel api={api} state={state} proposalId={planOf}
        onOpenSession={(target, itemId) => { openSession(target); if (itemId) setFocusItem({ sessionId: target.id, itemId, nonce: Date.now() }); }}
        onOpenDocument={(artifactId) => docActions.openArtifact(artifactId)} />
    ) : null;
    return (
      <Beside
        chat={workView(owner, session, pinned, paneTabs, ids, { single: Boolean(single), paned: split || !focused || companion !== null || plan !== null, uiState: tabUi, onUiState: uiOf[tabId] }, conversationModes(focused && tabActive))}
        content={companion ?? plan}
        over={plan ? "chat" : "content"}
        switchName={plan ? "대화" : undefined}
        contentIcon={plan ? "list" : undefined}
        // A document is read beside the conversation: the read view's minimum, else it lies over.
        contentMin={besideDoc ? readMinimum(besideDoc.format) : plan ? PLAN_MIN : undefined}
        // Its width is this window's (the main window and a session's own window apart), kept in the preferences.
        ratio={readBesideRatio(prefs, single ? "window" : "main")}
        onRatio={(ratio) => savePrefs({ [besideRatioKey(single ? "window" : "main")]: ratio })}
        resetRatio={BESIDE_SHARE}
        chatLabel="대화"
        contentLabel={plan ? "작전지도" : beside?.kind === "browser" ? "웹 페이지" : "문서"}
        onCovered={(covered) => setCoveredTabs((current) => (Boolean(current[tabId]) === covered ? current : { ...current, [tabId]: covered }))}
      />
    );
  };
  const workspaceLayoutTools = !single ? <WorkspaceLayoutTools inline={compactShell} count={drawn.panes.length} disabled={!layoutReady} onPreset={(count: PanePreset) => {
            closeMenu();
            setPaneFocus(false);
            // Project tabs: the preset arranges the panes on screen (the project's); with every project shown, all panes as before.
            updateLayout(current => { const empty = () => ({ view: { kind: "new" as const, folderId: null }, workId: null, sessionId: null }); return scopeAll.current ? applyPanePreset(current, count, empty) : applyDrawnPreset(current, drawnLayout(current), count, empty); });
          }} onLink={() => { closeMenu(); setWorkLinksOpen(true); }} onAdvanced={anchor => {
            const box = anchor.getBoundingClientRect();
            closeMenu();
            setContextMenu({ x: box.left, y: box.bottom, title: "저장된 작업 폴더 배치", items: [
              { kind: "item", label: "전체 작업 배치", icon: "grid", onSelect: () => { setPaneFocus(false); void openWorkspaceRef.current(null); } },
              ...Object.values(state.workspaces).filter(space => !space.archivedAt && !space.removedAt && !state.works[space.workId]?.archivedAt).map(space => ({ kind: "item" as const, label: `${state.works[space.workId]?.title ?? "프로젝트"} · ${space.label}`, icon: "folder" as const, onSelect: () => { setPaneFocus(false); void openWorkspaceRef.current(space); } })),
            ] });
          }} /> : null;
  const title =
    single && singleSession && work
      ? `${work.title} · ${singleSession.purpose}`
      : view.kind === "browser"
        ? browserState.pages.find(page => page.pageId === view.pageId)?.title || "웹 탭"
      : view.kind === "archive"
        ? "보관함"
        : view.kind === "project"
          // The kind ("프로젝트") stands before the name in the bar (Hallmark U4): the name alone here.
          ? (state.works[view.workId]?.title ?? "프로젝트")
          : view.kind === "pkm"
          ? pkmTitle(state, view.target, pkmHandle.current?.tree?.status.name ?? null, view.target.kind === "view" ? pkmHandle.current?.pkmState?.views.find((entry) => view.target.kind === "view" && entry.id === view.target.id)?.name : null)
          : showStart
            ? view.kind === "new" && view.folderId
              ? "새 작업"
              : "지금"
            : (work?.title ?? "");

  /** The top bar's ⋯: only the live actions and one way into 설정 (release unit B). */
  const openSettings = (section?: SettingsSection) => {
    closeMenu();
    setSettingsListFirst(!section);
    setSettingsAt(section ?? readSettingsSection(prefsRef.current.settingsSection));
  };
  // A phone joined to this PC has no 연결 either: the person's own servers are this PC's to manage (the gateway refuses it too).
  const settingsSections = SETTINGS_SECTIONS.filter((entry) => !(api.isRemote && (entry.id === "messenger" || entry.id === "vault" || entry.id === "advanced" || entry.id === "connections")));
  const showSettingsSection = (section: SettingsSection) => {
    setSettingsAt(section);
    if (section !== "screen") setSheet(null);
    savePrefs({ settingsSection: section });
  };
  const closeSettings = () => { setSettingsAt(null); setSheet(null); setSettingsListFirst(false); setMessengerKind(null); setConnectionsNew(false); };
  /** A setting that opens its own dialog: 설정 closes first (no dialog on top of a dialog); it reopens on the same section. */
  const fromSettings = (open: () => void) => () => { closeSettings(); open(); };
  // 설정 › 연결 › 웹 탭 로그인 (B4): the default web-tab profile's sign-ins; 「로그인」 opens the site in a web tab.
  const webTabSignIns = { read: () => sharedBrowser.signIns("default"), open: (url: string) => fromSettings(() => { void openBrowserRef.current(layoutRef.current.focus, { url, profileId: "default" }); })() };
  // 설정 › AI 엔진 › Gemini: 설치 and 로그인 open a terminal tab the person sees (Google's installer, agy's own sign-in).
  const geminiActions: GeminiActions = {
    settings: (patch) => void api?.setGemini(patch).catch(fail),
    terminal: (action) => void api?.geminiTerminal(action, activeSession?.workId ?? work?.id ?? null).then((entry) => {
      setSetupTerminal({ id: entry.id, label: entry.label });
    }).catch(fail),
    refresh: () => void api?.refreshProviders("gemini").catch(fail),
    openUrl: (url) => void openExternal(url).catch(fail),
  };
  const settingsBody = () => (
    <>
              <div className="compact-toolbar-menu">
                {phoneBar ? <>
                  <button type="button" className="ghost-button shell-create" aria-haspopup="menu" onClick={(event) => { const anchor = event.currentTarget; closeMenu(); openCreate.current(anchor); }}><Icon name="plus" size={16} />새로 만들기</button>
                  <button type="button" className="ghost-button shell-bell" aria-haspopup="dialog" onClick={() => { closeMenu(); setAttentionOpen(true); }}><Icon name="bell" size={16} />알림{bellCount ? <span className="shell-attention-count">{bellCount}</span> : null}</button>
                  <button type="button" className="ghost-button shell-right-sidebar" onClick={() => { closeMenu(); right.toggle(false); }}><Icon name="sidebarRight" size={16} />{right.open ? "개요와 연결 닫기" : "개요와 연결"}</button>
                </> : null}
                <button type="button" className="ghost-button shell-tasks" aria-haspopup="dialog" onClick={() => { closeMenu(); setTaskPanelOpen(true); }}><Icon name="clock" size={16} />작업 현황</button>
                {view.kind === "document" && !editorFocus ? <button type="button" className="ghost-button" onClick={() => { closeMenu(); setExpandedEditorTab(null); }}><Icon name="expandAll" size={16} />편집기에 집중</button> : null}
                {compactShell ? workspaceLayoutTools : null}
                <button type="button" className="ghost-button shell-theme" onClick={() => { savePrefs({ theme: focusedTheme === "dark" ? "light" : "dark" }); closeMenu(); }}><Icon name={focusedTheme === "dark" ? "sun" : "moon"} size={16} />{focusedTheme === "dark" ? "밝은 화면으로" : "어두운 화면으로"}</button>
                <div className="menu-divider" />
                <button type="button" className="ghost-button shell-settings" aria-haspopup="dialog" onClick={() => openSettings()}><Icon name="settings" size={16} />설정<kbd className="menu-shortcut">Ctrl+,</kbd></button>
              </div>
    </>
  );
  const settingsSection = (section: SettingsSection): ReactNode => {
    switch (section) {
      case "general": return <GeneralSection
        startScreen={prefs.startScreen === "last" ? "last" : "home"} onStartScreen={(next) => savePrefs({ startScreen: next })}
        notifications={prefs.notify !== false} onNotifications={(next) => savePrefs({ notify: next })}
        sound={single ? undefined : <DoneSoundSettings prefs={doneSoundPrefs(prefs)} onChange={savePrefs} preview={playSound.current} />}
        brandMotion={prefs.brandMotion !== false} onBrandMotion={(next) => savePrefs({ brandMotion: next })}
        enterWhileBusy={enterWhileBusyOf(prefs)} onEnterWhileBusy={(next) => savePrefs({ enterWhileBusy: next })}
        worksDir={<WorksDirRow api={api} pickFolder={inDesktop ? (start) => pickFolderNative("새 프로젝트 폴더 위치", start) : null} />}
        background={<BackgroundHost api={api} />}
        bookmarks={api.isRemote ? undefined : <BookmarkSettings api={api} />}
        onPropertyTemplate={api.isRemote ? undefined : fromSettings(() => setPropertyTemplateOpen(true))}
        shortcutSettings={<ShortcutSettings shortcuts={shortcuts} onRecording={setRecordingShortcut} onChange={(id, combo) => {
          const saved = { ...((prefs.shortcuts as Record<string, string> | undefined) ?? {}) };
          if (combo) saved[id] = combo;
          else delete saved[id];
          savePrefs({ shortcuts: saved });
        }} />}
        onOnboarding={fromSettings(() => setOnboardingAgain(true))} />;
      case "screen": return <AppearancePanel target={sheet ?? { provider: focusedProvider, theme: focusedTheme }} onTarget={setSheet} themePref={themePref} onThemePref={(pref) => savePrefs({ theme: pref })} palette={palette} higPaletteChoice={higPaletteChoice} onPalette={pickPalette} uiFont={uiFont} onUiFont={(next) => savePrefs({ uiFont: next })} finish={finish} onFinish={(next) => savePrefs((current) => finishPreference(next, current))} reduceTransparency={reduceTransparency} onReduceTransparency={(next) => savePrefs({ reduceTransparency: next })} finishPaint={finishPaint} onFinishPaint={(next) => savePrefs({ finishPaint: next })} usagePlace={usagePlace} onUsagePlace={(next) => savePrefs({ usagePlace: next })} memoryShown={memoryShown} onMemoryShown={(next) => savePrefs({ memoryShown: next })} chatWidth={chatWidth} onChatWidth={(next) => savePrefs({ chatWidth: next })} density={density} onDensity={(next) => savePrefs({ density: next })}
        foldingSidebar={{ enabled: folding, hover: foldHover, onEnabled: (next) => savePrefs({ foldingSidebar: next }), onHover: (next) => savePrefs({ foldingSidebarHover: next }) }}
        windowKeys={windowShell.shell ? { value: windowKeysPref, note: windowKeysNote(windowShell.shell), onChange: (next) => savePrefs({ windowKeys: next }) } : undefined} />;
      case "engines": return <EnginesSection api={api} providers={state.providers} connected={state.connected} engineActions={engineActions}
        onRefresh={() => void api.refreshProviders().catch(fail)} browser={state.browser} browserActions={browserActions}
        onIntegrations={fromSettings(() => setIntegrationsOpen(true))} voice={<OnboardingModelCache api={api} />}
        onPersonalTools={api.isRemote ? undefined : (provider, on) => void api.setPersonalTools(provider, on).catch(fail)}
        resources={state.resources && !api.isRemote ? <ResourceSettingsRows state={state.resources} onChange={(patch) => void api.setResourceSettings(patch).catch(fail)} /> : null}
        gemini={api.isRemote ? undefined : geminiActions}
        access={api.isRemote ? undefined : { prefs, onChange: (mode) => savePrefs({ access: { claude: mode, codex: mode, gemini: mode }, accessNotice: null }) }} />;
      // 0.6.2 D·F: 연결 — the person's tools with their state; this PC's rows keep their own dialogs (opened from here).
      case "connections": return connections ? <ConnectionsSection key={connectionsNew ? "new" : "list"} connections={connections} providers={state.providers} engineActions={engineActions}
        gemini={geminiActions} browser={state.browser} browserActions={browserActions} startNew={connectionsNew}
        copyMcp={async (name, to) => { await api.copyMcp(name, to); setToast(`${to === "claude" ? "Claude" : "Codex"}에 ${name}을(를) 추가했습니다. 새 대화부터 쓸 수 있습니다.`); }}
        pc={{ onMessenger: () => showSettingsSection("messenger"), onDevices: () => showSettingsSection("devices"), onDropbox: fromSettings(() => setDropboxOpen(true)),
          onImageUpload: fromSettings(() => setImageUploadOpen(true)), onEngines: () => showSettingsSection("engines") }}
        webTabs={sharedBrowser.available ? webTabSignIns : undefined} />
        : <p className="settings-lead">이 기기에서는 연결을 바꿀 수 없습니다. 작업하는 PC의 앱에서 설정하세요.</p>;
      case "devices": return <DevicesSection local={!api.isRemote} panel={devicePanel?.()} onConnections={onConnections ? fromSettings(onConnections) : undefined}
        onPush={fromSettings(() => setPushSettingsOpen(true))} onMessenger={api.isRemote ? undefined : () => showSettingsSection("messenger")} />;
      // 0.5.7 C4/D2: 「전문가의 제안을 메신저로 받기」 under the messengers.
      case "messenger": return <><PhoneMessenger key={messengerKind ?? "both"} kind={messengerKind ?? undefined} embedded api={api} openExternal={openExternal} copy={copyText} readClipboard={() => navigator.clipboard.readText()} onClose={closeSettings} /><OffersSwitch api={api} /><SaidFirstSetting api={api} version={String(state.pkm.experts ?? 0)} /><WeeklySetting api={api} version={state.pkm.bots ?? 0} /></>;
      case "vault": return <VaultPanel api={api} />;
      case "documents": return <DocumentsSection tools={state.tools} onInstallIeum={fromSettings(() => setIeumAppOpen(true))} onRefreshTools={() => void api.refreshTools().catch(fail)}
        onOfficeSettings={fromSettings(() => setOfficeSettingsOpen(true))} onDropbox={fromSettings(() => setDropboxOpen(true))}
        onOfficeImport={fromSettings(() => setOfficeImportOpen(true))} onKnowledge={fromSettings(openKnowledge)}
        imageUpload={<ImageUploadRow api={api} onOpen={fromSettings(() => setImageUploadOpen(true))} />}
        vault={<VaultSettingsRow onOpen={closeSettings} />} editorAi={api.isRemote ? undefined : <EditorAiRow api={api} />} />;
      case "advanced": return <AdvancedSection onDesktop={api.isRemote ? undefined : fromSettings(() => setDesktopOpen(true))}
        onExtensions={api.isRemote ? undefined : fromSettings(() => setExtensionsOpen(true))} onEventHub={api.isRemote ? undefined : fromSettings(() => setEventHubOpen(true))} />;
      case "about": return <AboutSection hostLabel={state.hostLabel} licences={<LicenceList />} update={appUpdate.status && !api.isRemote ? <AppUpdateRows status={appUpdate.status} act={(action) => void appUpdate.act(action)}
        onOpenUrl={(url) => void openExternal(url)} onReveal={inDesktop ? (path) => void openPath(path, true) : undefined} onQuit={inDesktop ? quitForUpdate : undefined} /> : undefined} />;
    }
  };

  // ── The rail (N1): the six places, one lit; the list column is what it chooses ─────────────
  const navPrefs = { ...readNavigator(prefs.navigator), rail: navPlace.rail, level: navPlace.level };
  const saveNavigator = (patch: Record<string, unknown>) => savePrefs((current) => ({ navigator: { ...((current.navigator && typeof current.navigator === "object" ? current.navigator : {}) as Record<string, unknown>), ...patch } }));
  const homeShown = view.kind === "new" && view.folderId === null && !view.project;
  const railLit: RailPlace | null = litPlace({ homeShown, atNow: railAtNow, sidebarOpen: folding || sidebarOpen, rail: navPrefs.rail });
  const runningCount = Object.values(state.sessions).filter((session) => (session.status === "starting" || session.status === "running" || session.status === "interrupting") && !sessionHidden(state, session)).length;
  const showList = (dest: RailDest) => {
    setRailAtNow(false);
    // 프로젝트 again, inside a project: back to every project (the list only, as "← 프로젝트 목록").
    if (dest === "projects" && (folding || navPrefs.rail === "projects" && sidebarOpen) && navPrefs.level === "project") setNavPlace({ rail: dest, level: "projects" });
    else if (dest !== navPrefs.rail) setNavPlace({ rail: dest });
    if (folding) { fold.list(false); requestNavigatorFocus(); }
    else if (!sidebarOpen) showSidebar();
    else if (dest === navPrefs.rail) requestNavigatorFocus();
  };
  // Skin 2 (unit D): the project page's figures (대화 N, 문서 N, 웹 N) put the list on that project's
  // section. Where the list is (rail, level, project) is this window's (unit A's place); only the
  // section's fold is a shared preference.
  const showProjectSection = (workId: string, section: "chats" | "docs" | "web") => {
    setRailAtNow(false);
    setNavPlace({ rail: "projects", level: "project", project: workId });
    if (navPrefs.sections[section]) saveNavigator({ sections: { ...navPrefs.sections, [section]: false } });
    if (!sidebarOpen) showSidebar();
    window.setTimeout(() => {
      const head = document.querySelector<HTMLElement>(`.nav-inside-${section} .nav-fold`);
      head?.scrollIntoView?.({ block: "nearest" });
      head?.focus();
    }, 80);
  };
  const onRailPlace = (place: RailPlace) => {
    // 지금 is home's 지금 (not a view home was last switched to: 보드·표, 달력, 문서 are reached from the list).
    if (place === "now") { setRailAtNow(true); if (readHomeMode(prefs.homeMode) !== "now") savePrefs({ homeMode: "now" }); startNew(null); if (folding && fold.mode === "peek") fold.close(); }
    else if (place === "search") { setPaletteOpen("palette"); if (folding && fold.mode === "peek") fold.close(); }
    else showList(place);
  };
  // 0.5.8 54c 「화면에서 열기」: a messenger card's link (`#card=`) opens 지금, where that card is scrolled to (phone/card-link.ts).
  const cardLinked = useRef<string | null | undefined>(undefined);
  if (cardLinked.current === undefined) cardLinked.current = takeCardLink();
  const railPlace = useRef(onRailPlace);
  railPlace.current = onRailPlace;
  useEffect(() => {
    if (cardLinked.current) railPlace.current("now");
    // A tab already open on the phone when the link comes in: the address's hash changes, nothing loads again.
    const linked = () => { if (takeCardLink()) railPlace.current("now"); };
    window.addEventListener("hashchange", linked);
    return () => window.removeEventListener("hashchange", linked);
  }, []);
  const railSettings = (
    <div className="anchor rail-settings">
      <button type="button" className={`rail-key${settingsAt ? " pressed" : ""}`} data-rail="settings" tabIndex={-1} aria-label={updateMarked(appUpdate.status) ? "설정, 새 버전이 나왔습니다" : "설정"} title="설정 (Ctrl+,)" aria-haspopup="dialog" onClick={() => openSettings()}>
        <span className="rail-icon" aria-hidden><Icon name="settings" size={20} />{updateMarked(appUpdate.status) ? <span className="new-dot rail-new" /> : null}</span>
        <span className="rail-label">설정</span>
      </button>
    </div>
  );
  const navOpened = folding ? fold.visible : sidebarOpen;
  const navLayer = folding && fold.visible && foldOverlay;
  const navPin = folding && fold.visible && !foldOverlay
    ? <button type="button" className="icon-button small nav-pin" aria-label="사이드바 고정" aria-pressed={fold.mode === "pinned"} title={fold.mode === "pinned" ? "고정 풀기" : "열어 두기"} onClick={fold.pin}><Icon name="pin" size={16} /></button>
    : null;

  const appNotices: AppNotice[] = [
    ...(standingNotice ? [{ id: "layout" as const, kind: "error" as const, title: APP_NOTICE_TITLE.layout, text: standingNotice.message,
      actions: [{ label: layoutReady ? "저장된 배치 불러오기" : "다시 불러오기", run: () => void resolveLayoutProblem(false) }, ...(layoutReady ? [{ label: "현재 배치로 저장", run: () => void resolveLayoutProblem(true) }] : [])] }] : []),
    ...(standingVault !== null ? [{ id: "vault" as const, kind: "error" as const, title: APP_NOTICE_TITLE.vault, text: standingVault, actions: [{ label: "다시 시도", run: () => void retryVault() }] }] : []),
    ...(accessNotice ? [{ id: "access" as const, kind: "info" as const, title: APP_NOTICE_TITLE.access, text: ACCESS_DEFAULT_NOTICE,
      actions: [{ label: "확인", run: () => savePrefs({ accessNotice: null }) }, { label: "설정 열기", run: () => { savePrefs({ accessNotice: null }); setAttentionOpen(false); openSettings("engines"); } }] }] : []),
  ];

  return (
    <ConnectionsContext.Provider value={connections}>
    <VoiceEnvironment.Provider value={api}>
    {/* 0.6.2 E2: a conversation's window-picker card asks this PC's gateway (never from a phone). */}
    <DesktopPickContext.Provider value={api && !api.isRemote ? api : null}>
    <ResourcesContext.Provider value={state.resources}>
    <AppearanceContext.Provider value={appearanceApi}>
    <UnseenContext.Provider value={unseen}>
    <ShownPanelsContext.Provider value={shownPanels}>
    <DocContext.Provider value={{ state, actions: docActions }}>
    <LinkContext.Provider value={linkApi}>
    <PaneActionsContext.Provider value={single ? null : paneActions}>
    <PkmProvider
      api={api}
      state={state}
      onToast={setToast}
      target={view.kind === "pkm" ? view.target : null}
      onOpen={(target) => {
        focusIfShown(pkmKey(target));
        setView({ kind: "pkm", target });
      }}
      onShowSession={actions.selectSession}
      onShowWork={openWorkNow}
      onMenu={setContextMenu}
      handle={pkmHandle}
      onOpenArtifact={revealPage}
      onNewProject={createProject}
    >
    <div
      className={`app look-scope${single ? "" : " with-rail"}`}
      data-usage-place={usagePlace}
      data-theme={shellTheme}
      data-folding-nav={folding ? "" : undefined}
      data-bubble={focusedLook.bubble}
      data-frame={focusedLook.frame ? "on" : "off"}
      data-glow={focusedLook.glow}
      style={lookStyle(focusedLook)}
    >
      <header className={`topbar${shownNotice ? " has-notice" : ""}`}>
        <div className="topbar-left">
          {single ? (
            <span className="brand" aria-label="Achmage">
              <Wordmark className="brand-wordmark" />
              <BrandSymbol className="brand-compact" size={26} />
            </span>
          ) : (
            <>
              <button
                type="button"
                ref={fold.opener}
                className={`icon-button${navOpened ? " pressed" : ""}`}
                // Laid over (narrow, the phone): one press leaves the editor's focus AND brings the list.
                onClick={(event) => {
                  if (editorFocus) { setExpandedEditorTab(focusedTabId); if (folding) fold.list(true); else if (compactShell) setCompactSidebar(true); }
                  else if (folding) fold.toggle(event.detail === 0);
                  else toggleSidebar();
                }}
                aria-expanded={navOpened}
                aria-controls={fold.id}
                aria-label={navOpened ? "사이드바 닫기" : "사이드바 열기"}
                title={navOpened ? "사이드바 닫기" : "사이드바 열기"}
              >
                <Icon name="sidebar" size={18} />
              </button>
            </>
          )}
          {/* The sidebar's head (찾기, 새로 만들기) stands in the bar while the sidebar is away: one of each on screen. */}
          {/* 찾기 is the bar's search field (centre) and the rail's 찾기; 새로 만들기 stands in while the list is away. */}
          {!sidebarOpen && !single && !editorFocus && !phoneBar ? (
            <>
              <button type="button" className="ghost-button shell-create" aria-haspopup="menu" aria-label="새로 만들기" title={`새 문서·대화·폴더 (${shortcuts.newWork})`} onClick={event => openCreate.current(event.currentTarget)}><Icon name="plus" size={16} /><span className="shell-label">새로 만들기</span></button>
            </>
          ) : null}
        </div>
        {!single && showStart && !(view.kind === "new" && view.folderId) ? (
          // 지금: the focused tab, the rail and the page's head already say it (ruling 3) — the bar does not repeat it.
          <span className="topbar-title topbar-title-quiet" aria-hidden />
        ) : (
          // A button only where pressing it renames what it names (0.5.6 round 2): the project of a conversation,
          // document or project tab on a wide window; elsewhere (웹, 보관함, the phone page) a plain name.
          <TopTitle
            inert={Boolean(shownNotice)}
            onEditing={setEditingTitle}
            kind={showStart || !["browser", "document", "project", "work", "pkm"].includes(view.kind) ? null : view.kind === "browser" ? "웹" : view.kind === "document" ? "문서" : view.kind === "project" ? "프로젝트" : view.kind === "work" ? "대화" : "자료"}
            title={title}
            rename={(() => {
              if (single || showStart || !api) return undefined;
              const owner = view.kind === "project" ? state.works[view.workId] : view.kind === "work" || view.kind === "document" ? work : undefined;
              return owner ? { value: owner.title, label: "프로젝트 이름", onRename: (next: string) => void api.updateWork(owner.id, { title: next }).catch(fail) } : undefined;
            })()}
          />
        )}
        {!single ? <TopSearch shortcut={shortcuts.palette ?? "Ctrl+K"} onOpen={(typed) => { setPaletteSeed(typed); setPaletteOpen("palette"); }} /> : null}
        {shownNotice ? <TopNotice slot={shownNotice} serial={notices.serial} onClose={closeNotice} onOpen={entries.byId} /> : null}
        {/* At most three actions (알림, 화면 배치, and 확인 N while something waits); the rest is one ⋯ away. */}
        <div className="topbar-right">
          {/* Working on another computer is a state the bar keeps saying; reaching one is in ⋯. */}
          {onConnections && connectionLabel && connectionLabel !== "기기 연결" ? <button type="button" className="ghost-button small shell-connections shell-host" onClick={onConnections} aria-label={connectionLabel} title={connectionLabel} aria-haspopup="dialog"><Icon name="link" size={16} /><span className="shell-label">{connectionLabel}</span></button> : null}
          {/* In focus the way back stays in the bar; going into focus is in ⋯. */}
          {view.kind === "document" && editorFocus ? <button type="button" className="ghost-button small shell-focus" onClick={() => setExpandedEditorTab(focusedTabId)}><Icon name="columns" size={16} /><span className="shell-label">작업 화면으로</span></button> : null}
          {pendingApprovals.length && !single && !homeLedgerShown ? (
            <button
              type="button"
              className="attention-button"
              onClick={() => {
                const session = pendingApprovals[0]!;
                const target = state.works[session.workId];
                if (target) actions.selectSession(target, session);
              }}
            >
              <span className="dot dot-attention" /> 확인 {pendingApprovals.length}
            </button>
          ) : null}
          {!state.connected && state.ready ? <span className="offline">연결 끊김</span> : null}
          {/* 0.6.2 D: the key — connections that need the person first, 새로 연결, the secret vault, 전체 보기 (설정 › 연결). */}
          {connections && !single && !phoneBar ? <KeyButton connections={connections} onAll={() => openSettings("connections")} onNew={() => { setConnectionsNew(true); openSettings("connections"); }} onVault={() => openSettings("vault")} /> : null}
{!phoneBar ?           <button type="button" className="ghost-button small shell-bell" aria-haspopup="dialog" aria-expanded={attentionOpen} aria-label={bellCount ? `알림, 확인할 것 ${bellCount}개` : "알림"} title="알림" data-app-notice={appNotices.some((notice) => notice.kind === "error") ? "error" : appNotices.length ? "info" : undefined} onClick={() => setAttentionOpen(true)}><Icon name="bell" size={18} />{bellCount ? <span className="shell-attention-count">{bellCount}</span> : null}</button> : null}
          {!compactShell ? workspaceLayoutTools : null}
          <div className="anchor">
            {/* On a phone's width the bell is inside this menu: the key carries its count and its mark for a problem
                (0.6.4 review, finding 7 — a secret store that would not open was behind ⋯ with nothing to say so). */}
            <button type="button" className={`icon-button${menuOpen ? " pressed" : ""}`} onClick={() => setMenuOpen(!menuOpen)} aria-label={phoneBar && bellCount ? `더 보기, 확인할 알림 ${bellCount}개` : "더 보기"} title="작업 현황, 화면, 설정" aria-expanded={menuOpen}
              data-app-notice={phoneBar ? (appNotices.some((notice) => notice.kind === "error") ? "error" : appNotices.length ? "info" : undefined) : undefined}>
              <Icon name="dots" size={18} />
              {phoneBar && bellCount ? <span className="shell-attention-count shell-more-count" aria-hidden>{bellCount}</span> : null}
            </button>
            <Popover open={menuAt === "top"} onClose={closeMenu} align="right">
              {settingsBody()}
            </Popover>
          </div>
{!phoneBar ? (
          <button type="button" className={`icon-button shell-right-sidebar${right.open ? " pressed" : ""}`} {...right.toggleProps} aria-label="오른쪽 사이드바" title={`오른쪽 사이드바 · 개요와 연결 (${shortcuts.rightSidebar})`}>
            <Icon name="sidebarRight" size={18} />
          </button>
          ) : null}
          {windowShell.shell && windowKeysShown(windowKeysPref, windowShell.shell) ? <WindowKeys shell={windowShell.shell} onAct={windowShell.act} /> : null}
        </div>
      </header>


      <div ref={bodyRef} className={`body${navOpened && state.ready ? " with-sidebar" : ""}`}>
      {navLayer || !folding && compactShell && sidebarOpen ? <button className="sidebar-scrim" data-covers-web type="button" aria-label="사이드바 닫고 작업으로 돌아가기" onClick={folding ? fold.close : () => setCompactSidebar(false)} /> : null}
      {!single ? <div
        ref={fold.dock}
        id={fold.id}
        className="nav-dock"
        data-nav-open={fold.visible ? "" : undefined}
        data-nav-overlay={folding && foldOverlay ? "" : undefined}
        data-nav-heavy={heavyPane ? "" : undefined}
        data-nav-dragging={draggedNavWidth !== null ? "" : undefined}
        style={folding ? { "--nav-wide": `${foldWidth}px` } as CSSProperties : undefined}
        onPointerEnter={folding ? fold.pointerEnter : undefined}
        onPointerLeave={folding ? fold.pointerLeave : undefined}
        onFocus={folding ? fold.focusIn : undefined}
        onBlur={folding ? fold.focusOut : undefined}
      >
      <Rail omit={api?.isRemote ? REMOTE_RAIL_OMIT : undefined} modeKeys={workMode !== null} lit={railLit} attention={needsCount(state)} running={runningCount} compact={narrowRail} searchHint={`찾기 (${shortcuts.palette ?? "Ctrl+K"})`} onPlace={onRailPlace} onRunning={() => showList("activity")} settings={railSettings} greet={brandGreet} onGreeted={brandGreeted} hidden={foldList} pin={navPin} />
      {(sidebarOpen || folding && fold.listVisited) && state.ready ? (
        <Sidebar
          state={state}
          currentWorkId={listWorkId}
          visibleSessionId={view.kind === "project" ? null : visibleSession?.id ?? null}
          currentDocId={view.kind === "document" ? view.artifactId : null}
          open={treeOpen}
          onOpenChange={(next) => savePrefs((current) => ({ tree: typeof next === "function" ? next(readOpenState(current.tree)) : next }))}
          sortMode={sortMode}
          homeActive={homeShown}
          homeOwnsNow={homeLedgerShown}
          atNow={railLit === "now"}
          onLeaveNow={() => showList("projects")}
          onSortMode={(mode) => savePrefs({ treeSort: mode })}
          width={folding ? foldedPanelWidth : sidebarWidth}
          onWidth={(width) => savePrefs({ sidebarWidth: width })}
          onLiveWidth={folding ? setDraggedNavWidth : undefined}
          paneMinimum={paneMinimum + (folding && !foldOverlay ? reserveRight + 16 : 0)}
          hidden={!sidebarOpen}
          menuBack={folding ? () => fold.back(railLit ?? navPrefs.rail) : undefined}
          pin={navPin}
          actions={sidebarActions}
          pending={sidebarPending}
          onPendingDone={() => setSidebarPending(null)}
          unreadNotices={attentionState.list.unread}
          prefs={prefs}
          onPrefs={savePrefs}
          api={api}
          onToast={setToast}
        />
      ) : null}
      </div> : null}
      {!state.ready || !layoutReady ? (
        <LoadingView label="불러오는 중…" shape="work" />
      ) : single && !singleSession ? (
        <main className="loading">이 대화를 찾을 수 없습니다. 보관했거나 지운 대화일 수 있습니다.</main>
      ) : (
        <PaneLayout
          layout={layout}
          drawn={drawn}
          warm={warmTabs.current ?? undefined}
          sleep={tabSleep}
          sleepNow={state.resources?.sleepNow ?? 0}
          recentFrames={recentFramesFor(state.resources && !api?.isRemote ? { pressure: state.resources.pressure, budgetBytes: state.resources.estimate.totalBytes - state.resources.estimate.otherBytes } : null)}
          onSleeping={setSleepingTabs}
          maximized={editorFocus || paneFocus}
          onMaximize={id => { focusPaneNow(id); setPaneFocus(value => !value); }}
          onPresent={() => void sharedBrowser.present()}
          enabled={!single}
          onResize={(id, ratio) => updateLayout((current) => resizeSplit(current, id, ratio))}
          onFocus={focusPaneNow}
          onClose={closePaneNow}
          onMove={(id, target) => updateLayout((current) => movePane(current, id, target))}
          onSplit={splitPaneNow}
          onDrop={placeItemAt}
          head={paneHead}
          scope={paneScope}
          effectOf={effectOf}
          tabBar={single ? undefined : (pane) => <GroupTabs pane={pane} head={paneHead} scope={{ workId: scopes[pane.id]?.workId ?? null, label: scopes[pane.id]?.named && scopes[pane.id]?.workId ? state.works[scopes[pane.id]!.workId!]?.title ?? null : null, all: navPrefs.tabsAll, projectName: (id) => state.works[id]?.title ?? "프로젝트", onShowAll: (all) => saveNavigator({ tabsAll: all }) }} onSelect={(tabId) => selectTabNow(pane.id, tabId, undefined, true)} onClose={(tabId) => closeTabNow(pane.id, tabId)} onReorder={(tabId, index) => updateLayout((current) => moveTab(current, tabId, { paneId: pane.id, side: "center" }, index))} onNew={anchor => { const box = anchor.getBoundingClientRect(); setContextMenu(creationMenu(pane.id, null, box.left, box.bottom)); }} />}
          render={(pane, info) => paneView(pane, info.focused, info.split, info.tabId, info.active)}
          // A document beside another pane keeps its editor's width (the page, not two letters a line); the conversation gives way first.
          minWidthOf={paneNeed}
          onNarrow={setNarrowPanes}
        />
      )}
      {right.shown && state.ready && layoutReady ? (
        <RightSidebar {...right.sidebarProps} note={sideNoteOf(view, single ? visibleSession : sessionIn(focusedPane(layout)) ?? visibleSession, state.artifacts)} state={state} pages={browserState.pages} readText={readArtifactText}
          // From a conversation's 연결: its document, or the web page it opened, comes beside it; a conversation opens as itself.
          onOpenSession={(session) => { if (!(session.pageAgent && !session.archivedAt && sharedBrowser.available && browserState.pages.some((page) => page.pageId === session.pageAgent!.pageId && page.status !== "closed") && actions.openPageBeside(session.pageAgent.pageId))) openSession(session); }}
          onOpenArtifact={(artifactId) => actions.openBeside(artifactId)}
          onOpenPage={sharedBrowser.available && !single ? (page) => void openBrowserRef.current(layoutRef.current.focus, { workspaceId: page.workspaceId, workId: page.workId, profileId: page.profileId, url: page.url }) : undefined} />
      ) : null}
      </div>
      {(usagePlace === "bottom" || memory || resourcesShown) && !single ? <UsageLine providers={usagePlace === "bottom" ? state.providers : {}} onRefresh={() => api?.refreshProviders().catch(fail) ?? Promise.resolve()}
        end={resourcesShown || memory ? <>
          {resourcesShown ? <ResourceLine state={state.resources} onRunNow={async (sessionId, requestId) => { await api!.runNow(sessionId, requestId); }}
            onOpen={(sessionId) => { const target = state.sessions[sessionId]; if (target) openSession(target); }} /> : null}
          {memory ? <MemoryReadout memory={memory} sleeping={sleepingTabs} onCloseIdle={closeIdleEngines} /> : null}
        </> : null} /> : null}
      {reading && state.artifacts[reading.artifactId] ? (
        <Suspense fallback={null}>
          <Reader api={api} state={state} artifact={state.artifacts[reading.artifactId]!} start={reading.start} onClose={closeReader} />
        </Suspense>
      ) : null}

      {attentionOpen ? <AttentionCenter inbox={attentionInbox} state={state} onOpen={openAttention} onClose={() => setAttentionOpen(false)} appNotices={appNotices} /> : null}
      {newBrowser ? <NewBrowserDialog browser={sharedBrowser} workspaces={Object.values(state.workspaces)} target={newBrowser} onClose={() => setNewBrowser(null)} onOpen={page => {
        const content: PaneContent<View> = { view: { kind: "browser", pageId: page.pageId }, workId: page.workId, sessionId: page.sessionId };
        const targetId = findTab(layoutRef.current, contentKey(content))?.pane.id ?? newBrowser.paneId;
        afterLeaving(targetId, content.view, () => updateLayout(current => ({ ...setPane(current, targetId, content), focus: targetId })), findTab(layoutRef.current, contentKey(content))?.tab.id ?? null);
      }} /> : null}
      {workLinksOpen ? <WorkLinkDialog state={state} initialSource={sessionIn(focusedPane(layout))?.id} visibleIds={drawn.panes.map(pane => sessionIn(pane)?.id).filter((id): id is string => !!id)} onSend={actions.handoff} onOpen={openSession} onClose={() => setWorkLinksOpen(false)} /> : null}
      {taskPanelOpen ? <TaskPanel api={api} workId={view.kind === "project" ? view.workId : work?.id} onClose={() => setTaskPanelOpen(false)} onOpen={(sessionId, itemId) => {
        const target = stateRef.current.sessions[sessionId];
        if (!target) { setToast(failure("원문 대화를 찾을 수 없습니다.")); return; }
        setTaskPanelOpen(false);
        openSession(target);
        if (itemId) setFocusItem({ sessionId, itemId, nonce: Date.now() });
      }} /> : null}
      {terminalWorkspace ? <TerminalDialog api={api} workspace={state.workspaces[terminalWorkspace.id] ?? terminalWorkspace} onClose={() => setTerminalWorkspace(null)} onOpen={(entry) => navigateTo({ view: { kind: "terminal", terminalId: entry.id, workspaceId: entry.workspaceId, label: entry.label }, workId: entry.workId, sessionId: null })} /> : null}
      {serviceWorkspace ? <WorkspaceServices key={serviceWorkspace.id} api={api} workspace={state.workspaces[serviceWorkspace.id] ?? serviceWorkspace} onClose={() => setServiceWorkspace(null)} openExternal={openExternal} onOpenPreview={inDesktop && !single ? async (url, workspace) => {
        const page = await sharedBrowser.create({ requestId: newRequestId(), driverId: sharedBrowser.driverId, workspaceId: workspace.id, profileId: browserState.profiles[0]?.id ?? "default", url });
        navigateTo({ view: { kind: "browser", pageId: page.pageId }, workId: page.workId, sessionId: page.sessionId });
      } : undefined} onOpen={(entry) => navigateTo({ view: { kind: "terminal", terminalId: entry.id, workspaceId: entry.workspaceId, label: entry.label }, workId: entry.workId, sessionId: null })} /> : null}
      {preparationWorkspace ? <WorkspacePreparationDialog api={api} workspace={state.workspaces[preparationWorkspace.id] ?? preparationWorkspace} onClose={() => setPreparationWorkspace(null)} onOpen={(entry) => navigateTo({ view: { kind: "terminal", terminalId: entry.id, workspaceId: entry.workspaceId, label: entry.label }, workId: entry.workId, sessionId: null })} /> : null}
      {scmWorkspace ? <SourceControlDialog key={scmWorkspace.id} api={api} workspace={state.workspaces[scmWorkspace.id] ?? scmWorkspace} onClose={() => setScmWorkspace(null)} onTerminal={() => { setTerminalWorkspace(scmWorkspace); setScmWorkspace(null); }} /> : null}
      {integrationsOpen && api ? <IntegrationsSheet api={api} onClose={() => setIntegrationsOpen(false)} onToast={setToast} onConnections={api.isRemote ? undefined : () => { setIntegrationsOpen(false); openSettings("connections"); }} /> : null}
      {imageUploadOpen && api ? <ImageUploadSheet api={api} onClose={() => setImageUploadOpen(false)} onToast={setToast} /> : null}
      {pushSettingsOpen && api ? <MobilePushSettings api={api} hostId={state.hostId} remote={api.isRemote} onClose={() => setPushSettingsOpen(false)} /> : null}
      {officeSettingsOpen && api ? <OfficeSettings api={api} theme={appTheme} onClose={() => setOfficeSettingsOpen(false)} /> : null}
      {desktopOpen && !api.isRemote ? <DesktopTargetPicker api={api} sessions={Object.values(state.sessions).filter(session => !session.archivedAt).map(session => ({ id: session.id, label: `${state.works[session.workId]?.title ?? "프로젝트"} · ${session.purpose}` }))} onClose={() => setDesktopOpen(false)} /> : null}
      {extensionsOpen && !api.isRemote ? <ExtensionLibrary api={api} workspaces={Object.values(state.workspaces).filter(space => !space.archivedAt && !space.removedAt).map(space => ({ id: space.id, label: `${state.works[space.workId]?.title ?? "프로젝트"} · ${space.label}` }))} onClose={() => setExtensionsOpen(false)} /> : null}
      {eventHubOpen && !api.isRemote ? <EventHub api={api} onClose={() => setEventHubOpen(false)} /> : null}
      {settingsAt && api ? <SettingsSheet section={settingsSections.some((entry) => entry.id === settingsAt) ? settingsAt : "general"} sections={settingsSections} onSection={showSettingsSection} onClose={closeSettings} listFirst={settingsListFirst}
        marks={updateMarked(appUpdate.status) ? { about: "새 버전이 나왔습니다" } : undefined}>
        {settingsSection(settingsSections.some((entry) => entry.id === settingsAt) ? settingsAt : "general")}
      </SettingsSheet> : null}
      {dropboxOpen && api ? <DropboxDialog api={api} pickFolder={inDesktop ? (start) => pickFolderNative("Dropbox 폴더 선택", start) : null} openExternal={openExternal} onClose={() => setDropboxOpen(false)} onOpened={({ work, artifact }) => { setDropboxOpen(false); navigateTo({ workId: work.id, sessionId: null, view: artifact ? { kind: "document", artifactId: artifact.id, proposalId: null } : { kind: "project", workId: work.id } }); }} /> : null}
      {officeImportOpen && api ? <OfficeImportDialog api={api} onClose={() => setOfficeImportOpen(false)} /> : null}
      {api && <OfficeDrive api={api} theme={appTheme} />}
      {ieumAppOpen ? <IeumAppDialog api={api} status={state.tools?.ieumApp} onClose={() => setIeumAppOpen(false)} /> : null}
      {knowledgeMounted && api ? <div hidden={!knowledgeOpen}><KnowledgeLibrary api={api} state={state} workId={view.kind === "project" ? view.workId : work?.id} theme={appTheme} visible={knowledgeOpen} onOpen={artifact => { navigateTo({ workId: artifact.workId, sessionId: null, view: { kind: "document", artifactId: artifact.id, proposalId: null } }); setKnowledgeOpen(false); }} onClose={() => { setKnowledgeOpen(false); setKnowledgeMounted(false); }} /></div> : null}
      {setupTerminal ? <FeatureDialog title={setupTerminal.label} description={setupTerminal.description ?? "Google 공식 CLI · 종료하면 엔진 상태가 갱신됩니다."} onClose={() => setSetupTerminal(null)}>
        <div style={{ height: "min(55vh, 28rem)" }}><Suspense fallback={<LoadingView label="터미널을 여는 중…" shape="work" />}>
          <TerminalView api={api} id={setupTerminal.id} focused onList={() => setSetupTerminal(null)} />
        </Suspense></div>
      </FeatureDialog> : null}
      {onboardingUp ? (
        <Onboarding
          api={api}
          hostLabel={state.hostLabel}
          gemini={api.isRemote ? undefined : geminiActions}
          suspended={!!setupTerminal || ieumAppOpen || dropboxOpen || connectionsOpen || importOpen || settingsAt !== null || newDocument !== null}
          // MERGE (ux/two-messengers): pass `kind` on to PhoneMessenger's one-kind prop in the "messenger" settings case.
          onOpenMessenger={api.isRemote ? undefined : (kind) => { setMessengerKind(kind); setSettingsAt("messenger"); }}
          themePref={themePref}
          onTheme={(pref) => savePrefs({ theme: pref })}
          palette={palette}
          onPalette={(next) => savePrefs({ paletteLight: next.light, paletteDark: next.dark })}
          providers={state.providers}
          tools={state.tools}
          engineActions={engineActions}
          onRefresh={() => {
            void api.refreshProviders().catch(() => undefined);
            void api.refreshTools().catch(() => undefined);
          }}
          onInstallIeum={() => setIeumAppOpen(true)}
          onDone={() => {
            setOnboardingAgain(false);
            // Left before 쓰던 도구 came up: the card asks once at the next start, not right after this.
            setToolsCardClosed(true);
            if (prefs.onboarding !== "done") savePrefs({ onboarding: "done" });
          }}
          personal={connections ? { view: connections.view, answer: async (answer, picks) => { connections.set(await api.answerConnections(answer, picks)); } } : undefined}
        />
      ) : null}
      {/* 0.6.2 C: the question once on the first start after updating (an install that already did the first run). Closing it is 나중에. */}
      {connections?.view?.ask && prefs.onboarding === "done" && !onboardingUp && !toolsCardClosed && settingsAt === null && !setupTerminal ? (
        <FeatureDialog title="쓰던 도구" description="이 컴퓨터의 Claude Code와 Codex에 넣어 둔 도구를 Workbench에서도 쓸 수 있습니다."
          onClose={() => { setToolsCardClosed(true); void api.answerConnections("later").then(connections.set).catch(fail); }}>
          <PersonalToolsQuestion view={connections.view} autoFocus headingLevel={3}
            onAnswer={async (answer, picks) => { connections.set(await api.answerConnections(answer, picks)); setToolsCardClosed(true); }} />
        </FeatureDialog>
      ) : null}
      {engineMenu ? <EngineMenu provider={engineMenu.provider} x={engineMenu.x} y={engineMenu.y} onClose={closeEngineMenu} /> : null}
      {contextMenu ? <ContextMenu request={contextMenu} onClose={closeContextMenu} /> : null}
      {/* Opened from a row's menu or a ⋯: closing returns the focus there, not to the page. */}
      {moveAsk ? <MoveQuestion name={moveAsk.name} certain={moveAsk.certain} same={moveAsk.same} onSave={moveAsk.go} onDrop={moveAsk.drop} onClose={() => setMoveAsk(null)} /> : null}
      {unsavedAsk ? <FromMenu><ConfirmDialog title="저장하지 않은 내용이 있습니다" tone="primary" lines={[unsavedAsk.certain ? `「${unsavedAsk.name}」에 저장하지 않은 편집이 있습니다. 저장한 뒤 계속합니다.` : `「${unsavedAsk.name}」 편집기에 저장하지 않은 편집이 있을 수 있습니다. 저장을 확인한 뒤 계속합니다.`]} confirmLabel="저장하고 계속" busyLabel="저장하는 중…"
        onConfirm={async () => unsavedAsk.answer(true)} onClose={() => { unsavedAsk.answer(false); setUnsavedAsk(null); }} /></FromMenu> : null}
      {refusedTrash ? <FromMenu><ConfirmDialog title="휴지통으로 옮길 수 없습니다" tone="primary" lines={[refusedTrash.reason, "목록에서만 빼면 파일은 그대로 둡니다."]} confirmLabel="목록에서 빼기" busyLabel="빼는 중…"
        onConfirm={() => removeDoc(refusedTrash.artifact, "unlisted")} onClose={() => setRefusedTrash(null)} /></FromMenu> : null}
      {importing && api ? <HangulImportDialog api={api} target={importing} onOpen={(id) => docActions.openArtifact(id)} onClose={() => setImporting(null)} /> : null}
      {exporting && api ? <FromMenu><HangulExportDialog api={api} artifact={exporting.artifact} editor={exporting.editor} onOpen={(id) => docActions.openArtifact(id)} onDone={(made) => exporting.settle?.({ ok: true, path: made.path })} onClose={() => { if (exporting.settle) exporting.settle({ ok: false }); setExporting(null); }} /></FromMenu> : null}
      {renamingDoc && api ? <FromMenu><DocRenameDialog artifact={renamingDoc} rename={api.renameDocument} notify={setToast} onClose={() => setRenamingDoc(null)} /></FromMenu> : null}
      {renamingSession ? <FromMenu><RenameDialog title="문서 AI 이름 바꾸기" value={renamingSession.purpose} onSave={(purpose) => api ? api.updateSession(renamingSession.id, { purpose }).then(() => undefined) : Promise.resolve()} onClose={() => setRenamingSession(null)} /></FromMenu> : null}
      {systemTrashDoc ? <FromMenu><ConfirmDialog title="원본 파일을 시스템 휴지통으로 옮길까요?" lines={[systemTrashDoc.path, "이 컴퓨터의 휴지통에서 파일을 복구할 수 있습니다."]} confirmLabel="휴지통으로 이동" busyLabel="이동 중…" onConfirm={() => removeDoc(systemTrashDoc, "system-trash")} onClose={() => setSystemTrashDoc(null)} /></FromMenu> : null}
      {sessionDelete && api ? <FromMenu><ConfirmDialog title={"「" + sessionDelete.session.purpose + "」 대화를 삭제할까요?"}
        lines={["Workbench 대화 기록 " + sessionDelete.messages + "개와 예약 " + sessionDelete.schedules + "개를 삭제합니다.", "프로젝트 파일과 엔진 자체 대화 기록은 보존됩니다."]} confirmLabel="대화 삭제" busyLabel="삭제 중…"
        onConfirm={() => api.deleteSession(sessionDelete.session.id)} onClose={() => setSessionDelete(null)} /></FromMenu> : null}
      {docSort && api ? <DocSortDialog api={api} scope={docSort} title={docSortTitle(docSort)} workOf={(id) => stateRef.current.artifacts[id]?.workId} onClose={() => setDocSort(null)} onToast={setToast} /> : null}
      {deletingWork ? <ProjectDeleteDialog work={deletingWork} sessions={Object.values(state.sessions).filter(session => session.workId === deletingWork.id).length}
        trashedDocuments={Object.values(state.removedArtifacts).filter(artifact => artifact.workId === deletingWork.id && artifact.removed?.kind === "trash").length} onDelete={() => deleteProject(deletingWork)} onClose={() => setDeletingWork(null)} /> : null}
      {newDocument && api ? <NewDocumentDialog api={api} state={state} request={newDocument} onClose={() => setNewDocument(null)} onOpen={artifact => setViewOf(newDocument.paneId, { kind: "document", artifactId: artifact.id, proposalId: null }, artifact)} /> : null}
      {newDirectory && api && state.workspaces[newDirectory] ? <NewDirectoryDialog api={api} workspace={state.workspaces[newDirectory]!} onClose={() => setNewDirectory(null)} onCreated={created => setToast({ text: `폴더를 만들었습니다: ${created.path}`, action: { label: inDesktop ? "폴더 열기" : "경로 복사", run: () => void openPath(created.path) } })} /> : null}
      {paletteOpen ? (
        <SearchPalette
          api={api}
          state={state}
          commands={paletteCommands}
          mode={paletteOpen}
          onOpenSession={openSession}
          onOpenHit={(session, itemId) => {
            openSession(session);
            setFocusItem({ sessionId: session.id, itemId, nonce: Date.now() });
          }}
          onOpenWork={openWorkNow}
          onOpenProject={single ? undefined : actions.openProject}
          onOpenRight={single ? undefined : (item) => placeItem(item, "right")}
          onOpenDoc={(artifact) => docActions.openArtifact(artifact.id)}
          onOpenNote={single ? undefined : (path, location) => setView({ kind: "pkm", target: { kind: "note", path, location } })}
          onOpenView={single ? undefined : (id) => setView({ kind: "pkm", target: { kind: "view", id } })}
          onClose={() => { setPaletteOpen(null); setPaletteSeed(""); }}
          initialQuery={paletteSeed}
        />
      ) : null}
      {switcher !== null ? <Switcher state={state} sessions={switchable} index={switcher} unseen={unseen} /> : null}
      <LinkLayer api={api} inDesktop={inDesktop} />
      {propertyTemplateOpen ? <TemplateDialog api={api} onClose={() => setPropertyTemplateOpen(false)} onSaved={() => setToast("속성 템플릿을 저장했습니다. 모든 프로젝트의 속성 칸이 따릅니다.")} onError={fail} /> : null}
      {folderTemplateId && state.folders[folderTemplateId] ? <FolderTemplateDialog api={api} folder={state.folders[folderTemplateId]!} onClose={() => setFolderTemplateId(null)} onSaved={() => setToast("폴더 노트 템플릿을 저장했습니다. 새 노트를 만들 때 적용합니다.")} onError={fail} /> : null}
      {importOpen ? <ImportDialog api={api} onClose={() => setImportOpen(false)} onOpen={openImported} onError={fail} /> : null}
      {reviewing && state.sessions[reviewing]?.worktree ? (
        <WorktreeReview api={api} session={state.sessions[reviewing]} managed={state.workspaces[state.sessions[reviewing].workspaceId ?? ""]?.managed ?? true} onClose={() => setReviewing(null)} onToast={setToast} onError={fail} />
      ) : null}
      {scheduling && state.sessions[scheduling] ? (
        <ScheduleDialog api={api} session={state.sessions[scheduling]} schedules={state.schedules} onClose={() => setScheduling(null)} onError={fail} onOpenSession={id => { const target = state.sessions[id]; if (target) { setScheduling(null); openSession(target); } }} />
      ) : null}
      {picker ? (
        <SessionPicker
          state={state}
          workId={picker.workId}
          excludeSessionId={picker.excludeSessionId}
          onPick={(session) => {
            picker.resolve(session);
            setPicker(null);
          }}
          onNew={async (provider) => {
            const target = state.works[picker.workId];
            const created = target ? await actions.newSession(target, provider) : null;
            picker.resolve(created);
            setPicker(null);
          }}
          onClose={() => {
            picker.resolve(null);
            setPicker(null);
          }}
        />
      ) : null}

      <VaultDialogHost pickFolder={inDesktop ? pickFolderNative : null} />
    </div>
    </PkmProvider>
    </PaneActionsContext.Provider>
    </LinkContext.Provider>
    </DocContext.Provider>
    </ShownPanelsContext.Provider>
    </UnseenContext.Provider>
    </AppearanceContext.Provider>
    </ResourcesContext.Provider>
    </DesktopPickContext.Provider>
    </VoiceEnvironment.Provider>
    </ConnectionsContext.Provider>
  );
}
