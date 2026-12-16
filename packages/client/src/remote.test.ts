import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OpenProtectedTransportOptions } from "./remote-transport.ts";

/**
 * A PC that answers until told to go quiet: the socket stays "open" (no close, no error), as after sleep or a
 * Tailscale path change. Only the transport is replaced; RemotePeer's own RPC, heartbeat and reconnect run.
 */
type FakeSocket = { options: OpenProtectedTransportOptions; sent: Record<string, unknown>[]; closed: boolean };
const pc = { sockets: [] as FakeSocket[], answering: true, version: "0.6.4" };
vi.mock("./remote-transport.ts", async original => ({
  ...await original<typeof import("./remote-transport.ts")>(),
  openProtectedTransport: (options: OpenProtectedTransportOptions) => {
    const socket: FakeSocket = { options, sent: [], closed: false };
    pc.sockets.push(socket);
    const say = (message: unknown) => queueMicrotask(() => { if (!socket.closed) options.onMessage?.(JSON.stringify(message), false); });
    say({ type: "session", message: { type: "status", payload: { status: "server_info", serverId: "desk", version: pc.version, features: { relayProtectedSecurity: true } } } });
    return {
      send(text: string) {
        const frame = JSON.parse(text) as Record<string, unknown>;
        socket.sent.push(frame);
        if (!pc.answering || socket.closed) return;
        const reply = (value: unknown) => say({ type: "workbench", op: "result", id: frame.id, value });
        if (frame.op === "authenticate") reply({ hostId: "desk", compatibility: null, cursor: { epoch: "e1", seq: 0 },
          grant: { deviceId: "device-1", hostId: "desk", permissions: ["read"], workIds: ["work-a"], revokedAt: null, expiresAt: null, credentialVersion: 1 } });
        else if (frame.op === "subscribe") reply({ subscribed: true });
        else if (frame.op === "ping") reply({ ok: true });
      },
      close() { socket.closed = true; },
      onOpen() { return () => {}; }, onMessage() { return () => {}; }, onClose() { return () => {}; }, onError() { return () => {}; },
    };
  },
}));
const { RemotePeer } = await import("./remote.ts");

const CREDENTIAL = "wbd.11111111-1111-4111-8111-111111111111.1." + "k".repeat(43);
const KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64");
const peers: InstanceType<typeof RemotePeer>[] = [];
beforeEach(() => { vi.useFakeTimers(); pc.sockets = []; pc.answering = true; pc.version = "0.6.4"; });
afterEach(() => { for (const peer of peers.splice(0)) peer.close(); vi.useRealTimers(); });
function open() {
  const peer = new RemotePeer({ url: "wss://desk.example/workbench", daemonPublicKeyB64: KEY, serverId: "desk" });
  peers.push(peer);
  return peer;
}
const ops = (socket: FakeSocket | undefined, op: string) => socket?.sent.filter(frame => frame.op === op) ?? [];

it("R2: pings every 15 s while connected and stays on the same socket while the PC answers", async () => {
  const peer = open();
  await peer.connect(CREDENTIAL);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(ops(pc.sockets[0], "ping")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(ops(pc.sockets[0], "ping")).toHaveLength(3);
  expect(pc.sockets).toHaveLength(1);
});

it("R2: a PC that stops answering is noticed by the heartbeat without a close; the peer reconnects and asks for the events it missed", async () => {
  const peer = open();
  const statuses: string[] = [];
  peer.onStatus(status => statuses.push(status.status));
  await peer.connect(CREDENTIAL);
  let resyncs = 0;
  const live: boolean[] = [];
  peer.events({ epoch: "e1", seq: 0 }, () => {}, () => { resyncs++; }, connected => live.push(connected));
  await vi.advanceTimersByTimeAsync(0);
  expect(live.at(-1)).toBe(true);
  pc.answering = false; // the road went away; the socket never fires close
  await vi.advanceTimersByTimeAsync(25_000);
  expect(statuses.at(-1)).toBe("disconnected");
  expect(pc.sockets[0]!.closed).toBe(true);
  pc.answering = true;
  await vi.advanceTimersByTimeAsync(1_500); // the first back-off step
  expect(pc.sockets).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(0);
  expect(statuses.at(-1)).toBe("connected");
  // Sign-in and the event subscription come back, from the position the screen had.
  expect(ops(pc.sockets[1], "authenticate")).toHaveLength(1);
  expect(ops(pc.sockets[1], "subscribe")).toMatchObject([{ cursor: { epoch: "e1", seq: 0 } }]);
  expect(live.at(-1)).toBe(true);
  expect(resyncs).toBe(0);
});

it("R2: a request that times out checks the link at once instead of waiting for the next beat", async () => {
  const peer = open();
  await peer.connect(CREDENTIAL);
  pc.answering = false;
  const answer = peer.fetch("/api/snapshot").catch(error => error);
  await vi.advanceTimersByTimeAsync(15_000); // the request's own deadline
  expect(await answer).toMatchObject({ code: "remote_timeout" });
  expect(ops(pc.sockets[0], "ping").length).toBeGreaterThanOrEqual(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(pc.sockets[0]!.closed).toBe(true);
});

it("R2: check() pings at once; an answer of any kind (also an older PC's refusal) means the link is alive", async () => {
  const peer = open();
  await peer.connect(CREDENTIAL);
  const before = ops(pc.sockets[0], "ping").length;
  const alive = peer.check();
  await vi.advanceTimersByTimeAsync(0);
  expect(ops(pc.sockets[0], "ping")).toHaveLength(before + 1);
  expect(await alive).toBe(true);
  // A PC from before the heartbeat answers "ping" with an error frame: still alive.
  pc.answering = false;
  const refused = peer.check();
  await vi.advanceTimersByTimeAsync(0);
  const last = ops(pc.sockets[0], "ping").at(-1)!;
  pc.sockets[0]!.options.onMessage?.(JSON.stringify({ type: "workbench", op: "error", id: last.id, status: 400, code: "remote_method", message: "지원하지 않는 연결 요청입니다." }), false);
  expect(await refused).toBe(true);
  expect(pc.sockets[0]!.closed).toBe(false);
});

it("R6: keeps the version the PC reports in its protected server_info", async () => {
  pc.version = "0.6.1";
  const peer = open();
  expect(peer.serverVersion()).toBeNull();
  await peer.connect(CREDENTIAL);
  expect(peer.serverVersion()).toBe("0.6.1");
});
