import { useEffect, useState } from "react";
import { useDocsSplit } from "../../shelf.ts";
import type { NavShared } from "./shared.ts";

// 0.6.3 D: after the update nothing is split silently. Once, at the top of the project list: how many of the documents
// are AI work files by the rules, with 「문서 정리…」 (which shows a preview first) — until dismissed or applied.

export function DocSortHint({ shared }: { shared: NavShared }) {
  const split = useDocsSplit();
  const [hint, setHint] = useState<{ docs: number; work: number } | null>(null);
  const sort = shared.actions.docSort;
  useEffect(() => {
    if (!sort || shared.api.isRemote || !split) return;
    let live = true;
    shared.api.docSortHint().then((value) => { if (live && value.show) setHint({ docs: value.docs, work: value.work }); }, () => undefined);
    return () => { live = false; };
  }, [shared.api, sort, split]);
  if (!hint || !sort || !split) return null;
  return (
    <div className="nav-doc-sort-hint" role="status">
      <span>문서 {hint.docs}개 가운데 AI가 만든 중간 파일이 {hint.work}개 있습니다.</span>
      <span className="nav-doc-sort-hint-keys">
        <button type="button" className="button small primary" onClick={() => { setHint(null); sort({ kind: "all" }); }}>문서 정리…</button>
        <button type="button" className="text-button" onClick={() => { setHint(null); void shared.api.dismissDocSortHint().catch(() => undefined); }}>닫기</button>
      </span>
    </div>
  );
}
