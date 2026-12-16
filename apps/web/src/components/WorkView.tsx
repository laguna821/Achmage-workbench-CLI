import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { failure, type Notify } from "../top-notice.ts";
import { PROVIDER_LABEL, STEER_REFUSAL_LINE, accessFor, type BrowserPage, type AccessMode, type AgentProfile, type Attachment, type CreateTarget, type DocRef, type EngineCommand, type Provider, type Session, type UiPrefs, type Work, type Workspace, type UpdateWorkspaceRequest } from "@workbench/contracts";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { MentionItem } from "../mention.ts";
import { CreateChip, CreateTargetButton, stemOf } from "./CreateTarget.tsx";
import { isBusy, sessionsOf, turnRunning, type State } from "../state.ts";
import { sessionLabel, statusText } from "../format.ts";
import { Composer } from "./Composer.tsx";
import { readDraft } from "../draft.ts";
import { useKeepAwake } from "../tab-sleep.ts";
import { ChangeChip } from "./project/ChangeChip.tsx";
import { modelInheritance, ModelPicker, type ModelChoice } from "./ModelPicker.tsx";
import { AgentProfilePicker } from "./AgentProfilePicker.tsx";
import { Icon } from "./Icon.tsx";
import { MenuItem, Popover } from "./Popover.tsx";
import { EngineMark } from "./EngineMark.tsx";
import { EngineTabs } from "./StartView.tsx";
import { engineChoices } from "../engines.ts";
import { useAppearance } from "../appearance.ts";
import { ListLayer, MenuItem as ListItem, MenuLabel, useMenuTrigger } from "./ui/Menu.tsx";
import { needsPerson, rowState } from "../row-state.ts";
import { StateWord } from "./StateMark.tsx";
import { workSessions } from "../tree.ts";
import { Transcript } from "./Transcript.tsx";
import { AccessPicker, ContextGauge } from "./SessionControls.tsx";
import { PendingFiles, usePendingFiles } from "./Attachments.tsx";
import { useFileDrop } from "../file-drop.ts";
import { workspaceName } from "./WorkspacePicker.tsx";
import { PlanToggle } from "./PlanFirst.tsx";
import { ResourcesContext, waitingWords } from "./ResourceManager.tsx";
import "../styles/worktrees.css";
import { DrawChip, DrawPill, type DrawState } from "./ImageGen.tsx";
import { readDrawChoice, writeDrawChoice } from "../imagegen.ts";
import { LinkBar } from "./LinkBar.tsx";
import { BrowserPill, type BrowserActions } from "./BrowserPill.tsx";
import type { ModeProps } from "../workmodes.ts";
import { VaultGuardPill } from "./pkm/VaultGuardPill.tsx";
import { NoteChips } from "./pkm/NoteChips.tsx";
import { paneDrag, usePaneActions, useNoteDrop } from "../panedrag.ts";
import type { Api } from "../api.ts";
import { ConversationHead, WorktreeProp, useNoteMenu, type DocModes } from "./note/ConversationHead.tsx";
import { MemberCards } from "../team/StepCards.tsx";
import { memberAccess } from "@workbench/contracts";
import { canCutIn, enterWhileBusyOf } from "../cut-in.ts";
import { MemberAccessPicker, TeamAccessButton } from "../team/TeamControls.tsx";
import { botsVersion, useWorkTeam } from "../team/use-team.ts";
import { TalkHeader } from "../talk/TalkHeader.tsx";
import { AskHeader } from "../ask/Ask.tsx";
import { RawNote } from "./note/RawNote.tsx";
import { useDocumentReferences } from "../document-references.ts";
import { NoteBanner } from "../conversation/NoteBanner.tsx";
import { DocContext, useDocs } from "./DocCards.tsx";
import { ChildWork } from "./companion/ChildWork.tsx";
import { childWork } from "../companion.ts";

export type WorkActions = {
  /** Send a request; while the engine works it steers into the turn or waits ("queue"). `notes`: vault notes read with it. */
  send: (session: Session, text: string, refs?: DocRef[], create?: CreateTarget | null, mode?: "auto" | "queue" | "interrupt", attachments?: Attachment[], plan?: boolean, omitChanges?: string[], notes?: string[]) => Promise<boolean>;
  /** Keep a pasted or dropped file for the requesting composer's project (null: it could not). */
  upload: (file: File, workId: string) => Promise<Attachment | null>;
  /** "이 요청 전으로": a new session up to that request, opened with the request in its input. */
  fork: (session: Session, itemId: string) => void;
  /** The desktop clipboard's picture (a screenshot pasted in the desktop app), or null. */
  clipboardPicture: () => Promise<File | null>;
  /** "/" in the input: the engine's commands and skills for this session (empty when unavailable). */
  commands: (session: Session) => Promise<EngineCommand[]>;
  queued: {
    send: (session: Session, queuedId: string) => void;
    /** 「멈추고 바로 보내기」 (0.6.4 K2): the running turn stops and this request goes first. */
    interrupt?: (session: Session, queuedId: string) => void;
    /** "지금 바로 실행" (0.5.3): a request waiting for a slot starts now, whatever the limit. */
    runNow?: (session: Session, queuedId: string) => void;
    edit: (session: Session, queuedId: string, text: string) => void;
    cancel: (session: Session, queuedId: string) => void;
  };
  handoff: (source: Session, target: Session, text: string, refs?: DocRef[], attachments?: Attachment[]) => Promise<boolean>;
  /** "그림": draw the request with GPT Image through Codex; the picture shows in this conversation. */
  draw: (session: Session, brief: string, draw: DrawState) => Promise<boolean>;
  pickSession: (work: Work, exclude: Session | null) => Promise<Session | null>;
  openArtifact: (artifactId: string) => void;
  /** 0.5.7 「이 작업을 다음에도 맡기기」 (entrance C): the creator, started from this finished conversation. */
  repeatLater?: (session: Session) => void;
  /** A document opened from this conversation (a card, a 연결 row): beside it, in its tab. */
  openBeside: (artifactId: string, proposalId?: string) => void;
  /** A web page opened from this conversation's 연결: beside it. False: there is no conversation to put it beside. */
  openPageBeside: (pageId: string) => boolean;
  openFile: (work: Work, path: string, workspaceId?: string) => Promise<void>;
  newDesign: (work: Work, preset: string, workspaceId?: string) => Promise<void>;
  interrupt: (session: Session) => void;
  answer: (session: Session, itemId: string, decision: "accept" | "decline", response?: import("@workbench/contracts").OfficeInteractionResponse) => void;
  newSession: (work: Work, provider: Provider, choice?: ModelChoice, options?: { browser?: boolean; worktree?: boolean; workspaceId?: string }) => Promise<Session | null>;
  createWorkspace: (work: Work, cwd: string) => Promise<Workspace | null>;
  /**
   * 작업 폴더 바꾸기 from 첨부 (composer-056): the PC's folder chooser, then the conversation works there (not
   * started) or a new conversation opens there (started). Absent where no PC folder can be chosen (the phone page).
   */
  changeSessionFolder?: (session: Session) => Promise<void>;
  updateWorkspace: (workspace: Workspace, patch: UpdateWorkspaceRequest) => Promise<Workspace | null>;
  openWorkspace: (workspace: Workspace | null) => Promise<boolean>;
  openTerminals: (workspace: Workspace) => void;
  openServices: (workspace: Workspace) => void;
  openBrowser: (workspace: Workspace) => void;
  prepareWorkspace: (workspace: Workspace) => void;
  reviewWorkspace: (workspace: Workspace) => void;
  workspaceGit: Pick<Api, "workspaceRepository" | "connectWorktree" | "worktreeCreations" | "createWorktreeWorkspace" | "cancelWorktreeCreation">;
  /** "변경 검토" of a session working in a git worktree ("격리 사본"). */
  reviewWorktree: (session: Session) => void;
  selectSession: (work: Work, session: Session) => void;
  renameSession: (session: Session, purpose: string) => void;
  setModel: (session: Session, choice: ModelChoice) => void;
  /** Access for a session (or, with none yet, for new sessions of the engine). */
  setAccess: (session: Session | null, provider: Provider, mode: AccessMode) => void;
  compact: (session: Session) => void;
  /** The agent browser (the "브라우저" pill). */
  browser: BrowserActions;
  moveWork: (work: Work, folderId: string | null) => void;
  /** "프로젝트 = 노트 한 장": the work's project page. */
  openProject: (work: Work) => void;
  openSidebar: () => void;
  restore: (target: { kind: "folder" | "work" | "session"; id: string }) => void;
  /** 보관함: where a removed document (and with it its AI) is brought back. */
  openArchive: () => void;
};

