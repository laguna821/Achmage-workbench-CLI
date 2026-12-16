import { describe, expect, it } from "vitest";
import { freshNotices, noticeSaid } from "./app-notices.ts";

describe("the app's standing notices (0.6.4: listed in 알림, said once in the bar)", () => {
  it("says a notice once, when it appears, and again only after it went away and came back", () => {
    expect(freshNotices("", "vault")).toEqual(["vault"]);
    expect(freshNotices("vault", "vault")).toEqual([]);
    expect(freshNotices("vault", "access,vault")).toEqual(["access"]);
    expect(freshNotices("access,vault", "")).toEqual([]);
    expect(freshNotices("", "layout,access,vault")).toEqual(["layout", "access", "vault"]);
  });
  it("the bar's one line names the notice and is an alert for a problem", () => {
    expect(noticeSaid(["vault"])).toEqual({ kind: "error", text: "비밀 보관함을 열지 못했습니다. 알림에서 확인하세요." });
    expect(noticeSaid(["access"])).toEqual({ kind: "info", text: "새 대화의 권한 기본값이 바뀌었습니다. 알림에서 확인하세요." });
    // A problem among several is what the line is about.
    expect(noticeSaid(["access", "layout"])).toEqual({ kind: "error", text: "화면 배치를 저장하지 못했습니다. 알림에서 확인하세요." });
  });
});
