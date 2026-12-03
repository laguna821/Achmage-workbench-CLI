import { useEffect, useState } from "react";
import { CARD_CHANGED, PHONE_WORDS, WHY_MAX, WHY_PLACEHOLDER, type HandoverDoc, type RunView } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { MarkdownEditor } from "../components/docs/MarkdownEditor.tsx";
import { codeOf, errorLine } from "../team/team-api.ts";
import "./phone.css";

// 0.5.8 54c — 「인계 문서 고치기」 on the phone screen: the hand-over the next step reads, in the Markdown editor the phone
// already has (the project note's), then 「고친 판을 넘기기」. The WHOLE corrected text goes to the gateway, bound to the
// revision shown here (RunService.editHandoverWith, the messenger's path): if it moved meanwhile, nothing is written and the
// screen says 「바뀌었습니다」. The place (휴대폰) is the gateway's.

const id = (value: string) => encodeURIComponent(value);

export function PhoneHandover({ api, runId, stepId, name, onDone, onClose }: {
  api: Api; runId: string; stepId: string;
  /** "1단계 「자료 점검」" */
  name: string;
  onDone: (view: RunView, line: string) => void;
  onClose: () => void;
}) {
  const [doc, setDoc] = useState<HandoverDoc | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [first, setFirst] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    let live = true;
    setLine(null);
    void api.request<HandoverDoc>("GET", `/api/bots/runs/${id(runId)}/steps/${id(stepId)}/handover`).then(async (found) => {
      if (!found.artifactId) throw new ApiRequestError(404, { code: "handover_document", message: "인계 문서를 휴대폰에서 읽지 못했습니다. PC에서 고쳐 주세요." });
      const read = await api.artifactText(found.artifactId, found.revision ?? undefined);
      if (!live) return;
      setDoc(found); setText(read.text); setFirst(read.text);
    }).catch((reason) => { if (live) setLine(errorLine(reason, "인계 문서를 읽지 못했습니다.")); });
    return () => { live = false; };
  }, [api, runId, stepId, bump]);
  const next = doc?.next ? `${doc.next.seq}단계 「${doc.next.role}」` : null;
  const changed = text !== null && text !== first;
  const send = () => {
    if (!doc || text === null) return;
    setBusy(true); setLine(null);
    void api.request<RunView>("POST", `/api/bots/runs/${id(runId)}/steps/${id(stepId)}/handover-text`, { text, shown: doc.revision ?? "not_a_document", ...(why.trim() ? { why: why.trim() } : {}) }).then(
      (view) => onDone(view, `넘겼습니다: ${next ?? "다음 단계"}가 고친 판을 받습니다.${doc.next?.started ? " 그 단계는 앞 판으로 이미 시작해서, 「고친 판으로 이 단계 다시」 또는 「그대로 두기」를 골라 주세요." : ""}`),
      (reason) => {
        if (codeOf(reason) === "card_changed") { setLine(`${CARD_CHANGED} 고친 글은 그대로 두었습니다. 새 판을 읽으려면 「다시 읽기」를 누르세요(고친 글은 사라집니다).`); return; }
        setLine(errorLine(reason));
      },
    ).finally(() => setBusy(false));
  };
  return (
    <div className="phone-sheet" role="dialog" aria-modal="true" aria-label={`${PHONE_WORDS.handoverEditorTitle}: ${name}`} data-phone-handover="">
      <header className="phone-sheet-head">
        <button type="button" className="button" onClick={onClose} disabled={busy}>닫기</button>
        <strong className="phone-sheet-title">{PHONE_WORDS.handoverEditorTitle}</strong>
        <button type="button" className="button primary" data-hand="handover-text" disabled={busy || !changed || !doc} aria-busy={busy || undefined} onClick={send}>{busy ? "넘기는 중…" : PHONE_WORDS.handoverSend}</button>
      </header>
      <p className="phone-sheet-note">
        {doc ? `${name}의 인계 문서 ${doc.path}(${doc.revision ?? "?"}판). ${next ? `${next}가 읽습니다.` : ""} 고친 뒤 「${PHONE_WORDS.handoverSend}」를 누르면 새 판이 되고, ${next ?? "다음 단계"}가 그 판을 받습니다.` : "인계 문서를 읽는 중입니다."}
      </p>
      {line ? <p className="phone-sheet-line" role="alert">{line} <button type="button" className="link small" onClick={() => { setDoc(null); setText(null); setBump((value) => value + 1); }}>다시 읽기</button></p> : null}
      <div className="phone-sheet-editor">
        {text !== null ? <MarkdownEditor look="note" value={text} readOnly={busy} onChange={setText} onSelection={() => undefined} /> : null}
      </div>
      <input className="hands-why phone-sheet-why" type="text" value={why} maxLength={WHY_MAX} placeholder={WHY_PLACEHOLDER} aria-label="왜 (선택)" onChange={(event) => setWhy(event.target.value)} />
      <p className="team-muted phone-sheet-note">고친 글 전체가 인계 문서의 새 판이 됩니다. 넘기기 전에는 다음 단계가 지금 판을 읽고, 앞 판은 문서의 판으로 남습니다.</p>
    </div>
  );
}
