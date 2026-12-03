import { useEffect, useState, type ReactNode } from "react";
import {
  ASK_ABOUT_LABEL, ASK_KEY_LABEL, ASK_NOT_FOUND, ASK_SENTENCE_LABEL,
  type Ask, type AskAbout, type AskAnswer, type AskCited, type AskKeptNote, type AskSegment, type AskView, type Session,
} from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { Icon } from "../components/Icon.tsx";
import { useOpenArtifactWhenKnown, useOpenWhenKnown } from "../talk/open-known.ts";
import { askApi, askMessage, noAskRoute } from "./ask-api.ts";
import "./ask.css";

// 이 일에 대해 묻기 (0.5.8 unit 54b, plan A3 · A4). Two pieces:
//   · AskBlock — on a run card, a case and an expert's page: ONE quiet key 「이 일에 대해 묻기」 (it opens a read-only
//     conversation about this thing; nothing waits for it, nothing changes) and the earlier asks on the thing;
//   · AskHeader — the slim header of an ask conversation: what it is about, which engine answers and why, that it only
//     reads, 「내 말 남기기」, and the answers read by the gateway by rule: the conclusion first, then each sentence with
//     its kind visibly apart (기록에 있는 것 / 추론한 것 / 기록에 없는 것 — a label and a mark of its own, never colour
//     alone), the places it named as links (pressed: the record's own words there, and 「열기」 when it is a file), and a
//     place the record does not have marked 「기록에서 찾지 못한 근거」.

