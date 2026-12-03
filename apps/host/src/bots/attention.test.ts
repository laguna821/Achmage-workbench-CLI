import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { SAID_FIRST_KINDS, type SaidFirstKind } from "@workbench/contracts";
import { AttentionStore } from "./attention-store.ts";
import { ATTENTION_DEFAULT, AttentionNumber } from "./attention.ts";

// Rule 14 / HC-08 / HC-26 (second half): ONE daily number for everything said first on a messenger; over it, nothing is
// sent (now or later); a notice that a team waits for the person's decision is never dropped. Injected clock only: the
// day is a fixed rule of the test (UTC date), never today's date.

const T0 = Date.UTC(2031, 4, 6, 9, 0, 0);
const HOUR = 3_600_000;
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

function kit() {
  const db = new DatabaseSync(":memory:");
  const meta = new Map<string, string>();
  let changed = 0;
  const attention = new AttentionNumber({ store: new AttentionStore(db), getMeta: (key) => meta.get(key) ?? null, setMeta: (key, value) => { meta.set(key, value); }, dayOf: utcDay, changed: () => { changed += 1; } });
  return { attention, meta, changed: () => changed };
}

describe("the attention number", () => {
  it("defaults to 3 and counts every kind together; the fourth thing of the day stays on the PC", () => {
    const { attention } = kit();
    expect(attention.daily()).toBe(ATTENTION_DEFAULT);
    expect(attention.admit("case_notice", T0, "case:a")).toBe(true);
    expect(attention.admit("offer", T0 + HOUR, "offer:p")).toBe(true);
    expect(attention.admit("talk_invitation", T0 + 2 * HOUR, "topic:1")).toBe(true);
    expect(attention.admit("suggestion", T0 + 3 * HOUR, "s:1")).toBe(false);
    expect(attention.admit("weekly_page", T0 + 3 * HOUR, "w:1")).toBe(false);
    const today = attention.today(T0 + 4 * HOUR);
    expect(today).toMatchObject({ daily: 3, said: 3, heldBack: 2, line: "오늘 먼저 꺼낸 말 3 / 3", byKind: { case_notice: 1, offer: 1, talk_invitation: 1 } });
  });

  it("a team waiting for the person's decision is never dropped and never counted, also past the number", () => {
    const { attention } = kit();
    for (let index = 0; index < 3; index += 1) attention.admit("talk_invitation", T0 + index, `t:${index}`);
    expect(attention.admit("case_notice", T0 + 10, "c:over")).toBe(false);
    for (let index = 0; index < 10; index += 1) expect(attention.admit("waiting_decision", T0 + 20 + index, `wait:${index}`)).toBe(true);
    expect(attention.today(T0 + 100).said).toBe(3);
    // Even with the number at 0.
    attention.setDaily(0, T0 + 200);
    expect(attention.admit("waiting_decision", T0 + 300)).toBe(true);
  });

  it("the same ref answers the same: counted once, and what was held back is not sent the next day either", () => {
    const { attention } = kit();
    attention.setDaily(1, T0);
    expect(attention.admit("talk_invitation", T0, "topic:a")).toBe(true);
    expect(attention.admit("talk_invitation", T0 + 1, "topic:a")).toBe(true);
    expect(attention.today(T0 + 2).said).toBe(1);
    expect(attention.admit("talk_invitation", T0 + 3, "topic:b")).toBe(false);
    // The next day: a new day's count, but topic:b stays held back (nothing piles up to be sent later).
    const next = T0 + 24 * HOUR;
    expect(attention.today(next)).toMatchObject({ said: 0, heldBack: 0 });
    expect(attention.admit("talk_invitation", next, "topic:b")).toBe(false);
    expect(attention.admit("talk_invitation", next, "topic:c")).toBe(true);
  });

  it("the day turns by the injected day rule, not by a rolling 24 hours", () => {
    const { attention } = kit();
    attention.setDaily(1, T0);
    const lateEvening = Date.UTC(2031, 4, 6, 23, 50), earlyMorning = Date.UTC(2031, 4, 7, 0, 10);
    expect(attention.admit("offer", lateEvening, "p:1")).toBe(true);
    expect(attention.admit("offer", lateEvening + 60_000, "p:2")).toBe(false);
    expect(attention.admit("offer", earlyMorning, "p:3")).toBe(true);
  });

  it("generated: every kind × every number 0..5 × 8 asks — admitted = min(number, asks) except the exempt kind", () => {
    for (const kind of SAID_FIRST_KINDS) {
      for (let daily = 0; daily <= 5; daily += 1) {
        const { attention } = kit();
        attention.setDaily(daily, T0);
        const answers = Array.from({ length: 8 }, (_unused, index) => attention.admit(kind as SaidFirstKind, T0 + index * 1_000, `${kind}:${index}`));
        const yes = answers.filter(Boolean).length;
        expect(yes, `${kind} ${daily}`).toBe(kind === "waiting_decision" ? 8 : Math.min(daily, 8));
        // The admitted ones are the first ones (nothing later jumps the line).
        if (kind !== "waiting_decision") expect(answers.slice(0, yes).every(Boolean) && answers.slice(yes).every((answer) => !answer)).toBe(true);
      }
    }
  });

  it("the number is the person's: 0 … 20, an integer; anything else is refused with one line", () => {
    const { attention, meta } = kit();
    for (const bad of [-1, 21, 2.5, "3", null]) expect(() => attention.setDaily(bad, T0)).toThrow(/0부터 20까지/);
    expect(attention.setDaily(5, T0).line).toBe("오늘 먼저 꺼낸 말 0 / 5");
    // A broken stored value reads as the default (a 0.5.7 gateway never wrote it).
    meta.set("attention.daily", "lots");
    expect(attention.daily()).toBe(3);
  });

  it("an unknown kind is never admitted", () => {
    const { attention } = kit();
    expect(attention.admit("spam" as SaidFirstKind, T0, "x")).toBe(false);
  });
});
