import { CARD_PLACE_LABEL, SCREEN_LINK_LABEL, messengerMay, MESSENGER_COMMAND_LABEL, type CardPassage, type CardPlace, type CardsList, type ChannelKind, type MessengerCommand, type PersonCard } from "@workbench/contracts";
import { splitRich } from "./format.ts";
import type { Mark } from "./types.ts";

// The person's card as messenger messages, BY RULE from a `PersonCard` (0.5.8 unit 51c; plan § 5.10 M1, rule 16 ①):
// the first line tells urgency without opening anything (who · waits for what), the second what stays stopped if nobody
// answers — that is what a notification shows while the person drives; then the four lines and what the stop prevents;
// then the basis IN FULL (split over as many messages as the limits need, never cut, never "…"); then one line per choice
// with its effect, a widening choice saying so. Pure: no clock, no I/O.
//
// Security round (review findings 5, 11, 13, the /word note): text an engine, a creator or a person's file can influence
// cannot forge a line of the bot —
//  - names and titles are ONE line;
//  - every line of a multi-line field (the command, the question, places, documents, the record lines) starts with
//    「│ 」 and the block is a code block on Telegram (`pre`: no bot-command links, no formatting); Slack gets plain_text;
//  - every value the bot quotes after a label is code (`code` mark) on Telegram;
//  - control, format and filler characters are SHOWN as ⟦U+XXXX⟧, never deleted: what is shown is what runs;
//  - a member's picks are numbered (「답 1」 …) — the engine's words are never a button label alone.

/** Characters that would hide or fake something (C0/C1 controls but \n and \t, format characters, Hangul fillers, …). */
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029\u034f\u115f\u1160\u180e\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;
const escape = (char: string) => `⟦U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`;

/** Text as shown: every hidden character written out as ⟦U+XXXX⟧; line breaks and tabs kept. */
export function visible(text: string): string {
  return text.replace(HIDDEN, (char) => (char === "\n" || char === "\t" ? char : escape(char)));
}
/** One line (a name, a title, a value after a label): line breaks become spaces, the rest as `visible`. */
export function oneLine(text: string): string {
  return visible(text.replace(/[\n\t]+/g, " ")).replace(/ {2,}/g, " ").trim();
}
/** One item of a list (a place, a document): one line, a line break inside it written out too. */
export function item(text: string): string {
  return text.replace(HIDDEN, escape).replace(/[\n\t]/g, escape);
}
/** The prefix of every line of a quoted (engine-influenced) block. */
export const QUOTE = "│ ";
/** A multi-line field as a quoted block: every line prefixed, so none can start like a line of the bot. */
export function quoted(text: string): string {
  return visible(text).split("\n").map((line) => `${QUOTE}${line}`).join("\n");
}

/** Text with marks, built from pieces: the bot's own words, a quoted one-line value (`code`), a quoted block (`pre`). */
type Piece = { text: string; as?: "code" | "pre" };
export type Marked = { text: string; marks: Mark[] };
function build(pieces: Piece[]): Marked {
  let text = "";
  const marks: Mark[] = [];
  for (const piece of pieces) {
    if (piece.as && piece.text.length) marks.push({ type: piece.as, offset: text.length, length: piece.text.length });
    text += piece.text;
  }
  return { text, marks };
}
const bot = (text: string): Piece => ({ text });
const value = (text: string): Piece => ({ text: oneLine(text), as: "code" });
const block = (text: string): Piece => ({ text, as: "pre" });

/** Whether a choice may be decided from a messenger at this level (the one rule: contracts `messengerMay`). */
export function allowedAt(level: MessengerCommand, choiceId: string): boolean {
  return messengerMay(level, "card", choiceId);
}

/** The one line a choice gets when this messenger may not decide it. */
export function whereToDecide(level: MessengerCommand, kind: ChannelKind): string {
  const name = kind === "slack" ? "Slack" : "텔레그램";
  return level === "off"
    ? `${name}의 메신저 지휘가 꺼져 있습니다. PC(또는 설정 › 메신저에서 지휘를 켠 뒤 여기)에서 정해 주세요.`
    : `이 선택은 넓히거나 보내는 것이라 PC에서 정해 주세요. ${name}는 「${MESSENGER_COMMAND_LABEL[level]}」로 두셨습니다(설정 › 메신저).`;
}

