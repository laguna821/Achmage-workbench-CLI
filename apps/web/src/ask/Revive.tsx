import { useState } from "react";
import type { TalkTopic } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { leaveSoon } from "../talk/leaving.ts";
import { askApi, askMessage } from "./ask-api.ts";
import "./ask.css";

// 되살리기 on screen (0.5.8 54b, D6): an `old_note` topic made by rule shows, inside the talk unit's row, what it was made
// of — the note's name and date and a few of its lines, quoted as the person's old words (never a paraphrase) — and one
// quiet key 「이 노트는 꺼내지 않기」 (remembered for good; the invitation goes with it). On the expert's page, one key
// 「옛 노트 하나 꺼내 보기」 (the person asks: always shown, not counted).

export function RevivedNote({ api, topic, phone = false, onChanged }: { api: Api; topic: TalkTopic; phone?: boolean; onChanged?: () => void }) {
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const note = topic.note;
  if (!note) return null;
  const never = () => {
    setBusy(true);
    // 0.6.4 E5: the row stays with this line for a moment after the list is read again (talk/leaving.ts).
    void askApi(api).never(topic.id).then(() => { leaveSoon(topic); setSaid("이 노트는 다시 꺼내지 않습니다."); onChanged?.(); }, (reason) => setSaid(askMessage(reason, "지금은 기억하지 못했습니다."))).finally(() => setBusy(false));
  };
  return (
    <div className="revive-note" data-revive-note={note.path}>
      <p className="revive-note-head">내 옛 노트 「{note.name}」 · {note.date}에 씀 — 그때 쓴 그대로 옮긴 줄</p>
      {note.lines.length ? <blockquote className="revive-note-lines">{note.lines.map((line, index) => <p key={index}>{line}</p>)}</blockquote> : null}
      {said ? <p className="ask-muted" role="status">{said}</p> : !phone ? (
        <button type="button" className="text-button small" data-revive-never="" disabled={busy} title="이 노트는 앞으로 이야깃거리로 꺼내지 않습니다. 노트는 그대로입니다." onClick={never}>이 노트는 꺼내지 않기</button>
      ) : null}
    </div>
  );
}

export function ReviveLook({ api, expertId, phone = false }: { api: Api; expertId: string; phone?: boolean }) {
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (phone) return null;
  const look = () => {
    setBusy(true); setLine(null);
    void askApi(api).reviveLook(expertId).then((answer) => setLine(answer.line), (reason) => setLine(askMessage(reason, "옛 노트를 찾지 못했습니다."))).finally(() => setBusy(false));
  };
  return (
    <span className="revive-look">
      <button type="button" className="text-button small" data-revive-look="" disabled={busy} title="볼트를 읽기만 하며, 지금 하는 일과 닿는 옛 노트 하나를 이야깃거리로 꺼냅니다. 볼트에는 아무것도 쓰지 않습니다." onClick={look}>{busy ? "찾는 중…" : "옛 노트 하나 꺼내 보기"}</button>
      {line ? <span className="ask-muted" role="status" data-revive-line=""> {line}</span> : null}
    </span>
  );
}
