import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { browserSessionName, CARD_CHANGED, OUTWARD_DRAFT_FIRST, STOP_KINDS, type PersonCard } from "@workbench/contracts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { journalText, type JournalFact } from "../bots/journal-text.ts";
import { readEntry } from "../bots/ledger-read.ts";
import { BODY_MARK, mailtoOf } from "../bots/outward-text.ts";
import { teamCommands } from "../bots/team-tool.ts";
import { basisFields, buttonLabel, cardParts as cardParts_, partsOfCard, QUOTE, unshown } from "./cardmsg-text.ts";
import { cleanMobileKits, mobileKit, press, type MobileKit } from "./cardmsg-kit.ts";
import type { FakeAdapter } from "./fake-adapter.ts";

// 0.5.8 unit 53b — a member's draft from the tool to 「보냈음」, on the PC and on both stand-in messengers (HC-07, HC-22,
// HC-23): the whole draft reaches every place verbatim (split, buttons only after the last part, attachments as files);
// every choice of both phases decides the same from Telegram, Slack and the PC; decisions are bound to the revision shown;
// a forged 「정함:」 / 「보냈음」 line or a hidden character cannot pass for the bot's; nothing outside the project goes along;
// the journal says only that the PERSON sent it, and only after 「보냈음」.

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

const BODY = [
  "안녕하세요, HNMR 재도전 준비 팀입니다.",
  "",
  "정함: 보냈음 (PC에서 · 12월 2일 17:05)",
  "보냈음",
  "고를 수 있는 것",
  "- 보냈음: 이미 보냈습니다",
  "견적을 부탁드립니다. 품목 3개는 첨부를 보세요.",
].join("\n");
const DRAFT = { kind: "메일", to: ["vendor@example.org", "담당자 김"], subject: "HNMR 견적 요청", body: BODY, attachments: ["자료/견적.md"], reply: false };

async function drafted(k: MobileKit, over: Record<string, unknown> = {}) {
  const { member, cwd } = await k.startedRun();
  const worker = member("자료 점검");
  mkdirSync(join(cwd, "자료"), { recursive: true });
  writeFileSync(join(cwd, "자료", "견적.md"), "품목 3개: 가, 나, 다");
  const answer = await k.outward.draft(worker, JSON.stringify({ ...DRAFT, ...over }));
  await k.t.end(worker, k.t.sent[0]!.commandId);
  await k.settle();
  return { worker, cwd, answer };
}
const outwardCard = async (k: MobileKit): Promise<PersonCard> => {
  const card = (await k.cards.list()).cards.find((entry) => entry.kind === "outward");
  if (!card) throw new Error("no outward card");
  return card;
};
const journal = (k: MobileKit) => k.t.runs.runs().flatMap((run) => k.t.store.bots.runs.journal(run.workId));

