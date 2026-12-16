export * from "./desktop.ts";
export * from "./resources.ts";
export * from "./voice.ts";
export * from "./extensions.ts";
// Shared contract between the host gateway and the UI.
// Provider-specific protocols stay inside the host adapters; the UI only sees these shapes.
import type { AgentBrowserStatus } from "./browse.ts";

import type { ImageItem, RequestDraw } from "./imagegen.ts";
import type { LinkHop, SessionLink } from "./links.ts";
import type { ProposalCloser, TurnBreak, TurnCause } from "./recovery.ts";
import type { Schedule } from "./schedules.ts";
import type { SessionWorktree } from "./worktrees.ts";
import type { Workspace } from "./workspaces.ts";
export * from "./workspaces.ts";
export * from "./shelf.ts";
export * from "./layouts.ts";
export * from "./terminals.ts";
export * from "./preparation.ts";
export * from "./source-control.ts";
export * from "./scm-review.ts";
export * from "./document-registry.ts";
export * from "./office-new.ts";
export * from "./doory-credit.ts";
export * from "./tasks.ts";
export * from "./host-session.ts";
export * from "./korean.ts";
export * from "./plain-excerpt.ts";
export * from "./browser.ts";
export * from "./channels.ts";
export * from "./credentials.ts";
export * from "./actors.ts";
export * from "./bots.ts";
export * from "./cards.ts";
export * from "./mobile.ts";
export * from "./outward.ts";
export * from "./plan-shape.ts";
export * from "./talk.ts";
export * from "./table.ts";
export * from "./ledger.ts";
export * from "./result.ts";
export * from "./hands.ts";
export * from "./ask.ts";
export * from "./sheets.ts";
export * from "./phone.ts";
export * from "./handon.ts";

export const PROTOCOL_VERSION = 1;

export type Provider = "claude" | "codex" | "gemini";

export const PROVIDER_LABEL: Record<Provider, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
};

export type Folder = {
  id: string;
  parentId: string | null;
  name: string;
  /** Order among siblings (smaller first); fractional keys let a move land between two rows. */
  sort: number;
  /** Hidden with everything inside it, restored from the archive. */
  archivedAt: number | null;
  /** The colour the person gave it in the navigator (`#rrggbb`); absent or null: none. */
  color?: string | null;
  /** One of the app's icon names the person gave it in the navigator; absent or null: the folder icon. */
  icon?: string | null;
};

/** "auto": follows what the requests keep coming back to (local, no model call). "user": named by hand. */
export type TitleSource = "auto" | "user";

export type Work = {
  id: string;
  /** Absent only in records from older gateways. Project identity is unchanged. */
  defaultWorkspaceId?: string;
  title: string;
  titleSource: TitleSource;
  folderId: string | null;
  /** Working directory handed to both engines. */
  cwd: string;
  /** True when the app created `cwd` because the user started without a folder. */
  cwdManaged: boolean;
  /** The session last looked at (any window or device); selecting one does not change `updatedAt`. */
  activeSessionId: string | null;
  /** Shown under "고정" at the top of the sidebar. */
  pinned: boolean;
  /** Order among the works of its folder (smaller first). */
  sort: number;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** Tags a rule (pkm) or the user gave the work; matched by `#tag` in saved views. */
  tags?: string[];
  /**
   * This record is a messenger's own place ("텔레그램 대화", "Slack 대화"), not a project of the person's:
   * the conversations the channel makes for that messenger's chats live here unless the person chose a
   * project in the chat. Made by the channel on first use. `registered`: that messenger's bot is
   * registered now — the place then keeps its name and cannot be moved, archived or deleted.
   */
  messengerHome?: { kind: import("./channels.ts").ChannelKind; registered: boolean };
  /**
   * This record is an expert's own place (0.5.7), not a project of the person's: its desk conversation, its
   * standing missions' runs and its role note live here. Made with the expert; it cannot be moved, archived or
   * deleted — the expert is retired instead.
   */
  expertHome?: { expertId: string };
  /** (0.5.7 C4) The managed place where 「전문가 만들기」 conversations live (not one of the person's projects). */
  creatorHome?: { kind: "expert" };
};

export type SessionStatus =
  | "idle"
  | "starting"
  | "running"
  | "awaitingApproval"
  | "interrupting"
  | "error";

export type Session = {
  id: string;
  workId: string;
  /** Independent document conversation, linked to its main conversation without sharing its run. */
  documentAgent?: { artifactId: string; parentSessionId: string | null; legacySessionId?: string };
  /** One real browser page and an independent run, attached to a main conversation. */
  pageAgent?: { pageId: string; parentSessionId: string | null };
  /** A project team member's conversation (0.5.7): made by provisioning, driven by the team's workflow run. */
  teamMember?: { teamId: string; memberId: string };
  /** An expert's conversation (0.5.7): its desk, a mission's run, or the creator's interview. */
  expert?: { expertId: string; missionId?: string; /** (0.5.8 52a) A talk (커피챗) at the expert's place: bots/talk-service.ts. */ talkId?: string; /** (0.5.8 54a) A seat of a 원탁 (bots/table-service.ts): sealed from workbench-peers. */ tableId?: string };
  /** The bot creator's interview (0.5.7 B1): the conversation that writes this proposal's plan (「팀 꾸리기」 / 「다음에도 맡기기」). */
  creator?: { proposalId: string };
  /** 0.5.8 54b: an ask (이 일에 대해 묻기): a read-only conversation about one run, case or expert (bots/ask-service.ts). */
  ask?: { askId: string };
  /** Fixed when the session is created; switching tabs never changes its cwd. */
  workspaceId?: string;
  provider: Provider;
  /** Execution host label shown in the status line, e.g. "노트북". */
  hostId: string;
  /** Provider-native id: Codex thread id or Claude session id. Null until the engine reports it. */
  nativeSessionId: string | null;
  /** Reading an imported transcript does not resume its old instructions. */
  importedHistory?: {
    kind: "archive" | "live";
    provider: Provider;
    nativeSessionId: string;
    sourceUpdatedAt: number;
    importedAt: number;
    continuedAt: number | null;
  };
  /** Purpose label shown on the tab, e.g. "강의 작성". */
  purpose: string;
  purposeSource: TitleSource;
  /** Null means the engine default. Applies from the next turn. */
  model: string | null;
  /** Per-host default captured when this conversation was created. */
  modelDefault?: ModelDefault | null;
  /** Optional reusable role. Session model/effort/access choices override it. */
  profileId?: string | null;
  /** Reasoning effort id as the engine names it (e.g. "medium", "xhigh"); null = engine default. */
  effort: string | null;
  /** Model the engine reported for the latest turn (what actually answered). */
  engineModel: string | null;
  /** Effort the engine reported for the latest turn, when it reports one (Codex). */
  engineEffort: string | null;
  /** Start of the latest finished reply, plain text, for overviews. */
  preview: string | null;
  previewAt: number | null;
  status: SessionStatus;
  /** Short human-readable activity, e.g. "명령 실행 중". */
  activity: string | null;
  lastError: string | null;
  pinned: boolean;
  /** Order among the sessions of its work (smaller first). */
  sort: number;
  archivedAt: number | null;
  /** When the user last looked at its replies; a reply after this is "새 답". */
  seenAt: number | null;
  /** No OS notifications for this session ("알림 끄기"). */
  muted?: boolean;
  /** "격리 사본": works in a git worktree of the work's repository (null: in the work folder). */
  worktree?: SessionWorktree | null;
  /** Marked "읽지 않음" by hand. */
  unread: boolean;
  /** Requests waiting to be sent when the current turn ends ("끝나면 보내기"), oldest first. */
  queued: QueuedMessage[];
  /** How freely the engine acts here; null follows the default (see `accessFor`). */
  access: AccessMode | null;
  /** How full the conversation's context window is, as the engine last reported it. */
  context: ContextUsage | null;
  /**
   * The session may use the agent browser ("브라우저" under the input). On when absent (0.6.2: every conversation);
   * false only when the person switched it off for this conversation. Read it with `browserOn`.
   */
  browser?: boolean;
  createdAt: number;
  updatedAt: number;
};

