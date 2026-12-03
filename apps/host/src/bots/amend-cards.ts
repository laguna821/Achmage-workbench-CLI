import {
  AMEND_NARROWS_LINE, AMEND_WIDENS_LINE, CREATOR_REENTRY_LABEL, SHORTEN_ANSWER_LABEL, SHORTEN_LINE, STEP_STATE_LABEL,
  type AmendPreview, type CardChoice, type PersonCard, type ProposalRevision, type ShortenAnswer, type ShortenOffer, type WorkflowStep,
} from "@workbench/contracts";
import { choicesOf, finish } from "./card-build.ts";

// 0.5.8 unit 55a: the three card kinds of the amend unit, made BY RULE from state (no model) through card-build.ts
// `finish` — so the PC's 지금, both messengers and the phone screen show and decide them with no code of their own (HC-22).
// The approval card's revision binds the plan revision's hash, the grant revision it was compared with, and the exact
// widening lines (HC-04: one approval, the widening lines on the card that is approved).

type Scrub = (text: string) => string;
const one = (text: string, max = 80) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };

export type AmendCardInput = {
  proposalId: string; workId: string | null; work: string | null; runTitle: string | null; number: number; revision: ProposalRevision;
  plan: string; preview: AmendPreview; paused: boolean; at: number; scrub: Scrub; folder: string | null;
  /** The approval was made before, but the grant in force moved since: approve again with the lines as they are now. */
  again?: boolean;
};

/** The lines of 바뀌는 것 and of the grant as the card (and the plan panel) show them. */
export function amendLines(preview: AmendPreview): string[] {
  const lines = ["바뀌는 것:", ...preview.changes.map((change) => `- ${change.line}`), ...preview.plan.map((entry) => `- ${entry}`)];
  for (const result of preview.results ?? []) {
    if (result.state !== "unchanged") lines.push(`${result.state === "affected" ? "다시 볼 곳" : "아직 모름"} · ${result.path ?? result.seq + "단계"} · ${result.reasons.join(" / ")}`);
  }
  if (preview.grant.widening.length) lines.push(`${AMEND_WIDENS_LINE}:`, ...preview.grant.widening.map((entry) => `+ ${entry}`));
  if (preview.grant.narrowing.length) lines.push(`${AMEND_NARROWS_LINE}:`, ...preview.grant.narrowing.map((entry) => `- ${entry}`));
  if (!preview.grant.widening.length && !preview.grant.narrowing.length) lines.push("허락 범위: 그대로");
  return lines;
}

