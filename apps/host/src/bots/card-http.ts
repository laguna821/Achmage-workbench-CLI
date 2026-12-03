import type { IncomingMessage, ServerResponse } from "node:http";
import type { CardPlace } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { CardService } from "./card-service.ts";

// The person's cards and a run's 멈춤 / 이어 가기 (0.5.8 unit 51a). Mounted by bots/http.ts behind the same token check.
//   GET  /api/bots/cards                     → CardsList (open cards + passages, made now from state)
//   POST /api/bots/cards/:id/decide          { choiceId, revision, text? } → CardDecision (409 CARD_CHANGED when stale)
//   POST /api/bots/runs/:id/pause            {} → RunView (멈춤)
//   POST /api/bots/runs/:id/resume           {} → RunView (이어 가기)
//   GET  /api/bots/outward/:id/handoff?revision=<n> → OutwardHandoff (0.5.8 53b; PC only, after 「내가 보낸다」)
// Rig only (WORKBENCH_CARDS_RIG=1, scripts/stops-check.ts): POST /api/bots/cards/rig/decide { place, cardId, choiceId, revision }.
// The place is the ROUTE's: this window is "pc"; a request the device gateway forwards (it names the device with
// `x-workbench-device`, which no device sets itself) is "phone". A body's own `place` is never read. The messenger
// adapters do not come through here: they call `CardService.decideFrom("telegram" | "slack", …)` themselves.
// (devices/scope.ts does not forward these routes yet: a phone's grant is per project and the list is not; unit M5.)

export const placeOf = (req: IncomingMessage): CardPlace => (req.headers["x-workbench-device"] !== undefined ? "phone" : "pc");

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, 64_000);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

/** Handles the cards' routes; false when the path is not one of them. `parts`: the path after /api/bots/. */
export async function handleCards(cards: CardService, req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<boolean> {
  const method = req.method ?? "GET";
  if (parts[0] === "cards") {
    if (parts.length === 1 && method === "GET") return (sendJson(res, 200, await cards.list()), true);
    // scripts/stops-check.ts only (WORKBENCH_CARDS_RIG=1; 404 otherwise): the stand-in for a messenger adapter's own
    // `decideFrom("telegram" | "slack", …)` call — the one route where the place is named by the caller.
    if (parts.length === 3 && parts[1] === "rig" && parts[2] === "decide" && method === "POST") {
      if (!cards.rigPlaces) return false;
      const body = await readJson(req);
      if (body.place !== "telegram" && body.place !== "slack") throw new HttpError(400, "rig_place", "telegram 또는 slack");
      return (sendJson(res, 200, await cards.decideFrom(body.place, String(body.cardId ?? ""), { choiceId: body.choiceId, revision: body.revision, text: body.text })), true);
    }
    if (parts.length === 3 && parts[2] === "decide" && method === "POST") {
      const body = await readJson(req);
      return (sendJson(res, 200, await cards.decideFrom(placeOf(req), parts[1]!, { choiceId: body.choiceId, revision: body.revision, text: body.text, localAccess: body.localAccess })), true);
    }
    return false;
  }
  // 0.5.8 53b: what the person is handed after 「내가 보낸다」 (read only; the PC window only — a forwarded device request
  // is refused). Deciding is the cards' decide above; nothing here sends anything.
  if (parts[0] === "outward" && parts.length === 3 && parts[2] === "handoff" && method === "GET") {
    if (placeOf(req) !== "pc") throw new HttpError(403, "outward_pc", "넘겨받은 초안은 PC 창에서 엽니다.");
    const revision = Number(new URL(req.url ?? "/", "http://x").searchParams.get("revision"));
    if (!Number.isInteger(revision) || revision < 1) throw new HttpError(400, "outward_revision", "판(revision)이 필요합니다.");
    return (sendJson(res, 200, cards.handoff(decodeURIComponent(parts[1]!), revision)), true);
  }
  if (parts[0] === "runs" && parts.length === 3 && method === "POST" && (parts[2] === "pause" || parts[2] === "resume")) {
    await readJson(req);
    const view = parts[2] === "pause" ? await cards.pauseFrom(placeOf(req), parts[1]!) : await cards.resumeFrom(placeOf(req), parts[1]!);
    return (sendJson(res, 200, view), true);
  }
  return false;
}