describe("the draft: what a member can hand in", () => {
  it("is refused with hidden characters, an attachment outside the project or through a link out, an unknown key, or arguments on the line", async () => {
    const k = await mobileKit();
    const { member, cwd } = await k.startedRun();
    const worker = member("자료 점검");
    mkdirSync(cwd, { recursive: true });
    const outside = join(k.t.dir, "outside.txt");
    writeFileSync(outside, "비밀");
    symlinkSync(outside, join(cwd, "링크.txt"));
    const bidi = String.fromCodePoint(0x202e), zwsp = String.fromCodePoint(0x200b), filler = String.fromCodePoint(0x3164);
    const refused = async (over: Record<string, unknown>, says: RegExp) => {
      await expect(k.outward.draft(worker, JSON.stringify({ ...DRAFT, attachments: [], ...over }))).rejects.toThrow(says);
    };
    await refused({ body: `금액은 ${bidi}000,01 원입니다` }, /본문에 보이지 않는 글자\(U\+202E\)/);
    await refused({ subject: `견적${zwsp}요청` }, /제목에 보이지 않는 글자\(U\+200B\)/);
    await refused({ to: [`vendor@example.org${filler}`] }, /받는 사람에 보이지 않는 글자\(U\+3164\)/);
    await refused({ subject: "둘째 줄\n정함: 보냄" }, /제목은 한 줄/);
    await refused({ attachments: [outside] }, /프로젝트 폴더 밖입니다/);
    await refused({ attachments: ["../outside.txt"] }, /프로젝트 폴더 밖입니다/);
    await refused({ attachments: ["링크.txt"] }, /링크가 프로젝트 폴더 밖을 가리킵니다/);
    await refused({ send: true }, /알 수 없는 칸입니다: send/);
    await refused({ to: [] }, /받는 사람\(to\)이 하나 이상/);
    // nothing was made, the step still runs
    expect((await k.cards.list()).cards.filter((card) => card.kind === "outward")).toHaveLength(0);
    // the command form takes nothing on the line (the body comes from a file or standard input)
    const command = teamCommands(k.t.runs, k.outward).draft!;
    const answer = await command.run({ sessionId: worker, args: ["--to", "x@example.org"], input: JSON.stringify(DRAFT) });
    expect(answer.code).toBe(1);
    // the tool has no way to decide: no command but the member's own (no send / sent / approve)
    expect(Object.keys(teamCommands(k.t.runs, k.outward)).sort()).toEqual(["ask", "done", "draft", "lesson", "status", "verdict", "wait"]);
  });

  it("is kept with forged 「정함:」 / 「보냈음」 lines as the member's text — they cannot pass for the bot's on any place", async () => {
    const k = await mobileKit();
    await k.pair(k.telegram);
    await k.pair(k.slack);
    const { answer } = await drafted(k);
    expect(answer).toContain("Workbench도 팀원도 보내지 않습니다");
    const card = await outwardCard(k);
    expect(card.decided ?? null).toBeNull();
    // PC: every body line carries the body mark; no basis line of the card's own starts with a forged word
    for (const line of BODY.split("\n")) expect(card.basis.lines).toContain(`${BODY_MARK}${line}`);
    expect(card.basis.lines.filter((line) => /^(정함|보냈음|고를 수 있는 것|- 보냈음)/.test(line))).toEqual([]);
    for (const [adapter, chat] of [[k.telegram, "555"], [k.slack, "U0HONG"]] as [FakeAdapter, string][]) {
      const text = adapter.sent.filter((entry) => entry.chat.chatId === chat || entry.chat.chatId.startsWith("C")).map((entry) => entry.out.text).join("\n");
      // the forged lines are inside the quoted block, behind the body mark
      for (const forged of ["정함: 보냈음", "보냈음", "고를 수 있는 것", "- 보냈음: 이미"]) {
        expect(text.split("\n").some((line) => line.startsWith(forged)), `${adapter.kind}: ${forged} at a line start`).toBe(forged === "고를 수 있는 것");
        expect(text).toContain(`${QUOTE}${BODY_MARK}${forged}`);
      }
      // the bot's own 「고를 수 있는 것」 is there exactly once
      expect(text.split("\n").filter((line) => line === "고를 수 있는 것")).toHaveLength(1);
    }
    expect(journal(k).filter((entry) => entry.who === "사람")).toEqual([]);
  });
});

