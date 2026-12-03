import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CardSubject, PersonCard, Session, Work } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { ROW_STATES } from "../row-state.ts";
import { Icon } from "../components/Icon.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { CardView, DecidedLine, PassageRow } from "./PersonCard.tsx";
import { PlanSend } from "./PlanSend.tsx";
import { OutwardSend } from "./OutwardSend.tsx";
import { botsVersion } from "../team/use-team.ts";
import { cardsVersion, useCards, useOpenWhenKnown, useSettled } from "./use-cards.ts";
import "../team/team.css";
import "./cards.css";
import { PhoneOutwardSend } from "../phone/PhoneOutwardSend.tsx";
import { linkedCard, useCardLinkTarget } from "../phone/card-link.ts";

// 지금 (home): what waits for the person, from the ONE list (GET /api/bots/cards) — for project teams AND experts.
// The cards first (each tells its four lines and its whole basis; decided here, in the member's conversation or in the
// messenger, it settles everywhere), then the passages as quiet rows that go on by themselves (사용 한도로 기다림,
// 회신 기다림 with 「회신 옴」, 이미 답한 질문에 기록으로 답함 with 「다시 답하기」, 멈춤 with 「이어 가기」). It replaces the
// 0.5.7 rows of the team's waiting list and the experts' cases / memory lines. Once the person has seen them they fold
// into ONE band (what had been seen is read once, when 지금 opens: `seenAtOpen`); something new unfolds them.

const SEEN_KEY = "workbench.now.cards.seen";
const readSeen = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[]); } catch { return new Set(); } };
const writeSeen = (keys: string[]) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(keys.slice(-300))); } catch { /* this view only */ } };

/** The conversation a card is about (the member's), the creator's for a plan, by the names in the subject. */
export function sessionFor(state: State, subject: CardSubject): Session | null {
  const sessions = Object.values(state.sessions).filter((session) => !session.archivedAt);
  if (subject.proposalId) return sessions.find((session) => session.creator?.proposalId === subject.proposalId) ?? null;
  if (subject.member) return sessions.find((session) => session.workId === subject.workId && session.teamMember && session.purpose === subject.member) ?? null;
  return null;
}
const expertWork = (state: State, subject: CardSubject) => (subject.expertId ? Object.values(state.works).find((work) => work.expertHome?.expertId === subject.expertId) ?? null : null);