/** A member's pick: the button carries 「답 N」, the words are in the message body. */
export const pickLabel = (choiceId: string) => `답 ${Number(choiceId.slice(5)) + 1}`;
/** The label a choice's button shows. */
export const buttonLabel = (choice: { id: string; label: string }) => (choice.id.startsWith("pick:") ? pickLabel(choice.id) : oneLine(choice.label));

/** Every basis field of the card AS WRITTEN (raw; HC-22 compares the messenger text with these, nothing cleaned). */
export function basisFields(card: PersonCard): string[] {
  const b = card.basis;
  return [
    ...(b.request ? [b.request.text, ...(b.request.cwd ? [b.request.cwd] : []), ...(b.request.tool ? [b.request.tool] : [])] : []),
    ...b.places, ...(b.rule ? [b.rule] : []), ...b.documents.map((doc) => doc.name), ...b.counts.map((count) => count.label), ...b.lines,
  ].filter((field) => field.trim());
}

/** What the messenger shows back as what was written: ⟦U+XXXX⟧ read as the character, the quote prefix taken off. */
export function unshown(text: string): string {
  return text.split("\n").map((line) => (line.startsWith(QUOTE) ? line.slice(QUOTE.length) : line)).join("\n")
    .replace(/⟦U\+([0-9A-F]{4,6})⟧/g, (_all, hex: string) => String.fromCodePoint(parseInt(hex, 16)));
}

export type CardParts = Marked & {
  /** The first two lines (what the notification shows). */
  head: string;
};

export function cardParts(card: PersonCard, header: string | null = null, screen: string | null = null): CardParts {
  const b = card.basis;
  const pieces: Piece[] = [
    // The notification's two lines: the project (one line) and the headline as one quoted value; what stays stopped.
    value(`${header ? `「${oneLine(header)}」 ` : ""}${card.headline}`), bot("\n그대로 두면: "), value(card.stopped),
    bot("\n\n판단할 것: "), bot(card.judgement),
    bot("\n끝난 것: "), value(card.done),
    bot("\n지금 멈춘 것: "), value(card.stopped),
    bot("\n그만두면 지켜지는 것: "), value(card.kept),
    bot("\n이 멈춤이 막는 것: "), bot(card.prevents),
    bot("\n\n근거"),
  ];
  let any = false;
  if (b.request) {
    any = true;
    pieces.push(bot("\n요청("), value(b.request.kind), ...(b.request.tool ? [bot(" · "), value(b.request.tool)] : []), bot(") 원문 전부:\n"), block(quoted(b.request.text)));
    if (b.request.cwd) pieces.push(bot("\n실행 위치:\n"), block(quoted(item(b.request.cwd))));
  }
  if (b.places.length) { any = true; pieces.push(bot("\n건드리는 곳:\n"), block(b.places.map((place) => `${QUOTE}${item(place)}`).join("\n"))); }
  if (b.rule) { any = true; pieces.push(bot("\n걸린 규칙: "), value(b.rule)); }
  if (b.documents.length) { any = true; pieces.push(bot("\n문서:\n"), block(b.documents.map((doc) => `${QUOTE}${item(doc.name)}${doc.revision !== null ? ` (판 ${doc.revision})` : ""}`).join("\n"))); }
  if (b.counts.length) { any = true; for (const count of b.counts) pieces.push(bot("\n"), value(count.label), bot(`: ${count.value}`)); }
  // 0.5.8 53b: a draft's whole text (recipients, subject, every line of the body, attachments) under its own label.
  if (b.lines.length) { any = true; pieces.push(bot(card.kind === "outward" ? "\n초안 전부(팀원이 쓴 글 그대로):\n" : "\n기록:\n"), block(b.lines.map((line) => quoted(line)).join("\n"))); }
  if (!any) pieces.push(bot(": (이 카드에는 따로 적을 근거가 없습니다)"));
  pieces.push(bot("\n\n고를 수 있는 것"));
  for (const choice of card.choices) {
    const pick = choice.id.startsWith("pick:");
    pieces.push(bot(`\n- ${pick ? `${pickLabel(choice.id)} — 팀원이 적은 답: ` : ""}`), ...(pick ? [value(choice.label), bot(": ")] : [bot(`${oneLine(choice.label)}: `)]), value(choice.effect),
      bot(`${choice.widens ? " (허락 범위를 넓힙니다)" : ""}${choice.outward ? " (바깥으로 나갑니다)" : ""}${choice.text ? " (답을 글로 적습니다)" : ""}`));
  }
  // 0.5.8 54c: 「화면에서 열기」 — the same card on the phone screen, only when the gateway knows a phone's address (the
  // bot's own line, after everything; no address → no line).
  if (screen) pieces.push(bot(`\n\n${SCREEN_LINK_LABEL}: ${screen}`));
  const made = build(pieces);
  return { ...made, head: made.text.split("\n").slice(0, 2).join("\n") };
}