/**
 * How freely an engine acts in a session (the picker under the input):
 * ask — before running commands or changing files;
 * auto — on its own inside the work folder (Codex: sandbox) or for file edits (Claude), asking for the rest;
 * full — never asks, no sandbox (the whole computer and the network).
 */
export type AccessMode = "ask" | "auto" | "full";

export const ACCESS_MODES: AccessMode[] = ["ask", "auto", "full"];

export const ACCESS_LABEL: Record<AccessMode, string> = { ask: "묻기", auto: "자동", full: "전체 접근" };

export const isAccessMode = (value: unknown): value is AccessMode => value === "ask" || value === "auto" || value === "full";

/**
 * The access a conversation starts with when nobody chose one (0.6.4, the owner 2026-12-16: every engine alike,
 * without asking). Before 0.6.4 it was "auto", which asked before each command.
 */
export const DEFAULT_ACCESS: AccessMode = "full";

/**
 * The access a session runs with: its own choice, else the one last picked for that engine (kept
 * in the UI prefs as `access`), else what the engine's own settings say, else `DEFAULT_ACCESS`.
 */
export function accessFor(provider: Provider, chosen: AccessMode | null | undefined, prefs: UiPrefs | null | undefined, configured: AccessMode | null | undefined): AccessMode {
  if (chosen) return chosen;
  const remembered = (prefs?.access as Partial<Record<Provider, unknown>> | undefined)?.[provider];
  return isAccessMode(remembered) ? remembered : (configured ?? DEFAULT_ACCESS);
}

/** Context window use: tokens the conversation takes now, the window, and where it compacts itself. */
export type ContextUsage = { used: number; window: number | null; compactAt: number | null; at: number };

/**
 * A request written while the engine was working, sent as the next turn when this one ends.
 * `held`: kept after a stop, a failure, a restart or a steer the stop dropped — sent only by hand.
 */
export type QueuedMessage = { id: string; text: string; refs: DocRef[]; create: CreateTarget | null; at: number; held?: boolean; attachments?: Attachment[]; plan?: boolean; notes?: string[]; runSettings?: import("./agent-profiles.ts").RunSettings; /** Sent from a paired messenger chat: kept while it waits (see `RequestOrigin`). */ origin?: import("./channels.ts").RequestOrigin;
  /** Accepted from a schedule, the automation API or a hub event (not a person): checked again before it is sent (0.5.6). */
  automated?: boolean;
  /** Who sent it and how deep in a chain of hand-overs (0.5.7; written by the gateway only). */
  actor?: import("./actors.ts").RequestActor;
  chain?: import("./actors.ts").ActorChain;
  /** The name the sender is shown with, fixed when the request was admitted (0.5.7 unit A; as on the user item). */
  actorName?: string;
  /**
   * Waits for a free slot of the resource manager (0.5.3), not for this conversation's own turn: starts by
   * itself when its turn in the line comes, also after a restart (not held like the others).
   */
  slot?: boolean;
  /**
   * Typed by the person (this PC's composer, an edit at this PC, or the paired chat): their draft,
   * shown and edited exactly as typed (ruling R6). Absent: written by anything else (a workflow, a
   * remote Hub, a review batch, an AI draft) or by a build before this mark: shown with stored values hidden.
   */
  draft?: boolean;
  /**
   * 0.6.4 K1: it wanted to cut in and could not (why). Never kept back by a stop: it goes by itself when its cause
   * ends — the card is answered, the stop completes, the turn ends.
   */
  after?: SteerRefusal };

/**
 * A file pasted or dropped into the input (a picture, a PDF, any file), kept by the gateway by its
 * content and handed to the engine with the request. `id` is `<sha256><ext>`.
 */
export type Attachment = { id: string; name: string; mime: string; size: number; reference?: import("./artifacts.ts").ArtifactRef };

/** A reply the user has not looked at yet (or a session marked unread). */
export const isUnseen = (session: Session) => session.unread || Boolean(session.previewAt && session.previewAt > (session.seenAt ?? 0));

export type ToolKind = "command" | "fileChange" | "search" | "web" | "mcp" | "agent" | "other";

export type ItemStatus = "running" | "completed" | "failed" | "declined" | "unknown";

export type PlanStep = { text: string; status: "pending" | "inProgress" | "completed" };

export type ApprovalDecision = "accept" | "decline";

/** Documents the app tracks with exact revisions (PRD 3.3). */
export type DocFormat = "markdown" | "html" | "pdf" | "hwpx" | "hwp" | "text" | "design" | "docx" | "pptx" | "xlsx" | "xmind" | "epub" | "doc" | "ppt" | "ods";

/**
 * Old Word (.doc), old PowerPoint (.ppt) and ODS spreadsheets: listed, never edited. "변환해서 열기" makes a
 * NEW .docx / .pptx / .xlsx beside the file (the original stays as it is) and opens that (office-convert.ts).
 */
export const LEGACY_FORMATS = { doc: "docx", ppt: "pptx", ods: "xlsx" } as const;
export type LegacyFormat = keyof typeof LEGACY_FORMATS;
export const isLegacyFormat = (format: string): format is LegacyFormat => format in LEGACY_FORMATS;

/** Word, PowerPoint and Excel: previewed and edited through the IeumOffice command line tool. */
export const OFFICE_FORMATS = ["docx", "pptx", "xlsx"] as const;
export type OfficeFormat = (typeof OFFICE_FORMATS)[number];
export const isOfficeFormat = (format: DocFormat): format is OfficeFormat => (OFFICE_FORMATS as readonly string[]).includes(format);

/**
 * A document rename's journal (이름 바꾸기). `mode`: "link" (exclusive hard link, then the old name
 * removed), "same-entry" (the two names are one directory entry on this file system: letter case or
 * NFC/NFD only; a plain rename), "copy" (no hard links on this storage: an exclusive copy, checked,
 * then the old name removed). `size`/`sha256`/`fileId` (dev:ino) identify the person's file, so start-up
 * never takes another file at either name for it. `held`: the old name could not be removed (another
 * program holds the file) and the record stayed on it. Older journals have only `from`/`to`.
 */
export type RenameJournal = { from: string; to: string; mode?: "link" | "same-entry" | "copy"; size?: number; sha256?: string; fileId?: string; held?: boolean;
  /** When the rename finished (활동 › 기록); absent in older records. */
  at?: number };

export type Artifact = {
  id: string;
  workId: string;
  workspaceId?: string;
  /** Portable path relative to this workspace, never relative to another worktree. */
  relativePath?: string;
  /** Absolute path of the real file in the work folder. */
  path: string;
  name: string;
  format: DocFormat;
  /** Latest recorded revision (1-based). Each revision is an immutable copy kept by the gateway. */
  revision: number;
  sha256: string;
  size: number;
  /** Disk compared with the latest revision, as of the last check. */
  diskState: "same" | "changed" | "missing";
  /** Revision each session last received with a request: what that AI actually read. */
  readBy: Record<string, number>;
  /** The project's own note (project.ts): tracked like any document, left out of document lists. */
  role?: "project-note";
  /** (0.6.3 D) Shown in 문서 or in AI 작업 산출물 (absent: 문서, as every document before 0.6.3). The file never moves. */
  shelf?: import("./shelf.ts").DocShelf;
  /**
   * 이름 바꾸기 recorded before the file moves and cleared once the record follows it: a gateway that
   * stopped in between finishes or undoes it at start, so the record and the file always agree.
   */
  renaming?: RenameJournal;
  /** The last rename that finished: start-up finds the file under its other name if a power cut undid the move. */
  renamed?: RenameJournal;
  /**
   * Taken out of the project (보관함 lists it). "trash": its file was moved to the app's trash
   * (`trashPath`, inside the data folder) and comes back on restore; "unlisted": a file the app does
   * not manage, left where it was. Revisions are kept either way until deleted for good.
   */
  removed?: {
    at: number;
    kind: "trash" | "unlisted";
    systemTrash?: boolean;
    systemIdentity?: Pick<RenameJournal, "size" | "sha256" | "fileId">;
    trashPath?: string;
    /** Where the file was moved from (and goes back to). */
    source?: string;
    /** A move recorded but not finished yet; the gateway finishes or reports it at start. */
    pending?: "moving" | "restoring";
    /** Its AI conversations, archived with it and restored with it. */
    sessionIds?: string[];
    /** The project was deleted after the document: its name then (the file waits in the trash). */
    orphaned?: boolean;
    workTitle?: string;
  };
  createdAt: number;
  updatedAt: number;
};

