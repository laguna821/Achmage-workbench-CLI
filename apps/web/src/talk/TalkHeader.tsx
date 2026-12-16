import { useState } from "react";
import { TALK_TOPIC_LABEL, type Session, type Talk, type TalkEvidence, type TalkKeptNote, type TalkThread, type TalkTopic } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { Icon } from "../components/Icon.tsx";
import { codeOf, messageOf, talkApi } from "./talk-api.ts";
import { KEEP_HINT, PROJECT_HINT, TALK_READ_ONLY, fileName, keptLine, splitThread } from "./talk-words.ts";
import { useOpenArtifactWhenKnown, useOpenWhenKnown } from "./open-known.ts";
import { talkVersion, useTalkRead } from "./use-talk.ts";
import { usePhoneCommand } from "../phone/phone-command.ts";
import "./talk.css";

// The slim header of a talk (커피챗) — an ordinary conversation of the expert, with: the topic and its kind, the evidence by
// name (opening the document), 「줄거리」 (the person's file "우리가 어디까지 이야기했나": read, edit with the revision
// check, the AI's part visibly marked), 「내 말 남기기」 (one press → where the note was written and a link to open it; a
// new note every time, never overwritten), 「해 보자 — 프로젝트로」 (one press → the creator opens with this talk as
// material; a plan is shown first, nothing is made yet). And one plain line: this conversation only reads.

