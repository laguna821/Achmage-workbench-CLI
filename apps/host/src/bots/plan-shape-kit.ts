import { draftJson } from "./test-kit.ts";

// A whole 0.5.8 draft for the tests of 51d (plan-shape.test.ts, creator-058.test.ts).

/** A whole 0.5.8 draft: the goal as a result, 쓰임, today, what was removed, the rung, and each step's nature and why. */
export function shapedJson(over: Record<string, unknown> = {}): Record<string, unknown> {
  const base = draftJson();
  return draftJson({
    goalAsResult: "업체가 무엇을 고칠지 알게 되고, 재신청 요청서가 정해진다",
    use: "repeated",
    today: ["회신 메일을 연다", "요청표를 연다", "항목마다 손으로 대조한다", "대조표를 한글로 옮긴다", "업체에 보낼 글을 쓴다"],
    removed: [
      { what: "대조표를 한글로 옮기기", how: "removed", why: "받는 쪽이 Markdown 표로도 읽습니다" },
      { what: "회신 메일 열기", how: "merged", into: "자료 점검", why: "자료 점검이 회신을 직접 읽습니다" },
    ],
    way: { rung: "team", why: "대조와 검토를 다른 눈이 해야 합니다", notCheaper: "도구 하나로는 회신의 뜻을 요청표 항목에 맞출 수 없습니다" },
    steps: [
      { ...(base.steps as Record<string, unknown>[])[0], nature: "criteria", why: "빠진 항목이 업체에 가지 않게 하려고" },
      { ...(base.steps as Record<string, unknown>[])[1], nature: "judgement", why: "근거 없는 항목이 그대로 나가지 않게 하려고" },
    ],
    ...over,
  });
}
