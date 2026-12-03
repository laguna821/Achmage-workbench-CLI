import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpError } from "../errors.ts";
import { Store } from "../store.ts";
import { canonicalJson, provisionId, revisionHash } from "./hash.ts";
import { DRAFT_LIMITS, readDraft } from "./draft.ts";
import { PROPOSAL_CHANGED } from "./service.ts";
import { AT, botKit, cleanBotKits, draftJson } from "./test-kit.ts";

// Proposals with immutable, hashed revisions (0.5.7 B1; plan § 3.5, AC-04, AC-01's proposal half, AC-17's tool half):
// the same draft is the same revision; a change is a new one; approval is bound to the newest revision's hash; the
// same approval twice is one result; only the creator conversation of a proposal may write it.

afterEach(cleanBotKits);

const started = async (kit = botKit()) => {
  const { proposal, session } = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
  return { ...kit, proposal, creator: session };
};
const propose = (kit: Awaited<ReturnType<typeof started>>, draft: Record<string, unknown> = draftJson()) => kit.service.propose(kit.creator.id, JSON.stringify(draft));
const rejection = (run: () => unknown): HttpError => { try { run(); } catch (error) { return error as HttpError; } throw new Error("not refused"); };

describe("revision hash", () => {
  it("covers the content in a canonical form, not time, sender or readiness", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: undefined, e: null }] })).toBe('{"a":[2,{"d":3,"e":null}],"b":1}');
    const read = readDraft(draftJson(), { workId: "w-hnmr", scrub: (text) => text });
    if (!read.ok) throw new Error(read.errors.join("\n"));
    const same = { ...read.draft, roles: read.draft.roles.map((role) => ({ ...role, skills: role.skills.map((skill) => ({ ...skill, state: "ready" as const, note: "다른 점검 결과" })) })) };
    expect(revisionHash(same)).toBe(revisionHash(read.draft));
    expect(revisionHash({ ...read.draft, goal: `${read.draft.goal} 그리고 확인까지` })).not.toBe(revisionHash(read.draft));
    expect(revisionHash({ ...read.draft, targetWorkId: "w-other" })).not.toBe(revisionHash(read.draft));
    expect(provisionId("p1", "a".repeat(64))).toMatch(/^[a-f0-9]{64}$/);
    expect(provisionId("p1", "a".repeat(64))).toBe(provisionId("p1", "a".repeat(64)));
    expect(provisionId("p2", "a".repeat(64))).not.toBe(provisionId("p1", "a".repeat(64)));
  });
});