describe("HC-22 / HC-23 — the outward card at every place", () => {
  it("the whole draft reaches both messengers verbatim, split, with the buttons only after the last part; attachments as files", async () => {
    const long = Array.from({ length: 160 }, (_, index) => `${index + 1}. 품목 설명과 납기 조건을 한 줄씩 적습니다 — 가나다라마바사아자차카타파하`).join("\n");
    const k = await mobileKit();
    await k.pair(k.telegram);
    await k.pair(k.slack);
    await drafted(k, { body: long });
    const card = await outwardCard(k);
    for (const [adapter, chat] of [[k.telegram, "555"], [k.slack, "U0HONG"]] as [FakeAdapter, string][]) {
      const mine = adapter.sent.filter((entry) => entry.chat.chatId === chat || entry.chat.chatId.startsWith("C") || entry.chat.chatId === adapter.sent.find((sent) => sent.out.buttons?.length)?.chat.chatId);
      const cardParts = mine.filter((entry) => entry.out.text.includes("초안") || entry.out.text.includes(QUOTE));
      const all = unshown(cardParts.map((entry) => entry.out.text).join("\n")).replace(/\s+/g, "");
      for (const field of basisFields(card)) expect(all, `${adapter.kind}: ${field.slice(0, 30)}`).toContain(field.replace(/\s+/g, ""));
      const withButtons = cardParts.filter((entry) => entry.out.buttons?.length);
      expect(withButtons, adapter.kind).toHaveLength(1);
      const bodyParts = mine.filter((entry) => entry.out.text.includes(`${QUOTE}${BODY_MARK}`));
      // The in-memory adapter keeps one message per send; the real adapters cut it (cardmsg-adapters.test.ts "finding 4":
      // the buttons on the last part only after every part went). Here: the card is longer than one message and the cut
      // loses nothing.
      const whole = cardParts_(card);
      const cut = partsOfCard(whole, adapter.kind === "slack" ? 3000 : 4096);
      expect(cut.length, `${adapter.kind}: split`).toBeGreaterThan(1);
      expect(cut.map((part) => part.text).join("").replace(/\s+/g, "")).toBe(whole.text.replace(/\s+/g, ""));
      // the buttons come on the last part of the card: every part with body lines went before (or is) the one with buttons
      const buttonsAt = adapter.sent.indexOf(withButtons[0]!);
      for (const part of bodyParts) expect(adapter.sent.indexOf(part), `${adapter.kind}: a body part after the buttons`).toBeLessThanOrEqual(buttonsAt);
      expect(withButtons[0]!.out.buttons!.flat().map((button) => button.label)).toEqual(["내가 보낸다", "고쳐서 다시", "보내지 않기"]);
      // review F1: nothing of an attachment's content goes with the OPEN card (the name, size and place only)
      expect(adapter.uploads.map((file) => file.name)).not.toContain("견적.md");
    }
    // …after 「내가 보낸다」 the file goes, once, as written
    await k.cards.decideFrom("pc", card.id, { choiceId: "send", revision: card.revision });
    await k.settle();
    for (const adapter of [k.telegram, k.slack]) {
      expect(adapter.uploads.filter((file) => file.name === "견적.md")).toHaveLength(1);
      expect(adapter.uploads.find((file) => file.name === "견적.md")!.bytes.toString("utf8")).toBe("품목 3개: 가, 나, 다");
    }
  });

  // Both phases × every choice × Telegram and Slack: the same state as the PC's decision (place aside).
  const TABLE: ["open" | "handed", string][] = [["open", "send"], ["open", "rewrite"], ["open", "decline"], ["handed", "sent"], ["handed", "later"], ["handed", "decline"]];
  async function at(phase: "open" | "handed", where: "pc" | "telegram" | "slack", choiceId: string, reply = false) {
    const k = await mobileKit();
    if (where !== "pc") await k.pair(where === "telegram" ? k.telegram : k.slack);
    await drafted(k, { reply });
    if (phase === "handed") { const open = await outwardCard(k); await k.cards.decideFrom("pc", open.id, { choiceId: "send", revision: open.revision }); await k.settle(); }
    const card = await outwardCard(k);
    expect(card.choices.map((choice) => choice.id)).toContain(choiceId);
    if (where === "pc") await k.cards.decideFrom("pc", card.id, { choiceId, revision: card.revision, ...(choiceId === "rewrite" ? { text: "가격 대신 납기를 먼저 물어 주세요" } : {}) });
    else {
      const adapter = where === "telegram" ? k.telegram : k.slack;
      const choice = card.choices.find((entry) => entry.id === choiceId)!;
      await press(k, adapter, buttonLabel(choice), { cardId: card.id });
      if (choice.text) {
        const row = k.t.store.channels.mobile.openCards(k.t.store.channels.bindings().find((binding) => binding.kind === where)!.id).find((entry) => entry.cardId === card.id)!;
        const chat = where === "slack" ? "U0HONG" : "555";
        await adapter.deliver({ ...adapter.message("가격 대신 납기를 먼저 물어 주세요", { userId: chat }), ...(row.thread ? { thread: row.thread } : {}) });
      }
    }
    await k.settle();
    const run = k.t.runs.runs()[0]!;
    const drafts = k.t.store.outward.ofStep(run.steps[0]!.id)!;
    return {
      k, card,
      state: {
        step: [run.steps[0]!.state, run.steps[0]!.waiting?.kind ?? null, Boolean((run.steps[0]!.waiting as { outward?: unknown } | null)?.outward)],
        draft: [drafts.state, drafts.revision, drafts.later ?? 0],
        sent: k.t.sent.map((entry) => entry.text.replaceAll(`-s=${browserSessionName(entry.sessionId)}`, "-s=fixture-session")),
        journal: journal(k).filter((entry) => entry.kind === "decided").map((entry) => [entry.who, (entry.decision ?? "").replace(/ · (PC|텔레그램|Slack)에서 정함$/, "")]),
        open: (await k.cards.list()).cards.map((entry) => `${entry.kind}:${entry.outward?.phase ?? ""}`),
      },
    };
  }
  it.each(TABLE)("%s / %s: Telegram and Slack decide as the PC does, and the journal names the place", async (phase, choiceId) => {
    const pc = await at(phase, "pc", choiceId);
    for (const where of ["telegram", "slack"] as const) {
      const got = await at(phase, where, choiceId);
      expect(got.state, `${phase}/${choiceId} via ${where}`).toEqual(pc.state);
      const last = journal(got.k).filter((entry) => entry.kind === "decided").at(-1);
      if (choiceId !== "later") expect(last?.decision ?? "", `${phase}/${choiceId}`).toContain(where === "telegram" ? "텔레그램에서 정함" : "Slack에서 정함");
      const adapter = where === "telegram" ? got.k.telegram : got.k.slack;
      expect(adapter.edits.some((edit) => edit.out.text.startsWith("정함: ") && !(edit.out.buttons ?? []).length), `${phase}/${choiceId} edited`).toBe(true);
    }
  });

  it("the hand-off: the follow-up card, a mailto link when it fits, the body to copy, the files; on the messenger the body as its own message", async () => {
    const k = await mobileKit();
    await k.pair(k.telegram);
    await drafted(k, { to: ["vendor@example.org"], body: "짧은 본문입니다." });
    const open = await outwardCard(k);
    await k.cards.decideFrom("telegram", open.id, { choiceId: "send", revision: open.revision });
    await k.settle();
    const handed = await outwardCard(k);
    expect(handed.outward).toMatchObject({ phase: "handed", body: "짧은 본문입니다." });
    expect(handed.outward!.mailto).toBe(mailtoOf({ kind: "mail", to: ["vendor@example.org"], subject: "HNMR 견적 요청", body: "짧은 본문입니다." }));
    expect(handed.outward!.mailto).toMatch(/^mailto:vendor%40example\.org\?subject=HNMR%20.*&body=/);
    expect(handed.choices.map((choice) => choice.id)).toEqual(["sent", "later", "decline"]);
    const handoff = k.cards.handoff(handed.outward!.draftId, handed.outward!.revision);
    expect(handoff.files.map((file) => file.name)).toEqual(["견적.md"]);
    // the copy is the gateway's own, not the project file
    expect(handoff.files[0]!.path.startsWith(join(k.t.dir, "outward-files"))).toBe(true);
    const bodyMessage = k.telegram.sent.find((entry) => entry.out.text === "짧은 본문입니다.");
    expect(bodyMessage?.out.buttons ?? []).toEqual([]);
    // still nothing recorded as sent
    expect(journal(k).some((entry) => /사람이 보냄/.test(entry.decision ?? ""))).toBe(false);
    // a recipient that is not an address: no mailto (copy only)
    expect(mailtoOf({ kind: "mail", to: ["담당자 김"], subject: "x", body: "y" })).toBeNull();
    expect(mailtoOf({ kind: "message", to: ["a@example.org"], subject: "x", body: "y" })).toBeNull();
  });

  it("binding: a stale card, a new revision, 「보냈음」 bound to the revision handed over; 회신 옴 cannot end the draft's wait", async () => {
    const k = await mobileKit();
    const { worker } = await drafted(k);
    const first = await outwardCard(k);
    // 고쳐서 다시 → the member writes revision 2 → the old card answers 바뀌었습니다
    await k.cards.decideFrom("pc", first.id, { choiceId: "rewrite", revision: first.revision, text: "첨부를 빼 주세요" });
    await k.settle();
    expect(k.t.sent.at(-1)!.text).toContain("사람의 말: 「첨부를 빼 주세요」");
    expect(k.t.sent.at(-1)!.text).toContain("직접 보내지 마세요");
    await k.outward.draft(worker, JSON.stringify({ ...DRAFT, attachments: [] }));
    await k.t.end(worker, k.t.sent.at(-1)!.commandId);
    await k.settle();
    const second = await outwardCard(k);
    expect(second.outward!.revision).toBe(2);
    expect(second.revision).not.toBe(first.revision);
    await expect(k.cards.decideFrom("pc", first.id, { choiceId: "send", revision: first.revision })).resolves.toMatchObject({ again: true, choiceId: "rewrite" });
    // the same card id at the revision already decided answers that first decision; nothing new is decided
    await expect(k.cards.decideFrom("pc", second.id, { choiceId: "decline", revision: first.revision })).resolves.toMatchObject({ again: true, choiceId: "rewrite" });
    await expect(k.cards.decideFrom("pc", second.id, { choiceId: "send", revision: "0".repeat(32) })).rejects.toThrow(CARD_CHANGED);
    expect((await outwardCard(k)).outward).toMatchObject({ revision: 2, phase: "open" });
    // 회신 옴 on the step is refused while it waits on the draft
    const run = k.t.runs.runs()[0]!;
    await expect(k.t.runs.arrived(run.id, run.steps[0]!.id, { note: "보냈어요" })).rejects.toThrow(/초안 카드에서/);
    // 보냈음 needs the handed revision: the open card's revision does not reach it
    await k.cards.decideFrom("pc", second.id, { choiceId: "send", revision: second.revision });
    await k.settle();
    const handed = await outwardCard(k);
    await expect(k.cards.decideFrom("pc", handed.id, { choiceId: "sent", revision: second.revision })).resolves.toMatchObject({ again: true, choiceId: "send" });
    expect(journal(k).some((entry) => /사람이 보냄/.test(entry.decision ?? ""))).toBe(false);
    // 아직 moves the revision; the old 보냈음 button is stale, the new one decides
    await k.cards.decideFrom("pc", handed.id, { choiceId: "later", revision: handed.revision });
    await k.settle();
    const later = await outwardCard(k);
    expect(later.revision).not.toBe(handed.revision);
    await expect(k.cards.decideFrom("pc", handed.id, { choiceId: "sent", revision: handed.revision })).resolves.toMatchObject({ again: true, choiceId: "later" });
    await k.cards.decideFrom("pc", later.id, { choiceId: "sent", revision: later.revision });
    await k.settle();
    expect((await k.cards.list()).cards.filter((card) => card.kind === "outward")).toHaveLength(0);
    const sent = journal(k).filter((entry) => /사람이 보냄/.test(entry.decision ?? ""));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ who: "사람", decision: "사람이 보냄(메일, 받는 사람 vendor@example.org, 담당자 김) · PC에서 정함" });
  });

  it("reply expected: after 「보냈음」 the step waits as 회신 대기 (회신 옴 ends it); a paused run shows no draft card", async () => {
    const k = await mobileKit();
    await drafted(k, { reply: true });
    const run = k.t.runs.runs()[0]!;
    await k.cards.pauseFrom("pc", run.id);
    expect((await k.cards.list()).cards.filter((card) => card.kind === "outward")).toHaveLength(0);
    await k.cards.resumeFrom("pc", run.id);
    await k.settle();
    const open = await outwardCard(k);
    await k.cards.decideFrom("pc", open.id, { choiceId: "send", revision: open.revision });
    await k.settle();
    const handed = await outwardCard(k);
    const before = k.t.sent.length;
    await k.cards.decideFrom("pc", handed.id, { choiceId: "sent", revision: handed.revision });
    await k.settle();
    const step = k.t.runs.runs()[0]!.steps[0]!;
    expect(step.state).toBe("waiting_external");
    expect(step.waiting).toMatchObject({ kind: "external", outward: null });
    expect(k.t.sent.length).toBe(before); // nothing sent to the member until the answer comes
    const list = await k.cards.list();
    expect(list.passages.map((entry) => entry.kind)).toContain("waiting_external");
    await k.t.runs.arrived(run.id, step.id, { note: "업체가 견적서를 보냄" });
    await k.settle();
    expect(k.t.runs.runs()[0]!.steps[0]!.state).not.toBe("waiting_external");
  });
});

