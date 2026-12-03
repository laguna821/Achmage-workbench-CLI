// The one list of characters the engine tools' text cleaners remove or flatten (0.5.7 security round, finding 10), used
// by draft.ts `cleanText`, expert-draft.ts `cleanBlock`, run-text.ts, peer-read.ts `unframe` and the cases' refs:
//  - INVISIBLE: soft hyphen, Arabic letter mark (U+061C), Mongolian vowel separator, zero-width and direction marks
//    (U+200B–200F), embeddings / overrides (U+202A–202E), word joiner … invisible operators and the bidi ISOLATES
//    (U+2060–2069), BOM. Removed: they could split a frame marker so it still reads as one, or reorder a line.
//  - LINE_BREAKERS: C0 controls, DEL, the C1 controls (U+0080–009F, NEL U+0085 among them), LINE / PARAGRAPH SEPARATOR.
//    A messenger or an engine may show any of them as a new line.
// Frame markers (`<<<` / `>>>` and their look-alikes, split by spaces) are broken by `breakFrames`.

export const INVISIBLE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
export const LINE_BREAKERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
/** The same, without the tab and newline (a Markdown block keeps its lines). */
export const LINE_BREAKERS_BUT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]+/g;
/** Whether a text holds any of them (a path or an id that does is refused, not flattened). */
export const hasLineBreaker = (text: string) => /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text);

export const breakFrames = (text: string) => text.replace(/[<＜﹤](?:\s*[<＜﹤]){2,}/g, "‹‹‹").replace(/[>＞﹥](?:\s*[>＞﹥]){2,}/g, "›››");

/** A text shown or handed on inside a frame: invisible characters removed, line breakers made spaces, markers broken; one line. */
export const shownLine = (text: string) => breakFrames(text.replace(INVISIBLE, "").replace(LINE_BREAKERS, " ")).replace(/\s+/g, " ").trim();

// ── 0.5.8 54a (security review F2 · N1 · F5): text that TRAVELS (to another engine, to a messenger, into a kept note) ──
// One order for every such path: hidden characters first, THEN the secret scan — so a secret split by a zero-width (or
// tag, or filler) character is joined before the scan sees it and never leaves whole.
//  - HIDDEN: every format character (\p{Cf}: zero-width, direction marks and overrides, isolates, soft hyphen, BOM, the
//    Unicode TAG characters U+E0000–E007F …), the variation selectors (U+FE00–FE0F, U+E0100–E01EF), the combining
//    grapheme joiner U+034F, the Hangul fillers U+115F / U+1160 / U+3164 / U+FFA0, U+180E, the braille blank U+2800
//    (0.5.8 55b review M1) — and the INVISIBLE list.

export const HIDDEN = /[\p{Cf}\u2800­͏؜ᅟᅠ᠎​-‏‪-‮⁠-⁩ㅤ︀-️﻿ﾠ\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
/** Hidden characters taken out. */
export const withoutHidden = (text: string) => text.replace(HIDDEN, "");
/** Hidden characters written out (⟦U+XXXX⟧) — what is shown is what was written. */
export const hiddenShown = (text: string) => text.replace(HIDDEN, (char) => `⟦U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`);

/**
 * The secret scan over the text as it would read once hidden characters are gone: when that finds something, the
 * scanned joined text is what travels (its hidden characters are gone with it); otherwise the text scanned as written
 * (hidden characters kept, for a path that shows them).
 */
export function scanned(text: string, scrub: (text: string) => string): string {
  const joined = withoutHidden(text);
  const cleanJoined = scrub(joined);
  return cleanJoined !== joined ? cleanJoined : scrub(text);
}
/** To an engine: hidden characters out, then the scan (so nothing split survives). */
export const forEngine = (text: string, scrub: (text: string) => string) => scrub(withoutHidden(text));
/** To a person (a messenger, a note): the scan on the joined text, then hidden characters written out. */
export const forPerson = (text: string, scrub: (text: string) => string) => hiddenShown(scanned(text, scrub));

/**
 * An AI's words in a note of the person's vault, inert (F5; the owner's rule: AI text adds no tags or links to the
 * human vault). Rule, per line: secrets scanned on the joined text, hidden characters written out, then `\` `#` `[` `]`
 * `!` `` ` `` escaped with a backslash, `<` `>` `&` written as entities, and the line quoted with "> " — so nothing can become a tag, a [[link]], an ![[embed]] / remote image, HTML, a heading, a list or a
 * front-matter line. Readable: the words and their order stay; only those marks get a backslash.
 */
export function inertQuote(text: string, scrub: (text: string) => string = (value) => value): string {
  return forPerson(text.replace(/\r\n?/g, "\n"), scrub).split("\n").map((line) => {
    const safe = line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\\#[\]!`]/g, (mark) => `\\${mark}`);
    return safe.trim() ? `> ${safe}` : ">";
  }).join("\n");
}
