import { createHash } from "node:crypto";
import {
  NO_TEAM_LINE_PREFIX, PASSAGE_KINDS, PLAN_RUNG_LABEL, STOP_KINDS, isNoTeam, pauseLine,
  type Case, type CardBasis, type CardChoice, type CardPassage, type CardSubject, type MemoryCandidate, type PassageKind, type PermissionRequest,
  type PersonCard, type ProposalRevision, type ReadinessItem, type StopKind, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";

// The person's cards made BY RULE from state (0.5.8 unit 51a; plan § 4 rule 4, HC-01): one pure builder per stop kind.
// Every card carries the four lines — 끝난 것 (done) · 지금 멈춘 것 (stopped) · 고르면 일어날 일 (each choice's effect) ·
// 그만두면 지켜지는 것 (kept) — and its FULL basis (rule 16 ①: the messenger shows exactly what the PC shows). The revision
// is a hash of everything shown plus what the decision binds to (a proposal's hash); a decision is bound to it.
// No model, no clock beyond what is passed in; every text goes through the credential scrubber passed in.
//
// 0.5.8 unit 51f — the basis says each thing ONCE (cards-basis-once.test.ts, generated over every kind): the request
// verbatim once (the headline names it, the basis holds it exactly); a place inside the project relative to it
// ("프로젝트 폴더", "프로젝트 폴더/자료/a.md"), an outside place in full; the rule in plain Korean (no code names, no tool
// names); the documents by name · 판; nothing the headline or the four lines already say (no counters row beside 「끝난 것」).

type Scrub = (text: string) => string;

/** sha256 over everything a card shows (and what its decision binds to). */
export function cardRevision(shown: unknown): string {
  return createHash("sha256").update(JSON.stringify(shown)).digest("hex").slice(0, 32);
}

const one = (text: string, limit = 400) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat; };
const FINAL = new Set(["verified", "skipped"]);
const IN_FLIGHT = new Set(["dispatched", "running"]);
const isReviewer = (step: WorkflowStep | undefined) => Boolean(step && (step.kind === "review" || step.kind === "verify"));

/** The step a person acts on (the same rule as run-service.ts `current`). */
export function currentStep(steps: readonly WorkflowStep[]): WorkflowStep | null {
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    if (FINAL.has(step.state)) continue;
    if (step.state === "turn_done" && step.kind === "work" && isReviewer(steps[index + 1])) continue;
    return step;
  }
  return null;
}

/** Korean particles by the last syllable (a step's name ends in 」: the role's last syllable decides). */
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
const eul = (word: string) => `${word}${batchim(word) ? "을" : "를"}`;

const STATE_WORD: Record<string, string> = { verified: "확인됨", skipped: "건너뜀", turn_done: "끝났다고 알림" };

/** 0.5.8 55a: exported for amend-cards.ts. */
export function choicesOf(kind: StopKind, effects: Record<string, string>, extra: CardChoice[] = []): CardChoice[] {
  const fixed = STOP_KINDS[kind].choices.filter((choice) => effects[choice.id] !== undefined)
    .map((choice) => ({ id: choice.id, label: choice.label, effect: effects[choice.id]!, widens: choice.widens, outward: choice.outward, ...(choice.text ? { text: true } : {}) }));
  return [...fixed, ...extra];
}

/** A subject's names through the scrubber (ids are the gateway's own and stay). */
const scrubSubject = (subject: CardSubject, scrub: Scrub): CardSubject => Object.fromEntries(Object.entries(subject).map(([key, value]) => [key, typeof value === "string" && !/(Id|Hash)$/.test(key) ? scrub(value) : value])) as CardSubject;

/** The project folder's own name on a card. */
export const PROJECT_FOLDER = "프로젝트 폴더";

/** A place as a person reads it: inside the project relative to it, outside it in full (that is the point of the card). */
export function placeWord(path: string, folder: string | null | undefined): string {
  const root = folder ? folder.replace(/\/+$/, "") : "";
  if (root && (path === root || path === `${root}/`)) return PROJECT_FOLDER;
  if (root && path.startsWith(`${root}/`)) return `${PROJECT_FOLDER}/${path.slice(root.length + 1)}`;
  if (path === "." || path === "./") return PROJECT_FOLDER;
  if (!path.startsWith("/") && !/^[a-z][a-z0-9+.-]*:/i.test(path) && !path.startsWith("~")) return `${PROJECT_FOLDER}/${path.replace(/^\.\//, "")}`;
  return path;
}

/** Every mention of the project folder inside a free text, relative (the request verbatim is never rewritten). */
function relText(text: string, folder: string | null | undefined): string {
  const root = folder ? folder.replace(/\/+$/, "") : "";
  if (!root || root === "/") return text;
  // the folder itself or a path under it — never a sibling that merely starts with the same letters
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`${escaped}(?=/|$|[\\s"'\`),.:;)\\]」』])`, "g"), PROJECT_FOLDER);
}

/** The headline holds the text whole when it is short and on one line; otherwise the basis carries it in full. */
const fits = (text: string, limit: number) => one(text, limit) === text.trim() && !/\s{2,}|\n/.test(text.trim());

export function finish(kind: StopKind, input: { id: string; headline: string; subject: CardSubject; done: string; stopped: string; kept: string; basis: CardBasis; choices: CardChoice[]; createdAt: number; bind?: unknown; folder?: string | null }, scrub: Scrub): PersonCard {
  const def = STOP_KINDS[kind];
  const s = (text: string) => scrub(relText(text, input.folder));
  const basis: CardBasis = {
    // The request verbatim (scrubbed only): what the engine would run is what the person judges.
    request: input.basis.request ? { ...input.basis.request, text: scrub(input.basis.request.text), cwd: input.basis.request.cwd === null ? null : s(input.basis.request.cwd) } : null,
    places: input.basis.places.map(s), rule: input.basis.rule === null ? null : s(input.basis.rule),
    documents: input.basis.documents.map((doc) => ({ name: s(doc.name), revision: doc.revision })), counts: input.basis.counts, lines: input.basis.lines.map(s),
  };
  const shown = {
    kind, headline: s(input.headline), subject: scrubSubject(input.subject, scrub), judgement: def.judgement, prevents: def.prevents,
    done: s(input.done), stopped: s(input.stopped), kept: s(input.kept), basis,
    choices: input.choices.map((choice) => ({ ...choice, label: s(choice.label), effect: s(choice.effect) })),
  };
  return { id: input.id, ...shown, revision: cardRevision({ ...shown, bind: input.bind ?? null }), systemInitiated: def.systemInitiated, createdAt: input.createdAt, decided: null };
}

