import { homedir, userInfo } from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import { BUNDLE_LIMITS, type Provider, type TalkFrequency } from "@workbench/contracts";
import type { EventBus } from "../bus.ts";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { SessionManager } from "../sessions.ts";
import type { Store } from "../store.ts";
import { HandonService, writeWhereChosen, type HandonExperts } from "./bundle-service.ts";
import type { ExpertService } from "./experts.ts";
import type { GatewayBots } from "./gateway.ts";
import { Gaps } from "./gaps-service.ts";
import type { TalkService } from "./talk-service.ts";
import { UserViews } from "./userview-service.ts";

// 0.5.8 unit 55b put together in the gateway (main.ts calls this once, after the talk and ask units): 건네기 (give / receive
// one file), 쓰는 사람의 보기 (the view kept per team / expert, the request line) and 막힌 자리 (E3). Its routes live inside
// /api/bots/handon and are the PC's only: a paired device (`x-workbench-device`, set by the device gateway alone) is refused
// on every one. The place of a request is the route's ("pc"), never the body's.
//
//   POST /api/bots/handon/export                       { kind: "team", workId } | { kind: "expert", expertId } → ExportPreview
//   GET  /api/bots/handon/export/:token/file           → the previewed bytes (a browser's download)
//   POST /api/bots/handon/export/:token/save           { path } → ExportSaved (the desktop's save dialog gave the path)
//   POST /api/bots/handon/import                       { data: base64 } → ImportPreview (nothing kept yet)
//   POST /api/bots/handon/import/:token/accept         {} → ImportAccepted (「들이기」)
//   GET  /api/bots/handon/received                     → { received: Received[] }
//   GET  /api/bots/handon/received/:id/main            → { title, text, sha256 } (「받은 그대로」, read from the kept file)
//   POST /api/bots/handon/view                         { kind, workId | expertId, view } → { view }
//   GET  /api/bots/handon/teams/:workId                → UserTeam
//   POST /api/bots/handon/teams/:workId/request        { text } → RequestStarted (a run of the approved plan)
//   GET  /api/bots/handon/experts/:expertId            → UserExpert
//   POST /api/bots/handon/experts/:expertId/request    { text } → RequestStarted (the expert's desk conversation)
//   GET  /api/bots/handon/gaps/:workId                 → GapsPage
//   POST /api/bots/handon/gaps/:workId/candidates      { key } → GapsPage
//   POST /api/bots/handon/gaps/:workId/save            { path } → { path, bytes } (the page as Markdown, where chosen)

