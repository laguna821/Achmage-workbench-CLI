import { deviceLayoutKey, grantCoversWork, handshakeFromHeader, PROTOCOL_HEADER, protocolHeader, requireProtocolWrite } from "@workbench/contracts";
import { randomUUID } from "node:crypto";
import type { RemoteFrame, RemoteRequest, EventCursor } from "@workbench/contracts";
import { REMOTE_BODY_LIMIT, REMOTE_CHUNK_BYTES } from "@workbench/contracts";
import type { DeviceRegistry } from "../devices.ts";
import type { SessionManager } from "../sessions.ts";
import type { EventBus } from "../bus.ts";
import { HttpError } from "../errors.ts";
import { checkReferences, newWorkRequest, scopedEvent, scopedRoute, scopedSnapshot, type PhoneBots } from "./scope.ts";
import type { ProtectedSocket as PaseoProtectedSocket } from "./transport.ts";
import { sendProtectedServerInfo } from "./transport.ts";
import { RemoteMediaAccess } from "./media.ts";
import { installedVersion } from "../app-update/service.ts";

export interface ProtectedSocket {
  send(data: string | Uint8Array | ArrayBuffer): void | Promise<void>;
  close(code?: number, reason?: string): void;
  on(event: "message" | "close" | "error", listener: (...args: unknown[]) => void): void;
}
type Upload = { request: RemoteRequest; chunks: Buffer[]; size: number };
/** All device connections at once, and of those how many may not have signed in or paired yet (L3). */
export const DEVICE_SOCKET_LIMIT = 32, ANONYMOUS_SOCKET_LIMIT = 8;
/** 새 프로젝트 from one device, per minute. */
export const PROJECTS_PER_MINUTE = 5;
/** Heavy work on the PC from one device (uploads, conversions, exports, folders made in a project), per minute. */
export const HEAVY_PER_MINUTE = 10;
/** 불러오기 from a phone: one file at most this size (the device channel carries 32 MB a request). */
export const REMOTE_UPLOAD_LIMIT = 25 * 1024 * 1024;
export class DeviceGateway {
  private readonly sockets = new Set<ProtectedSocket>();
  /**
   * Connections that have neither signed in with a credential nor made a valid pairing request, oldest
   * first. Anyone who can reach the listener (since Tailscale, any tailnet peer) can open these; they are
   * capped so they never take the room of signed-in devices — when full, the oldest one makes way.
   */
  private readonly anonymous = new Set<ProtectedSocket>();
  private readonly media: RemoteMediaAccess;
  /** 새 프로젝트 from each device in the last minute (at most PROJECTS_PER_MINUTE): a looping phone cannot fill the PC with folders. */
  private readonly projectsMade = new Map<string, number[]>();
  private readonly options: {
    registry: DeviceRegistry; manager: SessionManager; bus: EventBus;
    localOrigin: () => string | null; localToken: string; dataDir: string; voice?: import("../voice.ts").VoiceService;
    push?: () => import("../push/devices.ts").PushDevices | undefined;
    servicePreviews?: import("../service-previews.ts").ServicePreviews;
    /** A device signed in; `origin.host` is the name it reached this PC by (the panel's "휴대폰에서 열림"). */
    onAuthenticated?: (origin: { host?: string } | undefined) => void;
    /** 0.5.8 54c: whose project a run, a proposal or a card is (the phone screen's routes; devices/phone-bots.ts). */
    bots?: () => PhoneBots | undefined;
  };
  constructor(options: DeviceGateway["options"]) { this.options = options; this.media = new RemoteMediaAccess(options.dataDir, options.manager); }
  close() { for (const socket of this.sockets) socket.close(1000, "remote access disabled"); this.sockets.clear(); this.anonymous.clear(); }
  attach = async (socket: ProtectedSocket, origin?: { host?: string }) => {
    if (this.anonymous.size >= ANONYMOUS_SOCKET_LIMIT) {
      const oldest = this.anonymous.values().next().value!;
      this.anonymous.delete(oldest); this.sockets.delete(oldest);
      oldest.close(1013, "too many connections that have not signed in");
    }
    if (this.sockets.size >= DEVICE_SOCKET_LIMIT) { socket.close(1008, "connection limit"); return; }
    this.sockets.add(socket); this.anonymous.add(socket);
    const { registry, manager, bus } = this.options;
    const connectionId = randomUUID(), uploads = new Map<string, Upload>(), requests = new Map<string, AbortController>();
    let credential = "", deviceId = "", rotating = false, closed = false, queued: Promise<void> = Promise.resolve(), releaseEvents: (() => void) | undefined;
    let queuedBytes = 0, uploadBytes = 0;
    /** List folders this connection has sent the device (its snapshot's and since): R3 sends a project's missing ones. */
    const sentFolders = new Set<string>();
    let compatibility = handshakeFromHeader(undefined);
    const send = (message: Record<string, unknown>) => closed ? Promise.resolve() : Promise.resolve(socket.send(JSON.stringify({ type: "workbench", ...message })));
    const reply = (id: string, value: unknown) => send({ op: "result", id, value });
    const failure = (id: string, error: unknown) => {
      const e = error as { status?: number; code?: string; message?: string };
      return send({ op: "error", id, status: e.status ?? 400, code: e.code ?? "remote_request", message: e.message ?? "연결 요청을 처리하지 못했습니다." });
    };
    const authenticated = () => {
      const grant = registry.authenticate(credential);
      if (!grant) throw registry.ended(credential) === "expired" ? new HttpError(401, "DEVICE_EXPIRED", "이 기기의 승인이 만료되었습니다.")
        : new HttpError(401, "DEVICE_REVOKED", "이 기기 연결이 만료되거나 해제되었습니다.");
      return grant;
    };
    /** 0.6.4: the close says why (expired | revoked | changed), so the device shows the right words and knows whether to retry. */
    const end = (why: "expired" | "revoked" | "changed") => { socket.close(4001, why); stop(); };
    const stop = () => {
      if (closed) return; closed = true; releaseEvents?.(); releaseRegistry();
      clearInterval(expiry); this.sockets.delete(socket); this.anonymous.delete(socket);
      for (const controller of requests.values()) controller.abort();
      requests.clear(); uploads.clear();
    };
    const releaseRegistry = registry.subscribe(event => {
      // Abort streams too when the owner narrows a still-valid grant. Reconnect
      // obtains a fresh scoped snapshot rather than retaining old project data.
      if (!rotating && credential && !registry.authenticate(credential)) end(registry.ended(credential) ?? "revoked");
      else if (!rotating && credential && event.type === "updated" && event.deviceId === deviceId) end("changed");
      // The owner gave this approval more (0.6.4 설정 › 기기): the connection stays and reloads its list.
      else if (credential && event.type === "widened" && event.deviceId === deviceId) void send({ op: "resync" }).catch(() => {});
    });
    const expiry = setInterval(() => {
      if (!credential) return;
      if (!registry.authenticate(credential)) end(registry.ended(credential) ?? "revoked");
      // A device in use does not run out (sliding expiry; the registry writes at most hourly).
      else try { registry.touch(credential); } catch { /* the next tick tries again */ }
    }, 15_000);
    expiry.unref();
    const response = async (id: string, result: Response) => {
      const headers: Record<string, string> = { [PROTOCOL_HEADER]: protocolHeader() };
      result.headers.forEach((value, name) => { if (["content-type", "content-disposition", "cache-control", "x-workbench-service-location", "etag", "content-range"].includes(name)) headers[name] = value; });
      await send({ op: "response", id, status: result.status, headers });
      const reader = result.body?.getReader();
      if (reader) try {
        while (!closed) {
          authenticated();
          const next = await reader.read(); if (next.done) break;
          for (let offset = 0; offset < next.value.byteLength; offset += REMOTE_CHUNK_BYTES) {
            await send({ op: "data", id, data: Buffer.from(next.value.subarray(offset, offset + REMOTE_CHUNK_BYTES)).toString("base64") });
          }
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      await send({ op: "end", id });
    };
    const execute = async (upload: Upload) => {
      const { request } = upload, abort = new AbortController(); requests.set(request.id, abort);
      try {
        const grant = authenticated(), bytes = Buffer.concat(upload.chunks);
        const pathname = new URL(request.path, "http://workbench.invalid").pathname;
        const requestCompatibility = handshakeFromHeader(request.headers[PROTOCOL_HEADER] ?? protocolHeader(compatibility.client));
        if (request.method !== "GET") { requireProtocolWrite(compatibility); requireProtocolWrite(requestCompatibility); }
        const serviceProxy = /^\/api\/services\/([^/]+)\/proxy$/.exec(pathname);
        const attachmentUpload = (pathname === "/api/attachments" || /^\/api\/works\/[^/]+\/import-upload$/.test(pathname)) && request.method === "POST";
        if (attachmentUpload && pathname !== "/api/attachments" && bytes.length > REMOTE_UPLOAD_LIMIT) throw new HttpError(413, "remote_upload_size", "25MB가 넘는 파일은 휴대폰에서 불러오지 않습니다. PC에서 불러오세요.");
        let body: Record<string, unknown> = {};
        // Every other body is JSON: one that says otherwise would reach the gateway's routes unread by the
        // checks below (references, the new project's folder), and those routes read it as JSON anyway.
        if (!attachmentUpload && !serviceProxy && bytes.length && !(request.headers["content-type"] ?? "").includes("application/json")) throw new HttpError(415, "remote_body_type", "JSON 요청만 받습니다.");
        if (!attachmentUpload && !serviceProxy && bytes.length) {
          const parsed = JSON.parse(bytes.toString("utf8"));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "invalid_json", "JSON 요청을 확인해 주세요.");
          body = parsed;
        }
        const bots = this.options.bots?.();
        const route = scopedRoute(manager, request.method, request.path, body, { grant, headers: request.headers, media: this.media, voice: this.options.voice, ...(bots ? { bots } : {}) });
        if (route.newWork) {
          newWorkRequest(manager, grant, body);
          const now = Date.now(), recent = (this.projectsMade.get(grant.deviceId) ?? []).filter(at => now - at < 60_000);
          if (recent.length >= PROJECTS_PER_MINUTE) throw new HttpError(429, "remote_rate", "새 프로젝트를 너무 자주 만들었습니다. 1분 뒤에 다시 해 주세요.");
          this.projectsMade.set(grant.deviceId, [...recent, now]);
        }
        else if (route.grantCheck && route.workId === undefined) {
          if (!grant.permissions.includes(route.permission)) throw new HttpError(403, "permission_denied", "이 기기에 해당 권한이 없습니다.");
          route.grantCheck(grant);
          if (route.made === "folder") {
            if ((grant.folderIds ?? []).length >= 256) throw new HttpError(409, "registry_limit", "이 기기에서 만든 폴더가 너무 많습니다. PC에서 정리해 주세요.");
            const now = Date.now(), recent = (this.projectsMade.get("folder:" + grant.deviceId) ?? []).filter(at => now - at < 60_000);
            if (recent.length >= PROJECTS_PER_MINUTE) throw new HttpError(429, "remote_rate", "새 폴더를 너무 자주 만들었습니다. 1분 뒤에 다시 해 주세요.");
            this.projectsMade.set("folder:" + grant.deviceId, [...recent, now]);
          }
        }
        else { registry.authorize(credential, route.permission, route.workId); route.grantCheck?.(grant); }
        if (route.heavy) {
          const now = Date.now(), recent = (this.projectsMade.get("heavy:" + grant.deviceId) ?? []).filter(at => now - at < 60_000);
          if (recent.length >= HEAVY_PER_MINUTE) throw new HttpError(429, "remote_rate", "휴대폰에서 1분에 너무 많이 요청했습니다. 1분 뒤에 다시 해 주세요.");
          this.projectsMade.set("heavy:" + grant.deviceId, [...recent, now]);
        }
        checkReferences(manager, grant, body);
        this.media.requireReferences(grant, body);
        const json = (value: unknown) => Response.json(value);
        let result: Response;
        const preview = /^\/api\/services\/([^/]+)\/preview(?:\/([^/]+))?$/.exec(pathname);
        if (preview && this.options.servicePreviews) {
          const serviceId = decodeURIComponent(preview[1]!), owner = "device:" + grant.deviceId;
          if (request.method === "POST" && !preview[2]) {
            // Bind the ticket to this exact credential generation, not a later re-pairing.
            const approvedCredential = credential;
            result = json(this.options.servicePreviews.create(serviceId, "device", owner, workId => { registry.authorize(approvedCredential, "terminal", workId); }));
          } else if (request.method === "DELETE" && preview[2]) result = json(this.options.servicePreviews.revoke(serviceId, decodeURIComponent(preview[2]), owner));
          else throw new HttpError(405, "service_preview_method", "서비스 화면 요청을 확인해 주세요.");
        }
        else if (pathname === "/api/push" || pathname.startsWith("/api/push/")) {
          const push = this.options.push?.();
          if (!push) throw new HttpError(503, "push_unavailable", "이 호스트에서는 푸시 알림을 사용할 수 없습니다.");
          result = json(push.handle(credential, request.method, pathname, body));
        }
        else if (serviceProxy) result = await manager.services.proxy(decodeURIComponent(serviceProxy[1]!), new URL(request.path, "http://workbench.invalid").searchParams.get("path") ?? "/", { method: request.method, headers: request.headers, body: bytes.length ? bytes : undefined, signal: abort.signal }, workId => { registry.authorize(credential, "terminal", workId); });
        else if (pathname === "/api/protocol") result = json(requestCompatibility);
        else if (pathname === "/api/snapshot") {
          const snapshot = scopedSnapshot(manager.snapshot(), grant);
          for (const folder of snapshot.folders) sentFolders.add(folder.id);
          result = json(snapshot);
        }
        else if (pathname === "/api/tasks/native-refresh") {
          const tasks = await manager.tasks.refreshNative(String(body.sessionId ?? "")); result = json({ ...tasks, tasks: tasks.tasks.filter(t => grantCoversWork(grant, t.workId)) });
        }
        else if (pathname === "/api/tasks") {
          const tasks = manager.tasks.list(); result = json({ ...tasks, tasks: tasks.tasks.filter(t => grantCoversWork(grant, t.workId)) });
        } else if (pathname === "/api/attention") result = json(scopedSnapshot(manager.snapshot(), grant).attention);
        else if (pathname === "/api/attention/read-all") result = json(manager.notifications.readAll(grant.allProjects === true ? undefined : grant.workIds));
        else if (pathname === "/api/attention/presence") {
          result = json(manager.notifications.observe({ clientId: "remote:" + grant.deviceId + ":" + connectionId,
            sessionId: typeof body.sessionId === "string" ? body.sessionId : null, visible: body.visible === true }));
        }
        else if (pathname === "/api/layouts/device") {
          // Skin 2 · B: the device's own layout record, never the desktop's `global` (no 409 tug of war).
          const key = deviceLayoutKey(grant.deviceId);
          result = json({ record: request.method === "GET" ? manager.layouts.read(key) : manager.layouts.write(key, body.expectedRevision, body.layout) });
        }
        else if (pathname === "/api/prefs") {
          // Device layout preferences are held by its own client, not another desktop's UI.
          result = json(request.method === "GET" ? {} : body);
        } else {
          const origin = this.options.localOrigin();
          if (!origin) throw new HttpError(503, "host_starting", "호스트를 시작하고 있습니다.");
          const headers = new Headers();
          for (const name of ["content-type", "x-file-name", "x-workbench-view", "x-workbench-write", PROTOCOL_HEADER]) {
            const value = request.headers[name]; if (typeof value === "string") headers.set(name, value);
          }
          if (!headers.has(PROTOCOL_HEADER)) headers.set(PROTOCOL_HEADER, protocolHeader(compatibility.client));
          headers.set("authorization", "Bearer " + this.options.localToken);
          // Which paired device asks (the PC gives each its own share of what is held for it, e.g. pending Word → 한글).
          headers.set("x-workbench-device", grant.deviceId);
          // 새 프로젝트: only the checked fields go on (a name and a list folder; the folder on disk is the PC's default).
          const sent = route.newWork ? Buffer.from(JSON.stringify({ title: typeof body.title === "string" ? Array.from(body.title).slice(0, 80).join("") : "", folderId: body.folderId ?? null, cwd: null }))
            : route.body ? Buffer.from(JSON.stringify(route.body)) : bytes;
          // What the gateway read as JSON (every body but an upload's or a service proxy's) goes on as JSON, whatever type
          // the device named (a type like "application/octet-stream;x=application/json" passed the check).
          if (route.newWork || route.body || (!attachmentUpload && !serviceProxy && bytes.length)) headers.set("content-type", "application/json");
          result = await fetch(origin + request.path, { method: request.method, headers, body: sent.length ? sent : undefined, signal: abort.signal, redirect: "error" });
          if (request.method === "GET" && /^\/api\/projects\/[^/]+$/.test(pathname) && result.ok) {
            // A project's page: its property-name suggestions (knownKeys) come from every project's note — not the device's to see.
            const page = await result.json() as Record<string, unknown>;
            delete page.knownKeys;
            result = Response.json(page);
          }
          if (route.newWork && result.ok) {
            // The project the device just made joins its own grant. Its first events went by while it was
            // not yet the device's, so the device reloads its view (resync) before it hears the answer.
            const work = await result.json() as import("@workbench/contracts").Work;
            registry.addWork(credential, work.id);
            await send({ op: "resync" });
            result = Response.json(work, { status: 201 });
          }
          if (route.filter && result.ok) result = Response.json(route.filter(await result.json(), grant));
          if (route.made === "folder" && result.ok) {
            // As 새 프로젝트: the folder joins the device's grant, and the device reloads its view to see it.
            const folder = await result.json() as import("@workbench/contracts").Folder;
            registry.addFolder(credential, folder.id);
            await send({ op: "resync" });
            result = Response.json(folder, { status: 201 });
          }
          if (pathname === "/api/attachments" && attachmentUpload && result.ok) {
            // The existing attachment store keeps bytes; this sidecar binds the
            // upload to the approving device/project until it enters a transcript.
            const attachment = await result.json() as import("@workbench/contracts").Attachment;
            registry.authorize(credential, "send", route.workId);
            this.media.remember(grant, route.workId!, attachment);
            result = Response.json(attachment, { status: 201 });
          }
        }
        await response(request.id, result);
      } catch (error) { if (!closed) await failure(request.id, error).catch(() => {}); }
      finally { requests.delete(request.id); }
    };
    const handle = async (message: RemoteFrame) => {
      const id = typeof message.id === "string" && message.id.length <= 100 ? message.id : "";
      if (!id && message.op !== "unsubscribe") throw new HttpError(400, "remote_id", "요청 식별자가 없습니다.");
      if (message.op === "pair") {
        const offer = message.offer as { offerId?: string; token?: string };
        // What the device says about itself: it keeps its credential, and which earlier approval was its own.
        // Both only inform the owner's approval; neither grants anything.
        const ticket = registry.requestPairing({ offerId: String(offer?.offerId ?? ""), token: String(offer?.token ?? ""), name: String(message.name ?? ""), platform: String(message.platform ?? ""), connectionId,
          remember: message.remember === true, ...(typeof message.previousDeviceId === "string" && message.previousDeviceId.length <= 64 ? { previousDeviceId: message.previousDeviceId } : {}) });
        // It held this PC's one-time offer (from the QR): no longer an anonymous connection.
        this.anonymous.delete(socket);
        return reply(id, ticket);
      }
      if (message.op === "claim") return reply(id, registry.claimCredential({ requestId: String(message.requestId ?? ""), claimToken: String(message.claimToken ?? ""), connectionId }));
      if (message.op === "authenticate") {
        compatibility = handshakeFromHeader(message.protocol === undefined ? undefined : JSON.stringify(message.protocol));
        credential = String(message.credential ?? ""); const grant = authenticated();
        deviceId = grant.deviceId;
        // Each sign-in moves this device's expiry to 30 days from now (0.6.4): only an unused device expires.
        try { registry.touch(credential); } catch { /* signing in does not fail on it */ } this.anonymous.delete(socket); this.options.onAuthenticated?.(origin);
        return reply(id, { grant: registry.authenticate(credential) ?? grant, compatibility, hostId: manager.snapshot().hostId, cursor: { epoch: bus.epoch, seq: bus.currentSeq } });
      }
      if (message.op === "unsubscribe") { releaseEvents?.(); releaseEvents = undefined; return; }
      // The heartbeat (0.6.4): an answer says only that this link is alive; nothing is read or granted.
      if (message.op === "ping") return reply(id, { ok: true });
      authenticated();
      if (message.op === "rotate") {
        requireProtocolWrite(compatibility);
        rotating = true;
        try { const rotated = registry.rotate(credential); credential = rotated.credential; return reply(id, rotated); } finally { rotating = false; }
      }
      if (message.op === "subscribe") {
        registry.authorize(credential, "read");
        releaseEvents?.();
        const cursor = message.cursor as EventCursor | undefined;
        const events = cursor ? bus.replay(cursor.seq, cursor.epoch) : null;
        if (!events) { await send({ op: "resync" }); return reply(id, { subscribed: false }); }
        const emit = async (event: import("@workbench/contracts").SequencedEvent) => {
          const liveGrant = registry.authorize(credential, "read"), scoped = scopedEvent(event, manager, liveGrant);
          if (!scoped) { await send({ op: "cursor", cursor: { epoch: bus.epoch, seq: event.seq } }); return; }
          await send({ op: "event", event: scoped });
          if (scoped.type === "folder.upserted") sentFolders.add(scoped.folder.id);
          else if (scoped.type === "folder.removed") sentFolders.delete(scoped.folderId);
          else if (scoped.type === "work.upserted" && scoped.work.folderId) {
            // R3: a project of the device moved into a folder whose own event went by while it held none of the
            // device's projects. Its folder chain follows (outermost first) at the same position, marked as context:
            // a 0.6.3 client ignores a position it already holds; a current one applies them without moving on.
            const chain: import("@workbench/contracts").Folder[] = [];
            for (let at: string | null = scoped.work.folderId, depth = 0; at && depth < 64; depth++) {
              const folder = manager.view.folders.get(at); if (!folder) break;
              chain.unshift(folder); at = folder.parentId;
            }
            for (const folder of chain) {
              if (sentFolders.has(folder.id)) continue;
              sentFolders.add(folder.id);
              await send({ op: "event", context: true, event: { type: "folder.upserted", folder, seq: scoped.seq, at: scoped.at, ...(scoped.epoch ? { epoch: scoped.epoch } : {}) } });
            }
          }
        };
        // Subscribe before yielding; append replay and new events to one ordered queue.
        let delivery = Promise.resolve();
        for (const event of events) delivery = delivery.then(() => emit(event));
        releaseEvents = bus.subscribe(event => { delivery = delivery.then(() => emit(event)).catch(() => { if (!closed) end(registry.ended(credential) ?? "changed"); }); });
        await send({ op: "cursor", cursor: { epoch: bus.epoch, seq: cursor!.seq } });
        return reply(id, { subscribed: true });
      }
      if (message.op === "request") {
        if (requests.size + uploads.size >= 8 || uploads.has(id) || requests.has(id)) throw new HttpError(429, "remote_capacity", "처리 중인 요청을 기다려 주세요.");
        const request = message.request as RemoteRequest;
        if (!request || typeof request.path !== "string" || request.path.length > 16000 || !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(request.method) ||
            !Number.isSafeInteger(request.bytes) || request.bytes < 0 || request.bytes > REMOTE_BODY_LIMIT || !request.headers || typeof request.headers !== "object") throw new HttpError(400, "remote_request", "요청 형식을 확인해 주세요.");
        const upload = { request: { ...request, id }, chunks: [], size: 0 };
        if (request.bytes === 0) void execute(upload);
        else uploads.set(id, upload);
        return;
      }
      if (message.op === "upload") {
        const upload = uploads.get(id);
        if (!upload || typeof message.data !== "string" || message.data.length > REMOTE_CHUNK_BYTES * 1.4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(message.data)) throw new HttpError(400, "remote_upload", "파일 전송 순서를 확인해 주세요.");
        const bytes = Buffer.from(message.data, "base64");
        upload.size += bytes.length; uploadBytes += bytes.length;
        if (upload.size > upload.request.bytes || uploadBytes > REMOTE_BODY_LIMIT) { socket.close(1009, "upload limit"); stop(); return; }
        upload.chunks.push(bytes);
        if (upload.size === upload.request.bytes) { uploads.delete(id); uploadBytes -= upload.size; void execute(upload); }
        return;
      }
      if (message.op === "cancel") {
        const upload = uploads.get(id); if (upload) { uploadBytes -= upload.size; uploads.delete(id); }
        requests.get(id)?.abort(); return;
      }
      throw new HttpError(400, "remote_method", "지원하지 않는 연결 요청입니다.");
    };
    socket.on("message", data => {
      if (closed) return;
      const text = typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8");
      if (text.length > REMOTE_CHUNK_BYTES * 1.5 || queuedBytes + text.length > REMOTE_BODY_LIMIT) { socket.close(1009, "message limit"); stop(); return; }
      queuedBytes += text.length;
      queued = queued.then(async () => {
        let message: RemoteFrame | null = null;
        try {
          message = JSON.parse(text) as RemoteFrame;
          if (!message || message.type !== "workbench") throw new Error("Workbench 연결 메시지가 아닙니다.");
          await handle(message);
        } catch (error) { await failure(message?.id ?? "", error); }
        finally { queuedBytes -= text.length; }
      }).catch(() => { socket.close(1011, "connection failure"); stop(); });
    });
    socket.on("close", stop); socket.on("error", stop);
    await sendProtectedServerInfo(socket as PaseoProtectedSocket, { serverId: manager.snapshot().hostId, hostname: manager.snapshot().hostLabel, version: installedVersion() });
  };
}
