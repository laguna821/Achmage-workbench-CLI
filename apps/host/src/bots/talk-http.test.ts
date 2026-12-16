import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { HttpError } from "../errors.ts";
import { readDraft } from "./draft.ts";
import { expertPlanMarkdown, starterDraft, TALK_RECOMMENDED } from "./expert-draft.ts";
import { handleExperts } from "./expert-http.ts";
import { talkCommands } from "./talk-tool.ts";
import { cleanTalkKits, expertWithDesk, settleTalk, talkKit, type TalkKit } from "./talk-kit.ts";

// The routes the screens call (inside /api/experts, as main.ts mounts them before the experts' own), and the expert
// creator's question "how often does it speak first" with its recommended answer.

const servers: Server[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await new Promise<void>((done) => server.close(() => done())); await cleanTalkKits(); });

async function serve(kit: TalkKit) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (!((await kit.wire.http(req, res, url)) || (await handleExperts(kit.experts, req, res, url)))) { res.writeHead(404); res.end("{}"); }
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

describe("/api/experts … talk routes", () => {
  it("frequency, the home list, take, the 줄거리 with its revision, keep, 해 보자, the attention number — and the experts' routes still answer", async () => {
    const kit = await talkKit();
    const call = await serve(kit);
    const { expert, desk } = expertWithDesk(kit);
    expect((await call("GET", `/api/experts/${expert.id}`)).body.expert.id).toBe(expert.id);
    expect((await call("PUT", `/api/experts/${expert.id}/talk/frequency`, { frequency: "daily_short" })).body.frequency).toBe("daily_short");
    expect((await call("PUT", `/api/experts/${expert.id}/talk/frequency`, { frequency: "always" })).status).toBe(400);
    await talkCommands(() => kit.wire.talk).talk!.run({ sessionId: desk.id, args: ["offer", "--kind", "link", "--title", "연결", "--body", "두 문장. 입니다."], input: "" });
    const list = await call("GET", "/api/experts/talk/topics");
    expect(list.body.topics).toHaveLength(1);
    const taken = await call("POST", `/api/experts/talk/topics/${list.body.topics[0].id}/take`, {});
    expect(taken.status).toBe(200);
    await settleTalk(kit);
    const talkId = taken.body.talk.id as string;
    const thread = await call("GET", `/api/experts/talk/talks/${talkId}/thread`);
    expect(thread.body.text).toContain("우리가 어디까지 이야기했나");
    expect((await call("PUT", `/api/experts/talk/talks/${talkId}/thread`, { text: "내가 다시 씀\n", expectedRevision: thread.body.revision })).body.revision).toBe(thread.body.revision + 1);
    expect((await call("PUT", `/api/experts/talk/talks/${talkId}/thread`, { text: "옛 판", expectedRevision: thread.body.revision })).status).toBe(409);
    kit.claude.finish(taken.body.talk.sessionId);
    await kit.manager.send(taken.body.talk.sessionId, "p1", "내 말 하나", [], null, null, "queue");
    await settleTalk(kit);
    kit.claude.say(taken.body.talk.sessionId, "전문가가 제안한 해석입니다.");
    kit.claude.finish(taken.body.talk.sessionId);
    await kit.manager.send(taken.body.talk.sessionId, "p2", "다음 논문에서는 예외를 확인한다.", [], null, null, "queue");
    await settleTalk(kit);
    const mine = (await call("GET", `/api/experts/talk/talks/${talkId}/mine`)).body;
    expect(mine).toEqual([{ id: "user:p1", text: "내 말 하나" }, { id: "user:p2", text: "다음 논문에서는 예외를 확인한다." }]);
    const selected = await call("POST", `/api/experts/talk/talks/${talkId}/keep`, { itemIds: [mine[1].id] });
    expect(selected.body.mine).toBe(1);
    const note = readFileSync(selected.body.path, "utf8");
    expect(note).not.toContain("내 말 하나");
    expect(note).toContain("> 다음 논문에서는 예외를 확인한다.");
    expect(note).toContain(`workbench://session/${taken.body.talk.sessionId}#user%3Ap2`);
    expect((await call("POST", `/api/experts/talk/talks/${talkId}/keep`, { itemIds: ["다른 대화 발언"] })).status).toBe(409);
    const kept = await call("POST", `/api/experts/talk/talks/${talkId}/keep`);
    expect(kept.body).toMatchObject({ where: "expert", mine: 2 });
    expect((await call("GET", `/api/experts/${expert.id}/talks`)).body.talks).toHaveLength(1);
    expect((await call("GET", `/api/experts/${expert.id}/talk`)).body.settings.frequency).toBe("daily_short");
    expect((await call("GET", "/api/experts/talk/attention")).body).toMatchObject({ daily: 3, said: 1, line: "오늘 먼저 꺼낸 말 1 / 3" });
    expect((await call("PUT", "/api/experts/talk/attention", { daily: 5 })).body.line).toBe("오늘 먼저 꺼낸 말 1 / 5");
    const coffee = await call("POST", `/api/experts/${expert.id}/talks`, { subject: "그냥 이야기" });
    expect(coffee.status).toBe(201);
    expect(coffee.body.subject).toBe("그냥 이야기");
    expect((await call("GET", "/api/experts/talk/template")).body.own).toBe(false);
    expect((await call("PUT", "/api/experts/talk/template", { text: "앞머리 없음" })).status).toBe(400);
  });

  // 0.6.4 E3 (changed deliberately): the phone screen starts, takes, keeps and projects a coffee chat (the device gateway
  // admits only PHONE_ROUTES, to a device holding every project — devices/phone-routes.test.ts); settings stay the PC's.
  it("a paired device starts, takes, keeps and projects a coffee chat; the settings stay the PC's", async () => {
    const kit = await talkKit();
    const call = await serve(kit);
    const { expert, desk } = expertWithDesk(kit);
    const device = { "x-workbench-device": "phone-1" };
    expect((await call("GET", `/api/experts/${expert.id}/talk`, undefined, device)).status).toBe(200);
    kit.wire.talk.setFrequency(expert.id, "weekly");
    const coffee = await call("POST", `/api/experts/${expert.id}/talks`, { subject: "휴대폰에서" }, device);
    expect(coffee.status).toBe(201);
    await talkCommands(() => kit.wire.talk).talk!.run({ sessionId: desk.id, args: ["offer", "--kind", "link", "--title", "연결", "--body", "두 문장. 입니다."], input: "" });
    await settleTalk(kit);
    const [topic] = (await call("GET", "/api/experts/talk/topics?states=invited,offered", undefined, device)).body.topics;
    const taken = await call("POST", `/api/experts/talk/topics/${topic.id}/take`, {}, device);
    expect(taken.status).toBe(200);
    await settleTalk(kit);
    kit.claude.finish(taken.body.talk.sessionId);
    await kit.manager.send(taken.body.talk.sessionId, "p1", "휴대폰에서 친 말", [], null, null, "queue");
    await settleTalk(kit);
    const kept = await call("POST", `/api/experts/talk/talks/${taken.body.talk.id}/keep`, {}, device);
    expect(kept.status).toBe(200);
    expect(kept.body.mine).toBe(1);
    const project = await call("POST", `/api/experts/talk/talks/${taken.body.talk.id}/project`, {}, device);
    expect(project.status).toBe(200);
    expect(project.body.proposalId).toBeTruthy();
    for (const [method, path, body] of [["PUT", "/api/experts/talk/attention", { daily: 9 }], ["POST", `/api/experts/${expert.id}/talk/topic-now`, {}], ["PUT", `/api/experts/${expert.id}/talk/frequency`, { frequency: "daily_short" }]] as const) {
      const refused = await call(method, path, body, device);
      expect(refused.status, path).toBe(403);
      expect(refused.body.message).toBe("이 설정은 PC에서 바꿉니다. 커피챗을 열고, 남기고, 해 보자를 누르는 것은 휴대폰에서도 됩니다.");
    }
  });
});

