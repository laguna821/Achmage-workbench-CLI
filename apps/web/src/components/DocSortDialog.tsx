import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SHELF_PLACE_LABEL, SHELF_REASON_LABEL, type DocSortPreview, type DocSortScope, type ShelfPlace, type ShelfReason } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { restoreSurfaceFocus } from "./controls/menu-navigation.ts";

// 0.6.3 D 「문서 정리…」: documents that piled up (before 0.6.3, or on another PC's records) sorted into 문서 and AI 작업
// 산출물 by the gateway's rules from the stored records only (no model): the preview first (per project, per reason;
// a reason's group can go to the other place as a whole), nothing changes before 적용, files never move, 되돌리기 goes
// back to how they showed right before. Afterwards the work files can be cleared at once from here.

const other = (place: ShelfPlace): ShelfPlace => (place === "docs" ? "work" : "docs");

/** The preview with the flipped groups moved: per project and in total (the groups keep their reasons). */
export function flipped(preview: DocSortPreview, flip: ReadonlySet<ShelfReason>, workOf: (id: string) => string | undefined) {
  const works = preview.works.map((entry) => ({ ...entry }));
  const total = { ...preview.total };
  for (const group of preview.groups) {
    if (!flip.has(group.reason)) continue;
    for (const id of group.ids) {
      const entry = works.find((work) => work.workId === workOf(id));
      if (entry) { entry[group.place] -= 1; entry[other(group.place)] += 1; }
      total[group.place] -= 1;
      total[other(group.place)] += 1;
    }
  }
  return { works, total };
}

export function DocSortDialog({ api, scope, title, workOf, onClose, onToast, onClearWork }: {
  api: Pick<Api, "docSortPreview" | "docSortApply" | "docSortUndo">;
  scope: DocSortScope;
  /** What is sorted, in words ("모든 프로젝트", 「폴더」, 「프로젝트」). */
  title: string;
  /** The project a document belongs to (the app's state). */
  workOf: (artifactId: string) => string | undefined;
  onClose: () => void;
  onToast: (text: string) => void;
  /** After 적용: clear a project's AI work files at once (the project's section does it; absent: not offered here). */
  onClearWork?: (workId: string) => void;
}) {
  const [preview, setPreview] = useState<DocSortPreview | null>(null);
  const [flip, setFlip] = useState<Set<ShelfReason>>(new Set());
  const [applied, setApplied] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const opener = useRef<Element | null>(typeof document === "undefined" ? null : document.activeElement);
  useLayoutEffect(() => () => restoreSurfaceFocus(opener.current, null), []);
  useEffect(() => {
    let live = true;
    api.docSortPreview(scope).then((next) => { if (live) setPreview(next); }, (error: Error) => { if (live) setProblem(error.message); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const view = preview ? flipped(preview, flip, workOf) : null;
  const run = (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    void work().catch((error: Error) => setProblem(error.message)).finally(() => setBusy(false));
  };
  return (
    <div className="modal-backdrop" onMouseDown={(event) => !busy && event.target === event.currentTarget && onClose()} onKeyDown={(event) => !busy && event.key === "Escape" && onClose()}>
      <div className="nav-dialog doc-sort-dialog" role="dialog" aria-modal="true" aria-label="문서 정리">
        <h2>문서 정리 · {title}</h2>
        <p>앱에 남은 기록만으로 나눕니다(AI 모델을 쓰지 않습니다). 파일은 옮기거나 지우지 않고, 목록에서 보이는 칸만 바뀝니다. 사람이 직접 옮긴 문서는 그대로 둡니다.</p>
        {!preview && !problem ? <p role="status">기록을 살피는 중…</p> : null}
        {view && preview ? (
          <>
            <p className="doc-sort-total" role="status"><strong>문서 {view.total.docs}</strong> · <strong>AI 작업 산출물 {view.total.work}</strong>{view.total.insufficient ? ` · 판별 근거 부족 ${view.total.insufficient}(문서에 남김)` : ""}{preview.kept ? ` · 사람이 정한 것 ${preview.kept}(그대로)` : ""}</p>
            {view.works.length > 1 ? (
              <table className="doc-sort-works">
                <thead><tr><th>프로젝트</th><th>문서</th><th>AI 작업 산출물</th></tr></thead>
                <tbody>{view.works.map((work) => <tr key={work.workId}><td>{work.title}</td><td>{work.docs}</td><td>{work.work}</td></tr>)}</tbody>
              </table>
            ) : null}
            <ul className="doc-sort-groups" aria-label="이유별 묶음">
              {preview.groups.map((group) => {
                const place = flip.has(group.reason) ? other(group.place) : group.place;
                return (
                  <li key={group.reason}>
                    <span>{SHELF_REASON_LABEL[group.reason]} {group.ids.length}</span>
                    <span className="doc-sort-place">→ {SHELF_PLACE_LABEL[place]}</span>
                    {applied === null ? (
                      <button type="button" className="text-button" aria-pressed={flip.has(group.reason)} onClick={() => setFlip((current) => { const next = new Set(current); if (next.has(group.reason)) next.delete(group.reason); else next.add(group.reason); return next; })}>
                        {flip.has(group.reason) ? "원래대로" : `${SHELF_PLACE_LABEL[other(group.place)]}로 돌리기`}
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {applied !== null ? <p role="status">{applied}개 문서의 칸을 바꿨습니다.</p> : null}
          </>
        ) : null}
        {problem ? <p role="alert">{problem}</p> : null}
        <div className="nav-dialog-foot">
          <button type="button" className="button" disabled={busy} onClick={onClose} autoFocus>{applied === null ? "취소" : "닫기"}</button>
          {applied !== null ? (
            <>
              {applied > 0 ? <button type="button" className="button" disabled={busy} onClick={() => run(async () => { const { restored } = await api.docSortUndo(); onToast(`${restored}개 문서를 정리 전으로 되돌렸습니다.`); setApplied(null); })}>되돌리기</button> : null}
              {onClearWork && scope.kind === "work" ? <button type="button" className="button" disabled={busy} onClick={() => { onClearWork(scope.id); onClose(); }}>산출물 정리…</button> : null}
            </>
          ) : (
            <button type="button" className="button primary" disabled={busy || !preview} aria-busy={busy || undefined} onClick={() => run(async () => { const { changed } = await api.docSortApply(scope, [...flip]); setApplied(changed); onToast(changed ? `문서 정리: ${changed}개의 칸을 바꿨습니다.` : "바꿀 것이 없었습니다."); })}>적용</button>
          )}
        </div>
      </div>
    </div>
  );
}
