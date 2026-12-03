import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CARD_CHANGED, type DeviceGrant, type HandoverDoc } from "@workbench/contracts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { startedRun } from "../bots/run-kit.ts";
import { cleanMobileKits, mobileKit } from "../channels/cardmsg-kit.ts";
import { SETUPS } from "../channels/cardmsg-hc22-table.ts";
import { SCREEN_LINK, screenLinkOn, screenLinkWhen } from "../channels/service.ts";
import type { SessionManager } from "../sessions.ts";
import { cleanPhoneKits, phoneKit, type PhoneKit } from "./phone-kit.ts";
import { NOT_EVERY_PROJECT, phoneCards, scopedRoute, type PhoneBots } from "./scope.ts";

// 0.5.8 54c — the security review's fix round (ux/reviews/phone-058-security-review.md), one test group per finding.
// Each was written to fail on 618d52e (the reviewed tip).

afterEach(async () => { await cleanPhoneKits(); await cleanMobileKits(); await cleanProvisionRigs(); });

const ROLES = [
  { name: "자료 점검", provider: "claude", duty: "대조", reads: "", skills: [], leaves: "대조표", when: "", humanDecides: "", linksTo: "" },
  { name: "초안", provider: "codex", duty: "초안", reads: "", skills: [], leaves: "초안", when: "", humanDecides: "", linksTo: "" },
];
const TWO_WORK = { roles: ROLES, steps: [
  { seq: 1, role: "자료 점검", kind: "work", instruction: "대조합니다", handsOver: ["대조표"] },
  { seq: 2, role: "초안", kind: "work", instruction: "초안을 씁니다", handsOver: ["초안"] },
] };

/** Step 1 of a paused run has handed over 인계/1-자료 점검.md (a document, revision 1); a phone holds the project. */
async function handedOver(p: PhoneKit) {
  const { run, member, cwd } = await startedRun(p.t, TWO_WORK);
  const first = member("자료 점검");
  await p.t.runs.pause(run.id, "pc");
  mkdirSync(join(cwd, "인계"), { recursive: true });
  writeFileSync(join(cwd, "인계/1-자료 점검.md"), "대조표 — 팀원이 쓴 1판");
  await p.t.runs.done(first, { summary: "대조함", outputs: [], handover: "인계/1-자료 점검.md" });
  await p.t.end(first, p.t.sent.filter((entry) => entry.sessionId === first).at(-1)!.commandId);
  await p.settle();
  const { peer } = await p.enroll([run.workId]);
  const step1 = p.t.runs.run(run.id).steps.find((entry) => entry.seq === 1)!;
  const base = `/api/bots/runs/${run.id}/steps/${step1.id}`;
  const file = join(cwd, "인계/1-자료 점검.md");
  /** Everything a refused request must leave as it was: the file, the document registry, the journal. */
  const snapshot = () => JSON.stringify({ file: readFileSync(file, "utf8"), docs: [...p.documents!.docs.entries()], journal: p.t.store.bots.runs.journal(run.workId).length, step: p.t.runs.run(run.id).steps.find((entry) => entry.seq === 1)!.handoverEdits ?? [] });
  return { run, peer, base, file, snapshot, step1 };
}

