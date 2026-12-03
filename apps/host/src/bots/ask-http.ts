import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import { AskService } from "./ask-service.ts";

// 0.5.8 54b routes, inside `/api/bots` (behind the gateway token; the rest of /api/bots is PC-only, and an engine under
// the ask grant is kept from the gateway's address by the fixed deny list). Nothing here reads who acts from a body.
//
//   GET  /api/bots/asks?run=<id> | ?case=<id> | ?expert=<id>   → AskList      (the earlier asks on that thing, newest first)
//   POST /api/bots/asks                    { about }           → Ask          (「이 일에 대해 묻기」: a new read-only conversation)
//   GET  /api/bots/asks/:id                                    → AskView      (the answers read by rule: sentences, places)
//   POST /api/bots/asks/:id/keep                               → AskKeptNote  (내 말 남기기)
// Event: `bots.changed` with `askId`.

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, 8_000);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다."); }
}

/** False when the path is not one of these routes. */
export async function handleAsks(asks: AskService, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!/^\/api\/bots\/asks(\/|$)/.test(url.pathname)) return false;
  const method = req.method ?? "GET";
  const parts = url.pathname.replace(/^\/api\/bots\/asks\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "이 일에 대해 묻기는 이 PC의 화면이나 메신저에서 합니다.");
  if (!parts.length && method === "GET") {
    const run = url.searchParams.get("run"), entry = url.searchParams.get("case"), expert = url.searchParams.get("expert");
    const about = AskService.aboutOf(run ? { kind: "run", runId: run } : entry ? { kind: "case", caseId: entry } : expert ? { kind: "expert", expertId: expert } : null);
    return (sendJson(res, 200, asks.list(about)), true);
  }
  if (!parts.length && method === "POST") {
    const body = await readJson(req);
    return (sendJson(res, 201, asks.open(AskService.aboutOf(body.about))), true);
  }
  const [id, action] = parts;
  if (id && !action && method === "GET") return (sendJson(res, 200, asks.view(id)), true);
  if (id && action === "keep" && method === "POST") return (sendJson(res, 201, asks.keep(id)), true);
  throw new HttpError(404, "not_found", "없는 경로입니다.");
}
