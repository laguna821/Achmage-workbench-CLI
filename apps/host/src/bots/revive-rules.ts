import { REVIVE_FIELD_LABEL, REVIVE_LIMITS, particle, withParticle, type ReviveField, type ReviveSourceKind } from "@workbench/contracts";

// 되살리기 by rule (0.5.8 54b, plan D6). No model, no embedding, no index written anywhere: words of what the person works
// on now are compared, as whole words, with the parts of an old note a person gave it a name by — its title, aliases, tags,
// links and headings (never its body). The rule, exactly:
//
//   WORDS NOW — from (a) the open runs and runs ended in the last REVIVE_LIMITS.recentDays days: title, goal, the approved
//   plan's goal and its steps' role names and instructions; (b) the expert's 줄거리 files; (c) the person's own sentences in
//   this expert's talks of the last 7 days. A word = a run of letters / digits (any script), lower-cased, NFC, one Korean
//   particle taken off its end; kept when it has ≥ 2 Hangul / Han characters or ≥ 3 Latin letters / digits and is not on
//   the stop list. At most REVIVE_LIMITS.terms words (in the order met).
//
//   A NOTE — a Markdown file of the connected vault the guard does not hide, written at least REVIVE_LIMITS.oldDays days ago
//   (front matter `created` / `date` / `생성일` when it reads as a date, else the file's time). Its words per field: title (the
//   file name), aliases and tags (front matter, and #tags in the head read), links ([[target]] / [[target|shown]]: the
//   target's last part), headings (# lines).
//
//   A MATCH — a note is a candidate when a word now equals a word of its title or an alias, OR at least TWO different words
//   now equal words of its tags / links / headings. Score: 3 per title / alias word, 1 per other word. Order: score, then
//   the older note, then the path. The reason = (field, word, where the word came from); the gateway never offers the same
//   (note, reason) twice, nor a note the person said never to.

const STOP = new Set([
  "그리고", "그러나", "하지만", "그래서", "또는", "또한", "이것", "그것", "저것", "여기", "거기", "우리", "저희", "당신", "있는", "없는", "하는", "되는", "위한", "대한", "통한",
  "관한", "에서", "으로", "까지", "부터", "때문", "정도", "경우", "다음", "이번", "지금", "오늘", "내일", "어제", "모든", "각각", "같은", "다른", "새로", "다시", "먼저", "단계", "일감",
  "프로젝트", "작전지도", "업무일지", "팀원", "사람", "결과", "문서", "자료", "확인", "정리", "작성", "검토", "요청", "내용", "생각", "이야기", "노트", "합니다", "입니다", "있습니다",
  "the", "and", "for", "with", "from", "this", "that", "into", "are", "was", "were", "has", "have", "not", "you", "our", "but",
]);
const PARTICLES = ["에서는", "으로는", "에게서", "이라는", "에서", "으로", "에게", "한테", "까지", "부터", "처럼", "보다", "이나", "이다", "라는", "와", "과", "은", "는", "이", "가", "을", "를", "의", "에", "로", "도", "만"];

/** The words of a text (see the file head). */
export function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let word = raw;
    if (/[\uac00-\ud7a3]$/.test(word)) for (const particle of PARTICLES) if (word.length > particle.length + 1 && word.endsWith(particle)) { word = word.slice(0, -particle.length); break; }
    const hangul = (word.match(/[\uac00-\ud7a3\u4e00-\u9fff]/g) ?? []).length;
    if (hangul ? word.length < 2 : word.length < 3) continue;
    if (/^\d+$/.test(word) || STOP.has(word)) continue;
    out.push(word);
  }
  return out;
}

export type Term = { word: string; source: ReviveSourceKind; /** How the source is named in the why sentence. */ phrase: string };

/** The words now, in order, each once (the first source it came from), at most REVIVE_LIMITS.terms. */
export function termsOf(sources: { kind: ReviveSourceKind; phrase: string; text: string }[]): Term[] {
  const seen = new Set<string>(), out: Term[] = [];
  for (const source of sources) for (const word of wordsOf(source.text)) {
    if (seen.has(word)) continue;
    seen.add(word);
    out.push({ word, source: source.kind, phrase: source.phrase });
    if (out.length >= REVIVE_LIMITS.terms) return out;
  }
  return out;
}

export type NoteFields = { title: string[]; alias: string[]; tag: string[]; link: string[]; heading: string[]; date: string | null; body: string[] };

/** Front matter (a minimal YAML reading: `key: value`, `key: [a, b]`, `key:` + `- item` lines) and the body. */
export function frontMatter(text: string): { fields: Record<string, string[]>; body: string } {
  const normal = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normal);
  if (!match) return { fields: {}, body: normal };
  const fields: Record<string, string[]> = {};
  let key: string | null = null;
  const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, "").trim();
  for (const line of match[1]!.split("\n")) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && key) { const value = unquote(item[1]!); if (value) fields[key]!.push(value); continue; }
    const pair = /^([^\s:][^:]*):\s*(.*)$/.exec(line);
    if (!pair) continue;
    key = pair[1]!.trim().toLowerCase();
    fields[key] = [];
    const value = pair[2]!.trim();
    if (!value) continue;
    if (value.startsWith("[") && value.endsWith("]")) fields[key] = value.slice(1, -1).split(",").map(unquote).filter(Boolean);
    else fields[key] = [unquote(value)];
  }
  return { fields, body: normal.slice(match[0].length) };
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})/;

