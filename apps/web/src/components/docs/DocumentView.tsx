import { cappedHere, shownAccess } from "../../session-cap.ts";
import { StaleProposal } from "./StaleProposal.tsx";
import type { ProposalMergePreview } from "@workbench/contracts";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ensureEditorAiShown, hasEditorAi } from "../../editor-ai.ts";
import { failure, type Notify } from "../../top-notice.ts";
import { diagramComponents } from "../Diagram.tsx";
import { obsidianComponents } from "../../markdown/obsidian.tsx";
import { NotePreview } from "../../markdown/front-matter.tsx";

const DRAWN = diagramComponents();
import { PROVIDER_LABEL, accessFor, type AccessMode, isLegacyFormat, isOfficeFormat, type CreateTarget, type Artifact, type ArtifactRevision, type Attachment, type DocRef, type DocRefInput, type LegacyFormat, type Proposal, type Provider, type Session, type Work } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../../api.ts";
import { rowState } from "../../row-state.ts";
import { StateMark } from "../StateMark.tsx";
import { isBusy, turnRunning, type State } from "../../state.ts";
import { Composer } from "../Composer.tsx";
import { modelInheritance, ModelPicker, type ModelChoice } from "../ModelPicker.tsx";
import { PendingFiles, usePendingFiles } from "../Attachments.tsx";
import { DocContext, FormatBadge, removedLine } from "../DocCards.tsx";
import { LegacyConvert } from "./LegacyConvert.tsx";
import { EngineMark } from "../EngineMark.tsx";
import { PartialNote } from "../Recovery.tsx";
import { Icon } from "../Icon.tsx";
import { Popover, MenuItem } from "../Popover.tsx";
import { DiffView } from "./DiffView.tsx";
import { HtmlView } from "./HtmlView.tsx";
import { MarkdownEditor, type EditorSelection } from "./MarkdownEditor.tsx";
import { PdfView } from "./PdfView.tsx";
import { PageZoomControl } from "./PageZoom.tsx";
import { pageZoomKey, stepPageZoom, usePageZoom } from "../../page-zoom.ts";
import { HwpxView } from "./HwpxView.tsx";
import { DesignView, type DesignHandle, type DesignStatus } from "./DesignView.tsx";
import { DesignCompare } from "./DesignCompare.tsx";
import type { ThumbSource } from "../../design.ts";
import { OfficeView } from "./OfficeView.tsx";
import { OfficeEditor, type OfficeHandle, type OfficeStatus } from "./OfficeEditor.tsx";
import type { ReactNode } from "react";
import type { MentionItem } from "../../mention.ts";
import { CreateChip, CreateTargetButton, stemOf } from "../CreateTarget.tsx";
import { OfficeCompare } from "./OfficeCompare.tsx";
import { QueuedList } from "../WorkView.tsx";
import { engineChoices } from "../../engines.ts";
import { canCutIn, enterWhileBusyOf } from "../../cut-in.ts";
import { AccessPicker } from "../SessionControls.tsx";
import { AgentColumn } from "../companion/AgentColumn.tsx";
import { Beside, useStoredRatio } from "../companion/Beside.tsx";
import { companionMinimum } from "../../companion.ts";
import { EditorView } from "@codemirror/view";
import { registerNoteTarget } from "../../conversation/outline.ts";
import { InlineDraw, drawExtension } from "./InlineDraw.tsx";
import { docPictureComponents } from "../ImageGen.tsx";
import { useKeptPosition } from "../../workmodes.ts";
import { useDocImages } from "./DocImages.tsx";
import type { TabUiState } from "../../panes.ts";
import { useDocumentSession } from "../../document-session.ts";
import { clearRecoveredDraft, keepDraft, newestDraft } from "../../document-drafts.ts";
import { useKeepAwake } from "../../tab-sleep.ts";
import { readDraft, writeDraft } from "../../draft.ts";
import { markDiscarded } from "../../discarded-edits.ts";
import { registerDocumentCommands } from "../../document-commands.ts";
import { useDocumentReferences } from "../../document-references.ts";
import { DocMenu, type DocMenuAction, type DocView } from "./DocMenu.tsx";
import { DocNoticeLine } from "./DocNotice.tsx";
import { HandoverBar } from "../../team/StepHands.tsx";
import { DocProposalBand } from "./DocProposalBand.tsx";
import { TONE_OF, orderNotices, revisionWord, type DocNotice } from "./doc-notices.ts";
import "../../styles/doc-head.css";
import "../../styles/doc-cover.css";
import { DocCover } from "./DocCover.tsx";
import { COVER_DRAW_WAIT_MS, COVER_HOLD_MS, COVER_PAGE_WAIT_MS, PAGE_DRAWN_KINDS, coverKind, coverOf, useCover } from "../../doc-cover.ts";
import { READING_LINE, firstView, isTyping, readDocOpen, readingView, useDocOpen } from "../../doc-open.ts";
import { useShownPanel } from "../../completion-notifications.ts";
import { NoteBanner } from "../../conversation/NoteBanner.tsx";
import { DOCK_READY_WAIT_MS, DOCK_RETRY_MS, EDITOR_MIN_WIDTH, REVEAL_WAIT_MS, documentAgentParent, documentConversationShown, editorAiIsEntry, hostedView, editorKeepsAiPanel, isOfficeEditing, isRichTextEditor, isWordEditor, narrowPaneStep, narrowView, otherDocumentAgent, reportsAiSidebar, type AgentReveal } from "./document-modes.ts";
import type { OfficePresentation } from "../../../../../packages/contracts/src/office-output.ts";

/** Save operations only; "unsaved" is derived from the text, never stored (no stale overwrite). */
type SaveState = "idle" | "saving" | "failed" | "conflict";
type Conflict = { code: string; message: string } | null;

const TEXT_FORMATS = new Set(["markdown", "text", "html", "hwpx", "hwp", "xmind", "epub"]);

/**
 * The document AI column's share of the tab by default: the document keeps its reading and editing
 * width first (U4's rule) — at 1440 the column is about a third, never half.
 */
const AGENT_COLUMN_SHARE = 0.34;

/** `mode` (0.6.4 D2): how the composer sent it while the AI works — the mode its key showed is the one sent. */
export type DocSend = (target: Session | null, text: string, refs: DocRef[], handoffTo: Session | null, create: CreateTarget | null, attachments: Attachment[], mode?: "auto" | "queue" | "interrupt") => Promise<boolean>;

/**
 * A document in the central area (mockup 03). Saving makes a revision; requests carry the saved
 * revision; AI changes arrive as proposals bound to the revision they were made from.
 */