/**
 * What can be done with a document now, as the gateway decides it (GET /api/artifacts/:id/removal).
 * "unlisted" (목록에서 빼기) only takes it off the list and never touches the file; "trash" (휴지통으로
 * 옮기기) moves the file to the app's trash and is offered only in the narrow case the gateway can
 * prove (a file of the app's own work area). While its AI works or a proposal is open, neither is
 * offered (`actions` is empty). Unsaved edits (`dirty`) are saved first; removal is refused while they remain.
 */
export type DocumentRemovalPlan = {
  actions: ("unlisted" | "trash" | "system-trash")[];
  /** Why the trash is not offered (or why nothing is). */
  reason?: string;
  running: { id: string; provider: Provider }[];
  proposals: number;
  dirty: boolean;
};

export type ArtifactRevision = {
  artifactId: string;
  revision: number;
  sha256: string;
  size: number;
  author: "user" | "engine" | "external";
  sessionId: string | null;
  baseRevision: number | null;
  note: string | null;
  /** The documents (and their revisions) this one was made from, for a document created by a request. */
  derivedFrom?: { artifactId: string; revision: number }[] | null;
  /**
   * Made by 불러오기 / 내보내기 (hangul-convert.ts) from the `derivedFrom` document: which converter, its
   * version and the preset or template — kept here, never as front matter in the document's body.
   */
  convertedFrom?: { converter: string; version: string; preset: string } | null;
  /** An engine's revision: the model and effort its engine reported, and the request it answered. */
  model?: string | null;
  effort?: string | null;
  requestId?: string | null;
  at: number;
};

/** Formats a request can ask a new document in ("새 문서로 만들기"). */
export type CreatableFormat = "markdown" | "hwpx" | "docx" | "pptx" | "xlsx" | "design" | "html";

export const CREATE_EXTENSION: Record<CreatableFormat, string> = {
  markdown: ".md",
  hwpx: ".hwpx",
  docx: ".docx",
  pptx: ".pptx",
  xlsx: ".xlsx",
  design: ".design.json",
  html: ".html",
};

export const CREATE_LABEL: Record<CreatableFormat, string> = {
  markdown: "마크다운",
  hwpx: "한글(HWPX)",
  docx: "워드",
  pptx: "PPT",
  xlsx: "엑셀",
  design: "디자인",
  html: "HTML",
};

/**
 * A new document a request asks for. The gateway reserves a free file name in the work folder,
 * the engine writes the document there, and it is tracked with the documents it came from.
 */
export type CreateTarget = { format: CreatableFormat; name: string; template?: import("./user-skills.ts").TemplateSelection };

/** What a request carries about a document: a pinned revision and, optionally, a selection. */
export type DocRef = {
  artifactId: string;
  revision: number;
  /** Full digest of the immutable revision confirmed before the request is submitted. */
  sha256?: string;
  /** User explicitly chose a saved revision, excluding unsaved editor changes. */
  savedSnapshot?: boolean;
  /** edit: the session may change it (through a working copy). review: read only. */
  mode: "edit" | "review";
  /**
   * Part of the document the request is about. Text formats use the character range; designs use the
   * page and object ids (`text` then describes the selected objects).
   */
  selection?: { from: number; to: number; text: string; label: string; pageId?: string; objectIds?: string[] } | null;
};

/** Missing revision follows the current saved file after its open editor confirms saving. */
export type DocRefInput = Omit<DocRef, "revision"> & { revision?: number };

/**
 * A change an engine made in a working copy of a pinned revision. Never written to the real file
 * until applied, and never applied automatically when the document moved on.
 */
export type Proposal = {
  id: string;
  artifactId: string;
  sessionId: string;
  requestId: string;
  baseRevision: number;
  workingPath: string;
  status: "running" | "pending" | "applied" | "discarded" | "empty";
  added: number;
  removed: number;
  appliedRevision: number | null;
  /** Why the working copy cannot be applied as it is (a design that is no longer valid JSON…). */
  problem?: string | null;
  /** Hangul: what the working copy no longer holds against its base revision ("표 1→0"), shown before applying. */
  removedStructure?: string[] | null;
  /** Made by a turn cut short ("중단된 턴의 일부 수정안"): what the working copy held when it ended. */
  interruptedBy?: TurnBreak | null;
  /** Who closed it (applied, discarded, or left empty); absent while open and in older records. */
  closedBy?: ProposalCloser | null;
  /** What the engine reported for the turn that made it (carried to the revision it becomes). */
  model?: string | null;
  effort?: string | null;
  createdAt: number;
  updatedAt: number;
};

/** A request sent from one session to another, answered back into the source conversation. */
export type Handoff = {
  /** The requestId; repeating it never sends twice. */
  id: string;
  sourceSessionId: string;
  targetSessionId: string;
  text: string;
  refs: DocRef[];
  status: "sent" | "answered" | "failed";
  reply: string | null;
  error: string | null;
  /** Files that went with the request (sent again with it). */
  attachments?: Attachment[];
  /** "다시 보내기": the handoff that sent this one again, and the one this one repeats. */
  resentAs?: string | null;
  /** The note was typed by the person (posted by the PC): shown as typed (R6); otherwise hidden. */
  draft?: boolean;
  resentFrom?: string | null;
  createdAt: number;
  answeredAt: number | null;
};

export type RefSummary = { artifactId: string; name: string; revision: number; mode: DocRef["mode"]; selection: string | null; sha256?: string; savedSnapshot?: boolean };

