import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REVIVE_LIMITS, type Expert, type Talk, type TalkTopic, type WorkflowRun } from "@workbench/contracts";
import { VaultMirror } from "../vault.ts";
import { attachAsk, type AskWire } from "./ask-wire.ts";
import { LAPSE_MS } from "./talk-rules.ts";
import { frontMatter, matchNote, noteFields, oldEnough, quoteLines, termsOf, whySentence, wordsOf } from "./revive-rules.ts";
import { ReviveService } from "./revive-service.ts";
import { readVault } from "./revive-vault.ts";
import { pairOn } from "./offer-kit.ts";
import { AskStore } from "./ask-store.ts";
import { cleanTalkKits, expertWithDesk, settleTalk, talkKit, userItems, type TalkKit } from "./talk-kit.ts";
import { DatabaseSync } from "node:sqlite";

// 0.5.8 54b (plan D6, HC-08): old notes of a FIXTURE vault (never a person's) as topics BY RULE. The match rule exactly;
// nothing written under the vault (the tree hashed before and after: names, bytes, times); what the vault guard hides is
// never read; a note once per reason, 「이 노트는 꺼내지 않기」 for good; through the talk unit's invitation rules — the
// frequency, one open invitation, lapse (nothing left), the attention number (never above it). The kit's clock only.

const DAY = 86_400_000;
const mirrors: VaultMirror[] = [];
const wires: AskWire[] = [];
afterEach(async () => { for (const wire of wires.splice(0)) wire.close(); for (const mirror of mirrors.splice(0)) mirror.close(); await cleanTalkKits(); });

/** Every name, byte and time under a folder (links as their target text, never followed). */
function treeHash(root: string): string {
  const hash = createHash("sha256");
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), at = rel ? `${rel}/${name}` : name, stat = lstatSync(path);
      hash.update(`${at}\0${stat.mode}\0${stat.size}\0${stat.mtimeMs}\0`);
      if (stat.isSymbolicLink()) hash.update(readlinkSync(path));
      else if (stat.isDirectory()) walk(path, at);
      else hash.update(readFileSync(path));
    }
  };
  walk(root, "");
  return hash.digest("hex");
}

/** A fixture vault: old notes that meet 「수율」, one hidden by the guard, one in a dot folder, one too new, a link out. */
function fixtureVault(root: string, now: number) {
  const old = now - 400 * DAY;
  const note = (path: string, text: string, at = old) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text); utimesSync(join(root, path), at / 1000, at / 1000); };
  mkdirSync(join(root, ".obsidian", "plugins", "notebook-navigator"), { recursive: true });
  writeFileSync(join(root, ".obsidian", "plugins", "notebook-navigator", "data.json"), JSON.stringify({ hiddenFolders: ["Private"], hiddenFileNames: ["*비공개*"] }));
  mkdirSync(join(root, "01. Inbox"), { recursive: true });
  note("20. Information/수율 계산 메모.md", "---\ncreated: 2024-05-12\ntags: [NMR, 실험]\naliases:\n  - yield memo\n---\n# 수율 계산\n\n첫 시도의 수율은 42%였다.\n시료를 더 말렸어야 했다.\n\n## 다음에\n- 용매를 바꿔 본다\n");
  note("20. Information/용매 비교.md", "---\ncreated: 2024-02-01\ntags: [용매]\n---\n# 재결정\n\n[[분광 메모]] 참고. 아세톤이 낫다.\n");
  note("Private/수율 비밀.md", "---\ncreated: 2023-01-01\n---\n수율 비밀 메모\n");
  note("20. Information/수율 비공개 일기.md", "---\ncreated: 2023-01-01\n---\n숨긴 이름의 노트\n");
  note(".trash/수율 버린 것.md", "수율\n");
  note("20. Information/수율 최근.md", "---\ncreated: 2026-11-30\n---\n방금 쓴 수율 메모\n", now - DAY);
  writeFileSync(join(root, "..", "outside-수율.md"), "볼트 밖\n");
  symlinkSync(join(root, "..", "outside-수율.md"), join(root, "20. Information", "수율 링크.md"));
}

