import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { InFile } from "./types.ts";
import { cleanProvisionRigs } from "../bots/provision-kit.ts";
import { cleanMobileKits, mobileKit, type MobileKit } from "./cardmsg-kit.ts";
import { handWords } from "./cardmsg-hands.ts";
import type { FakeAdapter } from "./fake-adapter.ts";

// 0.5.8 unit 53a (M4, HC-25): the person's hands from Telegram and Slack (both stand-ins, the real channel core and the
// real run records): the hand-over notice in the run's place (silent, with the document as a file); 「이렇게 고쳐서 넘겨」 +
// the whole corrected file → a new revision; the same words with free text only → B4 for the step that made it (said);
// 「내가」 + text or a file → that step's result; 「다시: …」 → B4; the command level; the journal names the place.

afterEach(async () => { await cleanMobileKits(); await cleanProvisionRigs(); });

const ROLES = [
  { name: "자료 점검", provider: "claude", duty: "대조", reads: "회신", skills: [], leaves: "대조표", when: "처음", humanDecides: "없음", linksTo: "초안에게" },
  { name: "초안", provider: "codex", duty: "초안", reads: "대조표", skills: [], leaves: "초안", when: "다음", humanDecides: "없음", linksTo: "사람에게" },
];
const TWO_WORK = { roles: ROLES, steps: [
  { seq: 1, role: "자료 점검", kind: "work", instruction: "회신과 요청표를 대조합니다", handsOver: ["대조표"] },
  { seq: 2, role: "초안", kind: "work", instruction: "대조표로 요청서 초안을 씁니다", handsOver: ["요청서 초안"] },
] };

/** Step 1's member hands in its hand-over: step 2 starts; the notice goes to the run's place. */
async function handedOver(k: MobileKit) {
  const started = await k.startedRun(TWO_WORK);
  const first = started.member("자료 점검");
  mkdirSync(join(started.cwd, "인계"), { recursive: true });
  writeFileSync(join(started.cwd, "인계/1-자료 점검.md"), "대조표 — 팀원이 쓴 판");
  await k.t.runs.done(first, { summary: "대조했습니다", outputs: [], handover: "인계/1-자료 점검.md" });
  await k.t.end(first, k.t.sent[0]!.commandId);
  await k.settle();
  return started;
}
const bindingOf = (k: MobileKit, adapter: FakeAdapter) => k.t.store.channels.bindings().find((entry) => entry.kind === adapter.kind && !entry.revokedAt)!;
const decisions = (k: MobileKit, workId: string) => k.t.store.bots.runs.journal(workId).filter((entry) => entry.decision).map((entry) => entry.decision!);
const step = (k: MobileKit, runId: string, seq: number) => k.t.runs.run(runId).steps.find((entry) => entry.seq === seq)!;
const file = (adapter: FakeAdapter, name: string, text: string): InFile => { const ref = `f-${name}-${text.length}`; adapter.files.set(ref, Buffer.from(text)); return { fileRef: ref, name, mime: "text/markdown", size: Buffer.byteLength(text), kind: "file" }; };

describe("M4 words", () => {
  it("are read from the start of a line, exactly", () => {
    expect(handWords("내가")).toEqual({ kind: "take", rest: "" });
    expect(handWords("내가: 대조표\n- 1항")).toEqual({ kind: "take", rest: "대조표\n- 1항" });
    expect(handWords("내가 할게요")).toEqual({ kind: "take", rest: "할게요" });
    expect(handWords("내가봤는데")).toBeNull();
    expect(handWords("이렇게 고쳐서 넘겨: 2항 단위를 kg으로")).toEqual({ kind: "correct", rest: "2항 단위를 kg으로" });
    expect(handWords("다시: 표 대신 목록으로")).toEqual({ kind: "again", rest: "표 대신 목록으로" });
    expect(handWords("다시 해 볼까")).toBeNull();
  });
});

