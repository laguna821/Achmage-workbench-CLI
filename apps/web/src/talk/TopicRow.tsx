import { useState } from "react";
import type { Talk, TalkTopic } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { Icon } from "../components/Icon.tsx";
import { RevivedNote } from "../ask/Revive.tsx";
import { talkApi, messageOf } from "./talk-api.ts";
import { LATER_SAID, evidenceWords, invitationLine, lapseLine } from "./talk-words.ts";

// One invitation as a quiet row: who brought what, the two or three sentences, the evidence by name, 「이야기하기」 /
// 「다음에」 and the line that it goes away by itself. No badge, no count, no state glyph of "waiting" — it is not a task.

export function TopicRow({ api, topic, name, phone = false, canTalk = false, onTaken, onChanged }: {
  api: Api; topic: TalkTopic; name: string; phone?: boolean;
  /** 0.6.4 E3: a paired phone allowed to talk here (every project, level 전부) shows 「이야기하기」 / 「다음에」 too. */
  canTalk?: boolean;
  /** The talk opened (or was already open): the screen opens its conversation. */
  onTaken: (talk: Talk) => void;
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState<"take" | "later" | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const calls = talkApi(api);
  const take = () => {
    setBusy("take"); setLine(null);
    void calls.take(topic.id).then((answer) => { onTaken(answer.talk); onChanged?.(); }, (reason) => { setLine(messageOf(reason, "지금은 열 수 없습니다.")); onChanged?.(); }).finally(() => setBusy(null));
  };
  const later = () => {
    setBusy("later"); setLine(null);
    void calls.setAside(topic.id).then(() => { setSaid(LATER_SAID); onChanged?.(); }, (reason) => { setLine(messageOf(reason, "지금은 접을 수 없습니다.")); onChanged?.(); }).finally(() => setBusy(null));
  };
  if (said) return <li className="talk-topic talk-topic-said" data-topic={topic.id} role="status">{said}</li>;
  const evidence = evidenceWords(topic);
  return (
    <li className="talk-topic" data-topic={topic.id} data-topic-kind={topic.kind}>
      <span className="talk-topic-mark" aria-hidden><Icon name="chat" size={15} /></span>
      <div className="talk-topic-main">
        <p className="talk-topic-line" data-invitation-line="">{invitationLine(name, topic)}</p>
        {topic.body ? <p className="talk-topic-body">{topic.body}</p> : null}
        {topic.note ? <RevivedNote api={api} topic={topic} phone={phone} onChanged={onChanged} /> : null}
        {evidence.length ? <p className="talk-topic-evidence">근거: {evidence.map((entry) => `「${entry}」`).join(", ")}</p> : null}
        <p className="talk-topic-foot" data-lapse-line="">{lapseLine(topic)}</p>
        {line ? <p className="team-line" role="alert">{line}</p> : null}
      </div>
      {phone && !canTalk ? null : (
        <span className="talk-topic-keys">
          <button type="button" className="button small" data-topic-key="take" disabled={Boolean(busy)} onClick={take} title="이 전문가와 이 이야기를 시작합니다">{busy === "take" ? "여는 중…" : "이야기하기"}</button>
          <button type="button" className="text-button small" data-topic-key="later" disabled={Boolean(busy)} onClick={later} title="이 이야깃거리를 접습니다. 다시 오지 않습니다">다음에</button>
        </span>
      )}
    </li>
  );
}
