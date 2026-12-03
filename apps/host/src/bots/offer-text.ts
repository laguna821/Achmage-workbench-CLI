import { PROVIDER_LABEL, STEP_STATE_LABEL, withParticle, type Case, type GrantDraft, type OutsideEffect, type ProposalRevision, type ProvisionOperation, type Provider, type ReadinessItem, type StepState } from "@workbench/contracts";
import { readable, type TableStyle } from "../channels/format.ts";
import { cutAt } from "../channels/shape.ts";
import { impactWord } from "./case-text.ts";
import { CREATOR_MATERIAL } from "./creator.ts";
import { cleanText } from "./draft.ts";

// What a person reads in the messenger for 0.5.7 D2 (product text, Korean, plain words): the ONE message of a proposal
// revision that came from an expert's case ("이런 프로젝트를 만들까요?"), its buttons and what each answers, the
// narrowing choices the gateway can apply by rule, the status lines after 프로젝트 만들기, a case's notice, and the
// creator's first request for entrance D. No model writes any of it: every line is made from the records.

export const OFFER_LABEL = {
  view: "계획 보기", narrow: "범위 수정", make: "프로젝트 만들기", snooze: "보류", recheck: "준비 다시 확인", accept: "이대로 받기",
  casePlan: "계획 세우기", caseSnooze: "보류",
} as const;

/** The narrowing choices of 범위 수정: each makes a NEW revision by rule (the grant only gets smaller). */
export type NarrowChoice = "no_commands" | "no_network" | "read_only";
export const NARROW_LABEL: Record<NarrowChoice, string> = { no_commands: "명령 실행 없이", no_network: "인터넷 없이", read_only: "읽기만" };

export const OFFER_LINES = {
  /** AC-04: a press on a message whose revision is no longer the newest. */
  changed: "제안이 바뀌었습니다. 새 메시지를 확인해 주세요.",
  closed: "이 제안은 이미 정해졌거나 접혔습니다. PC에서 확인해 주세요.",
  making: "만드는 중 …",
  noNarrowing: "더 줄일 것이 없습니다. 지금 허락 범위가 가장 좁습니다.",
  sameNarrowing: "이미 그렇게 되어 있습니다.",
  notReady: "아직 준비가 안 됐습니다.",
  planGone: "그 계획을 찾지 못했습니다.",
  caseDone: "이미 정한 사안입니다. PC에서 확인해 주세요.",
} as const;

/** Bounds of the message (Telegram 4,096 / Slack 3,000 characters a message; this stays well under both). */
export const OFFER_LIMITS = { title: 120, why: 240, goal: 240, roles: 8, role: 60, question: 200, readiness: 240, summary: 300, total: 2_000 } as const;

/**
 * Security round, finding 4: a link whose address is not visible never leaves in a message of this module. Every link
 * form a messenger or a Markdown reader could make clickable with a hidden address becomes `label (address)` as plain
 * text: Markdown inline `[label](url)` / images, reference `[label][ref]`, angle autolinks `<url>`, HTML anchors, Slack's
 * `<url|label>`. (Telegram entities cannot come from text: this module sends plain text, so none are made.)
 */
export function flattenLinks(text: string): string {
  return text
    .replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi, (_all, a, b, c, label: string) => `${label} (${a ?? b ?? c})`)
    .replace(/<([a-z][a-z0-9+.-]*:[^>|\s]*)\|([^>]*)>/gi, (_all, url: string, label: string) => `${label} (${url})`)
    .replace(/!?\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g, (_all, label: string, url: string) => `${label} (${url})`)
    .replace(/\[([^\]]*)\]\[([^\]]*)\]/g, (_all, label: string, ref: string) => `${label} (${ref})`)
    .replace(/<([a-z][a-z0-9+.-]*:[^>\s]*)>/gi, "$1")
    .replace(/<\/?a\b[^>]*>/gi, "");
}

/** Engine- or creator-written words as they leave for a messenger: credential values hidden, cleaned (frames broken, one
 * line, invisible / control characters out — draft.ts `cleanText`), links flattened, bounded. */
const oneLine = (text: string, limit: number, scrub: (text: string) => string = (value) => value) => {
  const kept = flattenLinks(cleanText(text, scrub));
  return kept.length > limit ? `${cutAt(kept, limit - 1)}…` : kept;
};

const one = (text: string, limit: number) => oneLine(text, limit);