async function readJson(req: IncomingMessage, limit = 64_000): Promise<Record<string, unknown>> {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

/** The bundle sent as base64 in JSON: its size is checked on the encoded length first (never decoded past the bound). */
export function bundleBytes(value: unknown): Buffer {
  if (typeof value !== "string" || !value) throw new HttpError(400, "bundle_data", "묶음 파일을 골라 주세요.");
  if (value.length > Math.ceil(BUNDLE_LIMITS.fileBytes / 3) * 4 + 8) throw new HttpError(413, "bundle_refused", `받지 않았습니다: 파일이 너무 큽니다(${Math.round(BUNDLE_LIMITS.fileBytes / 1024 / 1024)} MB까지).`);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new HttpError(400, "bundle_data", "묶음 파일을 읽지 못했습니다.");
  return Buffer.from(value, "base64");
}

export function attachHandon(options: {
  bots: GatewayBots; store: Store; manager: SessionManager; experts: ExpertService | null; talk: TalkService | null; bus: EventBus; scrub: (text: string) => string; dataDir: string;
  home?: string; user?: string | null; now?: () => number;
  /** (review L2) Why a chosen save place is refused (main.ts: the fixed deny list for writes, the installed app), or null. */
  refuseSave?: (realPath: string) => string | null;
}) {
  const { bots, store, manager, experts, talk, bus } = options;
  const publish = (event: Parameters<EventBus["publish"]>[0]) => bus.publish(event);
  const defaultProvider = (): Provider => { const engine = manager.prefs().engine; return engine === "codex" || engine === "gemini" ? engine : "claude"; };
  const teams = (workId: string | null) => bots.provisions.teams(workId);
  const handonExperts: HandonExperts | null = experts ? {
    view: (id) => experts.view(id),
    create: (input, fixedId) => experts.create(input, fixedId),
    nameTaken: (name) => store.experts.list().some((row) => row.expert.name === name && row.expert.state !== "retired"),
    profile: (profileId) => { try { const profile = manager.profiles.get(profileId); return { provider: profile.provider ?? null, model: profile.model ?? null, effort: profile.effort ?? null }; } catch { return null; } },
    missions: (expertId) => store.missions.list(expertId).filter((mission) => mission.state !== "ended").length,
    talks: (expertId) => talk?.talks(expertId).length ?? 0,
    frequency: (expertId) => (talk ? talk.settings(expertId).frequency : null) as TalkFrequency | null,
  } : null;
  const handon = new HandonService({
    store: store.handon, bots: store.bots, teams, works: () => manager.view.works, experts: handonExperts, facts: bots.facts,
    plan: (proposalId, revision, number) => bots.service.plan(proposalId, revision, number), defaultProvider, scrub: options.scrub, dataDir: options.dataDir,
    home: options.home ?? homedir(), user: options.user !== undefined ? options.user : (() => { try { return userInfo().username; } catch { return null; } })(), publish, now: options.now,
    transaction: (run) => store.transaction(run), refuseSave: options.refuseSave,
  });
  const views = new UserViews({
    store: store.handon, bots: store.bots, teams, runs: { runs: (workId) => bots.runs.runs(workId), startRun: (team, revision, request, proposalId) => bots.runs.startRun(team, revision, request, proposalId) },
    works: () => manager.view.works,
    experts: experts ? {
      get: (id) => { try { const expert = experts.get(id); return { id: expert.id, name: expert.name, state: expert.state, deskSessionId: expert.deskSessionId }; } catch { return null; } },
      keeps: (id) => { try { const role = experts.view(id).role.text; return role.split(/\r?\n/).map((line) => line.replace(/^#+\s*/, "").trim()).find((line) => line.length > 4)?.slice(0, 120) ?? ""; } catch { return ""; } },
      desk: (id) => experts.desk(id),
    } : null,
    send: (sessionId, requestId, text) => manager.send(sessionId, requestId, text),
    received: { byProposal: (id) => handon.receivedOf(id), byExpert: (id) => store.handon.byExpert(id) },
    publish, now: options.now, scrub: options.scrub,
  });
  const gaps = new Gaps({
    store: store.handon, runs: (workId) => bots.runs.runs(workId), works: () => manager.view.works,
    ledger: (runId) => { try { return bots.ledger.runLedger(runId); } catch { return null; } },
    receivedOf: (proposalId) => handon.receivedOf(proposalId), now: options.now, scrub: options.scrub,
  });

  // A team that came in a bundle waits for the receiver's first request line: the provisioning's first run is not started.
  const startRun = bots.provisions.hooks.startRun;
  bots.provisions.hooks.startRun = (team, revision) => (handon.receivedOf(team.proposalId) ? null : startRun ? startRun(team, revision) : null);
  // E3: the candidates go with the next re-entry of that project as material lines.
  bots.service.candidateLines = (workId) => gaps.takeLines(workId);

  const http = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (!url.pathname.startsWith("/api/bots/handon/")) return false;
    if (req.headers["x-workbench-device"] !== undefined) throw new HttpError(403, "pc_only", "건네기와 쓰는 사람의 보기는 이 PC의 화면에서 합니다.");
    const parts = url.pathname.slice("/api/bots/handon/".length).split("/").filter(Boolean).map(decodeURIComponent);
    const method = req.method ?? "GET";
    const [head, id, tail] = parts;
    if (head === "export") {
      if (parts.length === 1 && method === "POST") { const body = await readJson(req); return (sendJson(res, 200, handon.preview({ kind: body.kind, workId: body.workId, expertId: body.expertId })), true); }
      if (parts.length === 3 && tail === "file" && method === "GET") {
        const file = handon.file(id!);
        res.writeHead(200, { "content-type": "application/zip", "cache-control": "no-store", "content-length": String(file.bytes.length), "content-disposition": `attachment; filename="bundle.zip"; filename*=UTF-8''${encodeURIComponent(file.fileName)}` });
        res.end(file.bytes);
        return true;
      }
      if (parts.length === 3 && tail === "save" && method === "POST") { const body = await readJson(req); return (sendJson(res, 200, handon.save(id!, body.path)), true); }
      return false;
    }
    if (head === "import") {
      if (parts.length === 1 && method === "POST") { const body = await readJson(req, Math.ceil(BUNDLE_LIMITS.fileBytes / 3) * 4 + 4_096); return (sendJson(res, 200, await handon.importPreview(bundleBytes(body.data))), true); }
      if (parts.length === 3 && tail === "accept" && method === "POST") { await readJson(req); return (sendJson(res, 200, handon.accept(id!)), true); }
      return false;
    }
    if (head === "received") {
      if (parts.length === 1 && method === "GET") return (sendJson(res, 200, { received: handon.received() }), true);
      if (parts.length === 3 && tail === "main" && method === "GET") return (sendJson(res, 200, handon.receivedMain(id!)), true);
      return false;
    }
    if (head === "view" && parts.length === 1 && method === "POST") { const body = await readJson(req); return (sendJson(res, 200, views.setView(body)), true); }
    if (head === "teams" && id) {
      if (parts.length === 2 && method === "GET") return (sendJson(res, 200, views.teamView(id)), true);
      if (parts.length === 3 && tail === "request" && method === "POST") { const body = await readJson(req); return (sendJson(res, 200, views.requestTeam(id, body.text, "pc")), true); }
      return false;
    }
    if (head === "experts" && id) {
      if (parts.length === 2 && method === "GET") return (sendJson(res, 200, views.expertView(id)), true);
      if (parts.length === 3 && tail === "request" && method === "POST") { const body = await readJson(req); return (sendJson(res, 200, await views.requestExpert(id, body.text)), true); }
      return false;
    }
    if (head === "gaps" && id) {
      if (parts.length === 2 && method === "GET") return (sendJson(res, 200, gaps.page(id)), true);
      if (parts.length === 3 && tail === "candidates" && method === "POST") { const body = await readJson(req); return (sendJson(res, 200, gaps.offer(id, body.key)), true); }
      // The page as Markdown, where the person chose (the receiver hands it back to the giver themselves).
      if (parts.length === 3 && tail === "save" && method === "POST") { const body = await readJson(req); return (sendJson(res, 200, writeWhereChosen({ dataDir: options.dataDir, refuse: options.refuseSave }, body.path, Buffer.from(gaps.page(id).markdown, "utf8"), ".md")), true); }
      return false;
    }
    return false;
  };
  return { handon, views, gaps, http };
}