describe("M4: hand-overs from Telegram", () => {
  it("the notice: silent, in the run's topic, the document as a file; 「이렇게 고쳐서 넘겨」 + the whole file → a new revision bound to the notice; the next step that started gets the choice", async () => {
    const k = await mobileKit({ hands: true });
    await k.pair(k.telegram);
    const { run, cwd, member } = await handedOver(k);
    const binding = bindingOf(k, k.telegram);
    const notice = k.t.store.channels.hands.latest(binding.id, run.id)!;
    const sent = k.telegram.sent.find((entry) => entry.messageId === notice.messageId)!;
    expect(sent.out.text.split("\n")[0]).toBe("인계 문서 · 1단계 「자료 점검」 → 2단계 「초안」");
    expect(sent.out.silent).toBe(true);
    expect(sent.out.thread).toBe(k.telegram.topics[0]!.thread);
    expect(k.telegram.uploads.some((upload) => upload.name === "1-자료 점검.md" && upload.bytes.toString() === "대조표 — 팀원이 쓴 판")).toBe(true);
    expect(step(k, run.id, 2).state).toBe("running");
    const before = k.t.sent.filter((entry) => entry.sessionId === member("초안")).length;
    await k.telegram.deliver({ ...k.telegram.message("이렇게 고쳐서 넘겨", { files: [file(k.telegram, "1-자료 점검.md", "대조표 — 휴대폰에서 고친 판")] }), thread: notice.thread!, replyTo: notice.messageId });
    await k.settle();
    expect(readFileSync(join(cwd, "인계/1-자료 점검.md"), "utf8")).toBe("대조표 — 휴대폰에서 고친 판");
    expect(decisions(k, run.workId).at(-1)).toMatch(/^사람이 고침\(→ \d+판\) · 텔레그램에서 정함$/);
    expect(step(k, run.id, 2).handoverStale).toMatchObject({ fromSeq: 1 });
    expect(k.t.sent.filter((entry) => entry.sessionId === member("초안")).length).toBe(before);
    expect(k.telegram.texts().some((text) => text.includes("앞 판으로 이미 시작했습니다"))).toBe(true);
    // The corrected revision is a new hand-over: a new notice (no flood: exactly one more).
    const notices = k.telegram.sent.filter((entry) => entry.out.text.includes("인계 문서 · 1단계"));
    expect(notices).toHaveLength(2);
    expect(notices[1]!.out.text.split("\n")[0]).toContain("(사람이 고친 판)");
  });

  it("「이렇게 고쳐서 넘겨: …」 with free text only: no revision by rule — B4 for the step that made it, and the reply says so", async () => {
    const k = await mobileKit({ hands: true });
    await k.pair(k.telegram);
    const { run, cwd, member } = await handedOver(k);
    const notice = k.t.store.channels.hands.latest(bindingOf(k, k.telegram).id, run.id)!;
    await k.telegram.deliver({ ...k.telegram.message("이렇게 고쳐서 넘겨: 2항 단위를 kg으로 바꿔 주세요"), thread: notice.thread!, replyTo: notice.messageId });
    await k.settle();
    expect(readFileSync(join(cwd, "인계/1-자료 점검.md"), "utf8")).toBe("대조표 — 팀원이 쓴 판");
    expect(k.telegram.texts().some((text) => text.includes("파일이 없어 인계 문서의 새 판은 만들지 않았습니다"))).toBe(true);
    expect(step(k, run.id, 1)).toMatchObject({ state: "running", attempt: 2, personNote: { text: "2항 단위를 kg으로 바꿔 주세요", place: "telegram" } });
    expect(step(k, run.id, 2)).toMatchObject({ state: "pending" });
    expect(k.t.sent.filter((entry) => entry.sessionId === member("자료 점검")).at(-1)!.text).toContain("사람의 지시(이번 시도에 사람이 붙인 말): 2항 단위를 kg으로 바꿔 주세요");
    expect(decisions(k, run.workId).at(-1)).toBe("이 단계 다시(사람): 2항 단위를 kg으로 바꿔 주세요 · 텔레그램에서 정함");
  });

  it("submits a corrected document as an immutable input of the following step", async () => {
    const k = await mobileKit({ hands: true });
    const binding = await k.pair(k.telegram);
    const { run, cwd, member } = await handedOver(k);
    const notice = k.t.store.channels.hands.latest(binding.id, run.id)!;
    const body = "수신자가 확인한 새 기준표";
    await k.telegram.deliver({ ...k.telegram.message("이렇게 고쳐서 넘겨", { files: [file(k.telegram, "기준표.docx", body)] }), thread: notice.thread!, replyTo: notice.messageId });
    await k.settle();
    const producer = step(k, run.id, 1);
    const corrected = producer.outputs.find((output) => output.path?.endsWith("기준표.docx"))!;
    expect(readFileSync(join(cwd, corrected.path!), "utf8")).toBe(body);
    expect(readFileSync(join(cwd, "인계/1-자료 점검.md"), "utf8")).toContain(corrected.sha256);
    const next = step(k, run.id, 2);
    expect(next.handoverStale).toMatchObject({ fromStepId: producer.id });
    await k.t.runs.handoverChoice(run.id, next.id, { choice: "again" }, "telegram");
    expect(k.t.sent.filter((entry) => entry.sessionId === member("초안")).at(-1)!.text).toContain("인계/1-자료 점검.md");
  });

  it("「내가」 + a Markdown file in the run's topic: the step now is the person's, the file its hand-over; the run goes on with it", async () => {
    const k = await mobileKit({ hands: true });
    await k.pair(k.telegram);
    const { run, cwd } = await handedOver(k);
    const topic = k.telegram.topics[0]!;
    await k.telegram.deliver({ ...k.telegram.message("내가", { files: [file(k.telegram, "초안.md", "요청서 초안 — 사람이 휴대폰에서 씀")] }), thread: topic.thread });
    await k.settle();
    expect(step(k, run.id, 2)).toMatchObject({ state: "verified", by: "person" });
    expect(readFileSync(join(cwd, "인계/2-초안.md"), "utf8")).toBe("요청서 초안 — 사람이 휴대폰에서 씀");
    expect(decisions(k, run.workId).filter((entry) => entry.endsWith("텔레그램에서 정함"))).toEqual(expect.arrayContaining(["사람이 이 단계를 직접 함 · 텔레그램에서 정함", expect.stringMatching(/^사람이 직접 한 결과를 넣음.* · 텔레그램에서 정함$/)]));
    expect(k.telegram.texts().some((text) => text.includes("2단계 「초안」를 사람이 직접 한 결과로 넣었습니다"))).toBe(true);
  });

  it("「다시: <한 문장>」 in the topic: the step now again with that sentence", async () => {
    const k = await mobileKit({ hands: true });
    await k.pair(k.telegram);
    const { run, member } = await k.startedRun(TWO_WORK);
    await k.settle();
    const topic = k.telegram.topics[0] ?? null;
    expect(topic, "a run's first card or notice made its topic").toBeNull();
    // No card yet: the place is made by the run's first hand-over or card; here the line is a reply-less word in the DM:
    await k.telegram.deliver(k.telegram.message("다시: 표 대신 목록으로"));
    await k.settle();
    expect(step(k, run.id, 1).attempt).toBe(1);
    // In a place of the run (made by a held request's card), the same words act.
    await k.t.runs.ask(member("자료 점검"), { question: "어느 회신을 쓸까요?", choices: [] });
    await k.settle();
    const made = k.telegram.topics[0]!;
    await k.telegram.deliver({ ...k.telegram.message("다시: 최신 회신 한 건만 쓰세요"), thread: made.thread });
    await k.settle();
    expect(step(k, run.id, 1)).toMatchObject({ state: "running", attempt: 2, personNote: { text: "최신 회신 한 건만 쓰세요" } });
    expect(k.telegram.texts().some((text) => text.includes("그 말을 붙여 1단계 「자료 점검」를 다시 합니다"))).toBe(true);
  });

  it("the command level: at 「읽기와 세우기만」 the hands are refused with the line, nothing changes", async () => {
    const k = await mobileKit({ hands: true, levels: { telegram: "read_stop" } });
    await k.pair(k.telegram);
    const { run } = await handedOver(k);
    const topic = k.telegram.topics[0]!;
    await k.telegram.deliver({ ...k.telegram.message("내가 요청서 초안입니다"), thread: topic.thread });
    await k.settle();
    expect(step(k, run.id, 2).state).toBe("running");
    expect(k.telegram.texts().some((text) => text.includes("PC에서 정해 주세요"))).toBe(true);
  });
});

