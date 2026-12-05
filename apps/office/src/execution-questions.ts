import type { QuestionCardAnswer, QuestionSurfaceView, QuestionInput, QuestionAnswerValue } from "../../../vendor/ieumoffice/packages/agent-core/src/a2ui-question-card.ts";
import type { OfficeInteractionField, OfficeInteractionRequest, OfficeInteractionResponse } from "../../../packages/contracts/src/office-execution.ts";

function fieldFor(input: QuestionInput, index: number): OfficeInteractionField {
  const prompt = [input.label, input.description, input.kind === "Slider" ? `${input.min} ~ ${input.max}` : null].filter(Boolean).join("\n");
  const field = { id: `q${index}`, prompt, required: input.required };
  if (input.kind === "CheckBox") return { ...field, options: [{ id: "yes", label: "예" }, { id: "no", label: "아니요" }] };
  if (input.kind !== "ChoicePicker") return field;
  return { ...field, multiple: input.variant === "multipleSelection",
    options: [...input.options.map((option, i) => ({ id: `v${i}`, label: option.label })), { id: "decide", label: "AI가 정하도록 맡기기" }] };
}

/** An independent document worker has no visible editor. Collect the card in its originating conversation. */
export async function answerOfficeCard(view: QuestionSurfaceView, ask: (request: OfficeInteractionRequest) => Promise<OfficeInteractionResponse | null>): Promise<QuestionCardAnswer> {
  const answers: Record<string, QuestionAnswerValue> = Object.create(null);
  const decideForMe: string[] = [];
  const prompt = [view.title, view.description, view.footer].filter(Boolean).join("\n") || "문서 작업을 이어가기 위한 질문입니다.";
  for (let start = 0; start < view.inputs.length; start += 24) {
    const inputs = view.inputs.slice(start, start + 24);
    const response = await ask({ prompt, fields: inputs.map(fieldFor) });
    if (!response) return { kind: "skip" };
    for (const [i, input] of inputs.entries()) {
      const raw = response[`q${i}`];
      const values = Array.isArray(raw) ? raw : raw ? [raw] : [];
      if (!values.length) { answers[input.id] = input.initial; continue; }
      if (input.kind === "ChoicePicker") {
        if (values.includes("decide")) decideForMe.push(input.id);
        else answers[input.id] = input.options.filter((_, index) => values.includes(`v${index}`)).map(option => option.value);
      } else if (input.kind === "CheckBox") answers[input.id] = values[0] === "yes";
      else if (input.kind === "Slider") {
        const value = Number(values[0]);
        if (!Number.isFinite(value) || value < input.min || value > input.max) throw new Error(`${input.label} 값은 ${input.min}~${input.max} 사이여야 합니다.`);
        answers[input.id] = value;
      } else answers[input.id] = values[0]!;
    }
  }
  return { kind: "submit", answers, decideForMe };
}