export default function DocumentView({
  api: rootApi,
  state,
  artifactId,
  focusProposalId,
  focusItem,
  onFocusDone,
  work,
  session: mainSession,
  onBack,
  onSessionMenu,
  onAgentDrawn,
  onEditorHandle,
  revealAgent = null,
  onRevealDone,
  onSend,
  onPickTarget,
  onAiSettings,
  onExternalSetup,
  onOpenArtifact,
  onPresent,
  pickFile,
  onToast,
  tabs,
  openDocIds,
  onLeaveGuard,
  onMcpClose,
  onAnswer,
  queued,
  onStop,
  onAccess,
  onReview,
  onRead,
  hosted,
  onBeside,
  uiState,
  onUiState,
  visible = true,
}: {
  /** Its tab is the one on screen (a background tab stays mounted, hidden). */
  visible?: boolean;
  uiState?: TabUiState;
  onUiState?: (state: TabUiState) => void;
  /** The waiting requests of the document's AI: send now, edit, remove — as in a conversation. */
  queued?: import("../WorkView.tsx").WorkActions["queued"];
  /** 0.6.4 D2: 중단 of the document AI's running turn (as the main chat's key). */
  onStop?: (session: Session) => void;
  /** 0.6.4 D2: the document AI's access (the main chat's picker and handler). */
  onAccess?: (session: Session, mode: AccessMode) => void;
  /** The proposal the compare view shows ("검토"), null when it closes. */
  onReview?: (proposalId: string | null) => void;
  /** "읽기": the document filling the window, a page at a time. */
  onRead?: () => void;
  /**
   * The document is a conversation's companion (beside it, in that conversation's tab): asking
   * goes to that conversation, so this view shows no AI of its own. Its head closes it, or opens
   * it wide in a tab of its own.
   */
  hosted?: {
    onClose: () => void;
    /** "탭으로 열어 고치기": the document's own tab, where it is edited. */
    onWide: () => void;
    /** "문서 AI": this document's AI, in the document's own tab with its conversation open. */
    onAgent?: (agent: Session) => void;
    /** It lies over the conversation (no room for both): its head carries the way back to the conversation, by name. */
    over?: boolean;
    /** What the covered conversation is doing (e.g. 승인 필요), said on the way back. */
    back?: string | null;
  };
  /** "대화 옆에" (나란히): move this document beside its conversation, in that conversation's tab. */
  onBeside?: () => void;
  /** Answer an approval of the document's AI in its column, without leaving the document. */
  onAnswer?: (session: Session, itemId: string, decision: "accept" | "decline", response?: import("@workbench/contracts").OfficeInteractionResponse) => void;
  /** Register how to save edits only this view holds (the Word editor) before the app leaves it. */
  /** `discard`: the tab closes on the person's 저장하지 않고 옮기기 — nothing is saved, this view's kept copy goes. */
  onLeaveGuard?: (guard: ((reason?: "close" | "discard") => Promise<void>) | null) => void;
  /** Called only after the explicit MCP save/discard operation has settled. */
  onMcpClose?: () => void;
  /** Open document tabs of this work. */
  tabs?: ReactNode;
  openDocIds?: string[];
  api: Api;
  state: State;
  artifactId: string;
  focusProposalId: string | null;
  focusItem?: { sessionId: string; itemId: string; nonce: number } | null;
  onFocusDone?: () => void;
  work: Work;
  session: Session | null;
  onBack: () => void;
  /** This document AI's actions (rename, archive, mute, schedule…), from its conversation's head. */
  onSessionMenu?: (session: Session, x: number, y: number) => void;
  /** The AI this view draws (null while it has none): what counts as looked at for this document. */
  onAgentDrawn?: (artifactId: string, sessionId: string | null) => void;
  /** This view's editor, asked directly for unsaved edits (and to save them) before the document leaves the list. */
  onEditorHandle?: (artifactId: string, viewId: string, handle: import("../../doc-editors.ts").EditorHandle | null) => void;
  /** A row click on one of this document's AIs that no view has acted on yet. */
  revealAgent?: AgentReveal | null;
  /** This view acted on that request (the app forgets it, unless a newer one replaced it). */
  onRevealDone?: (artifactId: string, request: AgentReveal) => void;
  onSend: DocSend;
  /** Opens the "어느 세션에 보낼까요?" picker; resolves with the chosen session. */
  onPickTarget: () => Promise<Session | null>;
  onAiSettings: () => void;
  onExternalSetup: () => void;
  onOpenArtifact: (artifactId: string, scope?: Pick<Artifact, "workId" | "workspaceId"> & { preserveSource?: boolean }) => void;
  onPresent?: (value: OfficePresentation) => void;
  pickFile?: ((folder: string) => Promise<string | null>) | null;
  onToast: Notify;
}) {
  const artifact = state.artifacts[artifactId] as Artifact | undefined;
  const docContext = useContext(DocContext);
  const [agent, setAgent] = useState<Session | null>(null);
  const [agentError, setAgentError] = useState("");
  const [agentRetry, setAgentRetry] = useState(0);
  const [agentChanging, setAgentChanging] = useState(false);
  const agentChangingRef = useRef(false);
  // A document tab owns its child conversation for its entire lifetime. Selecting
  // another tab/main chat must not tear down its writer lease or its running AI.
  // One source of truth: the AI drawn is the one the pane's session names (a click on its row);
  // otherwise the conversation the view opened with.
  // A phone joined to this PC: it reads documents (page view, text), it does not edit them here.
  const remoteReader = rootApi.isRemote === true;
  const [openedWith] = useState(() => mainSession?.id ?? null);
  const parentId = documentAgentParent(artifactId, mainSession, openedWith);
  const agentScope = useRef({ artifactId, parentId });
  agentScope.current = { artifactId, parentId };
  useEffect(() => {
    let cancelled = false;
    // The writer lease belongs to this view, not to the AI shown: switching keeps the current AI
    // until the next one arrives (never null in between), so the lease is never closed and re-opened.
    setAgentError("");
    // A phone joined to the PC only reads documents: the device channel carries no document AI or
    // writer lease, so none is asked for (it was refused, and the document never left its skeleton).
    if (remoteReader) return;
    void rootApi.documentSession(artifactId, parentId).then((next) => { if (!cancelled) setAgent(next); }, (error) => { if (!cancelled) setAgentError(error instanceof Error ? error.message : String(error)); });
    return () => { cancelled = true; };
  }, [rootApi, artifactId, parentId, agentRetry]);
  const storedAgent = agent ? state.sessions[agent.id] : null;
  const drawn = agent && (!storedAgent || agent.updatedAt > storedAgent.updatedAt) ? agent : storedAgent;
  // The gateway sends nothing to an archived conversation, so the view never offers one as the
  // place to type. `agent` stays (the writer lease is this view's, not the AI's); the conversation
  // is another live AI of the document, or none until the person starts one.
  const ended = drawn?.archivedAt ? drawn : null;
  const session = ended ? null : drawn;
  const [agentNote, setAgentNote] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const sessionsNow = useRef(state.sessions);
  sessionsNow.current = state.sessions;
  useEffect(() => {
    if (!ended) return;
    const other = otherDocumentAgent(sessionsNow.current, artifactId, ended);
    if (!other) return;
    let cancelled = false;
    void rootApi.documentSession(artifactId, other.id).then((next) => {
      if (cancelled) return;
      setAgent(next);
      setAgentNote(`보던 문서 AI 대화는 보관했습니다 · 이 문서의 다른 문서 AI(${PROVIDER_LABEL[next.provider]})로 이어집니다`);
    }, (error) => { if (!cancelled) setAgentError(error instanceof Error ? error.message : String(error)); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended?.id, rootApi, artifactId]);
  useEffect(() => { onAgentDrawn?.(artifactId, session?.id ?? null); }, [onAgentDrawn, artifactId, session?.id]);
  const canEditFormat = Boolean(artifact);
  // Beside a conversation the document is only read: that view never asks for the writer lease.
  const lease = useDocumentSession(rootApi, artifact && agent ? artifactId : null, session?.id ?? null, canEditFormat && !hosted);
  const api = lease.api;
  const references = useDocumentReferences(rootApi, artifactId, useCallback((text: string) => onToast(failure(text)), [onToast]));
  const [attachOpen, setAttachOpen] = useState(false);
  const everWriter = useRef(false);
  if (lease.canWrite) everWriter.current = true;
  const recoveredDraft = useRef<ReturnType<typeof newestDraft>>(null);
  const [legacyHangulDraft, setLegacyHangulDraft] = useState<ReturnType<typeof newestDraft>>(null);
  // Pasted or dropped pictures: a link in Markdown (R2 or the work folder), refused in the Hangul text view.
  const docImages = useDocImages(api, artifact, onToast);
  // The document's AI as a conversation column beside it (never while the document is itself a
  // conversation's companion: there the conversation it is beside takes the questions).
  const [aiOpenState, setAiOpenState] = useState(false);
  const aiOpen = aiOpenState;
  /** The tab has had a wish for the document's AI (a person's choice, or a flow acting for them): the drawn dock's remembered state is then not taken. */
  const aiChosen = useRef(false);
  const setAiOpen = useCallback((open: boolean) => { aiChosen.current = true; setAiOpenState(open); }, []);
  /** While the Hangul editor is here: the column shown beside it for a notice's target or a waiting approval (the dock cannot show those). */
  const [columnHere, setColumnHereState] = useState(false);
  /** Set at once (an effect of the same commit, e.g. the row-click reveal, must see it). */
  const columnHereNow = useRef(false);
  columnHereNow.current = columnHere;
  const setColumnHere = useCallback((open: boolean) => { columnHereNow.current = open; setColumnHereState(open); }, []);
  const dockEntryNow = useRef(false);
  const [columnRatio, setColumnRatio] = useStoredRatio("workbench.agentColumn.document", AGENT_COLUMN_SHARE);
  // Notification/search targets can refer to an older child conversation. Keep its exact
  // transcript separate from this editor's current agent and writer registration.
  const [focusedConversationId, setFocusedConversationId] = useState<string | null>(null);
  const focusedConversation = focusedConversationId ? state.sessions[focusedConversationId] : undefined;
  useEffect(() => {
    if (hosted || !focusItem || state.sessions[focusItem.sessionId]?.documentAgent?.artifactId !== artifactId) return;
    setFocusedConversationId(focusItem.sessionId);
    // While the Hangul editor is here the dock cannot show this conversation: the column shows it beside the editor.
    if (dockEntryNow.current) setColumnHere(true); else setAiOpen(true);
  }, [artifactId, focusItem?.nonce, focusItem?.sessionId, state.sessions, Boolean(hosted)]);
  const textual = artifact ? TEXT_FORMATS.has(artifact.format) : false;
  const [base, setBase] = useState<{ revision: number; text: string } | null>(null);
  const [text, setText] = useState("");
  const latestText = useRef(text);
  latestText.current = text;
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [conflict, setConflict] = useState<Conflict>(null);
  const hangul = artifact?.format === "hwpx" || artifact?.format === "hwp";
  const office = artifact ? isOfficeFormat(artifact.format) : false;
  const wordEditor = isWordEditor(artifact?.format);
  const richTextEditor = isRichTextEditor(artifact?.format);
  const [docOpen] = useDocOpen();
  const [mode, setMode] = useState<"edit" | "preview" | "split" | "render" | "source" | "pages" | "rich">(() =>
    // Beside a conversation every format opens in the app's own read view: no embedded editor
    // there (its own AI panel and input would sit next to the conversation's input).
    hosted ? hostedView(artifact?.format, remoteReader)
      // 쪽 보기로 먼저 열기 (설정 › 문서 도구): a new or woken tab shows its pages; the editor starts on the first wish to edit.
      // A phone joined to the PC opens documents in their page view: the editors run on the PC, not over the device channel.
      : (remoteReader ? readingView(artifact?.format) : firstView(readDocOpen(), artifact, uiState, false)) ?? (hangul && uiState?.mode === "pages" ? "edit" : uiState?.mode && ["edit", "preview", "split", "render", "source", "pages", "rich"].includes(uiState.mode) ? uiState.mode as "edit" | "preview" | "split" | "render" | "source" | "pages" | "rich"
      : richTextEditor ? "rich" : wordEditor ? "edit" : office ? "pages" : "edit"),
  );
  /**
   * A Word or PowerPoint tab that starts in 쪽 보기 first asks the gateway whether this revision's
   * page pictures exist (a small JSON, never a render): without them (still being made, refused for
   * low memory, over the size bound) the editor opens as before — the person never looks at an empty
   * 쪽 보기 or a wait for pictures (doc-default, point d). Nothing is drawn for the moment of asking.
   */
  // A phone: a document made a moment ago opens its tab before it reaches the phone's state (the device channel is
  // slower), so its view was chosen without its kind. Once it arrives, the view is the 문서 list's (Hangul as pages).
  const kindAtStart = useRef(artifact?.format);
  useEffect(() => {
    if (!remoteReader || kindAtStart.current !== undefined || !artifact?.format) return;
    kindAtStart.current = artifact.format;
    const view = hosted ? hostedView(artifact.format, true) : readingView(artifact.format);
    if (view) setMode(view);
  }, [remoteReader, artifact?.format, hosted]);
  const [pagesAsked, setPagesAsked] = useState(() => !hosted && !remoteReader && mode === "pages" && (artifact?.format === "docx" || artifact?.format === "pptx"));
  useEffect(() => {
    if (!pagesAsked || !artifact) return;
    let live = true;
    const answered = (found: boolean) => { if (!live) return; setPagesAsked(false); if (!found) setMode((current) => (current === "pages" ? "edit" : current)); };
    coverOf(artifactId, artifact.revision).then((cover) => answered(Boolean(cover)), () => answered(false));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagesAsked]);
  const officeEditing = isOfficeEditing(artifact?.format, mode);
  // The read views a document offers beside a conversation.
  const hostedViews: Array<["preview" | "edit" | "pages" | "render" | "source", string]> = artifact?.format === "markdown" ? [["preview", "미리보기"], ["edit", "원문"]]
    : office ? [["pages", "쪽 보기"], ["preview", "글 보기"]]
    : artifact?.format === "html" ? [["render", "화면"], ["source", "원문"]] : [];
  // A pane too narrow for the embedded editor (its text would wrap a few characters a line) shows
  // the app's own view of the format instead, with one line saying so. `narrowAuto`: that view was
  // the app's choice; `forcedEditor`: the person asked for the editor all the same.
  const editorMode = richTextEditor ? "rich" as const : "edit" as const;
  const [narrowAuto, setNarrowAuto] = useState(false);
  const [forcedEditor, setForcedEditor] = useState(false);
  /** The pane is too narrow for the editor, which stays because it reports unsaved edits: the other view is offered. */
  const [narrowOffer, setNarrowOffer] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  // The tab keeps the view the person has: the stand-in for a narrow pane is not remembered.
  // Leaving the editor ends "edited in this visit" (a woken tab then follows 쪽 보기 first again).
  useEffect(() => { onUiState?.({ mode: narrowAuto ? editorMode : mode, ...(!narrowAuto && mode !== editorMode ? { edited: false } : {}) }); }, [mode, narrowAuto, editorMode, onUiState]);
  const [editorAi, setEditorAi] = useState<boolean | null>(null);
  /** The editor says the person turned its own AI panel off (설정 › 연결): 문서 AI is the column then (never for Hangul). */
  const [editorAiOff, setEditorAiOff] = useState(false);
  // A click on this document's AI row, held by the app until this view acts on it: the AI's
  // conversation column opens, whatever the document is shown in. One exception: Word says
  // whether its own AI sidebar is open, and while it is, the conversation is already on screen
  // there — the column is not put beside it too. Only the pane whose session is that AI answers,
  // once, and then hands the request back.
  const revealed = useRef<AgentReveal | null>(null);
  const format = artifact?.format;
  // Without the writer lease an Office document shows its pages only: no editor on this screen.
  const editorHere = everWriter.current;
  const leaseKnown = lease.ready || Boolean(lease.error);
  const officeRef = useRef<OfficeHandle>(null);
  const [officeStatus, setOfficeStatus] = useState<OfficeStatus>({ dirty: false, revision: null, conflict: null, changed: false, same: false });
  // Edits in the editor on this visit: a tab that sleeps (its edits saved on the way) wakes in its editor (doc-default, point e).
  useEffect(() => { if (officeStatus.dirty && officeEditing) onUiState?.({ edited: true }); }, [officeStatus.dirty, officeEditing, onUiState]);
  // The document's first page over its editor while the editor boots (doc-pages-first): the
  // picture of the revision it opens, gone once the editor has opened AND drawn. "Opened" comes
  // before the page is drawn (PowerPoint: ~1.1 s before, measured); the editor's AI panel reports
  // itself drawn with the page, so that report ends the picture (a short hold lets the page paint);
  // an editor whose panel is turned off ends it COVER_DRAW_WAIT_MS after "opened".
  const [editorShown, setEditorShown] = useState(false);
  const [editorDrawn, setEditorDrawn] = useState(false);
  const [confirmDrop, setConfirmDrop] = useState(false);
  const [selection, setSelection] = useState<EditorSelection>(null);
  const [compare, setCompare] = useState<{
    title: string;
    before: string;
    after: string;
    beforeLabel: string;
    afterLabel: string;
    proposal?: Proposal;
    merge?: ProposalMergePreview;
    current?: string;
    /** Designs are compared as pictures, page by page. */
    design?: { before: ThumbSource; after: ThumbSource };
    /** Word/PowerPoint/Excel proposals: rendered pages, or the text difference. */
    office?: boolean;
  } | null>(null);
  const design = artifact?.format === "design";
  const designRef = useRef<DesignHandle>(null);
  const [designStatus, setDesignStatus] = useState<DesignStatus>({ state: "idle", revision: null });
  /** The Hangul safety net's warnings (a save that may have lost something, or went unchecked): notices until closed. */
  const [hangulWarnings, setHangulWarnings] = useState<string[]>([]);
  // (A warning during a leave-save also reaches the app-level notice: OfficeEditor does it, tech review T1.)
  const onHangulWarning = useCallback((warning: string) => setHangulWarnings((list) => (list.includes(warning) ? list : [...list, warning])), []);
  const [viewing, setViewing] = useState<{ revision: number; text: string } | null>(null);
  const officeEditorHere = officeEditing && everWriter.current;
  const coverHere = coverKind(format);
  /** This kind's page says when it is drawn at its fitted place (PowerPoint): only that ends the picture. */
  const pageDrawnKind = Boolean(coverHere && PAGE_DRAWN_KINDS.has(coverHere));
  // From the tab's first frame (the writer lease is still being asked for) until the editor has opened.
  const coverFor = officeEditing && !hosted && (everWriter.current || !leaseKnown);
  const editorBooting = coverFor && !(compare || viewing) && officeStatus.revision === null;
  useEffect(() => {
    if (editorBooting) { setEditorShown(false); return; }
    const timer = window.setTimeout(() => setEditorShown(true), editorDrawn ? COVER_HOLD_MS : pageDrawnKind ? COVER_PAGE_WAIT_MS : COVER_DRAW_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [editorBooting, editorDrawn, pageDrawnKind]);
  const cover = useCover(artifactId, artifact?.revision ?? 0, format, Boolean(coverHere) && coverFor && !editorShown);
  const coverShown = Boolean(cover && coverHere && coverFor && !(compare || viewing) && !editorShown);
  // The Hangul editor's own dock is the document's 문서 AI while the editor is on this screen and
  // shown (not under an older revision or a comparison: then the column is the AI, as in 글 보기).
  // aiOpen is the tab's one wish for the document's AI: the dock is brought to it here, the column
  // shows it elsewhere. The head's button shows what is on screen (the dock's own report), never the wish.
  const dockEntry = !hosted && officeEditing && editorAiIsEntry(format, editorAiOff) && editorHere && !(compare || viewing);
  dockEntryNow.current = dockEntry;
  const draftKey = `doc:${artifactId}`;
  /** What the drawn dock last said: drawn (`ready`), open, and on screen (`shown`: an open dock steps aside for a studio dialog at a narrow pane). Nothing is known before the editor draws it. */
  const [dock, setDock] = useState({ ready: false, open: false, shown: false });
  /** The person pressed 문서 AI to get it: open is not enough, it must be on screen (over a studio dialog, ruling D). Cleared once it is, or by a wish to close. */
  const [dockShowAsked, setDockShowAsked] = useState(false);
  /** The dock did not come to the wish after a few requests (or never appeared): said in one line. */
  const [dockStuck, setDockStuck] = useState(false);
  /** Presses of the head's 문서 AI while the dock is the entry: each one asks the dock afresh (after the failure line too). */
  const [dockPresses, setDockPresses] = useState(0);
  /** The tab has a wish for this visit of the editor (else the drawn dock's remembered state is taken). */
  const wishKnown = useRef(false);
  // What the person typed for this document's AI is ONE draft (ruling A, round 3): the stored draft
  // of the column's input (draftKey) is it, written at every keystroke in either input. The dock's
  // input mirrors it: a change the dock reports by itself (typed or sent there) becomes the draft; a
  // dock showing anything else (drawn fresh, drawn open by itself, kept hidden over a revision, closed
  // behind the column) is given the draft IN PLACE of what it held. So the newer typing always wins
  // and nothing is appended, doubled or brought back.
  /** The text the drawn dock's input holds as far as the tab knows; null: no drawn dock seen yet. */
  const dockText = useRef<string | null>(null);
  /** A draft put in the dock that it has not confirmed yet: its reports until then are not the person's typing. */
  const dockPut = useRef<string | null>(null);
  const putDraft = (text: string) => { dockPut.current = text; officeRef.current?.setAiDraft(text); };
  const syncDraft = (shown: string) => {
    if (dockPut.current !== null) {
      if (shown !== dockPut.current) return;
      dockPut.current = null;
    } else if (dockText.current !== null && shown !== dockText.current) {
      // The dock's input changed by itself: the person typed (or sent) there — the newest text is the draft.
      dockText.current = shown;
      if (readDraft(draftKey) !== shown) writeDraft(draftKey, shown);
      return;
    }
    dockText.current = shown;
    const draft = readDraft(draftKey);
    if (dockEntryNow.current && shown !== draft) putDraft(draft);
  };
  const wasDock = useRef(false);
  if (dockEntry && !wasDock.current) wishKnown.current = aiOpen || aiChosen.current;
  const leftDock = !dockEntry && wasDock.current;
  wasDock.current = dockEntry;
  /** A new editor page (left and back, or opened again in place): its dock is not the one the tab knew. */
  const forgetDock = () => { setDock({ ready: false, open: false, shown: false }); setDockShowAsked(false); dockText.current = null; dockPut.current = null; };
  const onEditorReload = () => { forgetDock(); setEditorDrawn(false); };
  useEffect(() => { if (!officeEditorHere) forgetDock(); }, [officeEditorHere]);
  useEffect(() => {
    if (!leftDock) return;
    setDockStuck(false);
    // A notice's target or an approval shown beside the editor stays open in the column.
    if (columnHere) { setColumnHere(false); setAiOpen(true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftDock]);
  // Back to the dock (from an older revision or a comparison, where the editor stayed drawn; or the
  // column beside the editor closed): the dock gets the draft if it shows anything else.
  useEffect(() => {
    if (!dockEntry || !dock.ready || columnHere || dockPut.current !== null || dockText.current === null) return;
    const draft = readDraft(draftKey);
    if (dockText.current !== draft) putDraft(draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dockEntry, dock.ready, columnHere, draftKey]);
  /** The person (or a flow acting for them) wants the document's AI open or closed. */
  const wishAi = (open: boolean) => { wishKnown.current = true; setDockStuck(false); setAiOpen(open); };
  const onEditorAi = (open: boolean, draft?: string, report?: { ready: boolean; person: boolean; shown?: boolean; off?: boolean }) => {
    if (report?.ready && !pageDrawnKind) setEditorDrawn(true);
    setEditorAi(report && !report.ready ? false : open);
    if (report) setEditorAiOff(Boolean(report.off));
    if (!editorAiIsEntry(format, report?.off) || !report) return;
    const shown = report.ready && open && (report.shown ?? true);
    setDock({ ready: report.ready, open: report.ready && open, shown });
    if (shown || !open) setDockShowAsked(false);
    if (!report.ready) { dockText.current = null; return; }
    syncDraft(draft ?? "");
    // The dock's own close button: that is the person's wish now. A first report with no wish yet: the dock's remembered state.
    if (report.person) wishAi(open);
    else if (!wishKnown.current) { wishKnown.current = true; setAiOpenState(open); }
  };
  /** Where the dock should be: closed while the column is beside the editor; null: no wish yet. */
  const dockWish = !dockEntry || !wishKnown.current ? null : columnHere ? false : aiOpen;
  // Kept until the dock agrees: sent when it is drawn and on every report that differs, then again
  // after a short back-off; after the last try the button stays as the dock is and one line says so.
  // Agreeing to a press for the AI means on screen; an open dock hidden for a studio dialog the person
  // did not ask over is left as it is (ruling C: it steps aside, the button is not pressed).
  const dockAgrees = dock.open === dockWish && !(dockWish && dockShowAsked && !dock.shown);
  useEffect(() => {
    if (dockWish === null || !dock.ready || dockAgrees) return;
    let tries = 0, timer = 0;
    const send = () => {
      officeRef.current?.setAiPanel(dockWish);
      timer = window.setTimeout(tries < DOCK_RETRY_MS.length - 1 ? send : () => setDockStuck(true), DOCK_RETRY_MS[tries]);
      tries += 1;
    };
    send();
    return () => window.clearTimeout(timer);
  }, [dockWish, dock.ready, dockAgrees, dockPresses]);
  // The editor has opened its document but never drew its dock: said, not waited for forever.
  const editorOpened = officeStatus.revision !== null;
  useEffect(() => {
    if (dockWish !== true || dock.ready || !editorOpened) return;
    const timer = window.setTimeout(() => setDockStuck(true), DOCK_READY_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [dockWish, dock.ready, editorOpened, dockPresses]);
  const dockFailed = dockStuck && dockWish !== null && !dockAgrees;
  /** What is on screen: the button's pressed look follows this, never the wish (nor an open dock hidden for a dialog). */
  const aiShown = dockEntry ? columnHere || dock.shown : aiOpen;
  useEffect(() => {
    const request = revealAgent;
    if (hosted || !request || revealed.current === request || !format || mainSession?.id !== request.sessionId) return;
    // In 쪽 보기 the document's AI works in its editor: a row's 문서 AI starts the editor with it open (doc-default, point b);
    // this effect then runs again with the editor and answers as for any editor.
    if (wordEditor && !(compare || viewing) && (mode === "pages" || (format === "pdf" && mode === "preview" && docOpen === "pages"))) { wishAi(true); setPagesAsked(false); setMode("edit"); return; }
    const act = (column: boolean) => {
      revealed.current = request;
      onRevealDone?.(artifactId, request);
      if (!column) return;
      setFocusedConversationId(null);
      setAiOpen(true);
    };
    // A notice's target shown beside the editor in the same moment is the AI on screen: the dock is not asked too.
    if (dockEntry) { if (!columnHereNow.current) wishAi(true); act(false); return; }
    if (!officeEditing || !reportsAiSidebar(format)) { act(true); return; }
    if (editorHere && editorAi !== null) { act(!editorAi); return; }
    // Pages only on this screen (edited elsewhere, or read-only): there is no sidebar here to show it.
    if (!editorHere && leaseKnown) { act(true); return; }
    // Whether this screen gets the editor, and whether its sidebar is open, is known shortly after
    // the view opens: wait for that, but not for ever.
    const timer = window.setTimeout(() => act(true), REVEAL_WAIT_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealAgent, mainSession?.id, format, officeEditing, editorAi, editorHere, leaseKnown, Boolean(hosted), dockEntry, mode]);
  // On screen: the conversation the column shows (this document's AI, or an older one opened in
  // its place), and Word's own AI sidebar while Word says it is open.
  const columnShows = !hosted && (dockEntry ? columnHere : aiOpen);
  useShownPanel(documentConversationShown({
    format: artifact?.format, mode, visible, sessionId: (officeEditing ? lease.registration?.view.sessionId : null) ?? session?.id ?? null,
    editorHere, editorHidden: Boolean(compare || viewing), editorAi, column: columnShows && !focusedConversation,
  }));
  useShownPanel(visible && columnShows && focusedConversation ? focusedConversation.id : null);
  const [includeDoc, setIncludeDoc] = useState(true);
  const [requestMode, setRequestMode] = useState<"edit" | "review">("edit");
  const [handoffTo, setHandoffTo] = useState<Session | null>(null);
  // Other documents mentioned with "@" (read as material), and a new document as the result.
  const [others, setOthers] = useState<string[]>([]);
  // Pictures and files pasted or dropped into the input below the document go with the request.
  const pending = usePendingFiles(
    (file) =>
      api.uploadAttachment(file, artifact?.workId ?? work.id).catch((error: unknown) => {
        onToast(failure(error instanceof Error ? error : "파일을 올리지 못했습니다."));
        return null;
      }),
    `doc:${artifactId}`,
  );
  const [create, setCreate] = useState<CreateTarget | null>(null);
  const [targetOpen, setTargetOpen] = useState(false);
  const saving = useRef<Promise<number | null> | null>(null);
  const savingText = useRef<string | null>(null);
  // Revisions this view saved itself: their events must not look like someone else's change.
  const ownRevisions = useRef(new Set<number>());
  const timer = useRef<number | undefined>(undefined);
  // "그림": drawing at the cursor of a Markdown document, and its pictures in the preview.
  const markdownDoc = artifact?.format === "markdown";
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  const [drawOpen, setDrawOpen] = useState(false);
  // Tab sleep: a drawing being made is this view's alone until it is put into the text.
  useKeepAwake(drawOpen);
  const drawExtensions = useMemo(() => (markdownDoc ? [drawExtension(artifactId)] : undefined), [artifactId, markdownDoc]);
  const pictures = useMemo(() => (artifact ? docPictureComponents(DRAWN, work.id, artifact.path) : DRAWN), [work.id, artifact?.path]);
  const sourceAction = (sessionId: string, itemId: string) => docContext?.state.sessions[sessionId] ? () => docContext.actions.openSession(sessionId, itemId) : null;
  const previewComponents = useMemo(() => obsidianComponents({ ...pictures, ...docImages.components }), [pictures, docImages.components]);

  // Load the latest revision; recover a draft the app kept if the window closed before saving.
  const load = useCallback(async (recoverDraft = true) => {
    if (!textual) return;
    // What the view shows when the read begins.
    const shownAtStart = latestText.current;
    const result = await api.artifactText(artifactId);
    // 0.6.4 review (finding 5): a re-read that follows a newer revision can arrive while the person is already typing
    // — after the rich editor the source view shows the kept copy first, and a large file is slow to read. What was
    // typed meanwhile is theirs: it stays, against the revision it was typed on, and the newer revision is a conflict
    // to settle (as when another window saved under unsaved edits). The first read of a tab has nothing typed yet.
    if (!recoverDraft && latestText.current !== shownAtStart) {
      setConflict({ code: "revision_conflict", message: `다른 곳에서 새 판(${revisionWord(result.revision)})이 생겼습니다. 내 편집은 그대로 두었습니다.` });
      setSaveState("conflict");
      return;
    }
    setBase({ revision: result.revision, text: result.text });
    if ((artifact?.format === "xmind" || artifact?.format === "epub")) {
      setText(result.text); setSaveState("idle"); setConflict(null); return;
    }
    const draft = recoverDraft && lease.access().writeToken ? newestDraft(artifactId) : null;
    if (hangul) {
      // Earlier versions kept a Markdown patch, not an editor document. Keep it separate
      // from the live binary editor until the user explicitly reviews/applies that draft.
      if (recoverDraft) setLegacyHangulDraft(draft);
      setText(result.text); setSaveState("idle"); setConflict(null); return;
    }
    if (draft && draft.text !== result.text) {
      // Earlier Workbench drafts belong to its source editor. Recover there before changing
      // editors, rather than silently hiding those unsaved bytes behind a rich editor iframe.
      if (richTextEditor) setMode(artifact?.format === "html" ? "source" : "edit");
      recoveredDraft.current = draft;
      setText(draft.text);
      if (draft.baseRevision !== result.revision) {
        const old = await api.artifactText(artifactId, draft.baseRevision).catch(() => null);
        setBase({ revision: draft.baseRevision, text: old?.text ?? result.text });
        setSaveState("conflict");
        setConflict({ code: "revision_conflict", message: `${revisionWord(draft.baseRevision)}에서 저장하지 않은 편집을 되살렸습니다. 지금은 ${revisionWord(result.revision)}이니 차이를 보고 고르세요.` });
        return;
      }
      onToast("저장되지 않았던 편집을 되살렸습니다.");
    } else {
      setText(result.text);
    }
    setSaveState("idle");
    setConflict(null);
  }, [api, artifactId, textual, hangul, richTextEditor, artifact?.format, onToast, lease.access]);

  useEffect(() => {
    if (lease.ready || remoteReader) void load().catch((error: Error) => onToast(failure(error)));
  }, [load, onToast, lease.ready, remoteReader]);

  // Keep a local copy of unsaved edits.
  useEffect(() => {
    if (!base || !everWriter.current || hangul || (artifact?.format === "xmind" || artifact?.format === "epub")) return;
    keepDraft(artifactId, lease.viewId, text !== base.text ? { baseRevision: base.revision, text, at: Date.now() } : null);
  }, [artifactId, base, text, lease.viewId, hangul, artifact?.format]);

  const save = useCallback(async (): Promise<number | null> => {
    if (!lease.access().writeToken) {
      return (base && text !== base.text) || ["dirty", "saving", "conflict", "error"].includes(designStatus.state) || officeStatus.dirty ? null : (base?.revision ?? artifact?.revision ?? null);
    }
    // The design and Word editors save by themselves; make sure the last edits are in before anything is sent.
    if (design) return designRef.current ? designRef.current.flush() : (artifact?.revision ?? null);
    if (officeEditing) return officeRef.current ? officeRef.current.flush() : (artifact?.revision ?? null);
    if (!base) return artifact?.revision ?? null;
    if (text === base.text) return base.revision;
    if (saving.current) return saving.current;
    setSaveState("saving");
    savingText.current = text;
    const run = api
      .saveArtifact(artifactId, base.revision, text)
      .then((saved) => {
        ownRevisions.current.add(saved.revision);
        setBase({ revision: saved.revision, text });
        setSaveState("idle");
        setConflict(null);
        clearRecoveredDraft(recoveredDraft.current); recoveredDraft.current = null;
        return saved.revision;
      })
      .catch((error: unknown) => {
        if (error instanceof ApiRequestError && error.status === 409) {
          setConflict({ code: error.code, message: error.message });
          setSaveState("conflict");
        } else {
          // Never shown as saved; the edit stays in the editor and in the local draft.
          setSaveState((current) => {
            if (current !== "failed") onToast(failure(error, "저장하지 못했습니다: "));
            return "failed";
          });
        }
        return null;
      })
      .finally(() => {
        saving.current = null;
        savingText.current = null;
      });
    saving.current = run;
    return run;
  }, [api, artifactId, artifact?.revision, base, text, onToast, design, officeEditing, lease.access, designStatus.state, officeStatus.dirty]);

  // Switching/closing must wait for a confirmed save, including text and design editors.
  useEffect(() => {
    if (!onLeaveGuard) return;
    onLeaveGuard(async (reason) => {
      if (editorView && !editorView.dom.closest(".pane[hidden]")) {
        const cursor = editorView.state.selection.main;
        onUiState?.({ cursor: { anchor: cursor.anchor, head: cursor.head }, scroll: { top: editorView.scrollDOM.scrollTop, left: editorView.scrollDOM.scrollLeft } });
      }
      // Gone from the list (removed, or not there): nothing here to save. The gateway refuses a removal
      // while a view reports unsaved edits, so the tab of a removed document just closes (U38).
      if (!artifact) return;
      // Saved: what follows (removing, archiving, moving the document) is decided by the gateway from
      // this view's report, so leaving ends once the gateway has the clean one (U38: 409 document_unsaved).
      if (reason === "discard") { /* The person chose to leave without saving: nothing is written. */ }
      else if (officeEditing && officeRef.current) {
        const revision = await officeRef.current.leave();
        if (lease.canWrite) await lease.report(false, revision ?? artifact?.revision);
      } else {
        const submittedText = saving.current ? savingText.current : text;
        const revision = await save();
        if (revision === null) throw new Error("문서를 저장하지 못해 이동하지 않았습니다. 현재 편집 내용을 확인해 주세요.");
        if (!design && latestText.current !== submittedText) throw new Error("저장하는 동안 편집 내용이 바뀌어 이동을 보류했습니다. 다시 이동해 주세요.");
        if (lease.canWrite) await lease.report(false, revision);
      }
      if ((reason === "close" || reason === "discard") && lease.canWrite) await api.closeOfficePreview(artifactId);
      if (reason === "discard") {
        // Only once the leave can no longer be refused (a refused leave keeps the editor open with
        // the person's edits, and their recovery copies must stay): every recovery copy of the
        // dropped edits goes, or they would come back on the next opening and be saved by its
        // leave — this view's own copy, the earlier one it was opened from, and, for an embedded
        // editor, which keeps a copy of its own, a mark that makes its next opening drop it.
        keepDraft(artifactId, lease.viewId, null);
        clearRecoveredDraft(recoveredDraft.current); recoveredDraft.current = null;
        if (officeEditing) markDiscarded(artifactId);
      }
    });
    return () => onLeaveGuard(null);
  }, [onLeaveGuard, officeEditing, save, text, design, editorView, onUiState, lease.canWrite, lease.report, api, artifactId, artifact?.revision, Boolean(artifact)]);

  // Autosave shortly after typing stops.
  useEffect(() => {
    if (officeEditing || !lease.canWrite || !base || text === base.text || saveState === "conflict" || saveState === "saving") return;
    window.clearTimeout(timer.current);
    // After a failed save, retry slowly instead of hammering the gateway.
    timer.current = window.setTimeout(() => void save(), saveState === "failed" ? 10_000 : 1200);
    return () => window.clearTimeout(timer.current);
  }, [text, base, saveState, save, lease.canWrite, officeEditing]);
  const unsaved = Boolean(base && text !== base.text);
  const dirty = unsaved || officeStatus.dirty || ["dirty", "saving", "conflict", "error"].includes(designStatus.state);
  // An embedded editor is mounted in this view now (it may hold edits it has not reported yet);
  // `editorEver`: one was, at some time.
  const editorMounted = officeEditing && everWriter.current;
  const editorEver = useRef(false);
  if (editorMounted) editorEver.current = true;
  const measured = useRef(false);
  const narrowNow = useRef({ editing: false, mounted: false, everMounted: false, forced: false, auto: false, unsaved: false, format: artifact?.format, embeds: false });
  narrowNow.current = { editing: officeEditing, mounted: editorMounted, everMounted: editorEver.current, forced: forcedEditor, auto: narrowAuto, unsaved: unsaved || saveState !== "idle", format: artifact?.format, embeds: wordEditor || richTextEditor };
  // A size change never saves, and never removes an editor that is open — whatever it reports
  // (Word and PowerPoint report unsaved edits only every two seconds). Too narrow, an open editor
  // stays and the other view is offered (`narrowOffer`). The app's own view is chosen by itself
  // only at the opening: the first width known for this view, with no editor ever mounted in it.
  const settleWidth = useCallback(() => {
    const now = narrowNow.current;
    if (!now.embeds) return;
    const width = rootRef.current?.getBoundingClientRect().width ?? null;
    const opening = !measured.current && !now.everMounted;
    if (width) measured.current = true;
    const step = narrowPaneStep({ width, editing: now.editing, mounted: now.mounted, opening, forced: now.forced, auto: now.auto, unsaved: now.unsaved });
    setNarrowOffer(step === "offer-view");
    if (step === "back-to-editor") { setNarrowAuto(false); setMode(isRichTextEditor(now.format) ? "rich" : "edit"); }
    else if (step === "open-own-view" && !now.mounted) { setNarrowAuto(true); setMode(narrowView(now.format).mode); }
  }, []);
  // An editor that mounts into a pane already too narrow for it (the pane narrowed while it loaded) gets the offer.
  useEffect(() => { if (editorMounted) settleWidth(); }, [editorMounted, settleWidth]);
  useLayoutEffect(() => {
    settleWidth();
    const element = rootRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    // A resize in progress (a divider dragged, the sidebar sliding) is judged once it rests.
    let timer: number | undefined;
    const observer = new ResizeObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(settleWidth, 200); });
    observer.observe(element);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, [artifactId, settleWidth, Boolean(artifact)]);
  // The app asks this editor itself before the document leaves the list (its state is current).
  // Only the text editors know at once; the Office and design editors report from their frame,
  // later, so they say "unknown" (treated as dirty). Saving itself goes through the leave guard.
  const reliableDirty = !officeEditing && !design;
  // Beside a conversation the document is only read: that view holds nothing to save.
  const dirtyNow = useRef<boolean | "unknown">(false); dirtyNow.current = hosted ? false : dirty || (reliableDirty ? false : "unknown");
  // The app's own comparison with the saved revision (information for the move question only).
  const sameNow = useRef(false); sameNow.current = design ? false : officeEditing ? officeStatus.same || (!officeStatus.dirty && !officeStatus.changed) : Boolean(base && text === base.text);
  useEffect(() => {
    if (!onEditorHandle) return;
    onEditorHandle(artifactId, lease.viewId, { dirty: () => dirtyNow.current, same: () => sameNow.current });
    return () => onEditorHandle(artifactId, lease.viewId, null);
  }, [onEditorHandle, artifactId, lease.viewId]);
  useEffect(() => { lease.report(dirty, (officeEditing ? officeStatus.revision : base?.revision) ?? designStatus.revision ?? artifact?.revision); }, [dirty, officeEditing, base?.revision, officeStatus.revision, designStatus.revision, artifact?.revision, lease.report]);
  useEffect(() => registerDocumentCommands(lease.viewId, {
    artifactId,
    mcp: async (request) => {
      if (!lease.canWrite) return { status: "error", error: { reason: "read_only", message: "이 창에는 문서 편집 권한이 없습니다." } };
      if (!officeEditing) {
        if (request.kind === "status") {
          const pane = bodyRef.current?.closest(".pane");
          return { status: "ok", result: { value: { dirty, active: pane?.getAttribute("data-tab-active") === "true" && pane?.getAttribute("data-pane-active") === "true" } } };
        }
        if (request.kind === "read" && richTextEditor) return base ? { status: "ok", result: { value: text } } : { status: "not_ready" };
        // An outside command needs the editor itself, however narrow the pane is.
        if (wordEditor) { setForcedEditor(true); setNarrowAuto(false); setMode("edit"); return { status: "not_ready" }; }
        if (richTextEditor && !unsaved) { setForcedEditor(true); setNarrowAuto(false); setMode("rich"); return { status: "not_ready" }; }
        return { status: "error", error: { reason: "unsupported", message: "현재 보기의 편집을 저장하고 Office 편집 보기에서 요청해 주세요." } };
      }
      if (!officeRef.current) return { status: "not_ready" };
      if (request.kind === "save" && !request.plan || request.kind === "close" && !request.discard) {
        await officeRef.current.leave();
        const revision = await save();
        if (revision === null) throw new Error("문서를 저장하지 못했습니다. 편집 내용은 유지했습니다.");
        await lease.report(false, revision);
        if (request.kind === "save") return { status: "ok", result: { value: { ok: true, path: artifact?.path } } };
      }
      const reply = await officeRef.current.mcp(request);
      if (request.kind === "close" && reply.status === "ok") {
        if (!onMcpClose) throw new Error("이 문서 창은 외부 닫기를 지원하지 않습니다.");
        await api.closeOfficePreview(artifactId);
        onMcpClose();
      }
      return reply;
    },
    control: async (request) => {
      if (!officeEditing) {
        if (request.cmd === "goto" && wordEditor) { setForcedEditor(true); setNarrowAuto(false); setMode("edit"); return { status: "not_ready" }; }
        return { status: "error", error: { reason: "unsupported", message: "현재 문서 보기는 Office 선택 읽기를 제공하지 않습니다. 편집 보기에서 다시 시도해 주세요." } };
      }
      return officeRef.current?.control(request) ?? { status: "not_ready" };
    },
    dirty: () => dirty,
    flushBeforeReference: () => officeEditing && Boolean(lease.access().writeToken),
    save: async () => {
      const submitted = saving.current ? savingText.current : text;
      const revision = await save();
      if (revision === null) return null;
      if (officeEditing && officeRef.current) await officeRef.current.leave();
      if (!design && !officeEditing && latestText.current !== submitted) throw new Error("참조 문서가 저장 중 바뀌었습니다. 입력을 마친 뒤 다시 보내 주세요.");
      await lease.report(false, revision);
      return revision;
    },
  }), [artifactId, artifact?.path, lease.viewId, lease.canWrite, dirty, save, text, base, design, officeEditing, wordEditor, richTextEditor, unsaved, lease.report, onMcpClose, api]);

  // A new revision from elsewhere (an applied proposal, a revert): reload when nothing is unsaved here.
  useEffect(() => {
    if (!artifact || !base || artifact.revision <= base.revision || saving.current) return;
    if (ownRevisions.current.has(artifact.revision)) return;
    // 0.6.4 H2: while the rich editor (HTML, Markdown) has the page it holds the document and follows new revisions
    // itself. The copy kept here is for the source and plain views; reading it again after each of the editor's own
    // saves — the whole file, as JSON, then a redraw of this view — made a large HTML tab stutter as one typed. It is
    // read when one of those views is shown (this effect runs again then: the kept copy is still the older revision).
    if (officeEditing && richTextEditor) return;
    if (text === base.text) void load(false);
    else {
      setConflict({ code: "revision_conflict", message: `다른 곳에서 새 판(${revisionWord(artifact.revision)})이 생겼습니다. 내 편집은 그대로 두었습니다.` });
      setSaveState("conflict");
    }
  }, [artifact, base, text, load, officeEditing, richTextEditor]);

  const proposals = useMemo(
    () => Object.values(state.proposals).filter((proposal) => proposal.artifactId === artifactId && (proposal.status === "pending" || proposal.status === "running")),
    [state.proposals, artifactId],
  );

  const showProposal = useCallback(
    async (proposal: Proposal) => {
      const texts = await api.proposal(proposal.id);
      const engine = PROVIDER_LABEL[state.sessions[proposal.sessionId]?.provider ?? "claude"];
      setCompare({
        title: `${engine}의 수정안`,
        before: texts.base,
        after: texts.proposed,
        merge: texts.merge, current: texts.current,
        beforeLabel: revisionWord(proposal.baseRevision),
        afterLabel: "수정안",
        proposal,
        design: design
          ? { before: { artifactId: proposal.artifactId, proposalId: proposal.id, side: "base" }, after: { artifactId: proposal.artifactId, proposalId: proposal.id, side: "proposed" } }
          : undefined,
        office,
      });
    },
    [api, state.sessions, design, office],
  );

  useEffect(() => {
    const focused = focusProposalId ? state.proposals[focusProposalId] : null;
    if (focused && compare?.proposal?.id !== focused.id)
      void showProposal(focused).catch((error: Error) => {
        onToast(failure(error));
        onReview?.(null);
      });
    // Only when asked to show a specific proposal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusProposalId]);

  // "검토" in the mode bar follows the proposal compared here (opened from the bar or from a card).
  const comparing = compare?.proposal?.id ?? null;
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (reported.current === comparing) return;
    reported.current = comparing;
    onReview?.(comparing);
  }, [comparing, onReview]);

  // Where the document was read comes back when this view returns from another mode.
  const bodyRef = useRef<HTMLDivElement>(null);
  useKeptPosition(bodyRef, `doc:${artifactId}`, { initial: uiState?.reading, onChange: (reading) => onUiState?.({ reading }) });
  // 0.5.7: pages shown as pictures (PDF, 쪽 보기) are made smaller or larger with Ctrl + wheel, Ctrl + / − / 0 or the
  // control at the bottom right; the size is kept per document (page-zoom.ts). `pageZoomOn` says the body shows such pages.
  const [pageZoom, setPageZoom] = usePageZoom(artifactId);
  const pageZoomOn = useRef(false);
  const pageZoomNow = useRef(pageZoom);
  pageZoomNow.current = pageZoom;
  const hasArtifact = Boolean(artifact);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    let wheeled = 0;
    const onWheel = (event: WheelEvent) => {
      if (!pageZoomOn.current || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      // A touchpad's pinch sends many small steps: one zoom step per notch's worth.
      wheeled += event.deltaMode === 0 ? event.deltaY : event.deltaY * 40;
      if (Math.abs(wheeled) < 40) return;
      setPageZoom(stepPageZoom(pageZoomNow.current, wheeled < 0 ? 1 : -1));
      wheeled = 0;
    };
    const onKey = (event: KeyboardEvent) => {
      if (!pageZoomOn.current || event.defaultPrevented || event.isComposing) return;
      const asked = pageZoomKey(event);
      if (asked === null || !body.getClientRects().length) return;
      // Only the document in front: the focused pane's tab, no dialog over it, not while typing in a field.
      const pane = body.closest(".pane");
      if (pane && pane.getAttribute("data-pane-active") !== "true") return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role=textbox]")) return;
      if ([...document.querySelectorAll("[aria-modal='true']")].some((modal) => !modal.contains(body))) return;
      event.preventDefault();
      setPageZoom(asked === 0 ? 1 : stepPageZoom(pageZoomNow.current, asked));
    };
    body.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKey);
    return () => { body.removeEventListener("wheel", onWheel); window.removeEventListener("keydown", onKey); };
  }, [setPageZoom, hasArtifact]);
  // The right sidebar's outline of this document jumps to a heading: the editor's line when the
  // source is shown, else the heading drawn in the preview.
  const editorAt = useRef(editorView);
  editorAt.current = editorView;
  useEffect(() => registerNoteTarget(`doc:${artifactId}`, {
    element: () => bodyRef.current,
    jump: (line, text) => {
      const editor = editorAt.current;
      if (editor && bodyRef.current?.contains(editor.dom)) {
        const doc = editor.state.doc;
        const heading = (number: number) => number >= 1 && number <= doc.lines && /^\s{0,3}#{1,6}\s/.test(doc.line(number).text);
        let target = heading(Number(line) + 1) ? Number(line) + 1 : 0;
        for (let number = 1; !target && text && number <= doc.lines; number++) if (heading(number) && doc.line(number).text.includes(text)) target = number;
        if (target) {
          const at = doc.line(target).from;
          editor.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "start", yMargin: 16 }) });
          return;
        }
      }
      const drawn = [...(bodyRef.current?.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6") ?? [])].find((element) => element.textContent?.trim() === text);
      drawn?.scrollIntoView({ block: "start", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    },
  }), [artifactId]);

  if (!artifact) {
    return (
      <main className="document-view">
        <div className="doc-cannot-open" role="alert">
          <Icon name="file" size={24} />
          <p className="doc-cannot-open-what">이 문서를 열 수 없습니다.</p>
          <p className="doc-cannot-open-why">목록에서 지워졌거나 다른 프로젝트로 옮겨졌습니다. 왼쪽 목록이나 찾기(Ctrl+K)에서 다시 찾아 여세요.</p>
          <button type="button" className="button small" onClick={onBack}>대화로 돌아가기</button>
        </div>
      </main>
    );
  }

  const stale = (proposal: Proposal) => proposal.status === "pending" && artifact.revision !== proposal.baseRevision;
  const apply = async (proposal: Proposal) => {
    const pending = await save();
    if (pending === null) return;
    try {
      const result = await api.applyProposal(proposal.id);
      onToast(`수정안을 적용했습니다. 문서는 지금 ${revisionWord(result.artifact.revision)}입니다.`);
      setCompare(null);
    } catch (error) {
      onToast(failure(error));
    }
  };
  const discard = async (proposal: Proposal) => {
    await api.discardProposal(proposal.id).catch((error: Error) => onToast(failure(error)));
    setCompare(null);
  };

  // Leaving the editor view saves first; edits that cannot be saved keep it where it is.
  const changeMode = async (value: typeof mode) => {
    if (value === mode) return;
    if ((officeEditing || unsaved) && (await save()) === null) {
      onToast(failure("저장하지 못한 편집이 있어 보기를 바꾸지 않았습니다. 위의 안내를 먼저 확인해 주세요."));
      return;
    }
    // A view the person picks is theirs: the editor picked in a narrow pane stays, however narrow.
    setNarrowAuto(false);
    setNarrowOffer(false);
    const width = rootRef.current?.getBoundingClientRect().width ?? 0;
    // 편집기로 열기 holds for that editor: leaving it for another view ends it.
    setForcedEditor(isOfficeEditing(artifact.format, value) ? (forced) => forced || (width > 0 && width < EDITOR_MIN_WIDTH) : false);
    setMode(value);
  };
  // 쪽 보기 first (or the person went to 쪽 보기): pictures of the pages; the first wish to edit starts the editor.
  const readingFirst = !hosted && wordEditor && !(compare || viewing) && (mode === "pages" || (artifact.format === "pdf" && mode === "preview" && docOpen === "pages"));
  const editIntent = () => { setPagesAsked(false); void changeMode("edit"); };
  // Pages as pictures in the body (not an editor, not a comparison): the page size control and keys apply.
  const pageView = !compare && !viewing && !(officeEditing && everWriter.current) && (artifact.format === "pdf" || (hangul && mode === "pages") || (office && mode === "pages" && !pagesAsked));
  pageZoomOn.current = pageView;
  const stoodIn = narrowView(artifact.format);
  // After a conflict: my edits become the next revision; the other one stays in the history.
  const keepMine = async () => {
    const conflictNow = officeStatus.conflict;
    if (!officeRef.current || !conflictNow) return;
    try {
      const latest = conflictNow.code === "disk_changed" ? (await api.adoptDisk(artifactId)).revision : artifact.revision;
      const saved = await officeRef.current.rebase(latest);
      onToast(saved === null ? failure("내 편집을 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.") : `내 편집을 새 판(${revisionWord(saved)})으로 저장했습니다. 이전 판은 기록에 남아 있습니다.`);
    } catch (error) {
      onToast(failure(error));
    }
  };

  const readers = Object.entries(artifact.readBy)
    .map(([sessionId, revision]) => ({ session: state.sessions[sessionId], revision }))
    .filter((entry): entry is { session: Session; revision: number } => Boolean(entry.session));

  const sendTarget = handoffTo ?? session;
  // Another engine's conversation of this document (each engine keeps its own), after saving.
  const changeEngine = (provider: Provider) => {
    if (agentChangingRef.current) return;
    agentChangingRef.current = true; setAgentChanging(true); setAgentError("");
    void (async () => {
      const revision = await save();
      if (revision === null) return;
      const next = await rootApi.documentSession(artifactId, parentId, false, provider);
      setAgent(next);
      await lease.sync(false, revision, next.id);
    })().catch(error => setAgentError(error instanceof Error ? error.message : String(error))).finally(() => { agentChangingRef.current = false; setAgentChanging(false); });
  };
  const changeModel = (choice: ModelChoice) => {
    if (agentChangingRef.current || !session) return;
    agentChangingRef.current = true; setAgentChanging(true); setAgentError("");
    void rootApi.updateSession(session.id, choice).then(setAgent).catch(error => setAgentError(error instanceof Error ? error.message : String(error))).finally(() => { agentChangingRef.current = false; setAgentChanging(false); });
  };
  const engineLocked = Boolean(session && (isBusy(session) || session.queued.length > 0));
  // PDF and HWP cannot take AI edits (no working copy to patch from); they are always reviewed.
  const editable = artifact.format !== "pdf" && artifact.format !== "xmind" && artifact.format !== "epub";
  const effectiveMode: DocRef["mode"] = handoffTo || !editable || create ? "review" : requestMode;
  const workDocs = Object.values(state.artifacts)
    .filter((entry) => entry.workId === work.id && entry.id !== artifactId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const openIds = openDocIds ?? [];
  const mentionItems: MentionItem[] = [
    ...workDocs.filter((entry) => openIds.includes(entry.id)),
    ...workDocs.filter((entry) => !openIds.includes(entry.id)),
  ].map((entry) => ({ id: entry.id, name: entry.name, format: entry.format, group: openIds.includes(entry.id) ? "open" : "work", hint: references.hint(entry) }));
  const working = Object.values(state.proposals).find((proposal) => proposal.artifactId === artifactId && proposal.status === "running");
  const reviewing = Object.values(state.handoffs).filter(
    (handoff) => handoff.status === "sent" && handoff.refs.some((ref) => ref.artifactId === artifactId),
  );

  const shownState = design
    ? designStatus.state === "idle"
      ? "saved"
      : designStatus.state === "error"
        ? "failed"
        : designStatus.state
    : officeEditing
      ? officeStatus.conflict
        ? "conflict"
        // The label waits for a real change; leaving the document still goes by the editor's own report (`dirty`).
        : officeStatus.changed
          ? "dirty"
          // The editor says dirty but its text equals the saved revision: neither mark is claimed.
          : officeStatus.same
            ? "same"
            : "saved"
    : saveState === "idle"
      ? unsaved
        ? "dirty"
        : "saved"
      : saveState;
  const designLabel =
    designStatus.state === "saving" ? "저장 중" : designStatus.state === "dirty" ? "저장 안 됨" : designStatus.state === "conflict" ? "충돌" : designStatus.state === "error" ? "저장 못 함" : `${revisionWord(artifact.revision)} 저장됨`;
  // The revision this view shows: the embedded editor's own while it has the page (the copy kept here is not re-read
  // then, H2), the kept copy's otherwise.
  const heldRevision = officeEditing ? officeStatus.revision ?? artifact.revision : base?.revision ?? artifact.revision;
  const statusLabel =
    shownState === "saved"
      ? `${revisionWord(heldRevision)} 저장됨`
      : shownState === "same"
        ? revisionWord(officeStatus.revision ?? base?.revision ?? artifact.revision)
      : shownState === "saving"
        ? "저장 중"
        : shownState === "dirty"
          ? "저장 안 됨"
          : shownState === "failed"
            ? "저장 못 함"
            : "충돌";
  const saveWords = textual || officeEditing ? statusLabel : design ? designLabel : revisionWord(artifact.revision);

  /** Opening: the shape of a page on the work ground, at once (no "불러오는 중…"). */
  const pageSkeleton = (
    <div className="doc-skeleton" role="status" aria-label="문서를 여는 중">
      <div className="doc-skeleton-page" aria-hidden>
        <span className="doc-skeleton-line title" />
        <span className="doc-skeleton-line" />
        <span className="doc-skeleton-line" />
        <span className="doc-skeleton-line short" />
        <span className="doc-skeleton-line" />
        <span className="doc-skeleton-line short" />
      </div>
    </div>
  );

  const body = (() => {
    if (!lease.ready && !remoteReader) return pageSkeleton;
    if (compare) {
      return (
        <div className="doc-compare">
          <div className="doc-compare-head">
            <strong>{compare.title}</strong>
            {compare.proposal ? <PartialNote proposal={state.proposals[compare.proposal.id] ?? compare.proposal} compact /> : null}
            {compare.proposal && stale(compare.proposal) ? (
              <span className="proposal-warning">
                {revisionWord(compare.proposal.baseRevision)}에서 만든 수정안입니다. 문서는 지금 {revisionWord(artifact.revision)}이라 자동으로 적용하지 않습니다.
              </span>
            ) : null}
            <span className="doc-compare-actions">
              {compare.proposal && compare.proposal.status === "pending" && !stale(compare.proposal) && !compare.proposal.problem ? (
                <button type="button" className="button small primary" onClick={() => void apply(compare.proposal!)}>
                  적용
                </button>
              ) : null}
              {compare.proposal && compare.proposal.status === "pending" ? (
                <button type="button" className="button small" onClick={() => void discard(compare.proposal!)}>
                  취소
                </button>
              ) : null}
              <button type="button" className="button small" onClick={() => setCompare(null)}>
                닫기
              </button>
            </span>
          </div>
          {compare.proposal?.problem ? <div className="proposal-warning">디자인 파일이 올바르지 않아 적용할 수 없습니다: {compare.proposal.problem}</div> : null}
          {compare.proposal && stale(compare.proposal) && !compare.merge && compare.current !== undefined &&
            <details><summary>현재 판에 먼저 반영된 변경 · {revisionWord(artifact.revision)}</summary>
              <DiffView before={compare.before} after={compare.current} beforeLabel={revisionWord(compare.proposal.baseRevision)} afterLabel={revisionWord(artifact.revision)} /></details>}
          {(state.proposals[compare.proposal?.id ?? ""] ?? compare.proposal)?.removedStructure?.length && compare.proposal?.status === "pending" ? <div className="proposal-warning">{removedLine((state.proposals[compare.proposal.id] ?? compare.proposal).removedStructure!)}</div> : null}
          {compare.merge && compare.proposal && stale(compare.proposal) && compare.current !== undefined ? (
            <StaleProposal key={compare.proposal.id + compare.merge.fingerprint} base={compare.before} current={compare.current} proposed={compare.after} preview={compare.merge} save={async (choices) => {
              if (await save() === null) throw new Error("편집기의 변경을 먼저 확인해 주세요.");
              const result = await api.mergeProposal(compare.proposal!.id, { revision: compare.merge!.revision, fingerprint: compare.merge!.fingerprint, choices });
              setCompare(null); onToast(`대조한 변경을 r${result.artifact.revision}에 반영했습니다.`);
            }} />
          ) : compare.office && compare.proposal ? (
            <OfficeCompare proposalId={compare.proposal.id} before={compare.before} after={compare.after} beforeLabel={compare.beforeLabel} afterLabel={compare.afterLabel} />
          ) : compare.design ? (
            <DesignCompare
              before={compare.design.before}
              after={compare.design.after}
              beforeText={compare.before}
              afterText={compare.after}
              beforeLabel={compare.beforeLabel}
              afterLabel={compare.afterLabel}
            />
          ) : (
            <DiffView before={compare.before} after={compare.after} beforeLabel={compare.beforeLabel} afterLabel={compare.afterLabel} />
          )}
        </div>
      );
    }
    if (viewing) {
      return (
        <div className="doc-readonly">
          {office ? (
            <OfficeView api={api} artifact={artifact} revision={viewing.revision} mode={mode === "pages" ? "pages" : "text"} />
          ) : design ? (
            <DesignView
              artifact={artifact}
              revision={viewing.revision}
              onStatus={() => undefined}
              onSelection={() => undefined}
              onCopied={onOpenArtifact}
              onExported={(name) => onToast(`작업 폴더에 저장했습니다: ${name}`)}
              onError={(text: string) => onToast(failure(text))}
            />
          ) : (
            <MarkdownEditor value={viewing.text} readOnly onChange={() => undefined} onSelection={() => undefined} />
          )}
        </div>
      );
    }
    if (officeEditing && everWriter.current) return null;
    // An old .doc/.ppt or an .ods: not edited as it is; "변환해서 열기" opens a NEW modern copy (LegacyConvert).
    if (isLegacyFormat(artifact.format)) return <LegacyConvert api={api} artifact={artifact as Artifact & { format: LegacyFormat }} onOpen={(id) => onOpenArtifact(id)} notify={onToast} />;
    if (office) return <OfficeView api={api} artifact={artifact} revision={artifact.revision} mode={mode === "pages" ? "pages" : "text"} />;
    if (design) {
      return (
        <DesignView
          ref={designRef}
          artifact={artifact}
          readOnly={!everWriter.current}
          access={lease.access()}
          relay={remoteReader ? (path: string) => rootApi.bytes(path) : undefined}
          onStatus={setDesignStatus}
          onSelection={(picked) => setSelection(picked ? { from: 0, to: 0, text: picked.text, label: picked.label, pageId: picked.pageId, objectIds: picked.objectIds } : null)}
          onCopied={(created) => {
            onToast("내 편집을 새 디자인 파일로 저장했습니다.");
            onOpenArtifact(created);
          }}
          onExported={(name, created) => {
            onToast(`작업 폴더에 저장했습니다: ${name}`);
            if (created && name.toLowerCase().endsWith(".pdf")) onOpenArtifact(created);
          }}
          onError={(text: string) => onToast(failure(text))}
        />
      );
    }
    if (artifact.format === "pdf") {
      return (
        <PdfView
          api={api}
          artifactId={artifactId}
          revision={artifact.revision}
          zoom={pageZoom}
          onSelection={setSelection}
          onEdit={remoteReader ? undefined : async (edit) => {
            try {
              const created = await api.editPdf(artifactId, edit);
              onToast(`PDF 쪽 편집을 새 파일로 저장했습니다: ${created.name}`);
              onOpenArtifact(created.id);
            } catch (error) {
              onToast(failure(error));
            }
          }}
        />
      );
    }
    if (hangul && mode === "pages") {
      return <HwpxView api={api} artifact={artifact} revision={base?.revision ?? artifact.revision} />;
    }
    if (!base) return pageSkeleton;
    if (artifact.format === "xmind" || artifact.format === "epub") return <MarkdownEditor value={text} readOnly onChange={() => undefined} onSelection={setSelection} position={uiState} onPosition={onUiState} />;
    if (hangul) {
      return (
        <div className="doc-hangul-text">
          <MarkdownEditor look="plain" value={text} readOnly onChange={setText} onSelection={setSelection} images={docImages.handling} position={uiState} onPosition={onUiState} />
        </div>
      );
    }
    if (artifact.format === "html" && mode === "render") {
      return <HtmlView api={api} artifactId={artifactId} revision={base.revision} />;
    }
    // Beside a conversation the text is only read, whatever the lease says.
    const editor = <MarkdownEditor value={text} readOnly={!lease.canWrite || Boolean(hosted)} onChange={setText} onSelection={setSelection} onBlur={() => void save()} extensions={drawExtensions} onView={setEditorView} images={docImages.handling} position={uiState} onPosition={onUiState} />;
    // A new, empty document: what it is, and the two ways to start (no blank page with nothing said).
    if (artifact.format === "markdown" && mode === "preview" && !text.trim()) {
      return (
        <div className="doc-empty">
          <p className="doc-empty-what">빈 문서입니다.</p>
          <p className="doc-empty-why">편집에서 첫 줄을 쓰거나, 문서 AI에게 초안을 부탁하세요.</p>
          <span className="doc-empty-keys">
            <button type="button" className="button small" onClick={() => void changeMode(hosted ? "edit" : "rich")}>편집</button>
            {!hosted ? <button type="button" className="text-button" onClick={() => setAiOpen(true)}>문서 AI 열기</button> : null}
          </span>
        </div>
      );
    }
    if (artifact.format === "markdown" && mode === "preview") {
      return (
        <div className="doc-preview">
          <div className="markdown">
            <NotePreview components={previewComponents} text={text} sourceAction={sourceAction} />
          </div>
        </div>
      );
    }
    if (artifact.format === "markdown" && mode === "split") {
      return (
        <div className="doc-split">
          {editor}
          <div className="doc-preview">
            <div className="markdown">
              <NotePreview components={previewComponents} text={text} sourceAction={sourceAction} />
            </div>
          </div>
        </div>
      );
    }
    return editor;
  })();

  /** Leaving this view for somewhere else: only once its edits are saved. */
  const afterSaving = (then: () => void) => void save().then((revision) => { if (revision !== null) then(); });
  // What the document's AI has to say while its column is closed: the state word on the key that opens it.
  // One vocabulary (rowState): 완료 says nothing here; the column on screen means nothing is unseen.
  const agentRow = session ? rowState(session, { onScreen: aiShown }) : null;
  const agentShown = agentRow && agentRow.id !== "done" ? agentRow : null;
  const agentSaid = agentShown?.word ?? null;
  const agentState = agentShown && !aiShown ? <><StateMark state={agentShown} size={14} className="doc-agent-dot" /><span className={`doc-agent-said row-state tone-${agentShown.tone}`}>{agentSaid}</span></> : null;
  // Its AI waits for an approval and its conversation is not on screen (the old drawer came up by
  // itself): a notice opens it. Word showing it in its own sidebar needs none.
  // The Hangul dock is not that conversation: its approval is answered in the column, shown beside the editor.
  const agentWaits = !hosted && !columnShows && session?.status === "awaitingApproval" && !(officeEditing && editorAi === true && !editorAiIsEntry(format, editorAiOff));

  // The kind's views: one switch in the head (and the same choices in ⋯, where a narrow head folds it).
  const viewChoices: DocView[] = hosted
    ? hostedViews.map(([value, label]) => ({ value, label }))
    : artifact.format === "markdown" ? [{ value: "rich", label: "편집" }, { value: "edit", label: "원문" }, { value: "split", label: "둘 다" }, { value: "preview", label: "미리보기" }]
      : wordEditor ? [{ value: "edit", label: "편집" }, { value: "preview", label: artifact.format === "pdf" ? "미리보기" : "글 보기" },
        // 쪽 보기 for the kinds that have it, when it is the opening choice (or the tab is in it).
        ...(readingView(artifact.format) === "pages" && (docOpen === "pages" || mode === "pages") ? [{ value: "pages" as const, label: "쪽 보기" }] : [])]
        : office ? [{ value: "pages", label: "쪽 보기" }, { value: "preview", label: "글 보기" }]
          : artifact.format === "html" ? [{ value: "rich", label: "편집" }, { value: "render", label: "화면" }, { value: "source", label: "원문" }] : [];
  // Beside a conversation and for the office page views a switch only changes the read view; elsewhere leaving the editor saves first.
  const pickView = (value: string) => (hosted || (office && !wordEditor) ? setMode(value as typeof mode) : void changeMode(value as typeof mode));

  // The editor's own panel turned off by the person (설정 › 연결): asked for here, it is turned back on and opened —
  // it is then the document's 문서 AI again (the editor reports it on within seconds; the tab's wish opens it).
  const openEditorAi = () => {
    void ensureEditorAiShown(api).then(() => { setFocusedConversationId(null); setColumnHere(false); wishAi(true); setDockPresses((presses) => presses + 1); }).catch((error: Error) => onToast(failure(error)));
  };
  // ⋯: everything else the head held, each with its name and shortcut.
  const openExternal = () => {
    if (!state.tools?.ieumApp?.available) { onExternalSetup(); return; }
    void (async () => {
      const revision = await save();
      if (revision === null) return;
      await lease.sync(false, revision);
      const opened = await api.openExternal(artifactId);
      onToast(`${opened.app}에서 같은 파일을 열었습니다. 저장 내용은 여기에도 자동으로 반영됩니다.`);
    })().catch((error: Error) => onToast(failure(error)));
  };
  // 이름 바꾸기 (audit #141): the dialog is the app's (DocContext); the project note's name is its project's.
  const renameDoc = artifact.role === "project-note" ? undefined : docContext?.actions.renameDocument;
  const menuActions: DocMenuAction[] = [
    ...(renameDoc ? [{ key: "rename", label: "이름 바꾸기", icon: "edit" as const, onSelect: () => renameDoc(artifactId) }] : []),
    ...(hosted ? [{ key: "wide", label: "탭으로 열어 고치기", icon: "openNew" as const, shortcut: "Alt+2", onSelect: () => afterSaving(hosted.onWide) }] : []),
    ...(!hosted && onBeside ? [{ key: "beside", label: "대화 옆에 놓기", icon: "columns" as const, shortcut: "Alt+4", onSelect: onBeside }] : []),
    ...(onRead ? [{ key: "read", label: "읽기", icon: "book" as const, shortcut: "Alt+5", onSelect: () => afterSaving(onRead) }] : []),
    // The editor's own panel IS 문서 AI (the head's key opens it). Only a person who turned it off gets it back here (one-doc-ai).
    ...(officeEditing && hasEditorAi(artifact.format) && editorAiOff ? [{ key: "editor-ai", label: "편집기 안에 문서 AI 다시 켜기", icon: "chat" as const, onSelect: openEditorAi }] : []),
    ...(officeEditing ? [{ key: "commands", label: "편집 명령 찾기", icon: "search" as const, shortcut: "Alt+/", disabled: officeStatus.revision === null || Boolean(compare || viewing), reason: "편집기가 문서를 연 뒤에 쓸 수 있습니다.", onSelect: () => officeRef.current?.showCommands() }] : []),
    ...(markdownDoc && !hosted && (mode === "edit" || mode === "split") && !viewing && !compare && base ? [{ key: "draw", label: drawOpen ? "그림 닫기" : "여기에 그림 그리기", icon: "image" as const, shortcut: "Ctrl+Alt+G", onSelect: () => setDrawOpen(!drawOpen) }] : []),
    // 앱으로 열기 opens the PC's own app on the PC's screen: not from a phone.
    ...(!hosted && !remoteReader && (wordEditor || richTextEditor) ? [{ key: "external", label: "앱으로 열기", icon: "external" as const, onSelect: openExternal }] : []),
  ];
  const exportsHere = officeEditing ? [
    ...(["docx", "pptx", "xlsx", "hwpx", "hwp", "markdown", "html"].includes(artifact.format) ? [{ key: "pdf", label: "PDF로 내보내기", onSelect: () => officeRef.current?.exportPdf() }] : []),
    ...(["markdown", "html"].includes(artifact.format) ? [{ key: "docx", label: "Word로 내보내기", onSelect: () => officeRef.current?.exportDocx() }, { key: "odt", label: "ODT로 내보내기", onSelect: () => officeRef.current?.exportOdt() }] : []),
    ...(["docx", "html"].includes(artifact.format) ? [{ key: "html", label: "HTML로 내보내기", onSelect: () => officeRef.current?.exportHtml() }] : []),
    ...(["docx", "pptx", "markdown"].includes(artifact.format) ? [{ key: "png", label: "PNG 그림으로 내보내기", onSelect: () => officeRef.current?.exportImages() }] : []),
    ...(artifact.format === "markdown" ? [{ key: "word", label: "Word로 변환해 열기", onSelect: () => officeRef.current?.exportDocx(true) }] : []),
  ] : [];
  const historyLabel = (entry: ArtifactRevision) => {
    const who = entry.author === "user" ? "내 편집" : entry.author === "engine" ? PROVIDER_LABEL[state.sessions[entry.sessionId ?? ""]?.provider ?? "claude"] : "외부 변경";
    return `${revisionWord(entry.revision)} ${who}${entry.note ? `: ${entry.note}` : ""}`;
  };
  const showRevision = (entry: ArtifactRevision) => {
    if (entry.revision === artifact.revision) { setViewing(null); return; }
    if (design || office) setViewing({ revision: entry.revision, text: "" });
    else void api.artifactText(artifactId, entry.revision).then((result) => setViewing({ revision: entry.revision, text: result.text }));
  };

  // ── The notice line: every strip the document had, in one order (doc-notices.ts) ──
  const notice = (kind: DocNotice["kind"], text: string, keys: DocNotice["keys"] = [], hook?: string, id?: string): DocNotice => ({ kind, tone: TONE_OF[kind], text, keys, hook, id });
  const conflictKeys = (): DocNotice["keys"] => [
    { label: "차이 보기", run: () => void api.artifactText(artifactId).then((latest) => setCompare({ title: "최신 판과 내 편집", before: latest.text, after: text, beforeLabel: revisionWord(latest.revision), afterLabel: "내 편집" })) },
    { label: "최신 판 받기(내 편집은 보관)", run: () => {
      localStorage.setItem(`workbench.docDraft.${artifactId}.kept.${Date.now()}`, text);
      clearRecoveredDraft(recoveredDraft.current); recoveredDraft.current = null;
      void load(false);
    } },
    { label: "내 편집을 새 판으로", primary: true, run: async () => {
      try {
        if (conflict?.code === "disk_changed") await api.adoptDisk(artifactId);
        const latest = await api.artifactText(artifactId);
        const saved = await api.saveArtifact(artifactId, latest.revision, text);
        ownRevisions.current.add(saved.revision);
        setBase({ revision: saved.revision, text });
        setConflict(null);
        setSaveState("idle");
        clearRecoveredDraft(recoveredDraft.current); recoveredDraft.current = null;
        onToast(`내 편집을 새 판(${revisionWord(saved.revision)})으로 저장했습니다. 이전 판은 기록에 남아 있습니다.`);
      } catch (error) {
        onToast(failure(error));
      }
    } },
  ];
  const editorConflict = officeEditing && officeStatus.conflict ? officeStatus.conflict : null;
  const notices = orderNotices([
    conflict && notice("conflict", `저장하지 않았습니다. ${conflict.message}`, conflictKeys(), "doc-conflict"),
    editorConflict && notice("editor-conflict", confirmDrop ? `저장하지 않았습니다. ${editorConflict.message} 편집기의 저장하지 않은 편집을 버리고 최신 판을 열까요?` : `저장하지 않았습니다. ${editorConflict.message}`,
      confirmDrop
        ? [{ label: "버리고 열기", run: () => { setConfirmDrop(false); officeRef.current?.reload(); } }, { label: "그대로 두기", run: () => setConfirmDrop(false) }]
        : [{ label: "최신 판 열기", run: () => setConfirmDrop(true) }, ...(officeStatus.dirty ? [{ label: "내 편집을 새 판으로", primary: true, run: () => void keepMine() }] : [])],
      "doc-conflict"),
    !conflict && saveState === "failed" && notice("save-failed", "저장하지 못했습니다. 편집 내용은 이 탭과 이 기기에 그대로 있습니다. 잠시 뒤 다시 저장하세요.", [{ label: "다시 저장", primary: true, run: () => void save() }], "doc-save-failed"),
    legacyHangulDraft && notice("hangul-draft",
      `이전 버전에서 저장하지 않은 글 편집이 남아 있습니다(${revisionWord(legacyHangulDraft.baseRevision)}).${artifact.revision !== legacyHangulDraft.baseRevision ? " 문서가 바뀌어 자동 적용하지 않습니다. 복구본은 보관됩니다." : ""}`,
      [
        { label: "복구본 검토", run: () => setCompare({ title: "이전 글 편집 복구본", before: base?.text ?? "", after: legacyHangulDraft.text, beforeLabel: `지금 ${revisionWord(artifact.revision)}`, afterLabel: "복구본" }) },
        { label: "복구본을 새 판으로 저장", disabled: !lease.canWrite || artifact.revision !== legacyHangulDraft.baseRevision || officeStatus.dirty, reason: "편집 권한이 있고 문서가 그 판일 때 저장할 수 있습니다.", run: () => {
          const draft = legacyHangulDraft;
          void api.saveArtifact(artifactId, draft.baseRevision, draft.text).then(() => {
            clearRecoveredDraft(draft); setLegacyHangulDraft(null); setCompare(null); onToast("이전 글 편집을 새 판으로 복구했습니다.");
          }).catch((error: Error) => onToast(failure(error)));
        } },
      ], "doc-legacy-draft"),
    ...hangulWarnings.map((warning, index) => notice("hangul-warning", warning, [{ label: "닫기", run: () => setHangulWarnings((list) => list.filter((entry) => entry !== warning)) }], "doc-hangul-warning", `hw-${index}`)),
    viewing && notice("viewing-revision", `${revisionWord(viewing.revision)}을 보고 있습니다. 읽기만 할 수 있습니다.`, [
      { label: "최신 판으로", run: () => setViewing(null) },
      { label: "이 판으로 되돌리기(새 판으로)", run: () => void api.revert(artifactId, viewing.revision).then((reverted) => {
        onToast(`${revisionWord(viewing.revision)} 내용으로 새 판(${revisionWord(reverted.revision)})을 만들었습니다.`);
        setViewing(null);
      }).catch((error: Error) => onToast(failure(error))) },
    ], "doc-viewing"),
    agentWaits && session && notice("agent-waits", "이 문서의 AI가 확인을 기다립니다.", [{ label: "열기", run: () => { setFocusedConversationId(null); if (dockEntry) setColumnHere(true); else setAiOpen(true); } }], "doc-agent-wait"),
    artifact.diskState === "changed" && notice("disk-changed", "디스크의 파일이 바뀌었습니다.",
      !unsaved && !(officeEditing && officeStatus.dirty) ? [{ label: "새 판으로 받기", run: () => void api.adoptDisk(artifactId).then((adopted) => onToast(`바뀐 내용을 새 판(${revisionWord(adopted.revision)})으로 받았습니다.`)).catch((error: Error) => onToast(failure(error))) }] : [],
      "reader-chip warn"),
    artifact.diskState === "missing" && notice("disk-missing", "디스크에서 파일이 사라졌습니다. 여기 남은 판은 그대로 읽을 수 있습니다.", [], "reader-chip warn"),
    remoteReader && notice("read-only", "휴대폰에서는 문서를 읽기만 합니다. 고치려면 PC에서 열거나, 대화에서 AI에게 부탁하세요.", [], "doc-access"),
    canEditFormat && !lease.canWrite && !hosted && !remoteReader && notice("read-only",
      `${lease.error ?? (!lease.ready ? "문서 편집 권한을 확인하는 중입니다." : lease.registration?.writer ? "다른 탭이나 창에서 편집 중입니다. 이곳에서는 읽기만 할 수 있습니다." : "이 문서를 읽기 전용으로 보고 있습니다.")}${dirty ? " 저장되지 않은 입력은 이 탭에 유지했습니다." : ""}`,
      [{ label: "편집 권한 받기", run: () => void lease.claim() }], "doc-access"),
    agentError && notice("agent-error", `이 문서의 AI에 연결하지 못했습니다. ${agentError}`, [{ label: "다시 연결", run: () => setAgentRetry((value) => value + 1) }], "doc-agent-error"),
    dockEntry && dockFailed && notice("dock-failed", dockWish ? "문서 AI가 편집기 안에서 열리지 않았습니다. 문서 AI를 다시 누르거나, 글 보기에서 대화를 여세요." : "문서 AI가 편집기 안에서 닫히지 않았습니다. 문서 AI를 다시 눌러 주세요.", [], "doc-dock-failed"),
    narrowOffer && officeEditing && !forcedEditor && notice("narrow", "칸이 좁아 글이 잘려 보일 수 있습니다.", [{ label: stoodIn.go, run: () => void changeMode(stoodIn.mode) }], "doc-note-line"),
    narrowAuto && !officeEditing && notice("narrow", `칸이 좁아 ${stoodIn.label}${stoodIn.label === "원문" ? "으로" : "로"} 열었습니다. 편집기는 넓은 칸에서 글이 잘리지 않습니다.`, [{ label: "편집기로 열기", run: () => void changeMode(editorMode) }], "doc-note-line"),
    hangul && !(officeEditing && everWriter.current) && mode !== "pages" && !compare && !viewing && lease.ready && notice("hangul-text", `한글 문서의 글 보기입니다. 쪽 배치, 표, 메모를 편집하려면 ${hosted ? "탭으로 열어 고치세요" : "편집을 누르세요"}.`, [], "doc-hangul-note"),
    // A conversation that read an older revision works from old text: said in the line. Readings of
    // the current revision are provenance only: listed in ⋯ (이 판을 읽은 대화), not a standing line.
    ...readers.filter(({ revision }) => revision !== artifact.revision).map(({ session: reader, revision }) => notice("readers",
      `${reader.purpose}: ${revisionWord(revision)}을 읽었습니다. 문서는 지금 ${revisionWord(artifact.revision)}입니다.`, [], "reader-chip", reader.id)),
  ]);
  // One filled key per view: the line's first notice holds it when it has one; else the proposal band's 적용.
  const noticeHoldsKey = Boolean(notices[0]?.keys.some((key) => key.primary));
  const waitingProposals = proposals.filter((proposal) => proposal.status === "pending" || proposal.status === "running");

  const documentMain = (
    <main ref={rootRef} className="document-view" data-editor-view={lease.viewId} data-editor-access={lease.canWrite ? "write" : "read"} data-hosted={hosted ? "" : undefined}>
      {tabs}
      <header className="doc-header" data-format={artifact.format}>
        {hosted && !hosted.over ? null : (
          // In its own tab: to its conversation. Laid over its conversation: back to it (the companion closes).
          // Laid over its conversation the way back is named (and says what the conversation waits for); in its own tab it is the back key.
          <button type="button" className={`${hosted?.over ? "ghost-button" : "icon-button small"} doc-back`} aria-label={hosted?.over && hosted.back ? `대화로 돌아가기, ${hosted.back}` : "대화로 돌아가기"} title="대화로 돌아가기" onClick={() => afterSaving(hosted ? hosted.onClose : onBack)}>
            <Icon name="arrowLeft" size={16} />{hosted?.over ? <span className="doc-key-label">대화</span> : null}{hosted?.over && hosted.back ? <span className="doc-back-state">{hosted.back}</span> : null}
          </button>
        )}
        <div className="doc-title">
          <FormatBadge format={artifact.format} />
          <span className="doc-name" title={renameDoc ? `${artifact.path}\n두 번 눌러 이름 바꾸기` : artifact.path} onDoubleClick={renameDoc ? () => renameDoc(artifactId) : undefined}>{artifact.name}</span>
        </div>
        <span className={`save-state save-${shownState}`} role="status" data-base-revision={base?.revision ?? ""} data-unsaved={base ? String(text !== base.text) : ""}>
          {saveWords}
        </span>
        <div className="doc-header-right">
          {viewChoices.length > 1 ? (
            <div className="segmented small doc-views" role="radiogroup" aria-label="보기">
              {viewChoices.map(({ value, label }) => (
                <button key={value} type="button" role="radio" aria-checked={mode === value} className={mode === value ? "active" : ""} onClick={() => pickView(value)}>{label}</button>
              ))}
            </div>
          ) : null}
          {/* A phone joined to the PC reads the document: its AI is not started from here (the notice says to ask in a conversation). */}
          {remoteReader ? null : hosted ? (
            // Beside a conversation the input is that conversation's: this document's own AI is in the document's tab.
            <button type="button" className="ghost-button doc-agent-toggle" disabled={!session || !hosted.onAgent} aria-label={agentSaid ? `문서 AI, ${agentSaid}` : "문서 AI"} title="이 문서의 AI 대화를 문서의 탭에서 엽니다. 메인 대화와 따로 실행됩니다" onClick={() => session && hosted.onAgent?.(session)}>
              <Icon name="chat" size={16} /><span className="doc-key-label">문서 AI</span>{agentState}
            </button>
          ) : (
            <button type="button" className="ghost-button doc-agent-toggle" aria-label={agentState ? `문서 AI, ${agentSaid}` : "문서 AI"} aria-expanded={aiShown} aria-busy={dockEntry && dockWish === true && !dockAgrees && !dockFailed ? true : undefined}
              title={dockEntry ? (hangul ? "이 문서의 AI를 편집기 안에서 엽니다. 고른 부분을 바로 고치고 한 번에 되돌릴 수 있습니다" : "이 문서의 AI를 편집기 안에서 엽니다. 열린 문서를 그 자리에서 고칩니다") : "이 문서의 AI와 나누는 대화를 문서 옆에 엽니다. 메인 대화와 따로 실행됩니다"}
              onClick={() => {
                setFocusedConversationId(null);
                // In 쪽 보기 the document's AI works in its editor: asking for it starts the editor with it open.
                if (readingFirst) { wishAi(true); editIntent(); return; }
                if (!dockEntry) { setAiOpen(!aiOpen); return; }
                // The column beside the editor (a notice, an approval) closes; otherwise the dock turns to the other state from what is on screen.
                if (columnHere) { setColumnHere(false); onFocusDone?.(); wishAi(false); return; }
                // Turned to the other state from what is on screen, and asked afresh (the same few tries) —
                // also after the failure line, whose advice is exactly this press. An open dock hidden for a
                // studio dialog is not on screen: the press brings it over the dialog (ruling D).
                wishAi(!dock.shown); setDockShowAsked(!dock.shown); setDockPresses((presses) => presses + 1);
              }}>
              <Icon name="chat" size={16} /><span className="doc-key-label">문서 AI</span>{agentState}
            </button>
          )}
          {hosted ? (
            <button type="button" className="icon-button small doc-wide" aria-label="탭으로 열어 고치기" title="탭으로 열어 고치기 (Alt+2)" onClick={() => afterSaving(hosted.onWide)}>
              <Icon name="openNew" size={16} />
            </button>
          ) : null}
          <DocMenu readers={readers.filter(({ revision }) => revision === artifact.revision).map(({ session: reader }) => ({ id: reader.id, provider: reader.provider, name: reader.purpose }))} views={viewChoices} view={mode} onView={pickView} actions={menuActions} exports={exportsHere} revision={artifact.revision}
            loadHistory={() => api.revisions(artifactId)} historyLabel={historyLabel} onRevision={showRevision}
            files={{ api: rootApi, workId: work.id, workspaceId: artifact.workspaceId, sessionId: session?.workspaceId === artifact.workspaceId ? session?.id : undefined,
              cwd: state.workspaces[artifact.workspaceId ?? ""]?.cwd ?? work.cwd, sourceKey: artifact.id, pickFile, beforeOpen: async () => await save() !== null, onOpenArtifact, onToast }} />
          {hosted && !hosted.over ? (
            <button type="button" className="icon-button small" aria-label="곁 화면 닫기" title="곁 화면 닫기, 대화만 보기 (Alt+1)" onClick={() => afterSaving(hosted.onClose)}>
              <Icon name="x" size={16} />
            </button>
          ) : null}
        </div>
      </header>

      <DocNoticeLine notices={notices} />
      {/* 0.5.8 53a (B2): a live run's hand-over document — 「고친 판을 넘기기」 once a correction is saved. */}
      {!remoteReader ? <HandoverBar api={rootApi} state={state} artifactId={artifactId} revision={artifact.revision} /> : null}

      {waitingProposals.length && !compare ? (
        <DocProposalBand proposals={waitingProposals} sessions={state.sessions} revision={artifact.revision} pictured={design || office || hangul} primary={!noticeHoldsKey}
          onCompare={(proposal) => void showProposal(proposal)} onApply={(proposal) => void apply(proposal)} onDiscard={(proposal) => void discard(proposal)} />
      ) : null}
      <div className="doc-body" ref={bodyRef} inert={!lease.canWrite && everWriter.current && Boolean(design || officeEditing)} style={pageView ? { "--page-zoom": pageZoom } as CSSProperties : undefined}>
        {officeEditing && everWriter.current ? (
          <OfficeEditor ref={officeRef} api={api} artifact={artifact} access={lease.access()} sessionId={lease.registration?.view.sessionId ?? null} hidden={Boolean(compare || viewing)} covered={coverShown} onStatus={setOfficeStatus} onAiPanel={onEditorAi} onPageDrawn={() => setEditorDrawn(true)} viewPosition={uiState?.office} onViewPosition={(office) => onUiState?.({ office })} onReload={onEditorReload} onNotice={onToast} onWarning={onHangulWarning} onCopied={onOpenArtifact} onPresent={onPresent}
            onPrepareAi={(revision) => lease.sync(false, revision)} onAiSettings={onAiSettings}
            onNewSession={async (revision) => {
              await lease.sync(false, revision);
              const scope = agentScope.current;
              const next = await rootApi.documentSession(artifactId, parentId, true);
              if (agentScope.current.artifactId !== scope.artifactId || agentScope.current.parentId !== scope.parentId) throw new Error("문서나 메인 대화가 바뀌었습니다. 현재 문서에서 다시 요청해 주세요.");
              setAgent(next);
              await lease.sync(false, revision, next.id);
              return next.id;
            }} />
        ) : null}
        {coverShown && cover && coverHere ? <DocCover cover={cover} kind={coverHere} name={artifact.name} /> : null}
        {pagesAsked && mode === "pages" ? null : readingFirst ? (
          <div className="doc-reading" tabIndex={0} aria-label={`${artifact.name} · 쪽 보기`} onDoubleClick={remoteReader ? undefined : editIntent}
            onKeyDown={(event) => { if (!remoteReader && isTyping(event)) { event.preventDefault(); editIntent(); } }}>
            <p className="doc-reading-line">{remoteReader ? "쪽 그림입니다. 옆으로 밀어 쪽을 넘기고, 두 손가락이나 두 번 눌러 키웁니다." : READING_LINE}</p>
            {body}
          </div>
        ) : body}
      </div>
      {pageView ? <PageZoomControl zoom={pageZoom} onZoom={setPageZoom} /> : null}
      {markdownDoc && lease.canWrite ? (
        <InlineDraw
          api={api}
          state={state}
          work={work}
          session={session}
          artifact={artifact}
          view={editorView}
          ready={Boolean(base)}
          open={drawOpen}
          onOpen={setDrawOpen}
          onInsertText={setText}
          onToast={onToast}
        />
      ) : null}
    </main>
  );

  // The input zone of the document's AI: under its transcript, in its column.
  const agentInput = (
    <>
        {agentNote && session ? <NoteBanner label="문서 AI 안내">{agentNote}</NoteBanner> : null}
        {ended ? (
          <NoteBanner label="문서 AI 안내" action={{ label: "문서 AI 시작", disabled: starting, run: () => {
            setStarting(true); setAgentError("");
            // The gateway starts (or returns) a live conversation of this document; the lease stays.
            void rootApi.documentSession(artifactId, parentId).then(setAgent, (error) => setAgentError(error instanceof Error ? error.message : String(error))).finally(() => setStarting(false));
          } }}>이 문서의 AI 대화는 보관했습니다. 보관함에서 되돌리거나 새 대화를 시작할 수 있습니다.</NoteBanner>
        ) : <Composer
          provider={sendTarget?.provider}
          disabled={agentChanging || !session}
          onFiles={pending.add}
          onDesktopPicture={() => api.clipboardPicture()}
          attachments={pending.count}
          draftKey={`doc:${artifactId}`}
          voiceScope={sendTarget ? { workId: sendTarget.workId, sessionId: sendTarget.id } : undefined}
          voiceReply={state.transcripts[sendTarget?.id ?? ""]?.items.filter(item => item.kind === "assistant" && !item.streaming).map(item => item.kind === "assistant" ? item.text : "").at(-1)}
          placeholder={selection ? "이 부분에 요청하기" : "이 문서에 요청하기"}
          busy={Boolean(sendTarget && isBusy(sendTarget))}
          waiting={turnRunning(sendTarget)}
          // 0.6.4 D2: the main chat's rule (cut-in.ts) — an edit of this document or a new one is a turn of its own.
          steerable={!handoffTo && canCutIn(session, { edits: Boolean(create) || (includeDoc && effectiveMode === "edit") })}
          enterWhileBusy={enterWhileBusyOf(state.prefs)}
          onStop={session && onStop ? () => onStop(session) : undefined}
          left={session && onAccess && !handoffTo
            ? <AccessPicker provider={session.provider} value={shownAccess(accessFor(session.provider, session.access, state.prefs, state.providers[session.provider]?.configuredAccess), cappedHere(state.sessions, session))} allowFull={!cappedHere(state.sessions, session)} onChange={(mode) => onAccess(session, mode)} />
            : undefined}
          header={
            <div className="doc-chips">
              <PendingFiles files={pending.files} onRetry={pending.retry} onRemove={(key) => pending.remove([key])} />
              {handoffTo ? (
                <span className="target-chip">
                  <EngineMark provider={handoffTo.provider} size={13} /> @{handoffTo.purpose}
                  <button type="button" onClick={() => setHandoffTo(null)} aria-label="받는 대화 지우기">
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ) : null}
              {includeDoc ? (
                <span className="ref-chip">
                  <Icon name="file" size={12} /> 현재 문서 {revisionWord(heldRevision)}
                  {unsaved || (design && designStatus.state === "dirty") || (officeEditing && officeStatus.dirty) ? " (보낼 때 저장)" : ""}
                  <button type="button" onClick={() => setIncludeDoc(false)} aria-label="문서 빼기">
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ) : (
                <button type="button" className="ref-chip add" onClick={() => setIncludeDoc(true)}>
                  <Icon name="plus" size={12} /> 현재 문서 붙이기
                </button>
              )}
              {includeDoc && selection ? (
                <span className="ref-chip selection">
                  선택한 부분: {selection.label}
                  <button type="button" onClick={() => setSelection(null)} aria-label="선택 빼기">
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ) : null}
              {others.map((id) => {
                const other = state.artifacts[id];
                return other ? (
                  <span key={id} className="ref-chip">
                    <Icon name="file" size={12} /> {other.name} ({references.pins[id] ? `읽기, ${revisionWord(references.pins[id].revision)} 고정, 저장 안 된 편집 빼고` : `읽기, ${references.hint(other)}, 보낼 때 저장`})
                    <button type="button" className="ref-role" onClick={() => void references.toggleSnapshot(id)}>{references.pins[id] ? "최신으로" : "저장된 판만"}</button>
                    <button type="button" onClick={() => { setOthers(others.filter((entry) => entry !== id)); references.forget(id); }} aria-label="문서 빼기">
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                ) : null;
              })}
              {create ? <CreateChip target={create} onChange={setCreate} onClear={() => setCreate(null)} /> : null}
              {handoffTo ? <span className="muted">읽기 전용 판으로 보내고, 답은 이 작업으로 받습니다</span> : null}
            </div>
          }
          onSend={async (message, mode) => {
            const candidates: DocRefInput[] = includeDoc ? [{ artifactId, ...(selection ? { revision: heldRevision } : {}), mode: effectiveMode, selection: selection && textual ? selection : selection ? { ...selection } : null }] : [];
            for (const id of others) {
              const other = state.artifacts[id];
              if (other) candidates.push({ artifactId: other.id, mode: "review", selection: null });
            }
            const refs = await references.resolve(candidates);
            if (!refs) return false;
            const { carried, done } = await pending.take();
            const sent = await onSend(session, message, refs, handoffTo, handoffTo ? null : create, carried, mode ?? "auto");
            if (sent) {
              setAgentNote(null);
              if (handoffTo) setHandoffTo(null);
              setOthers([]);
              references.clear();
              setCreate(null);
              done();
            }
            return sent;
          }}
          mentions={{ items: mentionItems, onPick: (item) => setOthers((current) => (current.includes(item.id) ? current : [...current, item.id])) }}
          toolsOn={[...(effectiveMode === "review" && includeDoc && !handoffTo ? ["검토만"] : []), ...(others.length ? [`참조 ${others.length}`] : []),
            ...(session && !handoffTo && accessFor(session.provider, session.access, state.prefs, state.providers[session.provider]?.configuredAccess) === "full" ? ["전체 접근"] : [])]}
          target={session ? (
            <span className="composer-group" inert={agentChanging || Boolean(handoffTo)}>
              <ModelPicker key={session.id} models={state.providers[session.provider]?.models ?? []} value={{ model: session.model, effort: session.effort }} onChange={changeModel} status={state.providers[session.provider]} inherited={modelInheritance(null, session.modelDefault)} onSaveDefault={rootApi.isRemote ? undefined : choice => rootApi.setModelDefault(session.provider, choice)} onRefresh={live => rootApi.refreshProviders(session.provider, live)} />
            </span>
          ) : undefined}
          tools={
            // What the request does to this document (수정: a proposal, 검토: an answer), other documents to read, and a new document as the result.
            <>
            {!handoffTo && includeDoc && editable && !create ? (
              <div className="segmented small composer-kind" role="radiogroup" aria-label="요청 종류">
                <button type="button" role="radio" aria-checked={requestMode === "edit"} className={requestMode === "edit" ? "active" : ""} onClick={() => setRequestMode("edit")} title="수정 요청: AI가 작업 사본을 고치고 수정안으로 보여 줍니다">수정</button>
                <button type="button" role="radio" aria-checked={requestMode === "review"} className={requestMode === "review" ? "active" : ""} onClick={() => setRequestMode("review")} title="검토 요청: 읽고 답만 합니다">검토</button>
              </div>
            ) : null}
            <div className="anchor">
              <button type="button" className="ghost-button small" title="참조 문서 붙이기" aria-label="참조 문서 붙이기" aria-expanded={attachOpen} aria-haspopup="menu" onClick={() => setAttachOpen(!attachOpen)}><Icon name="file" size={15} /><span>참조 문서</span></button>
              <Popover open={attachOpen} onClose={() => setAttachOpen(false)} placement="above" align="left">
                <div className="menu-label">참조 문서: 보내기 전에 저장을 확인합니다</div>
                {mentionItems.map((item) => <MenuItem key={item.id} active={others.includes(item.id)} hint={item.hint} onSelect={() => {
                  setOthers((current) => current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id]);
                  references.forget(item.id); setAttachOpen(false);
                }}>{item.name}</MenuItem>)}
                {!mentionItems.length ? <div className="menu-label">이 작업에 다른 문서가 없습니다.</div> : null}
              </Popover>
            </div>
            <CreateTargetButton api={api} scope={{ sessionId: session?.id, workId: work.id, workspaceId: artifact.workspaceId }} onTemplate={setCreate} tools={state.tools} onPick={(format) => setCreate({ format, name: stemOf(artifact.name) })} />
            </>
          }
          engine={
            // The quiet row's one engine control: where the request goes (this document's AI per engine, or another conversation).
            <div className="anchor">
              <button type="button" className="select-button" onClick={() => setTargetOpen(!targetOpen)} aria-haspopup="menu" aria-expanded={targetOpen} title={handoffTo ? handoffTo.purpose : session?.purpose}>
                {sendTarget ? <EngineMark provider={sendTarget.provider} size={15} /> : null}
                <span className="composer-target-name">{handoffTo ? `다른 대화: ${handoffTo.purpose}` : session ? PROVIDER_LABEL[session.provider] : "새 대화"}</span>
                <Icon name={targetOpen ? "chevronUp" : "chevronDown"} size={14} />
              </button>
              <Popover open={targetOpen} onClose={() => setTargetOpen(false)} placement="above" align="right" role="menu" label="받는 곳">
                <div className="menu-label">이 문서의 AI: 엔진마다 대화가 따로 있습니다</div>
                {/* 0.6.4 D1: the engines the main chat offers (Gemini once it is found on this PC). */}
                {session ? engineChoices(state.providers).map((provider) => {
                  const current = !handoffTo && session.provider === provider;
                  return (
                    <MenuItem key={provider} active={current} disabled={!current && session.provider !== provider && (engineLocked || agentChanging)} disabledReason="응답과 대기 요청을 마치거나 멈춘 뒤 엔진을 바꿀 수 있습니다."
                      onSelect={() => {
                        setTargetOpen(false);
                        setHandoffTo(null);
                        if (session.provider !== provider) changeEngine(provider);
                      }}>
                      <span className="menu-engine"><EngineMark provider={provider} size={15} />{PROVIDER_LABEL[provider]}</span>
                    </MenuItem>
                  );
                }) : null}
                <div className="menu-divider" />
                <MenuItem
                  active={Boolean(handoffTo)}
                  hint="검토 요청"
                  onSelect={() => {
                    setTargetOpen(false);
                    void onPickTarget().then((picked) => picked && setHandoffTo(picked.id === session?.id ? null : picked));
                  }}
                >
                  다른 대화에…
                </MenuItem>
              </Popover>
            </div>
          }
        />}
        <div className="footer-line">
          {working ? (
            <span>
              <span className="spinner small" aria-hidden /> {PROVIDER_LABEL[state.sessions[working.sessionId]?.provider ?? "claude"]}가 {revisionWord(working.baseRevision)}을 바탕으로 수정안을 만드는 중
            </span>
          ) : null}
          {reviewing.map((handoff) => {
            const target = state.sessions[handoff.targetSessionId];
            return target ? <span key={handoff.id}>{target.purpose}에서 {PROVIDER_LABEL[target.provider]}가 확인 중</span> : null;
          })}
        </div>
    </>
  );

  // A conversation's companion: the document alone (the conversation beside it has the input).
  if (hosted) return documentMain;

  // Another conversation of this document (from a notice or a search hit) is shown in the column
  // in place of the current one — with no input under it: an input sits only under the transcript
  // it sends to.
  const other = focusedConversation && focusedConversation.id !== session?.id ? focusedConversation : null;
  // Beside the editor (a notice, an approval) the column closes and the dock goes back to the wish.
  const closeColumn = () => { if (dockEntry) setColumnHere(false); else setAiOpen(false); setFocusedConversationId(null); onFocusDone?.(); };
  const column = columnShows ? (
    <AgentColumn
      state={state}
      // An archived AI's conversation stays readable here (nothing in it is answered), until another is started.
      session={other ?? session ?? ended ?? null}
      kind="document"
      name={artifact.name}
      inputClass="doc-composer"
      // Only the editor's own panel writes to a PDF (artifacts.ts refuses PDF edits for the column's conversation): said where the column shows over the PDF editor (I7, one-doc-ai).
      emptyNote={artifact.format === "pdf" && officeEditing ? <NoteBanner label="PDF에 직접 쓰기" action={{ label: "편집기 안 문서 AI", run: openEditorAi }}>PDF에 직접 쓰는 일은 편집기 안의 문서 AI가 합니다. 이 대화는 PDF를 읽고 요약하거나 번역해 새 파일로 만듭니다.</NoteBanner> : undefined}
      waiting={ended ? undefined : agentError ? undefined : "문서 AI를 준비하고 있습니다."}
      readOnly={Boolean(other ? other.archivedAt : !session && ended)}
      onClose={closeColumn}
      onMenu={onSessionMenu}
      onOpenParent={() => afterSaving(onBack)}
      onAnswer={(answered, itemId, decision, response) => onAnswer?.(answered, itemId, decision, response)}
      focusItem={focusItem && focusItem.sessionId === (other ?? session ?? ended)?.id ? focusItem : null}
      onFocusDone={onFocusDone}
    >
      {other ? (
        <NoteBanner label="문서 AI 안내" action={{ label: "지금 대화로", run: () => { setFocusedConversationId(null); onFocusDone?.(); } }}>
          이 문서의 다른 AI 대화({PROVIDER_LABEL[other.provider]})를 보고 있습니다{other.archivedAt ? " · 보관한 대화라 읽기만 할 수 있습니다" : ""}.
        </NoteBanner>
      ) : (
        <>
          {session && queued ? <QueuedList session={session} busy={isBusy(session)} actions={queued} /> : null}
          {agentInput}
        </>
      )}
    </AgentColumn>
  ) : null;

  return (
    <Beside
      chat={column}
      content={documentMain}
      over="chat"
      // An embedded editor keeps an AI panel of its own beside the page (not the Hangul editor; Word says when it is closed).
      contentMin={companionMinimum({ editing: officeEditing, panel: officeEditing && editorKeepsAiPanel(artifact?.format, editorAi) })}
      ratio={columnRatio}
      onRatio={setColumnRatio}
      resetRatio={AGENT_COLUMN_SHARE}
      chatLabel="문서 AI 대화"
      contentLabel="문서"
      backLabel={artifact?.name ?? "문서"}
      onDismiss={closeColumn}
    />
  );
}
