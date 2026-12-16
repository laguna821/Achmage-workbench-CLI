import { PROTOCOL_HEADER, protocolHeader, parseProtocol, negotiateProtocol, requireProtocolWrite, WORKBENCH_PROTOCOL } from "@workbench/contracts";
import type { RemotePeer } from "@workbench/client";
import type { OfficeOutputFormat } from "../../../packages/contracts/src/office-output.ts";
import type { KnowledgeLibrary } from "../../../packages/contracts/src/office-knowledge.ts";
import type { NewOfficeDocument } from "@workbench/contracts";
import { markNewDocument } from "./doc-new.ts";
import type { CommandReceipt, TaskCommand, TaskSnapshot, NativeTaskDetail } from "@workbench/contracts";
import type { AgentProfile, AgentProfileInput } from "@workbench/contracts";
import type { WorkspaceService, WorkspaceServiceList, WorkspaceServiceOwner, WorkspaceServiceStart } from "@workbench/contracts";
import type { AttentionEvent, AttentionList, AttentionPayload, AttentionPresence, AttentionReadAll, AttentionTarget } from "@workbench/contracts";
import type { BrowserAction, BrowserDriverPoll, BrowserDriverReply, BrowserJobResult, BrowserList, BrowserObservation, BrowserPage, BrowserPageCreate, BrowserProfile } from "@workbench/contracts";
import type {
  GitHubBinding, GitHubSelection, GitHubView, GitHubCheckDetails, GitHubLog,
  GitHubActionContext, GitHubActionPreview, GitHubActionInput, GitHubActionJob, GitHubDraft, GitHubTemplate, GitHubRecoveryPreview,
  GitHubDiscussionView, GitHubDiscussionDraft, GitHubFeedbackList, GitHubFeedbackRequest, GitHubFeedbackBatch,
  ScmReviewList, ScmReviewCreate, ScmReviewEdit, ScmReviewNote, ScmReviewBatchRequest, ScmReviewBatch,
  AgentBrowserStatus,
  ChangeLine,
  FolderNoteTemplate,
  ProjectEntryRequest,
  ProjectEvent,
  ProjectPage,
  ProjectStage,
  ProjectSummary,
  ProjectWrite,
  PropertyField,
  PropertyType,
  ApiError,
  Artifact,
  DocumentRemovalPlan,
  Attachment,
  EngineCommand,
  ImportCandidate,
  CreateScheduleRequest,
  WorktreeChanges,
  CreateWorktreeWorkspaceRequest,
  WorkspaceRepository,
  WorktreeCreation,
  CreateTerminalRequest,
  TerminalSession,
  TerminalList,
  TerminalOutput,
  WorkspaceEnvironment,
  PreparationOptions,
  PreparationPreview,
  PreparationJob,
  ApplyPreparationRequest,
  ScmStatus, ScmDiff, ScmArea, ScmJob, ScmRequest, ScmRemoteInventory, ScmPushPreview, ScmRemoteRequest, ScmConflict, ScmComparison, ScmComparisonRequest, ScmComparisonDiff, ScmComparisonPreferences,
  Schedule,
  ForkResult,
  ImportRequest,
  ArtifactRevision,
  CalendarEventsView,
  CalendarFeedInput,
  CalendarFeedView,
  CreateTarget,
  DocImageResult,
  DocRef,
  DocRefInput,
  DocumentTools,
  DrawRequest,
  DrawResult,
  EditorGrant,
  ExportMarkdownRequest,
  ExportMarkdownResult,
  Handoff,
  ImageUploadCheck,
  ImageUploadInput,
  ImageUploadView,
  IntegrationsView,
  LinkTurn,
  Proposal,
  Folder,
  Provider,
  SearchPage,
  SearchRequest,
  ProviderStatus,
  SendResult,
  SequencedEvent,
  Session,
  Snapshot,
  SessionLink,
  StartLinkRequest,
  Timeline,
  HistoryFilter,
  HistoryPage,
  TranscriptItem,
  UiPrefs,
  UpdateFolderRequest,
  DeleteFolderResult,
  UpdateSessionRequest,
  UpdateWorkRequest,
  Work,
  Workspace,
  DocumentAccess,
  DocumentPresence,
  DocumentViewInput,
  DocumentRegistration,
  UpdateWorkspaceRequest,
  WorkbenchSkill, WorkbenchSkillDetail, WorkbenchSkillState, TemplatePreview, SkillImportPreview, SkillUpdatePreview,
} from "@workbench/contracts";