function passage(kind: PassageKind, input: { id: string; subject: CardSubject; line: string; since: number; effects: Record<string, string> }, scrub: Scrub): CardPassage {
  const actions = PASSAGE_KINDS[kind].actions.filter((action) => input.effects[action.id] !== undefined)
    .map((action) => ({ id: action.id, label: action.label, effect: scrub(input.effects[action.id]!), widens: action.widens, outward: action.outward, ...(action.text ? { text: true } : {}) }));
  const shown = { kind, subject: scrubSubject(input.subject, scrub), line: scrub(input.line), actions };
  return { id: input.id, ...shown, revision: cardRevision(shown), since: input.since };
}

// ── runs (프로젝트 팀의 일감) ────────────────────────────────────────────────────────────────────

export type RunCardContext = {
  run: WorkflowRun;
  /** The project's title. */
  work: string | null;
  /** The member's role name by member id. */
  member: (memberId: string) => string | null;
  /** Every request of a held turn (the broker's hold), verbatim; absent: the one the step kept. */
  heldRequests?: (holdId: string) => PermissionRequest[] | null;
  additionProblem?: (grantId: string, sessionId: string, request: PermissionRequest) => string | null;
  localAccess?: boolean;
  memberLocalAccess?: (memberId: string) => boolean;
  canRetryHold?: (holdId: string) => boolean;
  /** A document of the project by path (name and revision) for the basis. */
  document?: (path: string) => { name: string; revision: number } | null;
  /** The project's folder (Work.cwd): places inside it are shown relative to it. */
  folder?: string | null;
  scrub: Scrub;
};

const roleOf = (ctx: RunCardContext, step: WorkflowStep) => step.role ?? ctx.member(step.memberId) ?? "팀원";
const stepName = (ctx: RunCardContext, step: WorkflowStep) => `${step.seq}단계 「${one(roleOf(ctx, step), 40)}」`;

/** 끝난 것: the finished steps by name and state, the criteria met. */
function doneLine(ctx: RunCardContext): string {
  const { run } = ctx;
  const finished = run.steps.filter((step) => FINAL.has(step.state) || step.state === "turn_done");
  const met = run.doneCriteria.filter((criterion) => criterion.state === "met").length;
  const list = finished.map((step) => `${stepName(ctx, step)} ${STATE_WORD[step.state] ?? step.state}`).join(", ");
  return `단계 ${run.steps.length}개 중 ${finished.length}개 끝남${list ? `(${list})` : ""}. 완료 기준 ${run.doneCriteria.length}개 중 ${met}개 충족.`;
}

/** 그만두면 지켜지는 것: what this card keeps (`extra`), then — once — the finished results and the run itself. */
function keptLine(ctx: RunCardContext, extra = ""): string {
  const finished = ctx.run.steps.filter((step) => FINAL.has(step.state) || step.state === "turn_done").length;
  const handovers = ctx.run.steps.flatMap((step) => step.outputs.filter((output) => output.handover && output.path)).length;
  const results = finished ? `끝난 단계 ${finished}개의 결과${handovers ? `(인계 문서 ${handovers}개 포함)` : ""}는 그대로이고, ` : "";
  return `${extra}${results}일감은 지울 때까지 남아 언제든 「멈춤」 · 「여기까지」로 세울 수 있습니다.`;
}

/** The documents of the run by name · 판, each once (a content hash is never shown; the newest of a path wins). */
function runDocuments(ctx: RunCardContext): CardBasis["documents"] {
  const byPath = new Map<string, CardBasis["documents"][number]>();
  for (const step of ctx.run.steps) for (const output of step.outputs) {
    if (!output.path) continue;
    const doc = ctx.document?.(output.path) ?? null;
    byPath.set(output.path, { name: doc?.name ?? placeWord(output.path, ctx.folder), revision: doc?.revision ?? output.revision ?? null });
  }
  return [...byPath.values()];
}

function subjectOf(ctx: RunCardContext, step: WorkflowStep | null): CardSubject {
  return { workId: ctx.run.workId, work: ctx.work, runId: ctx.run.id, run: ctx.run.title, ...(step ? { stepId: step.id, step: stepName(ctx, step), member: roleOf(ctx, step) } : {}) };
}

const KIND_WORD: Record<string, string> = { command: "명령 실행", edit: "파일 변경", read: "파일 읽기", fetch: "인터넷 읽기", mcp: "도구 사용", other: "요청" };
/** What the grant lacks, by the request's kind ("…이 없습니다"). */
const LACKS: Record<string, string> = { command: "이 명령 줄이", edit: "이 경로에 쓰는 허락이", read: "이 경로를 읽는 허락이", fetch: "이 주소가", mcp: "이 도구가", other: "이런 요청이" };
/** What 「범위에 추가」 puts in, by the request's kind. */
const ADDS: Record<string, string> = { command: "이 명령 줄(이 폴더에서)", edit: "이 경로에 쓰기", read: "이 경로 읽기", fetch: "이 주소", mcp: "이 도구", other: "이 요청" };
/** The rule that held a request, in plain Korean (the gateway's rule names stay in the record, not on the card). */
const RULE_WORD = (rule: string, kind: string) =>
  rule === "outside" || rule.startsWith("outside:") ? `허락 범위 밖 — 승인한 허락 범위에 ${LACKS[kind] ?? LACKS.other} 없습니다.`
  : rule === "budget" ? "허락 범위의 한도 — 승인할 때 정한 양을 넘는 요청입니다."
  : rule === "engine" ? "허락 범위에 없는 AI 엔진입니다."
  : rule.startsWith("grant:") ? "허락 범위가 지금 쓰이지 않는 상태입니다(멈춤 · 만료 · 거둠)."
  : "허락 범위의 규칙에 걸렸습니다.";
