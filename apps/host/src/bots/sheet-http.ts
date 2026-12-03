import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { SheetService } from "./sheet-service.ts";

// The routes of the pages made by rule (0.5.8 unit 55c; contracts sheets.ts SHEET_ROUTES), behind the same token check
// as /api/bots. None of them sends anything to an engine; making a page writes one document of the project.

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, 64_000);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("object required");
    return parsed as Record<string, unknown>;
  } catch { throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다."); }
}

/** Handles the sheets' routes; false when the path is not one of them. */
export async function handleSheets(sheets: SheetService, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/bots/")) return false;
  const parts = url.pathname.replace(/^\/api\/bots\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? "GET";
  if ((parts[0] === "runs" || parts[0] === "works") && parts.length === 4 && parts[2] === "sheets" && method === "POST") {
    const id = parts[1]!, kind = parts[3];
    if (kind === "handover") return (sendJson(res, 200, parts[0] === "runs" ? await sheets.handoverOfRun(id) : await sheets.handoverOfWork(id)), true);
    if (kind === "showcase") return (sendJson(res, 200, parts[0] === "runs" ? await sheets.showcaseOfRun(id) : await sheets.showcaseOfPlan(id, url.searchParams.get("plan"))), true);
    return false;
  }
  if (parts[0] !== "sheets" || parts[1] !== "weekly") return false;
  if (parts.length === 2 && method === "GET") return (sendJson(res, 200, sheets.view()), true);
  if (parts.length === 3 && parts[2] === "settings" && method === "PUT") return (sendJson(res, 200, sheets.setSettings(await readJson(req))), true);
  if (parts.length === 3 && parts[2] === "template" && method === "GET") return (sendJson(res, 200, sheets.template()), true);
  if (parts.length === 3 && parts[2] === "template" && method === "PUT") {
    const body = await readJson(req);
    const template = "text" in body ? sheets.writeTemplate(body.text, body.format) : sheets.selectTemplate(body.format);
    return (sendJson(res, 200, template), true);
  }
  if (parts.length === 4 && parts[2] === "archive" && method === "GET") return (sendJson(res, 200, sheets.archived(parts[3]!)), true);
  if (parts.length === 3 && parts[2] === "live" && method === "GET") return (sendJson(res, 200, sheets.live()), true);
  // scripts/sheets-check.ts only (WORKBENCH_SHEETS_RIG=1; 404 otherwise): make the week ending at `until` now.
  if (parts.length === 4 && parts[2] === "rig" && parts[3] === "make" && method === "POST") {
    if (!sheets.rig) throw new HttpError(404, "not_found", "없는 주소입니다.");
    if (!sheets.settings().on) throw new HttpError(409, "weekly_off", "주간 돌아보기가 꺼져 있습니다. 아무것도 만들지 않았습니다.");
    const body = await readJson(req);
    const page = await sheets.rigMake(typeof body.until === "number" ? body.until : undefined);
    if (!page) throw new HttpError(409, "weekly_made", "이 주의 한 장은 이미 만들었습니다. 다시 만들지 않습니다.");
    return (sendJson(res, 200, page), true);
  }
  if (parts.length === 4 && parts[3] === "open" && method === "POST") return (sendJson(res, 200, sheets.open(parts[2]!)), true);
  if (parts.length === 4 && parts[3] === "keep" && method === "POST") return (sendJson(res, 200, sheets.keep(parts[2]!, (await readJson(req)).answers)), true);
  return false;
}