describe("the match rule (by rule, explainable)", () => {
  it("words: letters and digits, one particle off, ≥ 2 Hangul or ≥ 3 Latin, no stop words", () => {
    expect(wordsOf("HNMR 재도전에서 수율을 높이고 yield를 본다 a 12 그리고")).toEqual(["hnmr", "재도전", "수율", "높이고", "yield", "본다"]);
  });

  it("a note's parts: title, aliases, tags (front matter and #tags), links, headings; the date from the front matter, else the file's time", () => {
    const fields = noteFields("수율 계산 메모", "---\ncreated: 2024-05-12\ntags: [NMR, 실험]\naliases:\n  - yield memo\n---\n# 수율 계산\n본문 #분석/정량 [[분광 메모|분광]]\n", 0);
    expect(fields).toMatchObject({ title: ["수율 계산 메모"], alias: ["yield memo"], tag: ["NMR", "실험", "분석 정량"], link: ["분광 메모"], heading: ["수율 계산"], date: "2024-05-12" });
    expect(noteFields("x", "본문", Date.UTC(2024, 0, 2)).date).toBe("2024-01-02");
    expect(frontMatter("no front matter").fields).toEqual({});
  });

  it("a candidate: a word now equals a word of the title or an alias — or two different words meet tags / links / headings; one alone does not", () => {
    const terms = termsOf([{ kind: "run", phrase: "지난 일감 「HNMR 재도전」", text: "HNMR 재도전 수율 용매 분광" }]);
    const title = matchNote(noteFields("수율 계산 메모", "", 0), terms);
    expect(title?.hits[0]).toMatchObject({ word: "수율", field: "title" });
    expect(title?.score).toBe(3);
    expect(matchNote(noteFields("x", "# 용매\n", 0), terms)).toBeNull();
    expect(matchNote(noteFields("x", "# 용매\n[[분광 메모]]\n", 0), terms)?.hits.map((hit) => [hit.word, hit.field])).toEqual([["분광", "link"], ["용매", "heading"]]);
    expect(matchNote(noteFields("x", "본문에만 수율이 있다\n", 0), terms)).toBeNull(); // never the body
  });

  it("the why sentence names the word as the note writes it", () => {
    const terms = termsOf([{ kind: "thread", phrase: "줄거리 「NMR 측정」", text: "NMR 측정" }]);
    const hit = matchNote(noteFields("NMR 측정 일지", "", 0), terms)!.hits[0]!;
    expect(whySentence(hit, "2024-03-02")).toBe("줄거리 「NMR 측정」의 'NMR'이 2024-03의 이 노트 제목과 같습니다.");
  });

  it("old enough: written at least REVIVE_LIMITS.oldDays days ago; the why sentence; the quoted lines verbatim (headings out, at most a few)", () => {
    const now = Date.UTC(2026, 11, 3);
    expect(oldEnough("2026-11-03", now)).toBe(true);
    expect(oldEnough("2026-11-04", now)).toBe(false);
    expect(REVIVE_LIMITS.oldDays).toBe(30);
    const terms = termsOf([{ kind: "run", phrase: "지난 일감 「HNMR 재도전」", text: "수율" }]);
    const hit = matchNote(noteFields("수율 계산 메모", "", 0), terms)!.hits[0]!;
    expect(whySentence(hit, "2024-05-12")).toBe("지난 일감 「HNMR 재도전」의 '수율'이 2024-05의 이 노트 제목과 같습니다.");
    const fields = noteFields("n", `# 제목\n\n첫 수율 줄\n둘째 줄\n셋째 수율 줄\n${"긴 ".repeat(200)}수율\n다섯째 수율\n여섯째 수율\n`, 0);
    const lines = quoteLines(fields, "수율");
    expect(lines).toHaveLength(REVIVE_LIMITS.quoteLines);
    expect(lines[0]).toBe("첫 수율 줄");
    expect(lines[2]!.length).toBe(REVIVE_LIMITS.quoteChars);
    expect(lines[2]!.endsWith("…")).toBe(true);
  });
});