/** A request's detail, only when it is not the request again. */
const ownDetail = (request: PermissionRequest) => {
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const detail = request.detail ? flat(request.detail) : "";
  return Boolean(detail) && !request.targets.some((target) => flat(target).includes(detail) || detail.includes(flat(target))) && detail !== flat(request.title);
};
/** The gateway's hold message says something of its own only when, without the requests and its stock phrase, words remain. */
function ownWords(message: string, requests: readonly PermissionRequest[]): string | null {
  let rest = message;
  for (const request of requests) for (const target of [...request.targets, request.title]) if (target) rest = rest.split(target).join(" ");
  rest = rest.replace(/허락 범위에 없는 요청입니다|외\s*\d+\s*건/g, " ").replace(/[\s:.,·—-]+/g, " ").trim();
  return rest ? message : null;
}

/** The four lines of a step waiting at `waiting_person`, per its kind. */
function personCard(ctx: RunCardContext, step: WorkflowStep): PersonCard | CardPassage | null {
  const waiting = step.waiting;
  if (waiting?.kind !== "person") return null;
  const name = stepName(ctx, step);
  const subject = subjectOf(ctx, step);
  const createdAt = waiting.askedAt;
  const card = waiting.cardItemId ?? `${step.attempt}`;
  if (waiting.hold) {
    const hold = waiting.hold;
    const all = ctx.heldRequests?.(hold.id) ?? [hold.request];
    const first = all[0] ?? hold.request;
    // A command verbatim; a file / address request IS its place (inside the project relative to it, outside in full).
    const textOf = (request: PermissionRequest) => request.kind === "command" ? request.targets[0] ?? request.title
      : request.targets.map((target) => (request.kind === "edit" || request.kind === "read" ? placeWord(target, ctx.folder) : target)).join(", ") || request.title;
    const verbatim = textOf(first);
    const several = all.length > 1;
    const placeOf = (request: PermissionRequest) => (request.cwd ? [placeWord(request.cwd, ctx.folder)] : request.kind === "command" ? [PROJECT_FOLDER] : []);
    // Several requests of one turn: the first is the request (verbatim, once); the others a numbered list, each once.
    const lines = several ? [
      `같은 턴에 함께 멈춘 요청 ${all.length - 1}건:`,
      ...all.slice(1).map((request, index) => `${index + 2}. ${KIND_WORD[request.kind] ?? "요청"}: ${textOf(request)}${request.kind === "command" && request.cwd ? ` (${placeWord(request.cwd, ctx.folder)}에서)` : ""}${ownDetail(request) ? ` — ${request.detail}` : ""}`),
    ] : (ownDetail(first) ? [`덧붙인 말: ${first.detail}`] : []);
    const own = ownWords(hold.message, all);
    if (own) lines.push(`게이트웨이의 말: ${own}`);
    const addProblem = all.map((req) => (req.kind === "other" ? "이 요청은 실행 권한 확인이 필요해 작전지도의 허락 목록에 저장할 수 없습니다." :
      step.sessionId && hold.grantId ? ctx.additionProblem?.(hold.grantId, step.sessionId, req) : null)).find(Boolean);
    const unidentified = all.some((req) => req.kind === "other" && !(req.tool === "item/commandExecution/requestApproval" && req.cwd && req.targets.length === 1));
    if (addProblem) lines.push(addProblem);
    if (unidentified) lines.push("이전 요청의 실행 대상을 특정할 수 없습니다. PC의 프로젝트 팀에서 접근 방식을 바꾸고 같은 단계를 다시 시도할 수 있습니다.");
    const these = several ? `이 요청 ${all.length}건` : "이 요청";
    return finish("hold", {
      id: `hold:${step.id}:${card}`, subject, createdAt, folder: ctx.folder ?? null,
      headline: `${ga(name)} 허락 범위 밖의 ${eul(KIND_WORD[first.kind] ?? "요청")} 하려다 멈췄습니다: ${one(verbatim, 120)}`,
      done: doneLine(ctx),
      stopped: `${wa(name)} 그 뒤 단계가 멈춰 있고, ${these}${several ? "은 모두" : "은"} 아직 실행되지 않았습니다.`,
      kept: keptLine(ctx, `그대로 두면 ${several ? "모두 " : ""}실행되지 않고 허락 범위도 바뀌지 않습니다. `),
      basis: { request: { kind: first.kind, text: verbatim, cwd: null, tool: null },
        // the place, once: the request's own folder and targets (the further requests carry theirs on their line)
        places: [...new Set(placeOf(first))],
        rule: RULE_WORD(hold.rule, first.kind), documents: runDocuments(ctx), counts: [], lines },
      choices: choicesOf("hold", {
        ...(!unidentified && { once: `${these}을 이번 한 번만 허용하고 같은 단계를 이어 갑니다. 허락 범위는 바뀌지 않습니다.` }),
        ...(!addProblem && { add: `${several ? "요청마다 그 줄 · 그 경로 · 그 주소" : ADDS[first.kind] ?? ADDS.other}만 허락 범위에 넣고 이어 갑니다. 다음부터는 묻지 않습니다.` }),
        deny: `실행하지 않고 팀원에게 거절을 알립니다. 팀원은 다른 길로 같은 단계를 이어 갑니다.`,
      }, waiting.recoverTool ? [{ id: "retry_tool", label: "기존 요청 거절 후 도구 다시 시도", effect: "이 요청을 거절하고 같은 단계에서 도구를 다시 확인합니다. 새 요청에는 현재 팀 권한을 적용합니다.", widens: false, outward: false }] : (ctx.memberLocalAccess?.(step.memberId) ?? ctx.localAccess) && (ctx.canRetryHold?.(hold.id) ?? true) ? [{ id: "retry_local", label: "현재 팀 권한으로 다시 시도", effect: "현재 팀 권한에 포함된 요청으로 이 단계를 이어 갑니다.", widens: false, outward: false }] : []),
    }, ctx.scrub);
  }
  if (waiting.budget) {
    const budget = waiting.budget;
    const cause = budget.cause ?? "budget";
    if (cause === "usage") {
      return passage("usage_wait", { id: `usage:${step.id}:${card}`, subject, since: createdAt,
        line: `${name}: ${budget.line} 그때 저절로 이어 갑니다.`,
        effects: { now: "사용 한도를 넘겨 이 요청 하나를 지금 보냅니다(허락 범위는 그대로).", end: "일감을 여기서 끝냅니다. 끝난 단계의 결과는 그대로입니다." } }, ctx.scrub);
    }
    const kind: StopKind = cause === "repeat" ? "limit_repeat" : "limit_budget";
    const what = budget.why === "first" ? "첫 요청" : budget.why === "rework" ? "다시 작업 요청" : budget.why === "retry" ? "다시 실행 요청" : budget.why === "check" ? "원본 확인 요청" : "기다림 뒤 이어 가는 요청";
    return finish(kind, {
      id: `limit:${step.id}:${card}`, subject, createdAt, folder: ctx.folder ?? null,
      // the limit's own line is a sentence of its own (it may hold a colon itself)
      headline: `${name}의 ${what}을 보내지 않았습니다. ${one(budget.line, 160)}`,
      done: doneLine(ctx),
      stopped: `${wa(name)} 그 뒤 단계가 멈춰 있습니다.`,
      kept: keptLine(ctx, "그대로 두면 아무것도 보내지 않습니다. "),
      basis: { request: budget.text ? { kind: "request", text: budget.text, cwd: null, tool: null } : null, places: [],
        rule: cause === "repeat" ? "같은 요청 반복 — 같은 일이 되풀이되면 보내기 전에 사람에게 묻습니다." : "허락 범위의 한도 — 승인할 때 정한 하루 요청 수 · 동시 실행 · 단계 수를 넘으면 보내기 전에 묻습니다.",
        documents: runDocuments(ctx), counts: [],
        lines: fits(budget.line, 160) ? [] : [`한도의 말 전부: ${budget.line}`] },
      choices: choicesOf(kind, {
        continue: cause === "repeat" ? `같은 요청을 사람의 결정으로 한 번 더 보냅니다. 다음 되풀이는 다시 묻습니다.` : `한도 안이면 그대로 보내고, 아직 한도에 걸려 있으면 이 요청 하나만 한도를 넘겨 보냅니다(허락 범위는 그대로).`,
        end: `일감을 여기서 끝냅니다. 끝난 단계의 결과는 그대로이고, 보내지 않은 요청은 보내지 않습니다.`,
      }),
    }, ctx.scrub);
  }
  const picks: CardChoice[] = (waiting.choices ?? []).map((choice, index) => ({ id: `pick:${index}`, label: choice, effect: `「${one(choice, 100)}」를 답으로 팀원에게 보내고 같은 단계를 이어 갑니다.`, widens: false, outward: false }));
  return finish("question", {
    id: `question:${step.id}:${card}`, subject, createdAt, folder: ctx.folder ?? null,
    headline: `${ga(name)} 묻습니다: ${one(waiting.question, 160)}`,
    done: doneLine(ctx),
    stopped: `${wa(name)} 그 뒤 단계가 답을 기다리며 멈춰 있습니다.`,
    kept: keptLine(ctx, "답하지 않으면 그 단계는 기다리기만 하고, 팀원이 짐작으로 정하지 않습니다. "),
    // the question is in the headline (in full here only when the headline had to shorten it); its picks are the choices
    basis: { request: null, places: [], rule: null, documents: runDocuments(ctx), counts: [],
      lines: [...(fits(waiting.question, 160) ? [] : [`질문 전부(팀원의 말): ${waiting.question}`]), `단계의 할 일: ${step.instruction}`] },
    choices: choicesOf("question", { answer: "적은 답을 팀원에게 보내고 같은 단계를 이어 갑니다." }, picks),
  }, ctx.scrub);
}