export type TranscriptItem = (
  | {
      kind: "user";
      id: string;
      text: string;
      runSettings?: import("./agent-profiles.ts").RunSettings;
      at: number;
      /** Sent with "계획 먼저": the engine plans and waits for the go-ahead. */
      plan?: boolean;
      /** Documents pinned to this request. */
      refs?: RefSummary[];
      /** Sent from another session ("다른 세션에"). */
      from?: { sessionId: string; label: string } | null;
      /** The new document this request asked for, at the path the gateway reserved. */
      create?: (CreateTarget & { path: string }) | null;
      /** Sent into a turn that was still running ("끼어들기"): the engine takes it at its next step. */
      steered?: boolean;
      /** Sent by a schedule ("예약 작업"), not typed just now. */
      scheduled?: boolean;
      /** Steered in, then the turn was stopped before the engine took it: it waits again above the input. */
      undelivered?: boolean;
      /** Files that went with the request (pictures are shown). */
      attachments?: Attachment[];
      /** A request for a picture ("그림"): the engine drew it with its image tool. */
      draw?: RequestDraw | null;
      /** Written by another Claude Code session (its own cross-session messages), not typed here. */
      peer?: { name: string | null; from: string | null } | null;
      /** Handed over by a linked-session relay ("세션 잇기"): the goal, or another session's reply. */
      link?: LinkHop | null;
      /** Vault notes given as read-only references (vault-relative paths). */
      notes?: { path: string; title: string }[];
      /** Sent from a paired messenger chat, not typed at this PC (the desktop marks it "휴대폰"). */
      origin?: import("./channels.ts").RequestOrigin;
      /** Who sent it (0.5.7): absent on requests of earlier builds and on those a person typed here. */
      actor?: import("./actors.ts").RequestActor;
      chain?: import("./actors.ts").ActorChain;
      /** The name the sender is shown with (an expert's, a team role's), fixed when the request was admitted. */
      actorName?: string;
      /** It waited in the resource manager's line for a free slot this long (ms) before it started (활동 › 기록). */
      waitedMs?: number;
    }
  | { kind: "assistant"; id: string; text: string; streaming: boolean; at: number; media?: import("./artifacts.ts").MessageMedia[] }
  | { kind: "reasoning"; id: string; text: string; at: number }
  | {
      kind: "tool";
      id: string;
      tool: ToolKind;
      title: string;
      detail: string | null;
      output: string | null;
      status: ItemStatus;
      at: number;
      /** Files this tool wrote (file changes). */
      paths?: string[];
      /** Files this step read, as absolute paths (Claude's Read, a Codex command that reads a file). */
      reads?: string[];
      /** Pictures the step produced or looked at (screenshots, images read), shown in the conversation. */
      images?: Attachment[];
      /** Provider-reported child observations; control capabilities are explicit in TaskSummary. */
      agent?: import("./tasks.ts").NativeAgentObservation;
      /**
       * A command's exit code as the engine reported it (Codex, 0.6.2); absent on earlier items and where the engine
       * gives none (Claude Code writes it as the output's last line, "Exit code N"). Shown on a failed command's row.
       */
      exitCode?: number;
    }
  | { kind: "plan"; id: string; steps: PlanStep[]; at: number }
  | {
      kind: "approval";
      id: string;
      title: string;
      /** Command, file list or tool input preview. */
      detail: string | null;
      reason: string | null;
      decision: ApprovalDecision | "expired" | null;
      at: number;
      /**
       * A plan waiting for the go-ahead ("계획 먼저"): accept runs it, decline keeps planning.
       * `detail` holds the plan when it is not the reply above (Claude's plan mode).
       */
      plan?: boolean;
      /** Original document questions survive a closed editor and retain their answer. */
      officeInteraction?: import("./office-execution.ts").OfficeStoredInteraction;
    }
  | { kind: "notice"; id: string; level: "info" | "error"; text: string; at: number;
      /** 0.5.7 B6: a project team step waits for this person's answer (`open`, one attention item) / was answered. */
      ask?: "open" | "answered";
      /**
       * 0.6.2 E2: the engine asked for an app window (workbench-desktop) before one was chosen for this conversation. `open`:
       * the card lets the person pick one here; `picked` once a window is connected; `closed` when it is no longer asked for.
       */
      desktopPick?: "open" | "picked" | "closed"
      /** 0.6.2 E1: a tool call failed because its server needs a sign-in — the card offers 다시 로그인. */
      signIn?: import("./connections.ts").SignInNeed }
  /** A document this turn created or changed, opened in the central area. */
  | { kind: "artifact"; id: string; artifactId: string; revision: number; change: "created" | "modified"; at: number }
  | { kind: "proposal"; id: string; proposalId: string; at: number }
  | { kind: "handoff"; id: string; handoffId: string; at: number }
  /** A picture drawn with GPT Image through Codex (imagegen.ts). */
  | ImageItem
  /** A linked-session exchange ended here (the card shows its rounds, reason and time). */
  | { kind: "link"; id: string; linkId: string; at: number }
  | {
      kind: "turnEnd";
      id: string;
      status: "completed" | "interrupted" | "failed";
      durationMs: number | null;
      at: number;
      /** Why a turn that did not complete ended: stopped, its engine died, the app restarted. */
      cause?: TurnCause | null;
      /** The model and effort the engine reported for the turn, and the request that started it. */
      model?: string | null;
      effort?: string | null;
      requestId?: string | null;
    }
) & { /** An original Office tool loop, owned by this same Workbench conversation. */
  office?: { turnId: string; artifactId: string; attachments?: import("./office-references.ts").OfficeStoredAttachment[]; skills?: import("./office-skills.ts").OfficeStoredSkill[]; skillReads?: import("./office-skills.ts").OfficeStoredSkill[]; cardSaved?: { skillId: string; label: string } };
};

export type UsageWindow = {
  /** e.g. "5시간", "주간" */
  label: string;
  usedPercent: number | null;
  resetsAt: number | null;
};

export type ModelOption = {
  id: string;
  label: string;
  description: string | null;
  /** Engine-reported resolved name of an alias; the requested id stays unchanged. */
  resolvedModel?: string | null;
  /** Effort ids this model accepts, in the engine's order. Empty when the model has no effort control. */
  efforts: string[];
  defaultEffort: string | null;
  isDefault: boolean;
};

export const EFFORT_LABEL: Record<string, string> = {
  none: "없음",
  minimal: "최소",
  low: "낮음",
  medium: "중간",
  high: "높음",
  xhigh: "매우 높음",
  max: "최대",
  ultra: "울트라",
};

/** How an engine is signed in: the user's subscription, or a route billed per use (API key, cloud). */
export type LoginMethod = "subscription" | "metered" | "unknown";

export type ModelDefault = { model: string; effort: string | null };
export function modelChoiceFor(
  explicit: { model?: string | null; effort?: string | null },
  role?: { model?: string | null; effort?: string | null } | null,
  personal?: ModelDefault | null,
) {
  const model = explicit.model ?? role?.model ?? personal?.model ?? null;
  const roleEffort = !role?.model || role.model === model ? role?.effort : null;
  return { model, effort: explicit.effort ?? roleEffort ?? (personal?.model === model ? personal.effort : null) ?? null };
}

export type ModelCatalog = {
  source: "Claude Code" | "Codex model/list" | "agy models" | "Gemini ACP";
  checkedAt: number;
  error?: string | null;
};
export type ProviderStatus = {
  modelDefault?: ModelDefault | null;
  catalog?: ModelCatalog | null;
  statusRevision?: number;
  provider: Provider;
  installed: boolean;
  binary: string | null;
  /** installed: the user's own engine; bundled: the copy shipped with the SDK; managed: installed by Workbench; override: set by env. */
  binarySource: "installed" | "bundled" | "override" | "managed" | null;
  /** How it was found (shown with the path); absent from older gateways. */
  origin?: import("./setup.ts").EngineOrigin | null;
  /** Workbench can install this engine with one click (its npm is there). */
  canInstall?: boolean;
  /** "설치" in progress or just finished. */
  install?: import("./setup.ts").EngineInstallState | null;
  /** "로그인" in progress or just finished. */
  login?: import("./setup.ts").EngineLoginState | null;
  version: string | null;
  loggedIn: boolean | null;
  loginMethod: LoginMethod | null;
  /** Billing variables found in the gateway's environment; engines are started without them. */
  billingVars: string[];
  account: string | null;
  plan: string | null;
  usage: UsageWindow[];
  usageObservedAt: number | null;
  models: ModelOption[];
  /** The access the engine's own settings give (Claude permissions.defaultMode, Codex approval/sandbox). */
  configuredAccess: AccessMode | null;
  /** Whether the engine can draw pictures (Codex's image tool), as it reports; absent or null when unknown. */
  imageGeneration?: boolean | null;
  /**
   * "내 MCP 서버와 훅 불러오기" (설정 › AI 엔진): whether Workbench's conversations start the person's own MCP
   * servers and hooks of this engine. Off by default (0.5.3). Absent from older gateways (they loaded them).
   */
  personalTools?: boolean;
  /** Gemini only (0.5.6): sign-in kind, opt-in, version gate and what agy offered over ACP. */
  gemini?: import("./setup.ts").GeminiSetup | null;
  error: string | null;
};