/**
 * 계획 보기 for a messenger: the plan read as the chat would show it, then sent as PLAIN text — every link the reader
 * found shows its address after its label, and whatever it did not take as a link stays literal (plain text is never
 * parsed by Telegram or Slack). `tables`: how the messenger shows a table (Slack: a monospace block).
 */
export function plainPlan(markdown: string, scrub: (text: string) => string, tables?: TableStyle): string {
  const { text, marks } = readable(scrub(markdown), tables ? { tables } : {});
  let out = text;
  for (const mark of marks.filter((entry) => entry.type === "link" && entry.url).sort((a, b) => b.offset - a.offset)) {
    const end = mark.offset + mark.length;
    if (out.slice(mark.offset, end).trim() === mark.url) continue;
    out = `${out.slice(0, end)} (${mark.url})${out.slice(end)}`;
  }
  return flattenLinks(out);
}

const pad = (value: number) => String(value).padStart(2, "0");
/** A day as the person reads it (Korea time, as the cases unit writes deadlines). */
export const dayWords = (at: number) => new Date(at + 9 * 3_600_000).toISOString().slice(0, 10);
const clockWords = (at: number) => { const date = new Date(at + 9 * 3_600_000); return `${date.getUTCMonth() + 1}월 ${date.getUTCDate()}일 ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`; };

const EFFECT_WORD: Record<OutsideEffect, string> = { send_message: "메시지 보내기", send_email: "메일 보내기", publish: "게시하기", delete_outside: "프로젝트 밖 지우기", purchase: "구매하기" };

/**
 * The gateway's own tools that only READ (security round, finding 5): 「읽기만」 keeps exactly these and drops every other
 * entry (`mcp:*`, `credential:*`, `browser:*`, any other `workbench-*` such as `workbench-remote`). `workbench-team` /
 * `workbench-bot` are never listed in a grant (the broker allows them by registration).
 */
export const READ_TOOLS: ReadonlySet<string> = new Set(["workbench-peers", "workbench-find"]);

/** A grant's tools in classes: read-only gateway tools, stored credentials, and everything that can act outside. */
export function toolClasses(grant: GrantDraft): { read: string[]; credentials: string[]; outside: string[] } {
  const read: string[] = [], credentials: string[] = [], outside: string[] = [];
  for (const tool of grant.tools) {
    if (READ_TOOLS.has(tool)) read.push(tool);
    else if (tool.startsWith("credential:")) credentials.push(tool.slice(11));
    else outside.push(tool);
  }
  return { read, credentials, outside };
}

const toolName = (tool: string) => (tool === "workbench-peers" ? "같은 프로젝트 대화 읽기" : tool === "workbench-find" ? "찾기" : tool.startsWith("mcp:") ? `MCP ${tool.slice(4)}` : tool.startsWith("browser:") ? `브라우저 ${tool.slice(8)}` : tool);
const named = (names: string[], limit = 4) => `${names.slice(0, limit).map((name) => one(name, 60)).join(", ")}${names.length > limit ? ` 외 ${names.length - limit}개` : ""}`;

/**
 * The grant in one line (the message): EVERY class of thing it allows — writing, reading beyond the project, commands,
 * the internet, the gateway's read tools, stored credentials, tools that can write outside (counted and named), and
 * outside effects that are asked. The whole grant in words is plan-markdown's `grantLines` (범위 수정's answer).
 */
export function grantLine(grant: GrantDraft): string {
  const parts: string[] = [];
  parts.push(grant.files.write === "project" ? "프로젝트 폴더 안에 쓰기" : grant.files.write.length ? `정한 폴더 ${grant.files.write.length}곳에 쓰기(${named(grant.files.write)})` : "파일 쓰기 없음");
  if (grant.files.read === "anywhere") parts.push("어디서나 파일 읽기");
  if (grant.files.readPaths?.length) parts.push(`프로젝트 밖 ${grant.files.readPaths.length}곳 읽기(${named(grant.files.readPaths)})`);
  parts.push(grant.commands.allow.length ? `묻지 않는 명령 ${grant.commands.allow.length}개(${named(grant.commands.allow)})` : "명령 실행 없음");
  parts.push(grant.network.fetch === "none" ? "인터넷 없음" : grant.network.fetch === "read" ? "인터넷 읽기" : `정한 주소 ${grant.network.fetch.length}곳 읽기(${named(grant.network.fetch)})`);
  const tools = toolClasses(grant);
  if (tools.read.length) parts.push(`읽기 도구: ${named(tools.read.map(toolName))}`);
  if (tools.credentials.length) parts.push(`비밀 보관함 항목 ${tools.credentials.length}개(${named(tools.credentials)})`);
  if (tools.outside.length) parts.push(`바깥에 쓸 수 있는 도구 ${tools.outside.length}개(${named(tools.outside.map(toolName))})`);
  const asked = (Object.keys(grant.effects) as OutsideEffect[]).filter((effect) => grant.effects[effect] === "ask");
  // 0.5.8 53b (C4): "ask" no longer asks — a member never runs an outside effect; it drafts and the person sends.
  parts.push(asked.length ? `바깥으로 보내는 일: 팀원은 초안만 올리고, 보내는 것은 사람(${asked.map((effect) => EFFECT_WORD[effect]).join(", ")})` : "바깥으로 보내기 없음");
  return parts.join(" · ");
}

