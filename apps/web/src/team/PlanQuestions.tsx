import { useRef, useState } from "react";
import type { ProposalQuestion } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { codeOf, errorLine, teamApi } from "./team-api.ts";

type Draft = { hash?: string; wording: string; picked: string; own: string; writing: boolean; entered: boolean };
type Answer = { questionId: string; answer: string };
const wording = (q: ProposalQuestion) => JSON.stringify([q.text, q.choices ?? []]);
const initial = (q: ProposalQuestion): Draft => ({
  wording: wording(q), picked: q.choices?.includes(q.recommended ?? "") ? q.recommended! : "", own: "", writing: !q.choices?.length, entered: false,
});
const valueOf = (d: Draft) => (d.writing ? d.own : d.picked).trim();

export function PlanQuestions({ api, hostId, proposalId, hash, questions, disabled, onDone }: {
  api: Api; hostId: string; proposalId: string; hash: string; questions: ProposalQuestion[]; disabled: boolean; onDone: () => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const storageKey = (questionId: string) => "workbench.plan.draft." + JSON.stringify([hostId, proposalId, questionId]);
  const stored = (questionId: string): Draft | undefined => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey(questionId)) ?? "null");
      const d = saved?.versions?.[hash] ?? saved?.versions?.[saved.latest];
      return d && typeof d.wording === "string" && typeof d.own === "string" && typeof d.picked === "string" && typeof d.writing === "boolean" && d.entered === true ? d : undefined;
    } catch { return undefined; }
  };
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState("");
  const sending = useRef(false);
  const draftOf = (q: ProposalQuestion) => drafts[q.id] ?? stored(q.id) ?? initial(q);
  const edit = (q: ProposalQuestion, patch: Partial<Draft>) => {
    const draft = { ...draftOf(q), ...patch, hash, wording: wording(q), entered: true };
    setDrafts(previous => ({ ...previous, [q.id]: draft }));
    try {
      const key = storageKey(q.id);
      const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ latest: hash, versions: { ...saved?.versions, [hash]: draft } }));
    } catch { /* The editor still works when browser storage is unavailable. */ }
  };
  const ready = questions.flatMap((q) => {
    const d = draftOf(q);
    const answer = valueOf(d);
    return d.entered && d.wording === wording(q) && answer ? [{ questionId: q.id, answer }] : [];
  });
  const send = async (rows: Answer[], together = false) => {
    if (disabled || sending.current || !rows.length) return;
    sending.current = true; setBusy(true); setLine("");
    try {
      const calls = teamApi(api);
      if (together) await calls.answerQuestions(proposalId, rows, hash);
      else await calls.answerQuestion(proposalId, rows[0]!.questionId, rows[0]!.answer, hash);
      const next = { ...drafts };
      for (const row of rows) delete next[row.questionId];
      setDrafts(next);
      for (const row of rows) {
        try { localStorage.removeItem(storageKey(row.questionId)); } catch { /* Storage unavailable. */ }
      }
      onDone();
    } catch (error) {
      const stale = codeOf(error) === "proposal_changed";
      setLine(stale ? "작전지도가 바뀌었습니다. 작성한 답을 보관했습니다. 새 판을 확인한 뒤 보내 주세요." : errorLine(error));
      if (stale) onDone();
    } finally { sending.current = false; setBusy(false); }
  };

  return <>
    {questions.map((q) => {
      const d = draftOf(q);
      const answer = valueOf(d);
      const changed = d.entered && d.wording !== wording(q);
      const off = disabled || busy;
      return <form key={q.id} className="team-question" aria-label={q.text}
        onSubmit={(event) => { event.preventDefault(); if (answer && !changed) void send([{ questionId: q.id, answer }]); }}>
        <p className="team-question-text">{q.text}</p>
        {changed && <p className="team-quiet-line" role="status">질문이나 보기가 바뀌었습니다. 작성하던 답을 확인해 주세요. <button type="button" className="text-button small" disabled={off} onClick={() => edit(q, d.writing || q.choices?.includes(d.picked) ? {} : { writing: true, own: d.picked })}>작성한 답 사용</button></p>}
        {q.earlierAnswer && <p className="team-question-earlier" data-earlier-answer="">
          <span>전에 이렇게 답하셨습니다: <strong>{q.earlierAnswer}</strong></span>
          <button type="button" className="button small" disabled={off} onClick={() => void send([{ questionId: q.id, answer: q.earlierAnswer! }])}>이 답 그대로</button>
        </p>}
        {q.choices?.length && !d.writing ? <div className="team-choices" role="radiogroup" aria-label={q.text}>
          {q.choices.map((choice) => <label key={choice} className={`team-choice${d.picked === choice ? " picked" : ""}`}>
            <input type="radio" name={`q-${q.id}`} checked={d.picked === choice} disabled={off}
              onClick={() => edit(q, { picked: choice })} onChange={() => edit(q, { picked: choice })} />
            <span>{choice}</span>{choice === q.recommended && <span className="team-badge">권장</span>}
          </label>)}
        </div> : <textarea className="team-answer-field" rows={2} value={d.own} placeholder={q.recommended ? `권장: ${q.recommended}` : "답을 적어 주세요"}
          aria-label={`${q.text} 답`} onChange={(event) => edit(q, { own: event.target.value, writing: true })} disabled={off} />}
        <div className="team-question-keys">
          {q.choices?.length ? <button type="button" className="text-button small" disabled={off} onClick={() => edit(q, { writing: !d.writing })}>{d.writing ? "보기에서 고르기" : "직접 쓰기"}</button> : <span />}
          <button type="submit" className="button small" disabled={off || changed || !answer}>이렇게 답하기</button>
        </div>
      </form>;
    })}
    {!disabled && questions.length > 1 && <div className="team-question-keys">
      <span className="team-muted">작성하거나 선택한 답을 함께 보냅니다.</span>
      <button type="button" className="button" disabled={busy || !ready.length} onClick={() => void send(ready, true)}>일괄 답변 ({ready.length}개)</button>
    </div>}
    {line && <p className="team-quiet-line" role="alert">{line}</p>}
  </>;
}