/** The service over a fixture vault with a stand-in talk unit (the real one is in the next block). */
function standIn(root: string, now: { now: number }, runs: WorkflowRun[]) {
  const mirror = new VaultMirror(() => undefined, { debounceMs: 10 });
  mirror.attach(root);
  mirrors.push(mirror);
  const store = new AskStore(new DatabaseSync(":memory:"));
  const topics: TalkTopic[] = [];
  const expert = { id: "e1", name: "화학 전문가", state: "active" } as Expert;
  const service = new ReviveService({
    store, vault: { root: () => mirror.root, hidden: (path, folder) => mirror.isHidden(path) || (folder && mirror.isHidden(`${path}/_.md`)) },
    experts: { list: () => [expert], get: () => expert },
    talk: {
      settings: () => ({ expertId: "e1", frequency: "weekly", lastLookAt: null }), topics: () => topics, talks: () => [] as Talk[], mine: () => [], threads: () => [],
      offerByRule: (_id, input) => { const topic = { id: `t${topics.length + 1}`, expertId: "e1", kind: "old_note", title: input.title, body: input.body, evidence: input.evidence, note: input.note, state: "invited", origin: input.origin, lapseAt: now.now + LAPSE_MS } as TalkTopic; topics.push(topic); return topic; },
      setAside: (id) => { const topic = topics.find((entry) => entry.id === id)!; topic.state = "set_aside"; return topic; },
      topic: (id) => topics.find((entry) => entry.id === id) ?? null,
    },
    runs: () => runs, proposal: () => null, now: () => now.now,
  });
  return { service, store, topics, mirror };
}

const runOf = (over: Partial<WorkflowRun>): WorkflowRun => ({ id: "r1", workId: "w1", teamId: "t1", proposalId: null, title: "HNMR 재도전", goal: "요청서의 수율 표를 고친다", doneCriteria: [], state: "done", steps: [], createdAt: 0, updatedAt: 0, endedAt: null, ...over });

describe("되살리기 over a fixture vault (read only)", () => {
  it("finds the old note whose title meets the run's word; reads nothing the guard hides, no dot folder, no link out, nothing too new; writes nothing under the vault", async () => {
    const dir = (await talkKit()).dir;
    const root = join(dir, "fixture-vault");
    const clock = { now: Date.UTC(2026, 11, 3, 3, 0, 0) };
    fixtureVault(root, clock.now);
    const before = treeHash(root);
    const { service, topics, mirror } = standIn(root, clock, [runOf({ endedAt: clock.now - 2 * DAY })]);
    const read = readVault({ root: () => mirror.root, hidden: (path, folder) => mirror.isHidden(path) || (folder && mirror.isHidden(`${path}/_.md`)) });
    const names = read.notes.map((note) => note.path).sort();
    expect(names).toEqual(["20. Information/수율 계산 메모.md", "20. Information/수율 최근.md", "20. Information/용매 비교.md"]);
    const topic = service.look("e1", false)!;
    expect(topic.note).toMatchObject({ path: "20. Information/수율 계산 메모.md", name: "수율 계산 메모", date: "2024-05-12", term: "수율", field: "title", source: "run" });
    expect(topic.note!.why).toBe("지난 일감 「HNMR 재도전」의 '수율'이 2024-05의 이 노트 제목과 같습니다.");
    expect(topic.note!.lines).toEqual(["첫 시도의 수율은 42%였다."]);
    expect(topic.title).toBe("「수율 계산 메모」 (2024-05-12)");
    expect(topic.body.startsWith(topic.note!.why)).toBe(true);
    expect(topic.evidence[0]!.ref).toBe(join(mirror.root!, "20. Information/수율 계산 메모.md"));
    expect(topics).toHaveLength(1);
    expect(treeHash(root)).toBe(before);
  });

  it("bounded: the walk stops at its limits and says so", async () => {
    const dir = (await talkKit()).dir;
    const root = join(dir, "fixture-vault");
    fixtureVault(root, Date.UTC(2026, 11, 3));
    const mirror = new VaultMirror(() => undefined, { debounceMs: 10 });
    mirror.attach(root);
    mirrors.push(mirror);
    const read = readVault({ root: () => mirror.root, hidden: (path) => mirror.isHidden(path) }, { ...REVIVE_LIMITS, notes: 1 });
    expect(read.notes).toHaveLength(1);
    expect(read.capped).toBe(true);
    const bytes = readVault({ root: () => mirror.root, hidden: (path) => mirror.isHidden(path) }, { ...REVIVE_LIMITS, noteBytes: 10 });
    expect(bytes.notes.every((note) => Buffer.byteLength(note.text) <= 10)).toBe(true);
  });

  it("a note once per reason; 「이 노트는 꺼내지 않기」 for good", async () => {
    const dir = (await talkKit()).dir;
    const root = join(dir, "fixture-vault");
    const clock = { now: Date.UTC(2026, 11, 3, 3, 0, 0) };
    fixtureVault(root, clock.now);
    const { service, store, topics } = standIn(root, clock, [runOf({ state: "running", title: "HNMR 재도전", goal: "수율 분광" })]);
    const first = service.look("e1", false)!;
    expect(first.note!.path).toBe("20. Information/수율 계산 메모.md");
    expect(first.note!.why).toContain("진행 중인 일감 「HNMR 재도전」의 '수율'");
    // 「용매 비교」 meets one word only (its link 「분광」): not a candidate.
    expect(service.candidates(service.terms({ id: "e1" } as Expert)).map((entry) => entry.path)).toEqual(["20. Information/수율 계산 메모.md"]);
    // While its topic waits, the note is not offered again for another reason.
    expect(service.look("e1", false)).toBeNull();
    topics[0]!.state = "lapsed";
    // Same note, same reason: never again → the same note's next reason (its heading), then nothing.
    const second = service.look("e1", false)!;
    expect([second.note!.path, second.note!.field, second.note!.term]).toEqual(["20. Information/수율 계산 메모.md", "heading", "수율"]);
    expect(service.look("e1", false)).toBeNull();
    topics[1]!.state = "lapsed";
    service.never(first.id);
    expect(store.never("20. Information/수율 계산 메모.md")).toBe(true);
    for (let round = 0; round < 6; round += 1) {
      const next = service.look("e1", false);
      if (!next) break;
      expect(next.note!.path).not.toBe("20. Information/수율 계산 메모.md");
    }
    expect(service.nevers().map((entry) => entry.name)).toEqual(["수율 계산 메모"]);
  });
});

