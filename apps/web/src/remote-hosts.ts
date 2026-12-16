import { RemotePeer, parseRemoteOffer } from "@workbench/client";
import {
  createHostConnectionStorage,
  type HostConnectionsController, type HostConnectionsSnapshot, type HostConnectionStorage, type SavedHostConnection,
} from "./host-connections.ts";

import { platformHostCredentials } from "./native-host-credentials.ts";
type PeerOptions = { url: string; daemonPublicKeyB64: string; serverId: string };
/** A PC reached through Tailscale (its MagicDNS name): when it cannot be reached, the road is what to check. */
const viaTailscale = (endpoint: string) => { try { return /\.ts\.net$/i.test(new URL(endpoint).hostname); } catch { return false; } };
const ROAD_GONE = "PC에 닿지 않습니다. 이 휴대폰과 PC의 테일스케일이 켜져 있는지 확인하세요. 작업은 PC에서 계속됩니다.";
/** 0.6.4: what the PC said when it ended the link (the close reason, or the refusal at sign-in). */
export const ENDED_WORDS = { expired: "이 기기의 승인이 만료되었습니다.", revoked: "PC에서 이 기기의 승인을 거두었습니다.", changed: "승인 범위가 바뀌었습니다. 다시 연결합니다." } as const;
const endedBy = (code: unknown): "expired" | "revoked" | "changed" | null => {
  const value = typeof code === "string" ? code.toLowerCase() : "";
  return value === "device_expired" ? "expired" : value === "device_revoked" || value === "invalid_credential" || value === "invalid_grant" ? "revoked" : value === "grant_changed" ? "changed" : null;
};
/** The other PC this app was showing (0.6.4): reopened, the desktop app goes back to it. Public: a host id only. */
export const ACTIVE_HOST_KEY = "workbench.activeHost";
const activeStore = (): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const remembered = {
  get: () => { try { return activeStore()?.getItem(ACTIVE_HOST_KEY) ?? null; } catch { return null; } },
  set: (hostId: string | null) => { try { if (hostId) activeStore()?.setItem(ACTIVE_HOST_KEY, hostId); else activeStore()?.removeItem(ACTIVE_HOST_KEY); } catch { /* not kept: the app opens on this PC */ } },
};
export class WorkbenchHostConnections implements HostConnectionsController {
  private readonly storage: HostConnectionStorage;
  private readonly createPeer: (options: PeerOptions) => RemotePeer;
  private value: HostConnectionsSnapshot;
  constructor(options: { storage?: HostConnectionStorage; createPeer?: (options: PeerOptions) => RemotePeer } = {}) {
    this.storage = options.storage ?? createHostConnectionStorage({ credentials: platformHostCredentials() });
    this.createPeer = options.createPeer ?? (peer => new RemotePeer(peer));
    this.value = { hosts: this.storage.list(), activeHostId: null, phase: "local", credentialStorage: this.storage.credentialStorage, canRemember: this.storage.canRemember };
  }
  private readonly listeners = new Set<() => void>();
  private active: RemotePeer | null = null;
  private pairing: RemotePeer | null = null;
  private operation = 0;
  private gate: (() => Promise<void>) | null = null;
  getSnapshot = () => this.value;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  peer = () => this.active;
  setSwitchGuard(guard: (() => Promise<void>) | null) { this.gate = guard; }
  private publish(update: Partial<HostConnectionsSnapshot>) { this.value = { ...this.value, ...update, hosts: this.storage.list() }; for (const listener of this.listeners) listener(); }
  private attach(peer: RemotePeer, host: SavedHostConnection) {
    this.active?.close(); this.active = peer; this.pairing = null;
    peer.onStatus(status => {
      if (this.active !== peer) return;
      const ended = endedBy(status.code);
      if (status.status === "connected" && status.authenticated) this.publish({ phase: "connected", message: undefined, ended: undefined });
      else if (ended === "changed") this.publish({ phase: "connecting", message: ENDED_WORDS.changed, ended: undefined });
      else if (status.status === "connecting") { if (this.value.message !== ENDED_WORDS.changed) this.publish({ phase: "connecting", message: "기기에 다시 연결하고 있습니다." }); }
      else if (ended && (status.status === "disconnected" || status.status === "closed")) {
        // The PC ended this approval: say which, keep no dead credential, and offer a new approval (not the road).
        if (remembered.get() === host.hostId) remembered.set(null);
        this.publish({ phase: "error", ended, message: ENDED_WORDS[ended] });
        void this.storage.forgetCredential(host.hostId).then(() => this.publish({})).catch(() => {});
      }
      else if (status.status === "disconnected" || status.status === "closed") this.publish({ phase: "offline", message: viaTailscale(host.endpoint) ? ROAD_GONE : status.reason || "연결이 끊겼습니다. 작업은 해당 PC에서 계속됩니다." });
    });
    remembered.set(host.hostId);
    const version = (peer as { serverVersion?: () => string | null }).serverVersion?.() ?? undefined;
    this.publish({ activeHostId: host.hostId, phase: "connected", verificationCode: undefined, message: undefined, ended: undefined, hostVersion: version ?? undefined });
  }
  connectOffer = async (text: string, label: string, options: { remember?: boolean } = {}) => {
    const offer = parseRemoteOffer(text);
    await this.gate?.();
    const operation = ++this.operation;
    this.pairing?.close();
    const peer = this.createPeer({ url: offer.workbench.endpoint, daemonPublicKeyB64: offer.daemonPublicKeyB64, serverId: offer.serverId });
    this.pairing = peer; this.publish({ phase: "connecting", message: undefined, verificationCode: undefined });
    // The OS keychain always keeps the credential; a browser keeps it only when the person asked.
    const native = this.storage.credentialStorage === "native";
    const remember = native || (options.remember === true && this.storage.canRemember);
    // The earlier approval is named only to the PC that proves the same key, so that PC can offer to
    // remove it. It is a hint, not a proof, and no credential is sent with it.
    const earlier = this.storage.list().find(host => host.hostId === offer.serverId && host.daemonPublicKeyB64 === offer.daemonPublicKeyB64);
    try {
      await peer.connect();
      const ticket = await peer.rpc<import("@workbench/contracts").PairingRequestTicket>("pair", { offer: offer.workbench, name: label.trim() || "새 기기", platform: navigator.userAgent.slice(0, 160),
        remember, ...(earlier ? { previousDeviceId: earlier.deviceId } : {}) });
      if (operation !== this.operation) throw new Error("연결 요청이 취소되었습니다.");
      this.publish({ phase: "awaiting-approval", verificationCode: ticket.verificationCode, message: "연결할 PC에서 같은 확인번호와 프로젝트 권한을 승인해 주세요." });
      while (Date.now() < ticket.expiresAt && operation === this.operation) {
        const result = await peer.rpc<import("@workbench/contracts").PairingCredentialResult>("claim", { requestId: ticket.requestId, claimToken: ticket.claimToken });
        if (result.status === "approved") {
          await peer.connect(result.credential);
          // Kept in the browser only when the PC recorded it, so the PC's device list tells the truth.
          const host: SavedHostConnection = { hostId: offer.serverId, label: offer.workbench.label, endpoint: offer.workbench.endpoint, daemonPublicKeyB64: offer.daemonPublicKeyB64,
            deviceId: result.grant.deviceId, createdAt: Date.now(), lastConnectedAt: Date.now(), remembered: !native && remember && typeof result.grant.rememberedAt === "number" };
          await this.storage.upsert(host, result.credential);
          if (operation !== this.operation) throw new Error("연결 요청이 취소되었습니다.");
          this.attach(peer, host); return host;
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      throw new Error("연결 요청이 만료되었습니다. PC에서 새 연결 링크를 만들어 주세요.");
    } catch (error) {
      peer.close(); if (this.pairing === peer) this.pairing = null;
      if (operation === this.operation) this.publish({ phase: "error", message: error instanceof Error ? error.message : "연결하지 못했습니다.", verificationCode: undefined });
      throw error;
    }
  };
  selectHost = async (hostId: string) => {
    const host = this.storage.list().find(value => value.hostId === hostId);
    if (!host) throw new Error("저장된 기기를 찾지 못했습니다.");
    const credential = await this.storage.credential(hostId);
    if (!credential) throw new Error("저장된 연결 권한이 없습니다. PC에서 새 연결 링크를 만들어 주세요.");
    await this.gate?.(); const operation = ++this.operation;
    this.pairing?.close(); this.pairing = null;
    const peer = this.createPeer({ url: host.endpoint, daemonPublicKeyB64: host.daemonPublicKeyB64, serverId: host.hostId });
    this.publish({ phase: "connecting", verificationCode: undefined, message: undefined });
    try {
      await peer.connect(credential);
      if (operation !== this.operation) { peer.close(); return; }
      this.storage.touch(hostId); this.attach(peer, host);
    } catch (error) {
      peer.close();
      // The PC answered that this approval is over (revoked, removed or expired): a dead credential is not kept.
      const ended = (error as { status?: unknown } | null)?.status === 401;
      if (ended) { await this.storage.forgetCredential(hostId); if (remembered.get() === hostId) remembered.set(null); }
      const expired = ended && endedBy((error as { code?: unknown }).code) === "expired";
      this.publish({ phase: "error", ...(ended ? { ended: expired ? "expired" as const : "revoked" as const } : {}),
        message: expired ? ENDED_WORDS.expired : ended ? "이 기기의 연결 권한이 끝났습니다. PC에서 새 연결 링크를 만들어 다시 등록해 주세요." : viaTailscale(host.endpoint) ? ROAD_GONE : error instanceof Error ? error.message : "기기에 연결하지 못했습니다." });
      throw error;
    }
  };
  /**
   * Opening the page again (M01: it took one tap on 사용하기): connect by itself to the PC this page
   * came from — or else the one used last — when this browser still holds its credential. Nothing is
   * asked of the PC that 사용하기 would not ask; a credential the PC ended is dropped here as there.
   * Returns the host tried, or null when there is nothing to resume.
   */
  resume = async (pageHost: string = typeof location === "undefined" ? "" : location.host) => {
    if (this.value.activeHostId || this.value.phase !== "local") return null;
    const hosts = this.storage.list();
    const sameHost = (endpoint: string) => { try { return new URL(endpoint).host === pageHost; } catch { return false; } };
    const ordered = [...hosts.filter(host => sameHost(host.endpoint)), ...hosts.filter(host => !sameHost(host.endpoint)).sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0))];
    for (const host of ordered) {
      if (!await this.storage.credential(host.hostId)) continue;
      if (this.value.activeHostId || this.value.phase !== "local") return null;
      await this.selectHost(host.hostId).catch(() => {});
      return host.hostId;
    }
    return null;
  };
  /** Is the chosen PC still there? (0.6.4) The peer pings at once and reconnects by itself when nothing answers. */
  check = async () => this.active ? this.active.check() : false;
  /**
   * The moments a link may have died without a word: the network came back, the screen was shown again, or the
   * clock jumped (the laptop slept). Each checks the chosen PC at once instead of waiting for the next heartbeat.
   */
  watchLiveness(target: Pick<Window, "addEventListener" | "removeEventListener"> = window, page: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState"> = document) {
    const TICK = 5_000, JUMP = 30_000;
    const check = () => { void this.check().catch(() => {}); };
    const shown = () => { if (page.visibilityState === "visible") check(); };
    let last = Date.now();
    const timer = setInterval(() => { const now = Date.now(); if (now - last > TICK + JUMP) check(); last = now; }, TICK);
    target.addEventListener("online", check); page.addEventListener("visibilitychange", shown);
    return () => { clearInterval(timer); target.removeEventListener("online", check); page.removeEventListener("visibilitychange", shown); };
  }
  /**
   * The desktop app opened again (it always holds this PC's own token, so resume() is not for it): back to the other
   * PC it was showing, when that PC is still saved here with a credential. 「이 PC 사용」 forgets the choice.
   */
  resumeActive = async () => {
    if (this.value.activeHostId || this.value.phase !== "local") return null;
    const hostId = remembered.get();
    if (!hostId || !this.storage.list().some(host => host.hostId === hostId) || !await this.storage.credential(hostId)) return null;
    if (this.value.activeHostId || this.value.phase !== "local") return null;
    await this.selectHost(hostId).catch(() => {});
    return hostId;
  };
  disconnect = async () => {
    await this.gate?.(); ++this.operation; remembered.set(null); this.pairing?.close(); this.pairing = null; this.active?.close(); this.active = null;
    this.publish({ activeHostId: null, phase: "local", verificationCode: undefined, message: undefined, ended: undefined, hostVersion: undefined });
  };
  remove = async (hostId: string) => {
    if (this.value.activeHostId === hostId) await this.disconnect();
    await this.storage.remove(hostId); this.publish({});
  };
}
export const hostConnections = new WorkbenchHostConnections();