export function TalkHeader({ api, state, session, onOpenSession, onOpenPath, onOpenArtifact }: {
  api: Api; state: State; session: Session;
  /** A conversation the gateway made (the creator of 해 보자): opened once this window knows it. */
  onOpenSession: (session: Session) => void;
  /** A file by its absolute path (a kept note, an evidence path): registered as a document; its id. */
  onOpenPath: (path: string) => Promise<string>;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const talkId = session.expert?.talkId ?? null;
  const command = usePhoneCommand(api);
  const version = talkVersion(state.pkm);
  const { data: talk } = useTalkRead<Talk>(api, talkId ? `talk:${talkId}` : null, version, (client) => talkApi(client).talk(talkId!));
  const expertId = talk?.expertId ?? session.expert?.expertId ?? null;
  const { data: view } = useTalkRead(api, talk?.topicId && expertId ? `talk:expert:${expertId}` : null, version, (client) => talkApi(client).view(expertId!));
  const open = useOpenWhenKnown(state, onOpenSession);
  const openDocument = useOpenArtifactWhenKnown(state, onOpenArtifact);
  const openPath = (path: string, what: string) => { void onOpenPath(path).then(openDocument, (reason) => setLine(messageOf(reason, `${what}를 열지 못했습니다.`))); };
  const [threadOpen, setThreadOpen] = useState(false);
  const [busy, setBusy] = useState<"keep" | "project" | null>(null);
  const [kept, setKept] = useState<TalkKeptNote | null>(null);
  const [picking, setPicking] = useState<{ talkId: string; ids: string[] } | null>(null);
  const selecting = picking?.talkId === talkId && picking !== null;
  const { data: utterances, status: mineStatus } = useTalkRead(api, selecting ? `mine:${talkId}` : null, version, (client) => talkApi(client).mine(talkId!));
  const [started, setStarted] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  if (!talkId) return null;
  const topic: TalkTopic | null = talk?.topicId ? view?.topics.find((entry) => entry.id === talk.topicId) ?? null : null;
  // 0.6.4 E3: a paired phone at the level 전부 keeps the talk and presses 해 보자 too (the gateway admits it only for a device
  // holding every project); picking lines and editing the 줄거리 stay the PC's.
  const remote = api.isRemote;
  const phone = remote && !command.may("decide");
  const calls = talkApi(api);
  const keep = (ids?: string[]) => {
    setBusy("keep"); setLine(null);
    void calls.keep(talkId, ids).then((note) => { setKept(note); setPicking(null); }, (reason) => setLine(messageOf(reason, "노트를 남기지 못했습니다."))).finally(() => setBusy(null));
  };
  const project = () => {
    setBusy("project"); setLine(null);
    void calls.project(talkId).then((answer) => {
      setStarted(answer.again ? "이 이야기로 이미 크리에이터와 계획을 쓰고 있습니다. 그 대화를 엽니다." : "크리에이터가 이 이야기를 읽고 있습니다. 계획이 나오면 보고 정하시면 됩니다 — 아직 아무것도 만들지 않았습니다.");
      if (answer.problem) setLine(answer.problem);
      if (answer.sessionId) open(answer.sessionId);
    }, (reason) => setLine(messageOf(reason, "크리에이터를 열지 못했습니다."))).finally(() => setBusy(null));
  };
  const openEvidence = (entry: TalkEvidence) => {
    const ref = entry.ref ?? "";
    if (ref && state.artifacts[ref]) { onOpenArtifact(ref); return; }
    const byName = Object.values(state.artifacts).find((artifact) => artifact.name === entry.name || artifact.name.replace(/\.[^.]+$/, "") === entry.name || (ref && artifact.path === ref));
    if (byName) { onOpenArtifact(byName.id); return; }
    if (ref.startsWith("/")) openPath(ref, "문서");
  };
  const openable = (entry: TalkEvidence) => Boolean((entry.ref && (state.artifacts[entry.ref] || entry.ref.startsWith("/"))) || Object.values(state.artifacts).some((artifact) => artifact.name === entry.name || artifact.name.replace(/\.[^.]+$/, "") === entry.name));
  const kind = topic ? TALK_TOPIC_LABEL[topic.kind] : "커피챗";
  const subject = talk?.subject ?? session.purpose.replace(/^커피챗 · /, "");
  return (
    <div className="talk-head" data-talk-head={talkId}>
      <p className="talk-head-subject"><span className="talk-kind" data-talk-kind="">{kind}</span> <span className="talk-head-title">{subject}</span></p>
      {topic?.evidence.length ? (
        <p className="talk-head-evidence">근거: {topic.evidence.map((entry, index) => (
          <span key={index}>{index ? ", " : null}{openable(entry) ? <button type="button" className="link small" data-evidence={entry.name} onClick={() => openEvidence(entry)}>「{entry.name}」</button> : `「${entry.name}」`}</span>
        ))}</p>
      ) : null}
      <div className="talk-head-keys">
        <button type="button" className="button small" data-talk-key="thread" aria-expanded={threadOpen} onClick={() => setThreadOpen(!threadOpen)}><Icon name="book" size={13} /> 줄거리</button>
        {!phone ? <button type="button" className="button small" data-talk-key="keep" disabled={Boolean(busy)} title={KEEP_HINT} onClick={() => keep()}><Icon name="quote" size={13} /> {busy === "keep" ? "남기는 중…" : "내 말 남기기"}</button> : null}
        {!remote ? <button type="button" className="text-button small" aria-expanded={selecting} onClick={() => setPicking(selecting ? null : { talkId, ids: [] })}>남길 말 고르기</button> : null}
        {!phone ? <button type="button" className="button small" data-talk-key="project" disabled={Boolean(busy)} title={PROJECT_HINT} onClick={project}><Icon name="project" size={13} /> {busy === "project" ? "여는 중…" : "해 보자 — 프로젝트로"}</button> : null}
      </div>
      {selecting && <fieldset className="talk-pick">
        <legend>노트에 남길 내 발언</legend>
        {utterances?.map((item) => <label key={item.id}><input type="checkbox" checked={picking.ids.includes(item.id)} onChange={(event) => setPicking({ talkId, ids: event.target.checked ? [...picking.ids, item.id] : picking.ids.filter((id) => id !== item.id) })} /> {item.text}</label>)}
        {mineStatus === "ready" && !utterances?.length && <p className="team-muted">아직 이 대화에 내가 쓴 발언이 없습니다.</p>}
        {mineStatus === "error" && <p role="alert">발언을 불러오지 못했습니다. 선택 창을 다시 열어 주세요.</p>}
        <button type="button" className="button small" disabled={Boolean(busy) || !picking.ids.length} onClick={() => keep(picking.ids)}>고른 말 남기기</button>
      </fieldset>}
      {!phone ? <p className="talk-head-hint" data-talk-hint="">내 말 남기기 — 내가 친 문장만 새 노트로 씁니다 · 해 보자 — 계획을 먼저 보여 드립니다. 아직 아무것도 만들지 않습니다.</p> : null}
      <p className="talk-head-readonly" data-talk-readonly=""><Icon name="eye" size={13} /> {TALK_READ_ONLY}</p>
      {kept ? (
        <p className="talk-head-kept" role="status" data-kept-path={kept.path}>
          {keptLine(kept)} <button type="button" className="link small" data-kept-open="" onClick={() => openPath(kept.path, "노트")}>열기</button>
          <span className="team-muted"> · 내 말 {kept.mine}개{kept.summary ? " · AI의 정리는 따로 표시함" : ""}</span>
        </p>
      ) : talk?.kept.length ? (
        <p className="talk-head-kept talk-head-kept-old">전에 남긴 노트: {talk.kept.map((path, index) => <span key={path}>{index ? ", " : null}<button type="button" className="link small" onClick={() => openPath(path, "노트")}>{fileName(path)}</button></span>)}</p>
      ) : null}
      {started ? <p className="talk-head-started" role="status" data-talk-started="">{started}</p> : null}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
      {threadOpen ? <ThreadPanel api={api} talkId={talkId} version={version} phone={remote} onClose={() => setThreadOpen(false)} /> : null}
    </div>
  );
}

/** 줄거리: the person's file. Read (the AI's part marked), edit, save with the revision the screen read. */
export function ThreadPanel({ api, talkId, version, phone, onClose }: { api: Api; talkId: string; version: string; phone: boolean; onClose: () => void }) {
  const { data, reload } = useTalkRead<TalkThread>(api, `talk:thread:${talkId}`, version, (client) => talkApi(client).thread(talkId));
  const [editing, setEditing] = useState<{ text: string; base: number } | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = () => {
    if (!editing) return;
    setBusy(true); setLine(null);
    void talkApi(api).writeThread(talkId, editing.text, editing.base).then(
      () => { setEditing(null); setConflict(null); setLine("저장했습니다."); reload(); },
      (reason) => {
        if (codeOf(reason) === "thread_changed") {
          // Somebody (the AI's line, another window) changed it meanwhile: the person's words stay in the box, the new
          // version is shown beside them, and saving again writes over THAT version knowingly.
          setConflict(messageOf(reason, "줄거리가 그사이 바뀌었습니다."));
          void talkApi(api).thread(talkId).then((latest) => { setEditing((current) => (current ? { text: current.text, base: latest.revision } : current)); reload(); }, () => undefined);
        } else setLine(messageOf(reason, "저장하지 못했습니다."));
      },
    ).finally(() => setBusy(false));
  };
  const parts = data ? splitThread(data.text) : null;
  return (
    <div className="talk-thread" data-talk-thread="" data-thread-revision={data?.revision ?? ""}>
      <div className="talk-thread-head">
        <strong>줄거리</strong>
        <span className="talk-thread-hint">우리가 어디까지 이야기했나 · 내 파일</span>
        <span className="talk-thread-keys">
          {!phone && data && !editing ? <button type="button" className="text-button small" data-thread-key="edit" onClick={() => { setEditing({ text: data.text, base: data.revision }); setLine(null); }}>고치기</button> : null}
          <button type="button" className="text-button small" onClick={onClose}>닫기</button>
        </span>
      </div>
      {conflict ? (
        <div className="talk-thread-conflict" role="alert" data-thread-conflict="">
          <p>{conflict} 아래에 지금 판을 보여 드립니다. 내가 쓰던 글은 그대로 두었습니다 — 저장하면 지금 판 위에 씁니다.</p>
          {parts ? <ThreadText mine={parts.mine} ai={parts.ai} /> : null}
        </div>
      ) : null}
      {editing ? (
        <>
          <textarea className="pn-input talk-thread-input" aria-label="줄거리 고치기" value={editing.text} rows={Math.min(18, Math.max(8, editing.text.split("\n").length + 1))}
            onChange={(event) => setEditing({ ...editing, text: event.target.value })} />
          <p className="talk-thread-hint">「## AI가 적은 줄」 아래는 전문가가 붙인 줄입니다. 맞지 않으면 고치거나 지우세요.</p>
          <div className="talk-thread-foot">
            <button type="button" className="button small primary" data-thread-key="save" disabled={busy} onClick={save}>{busy ? "저장하는 중…" : "저장"}</button>
            <button type="button" className="text-button small" disabled={busy} onClick={() => { setEditing(null); setConflict(null); }}>그만두기</button>
          </div>
        </>
      ) : parts ? <ThreadText mine={parts.mine} ai={parts.ai} /> : <p className="team-muted">읽는 중입니다.</p>}
      {line ? <p className="talk-said" role="status">{line}</p> : null}
    </div>
  );
}

function ThreadText({ mine, ai }: { mine: string; ai: string | null }) {
  const lines = (text: string) => text.split("\n").filter((entry, index, all) => entry.trim() || (index > 0 && all[index - 1]!.trim()));
  return (
    <div className="talk-thread-text">
      <div className="talk-thread-mine" data-thread-part="mine">{lines(mine).map((entry, index) => <p key={index} className={/^#/.test(entry) ? "talk-thread-heading" : undefined}>{entry.replace(/^#+\s*/, "") || " "}</p>)}</div>
      {ai !== null ? (
        <div className="talk-thread-ai" data-thread-part="ai" aria-label="AI가 적은 줄">
          <p className="talk-thread-ai-label"><Icon name="bulb" size={13} /> AI가 적은 줄 — 전문가가 제안한 것을 Workbench가 붙였습니다. 내가 확인했다는 뜻이 아닙니다.</p>
          {ai ? lines(ai).map((entry, index) => <p key={index}>{entry}</p>) : <p className="team-muted">아직 없습니다.</p>}
        </div>
      ) : null}
    </div>
  );
}