const NO_PAGES: BrowserPage[] = [];

/** Requests written while the engine worked, waiting for the turn to end ("끝나면 보내기"). */
/** `readOnly` (an archived conversation, or its document removed): the requests stay visible, untouched, with no actions. */
export function QueuedList({ session, busy, actions, readOnly = false }: { session: Session; busy: boolean; actions: WorkActions["queued"]; readOnly?: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const resources = useContext(ResourcesContext);
  if (!session.queued.length) return null;
  const kept = session.queued.filter((entry) => entry.held).length;
  // Waiting for a free slot (0.5.3): said with its place in the line, not as "끝나면 보낼".
  const slot = busy ? 0 : session.queued.filter((entry) => entry.slot && !entry.held).length;
  const waiting = session.queued.length - kept - slot;
  return (
    <div className="queued-list" role="list" aria-label="끝나면 보낼 요청">
      <div className="queued-head">
        {/* Requests kept after a stop, a failure or a restart go only by hand; the others follow the turn. */}
        <Icon name="bell" size={13} />{" "}
        {[
          slot ? `차례를 기다리는 요청 ${slot}개, 차례가 되면 저절로 시작합니다.` : null,
          waiting ? `끝나면 보낼 요청 ${waiting}개, 차례대로 보냅니다.` : null,
          kept ? `남겨 둔 요청 ${kept}개, ${readOnly ? "대화를 되돌리면 보낼 수 있습니다." : "직접 보내거나 지울 수 있습니다."}` : null,
        ]
          .filter(Boolean)
          .join(" ")}
      </div>
      {session.queued.map((entry, index) => (
        <div key={entry.id} className={`queued-row${entry.held ? " held" : ""}`} role="listitem">
          <span className="queued-no">{index + 1}</span>
          {editing === entry.id ? (
            <form
              className="queued-edit"
              onSubmit={(event) => {
                event.preventDefault();
                if (draft.trim()) actions.edit(session, entry.id, draft);
                setEditing(null);
              }}
            >
              <textarea
                autoFocus
                value={draft}
                rows={Math.min(6, Math.max(2, draft.split("\n").length))}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setEditing(null);
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    if (draft.trim()) actions.edit(session, entry.id, draft);
                    setEditing(null);
                  }
                }}
              />
            </form>
          ) : (
            <span className="queued-text" title={entry.text}>
              {entry.origin ? <span className="queued-tag" title="휴대폰 메신저에서 보낸 요청">휴대폰</span> : null}
              {entry.held ? <span className="queued-tag">남겨 둠</span> : null}
              {!busy && waitingWords(resources, session, entry) ? <span className="queued-tag queued-waiting">{waitingWords(resources, session, entry)}</span> : null}
              {entry.text}
              {entry.refs.length ? <span className="ref-chip-fact">문서 {entry.refs.length}</span> : null}
              {entry.attachments?.length ? <span className="ref-chip-fact">첨부 {entry.attachments.length}</span> : null}
              {/* 0.6.4 K2: a cut-in that waits says why, and when it goes. */}
              {busy && entry.after && !entry.held ? <span className="queued-why">{STEER_REFUSAL_LINE[entry.after]}</span> : null}
            </span>
          )}
          {readOnly ? null : <span className="queued-actions">
            {!busy && entry.slot && !entry.held && actions.runNow
              ? <button type="button" className="link" onClick={() => actions.runNow!(session, entry.id)} title="동시에 돌리는 수와 상관없이 지금 시작합니다">지금 바로 실행</button>
              : <button type="button" className="link" onClick={() => actions.send(session, entry.id)} title={busy ? "하던 작업에 지금 전하기" : "지금 보내기"}>
                {busy ? "지금 끼어들기" : "지금 보내기"}
              </button>}
            {busy && actions.interrupt && !entry.slot
              ? <button type="button" className="link" onClick={() => actions.interrupt!(session, entry.id)} title="하던 작업을 멈추고 이 요청부터 보냅니다">멈추고 바로 보내기</button>
              : null}
            <button
              type="button"
              className="link"
              onClick={() => {
                setDraft(entry.text);
                setEditing(entry.id);
              }}
            >
              고치기
            </button>
            <button type="button" className="link danger" onClick={() => actions.cancel(session, entry.id)}>
              지우기
            </button>
          </span>}
        </div>
      ))}
    </div>
  );
}