/** The cards and passages of one live run. */
export function runCards(ctx: RunCardContext): { cards: PersonCard[]; passages: CardPassage[] } {
  const { run } = ctx;
  const cards: PersonCard[] = [];
  const passages: CardPassage[] = [];
  if (run.state === "done" || run.state === "cancelled") return { cards, passages };
  if (run.paused) {
    const finished = run.steps.filter((step) => FINAL.has(step.state) || step.state === "turn_done").length;
    const busy = run.steps.find((step) => IN_FLIGHT.has(step.state) && !step.pausedNudge);
    passages.push(passage("paused", { id: `paused:${run.id}`, subject: subjectOf(ctx, null), since: run.paused.at,
      line: pauseLine(finished, busy ? stepName(ctx, busy) : null),
      effects: { resume: "멈춘 자리에서 이어 갑니다. 멈춘 동안 끝난 턴의 결과와 온 회신을 넘기고, 결과를 모르는 단계는 다시 보내지 않습니다." } }, ctx.scrub));
    return { cards, passages };
  }
  const step = currentStep(run.steps);
  if (!step) {
    const open = run.doneCriteria.filter((criterion) => criterion.state !== "met");
    if (open.length) {
      cards.push(finish("run_end", {
        id: `end:${run.id}`, subject: subjectOf(ctx, null), createdAt: run.updatedAt, folder: ctx.folder ?? null,
        headline: `「${one(run.title, 80)}」의 단계가 다 끝났습니다. 완료 기준 ${run.doneCriteria.length}개 중 ${open.length}개가 아직 충족이 아닙니다.`,
        done: doneLine(ctx),
        stopped: "보낼 단계가 남지 않아 일감이 끝낼지를 기다립니다.",
        kept: keptLine(ctx, "그대로 두면 일감은 끝나지 않은 채 남고, 기준을 하나씩 체크하면 다 찼을 때 저절로 끝납니다. "),
        basis: { request: null, places: [], rule: null, documents: runDocuments(ctx), counts: [],
          lines: run.doneCriteria.map((criterion, index) => `완료 기준 ${index + 1}: ${criterion.text} — ${criterion.state === "met" ? "충족" : criterion.state === "unmet" ? "미충족" : "아직"}${criterion.checkedBy === "verify" ? "(확인 단계가 표시)" : criterion.checkedBy === "person" ? "(사람이 표시)" : ""}`) },
        choices: choicesOf("run_end", { end: `일감을 여기서 끝냅니다(사람이 끝냄으로 적힙니다). 충족이 아닌 기준 ${open.length}개는 그대로 적힙니다.` }),
      }, ctx.scrub));
    }
    return { cards, passages };
  }
  if (step.answeredAgain) {
    passages.push(passage("answered_again", { id: `again:${step.id}:${step.answeredAgain.at}`, subject: subjectOf(ctx, step), since: step.answeredAgain.at,
      line: `${ga(stepName(ctx, step))} 다시 물은 「${one(step.answeredAgain.question, 120)}」에 앞서 한 답(${one(step.answeredAgain.answer, 120)})으로 이어 갑니다.`, effects: {} }, ctx.scrub));
  }
  if (step.state === "waiting_person") {
    const made = personCard(ctx, step);
    if (made && "choices" in made) cards.push(made);
    else if (made) passages.push(made);
  } else if (step.state === "waiting_tool" && step.waiting?.kind === "tool") {
    passages.push(passage("waiting_tool", { id: `tool:${step.id}:${step.requestId}:${step.waiting.since}`, subject: subjectOf(ctx, step), since: step.waiting.since,
      line: one(step.waiting.for, 200), effects: { retry: "기존 결과를 유지하고 같은 단계에서 막힌 작업을 다시 시도합니다." } }, ctx.scrub));
  } else if (step.state === "waiting_external" && step.waiting?.kind === "external" && step.waiting.outward) {
    // 0.5.8 53b: the step waits on a draft — its card is the outward service's (bots/outward-service.ts), never 「회신 옴」.
  } else if (step.state === "waiting_external" && step.waiting?.kind === "external") {
    const waiting = step.waiting;
    passages.push(passage("waiting_external", { id: `wait:${step.id}:${step.attempt}:${waiting.since}`, subject: subjectOf(ctx, step), since: waiting.since,
      line: `${ga(stepName(ctx, step))} 회신을 기다립니다: ${one(waiting.for, 200)}${waiting.until ? ` (정한 날까지)` : ""}`,
      effects: { arrived: "회신이 왔다고 알리고(적은 말을 함께) 같은 단계를 이어 갑니다." } }, ctx.scrub));
  } else if (step.state === "needs_check") {
    const effects: Record<string, string> = {
      // 53c: a rule step is made by Workbench itself — nothing is sent, and there is no conversation to ask.
      retry: step.rule ? `Workbench가 같은 규칙으로 다시 바꿉니다(시도 ${step.attempt + 1}). 팀원에게 요청을 보내지 않습니다.`
        : `${stepName(ctx, step)}의 요청을 처음부터 다시 보냅니다(시도 ${step.attempt + 1}). 앞의 요청이 이미 한 일이 있다면 두 번 일어날 수 있습니다.`,
      skip: `이 단계를 건너뛰고 다음 단계로 갑니다. 이 단계의 결과물은 확인하지 않은 채로 적힙니다.`,
    };
    if (!step.checking && !step.rule) effects.check = `${stepName(ctx, step)}에게 읽기만 하는 요청으로 무엇을 했는지 묻습니다. 아무것도 다시 하거나 고치지 않습니다.`;
    const problem = step.problem ?? "결과를 확인하지 못했습니다.";
    // the step's outputs that are not already the basis's documents (a document is named once, by name · 판)
    const outputs = [...new Set(step.outputs.flatMap((output) => (output.path && !ctx.document?.(output.path) ? [placeWord(output.path, ctx.folder)] : [])))];
    cards.push(finish("needs_check", {
      id: `check:${step.id}:${step.attempt}:${step.requestId ?? "-"}:${step.checking ? "checking" : "open"}`, subject: subjectOf(ctx, step), createdAt: step.endedAt ?? run.updatedAt, folder: ctx.folder ?? null,
      headline: `${stepName(ctx, step)}의 결과를 모릅니다: ${one(problem, 160)}`,
      done: doneLine(ctx),
      stopped: `${wa(stepName(ctx, step))} 그 뒤 단계가 결과 확인을 기다립니다.`,
      kept: keptLine(ctx, "그대로 두면 아무것도 다시 보내지 않습니다. "),
      // the outputs are places only when they are not already the documents of the basis
      basis: { request: null, places: outputs.filter((place) => !runDocuments(ctx).some((doc) => doc.name === place)), rule: "결과를 모르는 요청은 저절로 다시 보내지 않습니다.", documents: runDocuments(ctx), counts: [],
        lines: [...(fits(problem, 160) ? [] : [`무엇이 문제인가: ${problem}`]), `단계의 할 일: ${step.instruction}`, ...(step.checking ? ["원본 확인 턴을 이미 보냈습니다."] : [])] },
      choices: choicesOf("needs_check", effects),
    }, ctx.scrub));
  } else if (step.state === "failed") {
    const problem = step.problem ?? "단계가 실패했습니다.";
    cards.push(finish("step_failed", {
      id: `failed:${step.id}:${step.attempt}`, subject: subjectOf(ctx, step), createdAt: step.endedAt ?? run.updatedAt, folder: ctx.folder ?? null,
      headline: `${ga(stepName(ctx, step))} 실패했습니다: ${one(problem, 160)}`,
      done: doneLine(ctx),
      stopped: `${wa(stepName(ctx, step))} 그 뒤 단계가 멈춰 있습니다.`,
      kept: keptLine(ctx, "그대로 두면 다시 보내지 않습니다. "),
      basis: { request: null, places: [], rule: null, documents: runDocuments(ctx), counts: [],
        lines: [...(fits(problem, 160) ? [] : [`남은 줄 전부: ${problem}`]), ...(step.attempt > 1 ? [`이 단계는 ${step.attempt}번 시도했습니다.`] : []), `단계의 할 일: ${step.instruction}`] },
      choices: choicesOf("step_failed", {
        retry: `${stepName(ctx, step)}의 요청을 다시 보냅니다(시도 ${step.attempt + 1}).`,
        skip: "이 단계를 건너뛰고 다음 단계로 갑니다.",
      }),
    }, ctx.scrub));
  }
  return { cards, passages };
}

