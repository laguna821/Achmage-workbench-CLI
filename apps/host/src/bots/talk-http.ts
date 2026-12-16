import type { IncomingMessage, ServerResponse } from "node:http";
import { matchPhoneRoute, type Provider } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import type { AttentionNumber } from "./attention.ts";
import type { TalkService } from "./talk-service.ts";

// 0.5.8 52a routes for the screens, inside `/api/experts` (behind the gateway token; no engine holds it, and an engine
// under the talk grant is kept from the gateway's address by the deny list). Nothing here reads who acts from a body:
// these are the person at this PC. A paired device reaches only the routes of PHONE_ROUTES (0.6.4 E3: start, take, keep,
// 해 보자 — the device gateway admitted it, holding every project); every other write here is the PC's.
// There is no route that offers a topic, appends a 줄거리 line or a summary: those are the engine tool's ways in.
//
//   GET  /api/experts/talk/topics[?expertId=&states=invited,offered]   → { topics: TalkTopic[] }   (the home list: invited, every expert)
//   POST /api/experts/talk/topics/:topicId/take       { provider? }   → { topic, talk, opened }     (이야기하기)
//   POST /api/experts/talk/topics/:topicId/set-aside                  → TalkTopic                   (다음에)
//   GET  /api/experts/talk/attention                                   → SaidFirstToday              ("오늘 먼저 꺼낸 말 2 / 3")
//   PUT  /api/experts/talk/attention                  { daily }        → SaidFirstToday
//   GET  /api/experts/talk/template                                    → { text, path, own }         (the kept note's front matter)
//   PUT  /api/experts/talk/template                   { text }         → { text, path, own }
//   GET  /api/experts/talk/talks/:talkId                               → Talk
//   GET  /api/experts/talk/talks/:talkId/thread                        → TalkThread                  (줄거리)
//   PUT  /api/experts/talk/talks/:talkId/thread       { text, expectedRevision } → TalkThread
//   POST /api/experts/talk/talks/:talkId/keep                          → TalkKeptNote                (내 말 남기기)
//   POST /api/experts/talk/talks/:talkId/project      { provider? }   → TalkProjectStart            (해 보자)
//   GET  /api/experts/:id/talk                                         → ExpertTalkView
//   PUT  /api/experts/:id/talk/frequency              { frequency }    → ExpertTalkSettings
//   POST /api/experts/:id/talk/topic-now              { provider? }   → { sessionId }               (지금 이야깃거리 하나)
//   GET  /api/experts/:id/talks                                        → { talks: Talk[] }
//   POST /api/experts/:id/talks                       { subject?, provider? } → Talk                (커피챗)
// Events: `experts.changed` with `topicId` / `talkId` (a topic or a talk changed) or `attention: true` (the count moved).

async function readJson(req: IncomingMessage, limit = 16_000): Promise<Record<string, unknown>> {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다.");
  }
}

const providerOf = (value: unknown): Provider | undefined => (value === "claude" || value === "codex" || value === "gemini" ? value : undefined);

/** False when the path is not one of these routes (the experts' own routes then answer). */
export async function handleTalk(talk: TalkService, attention: AttentionNumber, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const method = req.method ?? "GET";
  const parts = url.pathname.replace(/^\/api\/experts\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const device = req.headers["x-workbench-device"] !== undefined;
  const write = method !== "GET";
  const onPhoneList = device && matchPhoneRoute(method, url.pathname) !== null;
  const refuseDevice = () => { if (device && write && !onPhoneList) throw new HttpError(403, "pc_only", "이 설정은 PC에서 바꿉니다. 커피챗을 열고, 남기고, 해 보자를 누르는 것은 휴대폰에서도 됩니다."); };

  if (parts[0] === "talk") {
    const [, area, id, action] = parts;
    refuseDevice();
    if (area === "topics" && !id && method === "GET") {
      const states = (url.searchParams.get("states") ?? "invited").split(",").filter(Boolean) as ("offered" | "invited" | "taken" | "lapsed" | "set_aside")[];
      return (sendJson(res, 200, { topics: talk.topics({ expertId: url.searchParams.get("expertId"), states }) }), true);
    }
    if (area === "topics" && id && action === "take" && method === "POST") {
      const body = await readJson(req);
      return (sendJson(res, 200, await talk.take(id, { kind: "pc" }, providerOf(body.provider))), true);
    }
    if (area === "topics" && id && action === "set-aside" && method === "POST") return (sendJson(res, 200, talk.setAside(id)), true);
    if (area === "attention" && !id) {
      if (method === "GET") return (sendJson(res, 200, attention.today(talk.now())), true);
      if (method === "PUT") { const body = await readJson(req); return (sendJson(res, 200, attention.setDaily(body.daily, talk.now())), true); }
      return false;
    }
    if (area === "template" && !id) {
      if (method === "GET") return (sendJson(res, 200, talk.template()), true);
      if (method === "PUT") { const body = await readJson(req, 64_000); return (sendJson(res, 200, talk.writeTemplate(body.text)), true); }
      return false;
    }
    if (area === "talks" && id) {
      if (!action && method === "GET") return (sendJson(res, 200, talk.talk(id)), true);
      if (action === "mine" && method === "GET") return (sendJson(res, 200, talk.utterances(talk.talk(id))), true);
      if (action === "thread" && method === "GET") return (sendJson(res, 200, talk.thread(id)), true);
      if (action === "thread" && method === "PUT") { const body = await readJson(req, 256_000); return (sendJson(res, 200, talk.writeThread(id, body.text, body.expectedRevision)), true); }
      if (action === "keep" && method === "POST") return (sendJson(res, 200, talk.keep(id, (await readJson(req, 128_000)).itemIds)), true);
      if (action === "project" && method === "POST") { const body = await readJson(req); return (sendJson(res, 200, await talk.project(id, { provider: body.provider })), true); }
    }
    return false;
  }

  const [expertId, part, action] = parts;
  if (!expertId) return false;
  if (part === "talk") {
    refuseDevice();
    if (!action && method === "GET") return (sendJson(res, 200, talk.view(expertId)), true);
    if (action === "frequency" && method === "PUT") { const body = await readJson(req); return (sendJson(res, 200, talk.setFrequency(expertId, body.frequency)), true); }
    if (action === "topic-now" && method === "POST") { const body = await readJson(req); return (sendJson(res, 200, await talk.askNow(expertId, providerOf(body.provider))), true); }
    return false;
  }
  if (part === "talks" && !action) {
    refuseDevice();
    if (method === "GET") return (sendJson(res, 200, { talks: talk.talks(expertId) }), true);
    if (method === "POST") { const body = await readJson(req); return (sendJson(res, 201, await talk.startCoffee(expertId, { subject: body.subject, provider: body.provider })), true); }
  }
  return false;
}
