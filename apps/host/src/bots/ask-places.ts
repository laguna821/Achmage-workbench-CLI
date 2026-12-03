import { ASK_SENTENCE_MARK, type AskAnswer, type AskCited, type AskPlace, type AskSegment, type AskSentenceKind } from "@workbench/contracts";
import { placeKey } from "./ask-material.ts";

// An answer of an ask conversation, read BY RULE (0.5.8 54b): the engine's words are never changed, only split and
// linked. No model judges anything here.
//
//  - Sentences: a line that starts with 「기록:」 / 「추론:」 / 「기록에 없음:」 (a list mark before it allowed) is of that
//    kind; any other line is "plain" (shown without a mark). The first non-empty line is the conclusion.
//  - Places: every 「…」 in the answer is looked up in the record's index (placeKey: NFC, one middle dot, spaces folded).
//    Found → linked to what it opens. Not found, but shaped like a place (it starts with a place word, or ends in 「N판」 /
//    「N단계」) → marked 「기록에서 찾지 못한 근거」. Any other quotation (a title, a word) is left as words.

const MARKS: [AskSentenceKind, RegExp][] = [
  // 「기록에 없음」 first: it starts with 「기록」.
  ["absent", new RegExp(`^\\s*(?:[-*•·]\\s*)?\\[?(?:${ASK_SENTENCE_MARK.absent}|기록에 없습니다)\\]?\\s*[:：]\\s*`)],
  ["record", new RegExp(`^\\s*(?:[-*•·]\\s*)?\\[?${ASK_SENTENCE_MARK.record}\\]?\\s*[:：]\\s*`)],
  ["inferred", new RegExp(`^\\s*(?:[-*•·]\\s*)?\\[?(?:${ASK_SENTENCE_MARK.inferred}|추측)\\]?\\s*[:：]\\s*`)],
];

/** Words a place name starts with (the grammar of ask-material.ts). */
const PLACE_WORDS = /^(일감|작전지도|업무일지|사람의 장부|정한 카드|손댄 까닭|사안|역할 노트|줄거리|상시 임무|임무 실행|인계|결과)(\s|$|「|\/)/;
const PLACE_TAIL = /(\d+\s*판|\d+\s*단계)(\s*\(\d+번째\))?$/;

/** Whether a quotation is meant as a place of the record (so that not finding it is worth a mark). */
export function looksLikePlace(text: string): boolean {
  const key = placeKey(text);
  return PLACE_WORDS.test(key) || PLACE_TAIL.test(key);
}

export function indexPlaces(places: readonly AskPlace[]): Map<string, AskPlace> {
  const index = new Map<string, AskPlace>();
  for (const place of places) if (!index.has(placeKey(place.label))) index.set(placeKey(place.label), place);
  return index;
}

/** Every 「…」 of a text (innermost brackets of a nested name are kept: 「일감 「HNMR」」 is one name). */
export function quotations(text: string): string[] {
  const out: string[] = [];
  let depth = 0, start = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "「") { if (depth === 0) start = index + 1; depth += 1; }
    else if (char === "」" && depth > 0) { depth -= 1; if (depth === 0 && start >= 0) { out.push(text.slice(start, index)); start = -1; } }
  }
  return out;
}

export function cite(text: string, index: ReadonlyMap<string, AskPlace>): AskCited[] {
  const cited: AskCited[] = [];
  const seen = new Set<string>();
  for (const quoted of quotations(text)) {
    const key = placeKey(quoted);
    if (!key || seen.has(key)) continue;
    const place = index.get(key) ?? null;
    if (place) { seen.add(key); cited.push({ label: quoted, found: true, place }); continue; }
    if (looksLikePlace(quoted)) { seen.add(key); cited.push({ label: quoted, found: false, place: null }); }
  }
  return cited;
}

export function segmentsOf(text: string, index: ReadonlyMap<string, AskPlace>): AskSegment[] {
  const out: AskSegment[] = [];
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (!raw.trim()) continue;
    let kind: AskSentenceKind = "plain", body = raw.trim();
    for (const [mark, pattern] of MARKS) {
      const found = pattern.exec(raw);
      if (found) { kind = mark; body = raw.slice(found[0].length).trim(); break; }
    }
    if (!body && kind === "absent") body = "기록에 없습니다.";
    if (!body) continue;
    out.push({ kind, text: body, cited: cite(body, index) });
  }
  return out;
}

/** One answer read by rule: the conclusion (first line), the segments, the places not found (once each). */
export function readAnswer(input: { itemId: string; at: number; question: string | null; text: string }, index: ReadonlyMap<string, AskPlace>): AskAnswer {
  const segments = segmentsOf(input.text, index);
  const notFound: string[] = [];
  for (const segment of segments) for (const entry of segment.cited) if (!entry.found && !notFound.includes(entry.label)) notFound.push(entry.label);
  return { itemId: input.itemId, at: input.at, question: input.question, conclusion: segments[0] ?? null, segments: segments.slice(1), notFound };
}
