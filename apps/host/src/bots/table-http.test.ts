import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { HttpError } from "../errors.ts";
import { handleExperts } from "./expert-http.ts";
import { cleanTableKits, expertNamed, settleTable, tableKit, type TableKit } from "./table-kit.ts";

// The routes the PC screen calls (inside /api/experts, before the experts' own, as main.ts mounts them): open, read, act,
// the conclusion, keep, 메신저에서도; a paired device reads only; the body never says who acts or where.

const servers: Server[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await new Promise<void>((done) => server.close(() => done())); await cleanTableKits(); });

async function serve(kit: TableKit) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (!((await kit.wire.http(req, res, url)) || (await kit.table.http(req, res, url)) || (await handleExperts(kit.experts, req, res, url)))) { res.writeHead(404); res.end("{}"); }
    } catch (error) {
      res.writeHead(error instanceof HttpError ? error.status : 500, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: error instanceof HttpError ? error.code : "error", message: (error as Error).message }));
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(base + path, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
}

describe("/api/experts/table/rooms", () => {
  it("open, read, act, conclusion, keep, list by expert; the experts' own routes still answer", async () => {
    const kit = await tableKit();
    const call = await serve(kit);
    const a = expertNamed(kit, "A 전문가"), b = expertNamed(kit, "B 전문가");
    const opened = await call("POST", "/api/experts/table/rooms", { subject: "주제", seats: [{ expertId: a.id }, { expertId: b.id, stance: "cross_examine" }], bound: 3 });
    expect(opened.status).toBe(201);
    const id = opened.body.room.id as string;
    expect(opened.body.room.openedVia).toBe("pc");
    expect(opened.body.room.seats[1].stance).toBe("cross_examine");
    // The body cannot say who acts or where: `via` / `actor` in it are ignored (the route writes "pc").
    const acted = await call("POST", `/api/experts/table/rooms/${id}/act`, { act: "say", text: "내 말", via: "telegram", speaker: { kind: "expert", seatId: "x" } });
    expect(acted.status).toBe(200);
    expect(acted.body.turns[0].speaker).toEqual({ kind: "person", via: "pc" });
    // There is no act that writes the conclusion.
    expect((await call("POST", `/api/experts/table/rooms/${id}/act`, { act: "conclude", text: "x" })).status).toBe(400);
    expect((await call("GET", `/api/experts/table/rooms/${id}`)).body.room.conclusion).toBeNull();
    expect((await call("PUT", `/api/experts/table/rooms/${id}/conclusion`, { text: "내 결론" })).body.conclusion).toBe("내 결론");
    expect((await call("POST", `/api/experts/table/rooms/${id}/keep`)).body.mine).toBe(1);
    expect((await call("GET", `/api/experts/table/rooms?expertId=${a.id}`)).body.rooms).toHaveLength(1);
    expect((await call("GET", `/api/experts/table/rooms?expertId=nobody`)).body.rooms).toHaveLength(0);
    expect((await call("GET", `/api/experts/${a.id}`)).status).toBe(200);
    await settleTable(kit);
  });

  it("a paired device reads but writes nothing here", async () => {
    const kit = await tableKit();
    const call = await serve(kit);
    const a = expertNamed(kit, "A 전문가"), b = expertNamed(kit, "B 전문가");
    const device = { "x-workbench-device": "phone-1" };
    expect((await call("POST", "/api/experts/table/rooms", { subject: "주제", seats: [{ expertId: a.id }, { expertId: b.id }] }, device)).status).toBe(403);
    const id = (await call("POST", "/api/experts/table/rooms", { subject: "주제", seats: [{ expertId: a.id }, { expertId: b.id }] })).body.room.id as string;
    expect((await call("GET", `/api/experts/table/rooms/${id}`, undefined, device)).status).toBe(200);
    expect((await call("PUT", `/api/experts/table/rooms/${id}/conclusion`, { text: "x" }, device)).status).toBe(403);
    expect((await call("POST", `/api/experts/table/rooms/${id}/act`, { act: "all" }, device)).status).toBe(403);
  });
});