/** The card's text cut into messages of at most `limit` (the buttons go on the last; nothing lost, no "…"). */
export function partsOfCard(card: Marked, limit: number): Marked[] {
  return splitRich(card.text, card.marks, limit);
}

/** The message a decided card becomes (its buttons gone): what was chosen, where, when. */
export function decidedLine(headline: string, label: string, place: CardPlace | string, at: number): Marked {
  const when = new Date(at);
  const stamp = `${when.getMonth() + 1}월 ${when.getDate()}일 ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
  const where = CARD_PLACE_LABEL[place as CardPlace] ?? "다른 곳";
  return build([bot("정함: "), bot(label), bot(` (${where}에서 · ${stamp})\n`), value(headline)]);
}

/** A card that changed after it was sent (a new one follows), or that no longer waits without a recorded decision. */
export const CHANGED_LINE = "바뀌었습니다. 새 카드를 아래에 보냈습니다. 이 메시지의 버튼은 더 쓰지 않습니다.";
export const GONE_LINE = "더 기다리지 않습니다(다른 곳에서 정했거나 일이 바뀌었습니다).";
export const lineWith = (line: string, headline: string): Marked => build([bot(`${line}\n`), value(headline)]);

// ── 지금 판 (M2) ─────────────────────────────────────────────────────────────────────────────

/** One line per waiting thing, in the list's own order (cards first as the PC's 지금, then what goes on by itself). */
export function boardLines(list: Pick<CardsList, "cards" | "passages">): { cards: string[]; passages: string[] } {
  return {
    cards: list.cards.map((card, index) => `${index + 1}. ${oneLine(card.headline)}${card.subject.work ? ` — ${oneLine(card.subject.work)}` : ""}`),
    passages: list.passages.map((entry: CardPassage) => `· ${oneLine(entry.line)}${entry.subject.work ? ` — ${oneLine(entry.subject.work)}` : ""}`),
  };
}

/** The board as marked parts (Telegram; Slack's DM fallback): the first part is the one pinned. The items are one code block. */
export function boardText(list: Pick<CardsList, "cards" | "passages" | "at">, limit: number): Marked[] {
  const { cards, passages } = boardLines(list);
  // No clock in it: a board whose only change is the time would be edited every minute (the messenger shows when it was edited).
  const made = build([
    bot(`지금 판\n결정을 기다리는 것 ${cards.length}건${passages.length ? ` · 저절로 가는 것 ${passages.length}건` : ""}\n\n`),
    ...(cards.length ? [block(cards.join("\n"))] : [bot("기다리는 결정이 없습니다.")]),
    ...(passages.length ? [bot("\n\n저절로 가는 것\n"), block(passages.join("\n"))] : []),
    bot("\n\n카드마다 따로 보낸 메시지의 버튼으로 정합니다. 「지금」이라고 보내면 이 판을 다시 보냅니다."),
  ]);
  return splitRich(made.text, made.marks, limit);
}

/** Slack Home tab blocks (≤ 100): a header, one section per item; what does not fit is named "외 N건 — PC의 지금에서". */
export function boardBlocks(list: Pick<CardsList, "cards" | "passages" | "at">, max = 100): Record<string, unknown>[] {
  const { cards, passages } = boardLines(list);
  const section = (text: string) => ({ type: "section", text: { type: "plain_text", text: text.length > 3000 ? `${text.slice(0, 2990)} (계속은 PC)` : text, emoji: false } });
  const blocks: Record<string, unknown>[] = [
    { type: "header", text: { type: "plain_text", text: "지금 판", emoji: false } },
    section(`결정을 기다리는 것 ${cards.length}건${passages.length ? ` · 저절로 가는 것 ${passages.length}건` : ""}`),
  ];
  const items = [...cards, ...(passages.length ? ["저절로 가는 것", ...passages] : [])];
  if (!cards.length) items.unshift("기다리는 결정이 없습니다.");
  const room = max - blocks.length - 1;
  const shown = items.length > room + 1 ? items.slice(0, room) : items;
  for (const entry of shown) blocks.push(section(entry));
  const left = items.length - shown.length;
  if (left > 0) blocks.push(section(`외 ${left}건 — PC의 지금에서`));
  return blocks;
}