export type WorkbenchEvent =
  | { type: "attention.changed" }
  /** The messenger channel changed (pairing, a paired chat, a bot's connection): the screen fetches it again. */
  | { type: "channels.changed" }
  /** 0.6.2 D: the person's tools — a choice, a status read or a sign-in — changed: 설정 › 연결 fetches it again. */
  | { type: "connections.changed" }
  /** (0.6.3 G3) 설정 › 그림을 그릴 엔진 changed (also when a card's pick was kept). */
  | { type: "drawEngine.changed" }
  /** An expert changed (record, role note, memory, candidates; 0.5.7): the screen fetches it again (null: the list). */
  | { type: "experts.changed"; expertId: string | null; /** (C3) a mission of it changed (record, state, a run). */ missionId?: string; /** (0.5.8 52a) a topic or a talk of it changed; the attention count moved. */ topicId?: string; talkId?: string; attention?: boolean; /** (0.5.8 54a) a 원탁 changed. */ tableId?: string }
  /** The resource manager's line or limit changed (0.5.3). */
  | { type: "resources.changed"; state: import("./resources.ts").ResourceState }
  | { type: "office.note.ready"; artifactId: string }
  | { type: "office.control" }
  | { type: "folder.upserted"; folder: Folder }
  /** A folder deleted ("폴더만 지우기"); what was inside already moved up (navigator.ts). */
  | { type: "folder.removed"; folderId: string }
  | { type: "work.upserted"; work: Work }
  | { type: "session.removed"; sessionId: string; workId: string }
  | { type: "work.removed"; workId: string }
  | { type: "workspace.upserted"; workspace: Workspace }
  | { type: "session.upserted"; session: Session }
  | { type: "item.upserted"; sessionId: string; item: TranscriptItem }
  | { type: "item.delta"; sessionId: string; itemId: string; textDelta: string }
  | { type: "provider.status"; status: ProviderStatus }
  | { type: "artifact.upserted"; artifact: Artifact }
  /** A document taken out of its project (`artifact.removed` says how); restore sends `artifact.upserted`. */
  | { type: "artifact.removed"; artifact: Artifact }
  /** A removed document deleted for good. */
  | { type: "artifact.purged"; artifactId: string; workId: string }
  | { type: "proposal.upserted"; proposal: Proposal }
  | { type: "handoff.upserted"; handoff: Handoff }
  | { type: "link.upserted"; link: SessionLink }
  | { type: "prefs.updated"; prefs: UiPrefs }
  | { type: "tools.status"; tools: DocumentTools }
  | { type: "browser.status"; status: AgentBrowserStatus }
  /** The schedules changed (added, done, turned off or removed): all of them. */
  | { type: "schedules.changed"; schedules: Schedule[] }
  /** The vault mirror, saved views, rules or pins changed (pkm.ts); the UI fetches that part again. */
  | { type: "pkm.changed"; scope: "vault" | "views" | "rules" | "pins"; version: number }
  /** A project's note or its stages changed (project.ts); the UI fetches that project page again. */
  | { type: "project.changed"; workId: string | null }
  /** A project proposal (작전지도) was started, revised, answered, approved, declined or put off (0.5.7 B1); the screen fetches it again. */
  | { type: "bots.changed"; proposalId: string | null; workId: string | null; /** 0.5.7 B3/B4: the team that changed, if any. */ teamId?: string | null;
      /** 0.5.7 B5: the workflow run that changed, if any. */ runId?: string | null;
      /** 0.5.7 D1: the case (사안) that changed, if any. */ caseId?: string | null;
      /** 0.5.8 B5: the run was paused (true) or resumed (false) by this change. */ paused?: boolean | null;
      /** 0.5.8 51a: the person's cards may have changed (GET /api/bots/cards again). */ cards?: boolean | null;
      /** 0.5.8 51e: the run's ledger (사람의 장부) changed — it ended, the outside row was answered (GET …/ledger again). */ ledger?: boolean | null;
      /** 0.5.8 54b: an ask (이 일에 대해 묻기) of this thing was opened or kept (GET /api/bots/asks again). */ askId?: string | null;
      /** 0.5.8 55c: a page made by rule (넘겨주는 글 · 보여 줄 한 장 · 주간 돌아보기) was made, opened, kept or lapsed. */ sheets?: boolean | null };

/**
 * Screen preferences (theme, sidebar, per-engine look). Owned by the UI; the gateway only stores
 * them so they survive restarts and stay the same however the window is opened.
 */
export type UiPrefs = Record<string, unknown>;

export type SequencedEvent = WorkbenchEvent & { seq: number; at: number; epoch?: string };

/** A document engine the gateway can use: kordoc (Hangul), IeumOffice (Office formats), HOP (Hangul editor). */
export type ToolStatus = {
  available: boolean;
  /** Ships with the app (the bundled copy is used); absent from older gateways. */
  bundled?: boolean;
  version: string | null;
  path: string | null;
  /** Install or update running (IeumOffice). */
  busy: boolean;
  message: string | null;
  /** Standalone Office setup runs during desktop installation/first launch. */
  setup?: "checking" | "installing" | "registering" | "ready" | "error";
  registered?: boolean;
  registration?: string | null;
};

export type DocumentTools = { kordoc: ToolStatus; ieumoffice: ToolStatus; /** Separate app, automatically installed/linked; optional field for older hosts. */ ieumApp?: ToolStatus; hwp?: ToolStatus; pdf?: ToolStatus; /** Retired separate apps; kept for older clients. */ hop: ToolStatus; pdfcraft?: ToolStatus };

/** An MCP server definition as one engine has it (env values shown only as names on screen). */
export type McpDefinition = { type: "stdio" | "http" | "sse"; command: string | null; args: string[]; env: Record<string, string>; url: string | null; enabled: boolean };

/** One skill and where each engine has it (the folder path), or null. */
export type SkillEntry = { name: string; description: string | null; claude: string | null; codex: string | null };

/** MCP servers and skills side by side, as the two engines see them. */
export type IntegrationsView = {
  mcp: { name: string; claude: McpDefinition | null; codex: McpDefinition | null }[];
  skills: SkillEntry[];
  paths: { claudeConfig: string; codexConfig: string; claudeSkills: string; codexSkills: string };
  /** The agent skill IeumOffice ships for its command line tool, and whether each engine has it. */
  ieumSkill: { source: string; claude: boolean; codex: boolean } | null;
};

export type Snapshot = {
  /** The resource manager's line and settings (0.5.3); absent from older gateways. */
  resources?: import("./resources.ts").ResourceState;
  protocolVersion: number;
  seq: number;
  epoch?: string;
  hostId: string;
  hostLabel: string;
  folders: Folder[];
  works: Work[];
  workspaces?: Workspace[];
  sessions: Session[];
  providers: ProviderStatus[];
  prefs: UiPrefs;
  attention?: import("./attention.ts").AttentionList;
  artifacts: Artifact[];
  /** Documents taken out of their projects, restorable from 보관함 (absent from older gateways). */
  removedArtifacts?: Artifact[];
  proposals: Proposal[];
  handoffs: Handoff[];
  links: SessionLink[];
  tools: DocumentTools;
  /** The agent browser (absent from gateways without it). */
  browser?: AgentBrowserStatus;
  /** "예약 작업" of every session. */
  schedules?: Schedule[];
  /** Project teams (0.5.7 B4; absent from older gateways). Members' conversations carry `Session.teamMember`. */
  teams?: import("./bots.ts").Team[];
  /** Workflow runs of project teams that have not ended, and those ended in the last day (0.5.7 B5; absent from older gateways). */
  runs?: import("./bots.ts").WorkflowRun[];
  /** Open cases (사안: open, offered, snoozed, accepted; not merged), newest first (0.5.7 D1; absent from older gateways). */
  cases?: import("./bots.ts").Case[];
  /** 0.5.7 D2: 「전문가의 제안을 메신저로 받기」 as it stands (absent: no messenger part in this gateway). */
  offers?: { messenger: boolean };
};

export type ApiError = { code: string; message: string; requestId?: string };

