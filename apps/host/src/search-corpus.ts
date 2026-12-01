// A GENERATED search corpus whose truth is known (search unit, 0.5.7): vault notes, works, sessions
// and messages with planted needles, and an exhaustive scan that says, for every needle, which
// sources a person would expect to be found. The recall tests (search-recall.test.ts, small) and
// the recall rig (scripts/search-057-recall.ts, large) compare the real search with this scan.
// Deterministic: the same size and seed give the same corpus, byte for byte.

export type CorpusNote = { path: string; text: string };
export type CorpusMessage = { id: string; kind: "user" | "assistant"; text: string };
export type CorpusSession = { id: string; workId: string; purpose: string; archived: boolean; messages: CorpusMessage[] };
export type CorpusWork = { id: string; title: string };
/** One planted needle: the query a person types and why it is there. */
export type Needle = {
  id: string;
  query: string;
  /** What the needle tests (shown in the report). */
  about: string;
  /** Words a person means (all of them, anywhere in one source); a phrase: in order, only spaces between. */
  words: string[];
  phrase?: boolean;
  /** A rule of the Fast Find style that leaves this out on purpose (null: everything must be found). */
  rule?: string;
  /** The relevance style's own rule (undefined: the same as `rule`; null: it must find everything). */
  relevanceRule?: string | null;
};
export type Corpus = {
  notes: CorpusNote[];
  works: CorpusWork[];
  sessions: CorpusSession[];
  /** Folders hidden in Notebook Navigator (vault-relative). */
  hiddenFolders: string[];
  needles: Needle[];
};

/** Small, fast, deterministic (mulberry32). */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Filler words: none of them contains a needle below (checked by the scan's own test).
const KO = ["수업", "학생", "자료", "정리", "토론", "발표", "준비", "읽기", "글쓰기", "질문", "답변", "생각", "문장", "단락", "주제", "사례", "분석", "비교",
  "요약", "설명", "개념", "이론", "방법", "결과", "과정", "기록", "회고", "목표", "계획", "일정", "검토", "의견", "근거", "자세히", "간단히", "함께", "먼저", "다음"];
const KO_END = ["입니다.", "했습니다.", "합니다.", "을 봅니다.", "를 나눕니다.", "에 대해 씁니다.", "로 이어집니다."];
const EN = ["the", "course", "reading", "notes", "draft", "review", "outline", "lecture", "student", "essay", "method", "theory", "summary", "question",
  "answer", "chapter", "source", "argument", "example", "context", "history", "language", "evaluation", "feedback", "seminar", "project"];

function sentence(next: () => number) {
  const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)]!;
  if (next() < 0.65) return `${Array.from({ length: 3 + Math.floor(next() * 5) }, () => pick(KO)).join(" ")} ${pick(KO_END)}`;
  const words = Array.from({ length: 6 + Math.floor(next() * 8) }, () => pick(EN));
  return `${words[0]![0]!.toUpperCase()}${words.join(" ").slice(1)}.`;
}

function filler(next: () => number, chars: number) {
  const out: string[] = [];
  let length = 0;
  while (length < chars) {
    const paragraph = Array.from({ length: 2 + Math.floor(next() * 4) }, () => sentence(next)).join(" ");
    out.push(paragraph);
    length += paragraph.length + 2;
  }
  return out.join("\n\n");
}

/**
 * The corpus: `notes` vault notes and about `messages` messages. `huge`: one note of ~2.1 M characters
 * with a needle at the 2,000,000th character (the large rig only; tests leave it out).
 */