describe("revisions", () => {
  it("keeps the same draft as one revision and a changed one as a new revision", async () => {
    const kit = await started();
    const first = await propose(kit);
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("제안을 받았습니다 · 판 1");
    const again = await propose(kit);
    expect(again.stdout).toContain("같은 내용이라 판 1 그대로입니다");
    expect(kit.store.bots.revisions(kit.proposal.id)).toHaveLength(1);
    const changed = await propose(kit, draftJson({ goal: "수정 요청서를 완성하고 업체의 수정 완료까지 확인한다." }));
    expect(changed.stdout).toContain("판 2");
    const revisions = kit.store.bots.revisions(kit.proposal.id);
    expect(revisions).toHaveLength(2);
    expect(revisions[0]!.hash).not.toBe(revisions[1]!.hash);
    // The first revision is never edited.
    expect(revisions[0]!.goal).toBe("HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.");
    expect(revisions[1]!.by).toEqual({ kind: "relay", fromSessionId: kit.creator.id });
    expect(kit.events.filter((event) => event.type === "bots.changed" && event.proposalId === kit.proposal.id).length).toBeGreaterThanOrEqual(3);
  });

  it("survives a restart of the gateway (the tables are the store's)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wb-bots-restart-"));
    try {
      const file = join(dir, "state.sqlite");
      const first = new Store(file);
      first.bots.create({ id: "p-1", workId: "w-1", entrance: "team", state: "interviewing", at: 1 });
      const read = readDraft(draftJson(), { workId: "w-1", scrub: (text) => text });
      if (!read.ok) throw new Error("draft");
      const appended = first.bots.append("p-1", read.draft, [], { kind: "person" }, 2, () => undefined);
      first.close();
      const again = new Store(file);
      expect(again.bots.current("p-1")?.revision.hash).toBe(appended.revision.hash);
      expect(again.bots.get("p-1")?.revisions[0]!.title).toBe("HNMR 수정 요청서 준비 팀");
      again.close();
      // Additions only: the tables an older gateway names are untouched, the new ones are separate.
      const db = new DatabaseSync(file);
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name);
      expect(tables).toEqual(expect.arrayContaining(["project_proposals", "project_proposal_revisions", "proposals", "sessions"]));
      db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("approval bound to the hash", () => {
  it("refuses the old hash with the line, takes the newest, and answers twice with one result", async () => {
    const kit = await started();
    await propose(kit, draftJson({ openQuestions: [] }));
    const old = kit.store.bots.current(kit.proposal.id)!.revision.hash;
    await propose(kit, draftJson({ openQuestions: [], doneCriteria: ["요청표의 모든 항목에 근거가 붙어 있다"] }));
    const newest = kit.store.bots.current(kit.proposal.id)!.revision.hash;
    const refused = rejection(() => kit.service.approve(kit.proposal.id, old));
    expect(refused.status).toBe(409);
    expect(refused.message).toBe("제안이 바뀌었습니다. 다시 확인해 주세요.");
    expect(PROPOSAL_CHANGED).toBe("제안이 바뀌었습니다. 다시 확인해 주세요.");
    const approved = kit.service.approve(kit.proposal.id, newest);
    expect(approved).toMatchObject({ proposalId: kit.proposal.id, hash: newest, provisionId: provisionId(kit.proposal.id, newest), state: "approved" });
    const twice = kit.service.approve(kit.proposal.id, newest);
    expect(twice).toEqual(approved);
    // After approval: the old hash still refused, and the creator can no longer change it.
    expect(rejection(() => kit.service.approve(kit.proposal.id, old)).message).toBe(PROPOSAL_CHANGED);
    const late = await propose(kit, draftJson({ goal: "다른 목표" }));
    expect(late.code).toBe(1);
    expect(late.stderr).toContain("승인한 제안은 더 고칠 수 없습니다");
    expect(kit.store.bots.revisions(kit.proposal.id)).toHaveLength(2);
  });

  it("a revision made after the screen was drawn makes its button refuse (AC-04)", async () => {
    const kit = await started();
    await propose(kit, draftJson({ openQuestions: [] }));
    const shown = (await kit.service.view(kit.proposal.id)).proposal.revisions.at(-1)!.hash;
    // Meanwhile the creator widens the plan: commands allowed without asking.
    await propose(kit, draftJson({ openQuestions: [], grant: { commands: { allow: ["rm "] } } }));
    expect(rejection(() => kit.service.approve(kit.proposal.id, shown)).message).toBe(PROPOSAL_CHANGED);
    expect(kit.store.bots.record(kit.proposal.id)!.state).toBe("interviewing");
  });

  it("records the actual messenger for the person's answer and retains it when the creator writes again", async () => {
    const kit = await started();
    await propose(kit);
    const first = kit.store.bots.current(kit.proposal.id)!.revision.hash;
    kit.service.answer(kit.proposal.id, { questionId: "end", answer: "검증까지", hash: first }, "slack");
    await propose(kit, draftJson({ title: "고친 제목" }));
    expect(kit.store.bots.current(kit.proposal.id)!.revision.openQuestions[0]).toMatchObject({ answer: "검증까지", answeredBy: "person", answerPlace: "slack" });
  });

  it("open questions block approval unless the person says 그대로 진행; an answer makes a new revision", async () => {
    const kit = await started();
    await propose(kit);
    const first = kit.store.bots.current(kit.proposal.id)!.revision.hash;
    const blocked = rejection(() => kit.service.approve(kit.proposal.id, first));
    expect(blocked.status).toBe(409);
    expect(blocked.message).toBe('답하지 않은 질문이 1개 있습니다. 답하거나 "그대로 진행"을 골라 주세요.');
    const answered = kit.service.answer(kit.proposal.id, { questionId: "end", answer: "요청서 준비까지", hash: first });
    expect(answered.hash).not.toBe(first);
    expect(kit.store.bots.current(kit.proposal.id)!.revision.openQuestions[0]).toMatchObject({ answer: "요청서 준비까지", answeredBy: "person", answerPlace: "pc" });
    expect(kit.store.bots.current(kit.proposal.id)!.revision.by).toEqual({ kind: "person" });
    // The creator hears the answer as the person's words.
    expect(kit.sent.at(-1)).toMatchObject({ sessionId: kit.creator.id, text: "질문에 답했습니다. 「이번 목표는 요청서 준비까지인가요, 업체의 수정 완료 확인까지인가요?」 → 요청서 준비까지" });
    // The answered question's old revision is refused; the new one approved.
    expect(rejection(() => kit.service.approve(kit.proposal.id, first)).message).toBe(PROPOSAL_CHANGED);
    expect(kit.service.approve(kit.proposal.id, answered.hash).state).toBe("approved");
  });

  it("validates an entire batch before saving it, binds it to one revision and tells the creator once", async () => {
    const kit = await started();
    await propose(kit, draftJson({ openQuestions: [{ id: "a", text: "자료 범위" }, { id: "b", text: "최종 형식" }, { id: "c", text: "받을 곳" }] }));
    const current = () => kit.store.bots.current(kit.proposal.id)!;
    const { hash } = current().revision;
    const before = kit.sent.length;
    const first = { questionId: "a", answer: "공개 자료" }, second = { questionId: "b", answer: "보고서" };
    for (const invalid of [first, { questionId: "missing", answer: "잘못된 칸" }, { questionId: "b", answer: "" }]) {
      expect(() => kit.service.answer(kit.proposal.id, { answers: [first, invalid], hash })).toThrow();
      expect(current().number).toBe(1);
    }
    kit.service.answer(kit.proposal.id, { answers: [first, second], hash });
    expect(current().number).toBe(2);
    expect(current().revision.openQuestions.map((q) => q.answer ?? null)).toEqual(["공개 자료", "보고서", null]);
    expect(kit.sent).toHaveLength(before + 1);
    expect(kit.sent.at(-1)!.text).toContain("「최종 형식」 → 보고서");
    expect(rejection(() => kit.service.answer(kit.proposal.id, { answers: [first, second], hash })).message).toBe(PROPOSAL_CHANGED);
    expect(kit.sent).toHaveLength(before + 1);
  });

  it("그대로 진행 approves with a question left open", async () => {
    const kit = await started();
    await propose(kit);
    const hash = kit.store.bots.current(kit.proposal.id)!.revision.hash;
    expect(kit.service.approve(kit.proposal.id, hash, true).state).toBe("approved");
  });

  it("an answer with a stale hash is refused; a person's answer survives the creator's next draft", async () => {
    const kit = await started();
    await propose(kit);
    const first = kit.store.bots.current(kit.proposal.id)!.revision.hash;
    kit.service.answer(kit.proposal.id, { questionId: "end", answer: "요청서 준비까지" });
    expect(rejection(() => kit.service.answer(kit.proposal.id, { questionId: "end", answer: "확인까지", hash: first })).message).toBe(PROPOSAL_CHANGED);
    // The creator rewrites the plan without the answer in its draft: the person's answer stays.
    await propose(kit, draftJson({ why: "답을 받아 다시 씁니다." }));
    expect(kit.store.bots.current(kit.proposal.id)!.revision.openQuestions[0]).toMatchObject({ answer: "요청서 준비까지", answeredBy: "person" });
  });

  it("an empty plan cannot be approved; decline and snooze are kept", async () => {
    const kit = await started();
    await propose(kit, draftJson({ roles: [], steps: [], openQuestions: [] }));
    const hash = kit.store.bots.current(kit.proposal.id)!.revision.hash;
    expect(rejection(() => kit.service.approve(kit.proposal.id, hash)).message).toBe("역할과 단계가 정해지지 않아 승인할 수 없습니다.");
    const snoozed = kit.service.snooze(kit.proposal.id);
    // Against the kit's own clock (it starts at AT): compared with the real clock this passed only until 2026-12-02 05:00 UTC.
    expect(snoozed.snoozedUntil! - AT).toBeGreaterThan(86_000_000);
    expect(snoozed.state).toBe("interviewing");
    expect(kit.service.decline(kit.proposal.id).state).toBe("declined");
    expect(kit.service.decline(kit.proposal.id).state).toBe("declined");
    expect(rejection(() => kit.service.approve(kit.proposal.id, hash)).status).toBe(409);
    expect((await propose(kit)).stderr).toContain("거절됨 상태라 더 고칠 수 없습니다");
  });

  it("a malformed hash is refused before anything", async () => {
    const kit = await started();
    expect(rejection(() => kit.service.approve(kit.proposal.id, "abc")).status).toBe(400);
    expect(rejection(() => kit.service.approve("missing", "a".repeat(64))).status).toBe(404);
  });
});

describe("starting a creator", () => {
  it("entrance B: a marked conversation, the proposal, the material with the note; an older open one is superseded", async () => {
    const kit = botKit();
    const first = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr", tabs: [{ title: "M2PI 회신", url: "https://example.org/reply" }, { title: "로컬", url: "file:///etc/passwd" }] });
    expect(first.session.creator).toEqual({ proposalId: first.proposal.id });
    expect(first.session.purpose).toBe("팀 꾸리기");
    expect(first.proposal).toMatchObject({ state: "interviewing", workId: "w-hnmr", entrance: "team", creatorSessionId: first.session.id, revisions: [] });
    expect(first.sent).toBe(true);
    const request = kit.sent[0]!;
    expect(request.text).toBe("이 프로젝트에 팀 꾸리기를 시작합니다.");
    expect(request.engineText).toContain("목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.");
    expect(request.engineText).toContain("- 이번에는 요청서 준비까지만 한다");
    expect(request.engineText).toContain("- M2PI 회신 — https://example.org/reply");
    expect(request.engineText).not.toContain("/etc/passwd");
    expect(request.engineText).toContain("- 요청표.xlsx");
    expect(request.engineText).toContain("- paper-curation: 논문을 찾아 정리합니다");
    // Not activated unless the caller asks.
    expect(kit.works.get("w-hnmr")!.activeSessionId).toBeUndefined();
    const second = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr", activate: true });
    expect(kit.works.get("w-hnmr")!.activeSessionId).toBe(second.session.id);
    expect(kit.store.bots.record(first.proposal.id)!.state).toBe("superseded");
    expect((await kit.service.propose(first.session.id, JSON.stringify(draftJson()))).stderr).toContain("새 제안으로 바뀜");
  });

  it("entrance C: from a finished conversation, its requests and corrections are the first material", async () => {
    const items = [
      { kind: "user", id: "u1", text: "요청표를 회신과 맞춰 줘", at: 1 },
      { kind: "assistant", id: "a1", text: "맞췄습니다", streaming: false, at: 2 },
      { kind: "user", id: "u2", text: "이건 내가 정한 게 아니라 AI가 제안한 거야. 결정 칸에서 빼 줘", at: 3 },
    ] as never;
    const kit = botKit({ items });
    const { proposal, session } = await kit.service.startCreator({ entrance: "repeat", sessionId: "s-done", provider: "codex" });
    expect(proposal.entrance).toBe("repeat");
    expect(proposal.fromSessionId).toBe("s-done");
    expect(session.provider).toBe("codex");
    expect(session.purpose).toBe("다음에도 맡기기 · 요청표 고치기");
    const text = kit.sent[0]!.engineText;
    expect(text).toContain("## 끝난 대화 「요청표 고치기」의 요청과 사람이 고친 것");
    expect(text).toContain("- 처음 요청: 요청표를 회신과 맞춰 줘");
    expect(text).toContain("- 이어서 고치거나 덧붙인 것: 이건 내가 정한 게 아니라 AI가 제안한 거야. 결정 칸에서 빼 줘");
  });

  it("refuses what is not a project or not finished", async () => {
    const kit = botKit();
    await expect(kit.service.startCreator({ entrance: "team", workId: "nope" })).rejects.toMatchObject({ status: 404 });
    await expect(kit.service.startCreator({ entrance: "team", workId: "w-home" })).rejects.toMatchObject({ status: 409 });
    await expect(kit.service.startCreator({ entrance: "team", workId: "w-old" })).rejects.toMatchObject({ status: 409 });
    await expect(kit.service.startCreator({ entrance: "repeat", sessionId: "s-busy" })).rejects.toMatchObject({ status: 409, message: "대화가 끝난 뒤에 시작해 주세요." });
    expect(kit.store.bots.list()).toHaveLength(0);
  });

  it("a failed first send leaves the proposal and says why", async () => {
    const kit = botKit({ send: async () => { throw new Error("엔진이 설치되어 있지 않습니다."); } });
    const result = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
    expect(result).toMatchObject({ sent: false, problem: "엔진이 설치되어 있지 않습니다." });
    expect(kit.store.bots.record(result.proposal.id)!.state).toBe("interviewing");
  });
});

describe("who may write a proposal (the tool's side)", () => {
  it("refuses a conversation that is not this proposal's creator", async () => {
    const kit = await started();
    expect((await kit.service.propose("s-done", JSON.stringify(draftJson()))).stderr).toBe("workbench-bot: 팀 꾸리기 대화에서만 제안을 쓸 수 있습니다.\n");
    // A conversation that carries a creator mark of a proposal whose creator is another conversation.
    kit.sessions.set("s-forged", { ...kit.sessions.get("s-done")!, id: "s-forged", creator: { proposalId: kit.proposal.id } });
    expect((await kit.service.propose("s-forged", JSON.stringify(draftJson()))).stderr).toContain("팀 꾸리기 대화에서만");
    kit.sessions.set(kit.creator.id, { ...kit.creator, archivedAt: 5 });
    expect((await propose(kit)).stderr).toContain("보관했거나 없는 대화");
    expect(kit.store.bots.revisions(kit.proposal.id)).toHaveLength(0);
  });

  it("refuses a draft with a wrong field, naming the field", async () => {
    const kit = await started();
    const roles = (draftJson().roles as Record<string, unknown>[]).map((role, index) => (index === 0 ? { ...role, provider: "gpt" } : role));
    const answer = await propose(kit, draftJson({ roles, approved: true }));
    expect(answer.code).toBe(1);
    expect(answer.stderr).toContain("workbench-bot: 제안을 받지 못했습니다. 고칠 칸:");
    expect(answer.stderr).toContain("- approved: 알 수 없는 칸입니다.");
    expect(answer.stderr).toContain("- roles[0].provider: claude, codex, gemini 중 하나여야 합니다.");
    expect((await kit.service.propose(kit.creator.id, "{not json")).stderr).toContain("JSON으로 읽지 못했습니다");
    expect(kit.store.bots.revisions(kit.proposal.id)).toHaveLength(0);
  });

  it("refuses over-long fields and too many open questions", async () => {
    const kit = await started();
    const long = await propose(kit, draftJson({ title: "가".repeat(DRAFT_LIMITS.title + 1) }));
    expect(long.stderr).toContain(`- title: ${DRAFT_LIMITS.title}자까지입니다(지금 ${DRAFT_LIMITS.title + 1}자).`);
    const many = await propose(kit, draftJson({ openQuestions: ["a", "b", "c", "d"].map((id) => ({ id, text: `질문 ${id}` })) }));
    expect(many.stderr).toContain("답을 기다리는 질문은 한 번에 3개까지입니다(지금 4개)");
    const huge = await kit.service.propose(kit.creator.id, JSON.stringify(draftJson({ why: "x".repeat(DRAFT_LIMITS.requestBytes) })));
    expect(huge.stderr).toContain("제안이 너무 큽니다");
    expect(kit.store.bots.revisions(kit.proposal.id)).toHaveLength(0);
  });

  it("an engine cannot mark an answer as the person's", async () => {
    const kit = await started();
    await propose(kit, draftJson({ openQuestions: [{ id: "end", text: "끝은 어디까지인가요?", answer: "요청서까지", answeredBy: "person" }] }));
    expect(kit.store.bots.revisions(kit.proposal.id)).toHaveLength(0);
    await propose(kit, draftJson({ openQuestions: [{ id: "end", text: "끝은 어디까지인가요?", answer: "요청서까지" }] }));
    expect(kit.store.bots.current(kit.proposal.id)!.revision.openQuestions[0]).toMatchObject({ answer: "요청서까지", answeredBy: "creator" });
  });

  it("status says the state, the revision and the open questions", async () => {
    const kit = await started();
    expect(kit.service.status(kit.creator.id).stdout).toContain("아직 쓴 계획이 없습니다");
    await propose(kit);
    const status = kit.service.status(kit.creator.id).stdout;
    expect(status).toContain("제안 상태: 묻고 쓰는 중");
    expect(status).toContain("지금 판: 1 · 제목 「HNMR 수정 요청서 준비 팀」");
    expect(status).toContain("답을 기다리는 질문: 1개 (end)");
    expect(kit.service.status("s-done").code).toBe(1);
  });
});

describe("the screen's list and view", () => {
  it("summaries and the view carry the plan of the newest revision", async () => {
    const kit = await started();
    await propose(kit);
    const [summary] = kit.service.summaries("w-hnmr");
    expect(summary).toMatchObject({ id: kit.proposal.id, state: "interviewing", title: "HNMR 수정 요청서 준비 팀", revisions: 1, openQuestions: 1, entrance: "team" });
    const view = await kit.service.view(kit.proposal.id);
    expect(view.plan).toContain("## 작전지도");
    expect(view.plan).toContain("판 1");
    expect(view.plan).toContain("문서 「요청표」 3판");
    expect(view.readiness.every((item) => item.ok)).toBe(true);
    expect(kit.service.summaries("w-other")).toHaveLength(0);
  });
});
