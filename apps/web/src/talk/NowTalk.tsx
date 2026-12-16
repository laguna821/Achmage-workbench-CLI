import type { Session } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { talkApi } from "./talk-api.ts";
import { TopicRow } from "./TopicRow.tsx";
import { expertName, liveTopic } from "./talk-words.ts";
import { useOpenWhenKnown } from "./open-known.ts";
import { useLeaving } from "./leaving.ts";
import { talkVersion, useTalkRead } from "./use-talk.ts";
import "./talk.css";

// 지금 (home), under the cards and the passages: an expert's invitation (이야깃거리) as a quiet row. Not a card, not part of
// 「정할 것 N」, no count anywhere, not folded into "기다리는 것" — answering is never owed. A topic that lapsed or was set
// aside is simply not here (the gateway lists invited topics only; one past its time is hidden at once, before the
// gateway's minute look closes it). Rule 14: how many come at all is the person's frequency per expert.

export function NowTalk({ api, state, onOpenSession, now }: { api: Api; state: State; onOpenSession: (session: Session) => void;
  /** Tests: the clock that decides "past its time" (default: the screen's clock). */
  now?: () => number }) {
  const { data, reload } = useTalkRead(api, api.isRemote ? null : "talk:invitations", talkVersion(state.pkm), (client) => talkApi(client).invitations());
  const open = useOpenWhenKnown(state, onOpenSession);
  const at = (now ?? Date.now)();
  const topics = useLeaving(data ?? []).filter((topic) => liveTopic(topic, at)).sort((a, b) => (b.invitedAt ?? b.createdAt) - (a.invitedAt ?? a.createdAt));
  if (!topics.length) return null;
  return (
    <section className="talk-now" aria-label="전문가가 가져온 이야깃거리" data-now-talk="">
      <ul className="talk-topics">
        {topics.map((topic) => <TopicRow key={topic.id} api={api} topic={topic} name={expertName(state, topic.expertId)} onTaken={(talk) => open(talk.sessionId)} onChanged={reload} />)}
      </ul>
    </section>
  );
}