// ── a proposal's plan (작전지도 승인) ─────────────────────────────────────────────────────────

export type PlanCardInput = {
  proposalId: string; workId: string | null; work: string | null; number: number; revision: ProposalRevision;
  /** The plan as Markdown (작전지도), in full. */
  plan: string; readiness: ReadinessItem[]; at: number; scrub: Scrub; localAccessChoice?: boolean;
};

export function planCard(input: PlanCardInput): PersonCard {
  const { revision } = input;
  if (revision.kind !== "new_expert" && isNoTeam(revision)) return noTeamCard(input);
  const open = revision.openQuestions.filter((question) => !question.answer);
  const answered = revision.openQuestions.length - open.length;
  const notReady = input.readiness.filter((item) => !item.ok);
  const expert = revision.kind === "new_expert";
  const made = expert ? `전문가 「${one(revision.expert?.name ?? revision.title, 60)}」와 상시 임무 ${revision.expert?.missions.length ?? 0}개` : `팀원 ${revision.roles.length}명, 단계 ${revision.steps.length}개, 허락 범위`;
  return finish("plan_approval", {
    id: `plan:${input.proposalId}`, createdAt: input.at,
    subject: { workId: input.workId, work: input.work, proposalId: input.proposalId, proposalHash: revision.hash, proposal: revision.title, ...(!expert && input.localAccessChoice ? { localAccessChoice: true } : {}) },
    headline: `작전지도 「${one(revision.title, 80)}」(판 ${input.number})이 승인을 기다립니다.`,
    done: `크리에이터가 작전지도 ${input.number}판을 썼습니다. 정할 것 ${revision.openQuestions.length}개 중 ${answered}개에 답이 있습니다. 실행 준비 ${input.readiness.length}개 중 ${input.readiness.length - notReady.length}개 됨.`,
    stopped: "아직 아무것도 만들지 않았고, 어떤 일도 시작하지 않았습니다.",
    kept: "승인하지 않으면 프로젝트 · 팀 · 허락 범위는 만들어지지 않습니다. 계획은 판으로 남고, 대화에서 고치면 새 판이 됩니다.",
    basis: {
      request: null, places: [], rule: null,
      documents: [{ name: "작전지도", revision: input.number }],
      counts: [],
      lines: input.plan.split(/\r?\n/).filter((entry) => !/^<!-- workbench:plan /.test(entry)),
    },
    // D1 (rule 10): with questions left open, approving IS taking their recommended answers — one choice, not 승인 then 그대로 진행.
    choices: choicesOf("plan_approval", {
      approve: open.length
        ? `정할 것 ${open.length}개는 추천대로 두고 이 판(${input.number}판)으로 ${made}를 만들고 일을 시작합니다.`
        : `이 판(${input.number}판)으로 ${made}를 만들고 일을 시작합니다.${notReady.length ? ` 준비 안 된 ${notReady.length}개는 그 단계 전에 고치면 됩니다.` : ""}`,
      snooze: "내일까지 「지금」에서 내립니다. 계획은 그대로입니다.",
      decline: "이 제안을 닫습니다. 아무것도 만들지 않습니다.",
    }).map((choice) => (choice.id === "approve" && open.length ? { ...choice, label: `그대로 승인(정할 것 ${open.length}개는 추천대로)` } : choice)),
    bind: revision.hash,
  }, input.scrub);
}

