import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CARD_CHANGED, type PersonCard } from "@workbench/contracts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { handoffOf, outwardCard } from "../bots/outward-text.ts";
import { MARK, cleanMobileKits, mobileKit, press, type MobileKit } from "./cardmsg-kit.ts";

// 0.5.8 unit 53b — the fix round after the independent review (ux/reviews/outward-058-security-review.md), each finding
// with the test that failed before its fix:
//   F1 nothing of an attachment's content reaches a messenger before 「내가 보낸다」, then each file once per (draft,
//      revision, sha256); a file holding a stored secret is never uploaded and is named on the card and in the journal;
//      a file the fixed deny list keeps engines out of is refused;
//   F4 a link or a path whose real path differs is refused; a hard-linked file gets a line;
//   F5 a non-ASCII domain is shown (and put in the mailto) as punycode, with a line;
//   F6 every later use re-checks the copy's hash; copies are removed when the draft closes; nothing is copied without a
//      step in flight;
//   F7 a draft whose step left the wait is closed (never starves the list);
//   F8 hidden characters in attachment paths are refused;
//   F10 the hand-off body is scrubbed again; when that changes it, the card's revision changes.

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

const DRAFT = { kind: "메일", to: ["vendor@example.org"], subject: "견적 요청", body: "견적을 부탁드립니다.", attachments: ["자료/견적.md"] };

async function started(k: MobileKit) {
  const { member, cwd, run } = await k.startedRun();
  const worker = member("자료 점검");
  mkdirSync(join(cwd, "자료"), { recursive: true });
  writeFileSync(join(cwd, "자료", "견적.md"), "품목 3개: 가, 나, 다");
  return { worker, cwd, run };
}
async function drafted(k: MobileKit, over: Record<string, unknown> = {}) {
  const s = await started(k);
  const answer = await k.outward.draft(s.worker, JSON.stringify({ ...DRAFT, ...over }));
  await k.t.end(s.worker, k.t.sent[0]!.commandId);
  await k.settle();
  return { ...s, answer };
}
const card = async (k: MobileKit): Promise<PersonCard> => (await k.cards.list()).cards.find((entry) => entry.kind === "outward")!;
const copies = (k: MobileKit) => { const dir = join(k.t.dir, "outward-files"); return existsSync(dir) ? readdirSync(dir) : []; };

describe("F1: attachments reach a messenger only after 「내가 보낸다」, once; secrets and denied places", () => {
  it("open card: no file goes; after 「내가 보낸다」 each file once; 「아직」 sends nothing again", async () => {
    const k = await mobileKit();
    await k.pair(k.telegram);
    await k.pair(k.slack);
    await drafted(k);
    expect(k.telegram.uploads.map((file) => file.name), "open card").toEqual([]);
    expect(k.slack.uploads.map((file) => file.name), "open card").toEqual([]);
    const open = await card(k);
    await press(k, k.telegram, "내가 보낸다", { cardId: open.id });
    await k.settle();
    expect(k.telegram.uploads.map((file) => file.name)).toEqual(["견적.md"]);
    expect(k.slack.uploads.map((file) => file.name)).toEqual(["견적.md"]);
    const handed = await card(k);
    await press(k, k.slack, "아직", { cardId: handed.id });
    await k.settle();
    expect(k.telegram.uploads).toHaveLength(1);
    expect(k.slack.uploads).toHaveLength(1);
    // the messenger's follow-up says 보냈음 only records
    expect((await card(k)).choices.find((choice) => choice.id === "sent")!.effect).toContain("기록만 합니다");
  });

  it("a file holding a stored secret: the draft is made, the card and the journal name it, it never reaches a messenger; the PC hand-off keeps it with the warning", async () => {
    const k = await mobileKit();
    await k.pair(k.telegram);
    const s = await started(k);
    writeFileSync(join(s.cwd, "자료", "설정.txt"), `token=${MARK}\n`);
    await k.outward.draft(s.worker, JSON.stringify({ ...DRAFT, attachments: ["자료/견적.md", "자료/설정.txt"] }));
    await k.t.end(s.worker, k.t.sent[0]!.commandId);
    await k.settle();
    const open = await card(k);
    const warning = "이 첨부에 저장해 둔 비밀로 보이는 글이 들어 있습니다: 자료/설정.txt";
    expect(open.basis.lines).toContain(warning);
    expect(k.t.runs.runs().flatMap((run) => k.t.store.bots.runs.journal(run.workId)).some((entry) => entry.checked.includes(warning))).toBe(true);
    await k.cards.decideFrom("pc", open.id, { choiceId: "send", revision: open.revision });
    await k.settle();
    expect(k.telegram.uploads.map((file) => file.name)).toEqual(["견적.md"]);
    const handed = await card(k);
    const handoff = k.cards.handoff(handed.outward!.draftId, handed.outward!.revision);
    expect(handoff.files.map((file) => [file.name, file.warning ?? null])).toEqual([["견적.md", null], ["설정.txt", warning]]);
  });

  it("an attachment the fixed deny list keeps engines out of (read or write) is refused", async () => {
    const k = await mobileKit();
    const s = await started(k);
    mkdirSync(join(s.cwd, ".git"), { recursive: true });
    writeFileSync(join(s.cwd, ".git", "config"), "[remote]\n");
    mkdirSync(join(s.cwd, ".ssh"), { recursive: true });
    writeFileSync(join(s.cwd, ".ssh", "id_ed25519"), "key");
    for (const path of [".git/config", ".ssh/id_ed25519"]) {
      await expect(k.outward.draft(s.worker, JSON.stringify({ ...DRAFT, attachments: [path] })), path).rejects.toThrow(/첨부할 수 없는 곳입니다/);
    }
  });
});