describe("F1 — handover-text decides every refusal before anything is written", () => {
  it("an ended run, a step without a next step to hand to: refused, and the file, the registry and the journal are unchanged", async () => {
    const p = await phoneKit({ documents: true });
    const { run, peer, base, snapshot } = await handedOver(p);
    const opened = (await p.call(peer, "GET", `${base}/handover`)).value as unknown as HandoverDoc;
    expect(opened.revision).toBe(1);
    // The run ended at the PC: the phone's edit is refused and nothing changed.
    await p.t.runs.end(run.id, "pc");
    await p.settle();
    const before = snapshot();
    const ended = await p.call(peer, "POST", `${base}/handover-text`, { text: "끝난 일감의 인계 문서를 덮어씀", shown: 1 });
    expect(ended.status).toBe(409);
    expect(snapshot()).toBe(before);
  });

  it("a step not in its finished state, and the last step: refused, nothing written", async () => {
    const p = await phoneKit({ documents: true });
    const { run, peer, snapshot } = await handedOver(p);
    const step2 = p.t.runs.run(run.id).steps.find((entry) => entry.seq === 2)!;
    const before = snapshot();
    const pending = await p.call(peer, "POST", `/api/bots/runs/${run.id}/steps/${step2.id}/handover-text`, { text: "아직 시작하지 않은 단계", shown: 1 });
    expect([404, 409]).toContain(pending.status);
    expect(snapshot()).toBe(before);
  });

  it("accepted: written once, journalled as the person's edit with the place 휴대폰", async () => {
    const p = await phoneKit({ documents: true });
    const { run, peer, base, file } = await handedOver(p);
    await p.call(peer, "GET", `${base}/handover`);
    const done = await p.call(peer, "POST", `${base}/handover-text`, { text: "대조표 — 휴대폰에서 고침", shown: 1, why: "단위" });
    expect(done.status, JSON.stringify(done.value)).toBe(200);
    expect(readFileSync(file, "utf8")).toBe("대조표 — 휴대폰에서 고침");
    expect(p.t.store.bots.runs.journal(run.workId).at(-1)).toMatchObject({ title: "1단계 · 인계 문서 고침", decision: "사람이 고침(1판 → 2판) — 왜: 단위 · 휴대폰에서 정함" });
  });
});

describe("F2 — the revision shown is required and bound", () => {
  it("missing or null → 400; a stale revision → 409; the real current one → 200; 'not_a_document' only while it is not one", async () => {
    const p = await phoneKit({ documents: true });
    const { run, peer, base, file, snapshot, step1 } = await handedOver(p);
    await p.call(peer, "GET", `${base}/handover`);
    const before = snapshot();
    expect((await p.call(peer, "POST", `${base}/handover-text`, { text: "본 판 없이" })).status).toBe(400);
    expect((await p.call(peer, "POST", `${base}/handover-text`, { text: "본 판 null", shown: null })).status).toBe(400);
    expect((await p.call(peer, "POST", `${base}/handover-text`, { text: "아직 문서가 아니었다고", shown: "not_a_document" })).status).toBe(409);
    expect(snapshot()).toBe(before);
    // The PC moves the hand-over to revision 2 meanwhile; the phone still shows revision 1.
    await p.t.runs.editHandoverWith(run.id, step1.id, { data: Buffer.from("대조표 — PC에서 고친 2판"), shown: 1 }, "pc");
    const moved = snapshot();
    const stale = await p.call(peer, "POST", `${base}/handover-text`, { text: "휴대폰의 낡은 편집", shown: 1 });
    expect(stale.status).toBe(409);
    expect(stale.value.message).toBe(CARD_CHANGED);
    expect(snapshot()).toBe(moved);
    expect(readFileSync(file, "utf8")).toBe("대조표 — PC에서 고친 2판");
    const fresh = await p.call(peer, "POST", `${base}/handover-text`, { text: "휴대폰이 2판을 보고 고침", shown: 2 });
    expect(fresh.status, JSON.stringify(fresh.value)).toBe(200);
    expect(readFileSync(file, "utf8")).toBe("휴대폰이 2판을 보고 고침");
  });

  it("a hand-over that is no document yet (no registry): only 'not_a_document' is taken, a number is stale", async () => {
    const p = await phoneKit();
    const { peer, base, file } = await handedOver(p);
    expect((await p.call(peer, "POST", `${base}/handover-text`, { text: "번호로", shown: 1 })).status).toBe(409);
    const done = await p.call(peer, "POST", `${base}/handover-text`, { text: "문서가 아닌 인계를 고침", shown: "not_a_document" });
    expect(done.status, JSON.stringify(done.value)).toBe(200);
    expect(readFileSync(file, "utf8")).toBe("문서가 아닌 인계를 고침");
  });
});