/**
 * 0.5.8 51g: a no-team answer (unit 51d: 없애기 · 도구 하나, no roles, no steps) is a plan card too — 「이대로 받기」 takes
 * it (`acceptNoTeam`, bound to the revision's hash, writes one line into the project note), 나중에, 하지 않기. Nothing
 * is made either way: no project team, no grant.
 */
function noTeamCard(input: PlanCardInput): PersonCard {
  const { revision } = input;
  const open = revision.openQuestions.filter((question) => !question.answer);
  const answered = revision.openQuestions.length - open.length;
  const instead = (revision.way?.instead ?? "").replace(/\s+/g, " ").trim();
  const rung = revision.way ? PLAN_RUNG_LABEL[revision.way.rung] : "팀 없이";
  return finish("plan_approval", {
    id: `plan:${input.proposalId}`, createdAt: input.at,
    subject: { workId: input.workId, work: input.work, proposalId: input.proposalId, proposalHash: revision.hash, proposal: revision.title },
    headline: `크리에이터의 답 「${one(revision.title, 80)}」(판 ${input.number})은 팀 없이 끝납니다(${rung}). 받을지 기다립니다.`,
    done: `크리에이터가 ${input.number}판에 팀 없이 끝나는 답을 썼습니다: ${one(instead || "(한 줄 없음)", 200)}. 정할 것 ${revision.openQuestions.length}개 중 ${answered}개에 답이 있습니다.`,
    stopped: "아직 프로젝트 노트에 적지 않았습니다. 팀 · 허락 범위는 이 답에서 만들어지지 않습니다.",
    kept: "받지 않으면 노트는 그대로이고 아무것도 만들어지지 않습니다. 답은 판으로 남고, 대화에서 고치면 새 판이 됩니다.",
    basis: {
      request: null, places: [], rule: null,
      documents: [{ name: "작전지도", revision: input.number }],
      counts: [],
      lines: input.plan.split(/\r?\n/).filter((entry) => !/^<!-- workbench:plan /.test(entry)),
    },
    choices: choicesOf("plan_approval", {
      accept: `${open.length ? `정할 것 ${open.length}개는 추천대로 두고 ` : ""}이 판(${input.number}판)의 답을 받아 프로젝트 노트에 「${NO_TEAM_LINE_PREFIX}${one(instead, 120)}」 한 줄을 남깁니다. 팀 · 허락 범위는 만들지 않습니다.`,
      snooze: "내일까지 「지금」에서 내립니다. 답은 그대로입니다.",
      decline: "이 제안을 닫습니다. 노트에 적지 않고 아무것도 만들지 않습니다.",
    }).map((choice) => (choice.id === "accept" && open.length ? { ...choice, label: `이대로 받기(정할 것 ${open.length}개는 추천대로)` } : choice)),
    bind: revision.hash,
  }, input.scrub);
}

