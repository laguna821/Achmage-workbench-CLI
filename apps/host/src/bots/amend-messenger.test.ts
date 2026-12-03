import { afterEach, describe, expect, it } from "vitest";
import { cleanMobileKits, mobileKit, press } from "../channels/cardmsg-kit.ts";
import { joinExtensions } from "../channels/extensions.ts";
import { AmendMessenger, amendWords } from "./amend-messenger.ts";
import { changeLater, draftOf } from "./amend-kit.ts";
import { cleanProvisionRigs } from "./provision-kit.ts";

// 0.5.8 unit 55a (rule 16, item 5): 「남은 계획 고치기: …」 typed in a messenger starts the amend re-entry with that line
// (the same as the PC's key); the new revision arrives as the amended plan's card with the grant's lines; approving it
// there applies it, and the journal says where.

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

async function setup(level: "all" | "read_stop" = "all") {
  const k = await mobileKit({ levels: { telegram: level } });
  const messenger = new AmendMessenger({ amend: k.amend.amend, bots: k.t.store.bots, store: k.t.store.channels.mobile, runs: () => k.t.runs.runs(), level: (kind) => k.levels[kind], sessions: () => k.t.manager.view.sessions });
  k.core.use(joinExtensions(messenger, k.mobile));
  await k.pair(k.telegram);
  return k;
}