export function NowCards({ api, state, onOpenSession, onOpenWork, before }: { api: Api; state: State; onOpenSession: (session: Session) => void; onOpenWork?: (work: Work) => void; before?: ReactNode }) {
  const { data, reload } = useCards(api, cardsVersion(state.pkm));
  const cards = useMemo(() => data?.cards ?? [], [data]);
  const passages = useMemo(() => data?.passages ?? [], [data]);
  const settled = useSettled(data, cards);
  const openCreator = useOpenWhenKnown(state, onOpenSession);
  const keys = useMemo(() => [...cards.map((card) => `${card.id}@${card.revision}`), ...passages.map((passage) => `${passage.id}@${passage.revision}`)], [cards, passages]);
  const [unfolded, setUnfolded] = useState<boolean | null>(null);
  // What had been seen BEFORE this 지금 was opened, read once (reading it at every render folded the cards away under the
  // person's eyes as soon as they had been shown).
  const seenAtOpen = useRef<Set<string> | null>(null);
  if (seenAtOpen.current === null) seenAtOpen.current = readSeen();
  const allSeen = keys.length > 0 && keys.every((key) => seenAtOpen.current!.has(key));
  // 0.5.8 54c: opened from a messenger card's 「화면에서 열기」 — that card is shown (unfolded) and scrolled to.
  const linked = linkedCard();
  const folded = unfolded === null ? allSeen && !(linked && cards.some((card) => card.id === linked)) : !unfolded;
  useCardLinkTarget(folded ? [] : cards.map((card) => card.id));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = box.current;
    if (folded || !keys.length || !element) return;
    const mark = () => writeSeen([...new Set([...readSeen(), ...keys])]);
    if (typeof IntersectionObserver === "undefined") { mark(); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { mark(); observer.disconnect(); } });
    observer.observe(element);
    return () => observer.disconnect();
  }, [folded, keys]);
  if (!data || (!cards.length && !passages.length && !settled.length)) return before ? <div className="team-now">{before}</div> : null;
  if (folded && cards.length + passages.length) {
    const parts = [cards.length ? `정할 것 ${cards.length}` : null, passages.length ? `저절로 가는 것 ${passages.length}` : null].filter(Boolean);
    return (
      <div className="team-now">
        {before}
        <button type="button" className="team-now-band" aria-expanded={false} data-now-cards="folded" onClick={() => setUnfolded(true)}>
          <StateMark state={cards.length ? ROW_STATES.attention : ROW_STATES.queued} size={15} />
          <span>기다리는 것: {parts.join(", ")}</span>
          <span className="team-now-band-key">펼치기<Icon name="chevronDown" size={14} /></span>
        </button>
      </div>
    );
  }
  const aside = (card: PersonCard) => {
    const { subject } = card;
    const session = sessionFor(state, subject);
    const expert = expertWork(state, subject);
    const open = session ? <button type="button" className="text-button small" onClick={() => onOpenSession(session)}>{subject.proposalId ? "작전지도 열기" : "대화 열기"}</button>
      : expert && onOpenWork ? <button type="button" className="text-button small" onClick={() => onOpenWork(expert)}>전문가 보기</button> : null;
    // 51g: a plan card may also be sent to the messenger (a quiet action, not a choice of the card).
    // 53b: a draft handed over to the person — the keys of their own channel (mail app, copy, the files).
    // 54c: on a paired phone, what the phone itself can do (its mail app, its share sheet when it can share files).
    if (card.kind === "hold" && !api.isRemote && subject.workId && state.works[subject.workId] && onOpenWork) {
      const project = state.works[subject.workId]!;
      return <>{open}<button type="button" className="text-button small" onClick={() => onOpenWork(project)}>팀 권한·해산</button></>;
    }
    if (card.kind === "outward") return <>{open}{api.isRemote ? <PhoneOutwardSend api={api} state={state} card={card} /> : <OutwardSend card={card} />}</>;
    if (card.kind !== "plan_approval" || api.isRemote) return open;
    return <>{open}<PlanSend api={api} card={card} version={botsVersion(state.pkm)} /></>;
  };
  return (
    <div className="team-now" ref={box}>
      {before}
      <section className="cards-now" aria-label="기다리는 것" data-now-cards="open">
        <h2 className="cards-now-head">
          <span>정할 것 <span className="nav-count">{cards.length}</span></span>
          <button type="button" className="text-button small team-fold" onClick={() => setUnfolded(false)}>접기</button>
        </h2>
        <div className="cards-now-list">
          {settled.map(({ card, decision }) => <DecidedLine key={`settled:${card.id}`} card={card} decision={decision} />)}
          {cards.map((card, index) => <CardView key={`${card.id}@${card.revision}`} api={api} card={card} first={index === 0} onReload={reload} aside={aside(card)} onCreator={openCreator} />)}
          {!cards.length ? <p className="team-muted">정할 것이 없습니다.</p> : null}
        </div>
        {passages.length ? (
          <>
            <h2 className="cards-now-head"><span>저절로 가는 것 <span className="nav-count">{passages.length}</span></span></h2>
            <ul className="passage-rows" aria-label="저절로 가는 것">
              {passages.map((passage) => {
                const session = sessionFor(state, passage.subject);
                return <PassageRow key={`${passage.id}@${passage.revision}`} api={api} passage={passage} onReload={reload} onOpen={session ? () => onOpenSession(session) : undefined} />;
              })}
            </ul>
          </>
        ) : null}
      </section>
    </div>
  );
}