export function amendCard(input: AmendCardInput): PersonCard {
  const { revision, preview } = input;
  const open = revision.openQuestions.filter((question) => !question.answer);
  const finished = preview.changes.filter((change) => change.kind === "finished").length;
  const wide = preview.grant.widening.length;
  const label = CREATOR_REENTRY_LABEL[preview.entrance];
  const target = preview.runId ? `일감 「${one(input.runTitle ?? revision.title, 60)}」의 남은 단계` : "이 팀이 다음에 돌 계획";
  const effect = [
    `이 판(${input.number}판)으로 ${target}를 바꿉니다.`,
    open.length ? `정할 것 ${open.length}개는 추천대로 둡니다.` : "",
    wide ? `${AMEND_WIDENS_LINE}: 위의 ${wide}줄이 이 승인과 함께 허락 범위에 들어갑니다.` : "",
    preview.inFlight.length ? `지금 일하는 단계 ${preview.inFlight.length}개는 이어서 한 장의 카드로 어떻게 할지 묻습니다.` : "",
    finished ? `끝난 단계 ${finished}개는 그대로입니다.` : "",
    preview.membersAdded.length ? `팀원 ${preview.membersAdded.length}명의 대화를 새로 만듭니다.` : "",
  ].filter(Boolean).join(" ");
  return finish("amend_approval", {
    id: `amend:${input.proposalId}`, createdAt: input.at, folder: input.folder,
    subject: { workId: input.workId, work: input.work, proposalId: input.proposalId, proposalHash: revision.hash, proposal: revision.title, runId: preview.runId, run: input.runTitle },
    headline: `${label}: 고친 작전지도 「${one(revision.title, 60)}」(판 ${input.number})이 승인을 기다립니다.${wide ? ` ${AMEND_WIDENS_LINE}(${wide}줄).` : ""}${input.again ? " 허락 범위가 그사이 바뀌어 다시 묻습니다." : ""}`,
    done: `크리에이터가 고친 판 ${input.number}을 썼습니다. ${preview.runId ? `끝난 단계 ${finished}개와 그 결과는 그대로입니다.` : "돌고 있는 일감은 없습니다."}`,
    stopped: preview.runId ? `아직 아무것도 바뀌지 않았습니다. 일감은 ${input.paused ? "멈춘 채로 있습니다" : "지금 계획대로 계속 갑니다"}.` : "아직 아무것도 바뀌지 않았습니다.",
    kept: "승인하지 않으면 지금 계획과 허락 범위가 그대로입니다. 고친 판은 기록으로 남습니다.",
    basis: {
      request: null, places: [], rule: null,
      documents: [{ name: "작전지도", revision: input.number }],
      // No counters row (51b's rule: what the lines say is not counted again).
      counts: [],
      lines: [...amendLines(preview), "", "고친 작전지도 전문:", ...input.plan.split(/\r?\n/).filter((entry) => !/^<!-- workbench:plan /.test(entry))],
    },
    choices: choicesOf("amend_approval", {
      approve: effect,
      snooze: "내일까지 「지금」에서 내립니다. 일감은 지금 계획대로 갑니다.",
      decline: "이 고친 판을 쓰지 않습니다. 아무것도 바뀌지 않습니다.",
    }).map((choice) => (choice.id === "approve" && open.length ? { ...choice, label: `그대로 승인(정할 것 ${open.length}개는 추천대로)` } : choice)),
    bind: { hash: revision.hash, grantRevision: preview.grantRevision, widening: preview.grant.widening },
  }, input.scrub);
}

export type InflightCardInput = {
  proposalId: string; workId: string; work: string | null; runId: string; runTitle: string; number: number; revisionTitle: string;
  steps: { step: WorkflowStep; line: string }[]; at: number; scrub: Scrub; folder: string | null;
};

/** The ONE choice about in-flight steps the approved revision changes (unchanged ones are not asked about). */
export function inflightCard(input: InflightCardInput): PersonCard {
  const n = input.steps.length;
  const extra: CardChoice[] = n > 1 ? input.steps.map(({ step }) => ({ id: `stop:${step.seq}`, label: `${step.seq}단계만 멈추기`, effect: `${step.seq}단계 「${one(step.role ?? "팀원", 30)}」만 멈추고 새 계획대로 하고, 나머지는 그대로 끝내게 둡니다.`, widens: false, outward: false })) : [];
  return finish("amend_inflight", {
    id: `amend-inflight:${input.proposalId}`, createdAt: input.at, folder: input.folder,
    subject: { workId: input.workId, work: input.work, runId: input.runId, run: input.runTitle, proposalId: input.proposalId, proposal: input.revisionTitle, ...(n === 1 ? { stepId: input.steps[0]!.step.id, step: `${input.steps[0]!.step.seq}단계 「${input.steps[0]!.step.role ?? "팀원"}」` } : {}) },
    headline: `고친 계획(판 ${input.number})을 승인했습니다. 지금 일하는 단계 ${n}개를 어떻게 할지 기다립니다.`,
    done: "승인한 판은 기록되었습니다. 끝난 단계는 그대로입니다.",
    stopped: `새 판은 아직 적용하지 않았습니다. 지금 일하는 ${n === 1 ? "단계는" : "단계들은"} 그대로 갑니다.`,
    kept: "정하기 전에는 아무것도 바뀌지 않습니다. 「그대로 끝내게 둔다」를 고르면 하던 일과 그 결과는 지켜집니다.",
    basis: {
      request: null, places: [], rule: null, documents: [{ name: "작전지도", revision: input.number }], counts: [],
      lines: input.steps.map(({ step, line }) => `${step.seq}단계 「${step.role ?? "팀원"}」(${STEP_STATE_LABEL[step.state]}, ${step.attempt}번째): ${line}`),
    },
    choices: choicesOf("amend_inflight", {
      keep: `${n === 1 ? "이 단계는" : "모두"} 하던 대로 끝내게 두고, 그 뒤 남은 단계만 새 판대로 바꿉니다.`,
      stop: `${n === 1 ? "이 단계를" : "모두"} 멈추고(하던 시도는 기록으로 남깁니다) 새 판의 단계로 바꿉니다.`,
    }, extra),
    bind: input.steps.map(({ step }) => [step.id, step.state, step.attempt, step.requestId ?? null]),
  }, input.scrub);
}

