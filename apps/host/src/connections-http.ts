import type { IncomingMessage, ServerResponse } from "node:http";
import type { PersonalPicks, Provider } from "@workbench/contracts";
import type { Connections } from "./connections.ts";
import { HttpError } from "./errors.ts";
import { readBody, sendJson } from "./http.ts";

// 0.6.2 D·F routes (설정 › 연결, the key button, the first-run question, 새로 연결). This PC's window only: a request the
// device gateway forwarded from a phone (`x-workbench-device`) is refused here as well as by the device scope list.
//   GET  /api/connections[?read=open]      the view; `read=open` (the page, the key button or the question opening) also
//                                          reads state when it is older than a minute. A plain GET never reads: the
//                                          screen fetches plainly on `connections.changed`, so a read can never start
//                                          the next one (no timer by the back door).
//   POST /api/connections/check            다시 확인
//   POST /api/connections/answer           { answer: yes|pick|later, picks? }
//   POST /api/connections/switch           { provider, name?, on, hooks? }
//   POST /api/connections/connect          { provider, name }            → ConnectStart (an address for the click, or a terminal tab)
//   GET  /api/connections/catalog          새로 연결's services and each engine's route
//   POST /api/connections/catalog          { service, provider }         → ConnectStart
//   POST /api/connections/add/preview      { name, url, engines }        → the exact commands, before anything runs
//   POST /api/connections/add              { name, url, engines }        → what each engine's own CLI did

const PROVIDERS = new Set<Provider>(["claude", "codex", "gemini"]);

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req, 64 * 1024);
  if (!raw.length) return {};
  try {
    const value = JSON.parse(raw.toString("utf8")) as unknown;
    return value && typeof value === "object" ? value as Record<string, unknown> : {};
  } catch { throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다."); }
}

const provider = (value: unknown): Provider => {
  if (typeof value !== "string" || !PROVIDERS.has(value as Provider)) throw new HttpError(400, "invalid_provider", "지원하지 않는 엔진입니다.");
  return value as Provider;
};
const serverName = (value: unknown): string => {
  if (typeof value !== "string" || !value || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw new HttpError(400, "connection_name", "서버 이름을 확인해 주세요.");
  return value;
};

function picks(value: unknown): PersonalPicks {
  const out: PersonalPicks = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, pick] of Object.entries(value as Record<string, unknown>)) {
    if (!PROVIDERS.has(key as Provider) || !pick || typeof pick !== "object") continue;
    const entry = pick as { servers?: unknown; hooks?: unknown };
    out[key as Provider] = { servers: Array.isArray(entry.servers) ? entry.servers.filter((name): name is string => typeof name === "string").slice(0, 500) : [], hooks: entry.hooks === true };
  }
  return out;
}

export async function handleConnections(connections: Connections, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  if (path !== "/api/connections" && !path.startsWith("/api/connections/")) return false;
  if (req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "연결은 이 PC의 앱에서만 바꿀 수 있습니다.");
  const method = req.method ?? "GET";
  if (method === "GET" && path === "/api/connections") {
    if (url.searchParams.get("read") === "open") connections.touch("open");
    sendJson(res, 200, connections.view());
    return true;
  }
  if (method === "GET" && path === "/api/connections/catalog") { sendJson(res, 200, connections.catalog()); return true; }
  if (method !== "POST") return false;
  const input = await body(req);
  switch (path) {
    case "/api/connections/check":
      connections.touch("check");
      sendJson(res, 200, connections.view());
      return true;
    case "/api/connections/answer": {
      if (input.answer !== "yes" && input.answer !== "pick" && input.answer !== "later") throw new HttpError(400, "invalid_answer", "예, 고르기, 나중에 중 하나를 골라 주세요.");
      sendJson(res, 200, await connections.answer(input.answer, picks(input.picks)));
      return true;
    }
    case "/api/connections/switch": {
      const engine = provider(input.provider);
      if (typeof input.on !== "boolean" && typeof input.hooks !== "boolean") throw new HttpError(400, "invalid_switch", "켜기 또는 끄기를 골라 주세요.");
      if (input.name !== undefined) sendJson(res, 200, await connections.setServer(engine, serverName(input.name), input.on === true));
      else sendJson(res, 200, await connections.setEngine(engine, input.on === true, typeof input.hooks === "boolean" ? input.hooks : undefined));
      return true;
    }
    case "/api/connections/connect":
      sendJson(res, 200, await connections.connect(provider(input.provider), serverName(input.name)));
      return true;
    case "/api/connections/catalog":
      if (typeof input.service !== "string") throw new HttpError(400, "invalid_service", "서비스를 골라 주세요.");
      sendJson(res, 200, connections.catalogStart(input.service, provider(input.provider)));
      return true;
    case "/api/connections/add/preview":
      sendJson(res, 200, { commands: connections.addCommands(input.name, input.url, input.engines) });
      return true;
    case "/api/connections/add":
      sendJson(res, 200, { results: await connections.add(input.name, input.url, input.engines) });
      return true;
  }
  return false;
}
