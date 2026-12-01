import { describe, expect, it } from "vitest";
import { applySpan, readNote, verifySpan, type Span } from "../project-note.ts";
import { planMarker } from "./plan-markdown.ts";
import { findPlanSection, placePlan } from "./provision-note.ts";

// The `## 작전지도` section of a project note (0.5.7 B3): found by its marker, added after the note's own words or
// replaced as exactly one span, a person's own section never taken over; every byte outside the span stays.

const A = "a".repeat(64), B = "b".repeat(64);
const plan = (hash: string, words = "계획") => `## 작전지도\n${planMarker("p-1", 1, hash)}\n\n**팀** · 판 1\n\n### 목표\n${words}\n\n### 완료 기준\n- [ ] 끝\n`;
const PERSON = "---\nworkbench_id: w1\ntags: [연구]\n---\n# 내 프로젝트\n\n내가 쓴 말.\n\n## 결정\n- 2026-11-30 요청서까지만\n\n## 열린 질문\n- [ ] PDF는 누가\n";

describe("placing the plan in a note", () => {
  it("adds it after the note's own words, leaving every earlier byte and the decisions and questions as they were", () => {
    const place = placePlan(PERSON, plan(A), A);
    if (place.kind !== "write") throw new Error(place.kind);
    expect(place.span.start).toBe(PERSON.length);
    const after = applySpan(PERSON, place.span);
    expect(after.startsWith(PERSON)).toBe(true);
    expect(() => verifySpan(PERSON, after, place.span, { kind: "body" })).not.toThrow();
    const before = readNote(PERSON), now = readNote(after);
    expect(now.decisions).toEqual(before.decisions);
    expect(now.questions).toEqual(before.questions);
    expect(now.properties).toEqual(before.properties);
    expect(findPlanSection(after)).toMatchObject({ hash: A, proposalId: "p-1", revision: 1 });
  });

  it("knows the same revision is there and writes nothing", () => {
    const after = applySpan(PERSON, (placePlan(PERSON, plan(A), A) as { span: Span }).span);
    expect(placePlan(after, plan(A), A).kind).toBe("same");
  });

  it("replaces exactly the marked section with a new revision; what follows it stays byte for byte", () => {
    const tail = "\n## 메모\n사람이 나중에 쓴 줄\n";
    const text = `${PERSON}\n${plan(A, "옛 계획")}${tail}`;
    const place = placePlan(text, plan(B, "새 계획"), B);
    if (place.kind !== "write") throw new Error(place.kind);
    expect(place.replaced?.hash).toBe(A);
    const after = applySpan(text, place.span);
    expect(after.startsWith(`${PERSON}\n`)).toBe(true);
    expect(after.endsWith(tail)).toBe(true);
    expect(after).toContain("새 계획");
    expect(after).not.toContain("옛 계획");
    expect(() => verifySpan(text, after, place.span, { kind: "body" })).not.toThrow();
  });

  it("never takes over a 작전지도 section a person wrote (no marker)", () => {
    const text = `${PERSON}\n## 작전지도\n내가 쓴 계획\n`;
    expect(placePlan(text, plan(A), A).kind).toBe("foreign");
  });

  it("ignores a heading inside a code block and keeps CRLF line endings", () => {
    const text = "---\r\nworkbench_id: w1\r\n---\r\n본문\r\n```\r\n## 작전지도\r\n```\r\n";
    const place = placePlan(text, plan(A), A, "목표: 하나\n\n");
    if (place.kind !== "write") throw new Error(place.kind);
    expect(place.span.replacement).not.toMatch(/[^\r]\n/);
    expect(place.span.replacement.startsWith("\r\n목표: 하나\r\n\r\n## 작전지도\r\n")).toBe(true);
  });

  it("puts the lead words before a plan added to an empty note", () => {
    const text = "---\nworkbench_id: w1\n---\n";
    const place = placePlan(text, plan(A), A, "목표: 하나\n\n");
    if (place.kind !== "write") throw new Error(place.kind);
    expect(applySpan(text, place.span)).toBe(`${text}목표: 하나\n\n${plan(A)}`);
  });
});
