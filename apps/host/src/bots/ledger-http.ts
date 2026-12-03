import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import { placeOf } from "./card-http.ts";
import type { LedgerService } from "./ledger-service.ts";

// The person's ledger's routes (0.5.8 unit 51e; contracts ledger.ts LEDGER_ROUTES), behind the same token check as /api/bots.
//   GET  /api/bots/runs/:id/ledger           → PersonLedger
//   GET  /api/bots/works/:id/ledger          → WorkLedger (?last=N for 「the last N runs」, 1–20)
//   GET  /api/bots/ledger/outside            → LedgerOutsideRow[]
//   POST /api/bots/runs/:id/ledger/outside   { answer: "none" | "some" | "skip", line? } → PersonLedger
// The place of the answer is the ROUTE's (card-http.ts placeOf: pc, or phone for a forwarded device request), never the body's.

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

/** Handles the ledger's routes; false when the path is not one of them. */
export async function handleLedger(ledger: LedgerService, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/bots/")) return false;
  const parts = url.pathname.replace(/^\/api\/bots\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? "GET";
  if (parts[0] === "runs" && parts.length === 3 && parts[2] === "ledger" && method === "GET") return (sendJson(res, 200, ledger.runLedger(parts[1]!)), true);
  if (parts[0] === "runs" && parts.length === 4 && parts[2] === "ledger" && parts[3] === "outside" && method === "POST") {
    const body = await readJson(req);
    return (sendJson(res, 200, ledger.answerOutside(placeOf(req), parts[1]!, body)), true);
  }
  if (parts[0] === "works" && parts.length === 3 && parts[2] === "ledger" && method === "GET") {
    const last = Number(url.searchParams.get("last") ?? "");
    return (sendJson(res, 200, ledger.workLedger(parts[1]!, Number.isInteger(last) && last >= 1 && last <= 20 ? last : undefined)), true);
  }
  if (parts[0] === "ledger" && parts.length === 2 && parts[1] === "outside" && method === "GET") return (sendJson(res, 200, ledger.outsideRows()), true);
  return false;
}
