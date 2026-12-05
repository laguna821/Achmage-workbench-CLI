import { describe, expect, it } from "vitest";
import type { QuestionSurfaceView } from "../../../vendor/ieumoffice/packages/agent-core/src/a2ui-question-card.ts";
import { answerOfficeCard } from "./execution-questions.ts";

const view: QuestionSurfaceView = {
  surfaceId: "layout", title: "구성을 정해 주세요", inputs: [
    { id: "theme", kind: "ChoicePicker", label: "디자인", variant: "multipleSelection", required: true, options: [{ label: "밝게", value: "light" }, { label: "어둡게", value: "dark" }], initial: [] },
    { id: "notes", kind: "CheckBox", label: "노트", required: false, initial: true },
    { id: "scale", kind: "Slider", label: "크기", required: true, min: 1, max: 3, initial: 1 },
    { id: "text", kind: "TextField", label: "추가 설명", variant: "shortText", required: false, initial: "" },
  ],
};
describe("independent editor question cards", () => {
  it("returns the values of the selected options and the original field types", async () => {
    const answer = await answerOfficeCard(view, async request => {
      expect(request.fields[0]?.options?.map(option => option.label)).toContain("어둡게");
      return { q0: ["v1"], q1: "no", q2: "2", q3: "오후 발표" };
    });
    expect(answer).toEqual({ kind: "submit", answers: { theme: ["dark"], notes: false, scale: 2, text: "오후 발표" }, decideForMe: [] });
  });
  it("keeps skipping distinct from delegating a specific choice", async () => {
    expect(await answerOfficeCard(view, async () => null)).toEqual({ kind: "skip" });
    expect(await answerOfficeCard(view, async () => ({ q0: ["decide"], q2: "1" }))).toEqual({ kind: "submit", answers: { notes: true, scale: 1, text: "" }, decideForMe: ["theme"] });
  });
});
