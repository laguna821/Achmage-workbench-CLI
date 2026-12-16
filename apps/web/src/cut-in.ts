import { STEER_REFUSAL_LINE, type SendResult, type Session } from "@workbench/contracts";
import { isBusy } from "./state.ts";

/**
 * 0.6.4 K2: whether a press cuts in (Enter / the 끼어들기 key), one rule for every engine and every place that
 * writes to a conversation (the main chat, a web tab's AI, a document's AI). While the engine works, waits for a card
 * or stops, the request is offered to the running turn and the gateway says what became of it (a card or a stop
 * first: it goes once that ends). A request to plan first, or one that edits or makes a document, is a turn of its
 * own: it waits for the end ("끝나면 보내기"), as the gateway would decide anyway.
 */
export const canCutIn = (session: Session | null | undefined, request: { plan?: boolean; edits?: boolean } = {}) =>
  isBusy(session ?? undefined) && !request.plan && !request.edits;

const QUEUED_LINE = "작업이 끝나면 이어서 보냅니다. 입력창 위에서 고치거나 지울 수 있습니다.";
const INTERRUPT_LINE = "하던 작업을 멈추고 이 요청부터 보냅니다.";

/** The composer's notice after a send: why a cut-in waits, what a stop-and-send does; nothing when it went in. */
export function sendNotice(result: SendResult, mode: "auto" | "queue" | "interrupt" | "steer"): string | null {
  if (result.delivery !== "queued") return null;
  if (result.refusal) return STEER_REFUSAL_LINE[result.refusal];
  return mode === "interrupt" ? INTERRUPT_LINE : QUEUED_LINE;
}

/** After 지금 끼어들기 / 멈추고 바로 보내기 in the waiting list (the row itself keeps the reason as its line). */
export function queuedSendNotice(result: SendResult, mode: "steer" | "interrupt"): string | null {
  if (result.delivery !== "queued" || result.waitingFor === "slot") return null;
  if (result.refusal) return STEER_REFUSAL_LINE[result.refusal];
  return mode === "interrupt" ? INTERRUPT_LINE : null;
}
