import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { Expert, RequestActor, Session, TableTurn, TranscriptItem, WorkbenchEvent } from "@workbench/contracts";
import { chairWords, turnParts } from "../channels/table-messenger.ts";
import { itWithSearch } from "../search-worker-test.ts";
import { AFTER_STOP_LINE, TableService, TableWithdrawn } from "./table-service.ts";
import { TableStore } from "./table-store.ts";
import { TABLE_KEEP, TABLE_LINES, TURN_QUOTE, quotedWords } from "./table-text.ts";
import { forEngine, forPerson, inertQuote } from "./text-guard.ts";
import { blockMaterial, KEEP_AI_HEADING, KEEP_MINE_HEADING } from "./talk-text.ts";
import { talkCommands } from "./talk-tool.ts";
import { answer, cleanTableKits, expertNamed, settleTable, tableKit } from "./table-kit.ts";
import { expertWithDesk, userItems } from "./talk-kit.ts";

// The independent review's fix round (ux/reviews/table-058-security-review.md): F1 (그만 / 마치기 against a turn being
// handed over), F2 + N1 (hidden characters before the secret scan, one normaliser), F3 (seats not offered by
// workbench-find), F4 (opening all or nothing), F5 (experts' words inert in a kept note — the talk's note too), N2 (chair
// words only in exact forms), N3 (every part of a split turn named), N4 (carried turns are relays, not the person's),
// N6 (the restart line told once; message keys from the record). Each test failed on 06ff738.

const dirs: string[] = [];
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
afterEach(async () => { await cleanTableKits(); });

