// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AMEND_WIDENS_LINE, NEVER_CAUGHT, type AmendPreview, type ToolsSheet } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { AmendPreviewBlock } from "./AmendPreview.tsx";
import { PhoneAmend } from "./PhoneAmend.tsx";
import { ResultReview } from "./ResultReview.tsx";
import { ToolsSheetOnOpen, ToolsSheetView } from "./ToolsSheet.tsx";

// 0.5.8 unit 55a — the amend screens: the preview (바뀌는 것 old → new, finished as 그대로, the widening lines apart), the
// tools-changed sheet (once; why and last caught; 그대로 둔다 / 다시 살핀다 with lines) and the phone's text box.

afterEach(() => cleanup());

type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return { isRemote: false, calls, request: vi.fn(async (method: string, path: string, body?: unknown) => { const call = { method, path, body }; calls.push(call); return route(call); }) } as unknown as Api & { calls: Call[] };
}

const PREVIEW: AmendPreview = {
  proposalId: "p2", entrance: "amend", hash: "a".repeat(64), runId: "r1", teamId: "t1", grantRevision: 2, state: "open", line: "승인하면 남은 단계가 바뀝니다.",
  changes: [
    { kind: "finished", seq: 1, newSeq: 1, role: "자료 점검", old: "대조", new: "대조", line: "1단계 「자료 점검」: 그대로(끝난 단계는 다시 돌지 않습니다)" },
    { kind: "instruction", seq: 2, newSeq: 2, role: "검토", old: "근거 확인", new: "근거와 빠진 항목 확인", line: "지시: 2단계 「검토」 \"근거 확인\" → \"근거와 빠진 항목 확인\"", inFlight: true },
    { kind: "added", seq: null, newSeq: 3, role: "정리", old: null, new: "한 장으로", line: "단계 추가: 3단계 「정리」 — 한 장으로" },
  ],
  plan: ["팀원 추가: 「정리」 — 새 대화를 만듭니다"], inFlight: [{ stepId: "s2", seq: 2, role: "검토", line: "지시" }], membersAdded: ["정리"], membersRemoved: [],
  grant: { widening: ["묻지 않는 명령: pandoc"], narrowing: ["인터넷 읽기(어느 공개 주소든)"] },
};

describe("the amended plan's preview", () => {
  it("reads the historical result revision and submits one reason against the reviewed plan hash", async () => {
    const preview: AmendPreview = { ...PREVIEW, state: "applied", results: [{ id: "h1", runId: "r1", stepId: "s1", seq: 1, attempt: 2,
      path: "자료/결과.md", artifactId: "doc", revision: 3, sha256: "a".repeat(64), planHash: "b".repeat(64), state: "affected", reasons: ["완료 기준이 이 문서를 참조했습니다."] }] };
    const api = fakeApi(() => preview);
    api.raw = vi.fn(async () => { throw new Error("보관한 판을 읽을 수 없습니다."); });
    const update = vi.fn(), open = vi.fn();
    render(<ResultReview preview={preview} api={api} open={open} update={update} canWrite />);
    fireEvent.click(screen.getByRole("button", { name: "당시 결과 r3 내려받기" }));
    await screen.findByRole("alert");
    expect(api.raw).toHaveBeenCalledWith("doc", 3);
    fireEvent.click(screen.getByRole("button", { name: "현재 결과 문서 열기" }));
    expect(open).toHaveBeenCalledWith("doc");
    const keep = screen.getByRole("button", { name: "그대로 사용" }) as HTMLButtonElement;
    expect(keep.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "결과를 그대로 쓰거나 고칠 이유" }), { target: { value: "확인한 범위는 같다." } });
    fireEvent.click(keep);
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(api.calls).toEqual([{ method: "POST", path: "/api/bots/amend/proposals/p2/results/h1", body: { choice: "keep", reason: "확인한 범위는 같다.", hash: preview.hash } }]);
  });

  it("lists every step old → new (finished as 그대로), the in-flight question to come, and the widening lines apart", () => {
    render(<AmendPreviewBlock preview={PREVIEW} />);
    expect(screen.getByText(/그대로\(끝난 단계는 다시 돌지 않습니다\)/)).toBeTruthy();
    expect(screen.getByText(/단계 추가: 3단계 「정리」/)).toBeTruthy();
    expect(document.querySelector("[data-change=\"instruction\"][data-in-flight]")).toBeTruthy();
    expect(document.querySelector("[data-amend-inflight]")!.textContent).toContain("그대로 끝내게 둔다 / 멈추고 새 계획대로");
    const widens = document.querySelector("[data-amend-widens]")!;
    expect(widens.textContent).toContain(AMEND_WIDENS_LINE);
    expect(widens.textContent).toContain("+ 묻지 않는 명령: pandoc");
    expect(document.querySelector("[data-amend-narrows]")!.textContent).toContain("인터넷 읽기");
  });

  it("no grant change says so", () => {
    render(<AmendPreviewBlock preview={{ ...PREVIEW, grant: { widening: [], narrowing: [] } }} />);
    expect(document.querySelector("[data-amend-grant-same]")!.textContent).toBe("허락 범위: 그대로");
    expect(document.querySelector("[data-amend-widens]")).toBeNull();
  });
});

