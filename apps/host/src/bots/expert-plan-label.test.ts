import { describe, expect, it } from "vitest";
import type { ProposalRevision } from "@workbench/contracts";
import { expertPlanMarkdown } from "./expert-draft.ts";

// 0.5.8 52b: the expert plan's answered questions say where an answer came from — one filled from the record reads
// "기록에서 확인" (rule 10: it was not asked again), never "(대화에서 받은 답)".

const base: Pick<ProposalRevision, "title" | "why" | "understanding" | "grant" | "readiness" | "openQuestions" | "expert"> = {
  title: "연구 전문가", why: "", understanding: [], grant: null as unknown as ProposalRevision["grant"], readiness: [], openQuestions: [],
  expert: { name: "연구 전문가", keeps: "문헌", role: "# 연구 전문가", provider: null, model: null, effort: null, skills: [], missions: [], starter: null, talkFrequency: "weekly" },
};

describe("the expert plan's answered questions", () => {
  it("label the answer by where it came from", () => {
    const markdown = expertPlanMarkdown({ ...base, openQuestions: [
      { id: "a", text: "먼저 말을 얼마나 자주 걸까요?", answer: "주 1회", answeredBy: "record" },
      { id: "b", text: "어느 엔진으로 할까요?", answer: "Claude", answeredBy: "creator" },
      { id: "c", text: "이름은요?", answer: "연구 전문가", answeredBy: "person" },
    ] } as typeof base);
    expect(markdown).toContain("- (답함) 먼저 말을 얼마나 자주 걸까요? → 주 1회 (기록에서 확인)");
    expect(markdown).toContain("- (답함) 어느 엔진으로 할까요? → Claude (대화에서 받은 답)");
    expect(markdown).toContain("- (답함) 이름은요? → 연구 전문가\n");
    expect(markdown).not.toMatch(/주 1회 \(대화에서 받은 답\)/);
    expect(markdown).toContain("먼저 말 거는 빈도(이야깃거리): 주 1회");
  });
});