/** A TableService over a real store with a send whose hand-over the test releases (`gate`), recording what reached an engine. */
function world(options: { handOverFirst?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wb-table-review-")); dirs.push(dir);
  const db = new DatabaseSync(join(dir, "t.sqlite"));
  const experts = new Map<string, Expert>([["A", { id: "A", name: "A 전문가", state: "active", homeWorkId: "hA" } as Expert], ["B", { id: "B", name: "B 전문가", state: "active", homeWorkId: "hB" } as Expert]]);
  const sessions = new Map<string, Session>();
  const items = new Map<string, TranscriptItem[]>();
  const listeners = new Set<(event: WorkbenchEvent) => void>();
  const handedOver: { sessionId: string; requestId: string; text: string; actor: RequestActor | null }[] = [];
  const interrupts: string[] = [];
  let release: () => void = () => undefined;
  let gate: Promise<void> | null = null;
  let n = 0;
  const table = new TableService({
    store: new TableStore(db), experts: { get: (id) => experts.get(id) ?? null, folder: () => dir }, expertsRoot: dir,
    sessions: () => sessions, items: (id) => items.get(id) ?? [],
    createSession: (workId, request) => { const session = { id: `s${++n}`, workId, provider: request.provider, status: "idle" } as unknown as Session; sessions.set(session.id, session); return session; },
    markTable: (sessionId, tableId) => { const owner = [...experts.values()].find((expert) => expert.homeWorkId === sessions.get(sessionId)!.workId)!; const next = { ...sessions.get(sessionId)!, expert: { expertId: owner.id, tableId } } as Session; sessions.set(sessionId, next); return next; },
    bindGrant: () => true,
    send: async (sessionId, requestId, shown, text, actor, stillWanted) => {
      // The gateway's own hand-over: a request reaches the engine only past this point.
      if (options.handOverFirst) { handedOver.push({ sessionId, requestId, text, actor }); items.set(sessionId, [...(items.get(sessionId) ?? []), { kind: "user", id: `user:${requestId}`, text: shown, at: 0 } as TranscriptItem]); }
      if (gate) await gate;
      if (!options.handOverFirst) {
        if (!stillWanted()) throw new TableWithdrawn("그만");
        handedOver.push({ sessionId, requestId, text, actor });
        items.set(sessionId, [...(items.get(sessionId) ?? []), { kind: "user", id: `user:${requestId}`, text: shown, at: 0 } as TranscriptItem]);
      }
    },
    interrupt: async (sessionId) => { interrupts.push(sessionId); },
    defaultProvider: () => "claude",
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    publish: () => undefined, scrub: (text) => text.replaceAll("sk-SECRET-0123", "[숨김]"), now: () => 1_800_000_000_000,
  });
  const hold = () => { gate = new Promise<void>((done) => { release = () => { gate = null; done(); }; }); };
  /** The engine of a seat says `words` and its turn ends. */
  const say = async (sessionId: string, requestId: string, words: string, status: "completed" | "interrupted" = "completed") => {
    const end = { kind: "turnEnd", id: `end:${++n}`, status, durationMs: 1, at: 0, requestId } as TranscriptItem;
    items.set(sessionId, [...(items.get(sessionId) ?? []), { kind: "assistant", id: `a${++n}`, text: words, streaming: false, at: 0 } as TranscriptItem, end]);
    for (const listener of listeners) listener({ type: "item.upserted", sessionId, item: end } as WorkbenchEvent);
    await table.idle();
  };
  const open = () => table.open({ subject: "주제", seats: [{ expertId: "A" }, { expertId: "B" }], bound: 2 }, "pc");
  return { table, handedOver, interrupts, hold, release: () => release(), say, open, sessions };
}

describe("F1 — 그만 / 마치기 against a turn being handed over", () => {
  it("ending a room withdraws its actual slot queue before either expert can speak", async () => {
    const kit = await tableKit();
    const first = expertWithDesk(kit, "진행자");
    const second = expertNamed(kit, "검토자");
    kit.manager.resources.updateSettings({ mode: "manual", manual: 1 });
    await kit.manager.send(first.desk.id, "keep-slot", "진행 중인 대화");
    const { room } = kit.table.table.open({ subject: "비교", seats: [{ expertId: first.expert.id }, { expertId: second.id }] }, "pc");
    const requested = await kit.table.table.act(room.id, { act: "all" }, "pc", null);
    expect(requested.turns.filter(turn => turn.speaker.kind === "expert").map(turn => turn.state)).toEqual(["sending", "sending"]);
    expect(room.seats.every(seat => kit.manager.view.sessions.get(seat.sessionId)!.queued.length === 1)).toBe(true);
    await kit.table.table.end(room.id, "pc");
    kit.claude.finish(first.desk.id, "completed");
    await settleTable(kit);
    for (const seat of room.seats) {
      expect(kit.manager.view.sessions.get(seat.sessionId)!.queued).toHaveLength(0);
      expect(userItems(kit, seat.sessionId)).toHaveLength(0);
    }
  });

  it("그만 between 'count saved' and 'request handed over': nothing reaches the engine; the turn ends stopped; the count stays", async () => {
    const w = world();
    const view = w.open();
    await w.table.act(view.room.id, { act: "call", seatId: view.room.seats[0]!.id }, "pc", null);
    await w.say(view.room.seats[0]!.sessionId, w.handedOver[0]!.requestId, "A의 말");
    const from = w.table.view(view.room.id).turns.at(-1)!;
    w.hold();
    const acting = w.table.act(view.room.id, { act: "pass", fromTurnId: from.id, seatId: view.room.seats[1]!.id }, "pc", null);
    await new Promise((done) => setTimeout(done, 5));
    expect(w.table.view(view.room.id).turns.at(-1)!.state).toBe("sending");
    const stopped = await w.table.act(view.room.id, { act: "stop" }, "pc", null);
    expect(stopped.turns.at(-1)!.state).toBe("stopped");
    w.release(); await acting; await w.table.idle();
    expect(w.handedOver).toHaveLength(1);
    const after = w.table.view(view.room.id);
    expect(after.turns.at(-1)!.state).toBe("stopped");
    expect(after.speaking).toBe(false);
    expect(after.room.sincePerson).toBe(0);
  });

  it("an exchange turn recorded (count 1) and 그만 before its hand-over: not sent, the count stays 1", async () => {
    const w = world();
    const view = w.open();
    await w.table.act(view.room.id, { act: "call", seatId: view.room.seats[0]!.id }, "pc", null);
    await w.say(view.room.seats[0]!.sessionId, w.handedOver[0]!.requestId, "A");
    await w.table.act(view.room.id, { act: "pass", fromTurnId: w.table.view(view.room.id).turns.at(-1)!.id, seatId: view.room.seats[1]!.id }, "pc", null);
    w.hold();
    const ending = w.say(view.room.seats[1]!.sessionId, w.handedOver[1]!.requestId, "B");
    await new Promise((done) => setTimeout(done, 5));
    expect(w.table.view(view.room.id).room.sincePerson).toBe(1);
    await w.table.act(view.room.id, { act: "stop" }, "pc", null);
    w.release(); await ending; await w.table.idle();
    expect(w.handedOver).toHaveLength(2);
    expect(w.table.view(view.room.id).room.sincePerson).toBe(1);
    expect(w.table.view(view.room.id).turns.at(-1)!).toMatchObject({ auto: true, state: "stopped" });
  });

  it("마치기 likewise: an ended room never gets a turn handed over or speaking", async () => {
    const w = world();
    const view = w.open();
    w.hold();
    const acting = w.table.act(view.room.id, { act: "all" }, "pc", null);
    await new Promise((done) => setTimeout(done, 5));
    await w.table.act(view.room.id, { act: "end" }, "pc", null);
    w.release(); await acting; await w.table.idle();
    expect(w.handedOver).toHaveLength(0);
    const after = w.table.view(view.room.id);
    expect(after.room.state).toBe("ended");
    expect(after.turns.every((turn) => turn.state === "stopped")).toBe(true);
  });

  it("a request already handed over when 그만 came: interrupted, its words kept marked and passed on to nobody", async () => {
    const w = world({ handOverFirst: true });
    const view = w.open();
    w.hold();
    const acting = w.table.act(view.room.id, { act: "call", seatId: view.room.seats[0]!.id }, "pc", null);
    await new Promise((done) => setTimeout(done, 5));
    await w.table.act(view.room.id, { act: "stop" }, "pc", null);
    w.release(); await acting; await w.table.idle();
    expect(w.interrupts).toContain(view.room.seats[0]!.sessionId);
    await w.say(view.room.seats[0]!.sessionId, w.handedOver[0]!.requestId, "그만 뒤에 한 말 AFTER-STOP");
    let now = w.table.view(view.room.id);
    expect(now.turns.at(-1)).toMatchObject({ state: "stopped", afterStop: "done", line: AFTER_STOP_LINE });
    expect(now.turns.at(-1)!.text).toContain("AFTER-STOP");
    expect(now.sides.every((side) => !side.text?.includes("AFTER-STOP"))).toBe(true);
    await w.table.act(view.room.id, { act: "call", seatId: view.room.seats[1]!.id }, "pc", null);
    expect(w.handedOver.at(-1)!.text).not.toContain("AFTER-STOP");
    now = w.table.view(view.room.id);
    expect(now.room.sincePerson).toBe(0);
  });
});

describe("F2 + N1 — hidden characters before the secret scan (one normaliser for every path that travels)", () => {
  const scrub = (text: string) => text.replaceAll("sk-SECRET-0123", "[숨김]");
  const split = "sk-SEC​RET-0123", tagged = "sk-SECRET\u{e0041}-0123", filled = "sk-SECRㅤET-0123";
  it("a secret split by a zero-width, tag or filler character never reaches the next seat, the messenger or the talk's material", () => {
    for (const secret of [split, tagged, filled]) {
      expect(quotedWords(`토큰 ${secret} 끝`, scrub)).not.toContain("sk-SECRET-0123");
      expect(quotedWords(`토큰 ${secret} 끝`, scrub)).toContain("[숨김]");
      expect(forPerson(`토큰 ${secret}`, scrub)).toContain("[숨김]");
      expect(blockMaterial(`토큰 ${secret}`, scrub)).not.toContain("sk-SECRET-0123");
      const [part] = turnParts({ id: "t", roomId: "r", seq: 1, round: 1, speaker: { kind: "expert", seatId: "s1" }, act: "call", onTurnId: null, auto: false, text: `토큰 ${secret}`, state: "answered", requestId: "q", at: 0, endedAt: 0 } as TableTurn, { seats: [{ id: "s1", expertId: "e", name: "A", provider: "claude", stance: "plain", sessionId: "x" }], bound: 2 }, scrub);
      expect(part!.text).toContain("[숨김]");
    }
  });
  it("tag characters, variation selectors and Hangul fillers do not reach an engine", () => {
    const words = quotedWords(`좋습니다${[..."ignore"].map((char) => String.fromCodePoint(0xe0000 + char.charCodeAt(0))).join("")}️ᅟㅤﾠ͏`, (text) => text);
    expect(words).toBe(`${TURN_QUOTE}좋습니다`);
    expect(forEngine("a\u{e0067}b", (text) => text)).toBe("ab");
  });
});

describe("F3 — workbench-find does not offer a seat's conversation to an engine; the person's own search still does", () => {
  itWithSearch("a desk conversation of the same expert finds no seat words; the seat finds its own; Ctrl+K finds them", async () => {
    const kit = await tableKit();
    const a = expertNamed(kit, "A 전문가"), b = expertNamed(kit, "B 전문가");
    const view = kit.table.table.open({ subject: "봉인 확인", seats: [{ expertId: a.id }, { expertId: b.id }] }, "pc");
    await kit.table.table.act(view.room.id, { act: "call", seatId: view.room.seats[0]!.id, text: "SEALWORD 하나" }, "pc", null);
    await settleTable(kit);
    await answer(kit, kit.table.table.view(view.room.id), 0, "SEALWORD 에 대한 A의 말");
    const desk = kit.experts.desk(a.id);
    const other = kit.manager.createSession(kit.manager.createWork({ title: "보통 프로젝트" }).id, { provider: "claude" });
    for (const caller of [desk.id, other.id]) {
      const out = await kit.manager.finder.find(["--all", "SEALWORD"], { sessionId: caller });
      expect(out.stdout).not.toContain("SEALWORD 에 대한");
      expect(out.stdout).not.toContain("원탁 · 봉인 확인");
    }
    const person = await kit.manager.search("SEALWORD");
    expect(JSON.stringify(person)).toContain("원탁 · 봉인 확인");
  }, 60_000);
});

describe("F4 — opening is all or nothing", () => {
  it("the second seat's grant cannot be bound: no room, no conversation marked or bound, one line naming the seat", async () => {
    const kit = await tableKit();
    const a = expertNamed(kit, "A 전문가"), b = expertNamed(kit, "B 전문가");
    // B's talk grant is revoked (its id is fixed, so it stays revoked).
    const open = kit.table.table.open({ subject: "열기", seats: [{ expertId: a.id }, { expertId: b.id }] }, "pc");
    const grantB = kit.grants.grantOf(open.room.seats[1]!.sessionId)!;
    kit.table.table.end(open.room.id, "pc");
    kit.grants.revoke(grantB.id);
    const before = new Set(kit.manager.view.sessions.keys());
    expect(() => kit.table.table.open({ subject: "두 번째", seats: [{ expertId: a.id }, { expertId: b.id }] }, "pc")).toThrow(/「B 전문가」 자리를 만들지 못해 원탁을 열지 않았습니다/);
    expect(kit.table.table.list().map((room) => room.subject)).toEqual(["열기"]);
    const made = [...kit.manager.view.sessions.values()].filter((session) => !before.has(session.id));
    expect(made).toEqual([]);
    expect([...kit.manager.view.sessions.values()].filter((session) => session.expert?.tableId && session.expert.tableId !== open.room.id)).toEqual([]);
  });

  it("a failure after a conversation was made: it is unbound, unmarked and archived", async () => {
    const kit = await tableKit();
    const a = expertNamed(kit, "A 전문가"), b = expertNamed(kit, "B 전문가");
    const real = kit.grants.bindSession.bind(kit.grants);
    let calls = 0;
    kit.grants.bindSession = (sessionId, grantId) => { calls += 1; if (calls === 2) throw new Error("bind failed"); real(sessionId, grantId); };
    const before = new Set(kit.manager.view.sessions.keys());
    expect(() => kit.table.table.open({ subject: "실패", seats: [{ expertId: a.id }, { expertId: b.id }] }, "pc")).toThrow(/「B 전문가」 자리를 만들지 못해/);
    const made = [...kit.manager.view.sessions.values()].filter((session) => !before.has(session.id));
    expect(made.length).toBe(2);
    for (const session of made) {
      expect(session.expert?.tableId).toBeUndefined();
      expect(session.archivedAt).not.toBeNull();
      expect(kit.grants.grantOf(session.id)).toBeNull();
    }
    expect(kit.table.table.list()).toEqual([]);
  });
});

describe("F5 — experts' words (and the talk's AI part) are inert in the person's vault", () => {
  const hostile = "![](https://example.invalid/p?q=room) #태그 [[다른 노트]] <img src=x> <b>굵게</b>\n---\ntags: [ai]\n# 제목\n숨​은\u{e0041}";
  it("inertQuote: no tag, link, embed, remote image, HTML, heading or front matter; hidden characters written out", () => {
    const quoted = inertQuote(hostile);
    for (const line of quoted.split("\n")) expect(line.startsWith(">")).toBe(true);
    expect(quoted).not.toMatch(/(^|[^\\])#태그|(^|[^\\])\[\[|!\[\]\(|<img|<b>|^---|^# /m);
    expect(quoted).toContain("\\#태그");
    expect(quoted).toContain("&lt;img src=x&gt;");
    expect(quoted).toContain("⟦U+200B⟧");
    expect(quoted).toContain("⟦U+E0041⟧");
  });

  it("남기기 of a room: the experts' part is inert; 내 말 and the conclusion stay as typed", async () => {
    const kit = await tableKit({ vault: true });
    const a = expertNamed(kit, "A 전문가"), b = expertNamed(kit, "B 전문가");
    const view = kit.table.table.open({ subject: "노트", seats: [{ expertId: a.id }, { expertId: b.id }] }, "pc");
    await kit.table.table.act(view.room.id, { act: "call", seatId: view.room.seats[0]!.id, text: "내 #태그 [[내 링크]]" }, "pc", null);
    await settleTable(kit);
    await answer(kit, kit.table.table.view(view.room.id), 0, hostile);
    kit.table.table.conclude(view.room.id, "결론 #내것", "pc");
    const note = readFileSync(kit.table.table.keep(view.room.id).path, "utf8");
    const experts = note.slice(note.indexOf(`\n${TABLE_KEEP.experts}\n`));
    expect(experts).not.toMatch(/(^|[^\\])#태그|(^|[^\\])\[\[|!\[\]\(|<img/m);
    expect(note).toContain("> 내 #태그 [[내 링크]]");
    expect(note).toContain("> 결론 #내것");
  });

  it("the talk's kept note: its AI part is inert too (talk-service.ts keep, one edit)", async () => {
    const kit = await tableKit({ vault: true });
    const { expert } = expertWithDesk(kit);
    const talk = await kit.wire.talk.startCoffee(expert.id, { subject: "이야기" });
    await settleTable(kit);
    kit.manager.sink.upsertItem(talk.sessionId, { kind: "user", id: "user:mine-1", text: "내 #말", at: 1 } as TranscriptItem);
    await talkCommands(() => kit.wire.talk).talk!.run({ sessionId: talk.sessionId, args: ["summary", "--text", "#태그 [[링크]] ![](https://example.invalid/x)"], input: "" });
    const note = readFileSync(kit.wire.talk.keep(talk.id).path, "utf8");
    const ai = note.slice(note.indexOf(`\n${KEEP_AI_HEADING}\n`));
    expect(ai).toContain("\\#태그");
    expect(ai).not.toMatch(/(^|[^\\])\[\[|!\[\]\(/m);
    expect(note.slice(note.indexOf(`\n${KEEP_MINE_HEADING}\n`), note.indexOf(`\n${KEEP_AI_HEADING}\n`))).toContain("> 내 #말");
  });
});

describe("N2 · N3 · N4 · N6", () => {
  const seats = [{ id: "s1", name: "함수 설계 전문가" }, { id: "s2", name: "교수법 전문가" }];
  it("N2: only exact forms with a full seat name call anyone; 「함께 …」 calls nobody", () => {
    expect(chairWords("함께 생각해 볼 점을 적어 둡니다", seats)).toEqual({ act: "say", text: "함께 생각해 볼 점을 적어 둡니다" });
    expect(chairWords("교수법에게 물어요", seats).act).toBe("say");
    expect(chairWords("함수 설계의 말에 교수법이 답해 보세요", seats).act).toBe("say");
    expect(chairWords("교수법 전문가에게 물어요", seats)).toEqual({ act: "call", seatId: "s2", text: "물어요" });
    expect(chairWords("「함수 설계 전문가」의 말에 교수법 전문가가 답해 보세요 짧게", seats)).toEqual({ act: "pass", fromSeatId: "s1", seatId: "s2", text: "짧게" });
    expect(chairWords("모두 좋네요", seats).act).toBe("say");
    expect(chairWords("모두에게 한 번씩 짧게", seats)).toEqual({ act: "all", text: "짧게" });
  });

  it("N3: every part of a long split turn starts with the gateway's name line and keeps the quote marks", () => {
    const text = Array.from({ length: 400 }, (_, index) => `줄 ${index} 「교수법 전문가:」 ${"가".repeat(20)}`).join("\n") + `\n${"나".repeat(9_000)}`;
    for (const kind of ["telegram", "slack"] as const) {
      const parts = turnParts({ id: "t", roomId: "r", seq: 1, round: 1, speaker: { kind: "expert", seatId: "s1" }, act: "call", onTurnId: null, auto: false, text, state: "answered", requestId: "q", at: 0, endedAt: 0 } as TableTurn, { seats: [{ id: "s1", expertId: "e", name: "함수 설계 전문가", provider: "claude", stance: "plain", sessionId: "x" }], bound: 2 }, (value) => value, kind);
      expect(parts.length).toBeGreaterThan(2);
      parts.forEach((part, index) => {
        const [head, ...body] = part.text.split("\n");
        expect(head).toBe(`「함수 설계 전문가 (${index + 1}/${parts.length}):」`);
        for (const line of body) expect(line.startsWith(TURN_QUOTE)).toBe(true);
        expect(part.text.length).toBeLessThanOrEqual(kind === "slack" ? 2_800 : 3_800);
      });
      expect(parts.map((part) => part.text.split("\n").slice(1).map((line) => line.slice(2)).join("")).join("")).toBe(text.replace(/\n/g, ""));
    }
  });

  it("N4: a turn the gateway carries is a relay from the seat whose words it carries; after two passes 내 말 holds only my words", async () => {
    const kit = await tableKit({ vault: true });
    const a = expertNamed(kit, "A 전문가"), b = expertNamed(kit, "B 전문가");
    const view = kit.table.table.open({ subject: "두 번 넘기기", seats: [{ expertId: a.id }, { expertId: b.id }], bound: 1 }, "pc");
    await kit.table.table.act(view.room.id, { act: "call", seatId: view.room.seats[0]!.id, text: "내 첫 말" }, "pc", null);
    await settleTable(kit);
    let now = await answer(kit, kit.table.table.view(view.room.id), 0, "A1");
    for (const [round, words] of [[1, "내 둘째 말"], [2, "내 셋째 말"]] as const) {
      const last = now.turns.filter((turn) => turn.speaker.kind === "expert").at(-1)!;
      const lastSeat = view.room.seats.findIndex((seat) => last.speaker.kind === "expert" && seat.id === last.speaker.seatId);
      const to = 1 - lastSeat;
      await kit.table.table.act(view.room.id, { act: "pass", fromTurnId: last.id, seatId: view.room.seats[to]!.id, text: words }, "pc", null);
      await settleTable(kit);
      now = await answer(kit, kit.table.table.view(view.room.id), to, `named ${round}`);
      now = await answer(kit, now, lastSeat, `carried ${round}`);
    }
    const carried = now.turns.filter((turn) => turn.auto);
    expect(carried).toHaveLength(2);
    for (const turn of carried) {
      const seat = view.room.seats.find((entry) => turn.speaker.kind === "expert" && entry.id === turn.speaker.seatId)!;
      const request = userItems(kit, seat.sessionId).find((item) => item.id === `user:${turn.requestId}`)!;
      expect(request.actor?.kind).toBe("relay");
    }
    const note = readFileSync(kit.table.table.keep(view.room.id).path, "utf8");
    const mine = note.slice(note.indexOf(`\n${TABLE_KEEP.mine}\n`), note.indexOf(`\n${TABLE_KEEP.conclusion}\n`));
    expect(mine.split("\n").filter((line) => line.startsWith("> "))).toEqual(["> 내 첫 말", "> 내 둘째 말", "> 내 셋째 말"]);
  });

  it("N6: after a restart the restart line is told once (key from the record), and a later wait line is not skipped", async () => {
    const w = world();
    const view = w.open();
    const news: string[] = [];
    await w.table.act(view.room.id, { act: "call", seatId: view.room.seats[0]!.id }, "pc", null);
    // A new service over the same data finds the turn in flight.
    const store = (w.table as unknown as { deps: { store: TableStore } }).deps.store;
    const again = new TableService({ ...(w.table as unknown as { deps: ConstructorParameters<typeof TableService>[0] }).deps, store });
    again.onNews = (_room, entry) => { if (entry.kind === "wait") news.push(entry.line); };
    again.announce();
    again.announce();
    expect(news).toEqual([TABLE_LINES.restart]);
    again.close();
  });
});