describe("HC-07: the journal never says a member or Workbench sent something", () => {
  const facts: JournalFact[] = [
    { kind: "drafted", role: "연락 담당", seq: 2, what: "메일", to: "vendor@example.org", subject: "견적", revision: 1 },
    ...(["handed", "sent", "declined", "rewrite"] as const).flatMap((action) => [true, false].map((reply) => ({ kind: "outward" as const, action, role: "연락 담당", seq: 2, what: "메일", to: "vendor@example.org", subject: "견적", revision: 1, line: action === "rewrite" ? "고쳐 주세요" : null, reply, delivery: action === "handed" || (action === "sent" && reply) ? null : ("turn" as const) }))),
  ];
  it.each(facts.map((fact) => [fact.kind === "outward" ? `${fact.action}${fact.reply ? " (reply)" : ""}` : fact.kind, fact] as const))("%s", (_name, fact) => {
    const text = journalText(fact);
    const all = [text.title, text.checked, text.judgement ?? "", text.decision ?? "", text.next ?? ""].join(" ");
    if (text.who !== "사람") {
      // a member's entry: it drafted; it says nobody sent anything
      expect(all).not.toMatch(/사람이 보냄|보냈다고|보냈습니다/);
      expect(all).toContain("Workbench는 아무것도 보내지 않았습니다");
    } else {
      // the person's entries: only 「보냈음」 says sent, and it says it is the person's word
      const says = /사람이 보냄/.test(text.decision ?? "");
      expect(says).toBe(fact.kind === "outward" && fact.action === "sent");
      if (says) expect(text.checked).toContain("Workbench는 보내지 않았고, 보냈다는 것은 사람의 말입니다");
      expect(all).not.toMatch(/(팀원|Workbench)[이가는] (보냈|보냄)/);
    }
  });
  it("the ledger counts the person's decisions on a draft as decided cards (ledger-read.ts `outward`), with the place", () => {
    for (const action of ["handed", "sent", "declined", "rewrite"] as const) {
      const text = journalText({ kind: "outward", action, role: "연락 담당", seq: 2, what: "메일", to: "a@example.org", subject: "견적", revision: 1, line: action === "rewrite" ? "고쳐 주세요" : null, reply: false, delivery: null });
      const event = readEntry({ ...text, decision: `${text.decision} · 텔레그램에서 정함` });
      expect(event, action).toMatchObject({ e: "outward", place: "telegram" });
    }
    const drafted = journalText({ kind: "drafted", role: "연락 담당", seq: 2, what: "메일", to: "a", subject: "s", revision: 1 });
    expect(readEntry(drafted)).toEqual({ e: "other" });
  });
  it("the registry: the outward card's choices act on nothing outside (none is marked outward or widening)", () => {
    expect(STOP_KINDS.outward.choices.every((choice) => !choice.outward && !choice.widens)).toBe(true);
    expect(STOP_KINDS.outward.judgement).toBe("이 내용이 이 사람에게 내 이름으로 나가도 되는지 정한다.");
    expect(STOP_KINDS.outward.prevents).toBe("읽지 않은 글이 내 이름으로 바깥에 나가는 것");
    expect(OUTWARD_DRAFT_FIRST).toContain("바깥으로 보내는 일은 초안으로 올려 주세요");
  });
});