// A stand-in manager with two projects; every record resolves.
const A = "work-a", B = "work-b";
const manager = { view: { works: new Map([[A, { id: A }], [B, { id: B }]]), sessions: new Map() }, snapshot: () => ({ works: [], folders: [], hostId: "h" }) } as unknown as SessionManager;
const bots: PhoneBots = { runWork: () => A, proposalWork: (id) => (id === "new-project" ? null : A), cardWork: (id) => (id.startsWith("case:") || id.startsWith("memory:") || id === "plan:new-project" ? null : A) };
const grantOf = (workIds: string[]): DeviceGrant => ({ deviceId: "d", hostId: "h", name: "휴대폰", platform: null, permissions: ["read", "send", "approve", "cancel"], workIds, createdAt: 0, approvedAt: 0, activatedAt: 0, expiresAt: null, revokedAt: null, credentialVersion: 1, lastRotatedAt: null });
const admit = (grant: DeviceGrant, method: string, path: string, body: Record<string, unknown> = {}) => {
  try { const route = scopedRoute(manager, method, path, body, { grant, headers: {}, media: {} as never, bots }); route.grantCheck?.(grant); return { ok: true as const, route }; }
  catch (error) { return { ok: false as const, message: (error as Error).message }; }
};

describe("F3 — an expert's role note only from a device holding every project", () => {
  it("one project → refused with the line; every project → admitted; the expert's view says which", () => {
    const one = admit(grantOf([A]), "PUT", "/api/experts/e1/role", { text: "x", expectedRevision: 1 });
    expect(one).toMatchObject({ ok: false, message: NOT_EVERY_PROJECT.role });
    expect(admit(grantOf([A, B]), "PUT", "/api/experts/e1/role", { text: "x", expectedRevision: 1 }).ok).toBe(true);
    const view = (grant: DeviceGrant) => { const found = admit(grant, "GET", "/api/experts/e1"); return found.ok ? (found.route.filter!({ expert: {} }, grant) as { deviceEdits?: boolean }).deviceEdits : "refused"; };
    expect(view(grantOf([A]))).toBe(false);
    expect(view(grantOf([A, B]))).toBe(true);
  });
});

describe("F4 — what belongs to no project: seen and decided only by a device holding every project, then every choice", () => {
  it("cards, decisions and the plan of a new project", () => {
    for (const cardId of ["case:k1", "memory:e1", "plan:new-project"]) {
      const path = `/api/bots/cards/${encodeURIComponent(cardId)}/decide`;
      expect(admit(grantOf([A]), "POST", path, { choiceId: "propose", revision: "r" }), cardId).toMatchObject({ ok: false, message: NOT_EVERY_PROJECT.card });
      expect(admit(grantOf([A, B]), "POST", path, { choiceId: "propose", revision: "r" }).ok, cardId).toBe(true);
    }
    expect(admit(grantOf([A]), "GET", "/api/bots/proposals/new-project").ok).toBe(false);
    expect(admit(grantOf([A, B]), "GET", "/api/bots/proposals/new-project").ok).toBe(true);
    const list = { cards: [{ id: "case:k1", subject: { workId: null } }, { id: "hold:s", subject: { workId: A } }], passages: [], decided: [{ cardId: "case:k1" }, { cardId: "hold:s" }] };
    expect(phoneCards(list, grantOf([A]), bots, false)).toMatchObject({ cards: [{ id: "hold:s" }], decided: [{ cardId: "hold:s" }] });
    expect((phoneCards(list, grantOf([A, B]), bots, true) as typeof list).cards).toHaveLength(2);
  });

  it("through the device path: a one-project phone neither sees nor decides a case; a phone holding every project does, 프로젝트로 included", async () => {
    const p = await phoneKit({ providers: true });
    (p.stand!.grants.list()[0] as { workId: string }).workId = p.t.manager.createWork({ title: "허락 범위의 프로젝트" }).id;
    await SETUPS.hold(p.k);
    await p.settle();
    const caseCard = (await p.cards.list()).cards.find((card) => card.kind === "case")!;
    const run = p.t.runs.runs()[0]!;
    const one = await p.enroll([run.workId]);
    const shown = (await p.call(one.peer, "GET", "/api/bots/cards")).value as unknown as { cards: { id: string }[] };
    expect(shown.cards.some((card) => card.id === caseCard.id)).toBe(false);
    const refused = await p.call(one.peer, "POST", `/api/bots/cards/${encodeURIComponent(caseCard.id)}/decide`, { choiceId: "propose", revision: caseCard.revision });
    expect(refused.status).toBe(403);
    expect(p.calls).toEqual([]);
    const every = await p.enroll([...p.t.manager.view.works.keys()]);
    const all = (await p.call(every.peer, "GET", "/api/bots/cards")).value as unknown as { cards: { id: string }[] };
    expect(all.cards.some((card) => card.id === caseCard.id)).toBe(true);
    const decided = await p.call(every.peer, "POST", `/api/bots/cards/${encodeURIComponent(caseCard.id)}/decide`, { choiceId: "propose", revision: caseCard.revision });
    expect(decided.status, JSON.stringify(decided.value)).toBe(200);
    expect(p.calls).toEqual(["case-propose:k1"]);
  });
});

