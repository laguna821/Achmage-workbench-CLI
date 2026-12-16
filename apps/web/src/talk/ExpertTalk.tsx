import { useState } from "react";
import { TALK_FREQUENCIES, TALK_FREQUENCY_LABEL, TALK_TOPIC_LABEL, type Expert, type ExpertTalkView, type SaidFirstToday, type Session, type Talk, type TalkFrequency } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { Icon } from "../components/Icon.tsx";
import { when } from "../team/team-words.ts";
import { talkApi, messageOf } from "./talk-api.ts";
import { TopicRow } from "./TopicRow.tsx";
import { SaidFirstSmall } from "./SaidFirst.tsx";
import { fileName, liveTopic } from "./talk-words.ts";
import { useOpenArtifactWhenKnown, useOpenWhenKnown } from "./open-known.ts";
import { useLeaving } from "./leaving.ts";
import { talkVersion, useTalkRead } from "./use-talk.ts";
import { usePhoneCommand } from "../phone/phone-command.ts";
import "./talk.css";

// The expert's page, section 이야깃거리 (0.5.8 52b, plan D1 · D2 · D4, rules 11 · 14): the topics it brought that are still
// here, 「커피챗 시작」 and 「지금 이야깃거리 하나」, how often it speaks first (one control, saved at once), the talks we had
// with their titles, and the notes kept from them as links. Nothing counted, nothing marked unread.

const FREQUENCY_HINT: Record<TalkFrequency, string> = {
  on_call: "내가 부를 때만 이야기합니다. 전문가가 먼저 꺼내지 않습니다.",
  weekly: "일주일에 한 번쯤 전문가가 이야깃거리를 하나 꺼냅니다.",
  thrice_weekly: "일주일에 세 번쯤 전문가가 이야깃거리를 하나 꺼냅니다.",
  daily_short: "하루에 한 번, 짧은 이야깃거리를 하나 꺼냅니다.",
};