/** What can still write or act outside the project under this grant (a line for the message), or null. */
export function outsideLine(grant: GrantDraft): string | null {
  const { credentials, outside } = toolClasses(grant);
  const count = credentials.length + outside.length;
  return count ? `주의: 이 허락 범위로는 프로젝트 밖에 쓰거나 보낼 수 있는 도구 · 항목 ${count}개를 묻지 않고 씁니다. 줄이려면 [범위 수정] › 읽기만.` : null;
}

/** The choices that would make this grant smaller (a choice that changes nothing is not offered). */
export function narrowChoices(grant: GrantDraft): NarrowChoice[] {
  const out: NarrowChoice[] = [];
  if (grant.commands.allow.length) out.push("no_commands");
  if (grant.network.fetch !== "none" || grant.tools.some((tool) => tool.startsWith("browser:"))) out.push("no_network");
  if (JSON.stringify(narrowGrant(grant, "read_only")) !== JSON.stringify(grant)) out.push("read_only");
  return out;
}

/** The grant after one narrowing choice: only ever smaller (never a new place, command, address, tool or effect). */
export function narrowGrant(grant: GrantDraft, choice: NarrowChoice): GrantDraft {
  const next: GrantDraft = JSON.parse(JSON.stringify(grant)) as GrantDraft;
  if (choice === "no_commands" || choice === "read_only") next.commands = { allow: [] };
  if (choice === "no_network") {
    next.network = { fetch: "none" };
    next.tools = next.tools.filter((tool) => !tool.startsWith("browser:"));
  }
  if (choice === "read_only") {
    next.files = { ...next.files, write: [] };
    // Only the gateway's own read tools stay: MCP tools, credentials, browsers and every other tool can act outside.
    next.tools = next.tools.filter((tool) => READ_TOOLS.has(tool));
    for (const effect of Object.keys(next.effects) as OutsideEffect[]) next.effects[effect] = "deny";
  }
  return next;
}

/** Every readiness item that fails with its fix, one line each (the answer to 프로젝트 만들기 before it is ready). */
export function readinessFixes(items: ReadinessItem[]): string {
  return items.filter((item) => !item.ok).map((item) => `- ${item.label}${item.detail ? ` — ${item.detail}` : ""}${item.fix ? ` → ${item.fix}` : ""}`).join("\n");
}

/** The first readiness item that fails, in one line (null: ready). */
export function readinessLine(items: ReadinessItem[]): string | null {
  const failed = items.filter((item) => !item.ok);
  if (!failed.length) return null;
  const first = failed[0]!;
  const line = `준비 안 됨: ${first.label}${first.detail ? ` — ${first.detail}` : ""}${first.fix ? ` → ${first.fix}` : ""}`;
  return `${one(line, OFFER_LIMITS.readiness)}${failed.length > 1 ? ` (그 밖에 ${failed.length - 1}개)` : ""}`;
}

export type OfferTextInput = {
  revision: Pick<ProposalRevision, "title" | "why" | "goal" | "roles" | "openQuestions" | "grant" | "kind">;
  number: number;
  /** The case it came from (impact, deadline) and who found it. */
  case: Pick<Case, "impact" | "deadline"> | null;
  finders: string[];
  /** The project a team / join proposal is for (its title). */
  project: string | null;
  expertName: (id: string) => string | null;
  readiness: ReadinessItem[];
  /** Stored credential values and token shapes hidden (the same scrubber as workbench-peers). */
  scrub?: (text: string) => string;
};

