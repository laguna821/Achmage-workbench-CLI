import { useState } from "react";
import type { Api } from "../api.ts";
import { errorLine } from "../team/team-api.ts";
import { amendApi } from "./amend-api.ts";
import "./amend.css";

// 0.5.8 unit 55a (rule 16, item 5): on the phone screen, 「남은 계획 고치기」 is a text box — the same as the PC's key and the
// messenger's 「남은 계획 고치기: …」: the creator is called back with the line; its new revision comes as a card (바뀌는 것 and
// the grant's lines apart) to be approved. Nothing changes before that approval.

export function PhoneAmend({ api, runId }: { api: Api; runId: string }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const send = () => {
    const line = text.trim();
    if (!line) return;
    setBusy(true); setSaid(null);
    void amendApi(api).start(runId, line).then((answer) => { setSaid(answer.line); setText(""); }, (reason) => setSaid(errorLine(reason))).finally(() => setBusy(false));
  };
  return (
    <form className="phone-amend" data-phone-amend="" onSubmit={(event) => { event.preventDefault(); send(); }}>
      <label className="phone-amend-label" htmlFor={`amend-${runId}`}>남은 계획 고치기</label>
      <textarea id={`amend-${runId}`} className="pn-input" rows={2} value={text} placeholder="무엇을 고칠지 한 줄로 (예: 3단계는 빼고 요약은 한 쪽으로)" onChange={(event) => setText(event.target.value)} />
      <button type="submit" className="button" disabled={busy || !text.trim()}>{busy ? "보내는 중…" : "크리에이터에게 보내기"}</button>
      {said ? <p className="team-quiet-line" role="status">{said}</p> : null}
    </form>
  );
}