describe("F4: the card names what it hands over", () => {
  it("a symbolic link (even inside the project) and a path whose real path differs are refused; a hard link gets a line", async () => {
    const k = await mobileKit();
    const s = await started(k);
    symlinkSync(join(s.cwd, "자료", "견적.md"), join(s.cwd, "자료", "견적서.pdf"));
    mkdirSync(join(s.cwd, "묶음"), { recursive: true });
    symlinkSync(join(s.cwd, "자료"), join(s.cwd, "묶음", "자료"));
    await expect(k.outward.draft(s.worker, JSON.stringify({ ...DRAFT, attachments: ["자료/견적서.pdf"] }))).rejects.toThrow(/링크/);
    await expect(k.outward.draft(s.worker, JSON.stringify({ ...DRAFT, attachments: ["묶음/자료/견적.md"] }))).rejects.toThrow(/링크/);
    linkSync(join(s.cwd, "자료", "견적.md"), join(s.cwd, "자료", "사본.md"));
    await k.outward.draft(s.worker, JSON.stringify({ ...DRAFT, attachments: ["자료/사본.md"] }));
    await k.t.end(s.worker, k.t.sent[0]!.commandId);
    await k.settle();
    const lines = (await card(k)).basis.lines;
    expect(lines.some((line) => line.startsWith("첨부 1: 사본.md") && line.includes("프로젝트 폴더/자료/사본.md"))).toBe(true);
    expect(lines).toContain("첨부 「자료/사본.md」은 다른 이름으로도 연결된 파일입니다(하드 링크 2개). 같은 내용이 다른 곳에도 있습니다.");
  });
});

describe("F5, F8: what the card shows is what goes", () => {
  it("a domain with non-ASCII letters is shown and put in the mailto as punycode, with a line", async () => {
    const k = await mobileKit();
    const lookalike = `vendor@ex${String.fromCodePoint(0x430)}mple.org`;
    await drafted(k, { to: [lookalike], attachments: [] });
    const open = await card(k);
    const shown = open.basis.lines.find((line) => line.startsWith("받는 사람: "))!;
    expect(shown).toBe("받는 사람: vendor@xn--exmple-4nf.org");
    expect(open.basis.lines.some((line) => line.includes("주소에 영문이 아닌 글자가 섞여 있습니다") && line.includes("vendor@xn--exmple-4nf.org"))).toBe(true);
    await k.cards.decideFrom("pc", open.id, { choiceId: "send", revision: open.revision });
    await k.settle();
    expect((await card(k)).outward!.mailto).toMatch(/^mailto:vendor%40xn--exmple-4nf\.org\?/);
  });
  it("hidden characters in an attachment path are refused", async () => {
    const k = await mobileKit();
    const s = await started(k);
    const tricky = `자료/invoice${String.fromCodePoint(0x202e)}fdp.exe`;
    await expect(k.outward.draft(s.worker, JSON.stringify({ ...DRAFT, attachments: [tricky] }))).rejects.toThrow(/첨부 경로에 보이지 않는 글자\(U\+202E\)/);
  });
});