/**
 * 0.5.8 51f / 51g (plan B3, rule 16): 「질문을 바꾼다」 is offered on the repeat-guard card and on a step that failed three
 * times (the attempt is the last part of the failed card's id) — on the PC (apps/web card-words.ts `reframeOffered`, the
 * same rule) and in the messenger. It is not a choice of the card: the card keeps waiting; the creator is called back for
 * that step (entrance `reframe`).
 */
export const REFRAME_AFTER = 3;
export const REFRAME_LABEL = "질문을 바꾼다";
export const REFRAME_EFFECT = "크리에이터를 다시 불러 이 단계의 목표를 결과로 다시 적고 다른 길을 찾습니다. 새 판은 승인해야 바뀌고, 이 카드는 그대로 기다립니다.";
export function reframeOffered(card: Pick<PersonCard, "kind" | "id" | "subject">): boolean {
  if (!card.subject.runId || !card.subject.stepId) return false;
  if (card.kind === "limit_repeat") return true;
  if (card.kind !== "step_failed") return false;
  const attempt = Number(card.id.split(":").at(-1));
  return Number.isFinite(attempt) && attempt >= REFRAME_AFTER;
}

// ── a case (사안) ─────────────────────────────────────────────────────────────────────────────

export function caseCard(input: { entry: Case; experts: (id: string) => string | null; canPropose: boolean; at: number; scrub: Scrub }): PersonCard {
  const { entry } = input;
  const names = [...new Set(entry.discoveries.map((found) => input.experts(found.expertId) ?? "전문가"))];
  const impact = entry.impact === "high" ? "높음" : entry.impact === "medium" ? "보통" : "낮음";
  const isDocument = (source: Case["sources"][number]) => source.kind === "document" || source.kind === "file";
  const SOURCE_WORD: Record<string, string> = { url: "주소", message: "메시지", event: "일정" };
  const effects: Record<string, string> = {
    snooze: "내일까지 미룹니다. 사안은 그대로 열려 있습니다.",
    dismiss: "넘깁니다(닫음). 30일 안에 같은 일이 다시 올라와도 출처가 바뀌지 않으면 알리지 않습니다.",
  };
  if (input.canPropose) effects.propose = "크리에이터가 이 사안으로 새 프로젝트의 작전지도를 씁니다. 승인하기 전에는 아무것도 만들지 않습니다.";
  return finish("case", {
    id: `case:${entry.id}`, createdAt: entry.updatedAt,
    subject: { workId: entry.workId, work: null, caseId: entry.id, case: entry.title, expert: names.join(", ") || null },
    headline: `${ga(names.join(", ") || "전문가")} 찾은 사안: ${one(entry.title, 120)} (영향 ${impact})`,
    done: `${ga(names.join(", ") || "전문가")} ${entry.filings ?? entry.discoveries.length}번 찾아 적었습니다.`,
    stopped: "프로젝트를 만들지 않았고, 아무도 이 일을 시작하지 않았습니다.",
    kept: "그대로 두면 사안은 열린 채 남고, 출처가 바뀌면 다시 알립니다. 아무것도 만들거나 보내지 않습니다.",
    basis: {
      // each source once: a document as a document (name · 판), anything else as a 출처 line
      request: null, places: [], rule: null,
      documents: entry.sources.filter(isDocument).map((source) => ({ name: source.ref, revision: source.version })),
      counts: [],
      lines: [`요약: ${entry.summary}`, ...(entry.deadline ? [`마감: ${new Date(entry.deadline).toISOString().slice(0, 10)}`] : []), ...entry.sources.filter((source) => !isDocument(source)).map((source) => `출처(${SOURCE_WORD[source.kind] ?? "출처"}): ${source.ref} · ${source.version}`)],
    },
    choices: choicesOf("case", effects),
  }, input.scrub);
}

// ── an expert's memory candidates (기억 후보, 모아서 한 번에) ─────────────────────────────────────

export function memoryCard(input: { expertId: string; expert: string; candidates: MemoryCandidate[]; scrub: Scrub }): PersonCard {
  const offered = input.candidates.filter((candidate) => candidate.state === "offered");
  return finish("memory", {
    id: `memory:${input.expertId}`, createdAt: Math.min(...offered.map((candidate) => candidate.at)),
    subject: { workId: null, work: null, expertId: input.expertId, expert: input.expert },
    headline: `전문가 「${one(input.expert, 60)}」의 기억 후보 ${offered.length}개`,
    done: `${ga(`「${one(input.expert, 60)}」`)} 일하며 배운 줄 ${offered.length}개를 후보로 올렸습니다.`,
    stopped: "기억에는 아직 들어가지 않았습니다. 전문가의 일은 멈추지 않았습니다.",
    kept: "그대로 두면 후보는 기억에 들어가지 않고, 이 전문가는 지금 기억대로 일합니다. 하나씩 고르는 것은 전문가 화면에서 합니다.",
    basis: { request: null, places: [], rule: null, documents: [], counts: [],
      lines: offered.map((candidate, index) => `${index + 1}. ${candidate.text}${candidate.evidence.length ? ` (근거 ${candidate.evidence.length}개)` : ""}`) },
    choices: choicesOf("memory", {
      take_all: `후보 ${offered.length}개를 모두 기억에 넣습니다(기억 화면에서 한 줄씩 되돌릴 수 있습니다).`,
      drop_all: `후보 ${offered.length}개를 모두 버립니다. 기억은 그대로입니다.`,
    }),
    bind: offered.map((candidate) => candidate.id),
  }, input.scrub);
}