/** "이런 프로젝트를 만들까요?" — one message, plain text (the core hides secrets before it leaves). */
export function offerText(input: OfferTextInput): string {
  const { revision } = input;
  const one = (text: string, limit: number) => oneLine(text, limit, input.scrub);
  const lines: string[] = [];
  const head = revision.kind === "new_project" ? "이런 프로젝트를 만들까요?" : `「${one(input.project ?? "기존 프로젝트", 60)}」에 이런 팀을 넣을까요?`;
  lines.push(head, `「${one(revision.title, OFFER_LIMITS.title)}」`);
  const why = [input.case ? `영향 ${impactWord(input.case.impact)}` : null, input.case?.deadline ? `마감 ${dayWords(input.case.deadline)}` : null, revision.why.trim() ? one(revision.why, OFFER_LIMITS.why) : null].filter(Boolean);
  if (why.length) lines.push(`왜 지금: ${why.join(" · ")}`);
  lines.push(`완료 목표: ${one(revision.goal, OFFER_LIMITS.goal)}`);
  const roles = revision.roles.slice(0, OFFER_LIMITS.roles).map((role) => {
    const engine = PROVIDER_LABEL[role.provider as Provider] ?? role.provider;
    const lent = role.expertId ? input.expertName(role.expertId) : null;
    return `${one(role.name, 40)}(${engine}${role.expertId ? ` · 전문가 「${one(lent ?? "찾지 못함", 40)}」` : ""})`;
  });
  lines.push(`참여 역할: ${roles.join(", ")}${revision.roles.length > roles.length ? ` 외 ${revision.roles.length - roles.length}` : ""}`);
  const open = revision.openQuestions.find((question) => !question.answer);
  if (open) lines.push(`정할 것: ${one(open.text, OFFER_LIMITS.question)}${open.recommended ? ` (권장: ${one(open.recommended, 80)} — 승인하면 정하지 않은 채로 진행합니다)` : " (승인하면 정하지 않은 채로 진행합니다)"}`);
  lines.push(`허락 범위: ${grantLine(revision.grant)}`);
  const outside = outsideLine(revision.grant);
  if (outside) lines.push(outside);
  const ready = readinessLine(input.readiness);
  // 0.5.8 51c (inventory D4): the person is not sent to the PC — what is missing and how to fix it is here, and
  // [프로젝트 만들기] stays: pressed before it is ready, it answers with the same line (nothing is made until it is).
  if (ready) lines.push(ready, "고친 뒤 [프로젝트 만들기]를 누르면 준비를 다시 확인하고 만듭니다. 준비되기 전에는 만들지 않습니다.");
  lines.push(`판 ${input.number}${input.finders.length ? ` · 전문가 ${withParticle(input.finders.map((name) => `「${one(name, 40)}」`).join(", "), "이/가")} 찾은 사안에서` : ""}`);
  const text = lines.join("\n");
  return text.length > OFFER_LIMITS.total ? `${cutAt(text, OFFER_LIMITS.total - 1)}…` : text;
}

/** The answer to 범위 수정: the grant in plain words, then what can be taken away. */
export function narrowText(grantWords: string[], number: number, choices: NarrowChoice[], scrub: (text: string) => string = (value) => value): string {
  grantWords = grantWords.map((line) => flattenLinks(scrub(line)));
  return [`허락 범위(판 ${number})`, ...grantWords, "", choices.length ? `줄일 것을 고르면 새 판을 만들어 다시 보냅니다: ${choices.map((choice) => NARROW_LABEL[choice]).join(" / ")}` : OFFER_LINES.noNarrowing].join("\n");
}

const PROVISION_STEP: Record<ProvisionOperation["steps"][number]["name"], string> = { work: "프로젝트", note: "프로젝트 노트", team: "팀", sessions: "팀원 대화", grant: "허락 범위", run: "첫 단계", expert: "전문가", missions: "상시 임무" };

