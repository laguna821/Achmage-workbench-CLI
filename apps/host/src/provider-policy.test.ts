import { describe, expect, it } from "vitest";
import { ACTOR_CHAIN_LIMIT, ACTOR_KINDS, type ActorKind, type Provider, type RequestActor } from "@workbench/contracts";
import { CHAIN_LIMIT_LINE, GEMINI_PERSON_ONLY, GEMINI_REMOTE_REFUSED, chainRefusal, nextChain, providerRefusal, takesOnlyPeople } from "./provider-policy.ts";

// 0.5.7 unit A1: the one provider policy. The table is generated: 8 actor kinds × 3 providers × the Gemini switch on / off.

const ACTOR: Record<ActorKind, RequestActor> = {
  person: { kind: "person" },
  messenger: { kind: "messenger", bindingId: "b1" },
  schedule: { kind: "schedule", scheduleId: "s1" },
  hub: { kind: "hub", workflowId: "w1" },
  api: { kind: "api" },
  relay: { kind: "relay", fromSessionId: "x" },
  expert: { kind: "expert", expertId: "e1" },
  team: { kind: "team", runId: "r1", stepId: "st1" },
};
const PROVIDERS: Provider[] = ["claude", "codex", "gemini"];

/** What the owner's rule says, written independently of the module's table. */
const expected = (provider: Provider, kind: ActorKind, on: boolean): string | null =>
  provider !== "gemini" || on || kind === "person" || kind === "messenger" ? null : GEMINI_PERSON_ONLY;

describe("provider policy table", () => {
  const rows = ACTOR_KINDS.flatMap((kind) => PROVIDERS.flatMap((provider) => [true, false].map((on) => [kind, provider, on] as const)));
  it("covers every actor kind", () => expect(rows).toHaveLength(8 * 3 * 2));
  it.each(rows)("%s → %s, switch on=%s", (kind, provider, on) => {
    expect(providerRefusal(provider, ACTOR[kind], { geminiUnattended: on })).toBe(expected(provider, kind, on));
  });
  it("an absent actor is a person at this PC", () => {
    expect(providerRefusal("gemini", undefined, { geminiUnattended: false })).toBeNull();
  });
  it("the remote gets 0.5.6's remote line", () => {
    expect(providerRefusal("gemini", ACTOR.relay, { geminiUnattended: false }, "remote")).toBe(GEMINI_REMOTE_REFUSED);
    expect(providerRefusal("gemini", ACTOR.relay, { geminiUnattended: true }, "remote")).toBeNull();
  });
  it("0.5.6's lines are kept word for word", () => {
    expect(GEMINI_PERSON_ONLY).toBe("Gemini는 사람이 직접 보내는 요청에만 씁니다. 예약, 자동화, 다른 대화가 넘기는 일에는 쓰지 않습니다.");
    expect(GEMINI_REMOTE_REFUSED).toBe("Gemini 대화에는 다른 AI가 일을 넘길 수 없습니다. 메뉴 › 대화 바꾸기로 그 대화에 직접 들어가 보내 주세요.");
  });
  it("takesOnlyPeople", () => {
    expect(takesOnlyPeople("gemini", { geminiUnattended: false })).toBe(true);
    expect(takesOnlyPeople("gemini", { geminiUnattended: true })).toBe(false);
    expect(takesOnlyPeople("claude", { geminiUnattended: false })).toBe(false);
  });
});

describe("chains", () => {
  it("a person's own request starts at depth 1, rooted at the new request", () => {
    expect(nextChain(null, "r2")).toEqual({ rootId: "r2", depth: 1 });
    expect(nextChain({ requestId: "r1", actor: { kind: "person" } }, "r2")).toEqual({ rootId: "r2", depth: 1 });
    expect(nextChain({ requestId: "r1", actor: { kind: "messenger", bindingId: "b" } }, "r2")).toEqual({ rootId: "r2", depth: 1 });
  });
  it("a request not sent by a person is the root", () => {
    expect(nextChain({ requestId: "r1", actor: { kind: "schedule", scheduleId: "s" } }, "r2")).toEqual({ rootId: "r1", depth: 1 });
  });
  it("one deeper each hand-over; depth 4 passes, the fifth is refused", () => {
    let chain = nextChain(null, "r0");
    const seen = [chain.depth];
    for (let hop = 1; hop <= 4; hop++) { chain = nextChain({ requestId: `r${hop}`, chain }, `r${hop + 1}`); seen.push(chain.depth); }
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(chain.rootId).toBe("r0");
    expect(chainRefusal({ rootId: "r0", depth: ACTOR_CHAIN_LIMIT })).toBeNull();
    expect(chainRefusal(chain)).toBe(CHAIN_LIMIT_LINE);
    expect(chainRefusal(undefined)).toBeNull();
  });
});