export function generateCorpus(options: { notes?: number; messages?: number; seed?: number; huge?: boolean } = {}): Corpus {
  const noteCount = Math.max(40, options.notes ?? 3000);
  const messageCount = Math.max(40, options.messages ?? 2000);
  const next = random(options.seed ?? 57);
  const notes: CorpusNote[] = [];
  const front = (fields: string) => `---\n${fields}\n---\n`;
  for (let n = 0; n < noteCount; n += 1) {
    const folder = ["10. 수업", "20. 연구", "30. 행정", "40. 읽기"][n % 4]!;
    const date = `2026-${String(1 + (n % 12)).padStart(2, "0")}-${String(1 + (n % 28)).padStart(2, "0")}`;
    const yaml = front(`created: ${date}\ntags: [수업, note${n % 7}]\n상태: 진행`);
    const body = `# 기록 ${n}\n\n${filler(next, 400 + Math.floor(next() * 1600))}\n`;
    notes.push({ path: `${folder}/기록 ${String(n).padStart(5, "0")}.md`, text: yaml + body });
  }
  // Planted notes (each with one needle; most needles are made-up words that the filler never has).
  const plant = (path: string, text: string) => notes.push({ path, text });
  const pad = () => filler(next, 600);
  plant("10. 수업/조사 붙은 말.md", `${pad()}\n\n이번 주는 탐구학습을 중심으로 진행합니다.\n\n${pad()}`);
  plant("10. 수업/붙여 쓴 말.md", `${pad()}\n\n올해 융합교육과정개편 회의가 있었습니다.\n\n${pad()}`);
  plant("20. 연구/영문 대소문자.md", `${pad()}\n\nThe PhotoSynthesis unit starts next week.\n\n${pad()}`);
  plant("20. 연구/코드 블록.md", `${pad()}\n\n\`\`\`python\nquxblorpvar = load("자료")\n\`\`\`\n\n${pad()}`);
  plant("20. 연구/표.md", `${pad()}\n\n| 항목 | 값 |\n| --- | --- |\n| 별무리지수 | 12 |\n\n${pad()}`);
  plant("30. 행정/속성 값.md", `${front("저자: 한빛솔바람\n\"단계:\": 초안")}${pad()}`);
  plant("30. 행정/고래자리관측일지.md", pad());
  plant("30. 행정/제목줄.md", `${pad()}\n\n## 은하수정원 계획\n\n${pad()}`);
  plant(`40. 읽기/${"가나다라마바".normalize("NFD")}.md`, pad());
  plant("40. 읽기/붙임표와 점.md", `${pad()}\n\nstate-of-the-art 방법과 node.js 판 v2.3.1을 씁니다.\n\n${pad()}`);
  plant("40. 읽기/숫자.md", `${pad()}\n\n2026학년도 예산은 74196원입니다.\n\n${pad()}`);
  plant("40. 읽기/멀리 떨어진 두 말.md", `푸른고래가 지나갑니다.\n\n${filler(next, 5000)}\n\n붉은사막에 닿았습니다.`);
  plant("40. 읽기/줄바꿈 구절.md", `${pad()}\n\n청록빛\n물결무늬가 번졌습니다.\n\n${pad()}`);
  plant("40. 읽기/단어 가운데.md", `${pad()}\n\nWe use playwright-cli for checks.\n\n${pad()}`);
  plant("40. 읽기/짧은 영어.md", `${pad()}\n\nAI교육 연수와 AI tools 소개.\n\n${pad()}`);
  plant("90. 숨김/숨긴 폴더.md", `${pad()}\n\n숨김폴더표식 입니다.\n\n${pad()}`);
  plant("40. 읽기/주석.md", `${pad()}\n\n%% 주석속표식 %%\n\n${pad()}`);
  // The same made-up word in many notes and messages: every one must be reachable, page by page.
  for (let n = 0; n < Math.min(700, Math.floor(noteCount / 4)); n += 1) notes[n * 4 + 1]!.text += `\n\n공통표식어 ${n}번째.\n`;
  if (options.huge) plant("40. 읽기/아주 긴 노트.md", `${filler(next, 2_000_000).slice(0, 2_000_000)} 심해등불표식 ${filler(next, 100_000)}`);

  const works: CorpusWork[] = Array.from({ length: 12 }, (_, n) => ({ id: `w-corpus-${n}`, title: `수업 프로젝트 ${n}` }));
  const sessions: CorpusSession[] = [];
  let made = 0;
  for (let n = 0; made < messageCount; n += 1) {
    const session: CorpusSession = { id: `s-corpus-${n}`, workId: works[n % works.length]!.id, purpose: `대화 ${n}`, archived: n % 17 === 16, messages: [] };
    for (let m = 0; m < 10 && made < messageCount; m += 1, made += 1) {
      session.messages.push({ id: `m-${n}-${m}`, kind: m % 2 ? "assistant" : "user", text: filler(next, m % 2 ? 900 : 160) });
    }
    sessions.push(session);
  }
  // At least one archived conversation, also in a small corpus.
  if (!sessions.some((session) => session.archived)) sessions.at(-1)!.archived = true;
  const say = (session: number, message: number, text: string) => { sessions[session]!.messages[message]!.text += `\n\n${text}`; };
  say(0, 0, "모래시계실험을 다시 해 봅시다.");
  say(1, 1, "Use the WorkBench Ledger for that.");
  // A long reply (several 48 000-character chunks) with its needle near the end.
  sessions[2]!.messages[1]!.text = `${filler(next, 150_000)}\n\nzxqvlongtail 확인.`;
  // An archived session's message (found only with 보관 포함).
  const archived = sessions.findIndex((session) => session.archived);
  say(archived, 0, "보관대화표식 확인.");
  for (let n = 0; n < 300 && n < made; n += 1) {
    const session = sessions[(n * 7) % sessions.length]!;
    if (!session.archived) session.messages[n % session.messages.length]!.text += `\n\n공통표식어 대화 ${n}.`;
  }

  const needles: Needle[] = [
    { id: "josa", query: "탐구학습", about: "조사가 붙은 말 (탐구학습을)", words: ["탐구학습"] },
    { id: "josa-typed", query: "탐구학습을", about: "조사까지 친 말", words: ["탐구학습"] },
    { id: "compound-inner", query: "교육과정", about: "붙여 쓴 말의 가운데 (융합교육과정개편)", words: ["교육과정"] },
    { id: "compound-spaced", query: "교육과정 개편", about: "붙여 쓴 말을 띄어 친 것", words: ["교육과정", "개편"] },
    { id: "case", query: "photosynthesis", about: "영어 대소문자 (PhotoSynthesis)", words: ["photosynthesis"] },
    { id: "code", query: "quxblorpvar", about: "코드 블록 안", words: ["quxblorpvar"] },
    { id: "table", query: "별무리지수", about: "표 안", words: ["별무리지수"] },
    { id: "yaml", query: "한빛솔바람", about: "YAML 속성 값", words: ["한빛솔바람"] },
    { id: "filename", query: "고래자리관측일지", about: "파일 이름에만", words: ["고래자리관측일지"] },
    { id: "filename-part", query: "관측일지", about: "파일 이름의 뒷부분", words: ["관측일지"] },
    { id: "heading", query: "은하수정원", about: "제목줄에만", words: ["은하수정원"] },
    { id: "nfd", query: "가나다라마바", about: "NFD 파일 이름", words: ["가나다라마바"] },
    { id: "hyphen", query: "state-of-the-art", about: "붙임표 낱말", words: ["state-of-the-art"] },
    { id: "dotted", query: "node.js", about: "점 낱말", words: ["node.js"] },
    { id: "version", query: "v2.3.1", about: "판 번호", words: ["v2.3.1"] },
    { id: "number", query: "74196", about: "숫자", words: ["74196"] },
    { id: "number-prefix", query: "2026", about: "숫자+한글 (2026학년도)", words: ["2026"] },
    { id: "far-apart", query: "푸른고래 붉은사막", about: "멀리 떨어진 두 말", words: ["푸른고래", "붉은사막"] },
    { id: "phrase-break", query: "\"청록빛 물결무늬\"", about: "줄바꿈을 건너는 구절", words: ["청록빛", "물결무늬"], phrase: true },
    { id: "inner-english", query: "wright", about: "영어 낱말 가운데 (playwright-cli)", words: ["wright"], rule: "영어 낱말은 첫 글자부터만 맞춤 (가운데 글자 찾기 없음)" },
    { id: "short-english-prefix", query: "pho", about: "세 글자 영어 앞부분 (photosynthesis)", words: ["pho"], rule: "한 낱말 검색에서 세 글자 이하 영어는 같은 낱말만 (앞부분 맞춤은 네 글자부터)", relevanceRule: null },
    { id: "short-beginning", query: "lec", about: "세 글자로 시작하는 본문 낱말 (lecture)", words: ["lec"], rule: "한 낱말 검색에서 세 글자 이하 영어는 같은 낱말만 (앞부분 맞춤은 네 글자부터)", relevanceRule: null },
    { id: "body-typo", query: "photosynthsis", about: "본문 낱말의 오타 (PhotoSynthesis)", words: ["photosynthesis"], rule: "오타는 제목·별칭·제목줄에서만 허용 (본문은 정확히)", relevanceRule: null },
    { id: "mixed", query: "교육", about: "AI교육 안의 한글", words: ["교육"] },
    { id: "hidden", query: "숨김폴더표식", about: "Notebook Navigator에서 숨긴 폴더", words: ["숨김폴더표식"] },
    { id: "comment", query: "주석속표식", about: "Obsidian 주석 %% %% 안", words: ["주석속표식"] },
    { id: "many", query: "공통표식어", about: "많은 노트·메시지에 있는 말 (페이지 넘김)", words: ["공통표식어"] },
    { id: "message-josa", query: "모래시계실험", about: "메시지 안 조사 붙은 말", words: ["모래시계실험"] },
    { id: "message-case", query: "workbench ledger", about: "메시지 영어 두 낱말", words: ["workbench", "ledger"] },
    { id: "long-message", query: "zxqvlongtail", about: "15만 자 메시지 끝", words: ["zxqvlongtail"] },
    { id: "archived", query: "보관대화표식", about: "보관한 대화", words: ["보관대화표식"] },
    ...(options.huge ? [{ id: "huge", query: "심해등불표식", about: "2 MB 째 글자 뒤", words: ["심해등불표식"] }] : []),
  ];
  return { notes, works, sessions, hiddenFolders: ["90. 숨김"], needles };
}