const TOKEN_KEY = "workbench.token";
export type SkillScope = { sessionId?: string; workId?: string; workspaceId?: string };
function skillUrl(path: string, scope: SkillScope = {}) {
  const query = new URLSearchParams(Object.entries(scope).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  return `/api/user-skills${path}${query.size ? `?${query}` : ""}`;
}

/** The desktop shell opens the UI with `?token=`; keep it for this window and drop it from the URL. */
export function readToken(): string | null {
  const url = new URL(window.location.href);
  const fromUrl = url.searchParams.get("token");
  if (fromUrl) {
    sessionStorage.setItem(TOKEN_KEY, fromUrl);
    url.searchParams.delete("token");
    window.history.replaceState(null, "", url.toString());
  }
  return sessionStorage.getItem(TOKEN_KEY) ?? import.meta.env.VITE_WORKBENCH_TOKEN ?? null;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  /** 불러오기: a password can make the next attempt succeed (the gateway's ConvertError). */
  readonly passwordHelps: boolean;
  constructor(status: number, body: ApiError) {
    super(body.message);
    this.status = status;
    this.code = body.code;
    this.passwordHelps = (body as { passwordHelps?: unknown }).passwordHelps === true;
  }
}

/** 불러오기 / 내보내기 (apps/host/src/hangul-convert.ts). */
export type HangulChoices = {
  presets: { id: "default" | "text" | "form" | "exam"; label: string; description: string }[];
  templates: { id: string; label: string; group: "기본 서식" | "내 양식" | "공문서" }[];
  defaultTemplate: string;
  /** PDF can be read (its extension ships). */
  pdf: boolean;
  /** The one line said when it does not. */
  pdfLine: string;
  converter: string;
};
export type ImportedFile = { path: string; name: string; artifactId: string | null };
export type ConvertOptions = { preset: string; pages: string; images: boolean; password?: string; name?: string };
export type Converted = { artifact: Artifact; pictures: number; tables: number; warnings: string[]; fileType: string };
export type ExportedHangul = { artifact: Artifact; warnings: string[]; template: string; check?: { structure: string; text: string } };
/** Word → Hangul, step 1 (office-convert.ts): what the copy loses, in IeumOffice's words; nothing written yet. */
export type WordHangulPlan = { ticket: string; format: "hwp" | "hwpx"; name: string; losses: number; ledger: { title: string; message: string; sections: { heading: string; items: string[] }[] } };

export type RemoteApiConnection = { hostId: string; peer: RemotePeer };
let activeMediaConnection: RemoteApiConnection | null = null;
let localMediaHostId: string | null = null;
const mediaConnections = new Map<string, RemotePeer>();
export const attachmentHostId = () => activeMediaConnection?.hostId ?? "local";
/**
 * A GET for modules that fetch by path outside an Api (office page pictures): over the device channel
 * when this page is a phone joined to a PC (its own origin answers no /api/ there), else with the token.
 */
export function pageFetch(path: string, token: string | null): Promise<Response> {
  return activeMediaConnection ? activeMediaConnection.peer.fetch(path) : fetch(path, { headers: { authorization: `Bearer ${token ?? ""}` } });
}
export function setMediaConnection(connection: RemoteApiConnection | null) {
  activeMediaConnection = connection;
  if (connection) mediaConnections.set(connection.hostId, connection.peer);
}

export class Api {
  private epoch: string | undefined;
  private peerProtocol: import("@workbench/contracts").ProtocolDescriptor | null = null;
  private readonly scmPreferenceWrites = new Map<string, Promise<ScmComparisonPreferences>>();
  private readonly token: string;
  private readonly documentAccess?: () => DocumentAccess;
  private readonly remote: RemoteApiConnection | null;
  constructor(token: string, access?: () => DocumentAccess, remote: RemoteApiConnection | null = null) {
    this.remote = remote;
    this.token = token;
    this.documentAccess = access;
  }

  get isRemote() { return this.remote !== null; }
  get remoteHostId() { return this.remote?.hostId ?? null; }

  forDocument = (access: () => DocumentAccess) => new Api(this.token, access, this.remote);
  private editorHeaders(): Record<string, string> {
    const access = this.documentAccess?.();
    return access ? { "x-workbench-view": access.viewId, "x-workbench-write": access.writeToken ?? "" } : {};
  }

  private async transport(path: string, init: RequestInit = {}) {
    const method = init.method ?? "GET";
    if (!["GET", "HEAD", "OPTIONS"].includes(method) && this.peerProtocol) requireProtocolWrite(negotiateProtocol(WORKBENCH_PROTOCOL, this.peerProtocol));
    const headers = new Headers(init.headers); headers.set(PROTOCOL_HEADER, protocolHeader());
    // The server evaluates this descriptor before executing the same request, including uploads.
    const response = await (this.remote ? this.remote.peer.fetch(path, { ...init, headers }) : fetch(path, { ...init, headers }));
    this.peerProtocol = parseProtocol(response.headers.get(PROTOCOL_HEADER)) ?? this.peerProtocol;
    return response;
  }
  protocol = () => this.request<import("@workbench/contracts").ProtocolHandshake>("GET", "/api/protocol");
  prepareHostUpdate = (instance: import("@workbench/contracts").HostInstance, action: "prepare" | "cancel" = "prepare") => this.request<import("@workbench/contracts").HostUpdateStatus>("POST", "/api/host/update", { instance, action });

  /** Any API call (feature clients such as pkm.ts build on it). */
  async request<T>(method: string, path: string, body?: unknown, options: Pick<RequestInit, "keepalive" | "signal"> = {}): Promise<T> {
    if (this.remote && path === "/api/prefs") {
      const key = "workbench.remote-prefs:" + this.remote.hostId;
      if (method === "GET") { try { return JSON.parse(localStorage.getItem(key) ?? "{}") as T; } catch { return {} as T; } }
      if (method === "PUT") { localStorage.setItem(key, JSON.stringify(body)); return body as T; }
    }
    const response = await this.transport(path, {
      method,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", ...this.editorHeaders() },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...options,
    });
    const json = (await response.json().catch(() => ({ code: "invalid_response", message: response.statusText }))) as T & ApiError;
    if (!response.ok) throw new ApiRequestError(response.status, json);
    return json;
  }

  snapshot = async () => { const snapshot = await this.request<Snapshot>("GET", "/api/snapshot"); this.epoch = snapshot.epoch; if (this.remote) snapshot.prefs = await this.request("GET", "/api/prefs"); else localMediaHostId = snapshot.hostId; return snapshot; };
  attention = () => this.request<AttentionList>("GET", "/api/attention");
  readAttention = (id: string) => this.request<AttentionEvent>("POST", `/api/attention/${encodeURIComponent(id)}/read`, {});
  /** 모두 읽음: one call; open approvals/questions stay unread (a device is answered for its own projects). */
  snoozeProjectAttention = (workId: string | null) => this.request<{ until: number }>("POST", workId === null ? "/api/attention/snooze-all" : `/api/attention/projects/${encodeURIComponent(workId)}/snooze`, {});
  readAllAttention = () => this.request<AttentionReadAll>("POST", "/api/attention/read-all", {});
  attentionTarget = (id: string) => this.request<AttentionTarget>("GET", `/api/attention/${encodeURIComponent(id)}/target`);
  attentionPresence = (presence: AttentionPresence, keepalive = false) => this.request<{ ok: true }>("POST", "/api/attention/presence", presence, { keepalive });
  claimAttention = (id: string, clientId: string) => this.request<{ claimed: boolean; payload: AttentionPayload | null }>("POST", `/api/attention/${encodeURIComponent(id)}/claim`, { clientId });
  hostStatus = () => this.request<import("@workbench/contracts").HostStatus>("GET", "/api/host");
  tasks = (workId?: string) => this.request<TaskSnapshot>("GET", `/api/tasks${workId ? `?workId=${encodeURIComponent(workId)}` : ""}`);
  agentProfiles = () => this.request<{ profiles: AgentProfile[] }>("GET", "/api/agent-profiles");
  saveAgentProfile = (input: AgentProfileInput, id?: string, expectedRevision?: number) => this.request<AgentProfile>(id ? "PUT" : "POST", `/api/agent-profiles${id ? `/${encodeURIComponent(id)}` : ""}`, { ...input, expectedRevision });
  removeAgentProfile = (id: string, expectedRevision: number) => this.request<{ ok: true }>("DELETE", `/api/agent-profiles/${encodeURIComponent(id)}`, { expectedRevision });
  taskCommand = (command: TaskCommand) => this.request<CommandReceipt>("POST", "/api/task-commands", command);
  nativeTaskDetail = (sessionId: string, runId: string) => this.request<NativeTaskDetail>("GET", `/api/tasks/native-history?sessionId=${encodeURIComponent(sessionId)}&runId=${encodeURIComponent(runId)}`);
  refreshNativeTasks = (sessionId: string) => this.request<TaskSnapshot>("POST", "/api/tasks/native-refresh", { sessionId });
  taskReceipt = (commandId: string) => this.request<CommandReceipt>("GET", `/api/task-commands/${encodeURIComponent(commandId)}`);
  async knowledgeStream(owner: string, body: unknown, onChunk: (value: unknown) => void, signal: AbortSignal) {
    const response = await this.transport("/api/office-knowledge/home/" + encodeURIComponent(owner) + "/stream", {
      method: "POST", headers: { authorization: "Bearer " + this.token, "content-type": "application/json" }, body: JSON.stringify(body), signal,
    });
    if (!response.ok) throw new ApiRequestError(response.status, await response.json().catch(() => ({ code: "knowledge_stream", message: response.statusText })));
    if (!response.body) throw new Error("AI 응답을 받지 못했습니다.");
    const reader = response.body.getReader(), decoder = new TextDecoder(); let pending = "", received = 0;
    try {
      while (true) {
        const next = await reader.read(); if (next.done) break;
        received += next.value.byteLength; if (received > 33_000_000) throw new Error("AI 응답의 전송 한도를 넘었습니다.");
        pending += decoder.decode(next.value, { stream: true });
        let at: number;
        while ((at = pending.indexOf("\n")) >= 0) { const line = pending.slice(0, at); pending = pending.slice(at + 1); if (line.trim()) onChunk(JSON.parse(line)); }
      }
      pending += decoder.decode(); if (pending.trim()) onChunk(JSON.parse(pending));
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }
  prepareOfficeOutput = (artifactId: string, revision: number, path: string, longJob = false) => this.request<{ id: string; path: string; format: OfficeOutputFormat; exists: boolean; size: number }>("POST", `/api/artifacts/${artifactId}/outputs`, { revision, path, ...(longJob ? { longJob } : {}) });
  prepareOfficeImages = (artifactId: string, revision: number, path: string, name: string) => this.request<{ id: string }>("POST", `/api/artifacts/${artifactId}/image-outputs`, { revision, path, name });
  writeOfficeImage = (artifactId: string, id: string, page: number, base64: string) => this.request<{ ok: true }>("POST", `/api/artifacts/${artifactId}/image-outputs/${id}/write`, { page, base64 });
  finishOfficeImages = (artifactId: string, id: string, success: boolean) => this.request<{ ok: true; path?: string; canceled?: true }>("POST", `/api/artifacts/${artifactId}/image-outputs/${id}/finish`, { success });
  preparePdfImages = (artifactId: string, revision: number, path: string, name: string) => this.request<{ id: string }>("POST", `/api/artifacts/${artifactId}/pdf-image-outputs`, { revision, path, name });
  writePdfImages = (artifactId: string, id: string, request: { images: string[]; pageNumbers: number[]; baseName: string; format?: "png" | "jpg" }) => this.request<{ ok: true }>("POST", `/api/artifacts/${artifactId}/pdf-image-outputs/${id}/write`, request);
  finishPdfImages = (artifactId: string, id: string, success: boolean) => this.request<{ ok: true; path?: string; files?: string[]; canceled?: true }>("POST", `/api/artifacts/${artifactId}/pdf-image-outputs/${id}/finish`, { success });
  async commitOfficeOutput(artifactId: string, id: string, bytes: ArrayBuffer, replace: boolean, sourceRevision?: number, generatedId?: string) {
    const response = await this.transport(`/api/artifacts/${artifactId}/outputs/${id}?replace=${replace ? 1 : 0}${sourceRevision === undefined ? "" : `&sourceRevision=${sourceRevision}`}${generatedId ? `&generatedId=${encodeURIComponent(generatedId)}` : ""}`, { method: "POST", headers: { authorization: `Bearer ${this.token}`, ...this.editorHeaders(), "content-type": "application/octet-stream" }, body: bytes });
    const json = await response.json();
    if (!response.ok) throw new ApiRequestError(response.status, json);
    return json as { path: string; artifact: Artifact | null; backupPath?: string; warning?: string; report?: "compared" | "absent"; text?: "checked" | "unchecked"; structure?: "checked" | "unchecked" };
  }
  userSkills = (scope: SkillScope = {}) => this.request<WorkbenchSkill[]>("GET", skillUrl("", scope));
  userSkill = (id: string, scope: SkillScope = {}) => this.request<WorkbenchSkillDetail>("GET", skillUrl(`/${encodeURIComponent(id)}`, scope));
  skillState = (id: string, state: WorkbenchSkillState, scope: SkillScope = {}) => this.request<WorkbenchSkill>("PUT", skillUrl(`/${encodeURIComponent(id)}/state`, scope), state);
  saveSkill = (id: string, value: { sha256: string; title: string; description: string; body: string }, scope: SkillScope = {}) => this.request<WorkbenchSkillDetail>("PUT", skillUrl(`/${encodeURIComponent(id)}`, scope), value);
  templatePreview = (id: string, scope: SkillScope = {}) => this.request<TemplatePreview>("GET", skillUrl(`/${encodeURIComponent(id)}/template`, scope));
  prepareSkillImport = (kind: "folder" | "zip" | "github", source: string) => this.request<SkillImportPreview>("POST", skillUrl("/imports"), { kind, source });
  cloneSkill = (id: string, scope: SkillScope = {}) => this.request<SkillImportPreview>("POST", skillUrl(`/${encodeURIComponent(id)}/clone`, scope), {});
  registerSkill = (value: { title: string; name?: string; description: string; body: string; file?: string }, scope: SkillScope = {}) => this.request<SkillImportPreview>("POST", skillUrl("/register", scope), value);
  installSkills = (id: string, selected: string[], collisions: Record<string, "replace" | "skip">) => this.request("POST", skillUrl(`/imports/${encodeURIComponent(id)}/install`), { selected, collisions });
  discardSkillImport = (id: string) => this.request("DELETE", skillUrl(`/imports/${encodeURIComponent(id)}`));
  skillUpdate = (id: string, scope: SkillScope = {}) => this.request<SkillUpdatePreview>("POST", skillUrl(`/${encodeURIComponent(id)}/check-update`, scope), {});
  applySkillUpdate = (id: string, allowLocalChanges: boolean, scope: SkillScope = {}) => this.request("POST", skillUrl(`/updates/${encodeURIComponent(id)}`, scope), { allowLocalChanges });
  removeSkill = (id: string, sha256: string, scope: SkillScope = {}) => this.request("DELETE", skillUrl(`/${encodeURIComponent(id)}`, scope), { sha256 });
  async skillBlob(path: string): Promise<Blob> {
    if (!path.startsWith("/api/user-skills/")) throw new Error("양식 파일 주소가 올바르지 않습니다.");
    const response = await this.transport(path, { headers: { authorization: `Bearer ${this.token}` } });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? response.statusText);
    return response.blob();
  }
  exportSkill = (id: string, scope: SkillScope = {}) => this.skillBlob(skillUrl(`/${encodeURIComponent(id)}/export`, scope));
  documentViews = () => this.request<{ views: DocumentPresence[] }>("GET", "/api/document-views");
  officeControl = (windowId: string, main: boolean) => this.request<{ commands: import("../../../packages/contracts/src/office-control.ts").OfficeControlCommand[] }>("GET", `/api/office-control?windowId=${encodeURIComponent(windowId)}&main=${main ? "1" : "0"}`);
  officeControlReply = (id: string, windowId: string, reply: import("../../../packages/contracts/src/office-control.ts").RendererControlReply | import("../../../packages/contracts/src/office-mcp.ts").OfficeMcpReply) => this.request("POST", `/api/office-control/${id}`, { windowId, reply });
  openOfficePath = (path: string) => this.request<import("../../../packages/contracts/src/office-control.ts").ControlReply>("POST", "/api/office-control/open", { path });
  resolveReferences = (refs: DocRefInput[]) => this.request<{ refs: DocRef[] }>("POST", "/api/document-references", { refs });
  registerDocument = (artifactId: string, input: DocumentViewInput) => this.request<DocumentRegistration>("POST", `/api/artifacts/${artifactId}/views`, input);
  closeDocument = (viewId: string, windowId: string) => this.request<{ ok: boolean }>("DELETE", `/api/document-views/${viewId}`, { windowId }, { keepalive: true });
  items = (sessionId: string) => this.request<{ seq: number; items: TranscriptItem[] }>("GET", `/api/sessions/${sessionId}/items`);
  createFolder = (name: string, parentId: string | null) => this.request<Folder>("POST", "/api/folders", { name, parentId });
  createWorkspaceDirectory = (workspaceId: string, path: string) => this.request<{ workspaceId: string; path: string; relativePath: string }>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/directories`, { path });
  updateFolder = (folderId: string, patch: UpdateFolderRequest) => this.request<Folder>("PATCH", `/api/folders/${folderId}`, patch);
  /** "폴더만 지우기": the folder goes, what was inside moves up to its parent. */
  deleteFolder = (folderId: string) => this.request<DeleteFolderResult>("DELETE", `/api/folders/${folderId}`);
  /** "찾는 길": grouped by work with totals per scope; `group` pages one work's hits. */
  private searchParams(query: string, options: Omit<SearchRequest, "q"> & { legacy?: boolean; rerank?: boolean }) {
    const params = new URLSearchParams({ q: query });
    for (const key of ["provider", "folderId", "workId", "scope", "group", "mode"] as const) if (options[key]) params.set(key, options[key]!);
    for (const key of ["offset", "limit", "per"] as const) if (options[key] !== undefined) params.set(key, String(options[key]));
    for (const key of ["archived", "rerank", "partial", "typing"] as const) if (options[key]) params.set(key, "1");
    if (options.style === "relevance") params.set("style", "relevance");
    if (options.legacy === false) params.set("legacy", "0");
    if (options.properties?.length) params.set("properties", JSON.stringify(options.properties));
    return params;
  }
  search = (query: string, options: Omit<SearchRequest, "q"> & { legacy?: boolean; rerank?: boolean } = {}, signal?: AbortSignal) =>
    this.request<SearchPage>("GET", `/api/search?${this.searchParams(query, options)}`, undefined, { signal });
  searchDetail = <T>(kind: "preview" | "related", hit: import("@workbench/contracts").FoundHit, options: Omit<SearchRequest, "q">, signal?: AbortSignal) => {
    const params = this.searchParams("", options); params.set("key", hit.key);
    params.set("chunkOffset", String(hit.chunkOffset ?? 0));
    if (hit.line !== null && hit.line !== undefined) params.set("line", String(hit.line));
    return this.request<T>("GET", `/api/search/${kind}?${params}`, undefined, { signal });
  };
  searchOpen = (key: string, query: string, options: Omit<SearchRequest, "q">) => {
    const params = this.searchParams(query, options); params.set("key", key);
    return this.request("POST", `/api/search/open?${params}`, {});
  };
  exportMarkdown = (sessionId: string, request: ExportMarkdownRequest) => this.request<ExportMarkdownResult>("POST", `/api/sessions/${sessionId}/export`, request);
  createWork = (title: string, folderId: string | null, cwd: string | null) => this.request<Work>("POST", "/api/works", { title, folderId, cwd });
  updateWork = (workId: string, patch: UpdateWorkRequest) => this.request<Work>("PATCH", `/api/works/${workId}`, patch);
  sessionRemoval = (id: string) => this.request<{ reason: string | null; busy: boolean; messages: number; schedules: number }>("GET", "/api/sessions/" + encodeURIComponent(id) + "/removal");
  deleteSession = (id: string) => this.request("DELETE", "/api/sessions/" + encodeURIComponent(id));
  deleteWork = (workId: string) => this.request<{ ok: boolean; preservedPath: string }>("DELETE", `/api/works/${workId}`);
  createWorkspace = (workId: string, cwd: string, label?: string) => this.request<Workspace>("POST", `/api/works/${workId}/workspaces`, { cwd, label });
  updateWorkspace = (id: string, patch: UpdateWorkspaceRequest) => this.request<Workspace>("PATCH", `/api/workspaces/${id}`, patch);
  workspaceRepository = (id: string) => this.request<WorkspaceRepository>("GET", `/api/workspaces/${id}/repository`);
  connectWorktree = (id: string, path: string, expectedHead: string) => this.request<Workspace>("POST", `/api/workspaces/${id}/worktrees`, { path, expectedHead });
  worktreeCreations = (workId: string) => this.request<WorktreeCreation[]>("GET", `/api/works/${workId}/worktree-creations`);
  createWorktreeWorkspace = (workId: string, request: CreateWorktreeWorkspaceRequest) => this.request<WorktreeCreation>("POST", `/api/works/${workId}/worktree-creations`, request);
  cancelWorktreeCreation = (id: string) => this.request<WorktreeCreation>("DELETE", `/api/worktree-creations/${id}`);
  terminals = (workspaceId: string) => this.request<TerminalList>("GET", `/api/workspaces/${workspaceId}/terminals`);
  createTerminal = (workspaceId: string, request: CreateTerminalRequest) => this.request<TerminalSession>("POST", `/api/workspaces/${workspaceId}/terminals`, request);
  /** 0.5.8 54c: what the person allowed this paired device (null on the PC itself: everything). */
  devicePermissions = async (): Promise<import("@workbench/contracts").DevicePermission[] | null> => this.remote ? [...((await this.remote.peer.connect())?.grant.permissions ?? [])] : null;
  terminalCanWrite = async () => this.remote ? !!(await this.remote.peer.connect())?.grant.permissions.includes("terminal") : true;
  terminalOutput = (id: string, cursor = 0, signal?: AbortSignal) => this.request<TerminalOutput>("GET", `/api/terminals/${id}?cursor=${cursor}`, undefined, { signal });
  terminalReplay = (id: string, signal?: AbortSignal) => this.request<import("../../../packages/contracts/src/terminal-runtime.ts").TerminalReplay>("GET", `/api/terminals/${id}/replay`, undefined, { signal });
  terminalSearch = (id: string, query: string) => this.request<import("../../../packages/contracts/src/terminal-runtime.ts").TerminalSearchResult>("GET", `/api/terminals/${id}/search?q=${encodeURIComponent(query)}`);
  terminalInput = (id: string, data: string) => this.request<{ ok: boolean }>("POST", `/api/terminals/${id}/input`, { data });
  resizeTerminal = (id: string, cols: number, rows: number, owner?: import("../../../packages/contracts/src/terminal-runtime.ts").TerminalResizeOwner) => this.request<{ ok: boolean }>("POST", `/api/terminals/${id}/resize`, { cols, rows, ...owner });
  closeTerminal = (id: string) => this.request<TerminalSession>("DELETE", `/api/terminals/${id}`);
  workspaceServices = (workspaceId: string) => this.request<WorkspaceServiceList>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/services`);
  startWorkspaceService = (workspaceId: string, request: WorkspaceServiceStart) => this.request<WorkspaceService>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/services`, request);
  stopWorkspaceService = (id: string, owner: WorkspaceServiceOwner) => this.request<WorkspaceService>("POST", `/api/services/${encodeURIComponent(id)}/stop`, owner);
  deleteWorkspaceService = (id: string) => this.request<{ ok: true }>("DELETE", `/api/services/${encodeURIComponent(id)}`);
  openWorkspaceServicePreview = (id: string) => this.request<import("@workbench/contracts").WorkspaceServicePreview>("POST", `/api/services/${encodeURIComponent(id)}/preview`);
  closeWorkspaceServicePreview = (serviceId: string, previewId: string) => this.request<{ ok: true }>("DELETE", `/api/services/${encodeURIComponent(serviceId)}/preview/${encodeURIComponent(previewId)}`);
  servicePreviewSettings = () => this.request<import("@workbench/contracts").WorkspaceServicePreviewSettings>("GET", "/api/service-preview/settings");
  configureServicePreview = (publicBaseUrl: string | null) => this.request<import("@workbench/contracts").WorkspaceServicePreviewSettings>("PUT", "/api/service-preview/settings", { publicBaseUrl });
  workspaceServiceLogs = (id: string, query: string) => this.request<import("../../../packages/contracts/src/terminal-runtime.ts").TerminalSearchResult>("GET", `/api/services/${encodeURIComponent(id)}/logs?q=${encodeURIComponent(query)}`);
  workspaceServiceProxy = (id: string, path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers); headers.set("authorization", `Bearer ${this.token}`);
    return this.transport(`/api/services/${encodeURIComponent(id)}/proxy?path=${encodeURIComponent(path)}`, { ...init, headers, redirect: "error" });
  };
  workspaceEnvironment = (workId: string) => this.request<WorkspaceEnvironment>("GET", `/api/works/${workId}/environment`);
  saveWorkspaceEnvironment = (workId: string, settings: WorkspaceEnvironment) => this.request<WorkspaceEnvironment>("PUT", `/api/works/${workId}/environment`, { expectedRevision: settings.revision, settings });
  preparationPreview = (workspaceId: string, options: PreparationOptions) => this.request<PreparationPreview>("POST", `/api/workspaces/${workspaceId}/preparations/preview`, options);
  preparations = (workspaceId: string) => this.request<{ jobs: PreparationJob[] }>("GET", `/api/workspaces/${workspaceId}/preparations`).then((result) => result.jobs);
  applyPreparation = (workspaceId: string, request: ApplyPreparationRequest) => this.request<PreparationJob>("POST", `/api/workspaces/${workspaceId}/preparations`, request);
  cancelPreparation = (id: string) => this.request<PreparationJob>("DELETE", `/api/preparations/${id}`);
  scmStatus = (id: string) => this.request<ScmStatus>("GET", `/api/workspaces/${id}/scm`);
  githubBinding = (id: string) => this.request<GitHubBinding>("GET", `/api/workspaces/${id}/scm/github`);
  githubActionContext = (id: string, view: Pick<GitHubView, "id" | "revision">) => this.request<GitHubActionContext>("POST", `/api/workspaces/${id}/scm/github-actions/context`, { id: view.id, revision: view.revision });
  githubTemplates = (id: string, view: Pick<GitHubView, "id" | "revision">) => this.request<GitHubTemplate[]>("POST", `/api/workspaces/${id}/scm/github-actions/templates`, { id: view.id, revision: view.revision });
  githubActionPreview = (id: string, contextId: string, action: GitHubActionInput) => this.request<GitHubActionPreview>("POST", `/api/workspaces/${id}/scm/github-actions/preview`, { contextId, action });
  githubActionStart = (id: string, previewId: string, requestId: string) => this.request<GitHubActionJob>("POST", `/api/workspaces/${id}/scm/github-actions`, { previewId, requestId });
  githubActionJobs = (id: string) => this.request<GitHubActionJob[]>("GET", `/api/workspaces/${id}/scm/github-actions`);
  githubActionJob = (id: string, jobId: string, reconcile = false) => this.request<GitHubActionJob>("GET", `/api/workspaces/${id}/scm/github-actions/${jobId}${reconcile ? "?reconcile=true" : ""}`);
  githubRecoveryPreview = (id: string, jobId: string, contextId: string) => this.request<GitHubRecoveryPreview>("POST", `/api/workspaces/${id}/scm/github-actions/${jobId}/recovery-preview`, { contextId });
  githubRecoveryAcknowledge = (id: string, jobId: string, previewId: string) => this.request<GitHubActionJob>("POST", `/api/workspaces/${id}/scm/github-actions/${jobId}/recovery`, { previewId });
  githubDraft = (id: string, contextId: string) => this.request<GitHubDraft>("POST", `/api/workspaces/${id}/scm/github-actions/draft`, { contextId });
  githubDraftSave = (id: string, contextId: string, draft: GitHubDraft) => this.request<GitHubDraft>("PUT", `/api/workspaces/${id}/scm/github-actions/draft`, { contextId, draft });
  githubDiscussion = (id: string, view: Pick<GitHubView, "id" | "revision">) => this.request<GitHubDiscussionView>("POST", `/api/workspaces/${id}/scm/github-discussion`, { id: view.id, revision: view.revision });
  githubDiscussionDraft = (id: string, discussionId: string) => this.request<GitHubDiscussionDraft>("POST", `/api/workspaces/${id}/scm/github-discussion/draft`, { id: discussionId });
  githubDiscussionDraftSave = (id: string, discussionId: string, draft: GitHubDiscussionDraft) => this.request<GitHubDiscussionDraft>("PUT", `/api/workspaces/${id}/scm/github-discussion/draft`, { id: discussionId, draft });
  githubFeedback = (id: string) => this.request<GitHubFeedbackList>("GET", `/api/workspaces/${id}/scm/github-feedback`);
  githubFeedbackSend = (id: string, request: GitHubFeedbackRequest) => this.request<GitHubFeedbackBatch>("POST", `/api/workspaces/${id}/scm/github-feedback`, request);
  githubLoad = (id: string, selection: GitHubSelection) => this.request<GitHubView>("POST", `/api/workspaces/${id}/scm/github`, selection);
  githubCheck = (id: string, view: Pick<GitHubView, "id" | "revision">, item: string) => this.request<GitHubCheckDetails>("POST", `/api/workspaces/${id}/scm/github/check`, { id: view.id, revision: view.revision, item });
  githubLog = (id: string, view: Pick<GitHubView, "id" | "revision">, item: string) => this.request<GitHubLog>("POST", `/api/workspaces/${id}/scm/github/log`, { id: view.id, revision: view.revision, item });
  scmReviews = (id: string, snapshot?: string) => this.request<ScmReviewList>("GET", `/api/workspaces/${id}/scm/reviews${snapshot ? `?snapshot=${encodeURIComponent(snapshot)}` : ""}`);
  createScmReview = (id: string, value: ScmReviewCreate) => this.request<ScmReviewNote>("POST", `/api/workspaces/${id}/scm/reviews`, value);
  editScmReview = (id: string, noteId: string, value: ScmReviewEdit) => this.request<ScmReviewNote>("PATCH", `/api/workspaces/${id}/scm/reviews/${noteId}`, value);
  sendScmReviews = (id: string, value: ScmReviewBatchRequest) => this.request<ScmReviewBatch>("POST", `/api/workspaces/${id}/scm/review-batches`, value);
  scmCompare = (id: string, request: ScmComparisonRequest) => this.request<ScmComparison>("POST", `/api/workspaces/${id}/scm/compare`, request);
  scmCompareDiff = (id: string, comparison: Pick<ScmComparison, "id" | "revision">, path: string) => this.request<ScmComparisonDiff>("POST", `/api/workspaces/${id}/scm/compare-diff`, { ...comparison, path });
  scmComparisonPreferences = async (id: string) => {
    // Reopening a view waits for its preceding saves, even when the old component unmounted.
    await this.scmPreferenceWrites.get(id)?.catch(() => undefined);
    return this.request<{ preferences: ScmComparisonPreferences | null }>("GET", `/api/workspaces/${id}/scm/compare-preferences`).then((value) => value.preferences);
  };
  saveScmComparisonPreferences = (id: string, preferences: ScmComparisonPreferences) => {
    const done = (this.scmPreferenceWrites.get(id) ?? Promise.resolve()).catch(() => undefined).then(() => this.request<{ preferences: ScmComparisonPreferences }>("PUT", `/api/workspaces/${id}/scm/compare-preferences`, preferences)).then((value) => value.preferences).finally(() => { if (this.scmPreferenceWrites.get(id) === done) this.scmPreferenceWrites.delete(id); });
    this.scmPreferenceWrites.set(id, done); return done;
  };
  scmDiff = (id: string, path: string, area: ScmArea, expectedRevision: string) => this.request<ScmDiff>("POST", `/api/workspaces/${id}/scm/diff`, { path, area, expectedRevision });
  scmConflict = (id: string, path: string, expectedRevision: string) => this.request<ScmConflict>("POST", `/api/workspaces/${id}/scm/conflict`, { path, expectedRevision });
  scmJobs = (id: string) => this.request<{ jobs: ScmJob[] }>("GET", `/api/workspaces/${id}/scm/jobs`).then((result) => result.jobs);
  startScm = (id: string, request: ScmRequest) => this.request<ScmJob>("POST", `/api/workspaces/${id}/scm/jobs`, request);
  interruptScm = (id: string) => this.request<ScmJob>("DELETE", `/api/scm-jobs/${id}`);
  scmRemotes = (id: string) => this.request<ScmRemoteInventory>("GET", `/api/workspaces/${id}/scm/remotes`);
  scmPushPreview = (id: string, request: ScmRemoteRequest) => this.request<ScmPushPreview>("POST", `/api/workspaces/${id}/scm/push-preview`, request);
  createSession = (workId: string, provider: Provider, options?: { workspaceId?: string; purpose?: string; model?: string | null; effort?: string | null; browser?: boolean; worktree?: boolean }) =>
    this.request<Session>("POST", `/api/works/${workId}/sessions`, { provider, ...options });
  updateSession = (sessionId: string, patch: UpdateSessionRequest) => this.request<Session>("PATCH", `/api/sessions/${sessionId}`, patch);
  /** A new Markdown page in the work folder. */
  createPage = (workId: string, name = "", workspaceId?: string) => this.request<Artifact>("POST", `/api/works/${workId}/pages`, { name, workspaceId });
  /** "가져오기": conversations an engine keeps on this computer, and continuing one here. */
  importCandidates = (provider: Provider, query: string) =>
    this.request<{ candidates: ImportCandidate[] }>("GET", `/api/import?${new URLSearchParams({ provider, q: query })}`).then((result) => result.candidates);
  importSession = (request: ImportRequest) => this.request<Session>("POST", "/api/import", request);
  /** "격리 사본": what a worktree session changed, applying it to the original, or throwing it away. */
  worktreeChanges = (sessionId: string) => this.request<WorktreeChanges>("GET", `/api/sessions/${sessionId}/worktree`);
  applyWorktree = (sessionId: string) => this.request<{ ok: boolean }>("POST", `/api/sessions/${sessionId}/worktree/apply`);
  discardWorktree = (sessionId: string) => this.request<{ ok: boolean }>("POST", `/api/sessions/${sessionId}/worktree/discard`);
  /** "예약 작업": requests a session gets at set times. */
  createSchedule = (request: CreateScheduleRequest) => this.request<Schedule>("POST", "/api/schedules", request);
  scheduleHistory = (id: string) => this.request<{ occurrences: import("@workbench/contracts").ScheduleOccurrence[] }>("GET", `/api/schedules/${encodeURIComponent(id)}/history`);
  reconcileSchedule = (id: string, occurrenceId: string) => this.request<import("@workbench/contracts").ScheduleOccurrence>("POST", `/api/schedules/${encodeURIComponent(id)}/history/${encodeURIComponent(occurrenceId)}/reconcile`);
  updateSchedule = (id: string, patch: { enabled: boolean }) => this.request<Schedule>("PATCH", `/api/schedules/${encodeURIComponent(id)}`, patch);
  removeSchedule = (id: string) => this.request<{ ok: boolean }>("DELETE", `/api/schedules/${encodeURIComponent(id)}`);
  /** "이 요청 전으로": a new session with the conversation up to that request. */
  forkBefore = (sessionId: string, itemId: string) => this.request<ForkResult>("POST", `/api/sessions/${sessionId}/fork`, { itemId });
  /** "/" in the input: the session engine's commands and skills. */
  commands = (sessionId: string) => this.request<{ commands: EngineCommand[] }>("GET", `/api/sessions/${sessionId}/commands`);
  /** Compact the conversation now (the engine also does so on its own when the context is full). */
  compact = (sessionId: string) => this.request<{ ok: boolean }>("POST", `/api/sessions/${sessionId}/compact`);
  send = (
    sessionId: string,
    requestId: string,
    text: string,
    refs: DocRef[] = [],
    create: CreateTarget | null = null,
    mode: "auto" | "steer" | "queue" | "interrupt" = "auto",
    attachments: Attachment[] = [],
    plan = false,
    extra: { omitChanges?: string[]; notes?: string[] } = {},
  ) => this.request<SendResult>("POST", `/api/sessions/${sessionId}/messages`, { requestId, text, refs, create, mode, attachments, plan, ...extra });
  /** A work as a project note (project.ts): the page, writes to the note (each undoable), the stages. */
  projects = () => this.request<ProjectSummary[]>("GET", "/api/projects/");
  project = (workId: string) => this.request<ProjectPage>("GET", `/api/projects/${encodeURIComponent(workId)}`);
  projectEvents = (workId: string) => this.request<ProjectEvent[]>("GET", `/api/projects/${encodeURIComponent(workId)}/events`);
  /** `baseRevision`: the note's revision the person saw; a change to this key since is refused (409), to another key re-applied. */
  /**
   * `baseRevision`: the note's revision the page showed (null: no file); any change since refuses the
   * write (409). `change`: one list item added, removed or renamed (instead of `values`).
   */
  setProjectProperty = (workId: string, key: string, values: string[] | null, type?: PropertyType, baseRevision?: number | null, change?: { add?: string; remove?: string; rename?: [string, string] }) =>
    this.request<ProjectWrite>("PUT", `/api/projects/${encodeURIComponent(workId)}/property`, { key, values, ...(type ? { type } : {}), ...(baseRevision !== undefined ? { baseRevision } : {}), ...(change ? { change } : {}) });
  propertyTemplate = () => this.request<PropertyField[]>("GET", "/api/projects/template");
  savePropertyTemplate = (fields: PropertyField[] | null) => this.request<PropertyField[]>("PUT", "/api/projects/template", fields === null ? { reset: true } : { fields });
  importPropertyTemplate = (markdown: string) => this.request<PropertyField[]>("POST", "/api/projects/template/import", { markdown });
  folderNoteTemplate = (folderId: string) => this.request<FolderNoteTemplate>("GET", `/api/projects/folder-templates/${encodeURIComponent(folderId)}`);
  exportBase = (path: string, source: string) => this.request<{ path: string }>("POST", "/api/projects/bases/export", { path, source });
  saveFolderNoteTemplate = (folderId: string, markdown: string | null) => this.request<FolderNoteTemplate>("PUT", `/api/projects/folder-templates/${encodeURIComponent(folderId)}`, { markdown });
  initializeProjectNote = (workId: string) => this.request<ProjectWrite>("POST", `/api/projects/${encodeURIComponent(workId)}/initialize-note`, {});
  setPropertyType = (key: string, type: PropertyType) => this.request<Record<string, PropertyType>>("PUT", "/api/projects/types", { key, type });
  setProjectStage = (workId: string, stage: string | null, baseRevision?: number | null) => this.request<ProjectWrite>("PUT", `/api/projects/${encodeURIComponent(workId)}/stage`, { stage, ...(baseRevision !== undefined ? { baseRevision } : {}) });
  addProjectEntry = (workId: string, entry: ProjectEntryRequest) => this.request<ProjectWrite>("POST", `/api/projects/${encodeURIComponent(workId)}/entries`, entry);
  /** `text`: the question as the person saw it (found again when lines moved since). */
  setProjectQuestion = (workId: string, line: number, done: boolean, baseRevision: number | null, text?: string) => this.request<ProjectWrite>("PUT", `/api/projects/${encodeURIComponent(workId)}/entries/${line}`, { done, baseRevision, ...(text !== undefined ? { text } : {}) });
  /** One run of the note's words: only start..end changes, and only while it still reads `expected`. */
  setProjectRun = (workId: string, run: { index: number; expected: string; text: string }, baseRevision: number | null) => this.request<ProjectWrite>("PUT", `/api/projects/${encodeURIComponent(workId)}/run`, { ...run, baseRevision });
  /** The whole note file ("원문 전체"); refused when its front matter would not read. */
  setProjectSource = (workId: string, text: string, baseRevision: number | null) => this.request<ProjectWrite>("PUT", `/api/projects/${encodeURIComponent(workId)}/source`, { text, baseRevision });
  /** Put an earlier revision of the note back (the last readable one), whoever changed it since. */
  revertProjectNoteTo = (workId: string, revision: number, baseRevision: number | null) => this.request<ProjectWrite>("POST", `/api/projects/${encodeURIComponent(workId)}/revert`, { revision, baseRevision });
  setProjectBody = (workId: string, body: string, baseRevision: number | null) => this.request<ProjectWrite>("PUT", `/api/projects/${encodeURIComponent(workId)}/body`, { body, baseRevision });
  /** Undo a write; `baseRevision`: the revision that write made (the page then showing). */
  undoProject = (workId: string, token: string, baseRevision?: number | null) => this.request<ProjectPage>("POST", `/api/projects/${encodeURIComponent(workId)}/undo`, { token, ...(baseRevision !== undefined ? { baseRevision } : {}) });
  /** Put back the note before an engine's change, from the revision the page shows. */
  revertProjectNote = (workId: string, baseRevision: number | null) => this.request<ProjectWrite>("POST", `/api/projects/${encodeURIComponent(workId)}/revert`, { baseRevision });
  projectStages = () => this.request<ProjectStage[]>("GET", "/api/projects/stages");
  vaultTags = () => this.request<{ tag: string; count: number }[]>("GET", "/api/pkm/tags");
  setProjectStages = (stages: ProjectStage[]) => this.request<ProjectStage[]>("PUT", "/api/projects/stages", { stages });
  /** "알릴 변경": what the next request of a session will be told changed since its last one. */
  changes = (sessionId: string) => this.request<ChangeLine[]>("GET", `/api/projects/changes?${new URLSearchParams({ sessionId })}`);
  /** A pasted or dropped file, kept by the gateway until a request names it. */
  /** 작업 폴더 바꾸기: `moved` — this conversation now works there; otherwise `session` is a new conversation there (the PC only). */
  sessionFolder = (sessionId: string, cwd: string) => this.request<{ session: Session; moved: boolean }>("POST", `/api/sessions/${sessionId}/folder`, { cwd });
  /** A file dropped from the PC's file manager by its path (a file:// list without the file's bytes). */
  attachLocalFile = (path: string) => this.request<Attachment>("POST", "/api/attachments/local", { path });
  async uploadAttachment(file: File, workId?: string): Promise<Attachment> {
    if (this.remote && !workId) throw new Error("파일을 첨부할 프로젝트를 확인할 수 없습니다.");
    const response = await this.transport("/api/attachments", {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name || "붙여넣은 이미지.png"), ...(workId ? { "x-workbench-work": workId } : {}) },
      body: file,
    });
    const json = (await response.json().catch(() => ({ code: "invalid_response", message: response.statusText }))) as Attachment & ApiError;
    if (!response.ok) throw new ApiRequestError(response.status, json);
    return json;
  }
  /** Requests waiting for the turn to end: send now (steer when possible), change, or drop. */
  /** 「지금 끼어들기」 / 「지금 보내기」, or 「멈추고 바로 보내기」 with `interrupt` (0.6.4 K2). */
  sendQueued = (sessionId: string, queuedId: string, mode: "steer" | "interrupt" = "steer") =>
    this.request<SendResult>("POST", `/api/sessions/${sessionId}/queue/${encodeURIComponent(queuedId)}/send`, mode === "interrupt" ? { mode } : undefined);
  updateQueued = (sessionId: string, queuedId: string, text: string) => this.request<Session>("PATCH", `/api/sessions/${sessionId}/queue/${encodeURIComponent(queuedId)}`, { text });
  cancelQueued = (sessionId: string, queuedId: string) => this.request<Session>("DELETE", `/api/sessions/${sessionId}/queue/${encodeURIComponent(queuedId)}`);
  /** "그림": draw with GPT Image through Codex; the picture comes back as a card in this conversation. */
  draw = (sessionId: string, request: DrawRequest) => this.request<DrawResult>("POST", `/api/sessions/${sessionId}/images`, request);
  // 0.6.3 D: 문서 / AI 작업 산출물 — the person moves documents, clears work files at once, sorts piled-up documents.
  setShelf = (ids: string[], place: import("@workbench/contracts").ShelfPlace) => this.request<{ artifacts: import("@workbench/contracts").Artifact[] }>("POST", "/api/shelf", { ids, place });
  clearWorkFiles = (body: { workId: string; action: "unlisted" | "trash"; olderThanDays?: number | null; ids?: string[] | null }) => this.request<import("@workbench/contracts").WorkFilesCleared>("POST", "/api/shelf/clear", body);
  docSortPreview = (scope: import("@workbench/contracts").DocSortScope) => this.request<import("@workbench/contracts").DocSortPreview>("POST", "/api/doc-sort/preview", { scope });
  docSortApply = (scope: import("@workbench/contracts").DocSortScope, flip: import("@workbench/contracts").ShelfReason[]) => this.request<{ changed: number }>("POST", "/api/doc-sort/apply", { scope, flip });
  docSortUndo = () => this.request<{ restored: number }>("POST", "/api/doc-sort/undo");
  docSortHint = () => this.request<{ docs: number; work: number; show: boolean }>("GET", "/api/doc-sort/hint");
  dismissDocSortHint = () => this.request<{ docs: number; work: number; show: boolean }>("POST", "/api/doc-sort/hint/dismiss");
  handoff = (request: { requestId: string; sourceSessionId: string; targetSessionId: string; text: string; refs: DocRef[]; attachments?: Attachment[] }) =>
    this.request<Handoff>("POST", "/api/handoffs", request);
  /** "다시 보내기": a request the other session did not answer, sent again as a new one. */
  resendHandoff = (handoffId: string, requestId: string) => this.request<Handoff>("POST", `/api/handoffs/${encodeURIComponent(handoffId)}/resend`, { requestId });
  /** "세션 잇기": start, pause, go on, cut, one more round; what was exchanged, as turns or Markdown. */
  startLink = (request: StartLinkRequest) => this.request<SessionLink>("POST", "/api/links", request);
  pauseLink = (linkId: string) => this.request<SessionLink>("POST", `/api/links/${linkId}/pause`);
  resumeLink = (linkId: string) => this.request<SessionLink>("POST", `/api/links/${linkId}/resume`);
  stopLink = (linkId: string) => this.request<SessionLink>("POST", `/api/links/${linkId}/stop`);
  extendLink = (linkId: string) => this.request<SessionLink>("POST", `/api/links/${linkId}/extend`);
  linkTurns = (linkId: string) => this.request<{ link: SessionLink; turns: LinkTurn[] }>("GET", `/api/links/${linkId}/turns`);
  exportLink = (linkId: string, request: ExportMarkdownRequest) => this.request<ExportMarkdownResult>("POST", `/api/links/${linkId}/export`, request);
  openFile = (workId: string, path: string, workspaceId?: string, sessionId?: string) => this.request<Artifact>("POST", `/api/works/${workId}/artifacts`, { path, workspaceId, sessionId });
  officeCliInput = () => this.request<{ path: string }>("POST", "/api/office-cli/input");
  createOfficeDocument = (workId: string, request: NewOfficeDocument) => this.request<Artifact>("POST", `/api/works/${workId}/office-documents`, request).then((made) => { if (made?.id) markNewDocument(made.id); return made; });
  createDesign = (workId: string, name: string, preset: string, workspaceId?: string) => this.request<Artifact>("POST", `/api/works/${workId}/designs`, { name, preset, workspaceId });
  officePages = (artifactId: string, revision: number) =>
    this.request<{ revision: number; pages: { page: number; width: number; height: number }[] }>("GET", `/api/artifacts/${artifactId}/office-pages?revision=${revision}`);
  proposalOfficePages = (proposalId: string, side: "base" | "proposed") =>
    this.request<{ side: string; pages: { page: number; width: number; height: number }[] }>("GET", `/api/proposals/${proposalId}/office-pages?side=${side}`);
  openExternal = (artifactId: string, target: "ieum" | "default" = "ieum") => this.request<{ app: string }>("POST", `/api/artifacts/${artifactId}/open-external`, { target });
  /** "삭제": to the app's trash (or off the list for a file the app does not manage). `stop`: its AI and proposals were named and may stop. */
  /** The action the person chose: "unlisted" (목록에서 빼기, file untouched) or "trash" (휴지통으로 옮기기). Done exactly, or refused. */
  forgetDocument = (id: string) => this.request("DELETE", "/api/artifacts/" + encodeURIComponent(id) + "/registration");
  removeDocument = (artifactId: string, action: "trash" | "unlisted" | "system-trash") => this.request<Artifact>("POST", `/api/artifacts/${artifactId}/remove`, { action });
  /** What can be done with a document now, as the gateway decides it. */
  documentRemoval = (artifactId: string) => this.request<DocumentRemovalPlan>("GET", `/api/artifacts/${artifactId}/removal`);
  /** 이름 바꾸기: the file renamed inside its folder (same extension); refused with a plain line. Undo = renaming back. */
  hangulChoices = () => this.request<HangulChoices>("GET", "/api/hangul-convert/choices");
  registerHangulTemplate = (path: string) => this.request<HangulChoices>("POST", "/api/hangul-templates", { path });
  /** "문서 불러오기…": files from the native chooser, copied into the project folder (never moved). */
  importDocuments = (workId: string, paths: string[]) => this.request<{ files: ImportedFile[] }>("POST", `/api/works/${workId}/import-documents`, { paths });
  /** A file dropped from the computer onto the document list: its bytes, written into the project folder. */
  async importUpload(workId: string, file: File): Promise<{ files: ImportedFile[] }> {
    const response = await this.transport(`/api/works/${workId}/import-upload`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(file.name) },
      body: file,
    });
    const json = (await response.json().catch(() => ({ code: "invalid_response", message: response.statusText }))) as { files: ImportedFile[] } & ApiError;
    if (!response.ok) throw new ApiRequestError(response.status, json);
    return json;
  }
  /** "Markdown 문서로 변환" of a listed document (or of a project file that is not one, by path). */
  convertToMarkdown = (target: { artifactId: string } | { workId: string; path: string }, options: ConvertOptions) =>
    "artifactId" in target ? this.request<Converted>("POST", `/api/artifacts/${target.artifactId}/convert-to-markdown`, options)
      : this.request<Converted>("POST", `/api/works/${target.workId}/convert-to-markdown`, { ...options, path: target.path });
  /** "한글 문서로 내보내기…": a NEW .hwpx/.hwp/.docx beside the Markdown document. */
  exportHangul = (artifactId: string, options: { format: "hwpx" | "hwp" | "docx"; template: string; name?: string; date?: string }) => this.request<ExportedHangul>("POST", `/api/artifacts/${artifactId}/export-hangul`, options);
  /** "변환해서 열기" of a .doc/.ppt/.ods: a NEW .docx/.pptx/.xlsx beside it, and the one line on what did not come along. */
  openConverted = (artifactId: string) => this.request<{ artifact: Artifact; line: string }>("POST", `/api/artifacts/${artifactId}/open-converted`, {});
  /**
   * "한글 문서로 내보내기" of a Word document, step 1: the ledger (nothing written). `editor`: the open editor's
   * document as it is now (with unsaved edits); absent: the recorded revision.
   */
  async prepareWordHangul(artifactId: string, options: { format: "hwpx" | "hwp"; name?: string; passwordSet?: boolean }, editor?: ArrayBuffer): Promise<WordHangulPlan> {
    if (!editor) return this.request<WordHangulPlan>("POST", `/api/artifacts/${artifactId}/word-to-hangul`, options);
    const query = new URLSearchParams({ format: options.format, ...(options.name ? { name: options.name } : {}), ...(options.passwordSet ? { passwordSet: "1" } : {}) });
    const response = await this.transport(`/api/artifacts/${artifactId}/word-to-hangul?${query}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/octet-stream" },
      body: editor,
    });
    const json = (await response.json().catch(() => ({ code: "invalid_response", message: response.statusText }))) as WordHangulPlan & ApiError;
    if (!response.ok) throw new ApiRequestError(response.status, json);
    return json;
  }
  /** Step 2, after 저장: the NEW .hwpx/.hwp beside the Word document. */
  commitWordHangul = (artifactId: string, ticket: string) => this.request<{ artifact: Artifact }>("POST", `/api/artifacts/${artifactId}/word-to-hangul/commit`, { ticket });
  renameDocument = (artifactId: string, name: string) => this.request<{ artifact: Artifact; noteLinks: number; notice?: string }>("POST", `/api/artifacts/${artifactId}/rename`, { name });
  restoreDocument = (artifactId: string) => this.request<Artifact>("POST", `/api/artifacts/${artifactId}/restore`, {});
  /** "다른 곳에 저장" of a deleted project's trashed document: a copy, never over a file; the record stays. */
  saveDocumentCopy = (artifactId: string, to: string) => this.request<{ path: string }>("POST", `/api/artifacts/${artifactId}/save-copy`, { to });
  /** The trash file of a deleted project's document (to save it from a browser). */
  async trashFile(artifactId: string): Promise<Blob> {
    const response = await this.transport(`/api/artifacts/${artifactId}/trash-file`, { headers: { authorization: `Bearer ${this.token}` } });
    if (!response.ok) throw new ApiRequestError(response.status, { code: "trash_file", message: response.statusText });
    return response.blob();
  }
  purgeDocument = (artifactId: string) => this.request<{ ok: true }>("DELETE", `/api/artifacts/${artifactId}`);
  documentSession = (artifactId: string, parentSessionId: string | null, fresh = false, provider?: Provider) => this.request<Session>("POST", `/api/artifacts/${artifactId}/document-session`, { parentSessionId, fresh, provider });
  refreshTools = () => this.request<DocumentTools>("POST", "/api/tools/refresh");
  /** Bound transport waits without retrying mutations. Unknown outcomes use their durable receipt. */
  private async browserRequest<T>(method: string, path: string, body?: unknown, timeout = 10000): Promise<T> {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout);
    try { return await this.request<T>(method, path, body, { signal: controller.signal }); }
    finally { clearTimeout(timer); }
  }
  sharedBrowser = {
    list: () => this.browserRequest<BrowserList>("GET", "/api/browser/pages"),
    profile: (name: string) => this.browserRequest<BrowserProfile>("POST", "/api/browser/profiles", { name }),
    create: (input: BrowserPageCreate) => this.browserRequest<BrowserPage>("POST", "/api/browser/pages", input),
    restore: (pageId: string, driverId: string) => this.browserRequest<BrowserPage>("POST", `/api/browser/pages/${encodeURIComponent(pageId)}/restore`, { driverId }),
    close: (pageId: string) => this.browserRequest<BrowserPage>("POST", `/api/browser/pages/${encodeURIComponent(pageId)}/close`),
    /** Tab sleep: the gateway keeps the page's record and lets its native page go (refused while an AI is using it). */
    rest: (pageId: string) => this.browserRequest<BrowserPage>("POST", `/api/browser/pages/${encodeURIComponent(pageId)}/rest`),
    /** Skin 2 · B: 다시 열기 (a page whose tab was closed) and 목록에서 지우기. */
    reopen: (pageId: string, driverId: string) => this.browserRequest<BrowserPage>("POST", `/api/browser/pages/${encodeURIComponent(pageId)}/reopen`, { driverId }),
    forget: (pageId: string) => this.browserRequest<BrowserPage>("POST", `/api/browser/pages/${encodeURIComponent(pageId)}/forget`),
    session: (pageId: string, parentSessionId: string | null, provider?: Provider) => this.browserRequest<Session>("POST", `/api/browser/pages/${encodeURIComponent(pageId)}/session`, { parentSessionId, provider }),
    control: (pageId: string, owner: string, expectedGeneration: number) => this.browserRequest<BrowserPage>("POST", `/api/browser/pages/${encodeURIComponent(pageId)}/control`, { owner, expectedGeneration }, 30000),
    action: (pageId: string, requestId: string, action: BrowserAction, expected?: BrowserObservation) => this.browserRequest<BrowserJobResult>("POST", `/api/browser/pages/${encodeURIComponent(pageId)}/action`, { requestId, action, expected }, 30000),
    receipt: (id: string) => this.browserRequest<{ status: "queued" | "dispatched" | "completed" | "rejected" | "outcome_unknown"; result: BrowserJobResult | null } | null>("GET", `/api/browser/jobs/${encodeURIComponent(id)}`),
    poll: (input: BrowserDriverPoll) => this.browserRequest<BrowserDriverReply>("POST", "/api/browser/driver/poll", input, 8000),
  };
  /** Legacy engine setup stays independent of the shared native web tabs. */
  browser = {
    engine: (engine: "lightpanda" | "chromium") => this.request<AgentBrowserStatus>("POST", "/api/agent-browser/engine", { engine }),
    install: () => this.request<AgentBrowserStatus>("POST", "/api/agent-browser/install"),
    login: (url: string | null) => this.request<AgentBrowserStatus>("POST", "/api/agent-browser/login", { url }),
    closeLogin: () => this.request<AgentBrowserStatus>("POST", "/api/agent-browser/login/close"),
    focus: () => this.request<{ ok: boolean; message: string }>("POST", "/api/agent-browser/focus"),
    pause: (sessionId: string, paused: boolean) => this.request<AgentBrowserStatus>("POST", "/api/agent-browser/pause", { sessionId, paused }),
  };
  installIeumOffice = () => this.request<DocumentTools>("POST", "/api/tools/ieumoffice/install");
  // 0.6.2 D·F: 설정 › 연결, the key button and the first-run question (connections-http.ts on the gateway).
  /** `opened`: the page, the key button or the question just opened — the gateway may read state (at most once a minute). */
  connections = (opened = false) => this.request<import("@workbench/contracts").ConnectionsView>("GET", `/api/connections${opened ? "?read=open" : ""}`);
  checkConnections = () => this.request<import("@workbench/contracts").ConnectionsView>("POST", "/api/connections/check", {});
  answerConnections = (answer: import("@workbench/contracts").PersonalAnswer, picks?: import("@workbench/contracts").PersonalPicks) => this.request<import("@workbench/contracts").ConnectionsView>("POST", "/api/connections/answer", { answer, ...(picks ? { picks } : {}) });
  switchConnection = (body: { provider: Provider; name?: string; on: boolean; hooks?: boolean }) => this.request<import("@workbench/contracts").ConnectionsView>("POST", "/api/connections/switch", body);
  connect = (provider: Provider, name: string) => this.request<import("@workbench/contracts").ConnectStart>("POST", "/api/connections/connect", { provider, name });
  connectionCatalog = () => this.request<import("@workbench/contracts").CatalogService[]>("GET", "/api/connections/catalog");
  startCatalog = (service: string, provider: Provider) => this.request<import("@workbench/contracts").ConnectStart>("POST", "/api/connections/catalog", { service, provider });
  previewAddServer = (name: string, url: string, engines: Provider[]) => this.request<{ commands: import("@workbench/contracts").AddCommand[] }>("POST", "/api/connections/add/preview", { name, url, engines });
  addServer = (name: string, url: string, engines: Provider[]) => this.request<{ results: import("@workbench/contracts").AddResult[] }>("POST", "/api/connections/add", { name, url, engines });
  integrations = () => this.request<IntegrationsView>("GET", "/api/integrations");
  copyMcp = (name: string, to: "claude" | "codex") => this.request<IntegrationsView>("POST", "/api/integrations/mcp/copy", { name, to });
  copySkill = (name: string, to: "claude" | "codex") => this.request<IntegrationsView>("POST", "/api/integrations/skills/copy", { name, to });
  installIeumSkill = (to: "claude" | "codex") => this.request<IntegrationsView>("POST", "/api/integrations/ieum-skill", { to });
  artifactText = (artifactId: string, revision?: number) =>
    this.request<{ artifact: Artifact; revision: number; text: string; editable: boolean; view: boolean }>(
      "GET",
      `/api/artifacts/${artifactId}/text${revision ? `?revision=${revision}` : ""}`,
    );
  saveArtifact = (artifactId: string, expectedRevision: number, text: string) =>
    this.request<Artifact>("PUT", `/api/artifacts/${artifactId}/text`, { expectedRevision, text });
  pages = (artifactId: string, revision?: number) =>
    this.request<{ revision: number; pages: { page: number; width: number; height: number; svg: string }[] }>(
      "GET",
      `/api/artifacts/${artifactId}/pages${revision ? `?revision=${revision}` : ""}`,
    );
  revisions = (artifactId: string) => this.request<ArtifactRevision[]>("GET", `/api/artifacts/${artifactId}/revisions`);
  /** Turns and revisions in `[since, until)`, or since a time (home "흐름"). */
  /** 활동 › 기록: one page, newest first (`before`: the previous page's `next`). */
  history = (query: { before?: string | null; limit?: number; workId?: string | null; filter?: HistoryFilter }) => {
    const params = new URLSearchParams();
    if (query.before) params.set("before", query.before);
    if (query.limit) params.set("limit", String(query.limit));
    if (query.workId) params.set("workId", query.workId);
    if (query.filter && query.filter !== "all") params.set("filter", query.filter);
    const search = params.toString();
    return this.request<HistoryPage>("GET", `/api/activity/history${search ? `?${search}` : ""}`);
  };
  timeline = (since: number, until?: number) =>
    this.request<Timeline>("GET", `/api/views/timeline?since=${Math.floor(since)}${until === undefined ? "" : `&until=${Math.floor(until)}`}`);
  /** Calendar feeds on home "흐름" (never their addresses) and the events of a window. */
  calendarFeeds = () => this.request<{ feeds: CalendarFeedView[] }>("GET", "/api/calendar/feeds");
  addCalendarFeed = (input: CalendarFeedInput) => this.request<CalendarFeedView>("POST", "/api/calendar/feeds", input);
  updateCalendarFeed = (id: string, input: CalendarFeedInput) => this.request<CalendarFeedView>("PATCH", `/api/calendar/feeds/${encodeURIComponent(id)}`, input);
  removeCalendarFeed = (id: string) => this.request<{ feeds: CalendarFeedView[] }>("DELETE", `/api/calendar/feeds/${encodeURIComponent(id)}`);
  refreshCalendarFeed = (id: string) => this.request<CalendarFeedView>("POST", `/api/calendar/feeds/${encodeURIComponent(id)}/refresh`);
  calendarEvents = (since: number, until: number, zone: string, refresh = false) =>
    this.request<CalendarEventsView>("GET", `/api/calendar/events?${new URLSearchParams({ since: String(Math.floor(since)), until: String(Math.floor(until)), tz: zone, ...(refresh ? { refresh: "1" } : {}) })}`);
  adoptDisk = (artifactId: string) => this.request<Artifact>("POST", `/api/artifacts/${artifactId}/adopt-disk`);
  editorGrant = (artifactId: string) => this.request<EditorGrant>("POST", `/api/artifacts/${artifactId}/editor`);
  officeReferences = <T>(artifactId: string, token: string, action: string, input: Record<string, unknown> = {}) => this.request<T>("POST", `/api/artifacts/${artifactId}/office-references`, { ...input, token, action });
  officeSkills = <T>(artifactId: string, token: string, action: string, input: Record<string, unknown>) => this.request<T>("POST", `/api/artifacts/${artifactId}/office-skills`, { token, action, input });
  officeWiki = <T>(artifactId: string, token: string, action: string, input: Record<string, unknown>) => this.request<T>("POST", `/api/artifacts/${artifactId}/office-wiki`, { token, action, input });
  knowledgeLibrary = () => this.request<KnowledgeLibrary>("GET", "/api/office-knowledge");
  knowledgeAction = <T>(action: string, input: Record<string, unknown>) => this.request<T>("POST", "/api/office-knowledge", { action, input });
  openKnowledge = (artifactId: string, token: string, path: string) => this.request<{ artifactId: string } & Pick<Artifact, "workId" | "workspaceId">>("POST", `/api/artifacts/${artifactId}/office-knowledge-open`, { token, path });
  closeOfficePreview = (artifactId: string) => this.request<{ ok: boolean }>("POST", `/api/artifacts/${artifactId}/office-preview-close`);
  async uploadOfficeReference(artifactId: string, token: string, file: File) {
    const response = await this.transport(`/api/artifacts/${artifactId}/office-reference-upload`, {
      method: "POST", headers: { authorization: `Bearer ${this.token}`, ...this.editorHeaders(), "x-office-token": token, "x-file-name": encodeURIComponent(file.name), "content-type": "application/octet-stream" }, body: file,
    });
    const result = await response.json() as { accepted: import("../../../packages/contracts/src/office-references.ts").OfficeAttachment[]; rejected: string[] } & ApiError;
    if (!response.ok) throw new ApiRequestError(response.status, result);
    return result;
  }
  revert = (artifactId: string, toRevision: number) => this.request<Artifact>("POST", `/api/artifacts/${artifactId}/revert`, { toRevision });
  previewUrl = (artifactId: string, revision?: number) =>
    this.request<{ url: string; revision: number }>("POST", `/api/artifacts/${artifactId}/preview${revision ? `?revision=${revision}` : ""}`);
  editPdf = (artifactId: string, edit: { rotate?: { pages: number[]; degrees: number }[]; delete?: number[] }) =>
    this.request<Artifact>("POST", `/api/artifacts/${artifactId}/pdf-edit`, edit);
  proposal = (proposalId: string) =>
    this.request<{ proposal: Proposal; artifact: Artifact; base: string; proposed: string; current: string; merge?: import("@workbench/contracts").ProposalMergePreview }>("GET", `/api/proposals/${proposalId}`);
  applyProposal = (proposalId: string) => this.request<{ proposal: Proposal; artifact: Artifact }>("POST", `/api/proposals/${proposalId}/apply`);
  mergeProposal = (id: string, input: { revision: number; fingerprint: string; choices: ("current" | "proposed")[] }) =>
    this.request<{ proposal: Proposal; artifact: Artifact }>("POST", `/api/proposals/${encodeURIComponent(id)}/merge`, input);
  discardProposal = (proposalId: string) => this.request<Proposal>("POST", `/api/proposals/${proposalId}/discard`);
  /** Images pasted into Markdown documents: the R2 settings (never the secret), "연결 확인", an upload. */
  imageUpload = () => this.request<ImageUploadView>("GET", "/api/image-upload");
  saveImageUpload = (input: ImageUploadInput) => this.request<ImageUploadView>("PUT", "/api/image-upload", input);
  clearImageUpload = () => this.request<ImageUploadView>("DELETE", "/api/image-upload");
  checkImageUpload = (input: ImageUploadInput) => this.request<ImageUploadCheck>("POST", "/api/image-upload/check", input);
  async uploadDocImage(artifactId: string, file: Blob, name: string): Promise<DocImageResult> {
    const response = await this.transport(`/api/artifacts/${artifactId}/images`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(name) },
      body: file,
    });
    const json = (await response.json().catch(() => ({ code: "invalid_response", message: response.statusText }))) as DocImageResult & ApiError;
    if (!response.ok) throw new ApiRequestError(response.status, json);
    return json;
  }
  /**
   * The desktop clipboard's picture, for a paste that showed the page nothing (WebKitGTK gives pages
   * clipboard text and copied files, not picture data). Null when the clipboard holds no picture.
   */
  async clipboardPicture(): Promise<File | null> {
    const response = await this.transport("/api/clipboard/picture", { headers: { authorization: `Bearer ${this.token}` } });
    if (response.status === 204) return null;
    if (!response.ok) throw new ApiRequestError(response.status, { code: "clipboard_failed", message: response.statusText });
    const type = response.headers.get("content-type") ?? "image/png";
    return new File([await response.blob()], `image.${type.split("/")[1] ?? "png"}`, { type });
  }
  /** An image a Markdown document links relatively (inside its work folder), for the preview. */
  async docImage(artifactId: string, src: string): Promise<Blob> {
    const response = await this.transport(`/api/artifacts/${artifactId}/asset?src=${encodeURIComponent(src)}`, { headers: { authorization: `Bearer ${this.token}` } });
    if (!response.ok) throw new ApiRequestError(response.status, { code: "image_failed", message: response.statusText });
    return response.blob();
  }
  /** A GET answered as bytes (the design page on a phone reads its document through the window: DesignView). */
  async bytes(path: string): Promise<{ status: number; contentType: string; body: ArrayBuffer }> {
    const response = await this.transport(path, { headers: { authorization: `Bearer ${this.token}` } });
    return { status: response.status, contentType: response.headers.get("content-type") ?? "", body: await response.arrayBuffer() };
  }
  /** Raw bytes of a revision (PDF viewer). */
  async raw(artifactId: string, revision?: number): Promise<ArrayBuffer> {
    const response = await this.transport(`/api/artifacts/${artifactId}/raw${revision ? `?revision=${revision}` : ""}`, {
      headers: { authorization: `Bearer ${this.token}` },
    });
    if (!response.ok) throw new ApiRequestError(response.status, { code: "raw_failed", message: response.statusText });
    return response.arrayBuffer();
  }
  interrupt = (sessionId: string) => this.request("POST", `/api/sessions/${sessionId}/interrupt`);
  answer = (sessionId: string, itemId: string, decision: "accept" | "decline", response?: import("@workbench/contracts").OfficeInteractionResponse) =>
    this.request("POST", `/api/sessions/${sessionId}/approvals/${encodeURIComponent(itemId)}`, { decision, ...(response ? { response } : {}) });
  login = (provider: Provider) => this.request<{ url: string | null; message: string }>("POST", `/api/providers/${provider}/login`);
  /** The code the engine's login page showed (Claude Code), handed to its waiting login. */
  loginCode = (provider: Provider, code: string) => this.request<ProviderStatus>("POST", `/api/providers/${provider}/login/code`, { code });
  cancelLogin = (provider: Provider) => this.request<ProviderStatus>("POST", `/api/providers/${provider}/login/cancel`);
  /** 로그아웃 through the engine's own logout (running conversations are not stopped). */
  logout = (provider: Provider) => this.request<ProviderStatus>("POST", `/api/providers/${provider}/logout`);
  /** "설치": the engine for this user; progress arrives as provider.status events. */
  installEngine = (provider: Provider) => this.request<ProviderStatus>("POST", `/api/providers/${provider}/install`);
  onProviderStatus?: (status: ProviderStatus) => void;
  refreshProviders = async (provider?: Provider, live = false) => {
    const query = new URLSearchParams();
    if (provider) query.set("provider", provider);
    if (live && provider) query.set("catalog", "live");
    const statuses = await this.request<ProviderStatus[]>("POST", "/api/providers/refresh?" + query);
    for (const status of statuses) this.onProviderStatus?.(status);
    return statuses;
  };
  setModelDefault = async (provider: Provider, choice: import("@workbench/contracts").ModelDefault | null) => {
    const status = await this.request<ProviderStatus>("POST", "/api/providers/model-default", { provider, choice });
    this.onProviderStatus?.(status);
    return status;
  };
  /** What the app uses now (the readout in the window's bottom line); the gateway reads at most once in 30 s. */
  memory = () => this.request<import("@workbench/contracts").AppMemory>("GET", "/api/memory");
  /** "내 MCP 서버와 훅 불러오기" for an engine (설정 › AI 엔진); the engine's status follows by event. */
  /** 설정 › AI 엔진 › Gemini (0.5.6; `unattended` 0.5.7). */
  setGemini = (patch: { googleOptIn?: boolean; unattended?: boolean }) => this.request<ProviderStatus | null>("POST", "/api/providers/gemini/settings", patch);
  geminiTerminal = (action: "install" | "update" | "login", workId: string | null) => this.request<TerminalSession>("POST", "/api/providers/gemini/terminal", { action, workId });
  setPersonalTools = (provider: Provider, on: boolean) => this.request<ProviderStatus | null>("POST", "/api/providers/personal-tools", { provider, on });
  /** "쉬는 엔진 지금 끄기" (B1): every idle engine closes now; how many. */
  closeIdleEngines = () => this.request<{ closed: number }>("POST", "/api/engines/close-idle");
  /** The resource manager (0.5.3): what runs, what waits and why, the settings and the estimate. */
  resources = () => this.request<import("@workbench/contracts").ResourceState>("GET", "/api/resources");
  /** 설정 › AI 엔진 › 동시에 돌리는 작업 / 뒤에서 도는 작업은 천천히. */
  setResourceSettings = (patch: Partial<import("@workbench/contracts").ResourceSettings>) => this.request<import("@workbench/contracts").ResourceState>("PUT", "/api/resources/settings", patch);
  /** "지금 바로 실행": a waiting request starts now whatever the limit says (the person's own key). */
  runNow = (sessionId: string, requestId: string) => this.request<SendResult>("POST", "/api/resources/run-now", { sessionId, requestId });
  /** The conversations this window shows now (A11): idle engines of the others are closed sooner. */
  reportOnScreen = (client: string, ids: string[]) => this.request<{ shown: number }>("POST", "/api/sessions/on-screen", { client, ids });

  /**
   * Subscribe to events after `since`. Reconnects with the last seen seq so nothing is applied
   * twice; if the host can no longer replay that far, `onResync` reloads the snapshot.
   */
  savePrefs(prefs: UiPrefs) {
    return this.request<{ prefs: UiPrefs }>("PUT", "/api/prefs", { prefs });
  }
  layout = (key: string) => this.request<{ record: import("@workbench/contracts").WorkspaceLayoutRecord | null }>("GET", `/api/layouts/${encodeURIComponent(key)}`);
  saveLayout = (key: string, expectedRevision: number, layout: Record<string, unknown>) => this.request<{ record: import("@workbench/contracts").WorkspaceLayoutRecord }>("PUT", `/api/layouts/${encodeURIComponent(key)}`, { expectedRevision, layout });

  events(since: number, onEvent: (event: SequencedEvent) => void, onResync: () => void, onStatus: (connected: boolean) => void) {
    if (this.remote) return this.remote.peer.events({ epoch: this.epoch ?? "", seq: since }, onEvent, onResync, onStatus);
    let lastSeq = since;
    let epoch = this.epoch;
    let source: EventSource | null = null;
    let closed = false;
    let retry: number | null = null;
    const connect = () => {
      source = new EventSource(`/api/events?since=${lastSeq}&token=${encodeURIComponent(this.token)}${epoch ? `&epoch=${encodeURIComponent(epoch)}` : ""}`);
      const reset = () => { if (closed) return; closed = true; source?.close(); onResync(); };
      source.onopen = () => onStatus(true);
      source.addEventListener("cursor", (message) => {
        const cursor = JSON.parse((message as MessageEvent).data) as { epoch: string; seq: number };
        if ((epoch && epoch !== cursor.epoch) || cursor.seq < lastSeq) return reset();
        epoch = cursor.epoch;
      });
      source.onmessage = (message) => {
        const event = JSON.parse(message.data) as SequencedEvent;
        if (event.epoch && epoch && event.epoch !== epoch) return reset();
        if (event.seq <= lastSeq) return;
        lastSeq = event.seq;
        onEvent(event);
      };
      source.addEventListener("resync", reset);
      source.onerror = () => {
        onStatus(false);
        source?.close();
        if (!closed) retry = window.setTimeout(connect, 1500);
      };
    };
    connect();
    return () => {
      closed = true;
      if (retry) window.clearTimeout(retry);
      source?.close();
    };
  }
}

import { MediaCache } from "./media-cache.ts";
const attachmentMedia = new MediaCache(async key => {
  const [hostId, , id] = JSON.parse(key) as [string, string, string];
  const peer = hostId === "local" ? null : mediaConnections.get(hostId);
  if (hostId !== "local" && !peer) throw new Error("그림이 속한 기기 연결이 없습니다.");
  const transport = peer ? peer.fetch.bind(peer) : fetch;
  const response = await transport(`/api/attachments/${encodeURIComponent(id)}`, { headers: { authorization: peer ? "" : `Bearer ${readToken() ?? ""}` } });
  if (!response.ok) throw new ApiRequestError(response.status, { code: "attachment_failed", message: response.status === 404 ? "저장된 그림이 없습니다" : response.statusText });
  return response.blob();
});

/** A local URL for an attachment (fetched once with the token; its content never changes). */
export function retainAttachmentUrl(id: string, identity = "local", referenceHostId = attachmentHostId(), originatingHost = attachmentHostId()) {
  const transportHost = originatingHost === "local" && referenceHostId === localMediaHostId ? "local" : referenceHostId;
  return attachmentMedia.retain(JSON.stringify([transportHost, identity, id]));
}
