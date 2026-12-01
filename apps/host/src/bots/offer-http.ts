import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { OfferService } from "./offer-service.ts";

// 0.5.7 D2 routes (in /api/bots, behind the gateway token, PC only — a paired device's request is refused, and
// devices/scope.ts lists none of them). Nothing here reads who acts from a body: the PC's routes act as the person at
// this PC; the messenger's presses never come through HTTP (the channel core hands them to the module).
//
//   POST /api/bots/cases/:id/propose   { into: "new" | workId, provider? } → { proposal, session, sent, problem, again }
//   GET  /api/bots/offers[?proposalId=]                                      → OfferMessage[] (newest first without proposalId)
//   POST /api/bots/offers/send         { proposalId, hash }                  → OfferMessage[] (그대로 진행: this revision to the messenger)
//   GET  /api/bots/offers/settings                                           → { messenger }  (전문가의 제안을 메신저로 받기)
//   POST /api/bots/offers/settings     { messenger: boolean }                → { messenger }
// The proposal list and view carry `caseId` and `offer` (ProposalOffer); teams carry `members[].expertId`.

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, 16_000);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

/** `parts`: the path after /api/bots. False when it is not one of these routes. */
export async function handleOffers(offers: OfferService, req: IncomingMessage, res: ServerResponse, url: URL, parts: string[]): Promise<boolean> {
  const method = req.method ?? "GET";
  const mine = (parts[0] === "cases" && parts.length === 3 && parts[2] === "propose") || parts[0] === "offers";
  if (!mine) return false;
  if (req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "사안으로 계획을 세우는 것과 메신저 설정은 이 PC의 화면에서만 합니다.");
  if (parts[0] === "cases") {
    if (method !== "POST") return false;
    const body = await readJson(req);
    return (sendJson(res, 200, await offers.propose(parts[1]!, { into: body.into, provider: body.provider })), true);
  }
  if (parts.length === 1 && method === "GET") return (sendJson(res, 200, offers.messages(url.searchParams.get("proposalId"))), true);
  if (parts.length === 2 && parts[1] === "settings") {
    if (method === "GET") return (sendJson(res, 200, offers.setting()), true);
    if (method === "POST") { const body = await readJson(req); return (sendJson(res, 200, offers.setSetting({ messenger: body.messenger })), true); }
    return false;
  }
  if (parts.length === 2 && parts[1] === "send" && method === "POST") {
    const body = await readJson(req);
    if (typeof body.proposalId !== "string") throw new HttpError(400, "proposal", "proposalId가 필요합니다.");
    return (sendJson(res, 200, await offers.offerNow(body.proposalId, body.hash)), true);
  }
  return false;
}
