import { ACTOR_CHAIN_LIMIT, isPersonActor, type ActorChain, type Provider, type RequestActor } from "@workbench/contracts";

// Which engine takes a request from which sender (0.5.7, ux/backlog-057.md § 4.1). One table: every place that
// used to ask "is this engine person-only?" (a schedule, the automation API, a hub event, a hand-over between
// conversations, the messenger's remote) asks `providerRefusal` instead. A later rule (another engine, a condition)
// is one line in RULES.
//
// 0.5.6 let Gemini take only what a person sends, because Google's terms then forbade third-party use. Google's
// terms § 6 of 2026-12-01 permit an unmodified `agy acp` behind another UI, as a tool or subagent and headless, so
// 0.5.7 lifts the rule; the switch "예약 · 자동 실행 · 다른 대화가 넘기는 일에도 쓰기" (설정 › AI 엔진 › Gemini,
// default on) brings back 0.5.6's rule word for word when it is off (in case the terms change again).

/** What the policy reads from the settings. */
export type ProviderPolicySettings = {
  /** 설정 › AI 엔진 › Gemini › 예약 · 자동 실행 · 다른 대화가 넘기는 일에도 쓰기 (default on). */
  geminiUnattended: boolean;
};

export const DEFAULT_POLICY_SETTINGS: ProviderPolicySettings = { geminiUnattended: true };

/** 0.5.6's line where Gemini was refused (unchanged, so the switch off says what 0.5.6 said). */
export const GEMINI_PERSON_ONLY = "Gemini는 사람이 직접 보내는 요청에만 씁니다. 예약, 자동화, 다른 대화가 넘기는 일에는 쓰지 않습니다.";
/** 0.5.6's line when the messenger's remote hands work to a Gemini conversation. */
export const GEMINI_REMOTE_REFUSED = "Gemini 대화에는 다른 AI가 일을 넘길 수 없습니다. 메뉴 › 대화 바꾸기로 그 대화에 직접 들어가 보내 주세요.";

/** Who an engine takes requests from: true = it takes this sender. */
const RULES: Record<Provider, (actor: RequestActor, settings: ProviderPolicySettings) => boolean> = {
  claude: () => true,
  codex: () => true,
  gemini: (actor, settings) => settings.geminiUnattended || isPersonActor(actor),
};

/** Where the refusal is said: in the conversation / to the caller (default), or to the messenger's remote. */
export type PolicySurface = "request" | "remote";

/**
 * Whether `provider` takes a request from `actor`: null when it does, else the one Korean line that says why not.
 * An absent actor is a person at this PC (requests of earlier builds and the composer carry none).
 */
export function providerRefusal(provider: Provider, actor: RequestActor | null | undefined, settings: ProviderPolicySettings, surface: PolicySurface = "request"): string | null {
  const sender = actor ?? { kind: "person" as const };
  if (RULES[provider](sender, settings)) return null;
  return surface === "remote" ? GEMINI_REMOTE_REFUSED : GEMINI_PERSON_ONLY;
}

/** True when the engine takes only a person's requests under these settings (the remote's engine choice asks this). */
export const takesOnlyPeople = (provider: Provider, settings: ProviderPolicySettings) => !RULES[provider]({ kind: "api" }, settings);

// ── chains ─────────────────────────────────────────────────────────────────────────────────────────

/** The line where a hand-over would go deeper than ACTOR_CHAIN_LIMIT. */
export const CHAIN_LIMIT_LINE = `AI끼리 넘긴 일이 ${ACTOR_CHAIN_LIMIT}번 이어져 더 넘기지 않았습니다. 사람이 확인한 뒤 직접 보내 주세요.`;

/** The request that caused a hand-over, as the gateway recorded it (never read from text or a body). */
export type ChainCause = { requestId: string; actor?: RequestActor | null; chain?: ActorChain | null } | null;

/**
 * The chain of a request handed over because of `cause`. A cause already in a chain: one deeper, same root. A cause
 * sent by something that is not a person (a schedule, an outside event): it is the root, this is depth 1. A person's
 * own request (or none): this request is the root, depth 1.
 */
export function nextChain(cause: ChainCause, requestId: string): ActorChain {
  if (cause?.chain) return { rootId: cause.chain.rootId, depth: cause.chain.depth + 1 };
  if (cause && cause.actor && !isPersonActor(cause.actor)) return { rootId: cause.requestId, depth: 1 };
  return { rootId: requestId, depth: 1 };
}

/** Null when a request this deep may go; else the line. */
export const chainRefusal = (chain: ActorChain | null | undefined): string | null => (chain && chain.depth > ACTOR_CHAIN_LIMIT ? CHAIN_LIMIT_LINE : null);