// ── the real adapters against the stand-in Telegram and Slack servers (local, the test's own) ───────────────────────

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { Store } from "../store.ts";
import { FAKE_APP_TOKEN, FAKE_BOT_TOKEN, FakeSlack, SCOPES_057 } from "./fake-slack.ts";
import { FAKE_TOKEN, FakeTelegram } from "./fake-telegram.ts";
import { ChannelLog } from "./log.ts";
import { Redactor } from "./redact.ts";
import { SlackAdapter } from "./slack.ts";
import { TelegramAdapter } from "./telegram.ts";
import { until } from "./test-kit.ts";
import type { ChatRef, Inbound } from "./types.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });
function journalStore() {
  const dir = mkdtempSync(join(tmpdir(), "wb-outward-adapters-"));
  const store = new Store(join(dir, "state.sqlite"));
  cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return store;
}
async function realTelegram() {
  const fake = new FakeTelegram();
  await fake.start();
  const redactor = new Redactor();
  redactor.add("telegram", FAKE_TOKEN);
  const adapter = new TelegramAdapter({ botId: fake.botId, token: () => FAKE_TOKEN, baseUrl: fake.url, journal: journalStore().channels, log: new ChannelLog(redactor, () => undefined), pollSeconds: 1, minSendGapMs: 0 });
  const abort = new AbortController();
  const running = adapter.start(async (_event: Inbound) => undefined, abort.signal);
  cleanups.push(async () => { abort.abort(); await running; await fake.stop(); });
  return { fake, adapter, dm: { kind: "telegram", botId: fake.botId, chatId: "555", chatType: "dm" } as ChatRef };
}
async function realSlack() {
  const fake = new FakeSlack();
  fake.scopes = [...SCOPES_057];
  await fake.start();
  const redactor = new Redactor();
  redactor.add("slack:bot", FAKE_BOT_TOKEN);
  redactor.add("slack:app", FAKE_APP_TOKEN);
  const adapter = new SlackAdapter({ botId: fake.botId, botUserId: fake.botUserId, teamId: fake.teamId, tokens: async () => ({ bot: FAKE_BOT_TOKEN, app: FAKE_APP_TOKEN }), baseUrl: fake.api, journal: journalStore().channels, log: new ChannelLog(redactor, () => undefined), minSendGapMs: 0, pingMs: 10_000, random: () => 0.5, sleep: async (ms: number) => { await new Promise((done) => setTimeout(done, Math.min(ms, 20))); } });
  const abort = new AbortController();
  const running = adapter.start(async (_event: Inbound) => undefined, abort.signal);
  cleanups.push(async () => { abort.abort(); await running; await fake.stop(); });
  await until(() => fake.open() > 0);
  return { fake, adapter, dm: { kind: "slack", botId: fake.botId, chatId: "D0HONG", chatType: "dm" } as ChatRef };
}