describe("되살리기 through the talk unit's invitation rules (HC-08)", () => {
  function wired(kit: TalkKit, root: string) {
    const mirror = new VaultMirror(() => undefined, { debounceMs: 10 });
    mirror.attach(root);
    mirrors.push(mirror);
    kit.setVault(mirror.root);
    const wire = attachAsk({ bots: kit.bots, store: kit.store, manager: kit.manager, experts: kit.experts, grants: kit.grants, bus: kit.bus, scrub: (text) => text, dataDir: kit.dataDir,
      talk: kit.wire.talk, cases: kit.cases, vault: { root: () => mirror.root, hidden: (path, folder) => mirror.isHidden(path) || (folder && mirror.isHidden(`${path}/_.md`)) }, channel: null, tickMs: 3_600_000, now: () => kit.clock.now });
    if (kit.wire.messenger) kit.wire.messenger.neverRevived = (id) => wire.revive.never(id);
    wires.push(wire);
    return wire;
  }
  const thread = (kit: TalkKit, expert: Expert, talk: Talk, text: string) => writeFileSync(join(kit.experts.folder(expert), "이야기", talk.threadFile), text);

  it("부를 때만: never by itself; 주 1회: one invitation (an old_note topic with its note), then none while it is open; unanswered it lapses and leaves nothing; the vault unchanged", async () => {
    const kit = await talkKit();
    const root = join(kit.dir, "fixture-vault");
    fixtureVault(root, kit.clock.now);
    const before = treeHash(root);
    const { expert } = expertWithDesk(kit);
    const wire = wired(kit, root);
    const talk = await kit.wire.talk.startCoffee(expert.id, { subject: "실험 이야기" });
    await settleTalk(kit);
    thread(kit, expert, talk, "# 실험 이야기\n\n## 내가 적은 줄\n수율이 왜 낮았는지 다시 보고 싶다\n");
    expect(wire.revive.tick()).toEqual([]); // 부를 때만
    kit.wire.talk.setFrequency(expert.id, "weekly");
    const [topic] = wire.revive.tick();
    expect(topic).toMatchObject({ kind: "old_note", state: "invited", origin: "rule" });
    expect(topic!.note!.why).toBe("줄거리 「실험 이야기」의 '수율'이 2024-05의 이 노트 제목과 같습니다.");
    expect(kit.wire.talk.topics().map((entry) => entry.id)).toEqual([topic!.id]);
    expect(kit.wire.attention.today(kit.clock.now).byKind.talk_invitation).toBe(1);
    // An open invitation: no second; a day later still none (one open invitation per expert).
    kit.clock.now += 2 * DAY;
    expect(wire.revive.tick()).toEqual([]);
    // Unanswered: it lapses — nothing on the home list, no talk opened, nothing counted again, nothing written.
    kit.clock.now += LAPSE_MS;
    kit.wire.talk.lapseDue();
    expect(kit.wire.talk.topics()).toEqual([]);
    expect(kit.wire.talk.view(expert.id).topics.find((entry) => entry.id === topic!.id)!.state).toBe("lapsed");
    expect(kit.wire.talk.talks(expert.id).filter((entry) => entry.topicId === topic!.id)).toEqual([]);
    expect(treeHash(root)).toBe(before);
  });

  it.each(["telegram", "slack"] as const)("%s can decline every future invitation about this exact old note in its original chat", async (kind) => {
    const kit = await talkKit({ slack: true });
    const adapter = kit[kind]!;
    const userId = kind === "telegram" ? "555" : "U0PERSON";
    await pairOn(kit, adapter, userId);
    const root = join(kit.dir, "fixture-vault");
    fixtureVault(root, kit.clock.now);
    const before = treeHash(root);
    const { expert } = expertWithDesk(kit);
    const wire = wired(kit, root);
    const coffee = await kit.wire.talk.startCoffee(expert.id, { subject: "실험 이야기" });
    await settleTalk(kit);
    thread(kit, expert, coffee, "수율 용매\n");
    kit.wire.talk.setFrequency(expert.id, "weekly");
    const [topic] = wire.revive.tick();
    await settleTalk(kit);
    const key = adapter.buttonOf("이 노트 다시 제안하지 않기", userId);
    kit.core.commandLevel = () => "off";
    await adapter.deliver(adapter.press(key.token, { userId, messageId: key.messageId }));
    expect(wire.revive.nevers()).toEqual([]);
    kit.core.commandLevel = () => "read_stop";
    await adapter.deliver(adapter.press(key.token, { userId, messageId: key.messageId }));
    await settleTalk(kit);
    expect(wire.revive.nevers().map((entry) => entry.path)).toEqual([topic!.note!.path]);
    expect(adapter.edits.some((entry) => entry.out.text.includes("이 노트는 다시 제안하지 않습니다."))).toBe(true);
    expect(kit.wire.talk.topicOf(topic!.id)?.state).toBe("set_aside");
    expect(wire.revive.look(expert.id, true)?.note?.path).not.toBe(topic!.note!.path);
    expect(treeHash(root)).toBe(before);
  });

  it("never above the number: with 0 the invitation stays on the PC (not to the messenger); asked by the person it always goes and is not counted", async () => {
    const kit = await talkKit();
    const root = join(kit.dir, "fixture-vault");
    fixtureVault(root, kit.clock.now);
    const { expert } = expertWithDesk(kit);
    const wire = wired(kit, root);
    const talk = await kit.wire.talk.startCoffee(expert.id, { subject: "실험 이야기" });
    await settleTalk(kit);
    thread(kit, expert, talk, "수율 용매\n");
    kit.wire.attention.setDaily(0, kit.clock.now);
    kit.wire.talk.setFrequency(expert.id, "daily_short");
    const [topic] = wire.revive.tick();
    expect(topic).toMatchObject({ state: "invited", messenger: false });
    expect(kit.wire.attention.today(kit.clock.now).said).toBe(0);
    kit.wire.talk.setAside(topic!.id);
    const asked = wire.revive.look(expert.id, true)!;
    expect(asked).toMatchObject({ origin: "asked", state: "invited", messenger: false });
    expect(kit.wire.attention.today(kit.clock.now).said).toBe(0);
  });

  it("taking it opens a talk whose request carries the note's lines as the person's old words (material), with the old_note craft", async () => {
    const kit = await talkKit();
    const root = join(kit.dir, "fixture-vault");
    fixtureVault(root, kit.clock.now);
    const { expert } = expertWithDesk(kit);
    const wire = wired(kit, root);
    const coffee = await kit.wire.talk.startCoffee(expert.id, { subject: "실험 이야기" });
    await settleTalk(kit);
    thread(kit, expert, coffee, "수율\n");
    const topic = wire.revive.look(expert.id, true)!;
    const { talk } = await kit.wire.talk.take(topic.id, { kind: "pc" });
    await settleTalk(kit);
    const instructions = userItems(kit, talk.sessionId).at(-1)!.runSettings!.instructions;
    expect(instructions).toContain("이번 이야깃거리는 「옛 노트」입니다");
    expect(instructions).toContain("그 사람의 옛 글 — 노트 「수율 계산 메모」(2024-05-12)에서 Workbench가 그대로 옮긴 몇 줄입니다");
    expect(instructions).toContain("> 첫 시도의 수율은 42%였다.");
    expect(instructions).toContain("Workbench가 볼트에서 규칙으로 찾은 것");
  });
});
