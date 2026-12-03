import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultWebSocketFactory } from "@getpaseo/client/internal/daemon-client-websocket-transport";
import type { DeviceApproval, DeviceGrant, PairingCredentialResult, PairingRequestTicket, RemoteOffer } from "@workbench/contracts";
import { RemotePeer, parseRemoteOffer } from "../../../../packages/client/src/remote.ts";
import { handleBots } from "../bots/http.ts";
import type { BotService } from "../bots/service.ts";
import { mobileKit, type MobileKit } from "../channels/cardmsg-kit.ts";
import { createHttpServer } from "../http.ts";
import { phoneBots } from "./phone-bots.ts";
import { pcSideDeviceCheck } from "./phone-pc.ts";
import { DeviceService } from "./service.ts";

// Tests only (0.5.8 54c): the mobile unit's gateway (channels/cardmsg-kit.ts: real run records, THE card service, the
// providers' stand-ins) behind the REAL device path — DeviceService's protected listener, DeviceGateway's admission
// (devices/scope.ts) and the PC's own HTTP routes (bots/http.ts → card-http.ts) — with a paired RemotePeer as the phone.
// Only loopback ports; no outside host.

export type PhoneKit = Awaited<ReturnType<typeof phoneKit>>;
const kits: { stop: () => Promise<void> }[] = [];
/** Stops the phone parts; call cleanMobileKits() after it (it owns the gateway). */
export async function cleanPhoneKits() { for (const kit of kits.splice(0).reverse()) await kit.stop(); }

/** A document registry in memory: a file's revision rises when its bytes change (as Documents.track does; hands.test.ts). */
export function fakeDocs() {
  const docs = new Map<string, { artifactId: string; revision: number; sha: string }>();
  const touch = (abs: string) => {
    let data: Buffer;
    try { data = readFileSync(abs); } catch { return null; }
    const sha = createHash("sha256").update(data).digest("hex");
    const found = docs.get(abs);
    if (!found) { const made = { artifactId: `doc-${docs.size + 1}`, revision: 1, sha }; docs.set(abs, made); return made; }
    if (found.sha !== sha) { found.revision += 1; found.sha = sha; }
    return found;
  };
  return {
    docs,
    touchDocument: (_workId: string, abs: string) => { const found = touch(abs); return found ? { artifactId: found.artifactId, revision: found.revision } : null; },
    documentAt: (_workId: string, abs: string) => { const found = docs.get(abs); return found ? { artifactId: found.artifactId, revision: found.revision } : null; },
  };
}

export async function phoneKit(options: Parameters<typeof mobileKit>[0] & { /** a document registry for the run service */ documents?: boolean } = {}) {
  const documents = options.documents ? fakeDocs() : null;
  const k: MobileKit = await mobileKit({ ...options, ...(documents ? { run: { touchDocument: documents.touchDocument, documentAt: documents.documentAt, ...options.run } } : {}) });
  const token = "test-local-owner-" + randomUUID();
  let origin: string | null = null;
  const dataDir = join(k.t.dir, "phone-device");
  mkdirSync(dataDir, { recursive: true });
  const records = phoneBots({
    runs: () => k.t.runs.runs(),
    // The stand-in plan (cardmsg-kit `standIns`) is "p1", of no project; others are the store's.
    proposal: (id) => (id === "p1" && k.stand ? { workId: null } : (() => { const record = k.t.store.bots.record(id); return record ? { workId: record.workId ?? null } : null; })()),
    grant: (id) => k.stand?.grants.list().find((grant) => grant.id === id) ?? null,
    draft: (id) => k.t.store.outward.latest(id),
    shorten: (id) => k.t.store.amend.offer(id),
  });
  const devices = new DeviceService({ dataDir, manager: k.t.manager, bus: k.t.bus, localToken: token, localOrigin: () => origin, webDir: null, bots: () => records });
  const pcCheck = pcSideDeviceCheck({ manager: k.t.manager, bots: () => records, devices: () => devices.registry });
  const server = createHttpServer(k.t.manager, k.t.bus, {
    token, webDir: null, devices,
    // The PC's own bots routes (proposals are not part of these tests: the service is never reached).
    // As main.ts: the PC-side second check (review F6) before the bots routes.
    bots: (req, res, url) => { pcCheck(req, url); return handleBots({} as BotService, req, res, url, k.t.provisions, k.t.runs, null, null, k.cards); },
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listener");
  origin = `http://127.0.0.1:${address.port}`;
  await devices.start();
  const local = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const headers = new Headers(init.headers);
    headers.set("authorization", "Bearer " + token);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    const response = await fetch(origin + path, { ...init, headers });
    const value: unknown = await response.json();
    if (!response.ok) throw new Error(`local ${path} ${response.status} ${JSON.stringify(value)}`);
    return value as T;
  };
  await local("/api/devices/config", { method: "PUT", body: JSON.stringify({ enabled: true, listenHost: "127.0.0.1", port: 0 }) });
  const peers: RemotePeer[] = [];
  /** Pairs a phone holding these projects and permissions, as the PC's approval screen would. */
  const enroll = async (workIds: string[], permissions: DeviceApproval["permissions"] = ["read", "send", "approve", "cancel"]) => {
    const offer: RemoteOffer = parseRemoteOffer((await local<{ url: string }>("/api/devices/offers", { method: "POST" })).url);
    const peer = new RemotePeer({ url: offer.workbench.endpoint, daemonPublicKeyB64: offer.daemonPublicKeyB64, serverId: offer.serverId, webSocketFactory: (url, opts) => defaultWebSocketFactory(url, opts) });
    peers.push(peer);
    await peer.connect();
    const ticket = await peer.rpc<PairingRequestTicket>("pair", { offer: offer.workbench, name: "검사 휴대폰", platform: "test-loopback" });
    const grant = await local<DeviceGrant>(`/api/devices/enrollments/${ticket.requestId}/approve`, { method: "POST", body: JSON.stringify({ permissions, workIds }) });
    const claim = await peer.rpc<PairingCredentialResult>("claim", { requestId: ticket.requestId, claimToken: ticket.claimToken });
    if (claim.status !== "approved") throw new Error("not approved");
    await peer.connect(claim.credential);
    return { peer, grant };
  };
  /** One request from the phone; the answer's status and JSON. */
  const call = async (peer: RemotePeer, method: string, path: string, body?: unknown) => {
    const response = await peer.fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
    const text = await response.text();
    let value: unknown = null;
    try { value = text ? JSON.parse(text) : null; } catch { value = text; }
    return { status: response.status, value: value as Record<string, unknown> & { message?: string; code?: string } };
  };
  const stop = async () => {
    for (const peer of peers) peer.close();
    devices.close();
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    // The gateway itself is the mobile kit's: cleanMobileKits() stops it after this.
  };
  const handle = { ...k, k, devices, local, enroll, call, records, stop, origin: origin as string, token, documents };
  kits.push(handle);
  return handle;
}