export function ExpertTalk({ api, state, expert, phone, deviceTalks = false, onOpenSession, onOpenNote, onOpenDocument, now }: {
  api: Api; state: State; expert: Expert; phone: boolean;
  /** 0.6.4 E3: this paired device holds every project (the gateway's `deviceEdits`): it may talk here at the level 전부. */
  deviceTalks?: boolean;
  onOpenSession: (session: Session) => void;
  /** A kept note (an absolute path): registered as a document of the expert's place; its id. */
  onOpenNote: (path: string) => Promise<string>;
  onOpenDocument: (artifactId: string) => void;
  now?: () => number;
}) {
  const version = talkVersion(state.pkm);
  // 0.6.4 E3: a paired phone starts, takes, keeps and projects a coffee chat when it holds every project and its level is
  // 전부 (the gateway decides it again: devices/scope.ts); the frequency and 「지금 이야깃거리 하나」 stay the PC's.
  const command = usePhoneCommand(api);
  const talkHere = !api.isRemote || (deviceTalks && command.may("decide"));
  const { data, status, reload } = useTalkRead<ExpertTalkView>(api, talkHere ? `talk:expert:${expert.id}` : null, version, (client) => talkApi(client).view(expert.id));
  const { data: today } = useTalkRead<SaidFirstToday>(api, api.isRemote ? null : "talk:attention", version, (client) => talkApi(client).attention());
  const open = useOpenWhenKnown(state, onOpenSession);
  const openDocument = useOpenArtifactWhenKnown(state, onOpenDocument);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [frequency, setFrequency] = useState<TalkFrequency | null>(null);
  // 0.6.4 E5: a topic answered on its row stays a moment with its line (talk/leaving.ts).
  const shownTopics = useLeaving(data?.topics ?? []);
  if (status === "off" || !talkHere) return null;
  const calls = talkApi(api);
  const at = (now ?? Date.now)();
  const topics = shownTopics.filter((topic) => liveTopic(topic, at));
  const talks = [...(data?.talks ?? [])].sort((a, b) => b.createdAt - a.createdAt);
  const current = frequency ?? data?.settings.frequency ?? "on_call";
  const retired = expert.state === "retired";
  const act = (key: string, action: () => Promise<unknown>, done?: string) => {
    setBusy(key); setLine(null); setSaid(null);
    void action().then(() => { if (done) setSaid(done); reload(); }, (reason) => setLine(messageOf(reason, "지금은 할 수 없습니다."))).finally(() => setBusy(null));
  };
  const saveFrequency = (next: TalkFrequency) => {
    setFrequency(next);
    act("frequency", () => calls.setFrequency(expert.id, next).catch((reason: unknown) => { setFrequency(null); throw reason; }), `저장했습니다 — ${TALK_FREQUENCY_LABEL[next]}.`);
  };
  const kept = talks.flatMap((talk) => talk.kept.map((path) => ({ path, talk })));
  return (
    <section className="expert-section talk-expert" aria-label="이야깃거리" data-expert-talk="">
      <SectionLabel action={!retired ? (
        <span className="talk-expert-keys">
          <button type="button" className="text-button small" data-talk-key="coffee" disabled={Boolean(busy)} title="이 전문가와 지금 이야기를 시작합니다(읽기만 하는 대화)"
            onClick={() => act("coffee", () => calls.coffee(expert.id).then((talk) => open(talk.sessionId)))}><Icon name="chat" size={13} /> {busy === "coffee" ? "여는 중…" : "커피챗 시작"}</button>
          {!phone ? <button type="button" className="text-button small" data-talk-key="now" disabled={Boolean(busy)} title="전문가가 지금 이야깃거리를 하나 찾아봅니다. 하루 개수와 상관없이 한 번 갑니다"
            onClick={() => act("now", () => calls.topicNow(expert.id), "전문가가 이야깃거리를 찾고 있습니다. 찾으면 여기와 「지금」에 조용히 나옵니다.")}>{busy === "now" ? "부탁하는 중…" : "지금 이야깃거리 하나"}</button> : null}
        </span>
      ) : null}>이야깃거리</SectionLabel>
      {line ? <p className="team-line" role="alert">{line}</p> : null}
      {said ? <p className="talk-said" role="status">{said}</p> : null}
      {topics.length ? (
        <ul className="talk-topics" aria-label="지금 있는 이야깃거리">
          {topics.map((topic) => <TopicRow key={topic.id} api={api} topic={topic} name={expert.name} phone={phone} canTalk={talkHere} onTaken={(talk) => open(talk.sessionId)} onChanged={reload} />)}
        </ul>
      ) : <p className="team-muted expert-empty">{data ? "지금 가져온 이야깃거리는 없습니다. 답하지 않은 이야깃거리는 사흘 뒤 저절로 사라집니다." : "읽는 중입니다."}</p>}

      <div className="talk-frequency" data-talk-frequency={current}>
        <p className="talk-sub">얼마나 자주 먼저 말을 거는지</p>
        <div className="talk-frequency-choices" role="radiogroup" aria-label="얼마나 자주 먼저 말을 거는지">
          {TALK_FREQUENCIES.map((entry) => (
            <button key={entry} type="button" role="radio" aria-checked={current === entry} className={`talk-choice${current === entry ? " current" : ""}`} data-frequency={entry}
              disabled={phone || retired || busy === "frequency"} onClick={() => { if (entry !== current) saveFrequency(entry); }}>{TALK_FREQUENCY_LABEL[entry]}</button>
          ))}
        </div>
        <p className="talk-hint">{FREQUENCY_HINT[current]}</p>
        <SaidFirstSmall today={today} />
      </div>

      <div className="talk-past">
        <p className="talk-sub">지난 이야기</p>
        {talks.length ? (
          <ul className="expert-rows talk-past-rows" aria-label="지난 이야기">
            {talks.map((talk) => <PastTalk key={talk.id} talk={talk} state={state} topicKind={data?.topics.find((topic) => topic.id === talk.topicId)?.kind ?? null} onOpen={() => open(talk.sessionId)} />)}
          </ul>
        ) : <p className="team-muted expert-empty">아직 나눈 이야기가 없습니다.</p>}
        {kept.length ? (
          <>
            <p className="talk-sub">남긴 노트</p>
            <ul className="expert-rows talk-kept-rows" aria-label="남긴 노트">
              {kept.map(({ path, talk }) => (
                <li key={path}>
                  <button type="button" className="link" data-kept-note={path} onClick={() => { void onOpenNote(path).then(openDocument, (reason) => setLine(messageOf(reason, "노트를 열지 못했습니다."))); }}><Icon name="page" size={14} /> {fileName(path)}</button>
                  <span className="team-muted"> · 「{talk.subject}」에서</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </section>
  );
}

function PastTalk({ talk, state, topicKind, onOpen }: { talk: Talk; state: State; topicKind: keyof typeof TALK_TOPIC_LABEL | null; onOpen: () => void }) {
  const known = Boolean(state.sessions[talk.sessionId]);
  return (
    <li data-past-talk={talk.id}>
      <button type="button" className="link" disabled={!known} onClick={onOpen}><Icon name="chat" size={14} /> {talk.subject}</button>
      <span className="team-muted"> · {topicKind ? TALK_TOPIC_LABEL[topicKind] : "커피챗"} · {when(talk.createdAt)}{talk.openedVia === "messenger" ? " · 메신저에서" : ""}{talk.proposalId ? " · 해 보자로 이어짐" : ""}</span>
    </li>
  );
}