function TargetPicker({
  engines,
  sessions,
  active,
  hostLabel,
  onSelect,
  onNew,
  onHandoff,
}: {
  engines: readonly Provider[];
  sessions: Session[];
  active: Session | null;
  hostLabel: string;
  onSelect: (session: Session) => void;
  /** `worktree`: "격리 사본에서", in a new git worktree of the work's repository. */
  onNew: (provider: Provider, worktree?: boolean) => void;
  onHandoff: () => void;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="anchor">
      <button type="button" className="select-button" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>
        {active ? <EngineMark provider={active.provider} size={15} /> : null}
        {active ? <><span className="composer-target-name">{PROVIDER_LABEL[active.provider]}</span><span className="composer-target-host">{hostLabel}</span></> : "엔진 선택"}
        <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
      </button>
      <Popover open={open} onClose={close} placement="above" align="right">
        {sessions.length ? <div className="menu-label">이 작업의 대화</div> : null}
        {sessions.map((session) => (
          <MenuItem
            key={session.id}
            active={session.id === active?.id}
            hint={statusText(session)}
            onSelect={() => {
              onSelect(session);
              close();
            }}
          >
            <span className="menu-engine">
              <EngineMark provider={session.provider} size={15} />
              {sessionLabel(session)}
            </span>
          </MenuItem>
        ))}
        {sessions.length ? <div className="menu-divider" /> : null}
        {engines.map((provider) => (
          <MenuItem
            key={provider}
            onSelect={() => {
              onNew(provider);
              close();
            }}
          >
            <span className="menu-engine">
              <EngineMark provider={provider} size={15} />
              새 {PROVIDER_LABEL[provider]} 대화
            </span>
          </MenuItem>
        ))}
        {(["claude", "codex"] as const).map((provider) => (
          <MenuItem
            key={`${provider}-worktree`}
            hint="git 저장소"
            onSelect={() => {
              onNew(provider, true);
              close();
            }}
          >
            <span className="menu-engine">
              <EngineMark provider={provider} size={15} />새 {PROVIDER_LABEL[provider]} 대화, 격리 사본에서
            </span>
          </MenuItem>
        ))}
        <div className="menu-divider" />
        <MenuItem
          hint="답은 이 작업으로"
          onSelect={() => {
            close();
            onHandoff();
          }}
        >
          <span className="menu-engine">
            <Icon name="send" size={15} /> 다른 대화에 보내기…
          </span>
        </MenuItem>
      </Popover>
    </div>
  );
}

/**
 * Skin 2 (C9): the project's conversations as one quiet key in the conversation's head, "이 프로젝트의
 * 대화 N" — the former in-view tab row (and its "+N" overflow) folded into a menu. The same list (this
 * workspace's conversations, the archived one on screen included), the same actions: choose one, Ctrl
 * or middle click opens it beside, drag it onto a pane, right click for its engine's look. Each row
 * says its state in the one vocabulary; a new answer shows as 새 답. The engine shows by its mark only.
 */
export function ConversationsMenu({ work, sessions, active, onSelect, onBeside, onLook }: {
  work: Work;
  sessions: Session[];
  active: Session | null;
  onSelect: (session: Session) => void;
  onBeside?: (session: Session) => void;
  onLook: (event: ReactMouseEvent, provider: Provider) => void;
}) {
  const menu = useMenuTrigger();
  const waiting = sessions.filter((session) => session.id !== active?.id && needsPerson(rowState(session))).length;
  return (
    <>
      <button type="button" ref={menu.anchorRef} className="note-prop conversations-key" title={`${work.title}의 대화 ${sessions.length}개`} {...menu.triggerProps}>
        <Icon name="chat" size={14} />
        <span>이 프로젝트의 대화 <span className="count">{sessions.length}</span></span>
        {waiting ? <span className="conversations-waiting" aria-label={`확인 필요 ${waiting}`}>{waiting}</span> : null}
        <Icon name="chevronDown" size={14} />
      </button>
      <ListLayer role="menu" label={`이 프로젝트의 대화 ${sessions.length}`} className="conversations-menu" align="start" {...menu.menuProps}>
        {sessions.map((session) => {
          const state = rowState(session, { onScreen: session.id === active?.id });
          return (
            <div key={session.id} className="conversations-item"
              onPointerDown={(event) => paneDrag.press({ item: { kind: "session", id: session.id }, label: sessionLabel(session) }, event)}
              onClickCapture={(event) => {
                if (paneDrag.justDragged()) {
                  event.preventDefault();
                  event.stopPropagation();
                } else if (onBeside && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  event.stopPropagation();
                  menu.setOpen(false);
                  onBeside(session);
                }
              }}
              onAuxClick={(event) => {
                if (event.button !== 1 || !onBeside) return;
                menu.setOpen(false);
                onBeside(session);
              }}
              onContextMenu={(event) => onLook(event, session.provider)}>
              <ListItem type="radio" checked={session.id === active?.id} icon={<EngineMark provider={session.provider} size={15} />}
                hint={<StateWord state={state} />} textValue={sessionLabel(session)} onSelect={() => onSelect(session)}>
                {sessionLabel(session)}
              </ListItem>
            </div>
          );
        })}
        {onBeside ? <MenuLabel>Ctrl+클릭하면 옆에 열립니다</MenuLabel> : null}
      </ListLayer>
    </>
  );
}

