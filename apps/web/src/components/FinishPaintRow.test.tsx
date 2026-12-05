// @vitest-environment jsdom
// HIG reports the current paint mode and explains its first-scroll adjustment.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FinishPaintRow } from "./AppearanceSheet.tsx";
import { paintLine } from "../finish-backdrop.ts";
import { readFinishPaint } from "../theme.ts";

afterEach(() => { cleanup(); delete document.documentElement.dataset.finishProbe; delete document.documentElement.dataset.finishLite; });

describe("그리기 (설정 › 화면, under HIG)", () => {
  it("reads 자동 / 전체 효과 / 가볍게; anything else (and old records) is 자동", () => {
    expect(readFinishPaint("full")).toBe("full");
    expect(readFinishPaint("light")).toBe("light");
    expect(readFinishPaint(undefined)).toBe("auto");
    expect(readFinishPaint("fast")).toBe("auto");
  });
  it("explains what will happen on scroll and what changed afterward", () => {
    expect(paintLine({ median: null, light: false })).toBe("스크롤할 때 화면 움직임을 살피고 효과를 조절합니다.");
    expect(paintLine({ median: 31, light: true })).toBe("스크롤을 가볍게 하려고 그림자를 줄였습니다.");
    expect(paintLine({ median: 16, light: false })).toBe("전체 효과로 그리고 있습니다.");
  });
  it("shows the line under 자동 and updates when the scroll sample is recorded", async () => {
    render(<FinishPaintRow value="auto" onChange={() => undefined} />);
    expect(screen.getByText("스크롤할 때 화면 움직임을 살피고 효과를 조절합니다.")).toBeTruthy();
    await act(async () => { document.documentElement.dataset.finishProbe = "212"; document.documentElement.dataset.finishLite = "1"; await new Promise((done) => setTimeout(done, 0)); });
    expect(screen.getByText("스크롤을 가볍게 하려고 그림자를 줄였습니다.")).toBeTruthy();
  });
  it("forced 전체 효과 and 가볍게 say what they do", () => {
    render(<FinishPaintRow value="full" onChange={() => undefined} />);
    expect(screen.getByText(/그림자와 빛을 모두 그립니다/)).toBeTruthy();
    cleanup();
    render(<FinishPaintRow value="light" onChange={() => undefined} />);
    expect(screen.getByText(/그림자를 빼고 가볍게 그립니다/)).toBeTruthy();
  });
});
