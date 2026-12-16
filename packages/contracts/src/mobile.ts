// Command from the messengers (0.5.8 unit 51c; plan ux/backlog-058.md § 4 rule 16, § 5.10 M1 · M2, HC-22 – 26).
//
// Whatever can be decided on the PC can be decided in Telegram / Slack — the card carries its full basis, the decision is
// bound to the revision that was shown, the place is recorded — and the person sets how much command each messenger has.

import type { ChannelKind } from "./channels.ts";

/**
 * How much a messenger may decide: everything (default), only read and stop (widening and sending choices answer one
 * line saying where to decide), or nothing (no cards, no 지금 판; a press answers that command is off).
 */
export type MessengerCommand = "all" | "read_stop" | "off";
export const MESSENGER_COMMANDS: MessengerCommand[] = ["all", "read_stop", "off"];
export const MESSENGER_COMMAND_LABEL: Record<MessengerCommand, string> = { all: "전부", read_stop: "읽기와 세우기만", off: "끔" };
/** What each level means, in one line for the settings screen. */
export const MESSENGER_COMMAND_LINE: Record<MessengerCommand, string> = {
  all: "PC에서 정할 수 있는 것은 이 메신저에서도 정합니다(언제나 거절하는 목록은 어디서도 풀리지 않습니다).",
  read_stop: "카드와 지금 판을 받고, 거절 · 여기까지 · 보류 · 범위 좁히기 · 멈춤처럼 세우는 것만 정합니다. 승인 · 넓히기 · 보내기(카드, 제안 메시지, 대화의 허용 버튼 모두)는 PC에서 정합니다.",
  off: "카드도 지금 판도 보내지 않고, 메신저의 어떤 결정 버튼도 듣지 않습니다. 대화와 「멈춰」는 그대로 됩니다.",
};

/**
 * Security round, finding 2 — THE rule of what a messenger may do at a level, for every path that decides or widens:
 * the cards, the core's own approval buttons, the 0.5.7 offers, 52a's talk buttons and the typed words. The gateway calls
 * it (channels/core.ts before a press is used; channels/cardmsg.ts for typed words); nothing else decides it.
 *  - "chat": the 0.5.7 remote itself (menus, the chat's own answers, files) — not a decision; every level.
 *  - "read": shows something (계획 보기, 범위 수정's list, 준비 다시 확인) — every level.
 *  - "halt": the stop / pause words — every level (stopping is never switched off).
 *  - "stop": choices that refuse, keep, narrow or put off — 전부 and 읽기와 세우기만.
 *  - "decide": choices that widen, approve, send or start something — 전부 only.
 * A card's choice is "stop" when it is in STOP_CHOICES, else "decide". A button kind not in the table is "chat".
 */
export type MessengerAction = "chat" | "read" | "halt" | "stop" | "decide";
export const STOP_CHOICES = ["deny", "end", "snooze", "decline", "dismiss", "drop_all", "keep", "withdraw"] as const;
export const BUTTON_ACTION: Record<string, MessengerAction> = {
  // channels/core.ts
  approve: "decide", "full-access": "decide", decline: "stop", "office-pick": "decide",
  choice: "chat", continue: "chat", leave: "chat", retry: "chat", "full-answer": "chat", "last-answer": "chat", "file-get": "chat", "file-page": "chat", "file-rest": "chat",
  menu: "chat", enter: "chat", "remote-back": "chat", move: "chat",
  // bots/offer-service.ts (0.5.7 proposals in the messenger)
  "offer-view": "read", "offer-narrow": "read", "offer-recheck": "read", "offer-narrow-pick": "stop", "offer-snooze": "stop", "offer-case-snooze": "stop",
  "offer-make": "decide", "offer-accept": "decide", "offer-case-plan": "decide",
  // bots/talk-messenger.ts (52a)
  "talk-later": "stop", "talk-never-revive": "stop", "weekly-keep": "decide", "talk-take": "decide", "talk-keep": "decide", "talk-project": "decide",
  // channels/table-messenger.ts (0.5.8 54a 원탁): driving the room is a decision; 그만 is a stop word, 마치기 a stop.
  "table-call": "decide", "table-pass": "decide", "table-all": "decide", "table-say": "decide", "table-conclude": "decide", "table-keep": "decide", "table-open": "decide",
  "table-stop": "halt", "table-end": "stop",
  // channels/cardmsg.ts (0.6.4 E3): the team's access under an approval made here — narrowing is a stop, widening a decision.
  "team-access-plan": "stop", "team-access-local": "decide",
  // typed words (channels/cardmsg.ts)
  "tools-keep": "stop", pause: "halt", resume: "decide", answer: "decide",
};
export function messengerAction(kind: string, choiceId?: string | null): MessengerAction {
  if (kind === "card") return choiceId && (STOP_CHOICES as readonly string[]).includes(choiceId) ? "stop" : "decide";
  return BUTTON_ACTION[kind] ?? "chat";
}
export function messengerMay(level: MessengerCommand, kind: string, choiceId?: string | null): boolean {
  const action = messengerAction(kind, choiceId);
  if (action === "chat" || action === "read" || action === "halt") return true;
  if (level === "all") return true;
  return level === "read_stop" && action === "stop";
}

/** `GET|POST /api/channels/command` — per messenger. */
export type MessengerCommandState = Record<ChannelKind, MessengerCommand>;

/** `GET /api/channels/slack/bots/:botId/scopes` — 「다시 확인」 after a re-install (the scopes read again from Slack). */
export type SlackScopeCheck = {
  /** Read now: true; false when Slack could not be reached. */
  read: boolean;
  /** Slack refused the stored bot token (the re-install may have issued a new one): the token step again. */
  tokenRefused: boolean;
  held: string[];
  /** Required (0.5.7's five): a missing one stops the connection. */
  missingRequired: string[];
  /** Optional (project channels, the pinned board): missing ones only keep the DM threads. */
  missingOptional: string[];
  /** Whether the app has shown its Home tab (an app_home_opened arrived), so 지금 판 is there. */
  home: boolean;
};

/** Words of the messenger side shared by the gateway and the screen. */
export const MOBILE_WORDS = {
  board: "지금 판",
  pause: "멈춰",
  resume: "이어",
  /** Telegram needs no step from the person. */
  telegramTopics: "주제는 Workbench가 켭니다. 프로젝트와 전문가마다 주제가 하나씩 생깁니다.",
} as const;