export function WorkView({
  api,
  onToast,
  state,
  work,
  actions,
  engine,
  setEngine,
  pickFile,
  tabs,
  openDocIds,
  focusItem,
  onFocusDone,
  sidebarOpen,
  prefs,
  modes,
  pages = NO_PAGES,
  docModes,
}: {
  api: Api;
  onToast: Notify;
  state: State;
  work: Work;
  actions: WorkActions;
  engine: Provider;
  setEngine: (provider: Provider) => void;
  pickFile: ((folder: string) => Promise<string | null>) | null;
  /** Open document tabs of this work. */
  tabs?: ReactNode;
  openDocIds?: string[];
  /** A message to bring into view (a search hit). */
  focusItem?: { itemId: string; nonce: number } | null;
  onFocusDone?: () => void;
  sidebarOpen?: boolean;
  /** UI prefs as they are now (the access last picked for each engine lives there). */
  prefs: UiPrefs;
  /** Where the conversation is shown: a window of its own, one of several panes, its tab's kept position. */
  modes?: ModeProps;
  /** The shared browser's pages (a web tab's AI working for this conversation is named by its page). */
  pages?: BrowserPage[];
  /** 읽기 and 검토 of the project's open document, in the note's ⋯. */
  docModes?: DocModes;
}) {
  const { openMenu } = useAppearance();
  const references = useDocumentReferences(api, work.id, useCallback((text: string) => onToast(failure(text)), [onToast]));
  // Archived sessions leave the tabs (they stay in the archive), unless one is on screen.
  const listed = workSessions(state, work.id).filter((session) => !session.documentAgent && !session.pageAgent);
  // A document's or web tab's AI is shown beside its document or page; an archived one, or a
  // document AI whose document was deleted, is shown here, as history.
  const retiredAgent = (session: Session | undefined) => Boolean(session?.documentAgent && !state.artifacts[session.documentAgent.artifactId]);
  const asConversation = (session: Session | undefined) => Boolean(session && ((!session.documentAgent && !session.pageAgent) || session.archivedAt || retiredAgent(session)));
  const shown = (work.activeSessionId && asConversation(state.sessions[work.activeSessionId]) && state.sessions[work.activeSessionId]) || listed[listed.length - 1] || sessionsOf(state, work.id).filter((session) => !session.documentAgent && !session.pageAgent).at(-1) || null;
  const active = shown;
  const memberTeamId = active?.teamMember?.teamId;
  const { data: teamData, reload: reloadTeam } = useWorkTeam(api, memberTeamId ? work.id : null, botsVersion(state.pkm));
  const memberTeam = teamData?.team && teamData.team.id === memberTeamId ? teamData.team : null;
  const teamMember = memberTeam?.members?.find(member => member.sessionId === active?.id);
  const pendingTeamAccess = useMemo(() => !api.isRemote && memberTeam?.state === "active"
    ? (teamMember && memberAccess(teamMember) === "plan"
      ? <MemberAccessPicker api={api} team={memberTeam} member={teamMember} onChange={reloadTeam} />
      : <TeamAccessButton api={api} team={memberTeam} pending onChange={reloadTeam} />) : undefined,
    [api, memberTeam, teamMember, reloadTeam]);
  const canUseEngineFull = !memberTeamId && !active?.expert && !active?.ask;
  // A document AI whose document was deleted: history only, until the document comes back from 보관함.
  const retiredDoc = active?.documentAgent && !state.artifacts[active.documentAgent.artifactId] ? active.documentAgent.artifactId : null;
  const retired = retiredDoc
    ? state.removedArtifacts[retiredDoc]
      ? `${state.removedArtifacts[retiredDoc]!.removed?.kind === "unlisted" ? "목록에서 뺀" : "지운"} 문서 「${state.removedArtifacts[retiredDoc]!.name}」의 문서 AI 기록입니다. 문서를 되돌리면 이어서 쓸 수 있습니다.`
      : "영구 삭제한 문서의 문서 AI 기록입니다. 읽기만 할 수 있습니다."
    : null;
  // A conversation the gateway takes nothing for: no input at all, one line in its place saying
  // why, with its way out (되돌리기; for a removed document, 보관함).
  const readOnly = retired
    ? { text: retired, action: retiredDoc && state.removedArtifacts[retiredDoc] ? { label: "보관함에서 보기", run: actions.openArchive } : undefined }
    : active?.archivedAt
      ? { text: "보관한 대화입니다. 읽기만 할 수 있습니다.", action: { label: "되돌리기", run: () => actions.restore({ kind: "session", id: active.id }) } }
      : null;
  const workspace = state.workspaces[active?.workspaceId ?? work.defaultWorkspaceId ?? ""];
  const cwd = workspace?.cwd ?? active?.worktree?.cwd ?? work.cwd;
  const members = listed.filter((entry) => !workspace || entry.workspaceId === workspace.id);
  const sessions = shown && shown.archivedAt ? [...members, shown] : members;
  const archivedFolder = (() => {
    for (let at = work.folderId; at; at = state.folders[at]?.parentId ?? null) if (state.folders[at]?.archivedAt) return state.folders[at]!;
    return null;
  })();
  const transcript = active ? state.transcripts[active.id] : undefined;
  const busy = isBusy(active ?? undefined);
  const working = turnRunning(active);
  const otherActive = Object.values(state.works).filter(
    (other) => other.id !== work.id && sessionsOf(state, other.id).some((session) => isBusy(session)),
  ).length;

  const [draftChoice, setDraftChoice] = useState<ModelChoice>({ model: null, effort: null });
  // The browser switch before this work's first session exists: on, as in every conversation (0.6.2 B1).
  const [browserDraft, setBrowserDraft] = useState(true);
  const pickerProvider = active?.provider ?? engine;
  const models = state.providers[pickerProvider]?.models ?? [];
  const [resolvedRole, setResolvedRole] = useState<{ sessionId: string; profile: AgentProfile | null } | null>(null);
  const resolveProfile = useCallback((profile: AgentProfile | null) => {
    if (active) setResolvedRole({ sessionId: active.id, profile });
  }, [active?.id]);
  const profile = active && resolvedRole && resolvedRole.sessionId === active.id && resolvedRole.profile?.id === active.profileId ? resolvedRole.profile : null;
  // Every engine has the three levels (0.5.7: Gemini's 전체 접근 is the gateway answering agy's requests itself).
  const access = accessFor(pickerProvider, active?.access ?? profile?.access, prefs, state.providers[pickerProvider]?.configuredAccess);
  // "원문": the raw Markdown of this conversation instead of the reading view (per session shown).
  const [rawFor, setRawFor] = useState<string | null>(null);
  // The inline title being renamed (the session it belongs to, so another session never takes the draft).
  const [titleEdit, setTitleEdit] = useState<string | null>(null);
  const raw = Boolean(active && rawFor === active.id);
  // "다른 세션에": the receiving session, and documents pinned to the next request.
  const [handoffTo, setHandoffTo] = useState<Session | null>(null);
  // Documents pinned to the next request, each read (review) or changed (edit) by it.
  const [attached, setAttached] = useState<{ id: string; mode: DocRef["mode"] }[]>([]);
  const [create, setCreate] = useState<CreateTarget | null>(null);
  // "그림": on for the next request; the template and shape are remembered, the rest is per work.
  const [draw, setDraw] = useState<DrawState>(() => ({ on: false, choice: readDrawChoice(), via: null, engine: null }));
  useEffect(() => setDraw((current) => ({ ...current, on: false, via: null, engine: null })), [work.id]);
  const changeDraw = (next: DrawState) => {
    writeDrawChoice(next.choice);
    setDraw(next);
  };
  const [attachOpen, setAttachOpen] = useState(false);
  // Vault notes dropped on the input (from a note beside it): read-only references of the next request.
  const [notes, setNotes] = useState<{ path: string; title: string }[]>([]);
  useEffect(() => setNotes([]), [work.id]);
  const noteDrop = useNoteDrop((note) => {
    if (note.path.endsWith(".md")) setNotes((current) => (current.some((entry) => entry.path === note.path) ? current : [...current, note]));
  });
  const panes = usePaneActions();
  // Capture this composer's owner, including when another pane gains focus during an upload.
  const draftKey = `work:${work.id}:${active?.id ?? "none"}`;
  // A file manager's drop on the PC may carry only paths (WebKitGTK): the gateway reads those; never from the phone page.
  const pending = usePendingFiles(file => actions.upload(file, active?.workId ?? work.id), draftKey, api.isRemote ? null : (path) => api.attachLocalFile(path));
  // The whole conversation takes files dropped from the computer (the transcript too, not only the input).
  const canAttach = !readOnly && !(workspace?.archivedAt || workspace?.removedAt);
  const fileDrop = useFileDrop({ onFiles: canAttach ? pending.add : null, onPaths: canAttach && !api.isRemote ? pending.addPaths : null, enabled: canAttach });
  // 첨부's first part: the folder this conversation's engine works in.
  const transcriptItems = active ? state.transcripts[active.id]?.items : undefined;
  const folder = workspace ? {
    name: workspaceName(workspace, work),
    path: workspace.cwd,
    started: Boolean(active && (active.nativeSessionId || active.status !== "idle" || transcriptItems?.some((item) => item.kind === "user"))),
    change: active && actions.changeSessionFolder && !active.documentAgent && !active.pageAgent ? () => void actions.changeSessionFolder!(active) : undefined,
  } : undefined;
  // Text typed before the conversation turned read-only is kept under its own key and comes back with the input.
  const keptDraft = Boolean(readOnly && active && readDraft(`work:${work.id}:${active.id}`).trim());
  // "/" in the input: the active session's commands and skills, asked for when first typed.
  const [commandList, setCommandList] = useState<{ sessionId: string; items: EngineCommand[] } | null>(null);
  const slash = active
    ? {
        items: commandList?.sessionId === active.id ? commandList.items : null,
        onOpen: () => void actions.commands(active).then((items) => setCommandList({ sessionId: active.id, items })),
      }
    : undefined;
  // "계획 먼저": on until a plan is accepted (or turned off), for this work.
  const [planFirst, setPlanFirst] = useState(false);
  // Tab sleep: what is set for the next request lives in this view only (the typed text and the uploaded files are kept
  // elsewhere), and a file still on its way up is this view's work: the tab stays awake while any of it is there.
  useKeepAwake(attached.length > 0 || notes.length > 0 || handoffTo !== null || create !== null || draw.on || planFirst || pending.files.some((file) => !file.attachment && !file.error));
  // "알릴 변경": lines of what changed the user chose not to send with the next request.
  const [omitChanges, setOmitChanges] = useState<string[]>([]);
  useEffect(() => setOmitChanges([]), [active?.id]);
  // What can change what the next request is told: the work's documents and its project note.
  const changePulse = `${state.pkm[`project:${work.id}`] ?? 0}#${Object.values(state.artifacts)
    .filter((artifact) => artifact.workId === work.id)
    .map((artifact) => artifact.revision)
    .join(",")}#${Object.values(state.proposals)
    .filter((proposal) => proposal.sessionId === active?.id)
    .map((proposal) => proposal.status)
    .join(",")}`;
  const [planWork, setPlanWork] = useState(work.id);
  if (planWork !== work.id) {
    setPlanWork(work.id);
    setPlanFirst(false);
  }
  const filePicker = useRef<HTMLInputElement>(null);
  const artifacts = Object.values(state.artifacts)
    .filter((artifact) => artifact.workId === work.id)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  // "@" offers the open documents first, then the rest of this work.
  const open = openDocIds ?? [];
  const mentionItems: MentionItem[] = [
    ...open.map((id) => state.artifacts[id]).filter((artifact) => artifact && artifact.workId === work.id),
    ...artifacts.filter((artifact) => !open.includes(artifact.id)),
  ].map((artifact) => ({ id: artifact.id, name: artifact.name, format: artifact.format, group: open.includes(artifact.id) ? "open" : "work", hint: references.hint(artifact) }));

  // What this conversation's documents' and pages' AIs are doing: read here, opened beside their document or page.
  const children = active && !readOnly ? childWork(state, active, pages) : [];
  // A card in this conversation opens its document beside it, in this conversation's tab.
  const docs = useDocs();
  const docsHere = useMemo(() => ({ state: docs.state, actions: { ...docs.actions, openArtifact: actions.openBeside } }), [docs.state, docs.actions, actions.openBeside]);

  const inherited = modelInheritance(profile, active ? active.modelDefault : state.providers[pickerProvider]?.modelDefault);
  const noteMenu = useNoteMenu({ api, state, work, session: active, actions, cwd, pickFile, onToast, onRename: () => active && setTitleEdit(active.id), docModes });
  // The state in the one vocabulary (glyph + word); the live line ("응답 작성 중") is its tooltip.
  const headState = active ? <span className="note-prop note-prop-status" title={statusText(active)}><StateWord state={rowState(active, { onScreen: true })} /></span> : null;
  // The project's conversations: one quiet key in the head (the former in-view tab row).
  const conversations = sessions.length > 1 ? (
    <ConversationsMenu work={work} sessions={sessions} active={active} onSelect={(session) => actions.selectSession(work, session)}
      onBeside={panes ? (session) => panes.openBeside({ kind: "session", id: session.id }) : undefined} onLook={openMenu} />
  ) : null;
  const noteHead = (
    <ConversationHead state={state} work={work} session={active} actions={actions} cwd={cwd} inherited={inherited}
      raw={raw} onRaw={(next) => setRawFor(next && active ? active.id : null)} menuButton={noteMenu.trigger("head")}
      renaming={Boolean(active && titleEdit === active.id)} onRenaming={(on) => setTitleEdit(on && active ? active.id : null)} readOnly={Boolean(readOnly)}
      conversations={conversations} stateWord={headState} />
  );
  // 0.5.8 52b: a talk (커피챗) of an expert carries a slim header under its title: topic, evidence, 줄거리, 내 말 남기기, 해 보자.
  const talkHead = active?.expert?.talkId && !readOnly ? (
    <TalkHeader api={api} state={state} session={active} onOpenSession={(session) => actions.selectSession(state.works[session.workId] ?? work, session)}
      onOpenPath={(path) => api.openFile(work.id, path).then((artifact) => artifact.id)} onOpenArtifact={(artifactId) => actions.openBeside(artifactId)} />
  ) : null;
  // 0.5.8 54b: an ask (이 일에 대해 묻기) carries its header: what it is about, that it reads only, the answers read by rule.
  const askHead = active?.ask && !readOnly ? (
    <AskHeader api={api} state={state} session={active} onOpenPath={(path) => api.openFile(work.id, path).then((artifact) => artifact.id)} onOpenArtifact={(artifactId) => actions.openBeside(artifactId)} />
  ) : null;
  const head = talkHead || askHead ? <>{noteHead}{talkHead}{askHead}</> : noteHead;
  // While the head is out of view, the pinned band carries its essentials at its right end.
  const band = active ? { title: sessionLabel(active), tail: <>{headState}<WorktreeProp session={active} actions={actions} />{noteMenu.trigger("band")}</> } : undefined;
  // The raw note is fetched again when an item completes, and at the end of the turn.
  const items = transcript?.items ?? [];
  const settled = items.filter((item) => !(item.kind === "assistant" && item.streaming) && !(item.kind === "tool" && item.status === "running")).length;

  // "프로젝트 문서 붙이기": the work's documents for the next request (in 도구; 첨부 takes files).
  const docAttachKey = (
            <div className="anchor">
              <button type="button" className="plain-select doc-attach" onClick={() => setAttachOpen(!attachOpen)} title="프로젝트 문서 붙이기" aria-label="프로젝트 문서 붙이기" aria-expanded={attachOpen} aria-haspopup="menu">
                <Icon name="file" size={14} /> 문서 붙이기
              </button>
              <input
                ref={filePicker}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  if (event.target.files?.length) pending.add(Array.from(event.target.files));
                  event.target.value = "";
                }}
              />
              <Popover open={attachOpen} onClose={() => setAttachOpen(false)} placement="above" align="right">
                <MenuItem
                  onSelect={() => {
                    setAttachOpen(false);
                    filePicker.current?.click();
                  }}
                  hint="붙여넣기·끌어 놓기도 됨"
                >
                  파일·그림 고르기…
                </MenuItem>
                <div className="menu-label">요청에 붙일 문서: 보내기 전에 저장합니다</div>
                {artifacts.map((artifact) => (
                  <MenuItem
                    key={artifact.id}
                    active={attached.some((entry) => entry.id === artifact.id)}
                    hint={references.hint(artifact)}
                    onSelect={() => {
                      setAttached(
                        attached.some((entry) => entry.id === artifact.id)
                          ? attached.filter((entry) => entry.id !== artifact.id)
                          : [...attached, { id: artifact.id, mode: "review" }],
                      );
                      setAttachOpen(false);
                      references.forget(artifact.id);
                    }}
                  >
                    {artifact.name}
                  </MenuItem>
                ))}
                {!artifacts.length ? <div className="menu-label">이 작업에 문서가 아직 없습니다.</div> : null}
              </Popover>
            </div>
  );

  return (
    <main className="work-view" data-file-drop={fileDrop.over ? "" : undefined} {...fileDrop.props} onContextMenu={(event) => openMenu(event, active?.provider ?? engine)}>
      {fileDrop.over ? <div className="work-drop" aria-hidden><span>여기에 놓으면 첨부합니다</span></div> : null}
      {tabs}
      {noteMenu.layers}
      {/* Not read-only: the project (or its folder) is archived, or the record was imported. The same line, above the conversation. */}
      {!readOnly && (work.archivedAt || archivedFolder) ? (
        <div className="column note-banner-row">
          <NoteBanner action={{ label: "되돌리기", run: () => actions.restore(work.archivedAt ? { kind: "work", id: work.id } : { kind: "folder", id: archivedFolder!.id }) }}>
            {work.archivedAt ? "보관한 프로젝트입니다." : `보관한 폴더(${archivedFolder!.name}) 안의 프로젝트입니다.`} 사이드바와 목록에는 보이지 않습니다.
          </NoteBanner>
        </div>
      ) : null}
      {!readOnly && active?.importedHistory ? (
        <div className="column note-banner-row">
          <NoteBanner tail={<span className="muted" title={active.importedHistory.nativeSessionId}>{PROVIDER_LABEL[active.importedHistory.provider]}</span>}>
            {active.importedHistory.kind === "archive" ? "가져온 과거 기록 · 새 요청을 보내면 이어서 작업합니다." : "가져온 기록에서 이어 쓰는 대화"}
          </NoteBanner>
        </div>
      ) : null}

      {active && raw ? (
        <RawNote api={api} sessionId={active.id} head={head} pulse={`${items.length}:${settled}:${working}`} running={working} />
      ) : active ? (
        <DocContext.Provider value={docsHere}>
        <Transcript
          head={head}
          band={band}
          foot={active.teamMember ? <MemberCards api={api} state={state} session={active} onOpenDocument={actions.openArtifact} /> : undefined}
          sessionId={active.id}
          items={transcript?.items ?? []}
          provider={active.provider}
          running={working}
          loading={!transcript}
          onAnswer={(itemId, decision, response) => {
            // Going ahead with a plan ends "계획 먼저" for the requests after it.
            const answered = transcript?.items.find((item) => item.id === itemId);
            if (decision === "accept" && answered?.kind === "approval" && answered.plan) setPlanFirst(false);
            actions.answer(active, itemId, decision, response);
          }}
          teamAccess={pendingTeamAccess}
          onTrust={canUseEngineFull ? () => actions.setAccess(active, active.provider, "full") : undefined}
          // agy's ACP has no fork (0.5.6): no "이 요청 전으로" in a Gemini conversation.
          onFork={busy || readOnly || active.provider === "gemini" ? undefined : (itemId) => actions.fork(active, itemId)}
          readOnly={Boolean(readOnly)}
          focusItem={focusItem ?? null}
          onFocusDone={onFocusDone}
          position={modes?.uiState?.chatScroll}
          onPosition={(chatScroll) => modes?.onUiState?.({ chatScroll })}
        />
        </DocContext.Provider>
      ) : (
        <div className="transcript">
          <div className="column transcript-inner">
            {head}
            <div className="empty-hint">아래에서 엔진을 고르고 이 작업의 첫 요청을 보내세요.</div>
          </div>
        </div>
      )}

      <div className={`column composer-area${noteDrop.over ? " note-over" : ""}`} {...noteDrop.props}>
        {active ? <LinkBar session={active} /> : null}
        <ChildWork lines={children} onOpen={(child) => actions.selectSession(work, child)} />
        {active ? <QueuedList session={active} busy={busy} actions={actions.queued} readOnly={Boolean(readOnly)} /> : null}
        {active && !handoffTo && !readOnly ? <ChangeChip session={active} omit={omitChanges} onOmit={setOmitChanges} pulse={changePulse} /> : null}
        {readOnly ? <NoteBanner action={readOnly.action}>{readOnly.text}{keptDraft ? ` 쓰던 요청은 그대로 두었습니다. ${retired ? "문서를 되돌리면" : "되돌리면"} 입력창에 다시 나옵니다.` : null}</NoteBanner> : <Composer
          provider={handoffTo?.provider ?? pickerProvider}
          disabled={Boolean(workspace?.archivedAt || workspace?.removedAt)}
          mentions={
            // A drawing goes without documents, so "@" is off while drawing is on.
            draw.on
              ? undefined
              : {
                  items: mentionItems,
                  onPick: (item) => setAttached((current) => (current.some((entry) => entry.id === item.id) ? current : [...current, { id: item.id, mode: "review" }])),
                }
          }
          draftKey={draftKey}
          voiceScope={(handoffTo ?? active) ? { workId: (handoffTo ?? active)!.workId, sessionId: (handoffTo ?? active)!.id } : undefined}
          voiceReply={state.transcripts[(handoffTo ?? active)?.id ?? ""]?.items.filter(item => item.kind === "assistant" && !item.streaming).map(item => item.kind === "assistant" ? item.text : "").at(-1)}
          placeholder={draw.on ? "그릴 그림을 설명하세요" : planFirst ? "계획부터 세울 요청 (계획을 보고 진행할지 고릅니다)" : active?.expert && work.expertHome ? `「${work.title}」 전문가에게 이어서 말하기` : "이 작업에 이어서 요청하기"}
          busy={busy}
          waiting={working}
          // 0.6.4 K2: one rule for every engine (cut-in.ts); the gateway says what became of the press.
          enterWhileBusy={enterWhileBusyOf(prefs)}
          steerable={!handoffTo && canCutIn(active, { plan: planFirst, edits: Boolean(create) || attached.some((entry) => entry.mode === "edit") })}
          autoFocus={!modes?.paned}
          left={
            <>
              {memberTeamId ? (memberTeam
                ? <TeamAccessButton api={api} team={memberTeam} compact onChange={reloadTeam} />
                : <button type="button" className="plain-select access-select" onClick={() => actions.openProject(work)}>팀 권한 보기</button>)
                : <AccessPicker provider={pickerProvider} value={access} allowFull={canUseEngineFull} onChange={(mode) => actions.setAccess(active, pickerProvider, mode)} />}
              {active ? <ContextGauge context={active.context} canCompact={!busy && Boolean(active.nativeSessionId)} onCompact={active.provider === "gemini" ? undefined : () => actions.compact(active)} /> : null}
            </>
          }
          tools={
            <>
              {active ? <AgentProfilePicker key={active.id} api={api} session={active} models={{ claude: state.providers.claude?.models, codex: state.providers.codex?.models, ...(state.providers.gemini?.installed ? { gemini: state.providers.gemini.models } : {}) }} onRefreshModels={provider => api.refreshProviders(provider, true)} onResolved={resolveProfile} onNotice={onToast} /> : null}
              {!handoffTo ? <PlanToggle on={planFirst} onChange={setPlanFirst} /> : null}
              <DrawPill state={state} work={work} session={active} provider={pickerProvider} value={draw} onChange={changeDraw} />
              <BrowserPill
                session={active}
                status={state.browser}
                access={access}
                actions={actions.browser}
                draft={browserDraft}
                onDraft={setBrowserDraft}
                ownerLabel={state.browser?.window.kind === "agent" ? (state.sessions[state.browser.window.sessionId]?.purpose ?? null) : null}
              />
              <VaultGuardPill provider={pickerProvider} access={access} workId={work.id} />
              {docAttachKey}
              <CreateTargetButton
                tools={state.tools}
                api={api}
                scope={{ sessionId: active?.id, workId: work.id, workspaceId: workspace?.id }}
                onTemplate={(target) => { setCreate(target); setAttached((current) => current.map((entry) => ({ ...entry, mode: "review" }))); }}
                onPick={(format) => {
                  const first = attached[0] ? state.artifacts[attached[0].id] : undefined;
                  setCreate({ format, name: first ? stemOf(first.name) : "새 문서" });
                  setAttached((current) => current.map((entry) => ({ ...entry, mode: "review" })));
                }}
              />
            </>
          }
          onFiles={pending.add}
          dropZone={false}
          folder={folder}
          onDesktopPicture={actions.clipboardPicture}
          attachments={pending.count}
          slash={handoffTo ? undefined : slash}
          header={
            handoffTo || attached.length || create || pending.files.length || draw.on || notes.length ? (
              <div className="doc-chips">
                {draw.on ? <DrawChip state={state} provider={pickerProvider} value={draw} onClear={() => setDraw({ ...draw, on: false })} /> : null}
                <NoteChips notes={notes} onRemove={(path) => setNotes((current) => current.filter((note) => note.path !== path))} />
                <PendingFiles files={pending.files} onRetry={pending.retry} onRemove={(key) => pending.remove([key])} />
                {handoffTo ? (
                  <span className="target-chip">
                    <EngineMark provider={handoffTo.provider} size={13} /> @{handoffTo.purpose}
                    <button type="button" onClick={() => setHandoffTo(null)} aria-label="받는 대화 지우기">
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                ) : null}
                {attached.map((entry) => {
                  const artifact = state.artifacts[entry.id];
                  const editable = artifact && artifact.format !== "pdf" && artifact.format !== "hwp" && artifact.format !== "xmind" && artifact.format !== "epub" && !handoffTo && !create;
                  return artifact ? (
                    <span key={entry.id} className={`ref-chip${entry.mode === "edit" ? " editing" : ""}`}>
                      <Icon name="file" size={12} /> {artifact.name}: {references.pins[entry.id] ? `${references.pins[entry.id].revision}판 고정 (저장 안 한 고침은 빠짐)` : `${references.hint(artifact)}, 보낼 때 저장`}
                      <button type="button" className="ref-role" onClick={() => void references.toggleSnapshot(entry.id)}>{references.pins[entry.id] ? "최신으로" : "저장된 판만"}</button>
                      {editable ? (
                        <button
                          type="button"
                          className="ref-role"
                          title="읽기: 자료로만 씀 · 고치기: AI가 이 문서의 수정안을 만듦"
                          onClick={() => setAttached(attached.map((item) => (item.id === entry.id ? { ...item, mode: item.mode === "edit" ? "review" : "edit" } : item)))}
                        >
                          {entry.mode === "edit" ? "고치기" : "읽기"}
                        </button>
                      ) : null}
                      <button type="button" onClick={() => { setAttached(attached.filter((item) => item.id !== entry.id)); references.forget(entry.id); }} aria-label="문서 빼기">
                        <Icon name="x" size={11} />
                      </button>
                    </span>
                  ) : null;
                })}
                {create ? <CreateChip target={create} onChange={setCreate} onClear={() => setCreate(null)} /> : null}
                {handoffTo ? <span className="muted">회신: 이 작업</span> : null}
              </div>
            ) : null
          }
          onSend={async (text, mode) => {
            if (draw.on) {
              // A drawing goes by itself (attached documents wait for the next request).
              const source: Session | null = active ?? (await actions.newSession(work, engine, draftChoice, { browser: browserDraft }));
              if (!source) return false;
              const drawn = await actions.draw(source, text, draw);
              if (drawn) setDraw({ ...draw, on: false });
              return drawn;
            }
            // Attached documents travel as the revision they have now; handoffs are read-only.
            // A new document is made from the attached ones, so they are only read.
            const refs = await references.resolve(attached
              .map((entry) => ({ entry, artifact: state.artifacts[entry.id] }))
              .filter((pair): pair is { entry: (typeof attached)[number]; artifact: NonNullable<typeof pair.artifact> } => Boolean(pair.artifact))
              .map(({ entry, artifact }) => ({
                artifactId: artifact.id,
                mode: entry.mode === "edit" && !handoffTo && !create ? ("edit" as const) : ("review" as const),
                selection: null,
              })));
            if (!refs) return false;
            // "/compact" is the conversation's own "지금 압축", for either engine.
            if (active && !handoffTo && /^\/compact\s*$/.test(text)) {
              actions.compact(active);
              return true;
            }
            const { carried, done } = await pending.take();
            if (!text && !carried.length) return false;
            const source: Session | null = active ?? (await actions.newSession(work, engine, draftChoice, { browser: browserDraft }));
            if (!source) return false;
            const sent = handoffTo
              ? await actions.handoff(source, handoffTo, text, refs, carried)
              : await actions.send(source, text, refs, create, mode ?? "auto", carried, planFirst, omitChanges, notes.map((note) => note.path));
            if (sent) {
              // Notes do not go to another session ("다른 세션에"); they wait for this one's next request.
              if (!handoffTo) setNotes([]);
              setOmitChanges([]);
              setHandoffTo(null);
              setAttached([]);
              references.clear();
              setCreate(null);
              done();
            }
            return sent;
          }}
          onStop={active ? () => actions.interrupt(active) : undefined}
          toolsOn={[...(planFirst && !handoffTo ? ["계획 먼저"] : []), ...(access === "full" ? ["전체 접근"] : [])]}
          engine={active ? (
            <TargetPicker
              engines={engineChoices(state.providers)}
              sessions={sessions}
              active={active}
              hostLabel={state.hostLabel}
              onSelect={(session) => actions.selectSession(work, session)}
              onNew={(provider, worktree) => void actions.newSession(work, provider, undefined, { workspaceId: workspace?.id, ...(worktree ? { worktree: true } : {}) })}
              onHandoff={() => void actions.pickSession(work, active).then((picked) => picked && picked.id !== active.id && setHandoffTo(picked))}
            />
          ) : (
            // A new conversation: the engine it starts with is chosen in the row, as on home.
            <EngineTabs
              value={engine}
              engines={engineChoices(state.providers)}
              onChange={(next) => {
                setEngine(next);
                setDraftChoice({ model: null, effort: null });
              }}
            />
          )}
          target={
            <>
            <ModelPicker
              models={models}
              status={state.providers[pickerProvider]} onSaveDefault={api.isRemote ? undefined : choice => api.setModelDefault(pickerProvider, choice)} onRefresh={live => api.refreshProviders(pickerProvider, live)}
              value={active ? { model: active.model, effort: active.effort } : draftChoice}
              inherited={inherited}
              onChange={(choice) => (active ? actions.setModel(active, choice) : setDraftChoice(choice))}
            />
            </>
          }
        />}
        <div className="footer-line">
          {noteDrop.over && !readOnly ? (
            "놓으면 이 요청에 노트가 읽기 전용으로 붙습니다."
          ) : otherActive && !sidebarOpen ? (
            <>
              다른 작업 {otherActive}개 진행 중 ·{" "}
              <button type="button" className="link" onClick={actions.openSidebar}>
                사이드바에서 보기
              </button>
            </>
          ) : null}
        </div>
      </div>
    </main>
  );
}