export type CreateWorkRequest = {
  title: string;
  titleSource?: TitleSource;
  folderId?: string | null;
  cwd?: string | null;
};

export type CreateSessionRequest = {
  provider: Provider;
  profileId?: string | null;
  workspaceId?: string;
  purpose?: string;
  model?: string | null;
  effort?: string | null;
  access?: AccessMode | null;
  /** Absent: on (every conversation may use the browser); false: the person switched it off before the first message. */
  browser?: boolean;
  /** "격리 사본에서": work in a new git worktree of the work's repository. */
  worktree?: boolean;
};

export type UpdateSessionRequest = {
  purpose?: string;
  profileId?: string | null;
  model?: string | null;
  effort?: string | null;
  pinned?: boolean;
  sort?: number;
  archived?: boolean;
  /** true: looked at now; false: mark unread. */
  seen?: boolean;
  /** Applies at once: to the running turn where the engine allows it, else from the next one. */
  access?: AccessMode | null;
  /** Let the session use the agent browser; the engine is told from its next turn. */
  browser?: boolean;
  /** No OS notifications for this session ("알림 끄기"). */
  muted?: boolean;
};

export type UpdateWorkRequest = {
  tags?: string[];
  title?: string;
  folderId?: string | null;
  activeSessionId?: string | null;
  pinned?: boolean;
  sort?: number;
  archived?: boolean;
};

export type UpdateFolderRequest = {
  name?: string;
  parentId?: string | null;
  sort?: number;
  archived?: boolean;
  /** `#rrggbb`, or null for none. */
  color?: string | null;
  /** An icon name, or null for the folder icon. */
  icon?: string | null;
};

/** One place a search term was found in a conversation. */
export type SearchHit = {
  sessionId: string;
  itemId: string;
  kind: "user" | "assistant";
  at: number;
  /** A short stretch of the message around the first match. */
  snippet: string;
  /** Matched character ranges within `snippet`. */
  ranges: [number, number][];
};

export type SearchResult = {
  query: string;
  /** Conversations with matches, most recent match first. */
  sessions: { sessionId: string; workId: string; total: number; hits: SearchHit[] }[];
  /** Documents whose latest text matches. */
  documents: { artifactId: string; workId: string; snippet: string; ranges: [number, number][] }[];
  tookMs: number;
};

/**
 * "마크다운으로 내보내기": the conversation as a clean Markdown file, made by fixed rules (no model).
 * work: saved in the work folder ("세션 기록/") and tracked as a document; path: written where the
 * user chose; text: only returned (copy).
 */
export type ExportMarkdownRequest = { target: "work" | "path" | "text"; path?: string; tools?: boolean };
export type ExportMarkdownResult = { markdown: string; path: string | null; artifactId: string | null };

export type SendMessageRequest = {
  /** Client-generated id; repeating it never sends the message twice. */
  requestId: string;
  text: string;
  refs?: DocRef[];
  create?: CreateTarget | null;
  /**
   * While the engine is working: "steer" puts the request into the running turn (the engine takes
   * it at its next step), "queue" sends it as the next turn when this one ends, "auto" steers when
   * the engine can and queues otherwise, "interrupt" (0.6.4 K1) stops the running turn and sends the request
   * first as soon as the stop completes. An idle session just starts a turn.
   */
  mode?: SendMode;
  /** Files pasted or dropped into the input (uploaded first to /api/attachments). */
  attachments?: Attachment[];
  /** "계획 먼저": the engine only plans this turn and waits for the go-ahead. */
  plan?: boolean;
  /** Vault notes to read with this request (vault-relative paths; read-only references). */
  notes?: string[];
};

export type SendResult = { duplicate: boolean; delivery: "turn" | "steered" | "queued"; /** 0.5.3: queued because no slot was free (the resource manager's line), not behind this conversation's own turn. */ waitingFor?: "slot";
  /** 0.6.4 K1: a request that wanted to cut in (`auto` while a turn runs, or `steer`) and waits instead: why. */
  refusal?: SteerRefusal };

/** How a request is sent while the engine works (see `SendMessageRequest.mode`). */
export type SendMode = "auto" | "steer" | "queue" | "interrupt";

/** 0.6.4 K1: why a cut-in waits instead of going into the running turn. */
export type SteerRefusal = "starting" | "approval" | "stopping" | "settings" | "plan" | "document" | "member" | "engine";

/** One sentence per refusal: why, and what happens next (the composer's notice and the line under a waiting request). */
export const STEER_REFUSAL_LINE: Record<SteerRefusal, string> = {
  starting: "엔진이 아직 요청을 받을 준비가 되지 않아 끼어들지 못했습니다. 이 작업이 끝나는 즉시 보냅니다.",
  approval: "승인을 기다리는 중이라 끼어들 수 없습니다. 카드에 답하면 바로 전합니다.",
  stopping: "작업을 멈추는 중이라 끼어들 수 없습니다. 멈춤이 끝나는 즉시 보냅니다.",
  settings: "모델·추론 강도를 바꾼 요청이라 지금 작업에 끼워 넣을 수 없습니다. 이 작업이 끝나는 즉시 새 설정으로 보냅니다.",
  plan: "계획 먼저 요청은 따로 하는 일이라 지금 작업에 끼워 넣을 수 없습니다. 이 작업이 끝나는 즉시 보냅니다.",
  document: "문서를 고치거나 새로 만드는 요청은 지금 작업에 끼워 넣을 수 없습니다. 이 작업이 끝나는 즉시 보냅니다.",
  member: "팀 구성원이 맡은 일이라 다른 곳에서 온 요청은 끼워 넣지 않습니다. 이 작업이 끝나는 즉시 보냅니다.",
  engine: "지금 작업에는 끼워 넣을 수 없어 이 작업이 끝나는 즉시 보냅니다.",
};

export type HandoffRequest = {
  requestId: string;
  sourceSessionId: string;
  targetSessionId: string;
  text: string;
  refs?: DocRef[];
  attachments?: Attachment[];
  /** Posted by the person at the PC (the note is their draft, R6). */
  draft?: boolean;
};

export type SaveArtifactRequest = { requestId: string; expectedRevision: number; text: string };

export const FORMAT_LABEL: Record<DocFormat, string> = {
  markdown: "Markdown",
  html: "HTML",
  pdf: "PDF",
  hwpx: "한글(HWPX)",
  hwp: "한글(HWP)",
  text: "텍스트",
  design: "디자인",
  docx: "워드(DOCX)",
  pptx: "PPT(PPTX)",
  xlsx: "엑셀(XLSX)",
  xmind: "마인드맵",
  epub: "전자책(EPUB)",
  doc: "워드 97-2003(DOC)",
  ppt: "PPT 97-2003(PPT)",
  ods: "ODS 스프레드시트",
};

/** Formats the app opens as documents, by file extension. */
export function formatOf(path: string): DocFormat | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".design.json")) return "design";
  const extension = lower.split(".").pop() ?? "";
  if (extension === "md" || extension === "markdown") return "markdown";
  if (extension === "html" || extension === "htm") return "html";
  if (extension === "pdf") return "pdf";
  if (extension === "hwpx") return "hwpx";
  if (extension === "hwp") return "hwp";
  if (extension === "txt") return "text";
  if (extension === "docx") return "docx";
  if (extension === "pptx") return "pptx";
  if (extension === "xlsx" || extension === "xlsm") return "xlsx";
  if (extension === "epub") return "epub";
  if (extension === "xmind") return "xmind";
  if (extension === "doc") return "doc";
  if (extension === "ppt") return "ppt";
  if (extension === "ods") return "ods";
  return null;
}

/** Extension of design documents: a doory document (schema v1) as JSON. */
export const DESIGN_EXTENSION = ".design.json";

/** What the user selected in the design editor; becomes the selection of a request about the design. */
export type DesignSelection = { pageId: string; pageIndex: number; objectIds: string[]; label: string; text: string };

