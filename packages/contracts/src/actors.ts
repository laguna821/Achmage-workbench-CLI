// Who sent a request (0.5.7). Until now only a paired messenger chat was recorded (`RequestOrigin`) and
// everything else that was not a person carried one flag (`automated`). Experts, project teams and the
// provider policy need to know which of them it was.
//
// An actor is written by the gateway only: it is never read from an HTTP body, a tool's arguments or a
// conversation's text (the same rule as `RequestOrigin`). It travels with the request, with the request
// while it waits in a queue, and on its user item.

/** The sender of a request. */
export type RequestActor =
  /** Typed at this PC (or a paired device's screen). */
  | { kind: "person" }
  /** Typed in a paired messenger chat (the request also carries its `RequestOrigin`). */
  | { kind: "messenger"; bindingId: string }
  | { kind: "schedule"; scheduleId: string }
  /** A signed outside event (the event hub's workflow). */
  | { kind: "hub"; workflowId: string }
  /** The automation API (`POST /api/automation/submit`) called by something else. */
  | { kind: "api" }
  /** Another conversation handing work over: 세션 잇기, 보내기, the messenger remote's start / tell. */
  | { kind: "relay"; fromSessionId: string }
  /** An expert acting for one of its standing missions (or asked by name). */
  | { kind: "expert"; expertId: string; missionId?: string }
  /** A step of a project team's workflow run. */
  | { kind: "team"; runId: string; stepId: string };

export type ActorKind = RequestActor["kind"];

export const ACTOR_KINDS: ActorKind[] = ["person", "messenger", "schedule", "hub", "api", "relay", "expert", "team"];

/**
 * How far a request is from the person who started the chain: every hand-over by something that is not a
 * person adds one. Written by the gateway from its own records of the request that caused this one —
 * never from the sender's text, so a model cannot reset it.
 */
export type ActorChain = { rootId: string; depth: number };

/** A request this deep in a chain is refused (the fifth hand-over). */
export const ACTOR_CHAIN_LIMIT = 4;

/** A person at a keyboard or a phone sent it (the only senders the 0.5.6 Gemini rule let through). */
export const isPersonActor = (actor: RequestActor | null | undefined): boolean => !actor || actor.kind === "person" || actor.kind === "messenger";

export const isRequestActor = (value: unknown): value is RequestActor => {
  if (!value || typeof value !== "object") return false;
  const actor = value as Record<string, unknown>;
  const text = (key: string) => typeof actor[key] === "string" && (actor[key] as string).length > 0 && (actor[key] as string).length <= 200;
  switch (actor.kind) {
    case "person": case "api": return true;
    case "messenger": return text("bindingId");
    case "schedule": return text("scheduleId");
    case "hub": return text("workflowId");
    case "relay": return text("fromSessionId");
    case "expert": return text("expertId") && (actor.missionId === undefined || text("missionId"));
    case "team": return text("runId") && text("stepId");
    default: return false;
  }
};

export const isActorChain = (value: unknown): value is ActorChain => {
  if (!value || typeof value !== "object") return false;
  const chain = value as Record<string, unknown>;
  return typeof chain.rootId === "string" && chain.rootId.length > 0 && Number.isSafeInteger(chain.depth) && (chain.depth as number) >= 0;
};

/**
 * The one line a conversation shows above a request that a person did not type here ("예약이 보냄").
 * `name`: the expert's, the team role's or the other conversation's name when the caller knows it.
 * Null for a person at this PC (nothing is shown).
 */
export function actorLine(actor: RequestActor | null | undefined, name?: string | null): string | null {
  if (!actor) return null;
  const named = (fallback: string) => (name?.trim() ? name.trim() : fallback);
  switch (actor.kind) {
    case "person": return null;
    case "messenger": return "휴대폰 메신저에서 보냄";
    case "schedule": return "예약이 보냄";
    case "hub": return "외부 사건이 보냄";
    case "api": return "자동 실행 요청";
    case "relay": return `${named("다른 대화")}에서 넘어옴`;
    case "expert": return `${named("전문가")}가 보냄`;
    case "team": return `${named("프로젝트 팀")}의 단계`;
  }
}

/** The name an exported conversation gives the sender (never "나" for a request a person did not type). */
export function actorSpeaker(actor: RequestActor | null | undefined, name?: string | null): string {
  if (!actor || actor.kind === "person" || actor.kind === "messenger") return "나";
  const named = (fallback: string) => (name?.trim() ? name.trim() : fallback);
  switch (actor.kind) {
    case "schedule": return "예약";
    case "hub": return "외부 사건";
    case "api": return "자동 실행";
    case "relay": return named("다른 대화");
    case "expert": return named("전문가");
    case "team": return named("프로젝트 팀");
  }
}
