import type { IncomingMessage } from "node:http";
import { DEVICE_PERMISSIONS, grantCoversWork, type DeviceGrant } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { SessionManager } from "../sessions.ts";
import type { RemoteMediaAccess } from "./media.ts";
import { scopedRoute, type PhoneBots } from "./scope.ts";

// 0.5.8 54c (review F6): the PC-side second check. A request the device gateway marked as a paired device's
// (`x-workbench-device: <deviceId>`, set only by DeviceGateway) is checked AGAIN on the PC before EVERY handler of the
// families the phone screen reaches — /api/bots (ledger, results, cards, offers, cases, the rest), /api/grants and
// /api/experts — with the same admission (devices/scope.ts `scopedRoute`) against that device's live approval: the route
// must be one a device may reach, and its project one the device holds. Permissions are the gateway's to check (they
// can depend on the body, which is not read here); this check is about WHICH route and WHOSE project.
// What it does not prove: a holder of the PC's own local token is the PC's user and may set the header or leave it off.

export type DeviceRecords = { get(deviceId: string): DeviceGrant | null };

export function pcSideDeviceCheck(options: { manager: SessionManager; bots: () => PhoneBots | undefined; devices: () => DeviceRecords | undefined; now?: () => number }) {
  return (req: IncomingMessage, url: URL): void => {
    const deviceId = req.headers["x-workbench-device"];
    if (deviceId === undefined) return;
    const refuse = () => new HttpError(403, "CAPABILITY_DENIED", "이 기기에 허용되지 않은 작업입니다.");
    if (typeof deviceId !== "string") throw refuse();
    const grant = options.devices()?.get(deviceId) ?? null;
    const now = options.now?.() ?? Date.now();
    if (!grant || grant.revokedAt !== null || grant.activatedAt === null || (grant.expiresAt !== null && grant.expiresAt <= now)) throw refuse();
    const bots = options.bots();
    const route = scopedRoute(options.manager, req.method ?? "GET", url.pathname + url.search, {}, {
      grant: { ...grant, permissions: [...DEVICE_PERMISSIONS] }, headers: {}, media: {} as RemoteMediaAccess, ...(bots ? { bots } : {}),
    });
    if (route.workId !== undefined && !grantCoversWork(grant, route.workId)) throw refuse();
    route.grantCheck?.(grant);
  };
}
