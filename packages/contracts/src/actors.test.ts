import { describe, expect, it } from "vitest";
import { ACTOR_KINDS, actorLine, actorSpeaker, isActorChain, isPersonActor, isRequestActor, type RequestActor } from "./actors.ts";

const samples: RequestActor[] = [
  { kind: "person" }, { kind: "messenger", bindingId: "b1" }, { kind: "schedule", scheduleId: "s1" }, { kind: "hub", workflowId: "w1" },
  { kind: "api" }, { kind: "relay", fromSessionId: "x" }, { kind: "expert", expertId: "e1" }, { kind: "team", runId: "r1", stepId: "t1" },
];

describe("request actors", () => {
  it("has a sample of every kind, each accepted", () => {
    expect(samples.map((actor) => actor.kind)).toEqual(ACTOR_KINDS);
    for (const actor of samples) expect(isRequestActor(actor)).toBe(true);
  });
  it("refuses shapes a caller could invent", () => {
    for (const value of [null, "person", {}, { kind: "owner" }, { kind: "messenger" }, { kind: "team", runId: "r" }, { kind: "expert", expertId: "" }, { kind: "expert", expertId: "e", missionId: 3 }])
      expect(isRequestActor(value)).toBe(false);
    expect(isActorChain({ rootId: "a", depth: 0 })).toBe(true);
    for (const value of [null, { rootId: "", depth: 0 }, { rootId: "a", depth: -1 }, { rootId: "a", depth: 1.5 }]) expect(isActorChain(value)).toBe(false);
  });
  it("counts only a person at this PC or a paired chat as a person", () => {
    expect(samples.filter((actor) => isPersonActor(actor)).map((actor) => actor.kind)).toEqual(["person", "messenger"]);
    expect(isPersonActor(undefined)).toBe(true);
  });
  it("never calls a request a person did not type 'me'", () => {
    for (const actor of samples) {
      const speaker = actorSpeaker(actor, "연구 전문가");
      expect(speaker === "나").toBe(isPersonActor(actor));
      if (actor.kind !== "person") expect(actorLine(actor, "연구 전문가")).toBeTruthy();
    }
    expect(actorLine({ kind: "person" })).toBeNull();
    expect(actorLine({ kind: "expert", expertId: "e" }, "연구 전문가")).toBe("연구 전문가가 보냄");
  });
});