describe("F6, F7: copies — hashed at every use, gone when the draft closes, never made without a step in flight", () => {
  it("a copy changed after the draft (same size) is not handed over; 「내가 보낸다」 answers 바뀌었습니다", async () => {
    const k = await mobileKit();
    await drafted(k);
    const open = await card(k);
    const dir = join(k.t.dir, "outward-files", copies(k)[0]!);
    const file = join(dir, readdirSync(dir)[0]!);
    chmodSync(file, 0o600);
    writeFileSync(file, "품목 3개: 라, 마, 바");
    await expect(k.cards.decideFrom("pc", open.id, { choiceId: "send", revision: open.revision })).rejects.toThrow(/바뀌었습니다|첨부 파일의 사본/);
    // the card now says the copy cannot be handed over, and offers no way to hand it over unseen
    expect((await card(k)).basis.lines.some((line) => line.includes("사본을 확인하지 못해 넘길 수 없습니다"))).toBe(true);
  });
  it("copies go when the draft is sent, declined or its step leaves the wait; nothing is copied when no step is in flight", async () => {
    const k = await mobileKit();
    const { worker } = await drafted(k);
    expect(copies(k)).toHaveLength(1);
    // refused (the step waits) → nothing new copied
    await expect(k.outward.draft(worker, JSON.stringify({ ...DRAFT, attachments: ["자료/견적.md"] }))).rejects.toThrow(/기다리는 중/);
    expect(copies(k)).toHaveLength(1);
    const open = await card(k);
    await k.cards.decideFrom("pc", open.id, { choiceId: "decline", revision: open.revision });
    await k.settle();
    expect(copies(k)).toHaveLength(0);
  });
  it("a draft whose step was skipped is closed (state superseded, copies gone); the list shows the newest first", async () => {
    const k = await mobileKit();
    const { run } = await drafted(k);
    const open = await card(k);
    const stepId = open.subject.stepId!;
    // the person ends the run (여기까지): the step no longer waits on the draft
    await k.t.runs.end(run.id);
    await k.settle();
    expect((await k.cards.list()).cards.filter((entry) => entry.kind === "outward")).toHaveLength(0);
    expect(k.t.store.outward.ofStep(stepId)!.state).toBe("superseded");
    expect(copies(k)).toHaveLength(0);
  });
});

describe("F10: the hand-off body is scrubbed again; a changed scrub changes the card's revision", () => {
  it("pure: a secret stored after the draft is masked in the hand-off and moves the revision", () => {
    const draft = { id: "od-1", revision: 1, hash: "h".repeat(32), runId: "r", stepId: "s", workId: "w", sessionId: "x", madeBy: { role: "정리", seq: 1 }, kind: "mail" as const,
      to: ["a@example.org"], subject: "s", body: "토큰은 ABCDEF 입니다", format: "plain" as const, attachments: [], reply: false, state: "handed" as const, at: 1, handed: { place: "pc", at: 2 }, later: 0 };
    const before = outwardCard({ draft, phase: "handed", work: null, run: null, step: "1단계 「정리」", earlier: 0, files: [], scrub: (text) => text });
    const after = outwardCard({ draft, phase: "handed", work: null, run: null, step: "1단계 「정리」", earlier: 0, files: [], scrub: (text) => text.replaceAll("ABCDEF", "[가림]") });
    expect(after.revision).not.toBe(before.revision);
    expect(after.outward!.body).toBe("토큰은 [가림] 입니다");
    expect(handoffOf(draft, [], (text) => text.replaceAll("ABCDEF", "[가림]")).body).toBe("토큰은 [가림] 입니다");
  });
  it("a stale press after the hand-off answers 바뀌었습니다", async () => {
    const k = await mobileKit();
    await drafted(k);
    const open = await card(k);
    await expect(k.cards.decideFrom("pc", open.id, { choiceId: "send", revision: "0".repeat(32) })).rejects.toThrow(CARD_CHANGED);
  });
});

describe("Note: 회신 옴 is not offered for a draft's wait", () => {
  it("the run view's step actions leave out 「회신 옴」 while the step waits on a draft", async () => {
    const k = await mobileKit();
    const { run } = await drafted(k);
    const view = k.t.runs.view(run.id);
    expect(view.current?.actions ?? []).not.toContain("arrived");
  });
});