/** The parts of a note the rule reads. `mtime`: the file's time (the date when the front matter has none). */
export function noteFields(name: string, text: string, mtime: number): NoteFields {
  const { fields, body } = frontMatter(text);
  const list = (...keys: string[]) => keys.flatMap((key) => fields[key] ?? []);
  const tags = [...list("tags", "tag"), ...[...body.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((match) => match[1]!)].map((tag) => tag.replace(/^#/, "").split("/").join(" "));
  const links = [...body.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)].map((match) => match[1]!.split("/").pop()!.trim());
  const headings = [...body.matchAll(/^#{1,6}\s+(.+)$/gm)].map((match) => match[1]!.trim());
  const dated = list("created", "date", "생성일", "작성일").map((value) => DATE.exec(value)).find(Boolean);
  const date = dated ? `${dated[1]}-${dated[2]}-${dated[3]}` : Number.isFinite(mtime) && mtime > 0 ? new Date(mtime).toISOString().slice(0, 10) : null;
  return { title: [name], alias: list("aliases", "alias", "별칭"), tag: tags, link: links, heading: headings, date, body: body.split("\n") };
}

export type Hit = { word: string; field: ReviveField; term: Term; /** The word as the note writes it (its own case), for the why sentence. */ shown?: string };
export type Candidate = { path: string; name: string; date: string; score: number; hits: Hit[]; fields: NoteFields };

const FIELDS: ReviveField[] = ["title", "alias", "tag", "link", "heading"];

/** The match rule (file head): the hits, or null when the note is not a candidate. */
export function matchNote(fields: NoteFields, terms: readonly Term[]): { score: number; hits: Hit[] } | null {
  const byWord = new Map(terms.map((term) => [term.word, term]));
  const hits: Hit[] = [];
  for (const field of FIELDS) {
    const words = new Set(fields[field].flatMap(wordsOf));
    for (const word of words) { const term = byWord.get(word); if (term && !hits.some((hit) => hit.word === word && hit.field === field)) hits.push({ word, field, term, shown: shownAs(fields[field], word) }); }
  }
  const strong = hits.filter((hit) => hit.field === "title" || hit.field === "alias");
  const weak = new Set(hits.filter((hit) => hit.field !== "title" && hit.field !== "alias").map((hit) => hit.word));
  if (!strong.length && weak.size < 2) return null;
  return { score: strong.length * 3 + hits.length - strong.length, hits: [...strong, ...hits.filter((hit) => !strong.includes(hit))] };
}

/** The word as written in the note's part (its own letters' case), else the word. */
function shownAs(values: readonly string[], word: string): string {
  for (const value of values) for (const raw of value.normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? []) if (wordsOf(raw)[0] === word) return raw.toLowerCase() === word ? raw : raw.slice(0, word.length);
  return word;
}

/** Old enough: written at least REVIVE_LIMITS.oldDays days before `now` (dates compared as UTC days). */
export function oldEnough(date: string | null, now: number): boolean {
  if (!date) return false;
  const at = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(at) && now - at >= REVIVE_LIMITS.oldDays * 86_400_000;
}

export function rank(candidates: Candidate[]): Candidate[] {
  return [...candidates].sort((a, b) => b.score - a.score || a.date.localeCompare(b.date) || a.path.localeCompare(b.path));
}

/** The reason of one hit (what makes "the same reason"). */
export const reasonKey = (hit: Hit) => `${hit.field}:${hit.word}:${hit.term.source}:${hit.term.phrase}`;

/** Why this note now, ONE sentence by rule: 「지난 일감 「HNMR 재도전」의 '수율'이 2024-05의 이 노트 제목과 같습니다.」 */
export function whySentence(hit: Hit, date: string): string {
  const word = hit.shown ?? hit.word;
  return `${hit.term.phrase}의 '${word}'${particle(word, "이/가")} ${date.slice(0, 7)}의 이 노트 ${withParticle(REVIVE_FIELD_LABEL[hit.field], "와/과")} 같습니다.`;
}

/** At most a few lines of the note, verbatim: body lines that carry the word, else the first lines (no headings, no blank lines). */
export function quoteLines(fields: NoteFields, word: string): string[] {
  const lines = fields.body.map((line) => line.trimEnd()).filter((line) => line.trim() && !/^#{1,6}\s/.test(line) && !/^---\s*$/.test(line));
  const withWord = lines.filter((line) => wordsOf(line).includes(word));
  const chosen = (withWord.length ? withWord : lines).slice(0, REVIVE_LIMITS.quoteLines);
  return chosen.map((line) => (line.length > REVIVE_LIMITS.quoteChars ? `${line.slice(0, REVIVE_LIMITS.quoteChars - 1)}…` : line));
}
