/** Remote devices never inherit the local application's owner credential. */
export const DEVICE_PERMISSIONS = ["read", "send", "approve", "cancel", "terminal"] as const;
export type DevicePermission = (typeof DEVICE_PERMISSIONS)[number];

export type DeviceGrant = {
  deviceId: string;
  hostId: string;
  name: string;
  platform: string | null;
  permissions: DevicePermission[];
  /** An empty list grants no project access. Wildcards are not supported. */
  workIds: string[];
  /** 0.6.4: every project of this PC, now and later (the owner chose 「모든 프로젝트」). Absent = false: an approval
   * written before 0.6.4 stays exactly its list. workIds is then ignored for access. */
  allProjects?: boolean;
  /** List folders the device made itself (목록에 새 폴더 on the phone): it sees and names them; nothing else. */
  folderIds?: string[];
  createdAt: number;
  approvedAt: number;
  activatedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
  credentialVersion: number;
  lastRotatedAt: number | null;
  /** When the owner approved a device that said it keeps its credential after its tab or app closes.
   * A record of what the device declared, not a limit the host enforces: expiry and revocation are. */
  rememberedAt?: number | null;
};

export type DeviceApproval = {
  permissions: DevicePermission[];
  workIds: string[];
  /** Every project, including those made later. Omitted = false. */
  allProjects?: boolean;
  /** Omission defaults to 30 days. null explicitly chooses no expiry. */
  expiresAt?: number | null;
  /** Earlier approvals of this same device to take off the list with this approval. Removal only:
   * nothing of theirs (projects, permissions) carries over. */
  replaces?: string[];
};

/** Whether a grant reaches this project: one of its list, or any project when it holds every project. */
export const grantCoversWork = (grant: Pick<DeviceGrant, "workIds" | "allProjects">, workId: string | null | undefined): boolean =>
  typeof workId === "string" && workId.length > 0 && (grant.allProjects === true || grant.workIds.includes(workId));

/** token is returned only when the local user creates this single-use offer. */
export type PairingOffer = {
  offerId: string;
  hostId: string;
  token: string;
  createdAt: number;
  expiresAt: number;
};

export type PairingRequest = {
  requestId: string;
  hostId: string;
  name: string;
  platform: string | null;
  /** Compare on both screens. This is not a public-key fingerprint. */
  verificationCode: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "approved" | "rejected";
  deviceId: string | null;
  /** The device will keep its credential after its tab or app closes. */
  remember?: boolean;
  /** An approval this host issued earlier that the device names as its own. An unproven hint for
   * the owner, used only to offer removing that earlier entry. */
  previousDeviceId?: string | null;
};

export type PairingRequestInput = {
  offerId: string;
  token: string;
  name: string;
  platform?: string;
  remember?: boolean;
  previousDeviceId?: string;
  /** Injected by the protected gateway, never trusted from a request body. */
  connectionId: string;
};

export type PairingRequestTicket = {
  requestId: string;
  hostId: string;
  claimToken: string;
  verificationCode: string;
  expiresAt: number;
};

export type PairingCredentialClaim = {
  requestId: string;
  claimToken: string;
  /** Must identify the same live protected connection that requested pairing. */
  connectionId: string;
};

export type DeviceCredential = { grant: DeviceGrant; credential: string };
export type PairingCredentialResult =
  | { status: "pending"; requestId: string; expiresAt: number }
  | ({ status: "approved" } & DeviceCredential);

export type DeviceRegistryEvent = {
  /** "extended": the device made a project of its own, which joined its grant (nothing narrowed).
   * "widened": the owner gave an approval more (projects, permissions, time) and took nothing away: its live
   * connection stays and reloads its list. "updated": anything else; its live connection ends. */
  type: "requested" | "approved" | "rejected" | "revoked" | "rotated" | "updated" | "expired" | "extended" | "widened";
  requestId?: string;
  deviceId?: string;
};

export type DeviceErrorCode =
  | "invalid_input" | "invalid_offer" | "offer_expired" | "offer_used"
  | "invalid_claim" | "pairing_expired" | "pairing_rejected" | "pairing_used" | "pairing_not_pending"
  | "device_not_found" | "invalid_credential" | "device_expired" | "device_revoked"
  | "permission_denied" | "work_scope_required" | "work_scope_denied"
  | "registry_unavailable" | "registry_limit";

/**
 * 설정 › 휴대폰과 다른 기기 › 테일스케일로 연결: one state at a time, read from the `tailscale` CLI's own
 * answers. `ours` = the person's 켜기 stands (until 끄기); `lost` = it stands, and the road is gone now,
 * with `why` (the serve child's last line, as text) and `retrying` (the gateway tries again by itself).
 * `command` is the exact argv after `tailscale`: in ready/opening/on the foreground serve the gateway runs
 * while it runs; in background the command that would remove a leftover background entry (shown, never run).
 */
export type TailscaleView = { ours: boolean; lost?: boolean; why?: string; retrying?: boolean } & (
  | { state: "missing"; downloadUrl: string }
  | { state: "stopped" | "needs-login"; backend: string }
  | { state: "no-https"; reason: "name" | "magicdns" | "https"; machine: string; adminUrl: string }
  | { state: "ready"; address: string; command: string[] }
  | { state: "opening"; address: string; command: string[] }
  | { state: "taken"; address: string; by: string }
  | { state: "background"; address: string; command: string[] }
  | { state: "funnel"; address: string }
  | { state: "on"; address: string; command: string[]; seenAt: number | null; listenerOff?: boolean }
  | { state: "error"; message: string }
);
