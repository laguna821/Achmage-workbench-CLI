import { handshakeFromHeader, protocolHeader, PROTOCOL_HEADER, requireProtocolWrite, SHELF_REASON_LABEL, type DocSortScope, type ShelfReason
} from "@workbench/contracts";
import { HWP_SAVE_BODY_MAX } from "./hwp-codec.ts";
import { handleDesktopHttp } from "./desktop-http.ts";
import { restoreLegacyVault, vaultStatus } from "./office-vault.ts";
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, extname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { isAccessMode, parseSearchScope, type AccessMode, type Attachment, type CreateSessionRequest, type DocRef, type DocumentViewInput, type Provider, type SequencedEvent, type Timeline, type HistoryFilter, type HistoryPage } from "@workbench/contracts";
import type { EventBus } from "./bus.ts";
import { HttpError, type SessionManager } from "./sessions.ts";
import { ConvertError } from "./hangul-convert.ts";
import { handleRuntimeHttp } from "./runtime-http.ts";
import { DeviceRegistryError } from "./devices.ts";
import { DESIGN_PRESETS, systemFonts, type DesignPreset } from "./design.ts";
import { AppMemoryReader } from "./app-memory.ts";
import { parseCreate } from "./create.ts";
import { officeEditorKind, type EditorGrants } from "./editors.ts";
import { parseDrawRequest } from "./imagegen.ts";
import { parseStartRequest } from "./links.ts";
import type { AgentBrowser } from "./browse.ts";
import { routeDocImages, type DocImages } from "./doc-images.ts";
import { routeCalendar, type CalendarFeeds } from "./calendar-feeds.ts";
import { documentAccess } from "./document-registry.ts";
import { skillRoutes } from "./skills-http.ts";
import { OfficeOutputs } from "./office-output.ts";
import { OfficeImageOutputs } from "./office-image-output.mjs";
import { pdfImageOutputs } from "./pdf-image-output.mjs";
import type { OfficeAi } from "./office-ai.ts";
import type { OfficeSkills } from "./office-skills.ts";
import { OfficeWiki } from "./office-wiki.ts";
import { PdfNotes } from "./pdf-notes.mjs";

export const MIME: Record<string, string> = {
  ".webmanifest": "application/manifest+json",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".hwpx": "application/octet-stream",
  ".hwp": "application/octet-stream",
  ".avif": "image/avif",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".weba": "audio/webm",
  ".wasm": "application/wasm",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".epub": "application/epub+zip",
  ".xmind": "application/octet-stream",
  ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
};

/** A rendered page image; revisions never change, so it can be kept. */
function sendPng(res: ServerResponse, file: string) {
  res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
  createReadStream(file).pipe(res);
}

/**
 * HTML previews run as an opaque origin (CSP sandbox): scripts work, but the page cannot read the
 * app's storage, token or API. Tickets are random and bound to one revision of one document.
 */
const PREVIEW_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals; default-src * data: blob: 'unsafe-inline' 'unsafe-eval'";

type PreviewTicket = { file: string; folder: string; name: string; expires: number };

function parseRefs(value: unknown): DocRef[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const ref = entry as Record<string, unknown>;
    if (typeof ref.artifactId !== "string" || typeof ref.revision !== "number") return [];
    const selection = ref.selection as Record<string, unknown> | null | undefined;
    return [
      {
        artifactId: ref.artifactId,
        revision: ref.revision,
        ...(typeof ref.sha256 === "string" ? { sha256: ref.sha256 } : {}),
        ...(ref.savedSnapshot === true ? { savedSnapshot: true } : {}),
        mode: ref.mode === "edit" ? "edit" : "review",
        selection:
          selection && typeof selection.text === "string"
            ? {
                from: Number(selection.from ?? 0),
                to: Number(selection.to ?? 0),
                text: selection.text,
                label: String(selection.label ?? "선택 범위"),
                ...(typeof selection.pageId === "string" ? { pageId: selection.pageId } : {}),
                ...(Array.isArray(selection.objectIds) ? { objectIds: selection.objectIds.filter((id): id is string => typeof id === "string").slice(0, 200) } : {}),
              }
            : null,
      } satisfies DocRef,
    ];
  });
}

export type HttpOptions = {
  servicePreviews?: import("./service-previews.ts").ServicePreviews;
  push?: import("./push/devices.ts").PushDevices;
  browserOutputs?: import("./browser-outputs.ts").BrowserOutputs;
  desktop?: import("./desktop-adapter.ts").DesktopService;
  voice?: import("./voice.ts").VoiceService;
  extensions?: import("./extensions/service.ts").ExtensionService;
  hub?: import("./event-hub.ts").EventHub;
  /** The messenger channel ("휴대폰 메신저"); local only, never in a remote device's allowlist. */
  channels?: import("./channels/service.ts").ChannelService;
  devices?: import("./devices/service.ts").DeviceService;
  autostart?: import("./daemon/autostart.ts").HostAutostart;
  updatePolicy?: import("./update-policy.ts").UpdatePolicy;
  /** 설정 › 정보 › 업데이트: the window's own token only; never in a remote device's route list (devices/scope.ts). */
  appUpdates?: import("./app-update/service.ts").AppUpdates;
  host?: { instance: import("@workbench/contracts").HostInstance; stopping: () => boolean; stop: () => void };
  /** The gateway's vault (sec-vault round 2): its state in /api/host, 다시 시도 and the way back. */
  vault?: import("./office-vault.ts").OfficeVault;
  dropbox?: import("./dropbox.ts").DropboxFolders;
  officeImport?: import("./office-import.mjs").OfficeImport;
  officeDrive?: import("./office-drive.mjs").OfficeDrive;
  officeMcp?: import("./office-mcp.mjs").OfficeMcp;
  officeControl?: import("./office-control.mjs").OfficeControl;
  /** Fixed native CLI input, available only in its disposable gateway. */
  officeCliInput?: () => Promise<{ path: string }>;
  officeSkills?: OfficeSkills;
  officeAi?: OfficeAi;
  officeKnowledge?: import("./office-knowledge.mjs").OfficeKnowledge;
  officeSettingsOrigin?: () => string | null;
  token: string;
  webDir: string | null;
  onClientLog?: (message: string) => void;
  /** The office editors' own origin (editors.ts) and the grants that let one page open one document. */
  editors?: { grants: EditorGrants; origin: () => string | null };
  /** The agent browser (browse.ts). */
  browse?: AgentBrowser | null;
  /** Turns and revisions in `[since, until)` (or since a time), for home "흐름" (timeline.ts). */
  timeline?: (since: number, until?: number) => Timeline;
  /** 활동 › 기록: a page of what happened, newest first (history.ts). */
  history?: (query: { before: string | null; limit: number; workId: string | null; filter: HistoryFilter }) => HistoryPage;
  /** Images pasted into Markdown documents (doc-images.ts). */
  docImages?: DocImages;
  /** Calendar feeds on home "흐름" (calendar-feeds.ts). */
  calendar?: CalendarFeeds;
  /** `/api/pkm/*` (pkm-http.ts): the vault mirror, views, rules and pages; true when it answered. */
  pkm?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** `/api/projects/*` (project-http.ts): a work as a project note; true when it answered. */
  projects?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** `/api/bots/*` (bots/http.ts): proposals and their plans (0.5.7 B1); the PC screen's only; true when it answered. */
  bots?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** `/api/grants…`, `/api/policy/audit` (bots/grant-http.ts, 0.5.7 B2): grants read, paused, resumed, revoked; true when it answered. */
  grants?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** `/api/experts…` (bots/expert-http.ts, 0.5.7): experts, their role notes and memory; true when it answered. */
  experts?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** `/api/entry/*` (entry.ts): the live work of a folder, the location of new project folders. */
  entry?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** `GET /api/memory` (app-memory.ts): what the app uses now; read only when asked, at most once in 30 s. */
  memory?: import("./app-memory.ts").AppMemoryReader;
  /** The engine choices of 설정 › AI 엔진 the gateway applies (engine-prefs.ts). */
  enginePrefs?: import("./engine-prefs.ts").EnginePrefs;
  /** `/api/bookmarks…` (bookmarks.ts): the app's own web bookmarks and bringing a browser's in; local only. */
  bookmarks?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** 0.6.2 D·F: 설정 › 연결, the key button and the first-run question (connections-http.ts). */
  connections?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
};