/** The 「다음에는 더 짧게」 suggestion: each item with its record; per item 빼기 · 합치기 · 도구 · 스킬로 · 그대로. */
export function shortenCard(input: { offer: ShortenOffer; work: string | null; runTitle: string; scrub: Scrub; folder: string | null }): PersonCard {
  const { offer } = input;
  const open = offer.items.map((item, index) => ({ item, n: index + 1 })).filter(({ item }) => !item.answer);
  const single = open.length === 1;
  const effect = (answer: ShortenAnswer, n: number) => answer === "keep"
    ? `${n}번은 그대로 둡니다. 이 판에서는 다시 권하지 않습니다.`
    : `${n}번을 「${SHORTEN_ANSWER_LABEL[answer]}」로 고른 줄을 크리에이터에게 넘겨 새 판을 부탁합니다(승인하기 전에는 작전지도가 그대로입니다).`;
  const effects: Record<string, string> = {};
  const extra: CardChoice[] = [];
  if (single) for (const answer of ["remove", "merge", "tool", "keep"] as const) effects[answer] = effect(answer, open[0]!.n);
  else for (const { n } of open) for (const answer of ["remove", "merge", "tool", "keep"] as const) extra.push({ id: `${answer}:${n}`, label: `${n}. ${SHORTEN_ANSWER_LABEL[answer]}`, effect: effect(answer, n), widens: false, outward: false });
  return finish("shorten_suggestion", {
    id: `shorten:${offer.id}`, createdAt: offer.createdAt, folder: input.folder,
    subject: { workId: offer.workId, work: input.work, runId: offer.runId, run: input.runTitle },
    headline: `${SHORTEN_LINE}: 「${one(input.runTitle, 60)}」에서 ${offer.items.length}가지(제안 · 답하지 않으면 사라집니다)`,
    done: `일감 「${one(input.runTitle, 60)}」이 끝났습니다. 장부의 기록에서 규칙으로 골랐습니다.`,
    stopped: "아무것도 멈추지 않았습니다. 이것은 제안입니다.",
    kept: "고르지 않으면 작전지도는 그대로이고, 이 제안은 며칠 뒤 사라집니다.",
    basis: {
      request: null, places: [], rule: "장부의 규칙: 지난 몇 번 모두 손대지 않은 단계 · 앞 단계의 꼴만 고치는 단계 · 늘 같은 답을 한 카드",
      documents: [], counts: [],
      lines: offer.items.map((item, index) => `${index + 1}. ${item.what} — ${item.record}${item.answer ? ` → ${SHORTEN_ANSWER_LABEL[item.answer]}` : ""}`),
    },
    choices: choicesOf("shorten_suggestion", effects, extra),
    bind: offer.items.map((item) => [item.key, item.answer ?? null]),
  }, input.scrub);
}