describe("F6 — the PC-side second check runs before the bots routes and checks the device's projects", () => {
  it("another project's run, a route off the list, an unknown device: refused on the PC side; its own run: answered", async () => {
    const p = await phoneKit();
    const own = await startedRun(p.t);
    const other = await startedRun(p.t);
    await p.settle();
    const { grant } = await p.enroll([own.run.workId]);
    const pc = (path: string, deviceId: string, method = "GET") => fetch(`${p.origin}${path}`, { method, headers: { authorization: `Bearer ${p.token}`, "x-workbench-device": deviceId, ...(method === "POST" ? { "content-type": "application/json" } : {}) }, ...(method === "POST" ? { body: "{}" } : {}) }).then((response) => response.status);
    expect(await pc(`/api/bots/runs/${own.run.id}`, grant.deviceId)).toBe(200);
    expect(await pc(`/api/bots/runs/${other.run.id}`, grant.deviceId)).toBe(403);
    expect(await pc(`/api/bots/runs?workId=${other.run.workId}`, grant.deviceId)).toBe(403);
    expect(await pc(`/api/bots/runs/${own.run.id}/ledger`, grant.deviceId)).toBe(403);
    expect(await pc(`/api/bots/runs/${own.run.id}/end`, grant.deviceId, "POST")).toBe(403);
    expect(await pc(`/api/bots/runs/${own.run.id}`, "no-such-device")).toBe(403);
    expect(p.t.runs.run(own.run.id).state).not.toBe("done");
  });
});

describe("F8 — 「화면에서 열기」 is off unless the person turns it on", () => {
  it("the setting is off by default; off → no address in any card message; on → the link", async () => {
    const k = await mobileKit();
    expect(screenLinkOn(k.t.store)).toBe(false);
    const sentWith = async (on: boolean) => {
      const kit = await mobileKit({ screenUrl: screenLinkWhen(() => on, () => "https://desk.tail1a2b.ts.net") });
      await kit.pair(kit.telegram);
      await SETUPS.hold(kit);
      await kit.settle();
      return kit.telegram.sent.map((entry) => entry.out.text).join("\n");
    };
    const off = await sentWith(false);
    expect(off).toContain("허락 범위 밖");
    expect(off).not.toContain("화면에서 열기");
    expect(off).not.toContain("tail1a2b");
    expect(await sentWith(true)).toContain("화면에서 열기: https://desk.tail1a2b.ts.net/#card=");
    k.t.store.setMeta(SCREEN_LINK, "on");
    expect(screenLinkOn(k.t.store)).toBe(true);
  });
});
