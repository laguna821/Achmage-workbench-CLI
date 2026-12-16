import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CARD_CHANGED, deviceCommand, matchPhoneRoute, PHONE_ROUTES, phonePermission, type DeviceGrant, type RunView } from "@workbench/contracts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { amendProposal } from "../bots/amend-kit.ts";
import { startedRun } from "../bots/run-kit.ts";
import { cleanMobileKits } from "../channels/cardmsg-kit.ts";
import type { SessionManager } from "../sessions.ts";
import { cleanPhoneKits, phoneKit } from "./phone-kit.ts";
import { scopedRoute, type PhoneBots } from "./scope.ts";

// 0.5.8 54c — the routes a paired device may newly reach, pinned. A route added to PHONE_ROUTES (or admitted by the device
// gateway in another way for these families) fails this file until it is named here too.

afterEach(async () => { await cleanPhoneKits(); await cleanMobileKits(); await cleanProvisionRigs(); });

const PINNED = [
  "GET /api/bots/cards",
  "POST /api/bots/cards/:cardId/decide",
  "GET /api/bots/teams",
  "GET /api/bots/runs",
  "GET /api/bots/runs/:runId",
  "GET /api/bots/runs/:runId/results",
  "GET /api/bots/journal/:workId",
  "GET /api/bots/proposals",
  "GET /api/bots/proposals/:proposalId",
  "POST /api/bots/proposals/:proposalId/answers",
  "GET /api/grants",
  "POST /api/bots/runs/:runId/pause",
  "POST /api/bots/runs/:runId/resume",
  "POST /api/bots/runs/:runId/results/hand-over",
  "POST /api/bots/runs/:runId/steps/:stepId/take-over",
  "POST /api/bots/runs/:runId/steps/:stepId/hand-in",
  "POST /api/bots/runs/:runId/steps/:stepId/give-back",
  "POST /api/bots/runs/:runId/steps/:stepId/again",
  "POST /api/bots/runs/:runId/steps/:stepId/restore",
  "GET /api/bots/runs/:runId/steps/:stepId/handover",
  "POST /api/bots/runs/:runId/steps/:stepId/handover-text",
  "POST /api/bots/runs/:runId/steps/:stepId/handover-choice",
  "PUT /api/experts/:expertId/role",
  // 0.5.8 55a (amend.ts).
  "GET /api/bots/amend/proposals/:proposalId",
  "POST /api/bots/runs/:runId/amend",
  "POST /api/bots/amend/works/:workId/tools/open",
  "POST /api/bots/amend/works/:workId/tools",
  // 0.6.4 E3: 커피챗 from the phone screen (a device holding every project).
  "GET /api/experts/talk/topics",
  "POST /api/experts/talk/topics/:topicId/take",
  "POST /api/experts/talk/topics/:topicId/set-aside",
  "GET /api/experts/talk/talks/:talkId",
  "GET /api/experts/talk/talks/:talkId/thread",
  "POST /api/experts/talk/talks/:talkId/keep",
  "POST /api/experts/talk/talks/:talkId/project",
  "GET /api/experts/:expertId/talk",
  "GET /api/experts/:expertId/talks",
  "POST /api/experts/:expertId/talks",
];

