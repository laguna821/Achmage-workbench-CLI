import { TODAY_QUESTION, type ProposalDraft, type ProposalQuestion, type ProposalRevision } from "@workbench/contracts";
import type { EarlierAnswers } from "./creator.ts";

// What `workbench-bot propose` does by rule with the creator's questions (0.5.8 51d, the propose command's validation):
//   rule 10 / HC-17 — a question the person already answered (in an earlier revision of this plan, in an earlier plan of
//     this project as the material handed it over, or "지금은 이 일을 어떻게 하시나요?" once today is known) is not kept
//     open: it is filled with the recorded answer and marked `answeredBy: "record"` (기록에서 확인), and the tool's answer
//     says how many. Same question = same words after NFC, space folding, case folding and the closing ?.!… removed —
//     the rule unit 51a uses for members' questions (run-service `questionKey`), exact, no model;
//   when the rule cannot tell (same question id, other words) the question stays open — asking once more is the safe
//     side — with the earlier answer beside it (`earlierAnswer`) so the person confirms it in one press;
//   Z4 — a result used once (쓰임: 한 번 쓰고 끝) gets one round of questions: after the person answered, no new ones.

import { questionKey } from "./limit-rules.ts";
export { questionKey };

export type Settled = { draft: ProposalDraft; filled: number; hinted: number; errors: string[] };

export function settleQuestions(draft: ProposalDraft, earlierRevisions: readonly ProposalRevision[], earlier: EarlierAnswers | null): Settled {
  const answered = new Map<string, string>();
  const byId = new Map<string, { text: string; answer: string }>();
  for (const revision of earlierRevisions) for (const question of revision.openQuestions) {
    if (!question.answer) continue;
    answered.set(questionKey(question.text), question.answer);
    byId.set(question.id, { text: question.text, answer: question.answer });
  }
  for (const question of earlier?.questions ?? []) if (!answered.has(questionKey(question.text))) answered.set(questionKey(question.text), question.answer);
  const today = earlier?.today ?? [...earlierRevisions].reverse().find((revision) => revision.today !== undefined)?.today;
  if (today !== undefined && !answered.has(questionKey(TODAY_QUESTION))) answered.set(questionKey(TODAY_QUESTION), today === "unknown" ? "모름" : today.join(" / "));

  // One round for a result used once: once anything was answered, only the questions already asked may stay open.
  const once = draft.use === "once" && earlierRevisions.some((revision) => revision.openQuestions.some((question) => question.answer));
  const asked = new Set(earlierRevisions.flatMap((revision) => revision.openQuestions.map((question) => question.id)));

  let filled = 0, hinted = 0;
  const errors: string[] = [];
  const openQuestions: ProposalQuestion[] = draft.openQuestions.map((question, index) => {
    if (question.answer) return question;
    const before = answered.get(questionKey(question.text));
    if (before !== undefined) { filled += 1; return { ...question, answer: before, answeredBy: "record" as const }; }
    const sameId = byId.get(question.id);
    if (once && !asked.has(question.id)) errors.push(`openQuestions[${index}]: 한 번 쓰고 끝낼 일(쓰임: 한 번 쓰고 끝)이라 질문은 한 차례만 합니다. 남은 것은 권장안대로 계획에 쓰세요.`);
    if (sameId) { hinted += 1; return { ...question, earlierAnswer: sameId.answer }; }
    return question;
  });
  return { draft: { ...draft, openQuestions }, filled, hinted, errors };
}