/** The line under the title after 프로젝트 만들기 (here or at the PC): making → made with the first step's state, or stopped. */
export function statusLine(input: { operation: ProvisionOperation | null; workTitle: string | null; firstStep: { role: string; state: StepState } | null; via: "messenger" | "pc" | null; at: number }): string {
  const who = input.via === "pc" ? "PC에서 승인" : "휴대폰에서 승인";
  const when = `${who} · ${clockWords(input.at)}`;
  const operation = input.operation;
  if (!operation || operation.state === "running") {
    const doing = operation?.steps.find((step) => step.state !== "done");
    return `${OFFER_LINES.making}${doing ? ` (지금: ${PROVISION_STEP[doing.name]})` : ""} · ${when}`;
  }
  if (operation.state === "completed") {
    const first = input.firstStep ? ` · 첫 단계 「${one(input.firstStep.role, 40)}」: ${STEP_STATE_LABEL[input.firstStep.state]}` : "";
    return `만들었습니다: 「${one(input.workTitle ?? "프로젝트", 80)}」${first} · ${when}`;
  }
  return `만들다가 멈췄습니다: ${one(operation.problem ?? "확인이 필요합니다", 200)} — PC에서 확인해 주세요. · ${when}`;
}

export const snoozedLine = (until: number) => `보류했습니다. ${clockWords(until)}에 다시 알려 드립니다.`;
export const replacedLine = (why: "revision" | "narrowed" | "ready" | "closed", number?: number) =>
  why === "revision" ? OFFER_LINES.changed
    : why === "narrowed" ? `범위를 줄인 새 ${withParticle(number ? `판 ${number}` : "판", "을/를")} 아래에 보냈습니다.`
    : why === "ready" ? "준비됐습니다. 아래 새 메시지에서 만들 수 있습니다."
    : "PC에서 정했습니다.";

/** A case's notice in the messenger (the cases unit's rule and hourly cap decide when; this is only its words). */
export function caseNoticeText(entry: Pick<Case, "title" | "summary" | "impact" | "deadline">, finder: string, scrub: (text: string) => string = (value) => value): string {
  const one = (text: string, limit: number) => oneLine(text, limit, scrub);
  return [
    `전문가 ${withParticle(`「${one(finder, 40)}」`, "이/가")} 일을 찾았습니다`,
    `「${one(entry.title, OFFER_LIMITS.title)}」`,
    one(entry.summary, OFFER_LIMITS.summary),
    `영향 ${impactWord(entry.impact)}${entry.deadline ? ` · 마감 ${dayWords(entry.deadline)}` : ""}`,
    `[${OFFER_LABEL.casePlan}]을 누르면 그 전문가의 자리에서 크리에이터가 근거를 확인하고 계획을 씁니다. 계획이 준비되면 다시 알려 드립니다.`,
  ].join("\n");
}

export const casePlanStarted = (place: string) => `계획을 세우기 시작했습니다(「${one(place, 60)}」에서). 계획이 준비되면 여기로 알려 드립니다.`;

/** The creator's first request for entrance D (a case): what to do first, then the case (already framed) as material. */
export function caseCreatorRequest(input: {
  case: Pick<Case, "title">; material: string; into: "new" | { title: string };
  experts: { id: string; name: string }[]; projects: { id: string; title: string }[];
  /** Entrance D into a project: the project's own record (creator.ts `creatorRequest`, entrance B), put first. */
  projectMaterial?: string | null;
}): string {
  const lines: string[] = [];
  if (input.projectMaterial) lines.push(input.projectMaterial, "");
  lines.push(`[팀 꾸리기 시작 · 입구: 전문가가 찾은 사안] 사안 「${one(input.case.title, OFFER_LIMITS.title)}」`);
  lines.push("안내 8번대로: 사안의 근거를 먼저 열어 기록과 맞는지 확인하고, 이해한 것을 문장마다 근거와 함께 보여 주세요. 기록에 있는 것은 다시 묻지 마세요.");
  if (input.into === "new") {
    lines.push("사람은 이 사안으로 새 프로젝트를 만들지 정하려 합니다. 아래 「이 사안과 이어진 프로젝트」 가운데 맞는 것이 있으면 새 프로젝트 대신 기존 프로젝트에 넣기(kind: join_existing, targetWorkId)를 제안하세요.");
  } else lines.push(`이 계획은 프로젝트 「${one(input.into.title, 80)}」에 꾸릴 팀입니다.`);
  lines.push(`사안을 찾은 전문가(역할에 expertId로 빌려올 수 있음): ${input.experts.length ? input.experts.map((expert) => `「${one(expert.name, 40)}」 (expertId: ${expert.id})`).join(", ") : "없음"}`);
  lines.push("", "## 이 사안과 이어진 프로젝트");
  lines.push(...(input.projects.length ? input.projects.map((project) => `- 「${one(project.title, 80)}」 (id: ${project.id})`) : ["(없음)"]));
  lines.push("", CREATOR_MATERIAL, input.material);
  return lines.join("\n");
}