const SHEET: ToolsSheet = {
  teamId: "t1", workId: "w1", runId: "r1", planHash: "h", key: "h#build", title: "HNMR 팀",
  changes: [{ kind: "model", role: "검토", from: "a", to: "b", line: "「검토」의 모델: a → b" }],
  items: [
    { key: "step:1", kind: "step", seq: 1, role: "자료 점검", text: "대조합니다", why: "대조표가 없으면 검토가 볼 것이 없다", lastCaught: "11월 20일 14:05 — 검토가 이 단계의 결과를 다시 작업으로 돌려보냄" },
    { key: "limit:budget", kind: "limit", seq: null, role: null, text: "허락 범위의 한도", why: "시간 · 사용량", lastCaught: NEVER_CAUGHT },
  ],
};

describe("tools changed: the sheet", () => {
  it("opens with the recorded selection and only permits a retry for a known pre-dispatch failure", () => {
    const lines = SHEET.items.map((item) => item.text), send = vi.fn();
    const props = { busy: false, line: null, onAnswer: send, onClose: vi.fn() };
    const view = render(<ToolsSheetView {...props} sheet={{ ...SHEET, pending: { lines, state: "retry" } }} />);
    expect((screen.getAllByRole("checkbox") as HTMLInputElement[]).every((box) => box.checked && box.disabled)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "보관한 2줄 다시 보내기" }));
    expect(send).toHaveBeenCalledWith("recheck", lines);
    view.rerender(<ToolsSheetView {...props} sheet={{ ...SHEET, pending: { lines, state: "check" } }} />);
    expect(screen.queryByRole("button", { name: /다시 보내기/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("전달 여부");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("opens once with why and last caught; 다시 살핀다 sends the chosen lines; nothing else", async () => {
    const api = fakeApi((call) => call.path.endsWith("/tools/open") ? { sheet: SHEET } : { line: "크리에이터를 다시 불렀습니다. 새 판은 승인해야 바뀝니다.", proposalId: "p9" });
    const view = render(<ToolsSheetOnOpen api={api} workId="w1" />);
    expect(await screen.findByRole("dialog", { name: "도구가 바뀌었습니다" })).toBeTruthy();
    expect(screen.getByText("「검토」의 모델: a → b")).toBeTruthy();
    expect(screen.getByText("대조표가 없으면 검토가 볼 것이 없다")).toBeTruthy();
    expect(screen.getByText(NEVER_CAUGHT)).toBeTruthy();
    expect((screen.getByRole("button", { name: "다시 살핀다" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "다시 살피기: 대조합니다" }));
    fireEvent.click(screen.getByRole("button", { name: "다시 살핀다(1줄)" }));
    await waitFor(() => expect(api.calls.find((call) => call.path === "/api/bots/amend/works/w1/tools")?.body).toEqual({ key: "h#build", choice: "recheck", lines: ["대조합니다"] }));
    expect(await screen.findByText(/새 판은 승인해야 바뀝니다/)).toBeTruthy();
    view.rerender(<ToolsSheetOnOpen api={api} workId="w1" />);
    expect(api.calls.filter((call) => call.path.endsWith("/tools/open")).length).toBe(1);
  });

  it("nothing changed: no sheet; 그대로 둔다 closes it", async () => {
    const none = fakeApi(() => ({ sheet: null }));
    render(<ToolsSheetOnOpen api={none} workId="w1" />);
    await waitFor(() => expect(none.calls.length).toBe(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    const api = fakeApi((call) => call.path.endsWith("/tools/open") ? { sheet: SHEET } : { line: "그대로 둡니다.", proposalId: null });
    render(<ToolsSheetOnOpen api={api} workId="w1" />);
    fireEvent.click(await screen.findByRole("button", { name: "그대로 둔다" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.at(-1)!.body).toEqual({ key: "h#build", choice: "keep", lines: [] });
  });
});

describe("the phone's 남은 계획 고치기", () => {
  it("a text box that sends the line to the run's amend route and says where the creator is", async () => {
    const api = fakeApi(() => ({ line: "휴대폰에서 「남은 계획 고치기」: 크리에이터를 다시 불렀습니다." }));
    render(<PhoneAmend api={api} runId="r1" />);
    const button = screen.getByRole("button", { name: "크리에이터에게 보내기" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("남은 계획 고치기"), { target: { value: "3단계는 빼 주세요" } });
    fireEvent.click(button);
    await waitFor(() => expect(api.calls[0]).toEqual({ method: "POST", path: "/api/bots/runs/r1/amend", body: { line: "3단계는 빼 주세요" } }));
    expect(await screen.findByText(/크리에이터를 다시 불렀습니다/)).toBeTruthy();
  });
});
