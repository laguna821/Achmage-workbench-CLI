import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { TableService } from "./table-service.ts";

// 0.5.8 54a routes for the PC screen, inside `/api/experts` (behind the gateway token; no engine holds it, and an engine
// under the talk's read-only grant is kept from the gateway's address by the fixed deny list). The person at this PC is
// who acts here: `via` is written "pc" by this file, the actor is the person — never read from a body. A paired device
// reaches none of these routes (devices/scope.ts lets a phone into /api/experts only one or two levels deep); a write
// that carries the device header is refused here as well. There is NO route an engine could use to add a
// turn, write the conclusion or reach a conversation outside the room.
//
//   GET  /api/experts/table/rooms[?expertId=]                 → { rooms: TableSummary[] }
//   POST /api/experts/table/rooms        TableOpenRequest      → TableView        (원탁 열기)
//   GET  /api/experts/table/rooms/:id                          → TableView
//   POST /api/experts/table/rooms/:id/act TableActRequest      → TableView        (지목 · 넘기기 · 모두에게 · 그만 · 요약 · 마치기)
//   PUT  /api/experts/table/rooms/:id/conclusion { text }      → TableRoom        (결론 칸: the person's words only)
//   POST /api/experts/table/rooms/:id/keep                     → TableKept        (남기기)
//   PUT  /api/experts/table/rooms/:id/messenger { on }         → TableRoom        (메신저에서도)
// Events: `experts.changed` with `tableId`.

async function readJson(req: IncomingMessage, limit = 32_000): Promise<Record<string, unknown>> {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

/** False when the path is not one of these routes. `bindings`: the paired chats now (for 메신저에서도). */
export async function handleTable(table: TableService, bindings: () => string[], req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const parts = url.pathname.replace(/^\/api\/experts\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== "table" || parts[1] !== "rooms") return false;
  const method = req.method ?? "GET";
  const [, , id, action] = parts;
  if (method !== "GET" && req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "원탁은 지금은 이 PC의 화면이나 메신저에서 이끕니다.");
  if (!id && method === "GET") return (sendJson(res, 200, { rooms: table.list(url.searchParams.get("expertId")) }), true);
  if (!id && method === "POST") {
    const body = await readJson(req);
    const view = table.open({ ...body, messenger: false }, "pc", null);
    if (body.messenger === true) { const on = bindings(); if (on.length) table.setMessenger(view.room.id, on); }
    return (sendJson(res, 201, table.view(view.room.id)), true);
  }
  if (id && !action && method === "GET") return (sendJson(res, 200, table.view(id)), true);
  if (id && action === "act" && method === "POST") return (sendJson(res, 200, await table.act(id, await readJson(req), "pc", null)), true);
  if (id && action === "conclusion" && method === "PUT") return (sendJson(res, 200, table.conclude(id, (await readJson(req)).text, "pc")), true);
  if (id && action === "keep" && method === "POST") return (sendJson(res, 200, table.keep(id)), true);
  if (id && action === "messenger" && method === "PUT") return (sendJson(res, 200, table.setMessenger(id, (await readJson(req)).on === true ? bindings() : [])), true);
  throw new HttpError(404, "not_found", "원탁의 그 주소를 찾지 못했습니다.");
}
