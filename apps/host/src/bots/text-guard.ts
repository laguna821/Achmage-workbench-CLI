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