export type DesignSaveState = "idle" | "dirty" | "saving" | "saved" | "conflict" | "error";

/** Private recovery data, separate from the document's saved revisions. */
export type DesignDraft = { artifactId: string; viewId: string; baseRevision: number; text: string; sha256: string; at: number; active?: boolean };

/** Workbench window → design page (iframe at /design/). */
export type DesignHostMessage =
  | { type: "design:init"; token: string; artifactId: string; revision: number | null; readOnly: boolean; theme: "light" | "dark"; access?: import("./document-registry.ts").DocumentAccess;
      /** A phone joined to the PC: the page has no /api/ of its own; it reads through the window (design:fetch), read only. */
      relay?: boolean }
  | { type: "design:fetched"; id: string; status: number; contentType: string; body: ArrayBuffer | null; message?: string }
  | { type: "design:access"; access: import("./document-registry.ts").DocumentAccess }
  | { type: "design:theme"; theme: "light" | "dark" }
  | { type: "design:flush"; requestId: string }
  | { type: "design:check-reload"; revision: number }
  | { type: "render:init"; token: string }
  | { type: "render:request"; id: string; artifactId: string; document: string; page: number; width: number };

/** Design page → Workbench window. */
export type DesignPageMessage =
  | { type: "design:ready" }
  | { type: "design:opened"; revision: number; pages: number }
  | { type: "design:saved"; revision: number }
  | { type: "design:flushed"; requestId: string; revision: number | null }
  | { type: "design:state"; state: DesignSaveState; message?: string }
  | { type: "design:selection"; selection: DesignSelection | null }
  | { type: "design:reload" }
  | { type: "design:copied"; artifactId: string }
  | { type: "design:exported"; name: string; path: string; artifactId: string | null }
  | { type: "design:error"; message: string }
  /** A read of the design page's own document (text, its pictures) asked of the window, when init said `relay`. */
  | { type: "design:fetch"; id: string; path: string }
  | { type: "render:ready" }
  | { type: "render:result"; id: string; dataUrl: string | null; pages: number; error?: string };

/** Office editors built from IeumOffice (apps/office), one page per editor kind. */
export type OfficeEditorKind = "docs" | "slides" | "sheets" | "hwp" | "markdown" | "html" | "pdf" | "mindmap" | "epub";

/**
 * Where to open a document's editor page: the editors' own origin (not the Workbench UI's), and a
 * token that reads and saves this one document only.
 */
export type EditorGrant = { url: string; origin: string; token: string; sessionId: string | null };

/** Workbench window → office editor page (iframe at /office/<kind>.html). */
/**
 * Where an office editor's view is (office-leftovers point 3), kept with the tab across sleep: no content, only the place.
 * `scroll`: the editor's main scroller (`fraction` = top / (scrollHeight − clientHeight), used when the height differs);
 * `slide` (PowerPoint, 0-based), `sheet` + `cell` (Excel, A1), `frame` (Hangul: its studio's scroller), `zoom` when known.
 */
export type OfficeViewPosition = {
  scroll?: { top: number; left: number; fraction: number };
  slide?: number;
  sheet?: string;
  cell?: string;
  /** Excel: the first row and column in view (0-based). */
  firstRow?: number;
  firstColumn?: number;
  zoom?: number;
};
/** The document an office page edits (office:init); the editor pool's office:swap carries the same fields. */
export type OfficeInitMessage = {
  type: "office:init";
  token: string;
  sessionId: string | null;
  artifact: { id: string; name: string; path: string; revision: number; sha256: string };
  readOnly: boolean;
  theme: "light" | "dark";
  /** Reopen unsaved edits kept from an earlier visit (false when the user chose the latest revision). */
  recover: boolean;
  /** Where the view was when the tab last showed it (a woken or reopened tab comes back there): restored once after opening; never touches the content. */
  view?: OfficeViewPosition;
  /** A single native CLI export, using the original renderer's File-menu action. */
  headlessExport?: { outPath: string; format: "pdf" | "html" | "docx" };
  /** An independently owned original renderer attaches to this admitted turn. */
  execution?: { turnId: string; images?: { base64: string; mime: string }[]; referenceSnapshot?: string };
};

export type OfficeHostMessage =
  | { type: "office:execute"; instruction: string; state: import("./office-execution.ts").OfficeExecutionState }
  | import("./pdf-notes.ts").PdfNoteReply
  | { type: "office:note-ready" }
  | import("./office-knowledge.ts").KnowledgeOpenResult
  | { type: "office:wiki-activate" }
  | import("./office-wiki.ts").OfficeWikiResult
  | { type: "office:control"; requestId: string; request: import("./office-control.ts").RendererControlRequest }
  | { type: "office:mcp"; requestId: string; request: import("./office-mcp.ts").OfficeMcpRequest }
  | { type: "office:export-pdf" }
  | { type: "office:export-docx"; open?: boolean }
  | { type: "office:export-odt" }
  | { type: "office:export-html" }
  | { type: "office:export-images" }
  | { type: "office:copy-rejected"; artifactId: string }
  | { type: "office:copy-accepted"; artifactId: string }
  /** How the window's 한글 문서로 내보내기 dialog ended for the editor that asked (`path`: the new Hangul file). */
  | { type: "office:hangul-export-result"; requestId: string; ok: boolean; path?: string }
  | import("./office-output.ts").OfficeOutputResult
  | import("./office-markdown.ts").OfficeMarkdownReply
  | import("./office-references.ts").OfficeReferenceResult
  | OfficeInitMessage
  /** `palette`: the app's 색 조합 for that mode — the id of an Atlas set (absent = Workbench); the editors' chrome mirrors it (ui-adapters/chrome.css). */
  | { type: "office:theme"; theme: "light" | "dark"; palette?: string }
  | { type: "office:show-commands" }
  /** Open or close the editor's own AI dock (the Hangul editor: its dock is the document's 문서 AI); `draft`: put in its input in place of what it holds. */
  | { type: "office:ai-panel-set"; open: boolean; draft?: string }
  /** The document's one unsent AI draft, put in the editor's own AI input in place of what it holds (the Hangul editor's dock). */
  | { type: "office:ai-draft-set"; draft: string }
  /** Refresh a scoped write capability without recreating the editor or dropping its undo state. */
  | { type: "office:grant"; token: string; sessionId: string | null }
  | { type: "office:skills-changed" }
  | { type: "office:skills-result"; requestId: string; value?: unknown; error?: string }
  | { type: "office:ai-result"; requestId: string; value?: { revision: number; token: string; sessionId: string | null; createdSession?: boolean; referenceSnapshot?: string }; error?: string }
  /** Save unsaved edits now (before a request is sent, the tab changes or the view switches). */
  | { type: "office:flush" }
  /** Whether the editor's frame is on screen: a hidden one rests (its repeating timers and animation frames wait, apps/office/src/page-rest.ts). */
  | { type: "office:shown"; shown: boolean }
  /** Take this revision IN PLACE (the running editor loads it, keeping the view; no reboot) — asked only of a page that said `office:replace-ready`, and only while the window knows of no unsaved edit. `before`: the revision it shows now (for 되돌리기). */
  | { type: "office:replace"; revision: number; before: number }
  /** The tab of this editor was closed while its live 문서 AI turn runs: the page is kept off screen until the turn ends; with no sign of life for the bound time, it stops the turn itself (nobody is there to press 중단). */
  | { type: "office:kept-closed"; closed: boolean }
  /** Keep my edits after a conflict: save them as the revision after this one. */
  | { type: "office:rebase"; revision: number }
  /** Leaving with edits that cannot be saved now (a conflict): keep them for the next visit. */
  | { type: "office:keep" }
  /**
   * The editor pool (0.5.4, apps/web/src/editor-pool.ts): this page's document is about to give its frame to another
   * document of the same kind. Unsaved edits are kept as the editor's own serialised copy (the recovery copy) first;
   * answered by `office:parked` — `ok: false` (a turn or a copy running, the copy not written): the frame is not given away.
   */
  | { type: "office:park" }
  /**
   * The editor pool: open THIS document in the running editor in place of the one it shows (asked only of a page that said
   * `office:swap-ready`, and only after its `office:parked` said ok). The fields are those of `office:init`; `epoch` is
   * answered first by `office:swapped`, before anything the page says about the new document.
   */
  | (Omit<OfficeInitMessage, "type" | "headlessExport" | "execution"> & { type: "office:swap"; epoch: number })
  /** The desktop clipboard's picture the page asked for (null: none), read by the window for the focused editor. */
  | { type: "office:clipboard-picture"; picture: { bytes: ArrayBuffer; type: string } | null };