function sameToken(given: string | null, expected: string) {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "too_large", "요청이 너무 큽니다.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit = 1_000_000): Promise<Record<string, unknown>> {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try {
    return JSON.parse(body.toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

export function serveStatic(res: ServerResponse, webDir: string, pathname: string, pageHeaders: Record<string, string> = {}, req?: IncomingMessage) {
  const safe = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  const rel = safe.replace(/^[/\\]+/, "");
  let file = join(webDir, safe);
  const found = file.startsWith(webDir) && existsSync(file) && !statSync(file).isDirectory();
  if (!found) {
    // The office editor pages ask for exact files (fonts, workers, pdf.js data): a missing one is an error.
    if (/^office([/\\]|$)/.test(rel)) return sendJson(res, 404, { code: "not_found", message: "편집기 파일이 없습니다." });
    // The design page is its own app under /design/; everything else falls back to the main UI.
    const app = rel.startsWith("design") ? join(webDir, "design", "index.html") : join(webDir, "index.html");
    file = existsSync(app) ? app : join(webDir, "index.html");
  }
  // Pages are fetched fresh after every update; only content-hashed build files (…/assets/…) are kept for good.
  const hashed = found && /(^|[/\\])assets[/\\]/.test(rel);
  const page = extname(file) === ".html";
  // The other build files (pdfium.wasm 4.5 MB, fonts, template fonts) are checked, not re-read (B6): a
  // validator from the file's size and time, and 304 when the browser already holds that version.
  let validator: Record<string, string> = {};
  if (!page && !hashed) {
    const stat = statSync(file);
    const tag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
    const modified = new Date(Math.floor(stat.mtimeMs / 1000) * 1000).toUTCString();
    validator = { etag: tag, "last-modified": modified };
    const match = req?.headers["if-none-match"];
    const since = req?.headers["if-modified-since"];
    const fresh = match !== undefined
      ? match.split(",").some((entry) => entry.trim().replace(/^W\//, "") === tag)
      : since !== undefined && Number.isFinite(Date.parse(since)) && Math.floor(stat.mtimeMs / 1000) * 1000 <= Date.parse(since);
    if (fresh) {
      res.writeHead(304, { "cache-control": "no-cache", ...validator });
      res.end();
      return;
    }
  }
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "cache-control": page ? "no-store" : hashed ? "public, max-age=31536000, immutable" : "no-cache",
    ...validator,
    ...(page ? pageHeaders : {}),
    ...(found && /^assets\/mobile-worker-[\w-]+\.js$/.test(rel) ? { "service-worker-allowed": "/" } : {}),
  });
  createReadStream(file).pipe(res);
}

/** An event as its SSE frame, made once for every client that gets it (B8: not once per client). */
const frames = new WeakMap<SequencedEvent, string>();
const frameOf = (event: SequencedEvent) => {
  let frame = frames.get(event);
  if (frame === undefined) { frame = `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`; frames.set(event, frame); }
  return frame;
};
/** A client holding more than this unread is dropped (B8). */
export const SSE_MAX_BUFFERED = 8 * 1024 * 1024;
/** A client that has not drained its socket for this long is dropped (B8). */
export const SSE_DRAIN_MS = 30_000;

/**
 * The event stream of one client. A client that does not read (a frozen window, a phone on a dead
 * connection) is dropped instead of buffering without bound in the gateway: when it holds more than
 * SSE_MAX_BUFFERED, or has not drained for SSE_DRAIN_MS. Its EventSource reconnects with the last id it
 * read and gets the replay — or, when it is too far behind, `resync` (it then reloads the snapshot).
 */
export function streamEvents(req: IncomingMessage, res: ServerResponse, bus: EventBus, since: number, epoch?: string) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  let unsubscribe = () => {};
  let heartbeat: NodeJS.Timeout | null = null, stalled: NodeJS.Timeout | null = null, dropped = false;
  const stop = () => {
    if (heartbeat) clearInterval(heartbeat);
    if (stalled) clearTimeout(stalled);
    heartbeat = stalled = null;
    unsubscribe();
  };
  const drop = () => {
    if (dropped) return;
    dropped = true;
    stop();
    res.destroy();
  };
  const send = (chunk: string) => {
    if (dropped) return;
    const flowing = res.write(chunk);
    if (res.writableLength > SSE_MAX_BUFFERED) return drop();
    if (!flowing && !stalled) {
      stalled = setTimeout(drop, SSE_DRAIN_MS);
      res.once("drain", () => { if (stalled) clearTimeout(stalled); stalled = null; });
    }
  };
  // Send the headers at once: the browser reports the stream as open only when they arrive.
  send(": open\n\n");
  send(`event: cursor\ndata: ${JSON.stringify({ epoch: bus.epoch, seq: bus.currentSeq })}\n\n`);
  const write = (event: SequencedEvent) => send(frameOf(event));
  const backlog = bus.replay(since, epoch);
  if (backlog === null) {
    // The client is too far behind; it must reload the snapshot.
    send(`event: resync\ndata: {}\n\n`);
  } else {
    backlog.forEach(write);
  }
  if (dropped) return;
  unsubscribe = bus.subscribe(write);
  heartbeat = setInterval(() => send(": ping\n\n"), 20_000);
  req.on("close", stop);
}

export function createHttpServer(manager: SessionManager, bus: EventBus, options: HttpOptions): Server {
  const tickets = new Map<string, PreviewTicket>();
  const userSkills = skillRoutes(manager);
  const outputs = options.officeMcp?.outputs ?? new OfficeOutputs(manager.documents, (source, path, revision, sessionId) => manager.registerOfficeCopy(source, path, revision, sessionId));
  const wiki = new OfficeWiki(manager);
  const pdfNotes = new PdfNotes(manager, bus);
  const imageOutputs = new OfficeImageOutputs(manager.documents);
  const pdfImages = pdfImageOutputs(manager.documents);
  const memory = options.memory ?? new AppMemoryReader({ engines: () => manager.engineSources() });
  const server = createServer(async (req, res) => {
    if (options.servicePreviews?.handle(req, res, "local")) return;
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";
    try {
      if (path.startsWith("/preview/")) {
        const [, , ticketId, ...rest] = path.split("/");
        const ticket = tickets.get(ticketId ?? "");
        if (!ticket || ticket.expires < Date.now()) throw new HttpError(404, "preview_expired", "미리보기가 만료되었습니다.");
        const wanted = decodeURIComponent(rest.join("/"));
        // The document itself comes from its pinned revision; neighbours (images, css) from its folder.
        const file = wanted === ticket.name ? ticket.file : resolve(ticket.folder, wanted);
        if (file !== ticket.file && !file.startsWith(ticket.folder + sep)) throw new HttpError(403, "outside", "허용되지 않은 경로입니다.");
        if (!existsSync(file) || statSync(file).isDirectory()) throw new HttpError(404, "not_found", wanted);
        res.writeHead(200, {
          "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
          "content-security-policy": PREVIEW_CSP,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        createReadStream(file).pipe(res);
        return;
      }
      if (!path.startsWith("/api/")) {
        // The office editors are served only from their own origin (editors.ts).
        if (/^\/office(\/|$)/.test(path)) throw new HttpError(404, "not_here", "편집기는 따로 열립니다.");
        if (options.webDir) {
          serveStatic(res, options.webDir, path, {}, req);
        } else {
          sendJson(res, 404, { code: "no_web", message: "web UI is served by the dev server" });
        }
        return;
      }
      // The vendored design editor asks a doory server for optional catalogues; there is none.
      if (path.startsWith("/api/v1/")) throw new HttpError(404, "no_doory_server", "doory 서버 없이 동작합니다.");
      const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? null;
      // A token in the URL is accepted only for the event stream (EventSource cannot set headers).
      const queryToken = req.method === "GET" && path === "/api/events" ? url.searchParams.get("token") : null;
      if (!sameToken(bearer ?? queryToken, options.token)) {
        throw new HttpError(401, "unauthorized", "인증 토큰이 맞지 않습니다.");
      }
      let compatibility: import("@workbench/contracts").ProtocolHandshake;
      try {
        compatibility = handshakeFromHeader(req.headers[PROTOCOL_HEADER]);
        if (!["GET", "HEAD", "OPTIONS"].includes(method)) requireProtocolWrite(compatibility);
      } catch (error) { const e = error as { status?: number; code?: string; message?: string }; throw new HttpError(e.status ?? 409, e.code ?? "protocol_incompatible", e.message ?? "호스트 호환성을 확인해 주세요."); }
      res.setHeader(PROTOCOL_HEADER, protocolHeader());
      if (method === "GET" && path === "/api/protocol") return sendJson(res, 200, compatibility);
      options.updatePolicy?.assertRequest(method, path, typeof req.headers["x-workbench-view"] === "string" && typeof req.headers["x-workbench-write"] === "string"
        ? { viewId: req.headers["x-workbench-view"], writeToken: req.headers["x-workbench-write"] } : undefined);
      if (options.devices && path.startsWith("/api/devices") && await options.devices.handle(req, res, url)) return;
      if (path === "/api/service-preview/settings" && options.servicePreviews) {
        if (method === "GET") return sendJson(res, 200, options.servicePreviews.settings());
        if (method === "PUT") return sendJson(res, 200, options.servicePreviews.configure(await readJson(req, 4096)));
      }
      if (path.startsWith("/api/push/") && options.push) {
        if (path === "/api/push/settings" && method === "GET") return sendJson(res, 200, options.push.settings());
        if (path === "/api/push/settings" && method === "PUT") return sendJson(res, 200, await options.push.configure(await readJson(req, 4096) as unknown as import("@workbench/contracts").PushConfiguration));
        if (path === "/api/push/rotate" && method === "POST") return sendJson(res, 200, await options.push.rotate());
        if (path === "/api/push/devices" && method === "GET") return sendJson(res, 200, options.push.settings().devices);
        const device = /^\/api\/push\/devices\/([^/]+)$/.exec(path);
        if (device && method === "DELETE") { options.push.revoke(decodeURIComponent(device[1]!)); return sendJson(res, 200, options.push.settings()); }
        throw new HttpError(404, "not_found", "푸시 설정 요청을 찾지 못했습니다.");
      }
      if (options.hub && path.startsWith("/api/hub") && await options.hub.handleManagement(req, res, url)) return;
      if (options.channels && (path === "/api/channels" || path.startsWith("/api/channels/")) && await options.channels.handleManagement(req, res, url)) return;
      if (await handleRuntimeHttp(req, res, url, options)) return;
      if (await handleDesktopHttp(req, res, url, options.desktop)) return;
      const parts = path.split("/").filter(Boolean).slice(1);

      if (method === "GET" && path === "/api/snapshot") return sendJson(res, 200, manager.snapshot());
      if (parts[0] === "browser") {
        if (options.browserOutputs && parts[1] === "pages" && parts[2] && parts[3] === "outputs" && parts.length === 4) {
          if (method === "GET") return sendJson(res, 200, options.browserOutputs.list(parts[2]));
          if (method === "POST") return sendJson(res, 200, await options.browserOutputs.save(parts[2], await readJson(req) as unknown as import("@workbench/contracts").BrowserOutputRequest));
        }
        if (path === "/api/browser/pages" && method === "GET") return sendJson(res, 200, manager.sharedBrowser.list());
        if (path === "/api/browser/pages" && method === "POST") return sendJson(res, 200, manager.sharedBrowser.create(await readJson(req) as unknown as import("@workbench/contracts").BrowserPageCreate));
        if (path === "/api/browser/profiles" && method === "POST") return sendJson(res, 200, manager.sharedBrowser.profile((await readJson(req)).name));
        if (path === "/api/browser/driver/poll" && method === "POST") return sendJson(res, 200, manager.sharedBrowser.poll(await readJson(req, 12 * 1024 * 1024) as unknown as import("@workbench/contracts").BrowserDriverPoll));
        if (parts[1] === "jobs" && parts.length === 3 && method === "GET") return sendJson(res, 200, manager.sharedBrowser.receipt(parts[2]!));
        if (parts[1] === "pages" && parts.length === 4 && method === "POST") {
          const id = parts[2]!, body = await readJson(req);
          if (parts[3] === "restore") return sendJson(res, 200, manager.sharedBrowser.restore(id, body.driverId));
          if (parts[3] === "close") return sendJson(res, 200, manager.sharedBrowser.close(id));
          // Tab sleep: the native page is released, its record stays (restore opens it again).
          if (parts[3] === "rest") return sendJson(res, 200, manager.sharedBrowser.rest(id));
          // Skin 2 · B: 다시 열기 from the 웹 list, and 목록에서 지우기.
          if (parts[3] === "reopen") return sendJson(res, 200, manager.sharedBrowser.reopen(id, body.driverId));
          if (parts[3] === "forget") return sendJson(res, 200, manager.sharedBrowser.forget(id));
          if (parts[3] === "session") {
            if (body.parentSessionId !== null && typeof body.parentSessionId !== "string") throw new HttpError(400, "browser_parent", "메인 대화를 선택해 주세요.");
            if (body.provider !== undefined && body.provider !== "codex" && body.provider !== "claude") throw new HttpError(400, "invalid_provider", "지원하지 않는 엔진입니다.");
            return sendJson(res, 200, manager.shown(await manager.browserSession(id, body.parentSessionId, body.provider)));
          }
          if (parts[3] === "control") return sendJson(res, 200, await manager.sharedBrowser.control(id, body.owner, body.expectedGeneration));
          if (parts[3] === "action") return sendJson(res, 200, await manager.sharedBrowser.human(id, body as unknown as { requestId: string; action: unknown; expected?: import("@workbench/contracts").BrowserObservation }));
        }
      }
      if (path === "/api/attention/snooze-all" && method === "POST") return sendJson(res, 200, manager.notifications.snoozeTomorrow(null));
      if (parts[0] === "attention" && parts[1] === "projects" && parts[3] === "snooze" && parts.length === 4 && method === "POST") {
        const workId = parts[2]!;
        if (!manager.view.works.has(workId)) throw new HttpError(404, "work_missing", "프로젝트를 찾을 수 없습니다.");
        return sendJson(res, 200, manager.notifications.snoozeTomorrow(workId));
      }
      if (path === "/api/attention" && method === "GET") return sendJson(res, 200, manager.notifications.list());
      if (path === "/api/attention/read-all" && method === "POST") return sendJson(res, 200, manager.notifications.readAll());
      if (path === "/api/attention/presence" && method === "POST") return sendJson(res, 200, manager.notifications.observe(await readJson(req) as unknown as import("@workbench/contracts").AttentionPresence));
      if (parts[0] === "attention" && parts.length === 3) {
        if (parts[2] === "target" && method === "GET") return sendJson(res, 200, manager.notifications.target(parts[1]!));
        if (parts[2] === "read" && method === "POST") return sendJson(res, 200, manager.notifications.read(parts[1]!));
        if (parts[2] === "claim" && method === "POST") return sendJson(res, 200, manager.notifications.claim(parts[1]!, (await readJson(req)).clientId));
      }
      if (path === "/api/host/autostart" && options.autostart) {
        if (method === "GET") return sendJson(res, 200, await options.autostart.status());
        if (method === "PUT") {
          const body = await readJson(req, 1024);
          if (typeof body.enabled !== "boolean") throw new HttpError(400, "autostart_input", "자동 시작 여부를 선택해 주세요.");
          return sendJson(res, 200, await options.autostart.setEnabled(body.enabled));
        }
      }
      if (path === "/api/host/app-update" && options.appUpdates) {
        if (method === "GET") return sendJson(res, 200, options.appUpdates.status());
        if (method === "POST") {
          // An action only: the address, the file and the version come from the verified manifest.
          const action = (await readJson(req, 256)).action;
          if (typeof action !== "string" || !["check", "install", "wait", "cancel", "dismiss", "auto-on", "auto-off"].includes(action)) throw new HttpError(400, "update_action", "알 수 없는 업데이트 요청입니다.");
          return sendJson(res, 200, await options.appUpdates.act(action as import("@workbench/contracts").AppUpdateAction));
        }
      }
      if (method === "GET" && path === "/api/host" && options.host) return sendJson(res, 200, {
        instance: options.host.instance, cursor: { epoch: bus.epoch, seq: bus.currentSeq }, state: options.host.stopping() ? "stopping" : "running",
        activeTasks: options.updatePolicy?.status().blockers.length ?? [...manager.view.sessions.values()].filter(session => !["idle", "error"].includes(session.status)).length,
        compatibility, ...(options.updatePolicy ? { update: options.updatePolicy.status() } : {}),
        ...(options.vault ? { vault: vaultStatus() } : {}),
      });
      if (method === "POST" && path === "/api/host/vault/retry" && options.vault) return sendJson(res, 200, await options.vault.retry());
      if (method === "POST" && path === "/api/host/vault/legacy" && options.vault && options.host) {
        const body = await readJson(req, 4000), expected = body.instance as import("@workbench/contracts").HostInstance | undefined;
        if (!expected || expected.instanceId !== options.host.instance.instanceId) throw new HttpError(409, "OWNER_MISMATCH", "호스트 소유권이 변경되었습니다.");
        await restoreLegacyVault(options.vault.dataDir);
        return sendJson(res, 200, { ok: true });
      }
      if (method === "POST" && (path === "/api/host/stop" || path === "/api/host/update") && options.host) {
        const body = await readJson(req, 4000), expected = body.instance as import("@workbench/contracts").HostInstance | undefined;
        const own = options.host.instance;
        if (!expected || expected.hostId !== own.hostId || expected.instanceId !== own.instanceId || expected.ownerPid !== own.ownerPid || expected.ownerStartedAt !== own.ownerStartedAt || expected.protocolVersion !== own.protocolVersion)
          throw new HttpError(409, "OWNER_MISMATCH", "호스트 소유권이 변경되었습니다. 현재 연결에서 다시 종료해 주세요.");
        if (path === "/api/host/update") {
          if (!options.updatePolicy) throw new HttpError(409, "update_unavailable", "이 호스트는 업데이트 준비를 지원하지 않습니다.");
          return sendJson(res, 200, body.action === "cancel" ? options.updatePolicy.cancel() : options.updatePolicy.prepare());
        }
        const mode = body.mode === "drain" ? "drain" : body.mode === undefined || body.mode === "interrupt" ? "interrupt" : null;
        if (!mode) throw new HttpError(400, "stop_mode", "drain 또는 interrupt 종료 방식을 선택하세요.");
        if (mode === "drain" && options.updatePolicy?.prepare().blockers.length) throw new HttpError(409, "host_active_work", "진행 중인 작업이 남아 있습니다. 완료를 기다리거나 명시적으로 작업까지 종료하세요.");
        sendJson(res, 202, { instanceId: own.instanceId, state: "stopping", requestedAt: Date.now() });
        setImmediate(() => { void (options.updatePolicy?.stop(mode) ?? Promise.resolve()).then(() => options.host!.stop()).catch(error => { console.error("Host shutdown could not finish:", error instanceof Error ? error.message : String(error)); }); }); return;
      }
      if (options.dropbox && path.startsWith("/api/dropbox")) {
        if (path === "/api/dropbox" && method === "GET") return sendJson(res, 200, options.dropbox.state());
        if (path === "/api/dropbox" && method === "DELETE") return sendJson(res, 200, options.dropbox.disconnect());
        if (path === "/api/dropbox" && method === "PUT") { const body = await readJson(req, 8192); return sendJson(res, 200, options.dropbox.connect(typeof body.path === "string" ? body.path : "")); }
        if (path === "/api/dropbox/files" && method === "GET") return sendJson(res, 200, options.dropbox.list(url.searchParams.get("path") ?? ""));
        if (path === "/api/dropbox/open" && method === "POST") {
          const body = await readJson(req, 8192);
          if (typeof body.path !== "string" || (body.kind !== "folder" && body.kind !== "document")) throw new HttpError(400, "dropbox_request", "열려는 Dropbox 항목을 다시 선택해 주세요.");
          return sendJson(res, 200, options.dropbox.open(body.path, body.kind));
        }
      }
      if (path.startsWith("/api/office-knowledge/") && options.officeKnowledge) {
        if (await options.officeAi?.handleKnowledge(req, res, url)) return;
        if (method === "GET" && path === "/api/office-knowledge/page") {
          const origin = options.officeSettingsOrigin?.();
          if (!origin) throw new HttpError(503, "editors_unavailable", "지식베이스 화면을 준비하고 있습니다.");
          return sendJson(res, 200, { origin, url: origin + "/office/knowledge.html" });
        }
        if (method === "POST" && path === "/api/office-knowledge/home") return sendJson(res, 200, { owner: options.officeKnowledge.home.open() });
        const home = /^\/api\/office-knowledge\/home\/([^/]+)(\/invoke)?$/.exec(path);
        if (home && !home[2] && method === "DELETE") { options.officeKnowledge.home.close(home[1]!); return sendJson(res, 200, { ok: true }); }
        if (home?.[2] && method === "POST") {
          const body = await readJson(req, 9_000_000), controller = new AbortController();
          if (typeof body.channel !== "string" || !Array.isArray(body.args)) throw new HttpError(400, "knowledge_home_request", "지식베이스 요청을 확인해 주세요.");
          res.once("close", () => controller.abort());
          if (body.channel === "home:skills" && options.officeSkills) {
            const [input] = body.args;
            if (body.args.length !== 1 || !input || typeof input !== "object" || typeof input.operation !== "string") throw new HttpError(400, "knowledge_skill_request", "스킬 요청을 확인해 주세요.");
            const assertAlive = () => { options.officeKnowledge!.home.require(home[1]!); controller.signal.throwIfAborted(); };
            const value = await options.officeSkills.home.invoke({ owner: home[1]!, destination: body.destination as { workId: string; workspaceId?: string } | undefined, assertAlive }, input.operation, input.input);
            const opened = value as { ok?: boolean; tabId?: string };
            return sendJson(res, 200, opened?.ok && opened.tabId ? { ...opened, artifact: manager.documents.get(opened.tabId) } : value);
          }
          return sendJson(res, 200, await options.officeKnowledge.home.invoke(home[1]!, body.channel, body.args, body.destination, controller.signal));
        }
      }
      if (path === "/api/office-knowledge" && options.officeKnowledge) {
        if (method === "GET") return sendJson(res, 200, options.officeKnowledge.library());
        if (method === "POST") {
          const body = await readJson(req, 256_000), controller = new AbortController();
          res.once("close", () => controller.abort());
          return sendJson(res, 200, await options.officeKnowledge.manage(body.action, body.input as Record<string, unknown> | undefined, controller.signal));
        }
      }
      if (method === "GET" && path === "/api/office-ai/page") {
        const origin = options.officeSettingsOrigin?.();
        if (!origin) throw new HttpError(503, "editors_unavailable", "설정 화면을 준비하고 있습니다.");
        return sendJson(res, 200, { origin, url: `${origin}/office/settings.html` });
      }
      if (path.startsWith("/api/office-ai/") && options.officeAi && await options.officeAi.handleSettings(req, res, url)) return;
      if (path === "/api/office-file-search" && options.officeAi && method === "POST") {
        const body = await readJson(req, 16_000), store = options.officeAi.fileSearch;
        if (body.channel === "home:get-file-search-settings") return sendJson(res, 200, store.snapshot());
        const controller = new AbortController(), abort = () => controller.abort(); res.once("close", abort);
        try {
          if (body.channel === "home:test-file-search-rerank") return sendJson(res, 200, await store.probe(body.value, controller.signal));
          if (body.channel !== "home:set-file-search-settings" || typeof body.revision !== "string") throw new HttpError(400, "office_file_search", "파일 검색 설정 요청을 확인해 주세요.");
          return sendJson(res, 200, (await store.write(body.value, body.revision, { signal: controller.signal })).snapshot);
        } finally { res.off("close", abort); }
      }
      if (path === "/api/office-markdown" && options.officeAi && method === "POST") {
        const body = await readJson(req), store = options.officeAi.markdown;
        if (body.action === "read") return sendJson(res, 200, store.snapshot());
        if (!["host", "theme"].includes(String(body.action)) || typeof body.revision !== "string") throw new HttpError(400, "office_markdown", "Markdown 설정 요청을 확인해 주세요.");
        const controller = new AbortController(), abort = () => controller.abort(); res.once("close", abort);
        try {
          const saved = await store.write({ [body.action === "host" ? "imageHost" : "markdownTheme"]: body.value }, body.revision, { signal: controller.signal });
          return sendJson(res, 200, saved.snapshot);
        } finally { res.removeListener("close", abort); }
      }
      if (path === "/api/office-preferences" && options.officeAi && method === "POST") {
        const body = await readJson(req, 8000);
        if (typeof body.channel !== "string" || !Array.isArray(body.args) || body.args.length > 1) throw new HttpError(400, "office_preferences", "문서 설정 요청을 확인해 주세요.");
        return sendJson(res, 200, options.officeAi.preferences.invoke(body.channel, body.args));
      }
      if (options.officeImport && path === "/api/office-import/sources" && method === "GET") return sendJson(res, 200, options.officeImport.sources());
      if (options.officeImport && path.startsWith("/api/office-import/") && method === "POST") {
        const body = await readJson(req, 16_000);
        if (path === "/api/office-import/preview") return sendJson(res, 200, options.officeImport.inspect(String(body.directory)));
        if (path === "/api/office-import/apply") {
          const controller = new AbortController(); res.once("close", () => controller.abort());
          return sendJson(res, 200, await options.officeImport.apply(body as unknown as import("../../../packages/contracts/src/office-import.ts").OfficeImportChoice, controller.signal));
        }
      }
      if (options.officeDrive && path === "/api/office-drive/activity" && method === "GET") return sendJson(res, 200, options.officeDrive.activity());
      if (options.officeDrive && path.startsWith("/api/office-drive/") && method === "POST") {
        const body = await readJson(req, 32_000), controller = new AbortController();
        res.once("close", () => controller.abort());
        if (path === "/api/office-drive/invoke") return sendJson(res, 200, await options.officeDrive.invoke(String(body.channel), body.args as unknown[], controller.signal));
        if (path === "/api/office-drive/reopen") return sendJson(res, 200, await options.officeDrive.reopen(String(body.artifactId)));
        if (path === "/api/office-drive/attach") {
          if (!options.editors || typeof body.artifactId !== "string" || typeof body.editorToken !== "string") throw new HttpError(400, "office_drive_attachment", "첨부할 문서 창이 필요합니다.");
          const context = { documents: manager.documents, grants: options.editors.grants, artifactId: body.artifactId, token: body.editorToken };
          context.grants.references.list(context);
          const result = await options.officeDrive.attach(body.picks as import("../../../packages/contracts/src/office-drive.ts").OfficeDrivePick[], (bytes, name) => {
            controller.signal.throwIfAborted();
            return context.grants.references.upload(context, bytes, name).accepted[0]!.path;
          });
          return sendJson(res, 200, result);
        }
        if (path === "/api/office-drive/answer") return sendJson(res, 200, options.officeDrive.answer(String(body.id), body.value as string | undefined));
      }
      if (await userSkills(req, res, url)) return;
      if (path.startsWith("/api/pkm/") && options.pkm && (await options.pkm(req, res, url))) return;
      if (path.startsWith("/api/projects/") && options.projects && (await options.projects(req, res, url))) return;
      if ((path === "/api/experts" || path.startsWith("/api/experts/")) && options.experts && (await options.experts(req, res, url))) return;
      if (path.startsWith("/api/entry/") && options.entry && (await options.entry(req, res, url))) return;
      if ((path === "/api/bots" || path.startsWith("/api/bots/")) && options.bots && (await options.bots(req, res, url))) return;
      if ((path === "/api/grants" || path.startsWith("/api/grants/") || path === "/api/policy/audit") && options.grants && (await options.grants(req, res, url))) return;
      if ((path === "/api/bookmarks" || path.startsWith("/api/bookmarks/")) && options.bookmarks && (await options.bookmarks(req, res, url))) return;
      if ((path === "/api/connections" || path.startsWith("/api/connections/")) && options.connections && (await options.connections(req, res, url))) return;
      if (method === "GET" && path === "/api/events") {
        return streamEvents(req, res, bus, Number(url.searchParams.get("since") ?? bus.currentSeq), url.searchParams.get("epoch") ?? undefined);
      }
      if (method === "POST" && path === "/api/folders") {
        const body = await readJson(req);
        return sendJson(res, 201, manager.createFolder(String(body.name ?? ""), (body.parentId as string | null) ?? null));
      }
      if (parts[0] === "folders" && parts[1] && method === "PATCH" && parts.length === 2) {
        const body = await readJson(req);
        return sendJson(
          res,
          200,
          manager.updateFolder(parts[1], {
            name: typeof body.name === "string" ? body.name : undefined,
            parentId: body.parentId === undefined ? undefined : ((body.parentId as string | null) ?? null),
            sort: body.sort === undefined ? undefined : Number(body.sort),
            archived: typeof body.archived === "boolean" ? body.archived : undefined,
            color: body.color === undefined ? undefined : (body.color as string | null),
            icon: body.icon === undefined ? undefined : (body.icon as string | null),
          }),
        );
      }
      // "폴더만 지우기": what was inside moves up (folders.ts).
      if (parts[0] === "folders" && parts[1] && method === "DELETE" && parts.length === 2) return sendJson(res, 200, manager.deleteFolder(parts[1]));
      if ((method === "GET" && ["/api/search", "/api/search/preview", "/api/search/related"].includes(path)) || (method === "POST" && path === "/api/search/open")) {
        const provider = url.searchParams.get("provider");
        const number = (name: string) => (url.searchParams.has(name) ? Number(url.searchParams.get(name)) || 0 : undefined);
        const query = url.searchParams.get("q") ?? "";
        const controller = new AbortController(), abort = () => controller.abort(); res.once("close", abort);
        try {
          let rawProperties: unknown;
          try { rawProperties = JSON.parse(url.searchParams.get("properties") ?? "[]"); }
          catch { throw new HttpError(400, "invalid_search_properties", "검색 속성 조건을 확인해 주세요."); }
          if (!Array.isArray(rawProperties) || rawProperties.length > 30 || rawProperties.some((p) => !p || typeof p.key !== "string" || (p.value !== undefined && p.value !== null && typeof p.value !== "string"))) throw new HttpError(400, "invalid_search_properties", "검색 속성 조건을 확인해 주세요.");
          const searchOptions: import("./search.ts").SearchOptions = {
            signal: controller.signal, partial: url.searchParams.get("partial") === "1",
            mode: url.searchParams.get("mode") === "filesOnly" ? "filesOnly" : "all",
            properties: rawProperties, workId: url.searchParams.get("workId"),
            archived: url.searchParams.get("archived") === "1",
            provider: provider === "claude" || provider === "codex" || provider === "gemini" ? provider : null,
            folderId: url.searchParams.get("folderId"), scope: parseSearchScope(url.searchParams.get("scope")),
            offset: number("offset"), limit: number("limit"), per: number("per"),
            group: url.searchParams.get("group"), legacy: url.searchParams.get("legacy") !== "0",
            typing: url.searchParams.get("typing") === "1",
            style: url.searchParams.get("style") === "relevance" ? "relevance" : "fast",
          };
          const key = url.searchParams.get("key") ?? "";
          if (path === "/api/search/preview") return sendJson(res, 200, await manager.finder.preview(key, searchOptions, number("chunkOffset"), number("line")));
          if (path === "/api/search/related") return sendJson(res, 200, await manager.finder.related(key, searchOptions));
          if (path === "/api/search/open") { await manager.finder.recordOpen(key, query, searchOptions); return sendJson(res, 200, { ok: true }); }
          const page = await manager.search(query, searchOptions);
          if (url.searchParams.get("rerank") !== "1" || !options.officeAi) return sendJson(res, 200, page);
          return sendJson(res, 200, await options.officeAi.fileSearch.rankPage(query, page, manager, controller.signal));
        } finally { res.off("close", abort); }
      }
      if (method === "POST" && path === "/api/works") {
        const body = await readJson(req);
        return sendJson(
          res,
          201,
          manager.createWork({ title: String(body.title ?? ""), folderId: (body.folderId as string | null) ?? null, cwd: (body.cwd as string | null) ?? null }),
        );
      }
      if (parts[0] === "works" && parts[1] && method === "PATCH" && parts.length === 2) {
        const body = await readJson(req);
        return sendJson(
          res,
          200,
          manager.updateWork(parts[1], {
            title: typeof body.title === "string" ? body.title : undefined,
            folderId: body.folderId === undefined ? undefined : ((body.folderId as string | null) ?? null),
            activeSessionId: body.activeSessionId === undefined ? undefined : ((body.activeSessionId as string | null) ?? null),
            pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
            sort: body.sort === undefined ? undefined : Number(body.sort),
            archived: typeof body.archived === "boolean" ? body.archived : undefined,
            tags: Array.isArray(body.tags) ? body.tags.filter((tag): tag is string => typeof tag === "string") : undefined,
          }),
        );
      }
      if (parts[0] === "works" && parts[1] && method === "DELETE" && parts.length === 2) return sendJson(res, 200, manager.deleteWork(parts[1]));
      if (parts[0] === "works" && parts[1] && parts[2] === "workspaces" && parts.length === 3) {
        if (method === "GET") return sendJson(res, 200, { workspaces: manager.workspaces.list().filter((entry) => entry.workId === parts[1]) });
        if (method === "POST") {
          const body = await readJson(req);
          return sendJson(res, 201, manager.createWorkspace(parts[1], { cwd: String(body.cwd ?? ""), label: typeof body.label === "string" ? body.label : undefined }));
        }
      }
      if (parts[0] === "workspaces" && parts[1] && parts.length === 2 && method === "PATCH") {
        const body = await readJson(req);
        return sendJson(res, 200, manager.updateWorkspace(parts[1], { label: typeof body.label === "string" ? body.label : undefined, archived: typeof body.archived === "boolean" ? body.archived : undefined }));
      }
      if (parts[0] === "workspaces" && parts[1] && parts[2] === "repository" && parts.length === 3 && method === "GET") {
        return sendJson(res, 200, await manager.worktreeWorkspaces.inspect(parts[1]));
      }
      if (parts[0] === "workspaces" && parts[1] && parts[2] === "directories" && parts.length === 3 && method === "POST") {
        const body = await readJson(req, 4096);
        return sendJson(res, 201, manager.workspaces.createDirectory(parts[1], body.path));
      }
      if (parts[0] === "works" && parts[1] && parts[2] === "environment" && parts.length === 3) {
        if (method === "GET") return sendJson(res, 200, manager.preparation.settings(parts[1]));
        if (method === "PUT") { const body = await readJson(req); return sendJson(res, 200, manager.preparation.saveSettings(parts[1], body.expectedRevision, body.settings)); }
      }
      if (parts[0] === "workspaces" && parts[1] && parts[2] === "preparations") {
        if (parts.length === 3 && method === "GET") return sendJson(res, 200, { jobs: manager.preparation.list(parts[1]) });
        if (parts.length === 3 && method === "POST") return sendJson(res, 201, await manager.preparation.start(parts[1], await readJson(req) as unknown as import("@workbench/contracts").ApplyPreparationRequest));
        if (parts.length === 4 && parts[3] === "preview" && method === "POST") return sendJson(res, 200, await manager.preparation.preview(parts[1], await readJson(req) as unknown as import("@workbench/contracts").PreparationOptions));
      }
      if (parts[0] === "preparations" && parts[1] && parts.length === 2) {
        if (method === "GET") return sendJson(res, 200, manager.preparation.get(parts[1]));
        if (method === "DELETE") return sendJson(res, 200, await manager.preparation.cancel(parts[1]));
      }
      if (parts[0] === "workspaces" && parts[1] && parts[2] === "scm") {
        if (parts[3] === "github-actions") {
          if (parts.length === 4 && method === "GET") return sendJson(res, 200, manager.githubActions.list(parts[1]));
          if (parts.length === 4 && method === "POST") { const body = await readJson(req, 4096); return sendJson(res, 201, manager.githubActions.start(parts[1], String(body.previewId ?? ""), String(body.requestId ?? ""))); }
          if (parts.length === 5 && parts[4] === "context" && method === "POST") { const body = await readJson(req, 4096); return sendJson(res, 200, await manager.githubActions.inspect(parts[1], String(body.id ?? ""), String(body.revision ?? ""))); }
          if (parts.length === 5 && parts[4] === "templates" && method === "POST") { const body = await readJson(req, 4096); return sendJson(res, 200, await manager.github.templates(parts[1], String(body.id ?? ""), String(body.revision ?? ""))); }
          if (parts.length === 5 && parts[4] === "preview" && method === "POST") { const body = await readJson(req, 512 * 1024); return sendJson(res, 200, await manager.githubActions.prepare(parts[1], String(body.contextId ?? ""), body.action)); }
          if (parts.length === 5 && parts[4] === "draft" && method === "POST") { const body = await readJson(req, 4096); return sendJson(res, 200, manager.githubActions.draft(parts[1], String(body.contextId ?? ""))); }
          if (parts.length === 5 && parts[4] === "draft" && method === "PUT") { const body = await readJson(req, 80 * 1024); return sendJson(res, 200, manager.githubActions.saveDraft(parts[1], String(body.contextId ?? ""), body.draft as import("@workbench/contracts").GitHubDraft)); }
          if (parts.length === 6 && parts[5] === "recovery-preview" && method === "POST") { const body = await readJson(req, 4096); return sendJson(res, 200, await manager.githubActions.prepareRecovery(parts[1], parts[4]!, String(body.contextId ?? ""))); }
          if (parts.length === 6 && parts[5] === "recovery" && method === "POST") { const body = await readJson(req, 4096); return sendJson(res, 200, await manager.githubActions.acknowledgeRecovery(parts[1], parts[4]!, String(body.previewId ?? ""))); }
          if (parts.length === 5 && method === "GET") return sendJson(res, 200, await manager.githubActions.get(parts[1], parts[4]!, url.searchParams.get("reconcile") === "true"));
        }
        if (parts[3] === "github-discussion") {
          const discussions = manager.githubActions.discussions;
          if (parts.length === 4 && method === "POST") { const body = await readJson(req, 4096); return sendJson(res, 200, await discussions.load(parts[1], String(body.id ?? ""), String(body.revision ?? ""))); }
          if (parts.length === 5 && parts[4] === "draft" && method === "POST") { const body = await readJson(req, 4096); return sendJson(res, 200, discussions.draft(parts[1], String(body.id ?? ""))); }
          if (parts.length === 5 && parts[4] === "draft" && method === "PUT") { const body = await readJson(req, 512 * 1024); return sendJson(res, 200, discussions.saveDraft(parts[1], String(body.id ?? ""), body.draft as import("@workbench/contracts").GitHubDiscussionDraft)); }
        }
        if (parts.length === 4 && parts[3] === "github-feedback" && method === "GET") return sendJson(res, 200, manager.githubFeedback.list(parts[1]));
        if (parts.length === 4 && parts[3] === "github-feedback" && method === "POST") return sendJson(res, 201, await manager.githubFeedback.send(parts[1], await readJson(req, 16 * 1024) as unknown as import("@workbench/contracts").GitHubFeedbackRequest));
        if (parts.length === 4 && parts[3] === "github" && method === "GET") return sendJson(res, 200, await manager.github.binding(parts[1]));
        if (parts.length === 4 && parts[3] === "github" && method === "POST") return sendJson(res, 200, await manager.github.load(parts[1], await readJson(req, 16 * 1024) as unknown as import("@workbench/contracts").GitHubSelection));
        if (parts.length === 5 && parts[3] === "github" && ["check", "log"].includes(parts[4]!) && method === "POST") {
          const body = await readJson(req, 16 * 1024), args = [parts[1], String(body.id ?? ""), String(body.revision ?? ""), String(body.item ?? "")] as const;
          return sendJson(res, 200, await (parts[4] === "check" ? manager.github.details(...args) : manager.github.log(...args)));
        }
        if (parts.length === 4 && parts[3] === "reviews" && method === "GET") return sendJson(res, 200, manager.scmReviews.list(parts[1], url.searchParams.get("snapshot") ?? undefined));
        if (parts.length === 4 && parts[3] === "reviews" && method === "POST") return sendJson(res, 201, manager.scmReviews.create(parts[1], await readJson(req, 96 * 1024) as unknown as import("@workbench/contracts").ScmReviewCreate));
        if (parts.length === 5 && parts[3] === "reviews" && method === "PATCH") return sendJson(res, 200, manager.scmReviews.edit(parts[1], parts[4]!, await readJson(req, 96 * 1024) as unknown as import("@workbench/contracts").ScmReviewEdit));
        if (parts.length === 4 && parts[3] === "review-batches" && method === "POST") return sendJson(res, 201, await manager.scmReviews.send(parts[1], await readJson(req, 16 * 1024) as unknown as import("@workbench/contracts").ScmReviewBatchRequest));
        if (parts.length === 4 && parts[3] === "compare-preferences" && method === "GET") return sendJson(res, 200, { preferences: manager.sourceControl.comparisonPreferences(parts[1]) });
        if (parts.length === 4 && parts[3] === "compare-preferences" && method === "PUT") return sendJson(res, 200, { preferences: manager.sourceControl.saveComparisonPreferences(parts[1], await readJson(req, 12 * 1024) as unknown as import("@workbench/contracts").ScmComparisonPreferences) });
        if (parts.length === 4 && parts[3] === "compare" && method === "POST") return sendJson(res, 200, await manager.sourceControl.compare(parts[1], await readJson(req) as unknown as import("@workbench/contracts").ScmComparisonRequest));
        if (parts.length === 4 && parts[3] === "compare-diff" && method === "POST") { const body = await readJson(req); return sendJson(res, 200, await manager.sourceControl.compareDiff(parts[1], String(body.id ?? ""), String(body.revision ?? ""), String(body.path ?? ""))); }
        if (parts.length === 4 && parts[3] === "remotes" && method === "GET") return sendJson(res, 200, await manager.sourceControl.remoteInventory(parts[1]));
        if (parts.length === 4 && parts[3] === "push-preview" && method === "POST") return sendJson(res, 200, await manager.sourceControl.pushPreview(parts[1], await readJson(req) as unknown as import("@workbench/contracts").ScmRemoteRequest));
        if (parts.length === 3 && method === "GET") return sendJson(res, 200, await manager.sourceControl.status(parts[1]));
        if (parts.length === 4 && parts[3] === "diff" && method === "POST") { const body = await readJson(req); return sendJson(res, 200, await manager.sourceControl.diff(parts[1], String(body.path ?? ""), body.area as import("@workbench/contracts").ScmArea, String(body.expectedRevision ?? ""))); }
        if (parts.length === 4 && parts[3] === "conflict" && method === "POST") { const body = await readJson(req); return sendJson(res, 200, await manager.sourceControl.conflict(parts[1], String(body.path ?? ""), String(body.expectedRevision ?? ""))); }
        if (parts.length === 4 && parts[3] === "jobs" && method === "GET") return sendJson(res, 200, { jobs: manager.sourceControl.list(parts[1]) });
        if (parts.length === 4 && parts[3] === "jobs" && method === "POST") return sendJson(res, 201, await manager.sourceControl.start(parts[1], await readJson(req, 16 * 1024 * 1024) as unknown as import("@workbench/contracts").ScmRequest));
      }
      if (parts[0] === "scm-jobs" && parts[1] && parts.length === 2 && method === "GET") return sendJson(res, 200, manager.sourceControl.get(parts[1]));
      if (parts[0] === "scm-jobs" && parts[1] && parts.length === 2 && method === "DELETE") return sendJson(res, 200, await manager.sourceControl.interrupt(parts[1]));
      if (parts[0] === "workspaces" && parts[1] && parts[2] === "terminals" && parts.length === 3) {
        if (method === "GET") return sendJson(res, 200, manager.terminals.list(parts[1]));
        if (method === "POST") return sendJson(res, 201, manager.terminals.create(parts[1], await readJson(req) as unknown as import("@workbench/contracts").CreateTerminalRequest));
      }
      if (parts[0] === "workspaces" && parts[1] && parts[2] === "services" && parts.length === 3) {
        if (method === "GET") return sendJson(res, 200, manager.services.list(parts[1]));
        if (method === "POST") return sendJson(res, 201, await manager.services.start(parts[1], await readJson(req, 16_000) as unknown as import("@workbench/contracts").WorkspaceServiceStart));
      }
      if (parts[0] === "services" && parts[1] && parts[2] === "stop" && parts.length === 3 && method === "POST") {
        return sendJson(res, 200, await manager.services.stop(parts[1], await readJson(req, 2048) as unknown as import("@workbench/contracts").WorkspaceServiceOwner));
      }
      if (parts[0] === "services" && parts[1] && parts.length === 3) {
        if (parts[2] === "preview" && method === "POST" && options.servicePreviews) return sendJson(res, 201, options.servicePreviews.create(parts[1], "local", "local"));
        if (parts[2] === "logs" && method === "GET") return sendJson(res, 200, manager.services.search(parts[1], { query: url.searchParams.get("q") ?? "", caseSensitive: url.searchParams.get("caseSensitive") === "true" }));
        if (parts[2] === "proxy") {
          const controller = new AbortController();
          const abort = () => { if (!res.writableEnded) controller.abort(); }; res.once("close", abort);
          try {
            const headers = new Headers(); for (const [key, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(key, value);
            const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req, 8 * 1024 * 1024);
            const response = await manager.services.proxy(parts[1], url.searchParams.get("path") ?? "/", { method, headers, body, signal: controller.signal });
            res.statusCode = response.status;
            for (const key of ["content-type", "content-disposition", "etag", "last-modified", "content-range", "accept-ranges", "x-workbench-service-location"]) { const value = response.headers.get(key); if (value) res.setHeader(key, value); }
            // Project HTML is downloaded; it cannot execute in the authenticated Workbench origin.
            res.setHeader("content-security-policy", "sandbox; default-src 'none'"); res.setHeader("x-content-type-options", "nosniff");
            res.end(Buffer.from(await response.arrayBuffer())); return;
          } finally { res.removeListener("close", abort); }
        }
      }
      if (parts[0] === "services" && parts[1] && parts[2] === "preview" && parts[3] && parts.length === 4 && method === "DELETE" && options.servicePreviews) return sendJson(res, 200, options.servicePreviews.revoke(parts[1], parts[3], "local"));
      if (parts[0] === "services" && parts[1] && parts.length === 2 && method === "DELETE") return sendJson(res, 200, manager.services.forget(parts[1]));
      if (parts[0] === "terminals" && parts[1]) {
        if (parts.length === 3 && parts[2] === "replay" && method === "GET") return sendJson(res, 200, await manager.terminals.replay(parts[1]));
        if (parts.length === 3 && parts[2] === "search" && method === "GET") return sendJson(res, 200, manager.terminals.search(parts[1], { query: url.searchParams.get("q") ?? "", caseSensitive: url.searchParams.get("caseSensitive") === "true" }));
        if (parts.length === 2 && method === "GET") return sendJson(res, 200, manager.terminals.output(parts[1], Number(url.searchParams.get("cursor") ?? 0)));
        if (parts.length === 2 && method === "DELETE") return sendJson(res, 200, await manager.terminals.close(parts[1]));
        if (parts.length === 3 && method === "POST") {
          const body = await readJson(req);
          if (parts[2] === "input") return sendJson(res, 200, manager.terminals.input(parts[1], body.data));
          if (parts[2] === "resize") return sendJson(res, 200, manager.terminals.resize(parts[1], body.cols, body.rows, body.ownerId === undefined ? undefined : { ownerId: String(body.ownerId), intent: body.intent as "claim" | "update" }));
        }
      }
      if (parts[0] === "workspaces" && parts[1] && parts[2] === "worktrees" && parts.length === 3 && method === "POST") {
        const body = await readJson(req);
        return sendJson(res, 201, await manager.worktreeWorkspaces.connect(parts[1], String(body.path ?? ""), String(body.expectedHead ?? "")));
      }
      if (parts[0] === "works" && parts[1] && parts[2] === "worktree-creations" && parts.length === 3) {
        if (method === "GET") return sendJson(res, 200, manager.worktreeWorkspaces.list(parts[1]));
        if (method === "POST") return sendJson(res, 202, manager.worktreeWorkspaces.start(parts[1], await readJson(req) as unknown as import("@workbench/contracts").CreateWorktreeWorkspaceRequest));
      }
      if (parts[0] === "worktree-creations" && parts[1] && parts.length === 2 && method === "DELETE") {
        return sendJson(res, 200, manager.worktreeWorkspaces.cancel(parts[1]));
      }
      if (parts[0] === "layouts" && parts[1] && parts.length === 2) {
        if (method === "GET") return sendJson(res, 200, { record: manager.layouts.read(parts[1]) });
        if (method === "PUT") {
          const body = await readJson(req);
          return sendJson(res, 200, { record: manager.layouts.write(parts[1], body.expectedRevision, body.layout) });
        }
      }
      if (parts[0] === "works" && parts[1] && parts[2] === "sessions" && method === "POST") {
        const body = await readJson(req);
        return sendJson(
          res,
          201,
          manager.shown(await (body.worktree === true ? manager.createIsolatedSession.bind(manager) : async (workId: string, request: CreateSessionRequest) => manager.createSession(workId, request))(parts[1], {
            provider: body.provider as Provider,
            workspaceId: typeof body.workspaceId === "string" ? body.workspaceId : undefined,
            purpose: body.purpose as string | undefined,
            model: (body.model as string | null) ?? null,
            profileId: typeof body.profileId === "string" ? body.profileId : null,
            effort: (body.effort as string | null) ?? null,
            access: isAccessMode(body.access) ? body.access : null,
            // 0.6.2 B1: no value is on (every conversation); false only when the person switched it off first.
            browser: typeof body.browser === "boolean" ? body.browser : undefined,
          })),
        );
      }
      // "그림": draw with GPT Image through Codex, the drawings, templates, and picture files of a work.
      if (parts[0] === "sessions" && parts[1] && parts[2] === "images" && method === "POST" && parts.length === 3) {
        return sendJson(res, 202, await manager.images.draw(parts[1], parseDrawRequest(await readJson(req))));
      }
      if (parts[0] === "images" && parts[1] && method === "GET" && parts.length === 2) return sendJson(res, 200, manager.images.get(decodeURIComponent(parts[1])));
      // (0.6.3 D) 문서 / AI 작업 산출물: the person moves documents, clears work files at once, and sorts piled-up documents.
      if (path === "/api/shelf" && method === "POST") {
        const body = await readJson(req);
        if (body.place !== "docs" && body.place !== "work") throw new HttpError(400, "invalid_place", "문서나 AI 작업 산출물 가운데 하나를 골라 주세요.");
        const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string").slice(0, 5000) : [];
        return sendJson(res, 200, { artifacts: manager.setShelf(ids, body.place) });
      }
      if (path === "/api/shelf/clear" && method === "POST") {
        const body = await readJson(req);
        if (typeof body.workId !== "string" || (body.action !== "unlisted" && body.action !== "trash")) throw new HttpError(400, "invalid_clear", "프로젝트와 할 일(목록에서 빼기·휴지통)을 주세요.");
        const days = typeof body.olderThanDays === "number" ? body.olderThanDays : null;
        const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string").slice(0, 5000) : null;
        return sendJson(res, 200, manager.clearWorkFiles(body.workId, body.action, { olderThanDays: days, ids }));
      }
      if (parts[0] === "doc-sort") {
        const scopeOf = (value: unknown): DocSortScope => {
          const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
          if (raw.kind === "all") return { kind: "all" };
          if ((raw.kind === "folder" || raw.kind === "work") && typeof raw.id === "string" && raw.id) return { kind: raw.kind, id: raw.id };
          throw new HttpError(400, "invalid_scope", "정리할 범위(전체·폴더·프로젝트)를 주세요.");
        };
        if (method === "POST" && parts[1] === "preview" && parts.length === 2) return sendJson(res, 200, manager.docSortPreview(scopeOf((await readJson(req)).scope)));
        if (method === "POST" && parts[1] === "apply" && parts.length === 2) {
          const body = await readJson(req);
          const flip = Array.isArray(body.flip) ? body.flip.filter((reason): reason is ShelfReason => typeof reason === "string" && reason in SHELF_REASON_LABEL) : [];
          return sendJson(res, 200, manager.docSortApply(scopeOf(body.scope), flip));
        }
        if (method === "POST" && parts[1] === "undo" && parts.length === 2) return sendJson(res, 200, manager.docSortUndo());
        if (method === "GET" && parts[1] === "hint" && parts.length === 2) return sendJson(res, 200, manager.docSortHint());
        if (method === "POST" && parts[1] === "hint" && parts[2] === "dismiss" && parts.length === 3) return sendJson(res, 200, manager.dismissDocSortHint());
      }
      // (0.6.3 G3) The engine picked on a card that asked; 설정 › AI 엔진 › 그림을 그릴 엔진 (with agy's remaining quota).
      if (parts[0] === "images" && parts[1] && parts[2] === "engine" && method === "POST" && parts.length === 3) {
        const body = await readJson(req);
        if (body.engine !== "gemini" && body.engine !== "codex") throw new HttpError(400, "invalid_engine", "Gemini나 Codex를 골라 주세요.");
        return sendJson(res, 200, await manager.images.pickEngine(decodeURIComponent(parts[1]), body.engine));
      }
      // (0.6.3 G4) A layer exported from Flow, brought onto a drawn picture's card (raw bytes; the file name in the query).
      if (parts[0] === "images" && parts[1] && parts[2] === "layers" && method === "POST" && parts.length === 3) {
        return sendJson(res, 200, manager.images.importLayer(decodeURIComponent(parts[1]), url.searchParams.get("name") ?? "layer", await readBody(req, 60_000_000)));
      }
      if (path === "/api/draw-engine" && method === "GET") return sendJson(res, 200, await manager.drawEngineView());
      if (path === "/api/draw-engine" && method === "PUT") {
        const body = await readJson(req);
        manager.enginePrefs.setDrawEngine(body.setting && typeof body.setting === "object" ? (body.setting as Record<string, unknown>) : {});
        bus.publish({ type: "drawEngine.changed" });
        return sendJson(res, 200, await manager.drawEngineView());
      }
      if (path === "/api/image-templates" && method === "GET") return sendJson(res, 200, manager.images.templates());
      if (path === "/api/image-templates" && method === "PUT") return sendJson(res, 200, manager.images.saveTemplates(await readJson(req)));
      if (parts[0] === "works" && parts[1] && parts[2] === "image" && method === "GET") {
        const file = manager.images.file(parts[1], url.searchParams.get("path") ?? "", url.searchParams.get("workspaceId") ?? undefined);
        res.writeHead(200, { "content-type": file.type, "cache-control": "no-cache", "x-content-type-options": "nosniff" });
        createReadStream(file.path).pipe(res);
        return;
      }
      if (path === "/api/tasks" && method === "GET") return sendJson(res, 200, manager.shown(manager.tasks.list({
        workId: url.searchParams.get("workId") || undefined, workspaceId: url.searchParams.get("workspaceId") || undefined,
        parentSessionId: url.searchParams.get("parentSessionId") || undefined, activeOnly: url.searchParams.get("active") === "1",
      })));
      if (path === "/api/tasks/native-refresh" && method === "POST") {
        const body = await readJson(req, 2048);
        return sendJson(res, 200, manager.shown(await manager.tasks.refreshNative(String(body.sessionId ?? ""))));
      }
      if (path === "/api/tasks/native-history" && method === "GET") {
        const sessionId = url.searchParams.get("sessionId"), runId = url.searchParams.get("runId");
        const task = manager.tasks.list().tasks.find(entry => entry.sessionId === sessionId && entry.runId === runId && entry.executorKind === "native_agent");
        if (!task) throw new HttpError(404, "native_task_missing", "현재 하위 작업을 다시 불러와 주세요.");
        return sendJson(res, 200, manager.shown(await manager.tasks.nativeDetail(task)));
      }
      if (path === "/api/agent-profiles" && method === "GET") return sendJson(res, 200, { profiles: manager.profiles.list() });
      if (path === "/api/agent-profiles" && method === "POST") return sendJson(res, 201, manager.profiles.save(await readJson(req, 24_000) as unknown as import("@workbench/contracts").AgentProfileInput));
      if (parts[0] === "agent-profiles" && parts[1] && parts.length === 2) {
        const id = decodeURIComponent(parts[1]);
        if (method === "PUT") { const body = await readJson(req, 24_000); return sendJson(res, 200, manager.profiles.save(body as unknown as import("@workbench/contracts").AgentProfileInput, id, Number(body.expectedRevision))); }
        if (method === "DELETE") { const body = await readJson(req, 1_000); return sendJson(res, 200, manager.removeAgentProfile(id, Number(body.expectedRevision))); }
      }
      if (path === "/api/automation/submit" && method === "POST") return sendJson(res, 202, await manager.tasks.submit(await readJson(req, 110_000) as unknown as import("@workbench/contracts").SubmitCommand));
      if (path === "/api/task-commands" && method === "POST") return sendJson(res, 202, await manager.tasks.command(await readJson(req, 16_000) as unknown as import("@workbench/contracts").TaskCommand));
      if (parts[0] === "task-commands" && parts[1] && parts.length === 2 && method === "GET") {
        const receipt = manager.tasks.receipt(decodeURIComponent(parts[1]));
        if (!receipt) throw new HttpError(404, "task_receipt_missing", "아직 접수되지 않은 명령입니다.");
        return sendJson(res, 200, receipt);
      }
      if (parts[0] === "sessions" && parts[1]) {
        const sessionId = parts[1];
        if (method === "GET" && parts.length === 3 && parts[2] === "removal") return sendJson(res, 200, manager.sessionRemoval(sessionId));
        if (method === "DELETE" && parts.length === 2) return sendJson(res, 200, manager.deleteSession(sessionId));
        if (method === "GET" && parts[2] === "items") return sendJson(res, 200, manager.items(sessionId));
        if (method === "PATCH" && parts.length === 2) {
          const body = await readJson(req);
          return sendJson(
            res,
            200,
            manager.shown(manager.updateSession(sessionId, {
              purpose: typeof body.purpose === "string" ? body.purpose : undefined,
              profileId: body.profileId === null ? null : typeof body.profileId === "string" ? body.profileId : undefined,
              model: body.model === undefined ? undefined : ((body.model as string | null) ?? null),
              effort: body.effort === undefined ? undefined : ((body.effort as string | null) ?? null),
              pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
              sort: body.sort === undefined ? undefined : Number(body.sort),
              archived: typeof body.archived === "boolean" ? body.archived : undefined,
              seen: typeof body.seen === "boolean" ? body.seen : undefined,
              access: body.access === undefined ? undefined : body.access === null ? null : (body.access as AccessMode),
              browser: typeof body.browser === "boolean" ? body.browser : undefined,
              muted: typeof body.muted === "boolean" ? body.muted : undefined,
            })),
          );
        }
        if (method === "POST" && parts[2] === "compact") return sendJson(res, 202, await manager.compact(sessionId));
        if (method === "GET" && parts[2] === "commands") return sendJson(res, 200, { commands: await manager.commands(sessionId) });
        // 작업 폴더 바꾸기 (the PC's folder chooser; never a paired phone's route): moved, or a new conversation there.
        if (method === "POST" && parts[2] === "folder" && parts.length === 3) {
          const result = manager.sessionFolder(sessionId, String((await readJson(req)).cwd ?? ""));
          return sendJson(res, 200, { session: manager.shown(result.session), moved: result.moved });
        }
        if (method === "POST" && parts[2] === "fork") return sendJson(res, 201, manager.shown(await manager.forkBefore(sessionId, String((await readJson(req)).itemId ?? ""))));
        if (method === "GET" && parts[2] === "worktree" && parts.length === 3) return sendJson(res, 200, await manager.worktreeChanges(sessionId));
        if (method === "POST" && parts[2] === "worktree" && parts[3] === "apply") return sendJson(res, 200, await manager.applyWorktree(sessionId));
        if (method === "POST" && parts[2] === "worktree" && parts[3] === "discard") return sendJson(res, 200, await manager.discardWorktree(sessionId));
        if (method === "POST" && parts[2] === "export") {
          const body = await readJson(req);
          const target = body.target === "path" ? "path" : body.target === "text" ? "text" : "work";
          // From a paired phone (the device gateway names it): what lies outside its projects is not named.
          const device = typeof req.headers["x-workbench-device"] === "string" ? options.devices?.registry.get(req.headers["x-workbench-device"]) : undefined;
          const scope = typeof req.headers["x-workbench-device"] === "string" ? (device?.allProjects === true ? undefined : device?.workIds ?? []) : undefined;
          return sendJson(res, 200, manager.exportMarkdown(sessionId, { target, path: typeof body.path === "string" ? body.path : undefined, tools: body.tools === true }, scope));
        }
        if (method === "POST" && parts[2] === "messages") {
          const body = await readJson(req);
          return sendJson(
            res,
            202,
            await manager.send(
              sessionId,
              String(body.requestId ?? ""),
              String(body.text ?? ""),
              parseRefs(body.refs),
              null,
              parseCreate(body.create),
              body.mode === "steer" || body.mode === "queue" || body.mode === "interrupt" ? body.mode : "auto",
              {
                attachments: parseAttachments(body.attachments),
                plan: body.plan === true,
                notes: Array.isArray(body.notes) ? body.notes.filter((note): note is string => typeof note === "string").slice(0, 20) : [],
                omitChanges: Array.isArray(body.omitChanges) ? body.omitChanges.filter((line): line is string => typeof line === "string").slice(0, 50) : [],
                // Typed into this PC's composer: the person's draft while it waits (R6).
                draft: true,
                // Only the local composer supplies the PC actor. A paired screen also uses this
                // route, and neither the message text nor the request body can supply its authority.
                ...(req.headers["x-workbench-device"] === undefined ? { actor: { kind: "person" as const } } : {}),
              },
            ),
          );
        }
        if (parts[2] === "queue" && parts[3]) {
          const queuedId = decodeURIComponent(parts[3]);
          if (method === "DELETE" && parts.length === 4) return sendJson(res, 200, manager.shown(manager.cancelQueued(sessionId, queuedId)));
          if (method === "PATCH" && parts.length === 4) {
            const body = await readJson(req);
            return sendJson(res, 200, manager.shown(manager.updateQueued(sessionId, queuedId, String(body.text ?? ""))));
          }
          if (method === "POST" && parts[4] === "send") {
            // 0.6.4 K1: `{ mode: "interrupt" }` is 「멈추고 바로 보내기」; no body is 「지금 끼어들기」 / 「지금 보내기」.
            const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
            return sendJson(res, 202, await manager.sendQueued(sessionId, queuedId, body.mode === "interrupt" ? "interrupt" : "steer"));
          }
        }
        if (method === "POST" && parts[2] === "interrupt") {
          await manager.interrupt(sessionId);
          return sendJson(res, 202, { ok: true });
        }
        if (method === "POST" && parts[2] === "approvals" && parts[3]) {
          const body = await readJson(req);
          await manager.answerApproval(sessionId, decodeURIComponent(parts[3]), body.decision as never, body.response);
          return sendJson(res, 200, { ok: true });
        }
      }
      if (parts[0] === "works" && parts[1] && parts[2] === "pages" && method === "POST") {
        const body = await readJson(req);
        return sendJson(res, 201, manager.createPage(parts[1], typeof body.name === "string" ? body.name : "", typeof body.workspaceId === "string" ? body.workspaceId : undefined));
      }
      if (parts[0] === "works" && parts[1] && parts[2] === "office-documents" && method === "POST") {
        const body = await readJson(req);
        return sendJson(res, 201, await manager.createOfficeDocument(parts[1], {
          format: body.format as never,
          name: typeof body.name === "string" ? body.name : undefined,
          workspaceId: typeof body.workspaceId === "string" ? body.workspaceId : undefined,
          sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
        }));
      }
      if (parts[0] === "works" && parts[1] && parts[2] === "designs" && method === "POST") {
        const body = await readJson(req, 64_000_000);
        const preset = (typeof body.preset === "string" && body.preset in DESIGN_PRESETS ? body.preset : "square") as DesignPreset;
        return sendJson(res, 201, manager.createDesign(parts[1], String(body.name ?? ""), preset, typeof body.text === "string" ? body.text : null, typeof body.workspaceId === "string" ? body.workspaceId : undefined));
      }
      if (path === "/api/schedules" && method === "GET") return sendJson(res, 200, manager.shown({ schedules: manager.schedules.all() }));
      if (path === "/api/schedules" && method === "POST") {
        const body = await readJson(req);
        return sendJson(res, 201, manager.shown(manager.schedules.create({ sessionId: String(body.sessionId ?? ""), text: String(body.text ?? ""), when: body.when as never, policy: body.policy as never, draft: true })));
      }
      if (parts[0] === "schedules" && parts[1] && parts[2] === "history") {
        const scheduleId = decodeURIComponent(parts[1]);
        if (method === "GET" && parts.length === 3) return sendJson(res, 200, { occurrences: manager.schedules.journal.list(scheduleId) });
        if (method === "POST" && parts[3] && parts[4] === "reconcile") {
          const id = decodeURIComponent(parts[3]), row = manager.schedules.journal.get(id);
          if (row?.scheduleId !== scheduleId) throw new HttpError(404, "occurrence_missing", "예약 실행 기록을 찾지 못했습니다.");
          return sendJson(res, 200, manager.schedules.journal.reconcile(id));
        }
      }
      if (parts[0] === "schedules" && parts[1] && parts.length === 2 && method === "PATCH") {
        const body = await readJson(req);
        return sendJson(res, 200, manager.shown(manager.schedules.update(decodeURIComponent(parts[1]), { enabled: typeof body.enabled === "boolean" ? body.enabled : undefined })));
      }
      if (parts[0] === "schedules" && parts[1] && parts.length === 2 && method === "DELETE") {
        manager.schedules.remove(decodeURIComponent(parts[1]));
        return sendJson(res, 200, { ok: true });
      }
      if (method === "GET" && path === "/api/import") {
        const provider = url.searchParams.get("provider");
        if (provider !== "claude" && provider !== "codex") throw new HttpError(400, "invalid_provider", "엔진을 골라 주세요.");
        return sendJson(res, 200, { candidates: await manager.importCandidates(provider, url.searchParams.get("q") ?? "") });
      }
      if (method === "POST" && path === "/api/import") {
        const body = await readJson(req);
        if (body.provider !== "claude" && body.provider !== "codex") throw new HttpError(400, "invalid_provider", "엔진을 골라 주세요.");
        return sendJson(res, 201, manager.shown(await manager.importSession({ provider: body.provider, nativeSessionId: String(body.nativeSessionId ?? "") })));
      }
      // A file dropped from the PC's file manager as its path (file:// list): the PC's own window only.
      if (method === "POST" && path === "/api/attachments/local") return sendJson(res, 201, manager.attachLocal(String((await readJson(req)).path ?? "")));
      if (method === "POST" && path === "/api/attachments") {
        const data = await readBody(req, 26 * 1024 * 1024);
        const name = decodeURIComponent(String(req.headers["x-file-name"] ?? "첨부"));
        return sendJson(res, 201, manager.attachments.save(data, name, String(req.headers["content-type"] ?? "")));
      }
      if (method === "GET" && parts[0] === "attachments" && parts[1] && parts.length === 2) {
        const file = manager.attachments.path(decodeURIComponent(parts[1]));
        res.writeHead(200, { "content-type": attachmentType(file), "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
        createReadStream(file).pipe(res);
        return;
      }
      if (method === "GET" && path === "/api/views/timeline" && options.timeline) {
        const since = Number(url.searchParams.get("since") ?? 0);
        // An explicit window (a past week or month); without `until`, everything since `since` as before.
        const until = url.searchParams.has("until") ? Number(url.searchParams.get("until")) : NaN;
        const from = Number.isFinite(since) ? since : 0;
        return sendJson(res, 200, options.timeline(from, Number.isFinite(until) && until > from ? until : undefined));
      }
      if (method === "GET" && path === "/api/activity/history" && options.history) {
        const filter = url.searchParams.get("filter") ?? "all";
        if (filter !== "all" && filter !== "attention" && filter !== "done" && filter !== "problem") throw new HttpError(400, "invalid_filter", "알 수 없는 기록 거르기입니다.");
        const limit = Number(url.searchParams.get("limit") ?? 100);
        return sendJson(res, 200, options.history({ before: url.searchParams.get("before"), limit: Number.isFinite(limit) ? limit : 100, workId: url.searchParams.get("workId") || null, filter }));
      }
      if (method === "GET" && path === "/api/fonts") return sendJson(res, 200, { fonts: systemFonts() });
      if (method === "GET" && path === "/api/memory") return sendJson(res, 200, await memory.read());
      // "쉬는 엔진 지금 끄기" (B1): idle engines only; the readout reads again at once.
      if (method === "POST" && path === "/api/engines/close-idle") {
        const result = manager.closeIdleEngines();
        memory.forget?.();
        return sendJson(res, 200, result);
      }
      // The resource manager (0.5.3): what runs, what waits and why; its settings; "지금 바로 실행" (the window's key).
      if (method === "GET" && path === "/api/resources") return sendJson(res, 200, manager.resources.state());
      if (method === "PUT" && path === "/api/resources/settings") {
        const body = await readJson(req, 4_000);
        if ((body.mode !== undefined && body.mode !== "auto" && body.mode !== "manual") || (body.manual !== undefined && typeof body.manual !== "number") || (body.background !== undefined && typeof body.background !== "boolean") || (body.cap !== undefined && body.cap !== null && typeof body.cap !== "number"))
          throw new HttpError(400, "resource_settings", "동시에 돌리는 작업 설정이 올바르지 않습니다.");
        return sendJson(res, 200, manager.resources.updateSettings({ ...(body.mode !== undefined ? { mode: body.mode as "auto" | "manual" } : {}), ...(typeof body.manual === "number" ? { manual: body.manual } : {}), ...(typeof body.background === "boolean" ? { background: body.background } : {}), ...(body.cap !== undefined ? { cap: body.cap as number | null } : {}) }));
      }
      if (method === "POST" && path === "/api/resources/run-now") {
        const body = await readJson(req, 4_000);
        if (typeof body.sessionId !== "string" || typeof body.requestId !== "string") throw new HttpError(400, "run_now", "바로 실행할 요청이 올바르지 않습니다.");
        return sendJson(res, 200, await manager.runNow(body.sessionId, body.requestId));
      }
      // The conversations this window shows now (A11): an idle engine of one not on screen is closed sooner.
      if (method === "POST" && path === "/api/sessions/on-screen") {
        const body = await readJson(req, 64_000);
        const client = typeof body.client === "string" ? body.client.slice(0, 80) : "";
        if (!client || !Array.isArray(body.ids)) throw new HttpError(400, "invalid_on_screen", "화면에 보이는 대화 목록이 올바르지 않습니다.");
        return sendJson(res, 200, manager.setShown(client, body.ids.filter((id): id is string => typeof id === "string").slice(0, 200)));
      }
      if (options.officeMcp && method === "POST" && path === "/api/office-mcp/invoke") {
        const body = await readJson(req, 16_000);
        if (!Array.isArray(body.args) || body.args.length > 1) throw new HttpError(400, "mcp_request", "MCP 설정 요청이 올바르지 않습니다.");
        return sendJson(res, 200, await options.officeMcp.invoke(String(body.channel), body.args));
      }
      if (options.officeControl && parts[0] === "office-control") {
        if (method === "GET" && !parts[1]) return sendJson(res, 200, options.officeControl.list(url.searchParams.get("windowId") ?? "", url.searchParams.get("main") === "1"));
        if (method === "POST" && parts[1] === "open") return sendJson(res, 200, await options.officeControl.handle({ cmd: "open", path: String((await readJson(req)).path ?? "") }));
        if (method === "POST" && parts[1]) {
          const body = await readJson(req, 16_100_000);
          return sendJson(res, 200, options.officeControl.reply(parts[1], String(body.windowId ?? ""), body.reply));
        }
      }
      if (method === "GET" && path === "/api/document-views") return sendJson(res, 200, { views: manager.documents.registry.list() });
      if (method === "POST" && path === "/api/document-references") {
        const body = await readJson(req);
        return sendJson(res, 200, { refs: manager.documents.resolveReferences(body.refs) });
      }
      if (method === "DELETE" && parts[0] === "document-views" && parts[1]) {
        const body = await readJson(req);
        manager.documents.registry.close(parts[1], String(body.windowId ?? ""));
        await imageOutputs.reconcile();
        await pdfImages.prune();
        manager.office.reconcileViews();
        return sendJson(res, 200, { ok: true });
      }
      if (method === "GET" && path === "/api/tools") return sendJson(res, 200, manager.tools());
      if (method === "POST" && path === "/api/office-cli/input" && options.officeCliInput) return sendJson(res, 200, await options.officeCliInput());
      if (method === "POST" && path === "/api/tools/refresh") return sendJson(res, 200, await manager.refreshTools());
      if (method === "POST" && path === "/api/tools/ieumoffice/install") return sendJson(res, 202, manager.installIeumOffice());
      if (method === "POST" && path === "/api/tools/ieumoffice/link") {
        const body = await readJson(req);
        if (typeof body.path !== "string" || !body.path.trim()) throw new HttpError(400, "ieum_app_path", "설치한 이음오피스 앱 위치를 선택해 주세요.");
        return sendJson(res, 200, manager.ieumDesktop.link(body.path));
      }
      if (method === "GET" && path === "/api/integrations") return sendJson(res, 200, await manager.integrations());
      if (method === "POST" && path.startsWith("/api/integrations/")) {
        const body = await readJson(req);
        const to = body.to === "claude" ? "claude" : body.to === "codex" ? "codex" : null;
        if (!to) throw new HttpError(400, "bad_target", "어느 엔진에 넣을지 정해 주세요.");
        if (path === "/api/integrations/mcp/copy") return sendJson(res, 200, await manager.copyMcp(String(body.name ?? ""), to));
        if (path === "/api/integrations/skills/copy") return sendJson(res, 200, await manager.copySkill(String(body.name ?? ""), to));
        if (path === "/api/integrations/ieum-skill") return sendJson(res, 200, await manager.installIeumSkill(to));
      }
      // 불러오기 / 내보내기 (hangul-convert.ts): the dialogs' choices, the person's templates, files into a project.
      if (method === "GET" && path === "/api/hangul-convert/choices") return sendJson(res, 200, manager.hangulConvert.choices());
      if (method === "POST" && path === "/api/hangul-templates") {
        const body = await readJson(req, 16_000);
        if (typeof body.path !== "string" || !isAbsolute(body.path)) throw new HttpError(400, "template_path", "양식으로 등록할 HWPX 파일을 골라 주세요.");
        await manager.hangulConvert.templates.register(body.path, typeof body.name === "string" ? { name: body.name } : {});
        return sendJson(res, 200, manager.hangulConvert.choices());
      }
      if (parts[0] === "works" && parts[1] && method === "POST" && parts.length === 3 && (parts[2] === "import-documents" || parts[2] === "import-upload" || parts[2] === "convert-to-markdown")) {
        const convert = manager.hangulConvert;
        if (parts[2] === "import-upload") {
          const name = decodeURIComponent(String(req.headers["x-file-name"] ?? ""));
          const workspaceId = typeof req.headers["x-workspace-id"] === "string" ? req.headers["x-workspace-id"] : undefined;
          return sendJson(res, 200, { files: [convert.importUpload(parts[1], name, await readBody(req, 200 * 1024 * 1024), workspaceId)] });
        }
        const body = await readJson(req, 64_000);
        const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : undefined;
        if (parts[2] === "import-documents") return sendJson(res, 200, { files: convert.importFiles(parts[1], body.paths, workspaceId) });
        return sendJson(res, 200, await convert.convertFile(parts[1], body.path, body, workspaceId));
      }
      if (parts[0] === "works" && parts[1] && parts[2] === "artifacts" && method === "POST") {
        const body = await readJson(req);
        return sendJson(res, 200, manager.openFile(parts[1], String(body.path ?? ""), typeof body.workspaceId === "string" ? body.workspaceId : undefined, typeof body.sessionId === "string" ? body.sessionId : undefined));
      }
      // Pictures in documents: R2 settings, pasted images, Markdown preview pictures, the desktop clipboard's picture.
      if (options.docImages && (await routeDocImages(options.docImages, req, res, url))) return;
      if (options.calendar && (await routeCalendar(options.calendar, req, res, url))) return;
      if (parts[0] === "artifacts" && parts[1]) {
        const documents = manager.documents;
        const artifactId = parts[1];
        const revision = url.searchParams.get("revision") ? Number(url.searchParams.get("revision")) : undefined;
        // "삭제" (to the app's trash, or off the list for a file the app does not manage), restore, delete for good.
        if (method === "DELETE" && parts.length === 3 && parts[2] === "registration") return sendJson(res, 200, manager.documents.forgetRegistration(artifactId));
        if (method === "GET" && parts[2] === "removal" && parts.length === 3) return sendJson(res, 200, manager.documentRemoval(artifactId));
        if (method === "POST" && parts[2] === "remove" && parts.length === 3) {
          const body = await readJson(req);
          if (body.action !== "trash" && body.action !== "unlisted" && body.action !== "system-trash") throw new HttpError(400, "removal_action", "할 일(trash·unlisted)이 필요합니다.");
          return sendJson(res, 200, manager.removeDocument(artifactId, { action: body.action }));
        }
        if (method === "POST" && parts[2] === "restore" && parts.length === 3) return sendJson(res, 200, manager.restoreDocument(artifactId));
        // 이름 바꾸기: the file renamed inside its folder (refused while its AI works; undo = renaming back).
        if (method === "POST" && parts[2] === "rename" && parts.length === 3) {
          const body = await readJson(req);
          return sendJson(res, 200, manager.renameDocument(artifactId, typeof body.name === "string" ? body.name : ""));
        }
        // "Markdown 문서로 변환" (불러오기) and "한글 문서로 내보내기…": a NEW document beside this one (hangul-convert.ts).
        if (method === "POST" && parts[2] === "convert-to-markdown" && parts.length === 3) return sendJson(res, 200, await manager.hangulConvert.convertDocument(artifactId, await readJson(req, 16_000)));
        if (method === "POST" && parts[2] === "export-hangul" && parts.length === 3) return sendJson(res, 200, await manager.hangulConvert.exportDocument(artifactId, await readJson(req, 16_000)));
        // IeumOffice v0.13.0's converters (office-convert.ts): "변환해서 열기" of a .doc/.ppt/.ods, and a Word
        // document → Hangul in two steps (the ledger first, the file only after 저장). The Word editor sends its
        // document as it is open (octet-stream, the options in the query); the list sends JSON (the recorded revision).
        if (method === "POST" && parts[2] === "open-converted" && parts.length === 3) return sendJson(res, 200, await manager.hangulConvert.openConverted(artifactId));
        if (method === "POST" && parts[2] === "word-to-hangul" && parts.length === 3) {
          if (String(req.headers["content-type"] ?? "").startsWith("application/octet-stream")) {
            const query = url.searchParams;
            const options = { format: query.get("format") ?? undefined, name: query.get("name") ?? undefined, passwordSet: query.get("passwordSet") === "1" };
            return sendJson(res, 200, await manager.hangulConvert.prepareWordHangul(artifactId, options, await readBody(req, 200 * 1024 * 1024)));
          }
          // A paired phone (the device gateway names it; no device can set this header itself) has its own share of pending conversions.
          const device = typeof req.headers["x-workbench-device"] === "string" ? `device:${req.headers["x-workbench-device"]}` : undefined;
          return sendJson(res, 200, await manager.hangulConvert.prepareWordHangul(artifactId, await readJson(req, 16_000), undefined, device));
        }
        if (method === "POST" && parts[2] === "word-to-hangul" && parts[3] === "commit" && parts.length === 4) return sendJson(res, 200, await manager.hangulConvert.commitWordHangul(artifactId, (await readJson(req, 16_000)).ticket));
        if (method === "POST" && parts[2] === "save-copy" && parts.length === 3) {
          const body = await readJson(req);
          const copied = manager.saveDocumentCopy(artifactId, typeof body.to === "string" ? body.to : "");
          // 0.5.8 53c (C2): a copy the person saved is an opening of that revision (a fact, recorded once).
          try { manager.documentOpened?.(artifactId, documents.get(artifactId).revision, typeof req.headers["x-workbench-device"] === "string" ? "phone" : "pc", "copy"); } catch { /* the fact never fails the copy */ }
          return sendJson(res, 200, copied);
        }
        if (method === "GET" && parts[2] === "trash-file" && parts.length === 3) {
          const file = documents.trashFile(artifactId);
          res.writeHead(200, { "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}` });
          createReadStream(file).pipe(res);
          return;
        }
        if (method === "DELETE" && parts.length === 2) return sendJson(res, 200, manager.purgeDocument(artifactId));
        if (method === "POST" && parts[2] === "pdf-image-outputs") {
          let body: Record<string, any>;
          try { body = JSON.parse((await readBody(req, parts[4] === "write" ? 280_010_000 : 10_000)).toString("utf8")); }
          catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, "pdf_images", "PDF 그림 출력 요청을 확인해 주세요."); }
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "pdf_images", "PDF 그림 출력 요청을 확인해 주세요.");
          const access = documentAccess(req);
          if (parts[3] && parts[4] === "write") return sendJson(res, 200, await pdfImages.write(artifactId, parts[3], body, access));
          if (parts[3] && parts[4] === "finish") return sendJson(res, 200, await pdfImages.finish(artifactId, parts[3], body.success, access));
          if (!parts[3]) return sendJson(res, 200, await pdfImages.prepare(artifactId, body.revision, body.path, body.name, access));
          throw new HttpError(400, "pdf_images", "PDF 그림 출력 요청을 확인해 주세요.");
        }
        if (method === "POST" && parts[2] === "image-outputs") {
          let body: Record<string, any>;
          try { body = JSON.parse((await readBody(req, 70_010_000)).toString("utf8")); }
          catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, "image_output", "그림 출력 요청을 확인해 주세요."); }
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "image_output", "그림 출력 요청을 확인해 주세요.");
          const access = documentAccess(req);
          if (parts[3] && parts[4] === "write") return sendJson(res, 200, await imageOutputs.write(artifactId, parts[3], body.page, body.base64, access));
          if (parts[3] && parts[4] === "finish") return sendJson(res, 200, await imageOutputs.finish(artifactId, parts[3], body.success, access));
          if (!parts[3]) return sendJson(res, 200, await imageOutputs.prepare(artifactId, body.revision, body.path, body.name, access));
          throw new HttpError(400, "image_output", "그림 출력 요청을 확인해 주세요.");
        }
        if (method === "POST" && parts[2] === "outputs") {
          if (parts[3]) return sendJson(res, 201, await outputs.commit(artifactId, parts[3], await readBody(req, Math.max(201_000_004, HWP_SAVE_BODY_MAX)), url.searchParams.get("replace") === "1", documentAccess(req), url.searchParams.has("sourceRevision") ? Number(url.searchParams.get("sourceRevision")) : undefined, url.searchParams.get("generatedId") ?? undefined));
          const body = await readJson(req);
          return sendJson(res, 200, outputs.prepare(artifactId, Number(body.revision), String(body.path ?? ""), documentAccess(req), body.longJob === true));
        }
        if (method === "POST" && parts[2] === "views") {
          const registration = documents.registry.open(artifactId, await readJson(req) as DocumentViewInput);
          manager.office.reconcileViews();
          // 0.5.8 53c (C2): the person has this revision open in a tab — recorded once per revision (bots/result-service.ts).
          try { manager.documentOpened?.(artifactId, registration.view.revision, typeof req.headers["x-workbench-device"] === "string" ? "phone" : "pc", "tab"); } catch { /* the fact never fails the view */ }
          return sendJson(res, 200, registration);
        }
        if (method === "GET" && parts[2] === "text") return sendJson(res, 200, await documents.text(artifactId, revision));
        if (method === "GET" && parts[2] === "pages") return sendJson(res, 200, await documents.pages(artifactId, revision));
        if (method === "PUT" && parts[2] === "text") {
          const body = await readJson(req, 64_000_000);
          return sendJson(res, 200, await documents.saveText(artifactId, Number(body.expectedRevision), String(body.text ?? ""), documentAccess(req)));
        }
        if (method === "GET" && parts[2] === "revisions") return sendJson(res, 200, documents.revisions(artifactId));
        if (method === "GET" && parts[2] === "raw") {
          const artifact = documents.check(artifactId);
          const file = documents.revisionPath(artifactId, revision ?? artifact.revision);
          res.writeHead(200, { "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" });
          createReadStream(file).pipe(res);
          return;
        }
        if (method === "POST" && parts[2] === "office-reference-upload") {
          const grants = options.editors?.grants, token = req.headers["x-office-token"], name = req.headers["x-file-name"];
          if (!grants || typeof token !== "string" || typeof name !== "string") throw new HttpError(401, "unauthorized", "문서 창의 첨부 권한이 없습니다.");
          const bytes = await readBody(req, 50 * 1024 * 1024);
          return sendJson(res, 200, grants.references.upload({ documents, grants, artifactId, token, access: documentAccess(req) }, bytes, decodeURIComponent(name)));
        }
        if (method === "POST" && parts[2] === "office-preview-close" && options.officeSkills) {
          return sendJson(res, 200, options.officeSkills.previews.close(artifactId, documentAccess(req)));
        }
        if (method === "POST" && parts[2] === "office-wiki") {
          const body = await readJson(req, 256_000), grants = options.editors?.grants;
          if (!grants || typeof body.token !== "string" || !body.input || typeof body.input !== "object" || Array.isArray(body.input)) throw new HttpError(400, "office_wiki", "위키 문서 요청을 확인해 주세요.");
          return sendJson(res, 200, await wiki.action(artifactId, body.token, grants, body.action, body.input as Record<string, unknown>));
        }
        if (method === "POST" && parts[2] === "pdf-note") {
          const body = await readJson(req, 1_000_000), grants = options.editors?.grants;
          if (!grants || typeof body.token !== "string" || !body.input || typeof body.input !== "object" || Array.isArray(body.input)) throw new HttpError(400, "pdf_note", "PDF 노트 요청을 확인해 주세요.");
          return sendJson(res, 200, await pdfNotes.action(artifactId, body.token, grants, body.action, body.input as Record<string, unknown>));
        }
        if (method === "POST" && parts[2] === "office-knowledge-open" && options.officeKnowledge) {
          const body = await readJson(req, 16_000), grants = options.editors?.grants;
          if (!grants || typeof body.token !== "string") throw new HttpError(403, "office_knowledge_scope", "문서 권한을 확인해 주세요.");
          return sendJson(res, 200, options.officeKnowledge.open(artifactId, body.token, grants, body.path));
        }
        if (method === "POST" && parts[2] === "office-skills") {
          const body = await readJson(req, 90 * 1024 * 1024), grants = options.editors?.grants;
          if (!grants || !options.officeSkills || typeof body.token !== "string") throw new HttpError(401, "unauthorized", "문서 창의 양식 권한이 없습니다.");
          const result = await options.officeSkills.action({ artifactId, token: body.token, grants }, body.action, body.input);
          return sendJson(res, 200, result.ok && result.tabId ? { ...result, artifact: manager.documents.get(result.tabId) } : result);
        }
        // Only the trusted parent can select/freeze/read references for a particular editor.
        // This route is deliberately absent from the third-party editor origin.
        if (method === "POST" && parts[2] === "office-references") {
          const body = await readJson(req, 256_000), grants = options.editors?.grants;
          if (!grants || typeof body.token !== "string") throw new HttpError(401, "unauthorized", "문서 창의 참조 권한이 없습니다.");
          const context = { documents, grants, artifactId, token: body.token, access: documentAccess(req) };
          const refs = grants.references;
          const value = body.action === "list" ? refs.list(context)
            : body.action === "add" ? refs.add(context, body.paths)
            : body.action === "import" ? refs.importPaths(context, body.paths)
            : body.action === "describe" ? refs.describe(context, body.paths)
            : body.action === "freeze" ? refs.freeze(context, body.paths, body.revisions)
            : body.action === "read" ? await refs.read(context, body.snapshot, body.path, body.offset as number | undefined, body.length as number | undefined)
            : body.action === "read-image" ? refs.readImage(context, body.snapshot, body.path)
            : null;
          if (value === null) throw new HttpError(400, "office_reference", "문서 참조 요청을 확인해 주세요.");
          return sendJson(res, 200, value);
        }
        // A page of the office editors for this document: its own origin, and a token for this document only.
        if (method === "POST" && parts[2] === "editor") {
          const artifact = documents.check(artifactId);
          const kind = officeEditorKind(artifact.format);
          if (!kind) throw new HttpError(415, "no_editor", "이 형식은 아직 Workbench 안에서 편집하지 못합니다.");
          const origin = options.editors?.origin();
          if (!options.editors || !origin) throw new HttpError(503, "editors_not_ready", "편집기를 준비하는 중입니다. 잠시 뒤 다시 열어 주세요.");
          const access = documentAccess(req);
          const sessionId = documents.registry.forArtifact(artifactId).find((view) => view.viewId === access?.viewId && view.artifactId === artifactId)?.sessionId ?? null;
          if (sessionId) manager.office.scope(artifactId, sessionId);
          return sendJson(res, 200, { url: `${origin}/office/${kind}.html`, origin, token: options.editors.grants.issue(artifactId, access, sessionId), sessionId });
        }
        if (method === "PUT" && parts[2] === "bytes") {
          const data = await readBody(req, 200_000_000);
          return sendJson(res, 200, documents.saveBytes(artifactId, Number(url.searchParams.get("expectedRevision")), data, documentAccess(req)));
        }
        if (method === "POST" && parts[2] === "assets") {
          const data = await readBody(req, 50_000_000);
          const name = decodeURIComponent(String(req.headers["x-file-name"] ?? ""));
          return sendJson(res, 201, documents.saveAsset(artifactId, data, String(req.headers["content-type"] ?? ""), name, documentAccess(req)));
        }
        if (parts[2] === "design-drafts") {
          const access = documentAccess(req);
          if (method === "GET") return sendJson(res, 200, documents.designDrafts.list(artifactId, access));
          const body = await readJson(req, 20_000_000);
          if (method === "PUT") return sendJson(res, 200, documents.designDrafts.keep(artifactId, { baseRevision: Number(body.baseRevision), text: body.text as string }, access));
          if (method === "DELETE") return sendJson(res, 200, documents.designDrafts.remove(artifactId, body as import("@workbench/contracts").DesignDraft, access));
        }
        if (method === "POST" && parts[2] === "design-copy") {
          const body = await readJson(req, 20_000_000);
          return sendJson(res, 201, manager.copyDesign(artifactId, String(body.text ?? ""), Number(body.baseRevision), documentAccess(req)));
        }
        if (method === "POST" && parts[2] === "exports") {
          const data = await readBody(req, 500_000_000);
          return sendJson(res, 201, manager.exportDesign(artifactId, data, decodeURIComponent(String(req.headers["x-file-name"] ?? "")), documentAccess(req), req.headers["x-design-revision"] ? Number(req.headers["x-design-revision"]) : null));
        }
        if (method === "GET" && parts[2] === "asset") {
          const file = documents.assetPath(artifactId, url.searchParams.get("src") ?? "");
          res.writeHead(200, {
            "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
            "cache-control": "private, max-age=86400",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
          });
          createReadStream(file).pipe(res);
          return;
        }
        if (method === "GET" && parts[2] === "office-pages") return sendJson(res, 200, await documents.officePages(artifactId, revision));
        if (method === "GET" && parts[2] === "office-page") {
          const artifact = documents.get(artifactId);
          return sendPng(res, await documents.officePagePath(artifactId, revision ?? artifact.revision, Number(url.searchParams.get("page") ?? 1)));
        }
        // The first-page picture of a revision, only when already made (a tab's placeholder while its editor opens).
        if (method === "GET" && parts[2] === "cover") return sendJson(res, 200, documents.cover(artifactId, revision));
        if (method === "GET" && parts[2] === "cover-image") {
          const artifact = documents.get(artifactId);
          const found = documents.coverPicture(artifact, revision ?? artifact.revision);
          if (!found) throw new HttpError(404, "cover_missing", "이 판의 쪽 그림이 아직 없습니다.");
          if (found.file.endsWith(".svg")) {
            // A Hangul page as its engine drew it; shown only as an <img> (no script runs there), and nothing else is allowed.
            res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:" });
            createReadStream(found.file).pipe(res);
            return;
          }
          return sendPng(res, found.file);
        }
        if (method === "POST" && parts[2] === "document-session") {
          const body = await readJson(req);
          if ((body.parentSessionId !== null && body.parentSessionId !== undefined && typeof body.parentSessionId !== "string") || (body.fresh !== undefined && typeof body.fresh !== "boolean")) throw new HttpError(400, "invalid_document_session", "문서 대화 요청 형식이 올바르지 않습니다.");
          if (body.provider !== undefined && body.provider !== "codex" && body.provider !== "claude") throw new HttpError(400, "invalid_provider", "지원하지 않는 엔진입니다.");
          return sendJson(res, 200, manager.shown(manager.documentSession(artifactId, typeof body.parentSessionId === "string" ? body.parentSessionId : null, body.fresh === true, body.provider)));
        }
        if (method === "POST" && parts[2] === "open-external") {
          const body = await readJson(req);
          if (body.target !== undefined && body.target !== "ieum" && body.target !== "default") throw new HttpError(400, "external_target", "열 앱을 다시 선택해 주세요.");
          return sendJson(res, 200, await manager.openExternal(artifactId, body.target === "default" ? "default" : "ieum"));
        }
        if (method === "POST" && parts[2] === "adopt-disk") return sendJson(res, 200, documents.adoptDisk(artifactId));
        if (method === "POST" && parts[2] === "revert") {
          const body = await readJson(req);
          return sendJson(res, 200, documents.revert(artifactId, Number(body.toRevision), documentAccess(req)));
        }
        if (method === "POST" && parts[2] === "preview") {
          const artifact = documents.check(artifactId);
          const target = revision ?? artifact.revision;
          const ticketId = randomBytes(18).toString("base64url");
          tickets.set(ticketId, { file: documents.revisionPath(artifactId, target), folder: dirname(artifact.path), name: artifact.name, expires: Date.now() + 6 * 3600_000 });
          return sendJson(res, 200, { url: `/preview/${ticketId}/${encodeURIComponent(artifact.name)}`, revision: target });
        }
        if (method === "POST" && parts[2] === "pdf-edit") {
          const body = await readJson(req);
          return sendJson(res, 200, await manager.editPdf(artifactId, body as never));
        }
      }
      if (parts[0] === "proposals" && parts[1]) {
        const documents = manager.documents;
        if (method === "GET" && parts.length === 2) return sendJson(res, 200, await documents.proposalTexts(parts[1]));
        if (method === "POST" && parts.length === 3 && parts[2] === "merge") return sendJson(res, 200, documents.mergeProposal(parts[1], await readJson(req), documentAccess(req)));
        if (method === "POST" && parts[2] === "apply") return sendJson(res, 200, await documents.applyProposal(parts[1], documentAccess(req)));
        if (method === "GET" && (parts[2] === "office-pages" || parts[2] === "office-page")) {
          const side = url.searchParams.get("side") === "base" ? "base" : "proposed";
          const pages = await documents.proposalPages(parts[1], side);
          if (parts[2] === "office-pages") return sendJson(res, 200, { side, pages: pages.map(({ page, width, height }) => ({ page, width, height })) });
          const found = pages.find((entry) => entry.page === Number(url.searchParams.get("page") ?? 1));
          if (!found) throw new HttpError(404, "page_not_found", "그 쪽이 없습니다.");
          return sendPng(res, found.file);
        }
        if (method === "POST" && parts[2] === "discard") return sendJson(res, 200, documents.discardProposal(parts[1]));
      }
      if (method === "POST" && path === "/api/handoffs") {
        const body = await readJson(req);
        return sendJson(
          res,
          202,
          manager.shown(await manager.handoff({
            requestId: String(body.requestId ?? ""),
            sourceSessionId: String(body.sourceSessionId ?? ""),
            targetSessionId: String(body.targetSessionId ?? ""),
            text: String(body.text ?? ""),
            refs: parseRefs(body.refs),
            attachments: parseAttachments(body.attachments),
            draft: true,
          })),
        );
      }
      // "다시 보내기": a request another session did not answer, sent again as a new one.
      if (method === "POST" && parts[0] === "handoffs" && parts[1] && parts[2] === "resend") {
        const body = await readJson(req);
        const requestId = String(body.requestId ?? "");
        if (!requestId) throw new HttpError(400, "missing_request_id", "requestId가 필요합니다.");
        return sendJson(res, 202, manager.shown(await manager.resendHandoff(parts[1], requestId)));
      }
      // "세션 잇기": start, pause, go on, cut, one more round, and what was exchanged.
      if (parts[0] === "links") {
        const links = manager.links;
        if (method === "POST" && parts.length === 1) return sendJson(res, 201, await links.start(parseStartRequest(await readJson(req))));
        const linkId = parts[1] ?? "";
        if (method === "GET" && parts[2] === "turns") return sendJson(res, 200, links.turns(linkId));
        if (method === "POST" && parts[2] === "pause") return sendJson(res, 200, links.pause(linkId));
        if (method === "POST" && parts[2] === "resume") return sendJson(res, 200, await links.resume(linkId));
        if (method === "POST" && parts[2] === "stop") return sendJson(res, 200, await links.stop(linkId));
        if (method === "POST" && parts[2] === "extend") return sendJson(res, 200, links.extend(linkId));
        if (method === "POST" && parts[2] === "export") {
          const body = await readJson(req);
          const target = body.target === "path" ? "path" : body.target === "text" ? "text" : "work";
          return sendJson(res, 200, links.exportMarkdown(linkId, { target, path: typeof body.path === "string" ? body.path : undefined }));
        }
      }
      // 설정 › AI 엔진 › Gemini: the opt-in and the switch for unattended requests; 설치 / 로그인 in a terminal tab.
      if (method === "POST" && path === "/api/providers/gemini/settings") {
        if (!options.enginePrefs) throw new HttpError(404, "not_found", "이 게이트웨이에서는 바꿀 수 없습니다.");
        const body = await readJson(req);
        const patch: Record<string, unknown> = {};
        // Subscription login only (the owner, 2026-11-21): the opt-in is the one setting; anything else is ignored.
        if ("googleOptIn" in body) patch.googleOptIn = body.googleOptIn === true;
        // 0.5.7: 예약 · 자동 실행 · 다른 대화가 넘기는 일에도 쓰기 (provider-policy.ts).
        if ("unattended" in body) patch.unattended = body.unattended !== false;
        options.enginePrefs.setGemini(patch);
        return sendJson(res, 200, await manager.geminiSettingsChanged());
      }
      if (method === "POST" && path === "/api/providers/gemini/terminal") {
        const body = await readJson(req);
        if (body.action !== "install" && body.action !== "login" && body.action !== "update") throw new HttpError(400, "invalid_action", "설치, 업데이트 또는 로그인을 선택해 주세요.");
        return sendJson(res, 201, await manager.geminiTerminal(body.action, typeof body.workId === "string" ? body.workId : null));
      }
      if (method === "POST" && parts[0] === "providers" && (parts[1] === "claude" || parts[1] === "codex" || parts[1] === "gemini")) {
        const provider = parts[1] as Provider;
        const action = parts.slice(2).join("/");
        if (action === "login") return sendJson(res, 200, await manager.login(provider));
        if (action === "login/code") {
          const body = await readJson(req);
          return sendJson(res, 200, await manager.loginCode(provider, String(body.code ?? "")));
        }
        if (action === "login/cancel") return sendJson(res, 200, await manager.cancelLogin(provider));
        if (action === "logout") return sendJson(res, 200, await manager.logout(provider));
        if (action === "install") return sendJson(res, 202, manager.installEngine(provider));
      }
      if (method === "PUT" && path === "/api/prefs") {
        const body = await readJson(req);
        return sendJson(res, 200, { prefs: manager.setPrefs(body.prefs) });
      }
      if (method === "POST" && path === "/api/client-log") {
        const body = await readJson(req);
        options.onClientLog?.(String(body.message ?? "").slice(0, 4000));
        return sendJson(res, 204, {});
      }
      if (parts[0] === "agent-browser") {
        const browse = options.browse;
        if (!browse) throw new HttpError(404, "no_browser", "에이전트 브라우저가 없는 게이트웨이입니다.");
        const action = parts.slice(1).join("/");
        if (method === "GET" && !action) return sendJson(res, 200, browse.status());
        if (method === "POST" && action === "install") return sendJson(res, 202, browse.install());
        if (method === "POST" && action === "engine") return sendJson(res, 200, await browse.selectEngine(String((await readJson(req)).engine)));
        if (method === "POST" && action === "login") {
          const body = await readJson(req);
          return sendJson(res, 200, await browse.openLogin(typeof body.url === "string" ? body.url : null));
        }
        if (method === "POST" && action === "login/close") return sendJson(res, 200, await browse.closeLogin());
        if (method === "POST" && action === "focus") return sendJson(res, 200, await browse.focus());
        if (method === "POST" && action === "pause") {
          const body = await readJson(req);
          return sendJson(res, 200, browse.setPaused(String(body.sessionId ?? ""), body.paused === true));
        }
      }
      // "내 MCP 서버와 훅 불러오기" (설정 › AI 엔진), per engine; off by default.
      if (method === "POST" && path === "/api/providers/personal-tools") {
        const body = await readJson(req);
        if (body.provider !== "claude" && body.provider !== "codex") throw new HttpError(400, "invalid_provider", "지원하지 않는 엔진입니다.");
        if (!options.enginePrefs) throw new HttpError(404, "not_found", "이 게이트웨이에서는 바꿀 수 없습니다.");
        options.enginePrefs.setPersonalTools(body.provider, body.on === true);
        bus.publish({ type: "connections.changed" });
        return sendJson(res, 200, manager.personalToolsChanged(body.provider));
      }
      if (method === "POST" && path === "/api/providers/model-default") {
        const { provider, choice } = await readJson(req);
        if (provider !== "claude" && provider !== "codex" && provider !== "gemini") throw new HttpError(400, "invalid_provider", "지원하지 않는 엔진입니다.");
        if (choice !== null && (!choice || typeof choice !== "object" || !("model" in choice) || typeof choice.model !== "string" || !choice.model.trim() || choice.model.length > 200 || !("effort" in choice) || (choice.effort !== null && (typeof choice.effort !== "string" || choice.effort.length > 40)))) throw new HttpError(400, "invalid_model", "저장할 모델과 강도를 확인해 주세요.");
        return sendJson(res, 200, manager.setModelDefault(provider, choice === null ? null : { model: (choice.model as string).trim(), effort: choice.effort as string | null }));
      }
      if (method === "POST" && path === "/api/providers/refresh") {
        const provider = url.searchParams.get("provider");
        if (provider && provider !== "claude" && provider !== "codex" && provider !== "gemini") throw new HttpError(400, "invalid_provider", "지원하지 않는 엔진입니다.");
        return sendJson(res, 200, await manager.refreshProviders(provider === "codex" || provider === "claude" || provider === "gemini" ? provider : undefined, !!provider && url.searchParams.get("catalog") === "live"));
      }
      throw new HttpError(404, "not_found", `${method} ${path}`);
    } catch (error) {
      if (error instanceof HttpError || error instanceof DeviceRegistryError) {
        sendJson(res, error.status, { code: error.code, message: error.message, ...(error instanceof ConvertError ? { passwordHelps: error.passwordHelps } : {}) });
      } else {
        sendJson(res, 500, { code: "internal", message: error instanceof Error ? error.message : String(error) });
      }
    }
  });
  server.on("upgrade", (req, socket, head) => { if (!options.servicePreviews?.handleUpgrade(req, socket, head, "local")) socket.destroy(); });
  server.on("close", () => { pdfNotes.close(); void imageOutputs.close().catch(() => {}); void pdfImages.close().catch(() => {}); });
  return server;
}

/** Attachments named in a message body, shape-checked (the gateway resolves them to its own files). */
function parseAttachments(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
    .slice(0, 20)
    .map((entry) => ({ id: String(entry.id ?? ""), name: String(entry.name ?? "첨부"), mime: String(entry.mime ?? "application/octet-stream"), size: Number(entry.size ?? 0) }));
}

/** Pictures and PDFs show inline; anything else downloads (never rendered as a page of ours). */
function attachmentType(file: string) {
  const extension = extname(file).toLowerCase();
  const known: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".pdf": "application/pdf" };
  return known[extension] ?? "application/octet-stream";
}