/** How the scan compares text: composed, lower case. */
const fold = (text: string) => text.normalize("NFC").toLowerCase();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The text of a note as a person reads it: file name, then the whole file (front matter included). */
function noteText(note: CorpusNote) {
  const name = (note.path.split("/").pop() ?? note.path).replace(/\.md$/i, "");
  return fold(`${name}\n${note.text}`);
}

/**
 * The exhaustive scan: every source key (`note:<path>`, `item:<session>:<message>`) whose text has
 * all of the needle's words (a phrase: in order with only whitespace between). Keys are the search's
 * own source keys. Hidden folders and archived sessions are included: the comparison says which
 * rule left them out.
 */
export function scanCorpus(corpus: Corpus, needle: Needle): Set<string> {
  const words = needle.words.map(fold);
  const matches = needle.phrase
    ? (() => { const pattern = new RegExp(words.map(escape).join("\\s+"), "u"); return (text: string) => pattern.test(text); })()
    : (text: string) => words.every((word) => text.includes(word));
  const out = new Set<string>();
  for (const note of corpus.notes) if (matches(noteText(note))) out.add(`note:${note.path}`);
  for (const session of corpus.sessions) {
    for (const message of session.messages) if (matches(fold(message.text))) out.add(`item:${session.id}:${message.id}`);
    if (matches(fold(session.purpose))) out.add(`session:${session.id}`);
  }
  for (const work of corpus.works) if (matches(fold(work.title))) out.add(`work:${work.id}`);
  return out;
}

/** Why a source the scan found may be left out on purpose (null: no rule; then a miss is a bug). */
export function ruleFor(corpus: Corpus, key: string, needle: Needle, style: "fast" | "relevance" = "fast"): string | null {
  const own = style === "relevance" && needle.relevanceRule !== undefined ? needle.relevanceRule : needle.rule;
  if (own) return own;
  if (key.startsWith("note:")) {
    const path = key.slice(5);
    if (corpus.hiddenFolders.some((folder) => path === folder || path.startsWith(`${folder}/`))) return "숨긴 폴더 (Notebook Navigator)";
    const note = corpus.notes.find((entry) => entry.path === path);
    if (note && /%%[\s\S]*?%%/.test(note.text) && !fold(note.text.replace(/%%[\s\S]*?%%/g, " ")).includes(fold(needle.words[0]!))) return "Obsidian 주석은 찾지 않음";
  }
  if (key.startsWith("item:") || key.startsWith("session:")) {
    const sessionId = key.split(":")[1];
    if (corpus.sessions.find((session) => session.id === sessionId)?.archived) return "보관한 대화 (보관 포함을 켜야 찾음)";
  }
  return null;
}
