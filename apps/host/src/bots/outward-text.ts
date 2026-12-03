import { createHash } from "node:crypto";
import { domainToASCII } from "node:url";
import {
  CARD_PLACE_LABEL, OUTWARD_KIND_LABEL, OUTWARD_LIMITS, STOP_KINDS,
  type CardChoice, type CardPlace, type OutwardAttachment, type OutwardDraft, type OutwardHandoff, type OutwardKind, type PersonCard, type StopKind,
} from "@workbench/contracts";
import { finish } from "./card-build.ts";
import { ToolRefusal } from "./run-service.ts";

// The words and rules of a draft that goes outside (0.5.8 unit 53b), pure: reading a member's draft (bounded, checked,
// material — never instructions), the person's card for it (the whole draft: recipients, subject, the body in full,
// every attachment by name and 판), what the PERSON is handed for their own channel (a mailto link when it fits, the
// body to copy, the files), and the requests that let the member go on with the person's own words. Nothing here sends
// anything; nothing here says anyone but the person sent something.

type Scrub = (text: string) => string;

/** What a member's JSON may hold (any other key is refused, so a typo is not silently lost). */
const KEYS = new Set(["kind", "to", "subject", "body", "format", "attachments", "reply"]);
const KIND_WORDS: Record<string, OutwardKind> = {
  mail: "mail", email: "mail", "e-mail": "mail", 메일: "mail", 이메일: "mail", 전자우편: "mail",
  message: "message", 메시지: "message", 메신저: "message", 문자: "message",
  post: "post", 게시: "post", 게시물: "post", 글: "post",
  other: "other", "그 밖": "other", 기타: "other",
};
/**
 * Characters a draft may not hold: they would hide or fake something in what goes out under the person's name (controls
 * but line break and tab in the body, format and direction characters, Hangul fillers, line / paragraph separators).
 */
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029\u034f\u115f\u1160\u180e\u3164\uffa0]/u;
const hiddenIn = (text: string, keep: RegExp | null) => [...text].find((char) => HIDDEN.test(char) && !(keep?.test(char))) ?? null;
const codeOf = (char: string) => `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;

export type DraftInput = { kind: OutwardKind; to: string[]; subject: string; body: string; format: "markdown" | "plain"; attachments: string[]; reply: boolean;
  /** Review F5: lines about the recipients the card shows (a domain with non-ASCII letters, shown as punycode). */
  warnings: string[] };

/**
 * A member's draft JSON read by rule. Refused (one line per problem, all at once) when it is not an object, holds an
 * unknown key, an empty body, a recipient or subject on more than one line, a hidden character anywhere, or is beyond
 * the limits. The texts pass the credential scrubber: a stored secret never goes out in a draft.
 */
export function readDraft(json: string, scrub: Scrub): DraftInput {
  if (json.length > OUTWARD_LIMITS.requestBytes) throw new ToolRefusal(`초안이 너무 큽니다(${Math.floor(OUTWARD_LIMITS.requestBytes / 1024)} KB까지).`);
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { throw new ToolRefusal("초안을 JSON으로 읽지 못했습니다. {\"kind\":\"메일\",\"to\":[…],\"subject\":…,\"body\":…} 모양으로 주세요."); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ToolRefusal("초안은 JSON 객체여야 합니다.");
  const value = raw as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(value)) if (!KEYS.has(key)) problems.push(`알 수 없는 칸입니다: ${key.slice(0, 40)} (쓸 수 있는 칸: ${[...KEYS].join(", ")})`);
  const kind = typeof value.kind === "string" ? KIND_WORDS[value.kind.trim().toLowerCase()] ?? KIND_WORDS[value.kind.trim()] : undefined;
  if (!kind) problems.push("kind 는 메일 · 메시지 · 게시 · 그 밖 중 하나입니다.");
  const toList = typeof value.to === "string" ? [value.to] : Array.isArray(value.to) ? value.to : value.to === undefined ? [] : null;
  if (!toList || toList.some((entry) => typeof entry !== "string")) problems.push("to 는 받는 사람(글)의 목록입니다.");
  const to = (toList ?? []).filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean);
  if ((kind === "mail" || kind === "message") && !to.length) problems.push("메일 · 메시지에는 받는 사람(to)이 하나 이상 있어야 합니다.");
  if (to.length > OUTWARD_LIMITS.recipients) problems.push(`받는 사람은 ${OUTWARD_LIMITS.recipients}명까지입니다.`);
  for (const entry of to) {
    if (entry.length > OUTWARD_LIMITS.recipient) problems.push(`받는 사람 하나는 ${OUTWARD_LIMITS.recipient}자까지입니다.`);
    if (/[\r\n]/.test(entry)) problems.push("받는 사람은 한 줄이어야 합니다.");
  }
  const subject = typeof value.subject === "string" ? value.subject.trim() : value.subject === undefined ? "" : null;
  if (subject === null) problems.push("subject 는 글이어야 합니다.");
  if (kind === "mail" && !subject) problems.push("메일에는 제목(subject)이 있어야 합니다.");
  if (subject && subject.length > OUTWARD_LIMITS.subject) problems.push(`제목은 ${OUTWARD_LIMITS.subject}자까지입니다.`);
  if (subject && /[\r\n]/.test(subject)) problems.push("제목은 한 줄이어야 합니다.");
  const body = typeof value.body === "string" ? value.body.replace(/\r\n?/g, "\n").replace(/\s+$/, "") : null;
  if (!body || !body.trim()) problems.push("body 에 보낼 본문 전부를 적어 주세요.");
  if (body && body.length > OUTWARD_LIMITS.body) problems.push(`본문은 ${OUTWARD_LIMITS.body}자까지입니다.`);
  const format = value.format === undefined || value.format === "markdown" ? "markdown" : value.format === "plain" ? "plain" : null;
  if (!format) problems.push("format 은 markdown 또는 plain 입니다.");
  const attachments = value.attachments === undefined ? [] : Array.isArray(value.attachments) && value.attachments.every((entry) => typeof entry === "string") ? (value.attachments as string[]) : null;
  if (!attachments) problems.push("attachments 는 프로젝트 안 파일 경로들의 목록입니다.");
  if (attachments && attachments.length > OUTWARD_LIMITS.attachments) problems.push(`첨부는 ${OUTWARD_LIMITS.attachments}개까지입니다.`);
  const reply = value.reply === undefined ? false : typeof value.reply === "boolean" ? value.reply : null;
  if (reply === null) problems.push("reply 는 true 또는 false 입니다.");
  // Hidden characters: shown by code point, never kept (the person would send what they cannot see).
  // Review F8: the attachment paths too (a direction mark would show `invoice‮fdp.exe` as another name).
  for (const [label, text, keep] of [["받는 사람", to.join(" "), null], ["제목", subject ?? "", null], ["본문", body ?? "", /[\n\t]/], ["첨부 경로", (attachments ?? []).join(" "), null]] as const) {
    const found = hiddenIn(text, keep);
    if (found) problems.push(`${label}에 보이지 않는 글자(${codeOf(found)})가 있습니다. 그 글자를 빼고 다시 올려 주세요.`);
  }
  if (problems.length) throw new ToolRefusal(`초안을 받지 않았습니다.\n${[...new Set(problems)].map((entry) => `- ${entry}`).join("\n")}`);
  // Review F5: a mail address whose domain holds non-ASCII letters is kept, shown and put in the mailto as its punycode
  // form (what a mail program really sends to), with a line on the card.
  const warnings: string[] = [];
  const shownTo = to.map((entry) => {
    const at = entry.lastIndexOf("@");
    if (kind !== "mail" || at < 1 || !/[^\x00-\x7f]/.test(entry.slice(at + 1))) return entry;
    const ascii = domainToASCII(entry.slice(at + 1));
    if (!ascii) throw new ToolRefusal(`초안을 받지 않았습니다.\n- 받는 사람 주소를 읽지 못했습니다: ${entry.slice(0, 80)}`);
    const shown = `${entry.slice(0, at)}@${ascii}`;
    warnings.push(`받는 사람 「${shown}」: 주소에 영문이 아닌 글자가 섞여 있습니다(적힌 그대로: ${entry}). 모양이 같은 다른 주소일 수 있습니다.`);
    return shown;
  });
  return { kind: kind!, to: shownTo.map(scrub), subject: scrub(subject ?? ""), body: scrub(body!), format: format!, attachments: attachments!, reply: reply!, warnings: warnings.map(scrub) };
}

/** sha256 over what goes out (the decision binds to it). */
export function draftHash(draft: Pick<OutwardDraft, "kind" | "to" | "subject" | "body" | "format" | "attachments" | "reply">): string {
  const shown = { kind: draft.kind, to: draft.to, subject: draft.subject, body: draft.body, format: draft.format, reply: draft.reply, attachments: draft.attachments.map((file) => ({ name: file.name, path: file.path, sha256: file.sha256 })) };
  return createHash("sha256").update(JSON.stringify(shown)).digest("hex").slice(0, 32);
}

/** The prefix of every line of a draft's body on its card. */
export const BODY_MARK = "▏ ";

const one = (text: string, limit: number) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat; };
const kb = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
function batchim(text: string): boolean {
  for (const ch of [...text].reverse()) {
    const code = ch.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0;
    if (/[0-9]/.test(ch)) return "013678".includes(ch);
    if (/[A-Za-z]/.test(ch)) return false;
  }
  return false;
}
const ga = (word: string) => `${word}${batchim(word) ? "이" : "가"}`;
const wa = (word: string) => `${word}${batchim(word) ? "과" : "와"}`;

/** 「판 2로」 / 「판 3으로」, 「판 2가」 / 「판 3이」 (by how the last digit is read). */
const lo = (n: number) => `${n}${[0, 3, 6].includes(n % 10) ? "으로" : "로"}`;
const iga = (n: number) => `${n}${[0, 1, 3, 6, 7, 8].includes(n % 10) ? "이" : "가"}`;

/** Recipients as one line ("a@x, b@y 외 3명" beyond the first three). */
export const toLine = (to: readonly string[]) => (to.length ? `${to.slice(0, 3).join(", ")}${to.length > 3 ? ` 외 ${to.length - 3}명` : ""}` : "");

/** A mailto link when the draft is mail and every recipient looks like an address; the body only while the link stays short. */
export function mailtoOf(draft: Pick<OutwardDraft, "kind" | "to" | "subject" | "body">): string | null {
  if (draft.kind !== "mail" || !draft.to.length) return null;
  const address = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+$/;
  if (!draft.to.every((entry) => address.test(entry))) return null;
  const base = `mailto:${draft.to.map(encodeURIComponent).join(",")}?subject=${encodeURIComponent(draft.subject)}`;
  const whole = `${base}&body=${encodeURIComponent(draft.body)}`;
  if (whole.length <= OUTWARD_LIMITS.mailtoLength) return whole;
  return base.length <= OUTWARD_LIMITS.mailtoLength ? base : null;
}

/** What the person is handed for their own channel. `files`: the gateway's own copies (what the draft names, as hashed). */
export function handoffOf(draft: OutwardDraft, files: OutwardHandoff["files"], scrub: Scrub = (text) => text): OutwardHandoff {
  // Review F10: scrubbed again now — a secret stored after the draft is masked in what is copied or opened.
  const body = scrub(draft.body), subject = scrub(draft.subject), to = draft.to.map(scrub);
  return {
    draftId: draft.id, revision: draft.revision, hash: draft.hash, kind: draft.kind, mailto: mailtoOf({ kind: draft.kind, to, subject, body }), body,
    head: [`받는 사람: ${to.join(", ") || "(적지 않음)"}`, ...(subject ? [`제목: ${subject}`] : [])].join("\n"),
    files,
  };
}

export type OutwardCardInput = {
  draft: OutwardDraft;
  phase: "open" | "handed";
  /** The project's and the run's titles, the member's step name ("2단계 「연락 담당」"). */
  work: string | null;
  run: string | null;
  step: string;
  /** Earlier revisions of this draft (the person asked for a rewrite this many times). */
  earlier: number;
  /** The gateway's copies of the attachments (absolute), in the draft's order. */
  files: OutwardHandoff["files"];
  scrub: Scrub;
};

/** The person's card for a draft (stop kind `outward`), in its two phases. The whole draft is the basis, never shortened. */
export function outwardCard(input: OutwardCardInput): PersonCard {
  const { draft, phase } = input;
  const what = OUTWARD_KIND_LABEL[draft.kind];
  const to = toLine(draft.to);
  const handedAt = draft.handed ? `${CARD_PLACE_LABEL[draft.handed.place as CardPlace] ?? "다른 곳"}에서` : "";
  const lines = [
    `종류: ${what}`,
    ...(draft.to.length ? draft.to.map((entry) => `받는 사람: ${entry}`) : ["받는 사람: (적지 않음)"]),
    `제목: ${draft.subject || "(없음)"}`,
    `회신: ${draft.reply ? "기다림(보낸 뒤 회신 대기)" : "기다리지 않음"}`,
    `본문 (팀원이 쓴 초안 그대로 · ${draft.format === "markdown" ? "Markdown" : "일반 글"} · ${draft.body.length}자):`,
    // Every body line carries BODY_MARK, which no line of the card's own starts with: a body line cannot pass for a
    // recipient, an attachment or the end of the body (the messenger quotes the whole block again with 「│ 」).
    ...draft.body.split("\n").map((entry) => `${BODY_MARK}${entry}`),
    `본문 끝 (${draft.body.split("\n").length}줄).`,
    ...draft.attachments.map((file, index) => `첨부 ${index + 1}: ${file.name} — ${kb(file.bytes)} · 프로젝트 폴더/${file.path}${file.revision !== null ? ` · 판 ${file.revision}` : ""}`),
    // Review F1 / F4 / F5: what the person must know before deciding (a stored secret inside a file, a hard link, a
    // recipient's look-alike letters); a copy that no longer matches its hash is named too (it is not handed over).
    ...draft.attachments.flatMap((file) => (file.warning ? [file.warning] : [])),
    ...(draft.warnings ?? []),
    ...draft.attachments.filter((file) => !input.files.some((copy) => copy.sha256 === file.sha256)).map((file) => `첨부 「${file.path}」의 사본을 확인하지 못해 넘길 수 없습니다(고쳐서 다시 올려 달라고 해 주세요).`),
  ];
  const effects: Record<string, string> = phase === "open" ? {
    send: `보낼 준비를 사람에게 넘깁니다: ${draft.kind === "mail" ? "메일 앱에서 받는 사람 · 제목 · 본문이 채워진 새 메일로 열기(맞을 때), " : ""}본문 복사, 첨부 파일 폴더에서 보기(메신저에서는 이때 처음 파일로 받음). Workbench는 보내지 않습니다. 보낸 뒤 「보냈음」을 누르면 그때 일지에 「사람이 보냄」으로 적힙니다.`,
    rewrite: "적은 말을 팀원에게 보내고, 팀원이 고친 초안을 새 판으로 올리면 다시 이 카드로 묻습니다. 아무것도 보내지 않습니다.",
    decline: "보내지 않습니다. 팀원은 보내지 않은 채 같은 단계를 이어 갑니다. 초안은 판으로 남습니다.",
  } : {
    sent: `「보냈음」은 기록만 합니다 — Workbench는 아무것도 보내지 않습니다. 일지에 「사람이 보냄(${what}, 받는 사람 ${to || "(적지 않음)"})」과 정한 곳을 적고, ${draft.reply ? "회신을 기다립니다(회신이 오면 「회신 옴」)." : "팀원이 같은 단계를 이어 갑니다."}`,
    later: "아무것도 적지 않고 이대로 둡니다. 보낸 뒤에 「보냈음」을 누르세요. 그 전에는 보낸 것으로 적지 않습니다.",
    decline: "보내지 않기로 합니다(보낸 것으로 적지 않습니다). 팀원은 보내지 않은 채 같은 단계를 이어 갑니다.",
  };
  const kind: StopKind = "outward";
  const handoff = phase === "handed" ? handoffOf(draft, input.files, input.scrub) : null;
  const card = finish(kind, {
    id: `outward:${draft.id}`, createdAt: phase === "handed" && draft.handed ? draft.handed.at : draft.at,
    subject: { workId: draft.workId, work: input.work, runId: draft.runId, run: input.run, stepId: draft.stepId, step: input.step, member: draft.madeBy.role },
    // The headline names the draft by counts only; the recipients, the subject and the body are said once, in the basis.
    headline: phase === "open"
      ? `${ga(input.step)} 바깥으로 보낼 ${what} 초안을 올렸습니다(판 ${draft.revision}): 받는 사람 ${draft.to.length}${draft.kind === "post" ? "곳" : "명"}${draft.attachments.length ? `, 첨부 ${draft.attachments.length}개` : ""}. 읽고 정해 주세요.`
      : `보낼 준비를 넘긴 ${what}(판 ${draft.revision}) — 보냈으면 「보냈음」을 눌러 주세요. 보내기 전에는 보낸 것으로 적지 않습니다.`,
    done: `${ga(input.step)} 초안을 판 ${lo(draft.revision)} 썼습니다${input.earlier ? `(사람이 고쳐 달라고 한 뒤 ${input.earlier}번 다시 씀)` : ""}. Workbench와 팀원은 아무것도 보내지 않았습니다.${phase === "handed" ? ` 사람이 ${handedAt} 「내가 보낸다」를 골라 보낼 준비를 넘겨받았습니다.` : ""}`,
    stopped: phase === "open"
      ? `${wa(input.step)} 그 뒤 단계가 이 초안을 기다리며 멈춰 있습니다. 아무것도 바깥으로 나가지 않았습니다.`
      : `${ga(input.step)} 사람이 보냈다고 알릴 때까지 기다립니다. 보냈는지는 사람만 압니다.`,
    kept: "그대로 두면 아무것도 나가지 않습니다. 초안은 판으로 남고, 팀원은 허락 범위와 상관없이 직접 보낼 수 없습니다. 일감은 언제든 「멈춤」 · 「여기까지」로 세울 수 있습니다.",
    basis: {
      request: null, places: [],
      rule: "바깥으로 나가는 것은 팀원이 보내지 않습니다. 사람이 읽고 자기 메일 · 메신저로 직접 보냅니다(허락 범위로 풀 수 없음).",
      documents: draft.attachments.map((file) => ({ name: file.name, revision: file.revision })),
      counts: [], lines,
    },
    choices: STOPS(kind, effects),
    bind: { hash: draft.hash, phase, later: draft.later ?? 0, revision: draft.revision, files: input.files.map((file) => file.sha256), body: handoff ? createHash("sha256").update(`${handoff.head}\n${handoff.body}`).digest("hex") : null },
  }, input.scrub);
  // Review F1: while the draft is open the card carries no file (nothing of a file's content leaves before 「내가 보낸다」).
  const files = phase === "handed" ? input.files.map((file) => ({ name: file.name, path: file.path, sha256: file.sha256, warning: file.warning ?? null, secret: Boolean(file.warning && draft.attachments.find((entry) => entry.sha256 === file.sha256)?.secret) })) : [];
  return { ...card, outward: { draftId: draft.id, revision: draft.revision, phase, files, mailto: handoff?.mailto ?? null, body: handoff?.body ?? "", head: handoff?.head ?? "" } };
}

/** The registry's choices that this phase offers, with their effects (registry order). */
function STOPS(kind: StopKind, effects: Record<string, string>): CardChoice[] {
  return STOP_KINDS[kind].choices.filter((choice) => effects[choice.id] !== undefined)
    .map((choice) => ({ id: choice.id, label: choice.label, effect: effects[choice.id]!, widens: choice.widens, outward: choice.outward, ...(choice.text ? { text: true } : {}) }));
}

// ── what the member is told (its next request) ─────────────────────────────────────────────

const quote = (text: string) => `「${one(text, 600)}」`;

// The member is not told where the person decided (the journal is): the same words from every place (HC-22).
export const sentRequest = (draft: OutwardDraft) =>
  `[프로젝트 팀 단계 ${draft.madeBy.seq} · 보낼 초안] 사람이 초안(판 ${draft.revision}, 제목 ${quote(draft.subject || "(없음)")})을 직접 보냈다고 알렸습니다. 같은 글을 다시 보내거나 보내려 하지 마세요. 이 단계의 남은 일을 이어 가고, 끝나면 workbench-team done 으로 알리세요.`;

export const declinedRequest = (draft: OutwardDraft) =>
  `[프로젝트 팀 단계 ${draft.madeBy.seq} · 보낼 초안] 사람이 초안(판 ${draft.revision})을 보내지 않기로 했습니다. 아무것도 보내지 마세요. 보내지 않은 채로 이 단계의 남은 일을 이어 가고, 그래서 끝낼 수 없으면 workbench-team ask 로 사람에게 물으세요.`;

export const rewriteRequest = (draft: OutwardDraft, words: string) =>
  `[프로젝트 팀 단계 ${draft.madeBy.seq} · 보낼 초안] 사람이 초안(판 ${draft.revision})을 고쳐 달라고 했습니다. 사람의 말: ${quote(words)}\n고친 초안을 workbench-team draft --file <초안.json> 으로 다시 올리세요(판 ${iga(draft.revision + 1)} 됩니다). 직접 보내지 마세요. 보내는 것은 사람이 합니다.`;

export const awaitedReply = (draft: OutwardDraft) => `「${one(draft.subject || "(제목 없음)", 120)}」의 회신 (사람이 ${OUTWARD_KIND_LABEL[draft.kind]}로 보냄)`;

/** The tool's answer once the draft is up. */
export const draftedAnswer = (draft: OutwardDraft) =>
  `초안을 올렸습니다(판 ${draft.revision}${draft.attachments.length ? `, 첨부 ${draft.attachments.length}개` : ""}). 사람이 카드에서 읽고 직접 보내거나, 고쳐 달라고 하거나, 보내지 않기로 합니다. Workbench도 팀원도 보내지 않습니다. 이 턴은 여기서 마치세요.`;

/** One attachment as the draft keeps it. */
export const attachmentOf = (name: string, path: string, sha256: string, bytes: number, revision: number | null): OutwardAttachment => ({ name, path, sha256, bytes, revision });