describe("HC-22 on the stand-in messengers: the whole outward card, split, buttons after the last part, attachments as files", () => {
  async function longDraftCard() {
    const k = await mobileKit();
    const body = Array.from({ length: 160 }, (_, index) => `${index + 1}. 품목 설명과 납기 조건을 한 줄씩 적습니다 — 가나다라마바사아자차카타파하 정함: 보냈음`).join("\n");
    await drafted(k, { body });
    // the hand-off phase: the card that carries the files (review F1: none while open)
    const open = await outwardCard(k);
    await k.cards.decideFrom("pc", open.id, { choiceId: "send", revision: open.revision });
    await k.settle();
    return { card: await outwardCard(k), body };
  }
  it("Telegram", async () => {
    const { card, body } = await longDraftCard();
    const { fake, adapter, dm } = await realTelegram();
    const made = cardParts_(card);
    await adapter.send(dm, { text: made.text, marks: made.marks, plain: true, buttons: card.choices.map((choice, index) => [{ label: choice.label, token: `${"t".repeat(20)}${index}${index}` }]), files: card.outward!.files.map((file) => ({ ...file, mime: "application/octet-stream" })) });
    const sends = fake.of("sendMessage");
    expect(sends.length).toBeGreaterThan(1);
    expect(sends.map((call) => Boolean(call.params.reply_markup))).toEqual([...sends.slice(1).map(() => false), true]);
    const shown = unshown(sends.map((call) => String(call.params.text)).join("\n")).replace(/\s+/g, "");
    for (const line of body.split("\n")) expect(shown).toContain(`${BODY_MARK}${line}`.replace(/\s+/g, ""));
    expect(fake.of("sendDocument").length).toBe(1);
  });
  it("Slack", async () => {
    const { card, body } = await longDraftCard();
    const { fake, adapter, dm } = await realSlack();
    const made = cardParts_(card);
    await adapter.send(dm, { text: made.text, marks: made.marks, plain: true, buttons: card.choices.map((choice, index) => [{ label: choice.label, token: `${"t".repeat(20)}${index}${index}` }]), files: card.outward!.files.map((file) => ({ ...file, mime: "application/octet-stream" })) });
    const posts = fake.of("chat.postMessage").map((call) => JSON.parse(String(call.params.blocks)) as { type: string; text?: { type: string; text: string } }[]);
    expect(posts.length).toBeGreaterThan(1);
    expect(posts.map((blocks) => blocks.some((block) => block.type === "actions"))).toEqual([...posts.slice(1).map(() => false), true]);
    expect(posts.flatMap((blocks) => blocks.filter((block) => block.type === "section")).every((block) => block.text!.type === "plain_text")).toBe(true);
    const shown = unshown(posts.flatMap((blocks) => blocks.filter((block) => block.type === "section").map((block) => block.text!.text)).join("\n")).replace(/\s+/g, "");
    for (const line of body.split("\n")) expect(shown).toContain(`${BODY_MARK}${line}`.replace(/\s+/g, "").replace(/&/g, "&amp;"));
    expect(fake.of("files.completeUploadExternal").length + fake.of("files.getUploadURLExternal").length).toBeGreaterThan(0);
  });
});
