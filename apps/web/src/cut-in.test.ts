import { describe, expect, it } from "vitest";
import { STEER_REFUSAL_LINE, type Session } from "@workbench/contracts";
import { ENTER_WHILE_BUSY_HINT, canCutIn, enterWhileBusyOf, queuedSendNotice, sendNotice } from "./cut-in.ts";

// 0.6.4 K2: a press of 끼어들기 never ends with nothing on screen, and every engine follows one rule.
const at = (status: Session["status"], provider: Session["provider"] = "claude") => ({ status, provider }) as Session;

describe("cutting in", () => {
  it("is offered for every engine while it works, waits for a card or stops; not for a plan-first or document-editing request", () => {
    for (const provider of ["claude", "codex", "gemini"] as const) {
      for (const status of ["starting", "running", "awaitingApproval", "interrupting"] as const) expect(canCutIn(at(status, provider))).toBe(true);
      for (const status of ["idle", "error"] as const) expect(canCutIn(at(status, provider))).toBe(false);
    }
    expect(canCutIn(at("running"), { plan: true })).toBe(false);
    expect(canCutIn(at("running"), { edits: true })).toBe(false);
    expect(canCutIn(null)).toBe(false);
  });

  it("says why a cut-in waits, what 멈추고 바로 보내기 does, and nothing for a request that went in", () => {
    expect(sendNotice({ duplicate: false, delivery: "steered" }, "auto")).toBeNull();
    expect(sendNotice({ duplicate: false, delivery: "turn" }, "auto")).toBeNull();
    expect(sendNotice({ duplicate: false, delivery: "queued", refusal: "settings" }, "auto")).toBe(STEER_REFUSAL_LINE.settings);
    expect(sendNotice({ duplicate: false, delivery: "queued" }, "interrupt")).toBe("하던 작업을 멈추고 이 요청부터 보냅니다.");
    expect(sendNotice({ duplicate: false, delivery: "queued" }, "queue")).toBe("작업이 끝나면 이어서 보냅니다. 입력창 위에서 고치거나 지울 수 있습니다.");
    // From the waiting list: the reason, or the stop; a slot in the line is shown by the list itself.
    expect(queuedSendNotice({ duplicate: false, delivery: "queued", refusal: "approval" }, "steer")).toBe(STEER_REFUSAL_LINE.approval);
    expect(queuedSendNotice({ duplicate: false, delivery: "queued" }, "interrupt")).toBe("하던 작업을 멈추고 이 요청부터 보냅니다.");
    expect(queuedSendNotice({ duplicate: false, delivery: "queued", waitingFor: "slot" }, "steer")).toBeNull();
    expect(queuedSendNotice({ duplicate: false, delivery: "steered" }, "steer")).toBeNull();
  });
});

// 0.6.4 K3: 설정 › 일반 「작업 중 Enter」.
describe("작업 중 Enter", () => {
  it("is 끼어들기 unless chosen otherwise; an unknown value is 끼어들기", () => {
    expect(enterWhileBusyOf({})).toBe("steer");
    expect(enterWhileBusyOf({ enterWhileBusy: "interrupt" })).toBe("interrupt");
    expect(enterWhileBusyOf({ enterWhileBusy: "queue" })).toBe("queue");
    expect(enterWhileBusyOf({ enterWhileBusy: "nonsense" })).toBe("steer");
    expect(ENTER_WHILE_BUSY_HINT.steer).toBe("AI가 일하는 중에 Enter를 누르면 하던 일에 바로 끼워 넣습니다.");
  });
});