describe("M4 from Slack (HC-25: the person's result sent in the run's thread carries the run on)", () => {
  it("「내가」 + text in the run's thread → the step's result, the journal says Slack; the corrected whole file in the thread → a new revision of the run's latest hand-over", async () => {
    const k = await mobileKit({ hands: true });
    await k.pair(k.slack);
    const { run, cwd } = await handedOver(k);
    const binding = bindingOf(k, k.slack);
    const thread = k.t.store.channels.mobile.placeRow(binding.id, `run:${run.id}`)!.ref!;
    const notice = k.t.store.channels.hands.latest(binding.id, run.id)!;
    expect(notice.thread).toBe(thread);
    // A corrected file in the thread (Slack cannot reply to one message in a thread): the run's latest hand-over.
    await k.slack.deliver({ ...k.slack.message("이렇게 고쳐서 넘겨", { userId: "U0HONG", files: [file(k.slack, "1-자료 점검.md", "대조표 — Slack에서 고침")] }), thread });
    await k.settle();
    expect(readFileSync(join(cwd, "인계/1-자료 점검.md"), "utf8")).toBe("대조표 — Slack에서 고침");
    expect(decisions(k, run.workId).at(-1)).toMatch(/ · Slack에서 정함$/);
    await k.slack.deliver({ ...k.slack.message("내가\n요청서 초안 — 사람이 씀", { userId: "U0HONG" }), thread });
    await k.settle();
    expect(step(k, run.id, 2)).toMatchObject({ state: "verified", by: "person", summary: "요청서 초안 — 사람이 씀" });
    expect(readFileSync(join(cwd, "인계/2-초안.md"), "utf8")).toBe("요청서 초안 — 사람이 씀\n");
    expect(decisions(k, run.workId).some((entry) => entry === "사람이 이 단계를 직접 함 · Slack에서 정함")).toBe(true);
  });
});
