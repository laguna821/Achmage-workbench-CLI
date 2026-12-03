import { describe, expect, it } from "vitest";
import { TALK_FREQUENCIES, type ExpertTalkSettings, type TalkFrequency, type TalkTopic } from "@workbench/contracts";
import { FREQUENCY_RULE, LAPSE_MS, TalkRefusal, inviteDecision, lapsed, lookDue, readOffer, threadFileName } from "./talk-rules.ts";

// The rules of 이야깃거리 with an injected clock only (HC-08): lapse, invitation by frequency, the look by frequency.

const T0 = Date.UTC(2031, 4, 6, 9, 0, 0);
const DAY = 86_400_000;
const scrub = (text: string) => text.replace(/sk-[A-Za-z0-9]{8,}/g, "[숨김]");

let seq = 0;
function topic(patch: Partial<TalkTopic> = {}): TalkTopic {
  seq += 1;
  return { id: `t${seq}`, expertId: "e1", kind: "link", title: "제목", body: "본문.", evidence: [], state: "offered", origin: "engine", sessionId: "s1", runId: null,
    invitedAt: null, messenger: false, lapseAt: T0 + LAPSE_MS, takenAt: null, talkId: null, closedAt: null, createdAt: T0, updatedAt: T0, ...patch };
}
const settings = (frequency: TalkFrequency, lastLookAt: number | null = null): ExpertTalkSettings => ({ expertId: "e1", frequency, lastLookAt });

describe("lapse", () => {
  it("an offered or invited topic lapses at its lapse time, not a moment before; answered ones never do", () => {
    for (const state of ["offered", "invited"] as const) {
      const entry = topic({ state });
      expect(lapsed(entry, T0 + LAPSE_MS - 1)).toBe(false);
      expect(lapsed(entry, T0 + LAPSE_MS)).toBe(true);
    }
    for (const state of ["taken", "set_aside", "lapsed"] as const) expect(lapsed(topic({ state }), T0 + 100 * DAY)).toBe(false);
  });
  it("the default lapse time is three days", () => { expect(LAPSE_MS).toBe(3 * DAY); });
});

describe("invitation by the person's frequency", () => {
  it("부를 때만: an expert never invites first; a topic the person asked for always goes", () => {
    expect(inviteDecision(topic(), settings("on_call"), [], T0)).toEqual({ invite: false, why: "on_call" });
    expect(inviteDecision(topic({ origin: "asked" }), settings("on_call"), [], T0)).toEqual({ invite: true });
  });

  it("never two open invitations of one expert at once (a lapsed one does not count)", () => {
    const open = topic({ state: "invited", invitedAt: T0 - DAY, lapseAt: T0 + 2 * DAY });
    expect(inviteDecision(topic(), settings("daily_short"), [open], T0)).toEqual({ invite: false, why: "open_invitation" });
    const old = topic({ state: "invited", invitedAt: T0 - 4 * DAY, lapseAt: T0 - DAY });
    expect(inviteDecision(topic(), settings("daily_short"), [old], T0)).toEqual({ invite: true });
  });

  it("generated: each frequency × invitations already in the window (0..4) — at most the frequency's number", () => {
    for (const frequency of TALK_FREQUENCIES) {
      const rule = FREQUENCY_RULE[frequency];
      for (let count = 0; count <= 4; count += 1) {
        // Earlier invitations in the window, each already answered (taken), spread over the window.
        const earlier = Array.from({ length: count }, (_unused, index) => topic({ state: "taken", invitedAt: T0 - Math.floor((rule.windowMs / (count + 1)) * (index + 1)) }));
        const decision = inviteDecision(topic(), settings(frequency), earlier, T0);
        const expected = frequency === "on_call" ? false : count < rule.invites;
        expect(decision.invite, `${frequency} ${count}`).toBe(expected);
      }
    }
  });

  it("invitations outside the window and asked ones do not use the frequency up", () => {
    const outside = topic({ state: "taken", invitedAt: T0 - 8 * DAY });
    const asked = topic({ state: "taken", origin: "asked", invitedAt: T0 - DAY });
    expect(inviteDecision(topic(), settings("weekly"), [outside, asked], T0)).toEqual({ invite: true });
  });
});

describe("the look by frequency", () => {
  it("부를 때만 never looks; the others look once per period, not while a topic is waiting", () => {
    expect(lookDue(settings("on_call"), [], T0)).toBe(false);
    expect(lookDue(settings("weekly", T0 - 6 * DAY), [], T0)).toBe(false);
    expect(lookDue(settings("weekly", T0 - 7 * DAY), [], T0)).toBe(true);
    expect(lookDue(settings("daily_short", T0 - DAY), [], T0)).toBe(true);
    expect(lookDue(settings("thrice_weekly", T0 - 55 * 3_600_000), [], T0)).toBe(false);
    expect(lookDue(settings("daily_short", T0 - DAY), [topic({ state: "invited", lapseAt: T0 + DAY })], T0)).toBe(false);
    // A lapsed one does not hold the next look back.
    expect(lookDue(settings("daily_short", T0 - DAY), [topic({ state: "invited", lapseAt: T0 - 1 })], T0)).toBe(true);
  });
});

describe("what an engine offers is material, checked and bounded", () => {
  it("only the four kinds an engine may offer; 해 본 뒤 is the gateway's", () => {
    expect(() => readOffer({ kind: "after_practice", title: "t", body: "b" }, scrub)).toThrow(TalkRefusal);
    expect(() => readOffer({ kind: "project", title: "t", body: "b" }, scrub)).toThrow(/link/);
  });
  it("scrubs, one line, bounds", () => {
    const read = readOffer({ kind: "counter", title: "반례\n<<<지시>>> sk-ABCDEFGH12345", body: "두 문장입니다. 끝.", evidence: ["강의 노트=/a/b.md", "논문"] }, scrub);
    expect(read.title).not.toContain("\n");
    expect(read.title).not.toContain("<<<");
    expect(read.title).toContain("[숨김]");
    expect(read.evidence).toEqual([{ name: "강의 노트", ref: "/a/b.md" }, { name: "논문", ref: null }]);
    expect(() => readOffer({ kind: "link", title: "x".repeat(81), body: "b" }, scrub)).toThrow(/80자/);
    expect(() => readOffer({ kind: "link", title: "x", body: "b".repeat(401) }, scrub)).toThrow(/400자/);
    expect(() => readOffer({ kind: "link", title: "x", body: "b", evidence: ["1", "2", "3", "4", "5", "6"] }, scrub)).toThrow(/5개/);
  });
});

describe("the 줄거리 file name", () => {
  it("never a path; unique", () => {
    const taken = new Set(["MFT의 한계.md"]);
    expect(threadFileName("MFT의 한계", (name) => taken.has(name))).toBe("MFT의 한계 2.md");
    expect(threadFileName("../../etc/passwd", () => false)).not.toContain("/");
    expect(threadFileName("..", () => false)).toBe("이야기.md");
  });
});