/** Every route the gateway documents for these families (each route file's own header list). */
function documented(): { method: string; path: string }[] {
  const files = ["../bots/http.ts", "../bots/card-http.ts", "../bots/result-service.ts", "../bots/grant-http.ts", "../bots/expert-http.ts", "../bots/case-http.ts", "../bots/offer-http.ts", "../bots/ledger-http.ts", "../bots/talk-http.ts", "../bots/mission-http.ts"];
  const out = new Map<string, { method: string; path: string }>();
  for (const file of files) {
    let text = "";
    try { text = readFileSync(new URL(file, import.meta.url), "utf8"); } catch { continue; }
    for (const match of text.matchAll(/\/\/\s+(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/[^\s?{]+)/g)) {
      const path = match[2]!.replace(/[[\]]/g, "").replace(/:[A-Za-z]+/g, (name) => name);
      for (const method of match[1] === "GET|POST" ? ["GET", "POST"] : [match[1]!]) out.set(`${method} ${path}`, { method, path });
    }
  }
  return [...out.values()];
}

// A stand-in manager and records: one project W the device holds, every id resolving to it.
const W = "work-held";
const grant: DeviceGrant = { deviceId: "d", hostId: "h", name: "휴대폰", platform: null, permissions: ["read", "send", "approve", "cancel", "terminal"], workIds: [W], createdAt: 0, approvedAt: 0, activatedAt: 0, expiresAt: null, revokedAt: null, credentialVersion: 1, lastRotatedAt: null };
const manager = { view: { works: new Map([[W, { id: W }]]), sessions: new Map() }, snapshot: () => ({ works: [], folders: [], hostId: "h" }) } as unknown as SessionManager;
const bots: PhoneBots = { runWork: (id) => (id === "x1" ? W : undefined), proposalWork: (id) => (id === "x1" ? W : undefined), cardWork: (id) => (id === "x1" ? W : undefined) };
const fill = (path: string) => path.replace(/:workId/g, W).replace(/:[A-Za-z]+/g, "x1");
function admitted(method: string, path: string, body: Record<string, unknown> = {}) {
  const url = fill(path) + (/\/api\/(bots\/(teams|runs|proposals)|grants)$/.test(path) ? `?workId=${W}` : "");
  try { scopedRoute(manager, method, url, body, { grant, headers: {}, media: {} as never, bots }); return true; } catch { return false; }
}
/** What 0.5.7 already admitted of these families (experts read, memory take/drop, missions, cases) — listed, not a prefix. */
const BEFORE_057 = [
  "GET /api/experts", "GET /api/experts/:x",
  "POST /api/experts/:x/memory/candidates/:x/take", "POST /api/experts/:x/memory/candidates/:x/drop",
  "GET /api/experts/:x/missions", "GET /api/experts/:x/missions/:x", "GET /api/experts/:x/missions/:x/runs",
  "POST /api/experts/:x/missions/:x/pause", "POST /api/experts/:x/missions/:x/resume",
  "GET /api/bots/cases", "GET /api/bots/cases/:x", "POST /api/bots/cases/:x/snooze", "POST /api/bots/cases/:x/dismiss",
];
const EXPECTED = [...BEFORE_057, ...PINNED.map((entry) => entry.replace(/:[A-Za-z]+/g, ":x"))];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
/** Whether a concrete method + path is one of the expected templates (":x" is any one segment). */
const expected = (method: string, path: string) => EXPECTED.some((entry) => {
  const [m, t] = entry.split(" ") as [string, string];
  const want = t.split("/"), have = path.split("?")[0]!.split("/");
  return m === method && want.length === have.length && want.every((part, index) => part === ":x" || part === have[index]);
});
/** Every concrete path to try: each documented route of the families, every route of the expected set, each with every
 * literal word of them put in place of (and after) its last part — under all five methods, with and without ?workId=. */
function candidates(): string[] {
  const templates = [...new Set([...documented().map((entry) => entry.path), ...EXPECTED.map((entry) => entry.split(" ")[1]!)])].map((path) => path.replace(/:[A-Za-z]+/g, ":x"));
  const words = [...new Set(templates.flatMap((path) => path.split("/")).filter((part) => part && !part.startsWith(":") && part !== "api"))];
  const paths = new Set<string>();
  for (const template of templates) {
    paths.add(template.replace(/:x/g, W)); // an id that is the held project (a project-named route)
    const filled = template.replace(/:x/g, "x1");
    paths.add(filled);
    const parts = filled.split("/");
    for (const word of [...words, "x1"]) { paths.add([...parts.slice(0, -1), word].join("/")); paths.add([...parts, word].join("/")); }
  }
  for (const family of ["/api/bots", "/api/grants", "/api/experts", "/api/policy/audit"]) { paths.add(family); for (const word of [...words, "x1"]) paths.add(`${family}/${word}`); }
  const inFamily = (path: string) => /^\/api\/(bots|grants|experts)(\/|$)|^\/api\/policy\/audit/.test(path);
  return [...paths].filter(inFamily).flatMap((path) => [path, `${path}?workId=${W}`]);
}

describe("the admitted routes", () => {
  it("PHONE_ROUTES is exactly the pinned list", () => {
    expect(PHONE_ROUTES.map((route) => `${route.method} ${route.path}`)).toEqual(PINNED);
    for (const route of PHONE_ROUTES) expect(route.why.length, route.path).toBeGreaterThan(1);
  });

  it("review F5: what a device can ACTUALLY reach of /api/bots, /api/grants, /api/experts is exactly the expected set (0.5.7's own listed) — no skipped case", () => {
    expect(documented().length).toBeGreaterThan(40);
    const reached = new Set<string>();
    let tried = 0;
    for (const path of candidates()) for (const method of METHODS) {
      tried += 1;
      let ok = false;
      try { const route = scopedRoute(manager, method, path, {}, { grant, headers: {}, media: {} as never, bots }); route.grantCheck?.(grant); ok = true; } catch { ok = false; }
      if (!ok) continue;
      expect(expected(method, path), `a device reaches ${method} ${path}, which is not in the expected set`).toBe(true);
      reached.add(EXPECTED.find((entry) => { const [m, t] = entry.split(" ") as [string, string]; return expected(method, path) && m === method && t.split("/").length === path.split("?")[0]!.split("/").length && t.split("/").every((part, index) => part === ":x" || part === path.split("?")[0]!.split("/")[index]); })!);
    }
    expect(tried).toBeGreaterThan(10_000);
    // …and every expected route is really reachable (the set is not wider than what the gateway admits).
    expect([...reached].sort()).toEqual([...new Set(EXPECTED)].sort());
    // The ones the PC keeps (examples, also covered above).
    for (const kept of ["POST /api/bots/proposals/:x/approve", "POST /api/bots/creators", "POST /api/bots/teams/:x/disband", "POST /api/grants/:x/revoke", "PATCH /api/experts/:x",
      "POST /api/bots/runs/:x/steps/:x/answer", "POST /api/bots/runs/:x/end", "GET /api/bots/outward/:x/handoff", "GET /api/bots/runs/waiting", "POST /api/bots/cases/:x/accept"]) {
      const [method, path] = kept.split(" ") as [string, string];
      expect(admitted(method, path.replace(/:x/g, ":id")), kept).toBe(false);
    }
  });

  it("matchPhoneRoute takes no path that only looks like one (extra parts, an encoded slash, another method)", () => {
    expect(matchPhoneRoute("GET", "/api/bots/cards/x")).toBeNull();
    expect(matchPhoneRoute("POST", "/api/bots/cards")).toBeNull();
    expect(matchPhoneRoute("POST", "/api/bots/runs/a%2Fb/pause")).toBeNull();
    expect(matchPhoneRoute("DELETE", "/api/experts/e/role")).toBeNull();
    expect(admitted("POST", "/api/bots/runs/a%2Fb/pause")).toBe(false);
  });

  it("the command level is the device's own permissions (one concept with the messengers'): 전부 / 읽기와 세우기만 / 읽기만", () => {
    expect(deviceCommand(["read", "approve"])).toBe("all");
    expect(deviceCommand(["read", "cancel"])).toBe("read_stop");
    expect(deviceCommand(["read", "send"])).toBe("off");
    expect(phonePermission("choice", ["read", "cancel"], "deny")).toBe("cancel");
    expect(phonePermission("choice", ["read", "cancel"], "once")).toBeNull();
    expect(phonePermission("choice", ["read", "cancel"], "add")).toBeNull();
    expect(phonePermission("halt", ["read", "cancel"])).toBe("cancel");
    expect(phonePermission("decide", ["read", "cancel", "send"])).toBeNull();
    expect(phonePermission("choice", ["read", "send"], "deny")).toBeNull();
    expect(phonePermission("read", ["read"])).toBe("read");
  });
});

describe("the PC's own routes keep their list too (defence in depth: a request the device gateway names)", () => {
  it("takes individual and batch plan answers on a paired approving device only at the shown revision", async () => {
    const p = await phoneKit();
    const { run } = await startedRun(p.t);
    const plan = await amendProposal(p.t, p.amend, run.id, draft => ({
      ...draft, openQuestions: ["a", "b", "c"].map(id => ({ id, text: id + "?" })),
    }));
    const path = `/api/bots/proposals/${plan.id}/answers`;
    const writer = await p.enroll([run.workId], ["read", "approve"]);
    const reader = await p.enroll([run.workId], ["read"]);
    const one = { hash: plan.revision.hash, questionId: "a", answer: "one" };
    expect((await p.call(reader.peer, "POST", path, one)).status).toBe(403);
    expect((await p.call(writer.peer, "POST", path, { questionId: "a", answer: "missing hash" })).status).toBe(400);
    const first = await p.call(writer.peer, "POST", path, one);
    expect(first.status).toBe(200);
    const batch = { answers: [{ questionId: "b", answer: "two" }, { questionId: "c", answer: "three" }] };
    expect((await p.call(writer.peer, "POST", path, { ...batch, hash: plan.revision.hash })).status).toBe(409);
    expect((await p.call(writer.peer, "POST", path, { ...batch, hash: first.value.hash })).status).toBe(200);
    expect(p.t.store.bots.current(plan.id)!.revision.openQuestions.map(q => [q.answer, q.answerPlace])).toEqual([
      ["one", "phone"], ["two", "phone"], ["three", "phone"],
    ]);
  });

  it("0.6.4 E3: a coffee chat from the phone needs every project (it lives at the expert's own place); 다음에 needs only 작업 취소", () => {
    const two = { ...manager, view: { works: new Map([[W, { id: W }], ["other", { id: "other" }]]), sessions: new Map() } } as unknown as SessionManager;
    const call = (who: SessionManager, permissions: DeviceGrant["permissions"], method: string, path: string) => {
      try { scopedRoute(who, method, path, {}, { grant: { ...grant, permissions }, headers: {}, media: {} as never, bots }); return "ok"; } catch (error) { return (error as Error).message; }
    };
    expect(call(manager, grant.permissions, "POST", "/api/experts/talk/topics/t1/take")).toBe("ok");
    expect(call(two, grant.permissions, "POST", "/api/experts/talk/topics/t1/take")).toBe("커피챗은 전문가의 자리에서 열려, 모든 프로젝트를 허용한 휴대폰에서만 다룹니다. 텔레그램 · Slack에서는 그대로 이어 갈 수 있습니다.");
    expect(call(manager, ["read", "cancel"], "POST", "/api/experts/talk/talks/k1/project")).toBe("이 휴대폰에는 이 선택을 허용하지 않았습니다. PC에서 정해 주세요.");
    expect(call(manager, ["read", "cancel"], "POST", "/api/experts/talk/topics/t1/set-aside")).toBe("ok");
  });

  it("bots/http.ts refuses a device request off the list; on the list the place is the phone", async () => {
    const p = await phoneKit();
    const { run } = await startedRun(p.t);
    await p.settle();
    const { grant: device } = await p.enroll([run.workId]);
    const headers = { ...(await deviceHeaders(p)), "x-workbench-device": device.deviceId };
    const off = await fetch(`${await originOf(p)}/api/bots/runs/${run.id}/end`, { method: "POST", headers, body: "{}" });
    expect(off.status).toBe(403);
    expect(p.t.runs.run(run.id).state).not.toBe("done");
    const on = await fetch(`${await originOf(p)}/api/bots/runs/${run.id}/pause`, { method: "POST", headers, body: JSON.stringify({ place: "pc" }) });
    expect(on.status).toBe(200);
    expect(p.t.store.bots.runs.journal(run.workId).at(-1)?.decision).toMatch(/휴대폰에서 정함$/);
  });
});

async function originOf(p: Awaited<ReturnType<typeof phoneKit>>) { return p.origin; }
async function deviceHeaders(p: Awaited<ReturnType<typeof phoneKit>>) { return { authorization: `Bearer ${p.token}`, "content-type": "application/json", "x-workbench-device": "some-device" }; }

const ROLES = [
  { name: "자료 점검", provider: "claude", duty: "대조", reads: "", skills: [], leaves: "대조표", when: "", humanDecides: "", linksTo: "" },
  { name: "초안", provider: "codex", duty: "초안", reads: "", skills: [], leaves: "초안", when: "", humanDecides: "", linksTo: "" },
];
const TWO_WORK = { roles: ROLES, steps: [
  { seq: 1, role: "자료 점검", kind: "work", instruction: "대조합니다", handsOver: ["대조표"] },
  { seq: 2, role: "초안", kind: "work", instruction: "초안을 씁니다", handsOver: ["초안"] },
] };

describe("the person's hands from the phone: the same gateway functions, the place 휴대폰", () => {
  it("인계 문서 고치기 → 고친 판을 넘기기 (bound to the revision shown), 이 단계는 내가 → 결과 넣기, 이 단계 다시 — and a read-only phone does none of them", async () => {
    const p = await phoneKit();
    const { run, member, cwd } = await startedRun(p.t, TWO_WORK);
    const first = member("자료 점검");
    await p.t.runs.pause(run.id, "pc");
    mkdirSync(join(cwd, "인계"), { recursive: true });
    writeFileSync(join(cwd, "인계/1-자료 점검.md"), "대조표 — 팀원이 쓴 1판");
    await p.t.runs.done(first, { summary: "대조함", outputs: [], handover: "인계/1-자료 점검.md" });
    await p.t.end(first, p.t.sent.filter((entry) => entry.sessionId === first).at(-1)!.commandId);
    await p.settle();
    const { peer } = await p.enroll([run.workId]);
    const reader = await p.enroll([run.workId], ["read"]);
    const step1 = p.t.runs.run(run.id).steps.find((entry) => entry.seq === 1)!;
    const base = `/api/bots/runs/${run.id}/steps/${step1.id}`;
    expect((await p.call(reader.peer, "GET", `${base}/handover`)).status).toBe(403);
    const opened = await p.call(peer, "GET", `${base}/handover`);
    expect(opened.status).toBe(200);
    const shown = (opened.value as { revision: number | null }).revision;
    // Bound to the revision shown: another revision decides nothing.
    const stale = await p.call(peer, "POST", `${base}/handover-text`, { text: "대조표 — 휴대폰에서 고침", shown: (shown ?? 0) + 5 });
    expect(stale.status).toBe(409);
    expect(stale.value.message).toBe(CARD_CHANGED);
    expect((await p.call(reader.peer, "POST", `${base}/handover-text`, { text: "x", shown: "not_a_document" })).status).toBe(403);
    // The kit has no document registry: the hand-over is no document, said as such (review F2).
    expect(shown).toBeNull();
    const edited = await p.call(peer, "POST", `${base}/handover-text`, { text: "대조표 — 휴대폰에서 고침", shown: "not_a_document", place: "pc" });
    expect(edited.status, JSON.stringify(edited.value)).toBe(200);
    expect(readFileSync(join(cwd, "인계/1-자료 점검.md"), "utf8")).toBe("대조표 — 휴대폰에서 고침");
    expect(p.t.runs.run(run.id).steps.find((entry) => entry.seq === 1)!.handoverEdits).toMatchObject([{ place: "phone" }]);
    expect(p.t.store.bots.runs.journal(run.workId).at(-1)?.decision).toMatch(/휴대폰에서 정함$/);
    // 이어 가기 from the phone, then the second step taken over and handed in with text.
    expect((await p.call(peer, "POST", `/api/bots/runs/${run.id}/resume`, {})).status).toBe(200);
    await p.settle();
    const step2 = p.t.runs.run(run.id).steps.find((entry) => entry.seq === 2)!;
    const base2 = `/api/bots/runs/${run.id}/steps/${step2.id}`;
    expect((await p.call(reader.peer, "POST", `${base2}/take-over`, {})).status).toBe(403);
    const taken = await p.call(peer, "POST", `${base2}/take-over`, { why: "운전 중에 내가 정리" });
    expect(taken.status, JSON.stringify(taken.value)).toBe(200);
    expect((taken.value as unknown as RunView).run.steps.find((entry) => entry.id === step2.id)).toMatchObject({ state: "taken_over", takenOver: { place: "phone" } });
    const handed = await p.call(peer, "POST", `${base2}/hand-in`, { text: "요청서 초안\n- 휴대폰에서 적음" });
    expect(handed.status, JSON.stringify(handed.value)).toBe(200);
    await p.settle();
    expect(p.t.runs.run(run.id).steps.find((entry) => entry.seq === 2)).toMatchObject({ by: "person" });
    const decisions = p.t.store.bots.runs.journal(run.workId).map((entry) => entry.decision ?? "");
    expect(decisions.filter((line) => line.endsWith("휴대폰에서 정함")).length).toBeGreaterThanOrEqual(3);
    // 이 단계 다시 (one sentence) from the phone: the run service answers as it would the PC (done, or its own refusal line).
    const again = await p.call(peer, "POST", `${base2}/again`, { note: "표 대신 목록으로" });
    if (again.status === 200) expect(p.t.store.bots.runs.journal(run.workId).at(-1)?.decision).toMatch(/휴대폰에서 정함$/);
    else expect(again.status, JSON.stringify(again.value)).toBe(409);
  });
});
