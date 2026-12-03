// @vitest-environment jsdom
// Unit G (finish-058): 그리기 is never silent — the three states and the plain line under 자동.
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
  it("says what the start-up check chose and why", () => {
    expect(paintLine({ median: null, light: false })).toBe("화면을 그리는 속도를 재고 있습니다.");
    expect(paintLine({ median: 31, light: true })).toBe("이 컴퓨터는 화면을 그리는 속도가 느려 가볍게 그리고 있습니다(그림자를 뺐습니다).");
    expect(paintLine({ median: 16, light: false })).toBe("전체 효과로 그리고 있습니다.");
  });
  it("shows the line under 자동 and follows the check's result on <html>", async () => {
    render(<FinishPaintRow value="auto" onChange={() => undefined} />);
    expect(screen.getByText("화면을 그리는 속도를 재고 있습니다.")).toBeTruthy();
    await act(async () => { document.documentElement.dataset.finishProbe = "212"; document.documentElement.dataset.finishLite = "1"; await new Promise((done) => setTimeout(done, 0)); });
    expect(screen.getByText("이 컴퓨터는 화면을 그리는 속도가 느려 가볍게 그리고 있습니다(그림자를 뺐습니다).")).toBeTruthy();
  });
  it("forced 전체 효과 and 가볍게 say what they do", () => {
    render(<FinishPaintRow value="full" onChange={() => undefined} />);
    expect(screen.getByText(/그림자와 빛을 모두 그립니다/)).toBeTruthy();
    cleanup();
    render(<FinishPaintRow value="light" onChange={() => undefined} />);
    expect(screen.getByText(/그림자를 빼고 가볍게 그립니다/)).toBeTruthy();
  });
});