/** Office editor page → Workbench window. */
export type OfficePageMessage =
  | { type: "office:execution-attached" }
  | { type: "office:execution-refresh" }
  /** This editor can take a new revision in place (office:replace); without it a new revision reopens the page. */
  | { type: "office:replace-ready" }
  /** The editor pool: this page can open another document of its kind in place (office:park, office:swap). */
  | { type: "office:swap-ready" }
  /** The answer to office:park: `ok` — nothing unsaved, or its recovery copy is written; the frame may be given away. */
  | { type: "office:parked"; ok: boolean }
  /** The FIRST answer to office:swap (every later message is about the new document). `ok: false`: the page keeps its document. */
  | { type: "office:swapped"; epoch: number; ok: boolean }
  /** The swapped-in document could not be opened in place: the window opens this page again for it (its kept copy still kept). */
  | { type: "office:swap-failed" }
  /** A 문서 AI turn runs live in this page (not in the executor) — its page must outlive its tab's closing — or no longer. */
  | { type: "office:live-turn"; running: boolean }
  /** The answer to office:replace (after its office:opened when ok). `dirty`: it had unsaved edits and kept them; `failed`: reopen the page. */
  | { type: "office:replace-result"; revision: number; ok: boolean; reason?: "dirty" | "failed" }
  /** 되돌리기 of the 문서 AI's edit taken in place: make `before` the newest revision again (only while `revision` is still what is shown, unchanged). */
  | { type: "office:revert-ai"; revision: number; before: number }
  | import("./pdf-notes.ts").PdfNoteRequest
  | import("./office-knowledge.ts").KnowledgeOpenRequest
  | import("./office-wiki.ts").OfficeWikiRequest
  | { type: "office:control-result"; requestId: string; reply: import("./office-control.ts").RendererControlReply }
  | { type: "office:mcp-result"; requestId: string; reply: import("./office-mcp.ts").OfficeMcpReply }
  | { type: "office:headless-result"; ok: boolean; error?: string }
  | import("./office-skills.ts").OfficeSkillRequest
  | import("./office-output.ts").OfficeOutputRequest
  | import("./office-markdown.ts").OfficeMarkdownRequest
  | import("./office-references.ts").OfficeReferenceRequest
  | { type: "office:ai-request"; requestId: string; action: "prepare" | "new-session" | "settings" | "skills"; sessionId: string | null; freezeReferences?: string[] }
  | { type: "office:copied"; artifactId: string; keepSource?: boolean }
  /**
   * The editor's own "한글 문서로 내보내기" (Word: its document as it is open, `bytes`, and whether it carries an
   * open password; Markdown: nothing): the window opens its 한글 문서로 내보내기 dialog for this document.
   */
  | { type: "office:hangul-export"; requestId: string; bytes?: ArrayBuffer; passwordSet?: boolean }
  | { type: "office:ready" }
  /**
   * The editor's AI sidebar opened or closed (editors that report it). The Hangul dock also says
   * `ready` (drawn: false before the editor draws it, and then `open` means nothing), `draft` (what
   * is typed in it) and `person` (changed by its own button, not by the tab's request).
   */
  | { type: "office:ai-panel"; open: boolean; draft?: string; ready?: boolean; person?: boolean; /** Open AND on screen (the Hangul dock steps aside for a studio dialog at a narrow pane); absent: as `open`. */ shown?: boolean; /** The person turned the editor's own panel off (설정 › 연결): 문서 AI is the conversation column then. */ off?: boolean }
  /** The editor shows this revision; `recovered` when it reopened unsaved edits made on it. */
  | { type: "office:opened"; revision: number; recovered: boolean }
  /** Where the view is now (slide / sheet + cell / scroll / zoom), said when it changes: the tab keeps it, a woken tab is opened there. */
  | { type: "office:view-position"; position: OfficeViewPosition }
  /** The page is drawn at its fitted place (PowerPoint: the slide, after its open and its first fit settled) — the page picture over the booting editor goes on this. */
  | { type: "office:page-drawn" }
  /** A save of this page is on its way: the next revision the window hears of is this one (its "office:saved" follows). */
  | { type: "office:saving" }
  /** `unchecked` (Hangul): the gateway saved without its save check on some side (its answer said `text` or `structure` "unchecked"). */
  | { type: "office:saved"; revision: number; unchecked?: boolean }
  | { type: "office:dirty"; dirty: boolean }
  /** After flush, rebase or keep: the saved revision, or null when the edits were not saved (then they are kept). */
  | { type: "office:flushed"; revision: number | null }
  /** A save was refused: the document moved on (`revision_conflict`) or changed on disk (`disk_changed`). */
  | { type: "office:conflict"; code: string; message: string }
  | { type: "office:error"; message: string }
  /** A paste showed the page nothing (WebKitGTK keeps clipboard pictures from pages): ask for the clipboard's picture. */
  | { type: "office:clipboard-picture" };

export type ApprovalAnswerRequest = { decision: ApprovalDecision; response?: import("./office-execution.ts").OfficeInteractionResponse };

/** Apply one event to an item list (shared by host replay and UI). */
export function applyItemEvent(items: TranscriptItem[], event: WorkbenchEvent): TranscriptItem[] {
  if (event.type === "item.upserted") {
    const index = items.findIndex((item) => item.id === event.item.id);
    if (index === -1) {
      return [...items, event.item];
    }
    const next = items.slice();
    next[index] = event.item;
    return next;
  }
  if (event.type === "item.delta") {
    const index = items.findIndex((item) => item.id === event.itemId);
    if (index === -1) {
      return items;
    }
    const item = items[index];
    if (item.kind !== "assistant" && item.kind !== "reasoning") {
      return items;
    }
    const next = items.slice();
    next[index] = { ...item, text: item.text + event.textDelta };
    return next;
  }
  return items;
}
export * from "./commands.ts";
export * from "./imagegen.ts";
export * from "./links.ts";
export * from "./browse.ts";
export * from "./views.ts";
export * from "./imports.ts";
export * from "./doc-images.ts";
export * from "./pkm.ts";
export * from "./schedules.ts";
export * from "./worktrees.ts";
export * from "./project.ts";
export * from "./entry.ts";
export * from "./bookmarks.ts";
export * from "./recovery.ts";
export * from "./search.ts";
export * from "./setup.ts";
export * from "./connections.ts";
export * from "./calendar.ts";
export * from "./home-views.ts";
export * from "./navigator.ts";
export * from "./base-filter.ts";
export * from "./user-skills.ts";
export * from "./github.ts";
export * from "./github-actions.ts";
export * from "./github-discussion.ts";
export * from "./artifacts.ts";
export * from "./agent-profiles.ts";
export * from "./workspace-services.ts";
export * from "./attention.ts";
export type { OfficeInteractionField, OfficeInteractionRequest, OfficeInteractionResponse, OfficeStoredInteraction } from "./office-execution.ts";

export * from "./devices.ts";
export * from "./remote.ts";
export * from "./event-hub.ts";

export * from "./terminal-runtime.ts";

export * from "./push.ts";
export * from "./memory.ts";
export * from "./amend.ts";
export * from "./sign-in-sites.ts";
