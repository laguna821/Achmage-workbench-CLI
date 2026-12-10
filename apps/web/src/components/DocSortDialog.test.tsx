// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocSortPreview } from "@workbench/contracts";
import { DocSortDialog } from "./DocSortDialog.tsx";

afterEach(cleanup);

const preview: DocSortPreview = {
  works: [{ workId: "w1", title: "강의", docs: 2, work: 3, insufficient: 0 }, { workId: "w2", title: "연구", docs: 1, work: 0, insufficient: 1 }],
  groups: [{ reason: "not-handed-over", place: "work", ids: ["a", "b"] }, { reason: "work-folder", place: "work", ids: ["c"] }, { reason: "handed-over", place: "docs", ids: ["d"] }, { reason: "person-made", place: "docs", ids: ["e"] }, { reason: "no-evidence", place: "docs", ids: ["f"] }],
  total: { docs: 3, work: 3, insufficient: 1 },
  kept: 0,
};

describe("문서 정리… (0.6.3 D)", () => {
  it("shows the preview counts, sends a group to the other place, applies, then undoes", async () => {
    const api = { docSortPreview: vi.fn(async () => preview), docSortApply: vi.fn(async () => ({ changed: 4 })), docSortUndo: vi.fn(async () => ({ restored: 4 })) };
    const toast = vi.fn();
    render(<DocSortDialog api={api} scope={{ kind: "all" }} title="모든 프로젝트" workOf={(id) => (id === "f" ? "w2" : "w1")} onClose={() => undefined} onToast={toast} />);
    expect(await screen.findByText(/문서 3/)).toBeTruthy();
    expect(screen.getByText(/AI 작업 산출물 3/)).toBeTruthy();
    expect(screen.getByText(/판별 근거 부족 1\(문서에 남김\)/)).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();
    // 작업용 폴더 안의 파일 → 문서로 돌리기: the totals follow.
    fireEvent.click(screen.getAllByRole("button", { name: "문서로 돌리기" })[1]!);
    expect(screen.getByText(/문서 4/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "적용" }));
    await waitFor(() => expect(api.docSortApply).toHaveBeenCalledWith({ kind: "all" }, ["work-folder"]));
    expect(await screen.findByText("4개 문서의 칸을 바꿨습니다.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    await waitFor(() => expect(api.docSortUndo).toHaveBeenCalled());
    expect(toast).toHaveBeenLastCalledWith("4개 문서를 정리 전으로 되돌렸습니다.");
  });
});