describe("남은 계획 고치기 from a messenger", () => {
  it("reads the words exactly (no model)", () => {
    expect(amendWords("남은 계획 고치기: 3단계는 빼 주세요")).toBe("3단계는 빼 주세요");
    expect(amendWords("남은 계획 고치기：요약은 한 쪽")).toBe("요약은 한 쪽");
    expect(amendWords("남은 계획 고치기")).toBe("");
    expect(amendWords("남은 계획을 고치자")).toBeNull();
    expect(amendWords("이 일에 대해: 왜?")).toBeNull();
  });

  it("the line starts the creator for the one live run, with that line as material; the plan card comes back to the chat and approving it there applies it", async () => {
    const k = await setup();
    const { run } = await k.startedRun();
    await k.settle();
    await k.telegram.deliver(k.telegram.message("남은 계획 고치기: 검토 단계에서 빠진 항목도 보게 해 주세요", { userId: "555" }));
    await k.settle();
    const proposal = k.t.store.bots.list(run.workId).find((record) => record.entrance === "amend")!;
    expect(proposal.reentry?.runId).toBe(run.id);
    expect(k.amend.creatorSent.at(-1)!.engineText).toContain("(텔레그램에서 사람이 쓴 말) 검토 단계에서 빠진 항목도 보게 해 주세요");
    expect(k.telegram.sent.some((entry) => entry.out.text.includes("크리에이터를 다시 불렀습니다"))).toBe(true);
    const first = k.amend.creatorSent.at(-1)!;
    const binding = k.t.store.channels.bindings().find((entry) => entry.kind === "telegram")!;
    expect(first.origin).toEqual({ channel: "telegram", bindingId: binding.id });
    expect(k.t.store.channels.mobile.creatorPlace(binding.id, first.sessionId, first.requestId)).toMatchObject({ chatId: binding.chatId });
    // Nothing changed yet.
    expect(k.t.runs.run(run.id).revisionHash).toBe(run.revisionHash);
    // The creator's revision → the amended plan's card in the chat → approved there.
    const base = k.t.store.bots.revisions(run.proposalId!).find((entry) => entry.hash === run.revisionHash)!;
    k.t.store.bots.append(proposal.id, changeLater(draftOf(base)), [], { kind: "relay", fromSessionId: proposal.creatorSessionId! }, k.clock.now, () => undefined);
    k.t.bus.publish({ type: "bots.changed", proposalId: proposal.id, workId: run.workId });
    await k.settle();
    const card = (await k.cards.list()).cards.find((entry) => entry.kind === "amend_approval" && entry.subject.proposalId === proposal.id)!;
    expect(card).toBeTruthy();
    await press(k, k.telegram, card.choices.find((choice) => choice.id === "approve")!.label, { cardId: card.id });
    await k.settle();
    expect(k.t.runs.run(run.id).proposalId).toBe(proposal.id);
    expect(k.t.store.bots.runs.runJournal(run.id).some((entry) => entry.decision === "새 판을 승인함(사람) · 텔레그램에서 정함")).toBe(true);
  });

  it("disambiguates two questions on one Telegram card and accepts a reply to the chosen prompt", async () => {
    const k = await setup();
    const { run } = await k.startedRun();
    await k.telegram.deliver(k.telegram.message("남은 계획 고치기: 자료 기준 변경"));
    await k.settle();
    const record = k.t.store.bots.list(run.workId).find((item) => item.entrance === "amend")!;
    const changes = changeLater(draftOf(k.t.store.bots.current(run.proposalId!)!.revision));
    changes.openQuestions = [{ id: "source", text: "어느 기준을 쓸까요?", recommended: "새 판" }, { id: "other", text: "다른 기준은?" }];
    k.t.store.bots.append(record.id, changes, [], { kind: "person" }, k.clock.now, () => undefined);
    k.t.bus.publish({ type: "bots.changed", proposalId: record.id, workId: run.workId });
    await k.settle();
    const card = (await k.cards.list()).cards.find((item) => item.subject.proposalId === record.id)!;
    const binding = k.t.store.channels.bindings().find((entry) => entry.kind === "telegram")!;
    const shown = k.t.store.channels.mobile.cardRow(binding.id, card.id, card.revision)!;
    await press(k, k.telegram, "질문 1에 답하기", { cardId: card.id });
    const firstPrompt = k.telegram.sent.findLast(entry => entry.out.text.includes("10분 안에"))!.messageId;
    await press(k, k.telegram, "질문 2에 답하기", { cardId: card.id });
    await k.telegram.deliver({ ...k.telegram.message("어느 질문인지 모를 답"), replyTo: shown.messageId, ...(shown.thread ? { thread: shown.thread } : {}) });
    await k.settle();
    expect(k.telegram.sent.at(-1)?.out.text).toContain("답할 항목의 번호");
    expect(k.t.store.bots.current(record.id)!.revision.openQuestions.every(q => !q.answer)).toBe(true);
    await k.telegram.deliver({ ...k.telegram.message("직접 확인한 판"), replyTo: firstPrompt, ...(shown.thread ? { thread: shown.thread } : {}) });
    await k.settle();
    expect(k.t.store.bots.current(record.id)!.revision.openQuestions[0]).toMatchObject({ answer: "직접 확인한 판", answerPlace: "telegram" });
  });

  it("「읽기와 세우기만」: refused with one line, nothing started", async () => {
    const k = await setup("read_stop");
    const { run } = await k.startedRun();
    await k.settle();
    await k.telegram.deliver(k.telegram.message("남은 계획 고치기: 3단계는 빼 주세요", { userId: "555" }));
    await k.settle();
    expect(k.t.store.bots.list(run.workId).some((record) => record.entrance === "amend")).toBe(false);
    expect(k.telegram.sent.some((entry) => entry.out.text.includes("「읽기와 세우기만」"))).toBe(true);
  });

  it("without a line: how to say it; with no live run: says so", async () => {
    const k = await setup();
    await k.telegram.deliver(k.telegram.message("남은 계획 고치기: 3단계는 빼 주세요", { userId: "555" }));
    await k.settle();
    expect(k.telegram.sent.some((entry) => entry.out.text.includes("돌고 있는 일감이 없습니다"))).toBe(true);
    await k.startedRun();
    await k.settle();
    await k.telegram.deliver(k.telegram.message("남은 계획 고치기", { userId: "555" }));
    await k.settle();
    expect(k.telegram.sent.some((entry) => entry.out.text.includes("한 줄로 보내 주세요"))).toBe(true);
  });
});
