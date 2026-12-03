// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MissionLimits, StepWaiting, WorkflowStep } from "@workbench/contracts";
import { heldStepRowState, limitStepRowState, missionRunRowState } from "../row-state.ts";
import { causeOfLine } from "../team/team-words.ts";
import { MissionLimitLines, fileNames } from "./ExpertPage.tsx";

// 0.5.7 F1 / F3 on screen: the budget-style card by its cause (the grant's limit, the engine's usage with when it frees,
// a repeat), 이어서 하기 sending once past the limit, the mission's limit lines, and the state words (never "작업 중").

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

const step = (cause: "budget" | "usage" | "repeat", until: number | null = null): WorkflowStep => ({
  id: "s1", runId: "r1", seq: 2, memberId: "m", kind: "review", instruction: "검토", handsOver: [], state: "waiting_person", attempt: 1, commandId: null, sessionId: "x",
  waiting: { kind: "person", question: "q", askedAt: Date.UTC(2026, 11, 2, 1), budget: { line: cause === "usage" ? "사용 한도: 5시간 사용량이 95%입니다." : cause === "repeat" ? "같은 요청 반복: 같은 요청이 3번 반복됐습니다." : "허락 범위의 한도: 하루 2번을 다 썼습니다.", why: "first", from: "pending", text: null, checking: null, cause, until } } as StepWaiting,
  outputs: [], summary: null, verdict: null, startedAt: null, endedAt: null,
});

// 0.5.8 51b: the budget-style card is the person's card (cards/cards.test.tsx); a usage wait is a quiet row (D-1, Z2).
describe("the budget-style state words by their cause", () => {
  it("state words: a held step and a 지금 line by their cause", () => {
    expect(heldStepRowState(step("usage"))!.word).toBe("사용 한도 기다림");
    expect(heldStepRowState(step("budget"))!.word).toBe("한도에 걸림");
    expect(limitStepRowState("repeat").word).toBe("같은 요청 반복");
    expect(causeOfLine("사용 한도: 5시간 …")).toBe("usage");
    expect(causeOfLine("같은 요청 반복: …")).toBe("repeat");
    expect(causeOfLine("허락 범위의 한도: …")).toBe("budget");
  });
});

describe("a mission's limit lines and run rows", () => {
  // The lines say only the hour for a time today and add the date otherwise: "today" is pinned (the release build runs
  // in another time zone and on another day than the laptop).
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 11, 2, 9, 0)); });
  const limits: MissionLimits = {
    today: 24, perDay: 24,
    lastRefusal: { at: Date.UTC(2026, 11, 2, 2), why: "오늘 한도를 다 써서 깨우지 않았습니다 (24번).", kind: "budget" },
    pending: { at: new Date(2026, 11, 2, 12, 30).getTime(), kind: "usage", why: "사용 한도", wake: "schedule", files: ["/w/a.md", "/w/b.md"], folded: 3 },
    quiet: { gapMs: 3_600_000, runs: 3, line: "새로 알릴 것 없음이 세 번 이어졌습니다." },
    watches: [{ path: "/home/me/새 논문", state: "watching", line: null, since: 1, seen: 3 }, { path: "/home/me/옛 폴더", state: "paused", line: "폴더가 사라졌습니다.", since: 1, seen: 0 }],
  };
  it("오늘 N번 / 하루 M번, the refusal in the gateway's words, the kept wake, the interval, each folder", () => {
    render(<dl><MissionLimitLines limits={limits} /></dl>);
    expect(screen.getByText("오늘 24번 / 하루 24번")).toBeTruthy();
    expect(document.querySelector("[data-mission-refusal]")!.textContent).toContain("오늘 한도를 다 써서 깨우지 않았습니다 (24번).");
    expect(document.querySelector("[data-mission-pending]")!.textContent).toBe("12시 30분에 깨움 · 사용 한도가 풀릴 때 · 3번을 한 번으로 · 파일: a.md, b.md");
    expect(document.querySelector("[data-mission-quiet]")!.textContent).toContain("간격을 늘림: 1시간");
    expect(document.querySelector("[data-watch-state=\"watching\"]")!.textContent).toBe("지켜보는 중");
    expect(document.querySelector("[data-watch-state=\"paused\"]")!.textContent).toContain("폴더가 없어 멈춤");
  });
  it("a kept wake with no time waits for the running look", () => {
    render(<dl><MissionLimitLines limits={{ ...limits, pending: { ...limits.pending!, at: null, kind: "busy", files: [], folded: 1 } }} /></dl>);
    expect(document.querySelector("[data-mission-pending]")!.textContent).toBe("곧 깨움 · 지금 살펴보는 일이 끝나면");
  });
  it("run rows say why a wake did not go; files by name, bounded", () => {
    expect(missionRunRowState({ status: "refused", limit: { kind: "budget" } }).word).toBe("오늘 한도");
    expect(missionRunRowState({ status: "skipped", limit: { kind: "busy" } }).word).toBe("모아 둠");
    expect(missionRunRowState({ status: "skipped", limit: { kind: "usage" } }).word).not.toBe("작업 중");
    expect(fileNames(["/a/1.md", "/a/2.md", "/a/3.md", "/a/4.md"])).toBe("1.md, 2.md, 3.md 외 1개");
  });
});