describe("the expert creator asks how often it speaks first (recommended: 주 1회)", () => {
  const scrub = (text: string) => text;
  it("every starter carries the recommended answer; the plan says it and the choices; a wrong word is refused with the field named", () => {
    expect(TALK_RECOMMENDED).toBe("weekly");
    const draft = starterDraft("research");
    expect(draft.expert!.talkFrequency).toBe("weekly");
    const read = readDraft(JSON.parse(JSON.stringify(draft)), { workId: null, scrub, entrance: "expert" });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.draft.expert!.talkFrequency).toBe("weekly");
    const plan = expertPlanMarkdown({ ...read.draft, readiness: [], hash: "h", at: 0, by: { kind: "person" } } as never);
    expect(plan).toContain("- 먼저 말 거는 빈도(이야깃거리): 주 1회 (고를 수 있는 것: 부를 때만 / 주 1회 / 주 3회 / 매일 짧게).");
    const none = readDraft(JSON.parse(JSON.stringify({ ...draft, expert: { ...draft.expert, talkFrequency: null } })), { workId: null, scrub, entrance: "expert" });
    expect(none.ok && expertPlanMarkdown({ ...none.draft, readiness: [], hash: "h", at: 0, by: { kind: "person" } } as never)).toContain("부를 때만 — 권장: 주 1회");
    const bad = readDraft(JSON.parse(JSON.stringify({ ...draft, expert: { ...draft.expert, talkFrequency: "hourly" } })), { workId: null, scrub, entrance: "expert" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join(" ")).toContain("expert.talkFrequency");
  });
});