const pad = (value: number) => String(value).padStart(2, "0");
const stampOf = (at: number) => { const date = new Date(at); return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`; };
const versionOf = (pkm: Record<string, number>) => pkm.bots ?? 0;

export function AskBlock({ api, state, about, phone = false, onOpenSession }: {
  api: Api; state: State; about: AskAbout; phone?: boolean;
  onOpenSession: (session: Session) => void;
}) {
  const [asks, setAsks] = useState<Ask[] | null>(null);
  const [off, setOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const open = useOpenWhenKnown(state, onOpenSession);
  const key = about.kind === "run" ? about.runId : about.kind === "case" ? about.caseId : about.expertId;
  const version = versionOf(state.pkm);
  useEffect(() => {
    if (phone || typeof (api as Partial<Api>).request !== "function") return;
    let live = true;
    void askApi(api).list(about).then((list) => { if (live) setAsks(list); }, (error: unknown) => { if (live && noAskRoute(error)) setOff(true); });
    return () => { live = false; };
  }, [api, about.kind, key, version, phone]); // eslint-disable-line react-hooks/exhaustive-deps
  if (phone || off) return null;
  const ask = () => {
    setBusy(true); setLine(null);
    void askApi(api).open(about).then((made) => { setAsks((current) => [made, ...(current ?? [])]); open(made.sessionId); }, (reason) => setLine(askMessage(reason, "묻는 대화를 열지 못했습니다."))).finally(() => setBusy(false));
  };
  const earlier = asks ?? [];
  return (
    <div className="ask-block" data-ask-about={about.kind}>
      <button type="button" className="text-button small" data-ask-key="" disabled={busy}
        title={`이 ${ASK_ABOUT_LABEL[about.kind]}의 기록을 짚어 답하는 대화를 엽니다. 읽기만 하고, 아무것도 바꾸거나 기다리게 하지 않습니다.`} onClick={ask}>
        <Icon name="help" size={13} /> {busy ? "여는 중…" : ASK_KEY_LABEL}
      </button>
      {earlier.length ? (
        <details className="ask-earlier" data-ask-earlier="">
          <summary>전에 물은 대화</summary>
          <ul>
            {earlier.map((entry) => {
              const session = state.sessions[entry.sessionId];
              return (
                <li key={entry.id} data-ask={entry.id}>
                  {session ? <button type="button" className="link small" onClick={() => onOpenSession(session)}>{stampOf(entry.createdAt)} · 「{entry.title}」에 대해 물음</button> : <span>{stampOf(entry.createdAt)} · 「{entry.title}」에 대해 물음</span>}
                  {entry.openedVia === "messenger" ? <span className="ask-muted"> · 메신저에서</span> : null}
                  {entry.kept.length ? <span className="ask-muted"> · 남긴 노트 {entry.kept.length}</span> : null}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
    </div>
  );
}

/** A segment's text with its quotations: a found place → a link; a place not found → marked; any other quote → words. */
function quoted(text: string): { text: string; quote: boolean }[] {
  const out: { text: string; quote: boolean }[] = [];
  let depth = 0, start = 0, plain = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "「") { if (depth === 0) { if (index > plain) out.push({ text: text.slice(plain, index), quote: false }); start = index + 1; } depth += 1; }
    else if (text[index] === "」" && depth > 0) { depth -= 1; if (depth === 0) { out.push({ text: text.slice(start, index), quote: true }); plain = index + 1; } }
  }
  if (plain < text.length) out.push({ text: text.slice(plain), quote: false });
  return out;
}

function SegmentLine({ segment, conclusion = false, opened, onPlace }: { segment: AskSegment; conclusion?: boolean; opened: string | null; onPlace: (cited: AskCited) => void }) {
  const byLabel = new Map(segment.cited.map((entry) => [entry.label, entry]));
  const parts: ReactNode[] = quoted(segment.text).map((part, index) => {
    if (!part.quote) return <span key={index}>{part.text}</span>;
    const cited = byLabel.get(part.text);
    if (!cited) return <span key={index}>「{part.text}」</span>;
    if (!cited.found) return <span key={index} className="ask-not-found" data-not-found={part.text}>「{part.text}」<span className="ask-not-found-mark">{ASK_NOT_FOUND}</span></span>;
    return <button key={index} type="button" className="link small ask-place" data-place={part.text} aria-expanded={opened === part.text} onClick={() => onPlace(cited)}>「{part.text}」</button>;
  });
  return (
    <p className={conclusion ? "ask-segment ask-conclusion" : "ask-segment"} data-sentence={segment.kind}>
      {segment.kind !== "plain" ? <span className="ask-kind" data-kind={segment.kind}>{ASK_SENTENCE_LABEL[segment.kind]}</span> : null}
      <span className="ask-text">{parts}</span>
    </p>
  );
}

function AnswerBlock({ answer, onOpenPlace }: { answer: AskAnswer; onOpenPlace: (cited: AskCited) => void }) {
  const [opened, setOpened] = useState<AskCited | null>(null);
  const toggle = (cited: AskCited) => setOpened((current) => (current?.label === cited.label ? null : cited));
  const all = [...(answer.conclusion ? [answer.conclusion] : []), ...answer.segments];
  return (
    <article className="ask-answer" data-answer={answer.itemId}>
      {answer.question ? <p className="ask-question"><span className="ask-muted">내 물음</span> {answer.question}</p> : null}
      {all.map((segment, index) => <SegmentLine key={index} segment={segment} conclusion={index === 0} opened={opened?.label ?? null} onPlace={toggle} />)}
      {opened?.place ? (
        <div className="ask-preview" data-preview={opened.label} role="region" aria-label={`기록: ${opened.label}`}>
          <p className="ask-preview-head">기록 · 「{opened.place.label}」{opened.place.open && (opened.place.open.kind === "path" || opened.place.open.kind === "artifact") ? <> · <button type="button" className="link small" data-place-open="" onClick={() => onOpenPlace(opened)}>열기</button></> : null}</p>
          <pre className="ask-preview-text">{opened.place.preview || "(이곳의 글은 비어 있습니다)"}</pre>
        </div>
      ) : null}
      {answer.notFound.length ? <p className="ask-muted" data-not-found-line="">{ASK_NOT_FOUND}: {answer.notFound.map((label) => `「${label}」`).join(", ")} — 답이 이름을 댔지만 기록에 그런 곳이 없습니다.</p> : null}
    </article>
  );
}

export function AskHeader({ api, state, session, onOpenPath, onOpenArtifact }: {
  api: Api; state: State; session: Session;
  /** A file by its absolute path (a hand-over, a kept note): registered as a document of this conversation's place; its id. */
  onOpenPath: (path: string) => Promise<string>;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const askId = session.ask?.askId ?? null;
  const [view, setView] = useState<AskView | null>(null);
  const [kept, setKept] = useState<AskKeptNote | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const openDocument = useOpenArtifactWhenKnown(state, onOpenArtifact);
  const seq = state.transcripts[session.id]?.seq ?? 0;
  const version = versionOf(state.pkm);
  useEffect(() => {
    if (!askId) return;
    let live = true;
    void askApi(api).view(askId).then((next) => { if (live) setView(next); }, () => undefined);
    return () => { live = false; };
  }, [api, askId, seq, version, session.status]);
  if (!askId) return null;
  const openPath = (path: string) => { void onOpenPath(path).then(openDocument, (reason) => setLine(askMessage(reason, "열지 못했습니다."))); };
  const openPlace = (cited: AskCited) => {
    const open = cited.place?.open;
    if (open?.kind === "artifact") onOpenArtifact(open.artifactId);
    else if (open?.kind === "path") openPath(open.path);
  };
  const keep = () => {
    setBusy(true); setLine(null);
    void askApi(api).keep(askId).then(setKept, (reason) => setLine(askMessage(reason, "노트를 남기지 못했습니다."))).finally(() => setBusy(false));
  };
  const ask = view?.ask;
  const answers = view?.answers ?? [];
  const shown = all ? answers : answers.slice(-3);
  return (
    <div className="ask-head" data-ask-head={askId}>
      <p className="ask-head-subject">
        <span className="ask-chip">{ask ? ASK_ABOUT_LABEL[ask.about.kind] : "묻기"}</span> <span className="ask-head-title">「{ask?.title ?? session.purpose.replace(/^묻기 · /, "")}」에 대해 묻기</span>
        {view ? <span className="ask-muted" data-ask-engine=""> · 답하는 엔진: {view.engine}</span> : null}
      </p>
      <p className="ask-head-readonly" data-ask-readonly=""><Icon name="eye" size={13} /> {view?.readOnly ?? "이 대화는 기록을 읽기만 합니다."}</p>
      <div className="ask-head-keys">
        {!api.isRemote ? <button type="button" className="button small" data-ask-keep="" disabled={busy} title="내가 친 물음만 「내 말」에 그대로 들어가고, 답은 따로 AI의 것으로 적힙니다. 새 노트로 씁니다." onClick={keep}><Icon name="quote" size={13} /> {busy ? "남기는 중…" : "내 말 남기기"}</button> : null}
        <span className="ask-muted">물음은 아래 입력란에 적습니다. 답은 기록을 짚고, 기록에 없으면 없다고 합니다.</span>
      </div>
      {kept ? <p className="ask-kept" role="status" data-ask-kept={kept.path}>노트를 남겼습니다 — {kept.where === "vault" ? "볼트의 받은편지함" : kept.where === "expert" ? "전문가의 「이야기」 폴더" : "Workbench의 묻기 폴더"}: {kept.path.split(/[\\/]/).pop()} <button type="button" className="link small" onClick={() => openPath(kept.path)}>열기</button></p> : null}
      {answers.length ? (
        <section className="ask-answers" aria-label="기록을 짚은 답">
          <p className="ask-sub">기록을 짚은 답 <span className="ask-legend"><span className="ask-kind" data-kind="record">{ASK_SENTENCE_LABEL.record}</span><span className="ask-kind" data-kind="inferred">{ASK_SENTENCE_LABEL.inferred}</span><span className="ask-kind" data-kind="absent">{ASK_SENTENCE_LABEL.absent}</span></span></p>
          {!all && answers.length > shown.length ? <button type="button" className="link small" onClick={() => setAll(true)}>앞의 답 {answers.length - shown.length}개도 보기</button> : null}
          {shown.map((answer) => <AnswerBlock key={answer.itemId} answer={answer} onOpenPlace={openPlace} />)}
        </section>
      ) : null}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
    </div>
  );
}