// ── suggestions by the record (기록으로 넓히고 거두기) ────────────────────────────────────────

export function widenCard(input: { grantId: string; key: string; work: string | null; workId: string; request: PermissionRequest; records: { at: number; line: string }[]; scrub: Scrub; /** The project folder (places relative to it). */ folder?: string | null }): PersonCard {
  const verbatim = input.request.kind === "command" ? input.request.targets[0] ?? input.request.title : input.request.targets.join(" ") || input.request.title;
  return finish("widen_suggestion", {
    id: `widen:${input.grantId}:${input.key}`, createdAt: input.records[0]?.at ?? 0,
    subject: { workId: input.workId, work: input.work, grantId: input.grantId },
    headline: `이 요청은 지난 ${input.records.length}번 모두 이번만 허용이었습니다 — 범위에 넣을까요?`,
    done: `그때마다 이 요청은 실행되었고, 허락 범위는 그대로입니다.`,
    stopped: "아무것도 멈추지 않았습니다. 이 제안은 기록을 보고 시스템이 먼저 꺼낸 것입니다.",
    kept: "그대로 두면 허락 범위는 바뀌지 않고, 이 요청은 다음에도 카드로 묻습니다.",
    basis: { request: { kind: input.request.kind, text: verbatim, cwd: null, tool: null },
      places: (input.request.kind === "command" ? (input.request.cwd ? [input.request.cwd] : []) : input.request.targets).map((path) => placeWord(path, input.folder)),
      rule: `같은 요청에 ${input.records.length}번 연달아 같은 답을 하면, 범위에 넣을지 기록을 보고 한 번 묻습니다.`, documents: [],
      counts: [], lines: input.records.map((record) => record.line) },
    choices: choicesOf("widen_suggestion", {
      add: `「범위에 추가」와 똑같이, 이 요청에 꼭 필요한 만큼만(${ADDS[input.request.kind] ?? ADDS.other}) 허락 범위에 넣습니다. 다음부터는 묻지 않습니다.`,
      keep: "그대로 둡니다. 다음 다섯 번이 또 모두 「이번만 허용」이 되기 전에는 다시 제안하지 않습니다.",
    }),
    folder: input.folder ?? null,
  }, input.scrub);
}

export function withdrawCard(input: { grantId: string; key: string; work: string | null; workId: string; field: string; entry: string; since: number; lastUsed: number | null; days: number; scrub: Scrub; /** The project folder (places relative to it). */ folder?: string | null }): PersonCard {
  const what = input.field === "commands" ? "명령" : input.field === "tools" ? "도구" : input.field === "write" ? "쓰기 경로" : input.field === "readPaths" ? "읽기 경로" : "주소";
  const line = grantLineWord(input.field, input.entry, input.folder);
  return finish("withdraw_suggestion", {
    id: `withdraw:${input.grantId}:${input.key}`, createdAt: input.since,
    subject: { workId: input.workId, work: input.work, grantId: input.grantId },
    headline: `허락 범위의 ${what} 한 줄을 ${input.days}일 넘게 쓰지 않았습니다 — 거둘까요?`,
    done: `이 한 줄은 허락 범위에 들어간 뒤 ${input.lastUsed ? "마지막으로 쓴 지" : "한 번도 쓰이지 않고"} ${input.days}일이 넘었습니다.`,
    stopped: "아무것도 멈추지 않았습니다. 이 제안은 기록을 보고 시스템이 먼저 꺼낸 것입니다.",
    kept: "그대로 두면 이 줄은 허락 범위에 남습니다.",
    basis: { request: null, places: [], rule: `허락 한 줄을 ${input.days}일 넘게 쓰지 않으면, 거둘지 기록을 보고 한 번 묻습니다.`, documents: [],
      counts: [], lines: [`${what}: ${line}`, `들어간 때: ${new Date(input.since).toISOString().slice(0, 10)}`, ...(input.lastUsed ? [`마지막으로 쓴 때: ${new Date(input.lastUsed).toISOString().slice(0, 10)}`] : [])] },
    choices: choicesOf("withdraw_suggestion", {
      withdraw: "이 한 줄만 뺀 허락 범위의 새 판을 만듭니다. 다른 줄은 그대로입니다. 다시 필요하면 카드에서 「범위에 추가」로 넣을 수 있습니다.",
      keep: "그대로 둡니다. 이 줄을 다시 제안하지 않습니다(그 뒤 쓰이고 또 30일 쉬면 다시 봅니다).",
    }),
    folder: input.folder ?? null,
  }, input.scrub);
}

/** A grant line as a person reads it: `exact:[자료] make a` → "make a (프로젝트 폴더/자료에서, 이 줄 그대로)"; paths relative. */
export function grantLineWord(field: string, entry: string, folder?: string | null): string {
  if (field === "commands") {
    const exact = /^exact:\[([^\]]*)\]\s*(.*)$/.exec(entry);
    if (exact) return `${exact[2]} (${placeWord(exact[1] || ".", null)}에서, 이 줄 그대로)`;
    return entry;
  }
  if (field === "write" || field === "readPaths") {
    const tree = entry.startsWith("tree:"), exact = entry.startsWith("exact:");
    const path = placeWord(entry.replace(/^(exact|tree):/, ""), folder);
    return tree ? `${path} 아래 전부` : exact ? `${path} 한 곳` : path;
  }
  return entry;
}
