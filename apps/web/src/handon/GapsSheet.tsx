import { useEffect, useState } from "react";
import { CANDIDATE_KEY, GAPS_HEADING, GAP_KIND_LABEL, type GapsPage } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { saveBlobAs } from "../mobile-platform.ts";
import { errorLine } from "../team/team-api.ts";
import { when } from "../team/team-words.ts";
import { handonApi, inDesktop, pickSave } from "./handon-api.ts";
import "./handon.css";

// 막힌 자리가 설명의 빈자리 (0.5.8 unit 55b, E3). By rule from what already happened (the members' questions I answered,
// the cards I decided, my take-overs, 「이 단계 다시」 sentences and "왜" lines), per step: what happened and my own words.
// Nothing to fill in. 「역할 노트 · 단계 설명에 넣을 후보로」 makes a candidate line for the next time the plan is changed —
// nothing is written into a note or a plan by itself. The page can be saved as Markdown to hand back to the giver yourself.

export function GapsSheet({ api, workId, onClose, onToast }: { api: Api; workId: string; onClose: () => void; onToast?: (line: string) => void }) {
  const [page, setPage] = useState<GapsPage | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const calls = handonApi(api);
  useEffect(() => {
    let live = true;
    calls.gaps(workId).then((answer) => { if (live) setPage(answer); }, (reason) => { if (live) setLine(errorLine(reason, "읽지 못했습니다.")); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, workId]);
  const offer = (key: string) => { setBusy(key); setLine(null); void calls.offerCandidate(workId, key).then(setPage, (reason) => setLine(errorLine(reason))).finally(() => setBusy(null)); };
  const save = () => {
    if (!page) return;
    setBusy("save"); setLine(null);
    void (async () => {
      const name = `${GAPS_HEADING} — ${page.title}.md`.replace(/[/\\:*?"<>|]+/g, " ");
      if (inDesktop(api)) {
        const path = await pickSave("이 쪽을 Markdown으로 저장", name, { name: "Markdown", extensions: ["md"] });
        if (!path) return;
        onToast?.(`저장했습니다: ${(await calls.saveGaps(workId, path)).path}`);
      } else saveBlobAs(new Blob([page.markdown], { type: "text/markdown" }), name);
    })().catch((reason) => setLine(errorLine(reason, "저장하지 못했습니다."))).finally(() => setBusy(null));
  };
  const items = page?.steps.flatMap((step) => step.items) ?? [];
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()} onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <div className="nav-dialog handon-sheet" role="dialog" aria-modal="true" aria-label={GAPS_HEADING} data-handon-gaps="">
        <h2 className="handon-title">{GAPS_HEADING}</h2>
        {!page ? <p className="team-quiet-line" role="status">{line ?? "읽는 중입니다…"}</p> : (
          <div className="handon-scroll">
            <p className="handon-lead">{page.reason === "received" ? `건네받은 팀이 일한 기록(일감 ${page.runs}개)에서 사람이 멈춰야 했던 자리입니다.` : page.reason === "repeated" ? `같은 계획을 다시 돌린 기록(일감 ${page.runs}개)에서 사람이 멈춰야 했던 자리입니다.` : "다시 돌리거나 건네받은 계획이 아직 없습니다. 같은 계획이 두 번 돌면 여기에 모입니다."} 따로 적을 것은 없습니다.</p>
            {page.reason && !items.length ? <p className="team-quiet-line">사람이 멈춘 자리가 없었습니다.</p> : null}
            {page.steps.map((step) => (
              <section key={step.seq} className="handon-gap-step" aria-label={`${step.seq}단계 ${step.role}`} data-gap-step={step.seq}>
                <h3 className="handon-h">{step.seq}단계 · {step.role}</h3>
                <ul className="handon-gaps">
                  {step.items.map((item) => (
                    <li key={item.key} data-gap={item.kind}>
                      <span className="handon-gap-what"><strong>{GAP_KIND_LABEL[item.kind]}</strong>{item.what !== GAP_KIND_LABEL[item.kind] ? ` — ${item.what}` : ""}</span>
                      {item.words ? <span className="handon-gap-words">내 말: 「{item.words}」</span> : null}
                      <span className="team-muted">{when(item.at)} · 「{item.runTitle}」</span>
                      {item.candidate ? <span className="handon-candidate" data-gap-candidate="">후보로 둠 — 다음에 계획을 고칠 때 크리에이터가 받습니다</span>
                        : <button type="button" className="text-button small" data-gap-offer="" disabled={Boolean(busy)} onClick={() => offer(item.key)}>{CANDIDATE_KEY}</button>}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        {page && line ? <p className="team-line" role="alert">{line}</p> : null}
        <div className="handon-keys">
          <button type="button" className="text-button" onClick={onClose}>닫기</button>
          {page?.reason ? <button type="button" className="button" data-gaps-save="" disabled={Boolean(busy)} title="이 쪽에 보이는 것만 담습니다. Workbench는 아무에게도 보내지 않습니다" onClick={save}>{busy === "save" ? "저장하는 중…" : "이 쪽을 Markdown으로 저장"}</button> : null}
        </div>
      </div>
    </div>
  );
}
