import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { GrantBroker } from "./grant-broker.ts";

// `/api/grants/*` and `/api/policy/audit` (0.5.7 B2): read routes for the screens, and the owner's pause / resume /
// revoke. Mounted by http.ts behind the same token check as every other route. There is NO route that creates or
// widens a grant or binds a conversation: those are the gateway's own callers (provisioning, the person's card).
// A paired device (the device gateway names it with `x-workbench-device`, which no device sets itself) may not change
// a grant; it is not on devices/scope.ts's route list either.
//
//   GET  /api/grants[?workId=]               → { grants: ApprovalGrant[] }
//   GET  /api/grants/:id                     → { grant, revisions, sessions }
//   GET  /api/grants/:id/audit[?limit&before] → { rows }
//   GET  /api/grants/holds?sessionId=        → { holds: GrantHold[] }
//   GET  /api/policy/audit[?sessionId&grantId&limit&before] → { rows }
//   POST /api/grants/:id/pause | resume | revoke → { grant }
// Rig only (WORKBENCH_GRANTS_RIG=1, scripts/grants-check.ts; 404 otherwise): POST /api/grants/rig/start, GET /api/grants/rig/fired.

/** The stand-in rig's way in (main.ts gives it only with WORKBENCH_GRANTS_RIG=1). */
export type GrantRig = { start(body: Record<string, unknown>): Promise<unknown>; fired(): number };

const count = (value: string | null) => (value && /^\d{1,9}$/.test(value) ? Number(value) : undefined);

export async function handleGrants(broker: GrantBroker, sessionsOf: (grantId: string) => string[], req: IncomingMessage, res: ServerResponse, url: URL, rig?: GrantRig | null): Promise<boolean> {
  const path = url.pathname;
  const method = req.method ?? "GET";
  if (path.startsWith("/api/grants/rig/")) {
    if (!rig) return false;
    if (path === "/api/grants/rig/fired" && method === "GET") return (sendJson(res, 200, { fired: rig.fired() }), true);
    if (path === "/api/grants/rig/start" && method === "POST") {
      const raw = await readBody(req, 64_000);
      return (sendJson(res, 200, await rig.start(JSON.parse(raw.toString("utf8") || "{}") as Record<string, unknown>)), true);
    }
    return false;
  }
  if (path === "/api/policy/audit" && method === "GET") {
    return (sendJson(res, 200, { rows: broker.audit({ sessionId: url.searchParams.get("sessionId"), grantId: url.searchParams.get("grantId"), limit: count(url.searchParams.get("limit")), before: count(url.searchParams.get("before")) ?? null }) }), true);
  }
  if (path !== "/api/grants" && !path.startsWith("/api/grants/")) return false;
  const parts = path.replace(/^\/api\/grants\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (method === "GET") {
    if (!parts.length) return (sendJson(res, 200, { grants: broker.list(url.searchParams.get("workId")) }), true);
    if (parts.length === 1 && parts[0] === "holds") {
      const sessionId = url.searchParams.get("sessionId");
      if (!sessionId) throw new HttpError(400, "session_required", "sessionId가 필요합니다.");
      return (sendJson(res, 200, { holds: broker.held(sessionId) }), true);
    }
    const grant = broker.get(parts[0]!);
    if (!grant) throw new HttpError(404, "grant_missing", "그 허락 범위가 없습니다.");
    if (parts.length === 1) return (sendJson(res, 200, { grant, revisions: broker.revisions(grant.id), sessions: sessionsOf(grant.id) }), true);
    if (parts.length === 2 && parts[1] === "audit") return (sendJson(res, 200, { rows: broker.audit({ grantId: grant.id, limit: count(url.searchParams.get("limit")), before: count(url.searchParams.get("before")) ?? null }) }), true);
    return false;
  }
  if (method === "POST" && parts.length === 2) {
    if (req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "허락 범위는 이 PC의 화면에서만 바꿉니다.");
    const [id, action] = parts as [string, string];
    switch (action) {
      case "pause": return (sendJson(res, 200, { grant: broker.pause(id) }), true);
      case "resume": return (sendJson(res, 200, { grant: broker.resume(id) }), true);
      case "revoke": return (sendJson(res, 200, { grant: broker.revoke(id) }), true);
      default: return false;
    }
  }
  return false;
}
