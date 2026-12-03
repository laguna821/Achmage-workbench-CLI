import { useEffect, useMemo, useRef, useState } from "react";
import type { Session, Work } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { ROW_STATES } from "../row-state.ts";
import { Icon } from "../components/Icon.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { OfferCard } from "./OfferCard.tsx";
import { expertsVersion, forgetExpertReads, useExperts } from "./use-experts.ts";
import { cardsVersion, useCards } from "../cards/use-cards.ts";
import "./experts.css";

// 지금 (home), in the cards list's `before` slot: the 제안 cards of proposals an expert's case became, while their plan is
// not yet a card of its own. 0.5.8: the cases and the memory candidates are cards of the ONE list (cards/NowCards.tsx:
// 「전문가가 찾은 사안」, 「기억 후보」 with 모두 반영 / 모두 버림) — the 0.5.7 case cards and memory lines here are gone, and a
// proposal whose plan is a 「작전지도 승인」 card is shown once, as that card. Folded once seen, like the cards.

const SEEN_KEY = "workbench.now.experts.seen";
const readSeen = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[]); } catch { return new Set(); } };
const writeSeen = (keys: string[]) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(keys.slice(-200))); } catch { /* this view only */ } };

export function NowExperts({ api, state, onOpenSession }: { api: Api; state: State; onOpenExpert?: (work: Work) => void; onOpenProject?: (work: Work) => void;
  /** (D2) 계획 보기 on a 제안 card: the creator's conversation with its plan beside it. */
  onOpenSession?: (session: Session) => void }) {
  const { data, reload } = useExperts(api, expertsVersion(state.pkm));
  const { data: cards } = useCards(api, cardsVersion(state.pkm));
  const asCards = useMemo(() => new Set((cards?.cards ?? []).filter((card) => card.kind === "plan_approval").map((card) => card.subject.proposalId)), [cards]);
  const offers = useMemo(() => (data?.offers ?? []).filter((proposal) => !asCards.has(proposal.id)), [data, asCards]);
  const keys = useMemo(() => offers.map((proposal) => `offer:${proposal.id}:${proposal.hash ?? ""}`), [offers]);
  const [unfolded, setUnfolded] = useState<boolean | null>(null);
  const seenAtOpen = useRef<Set<string> | null>(null);
  if (seenAtOpen.current === null) seenAtOpen.current = readSeen();
  const allSeen = keys.length > 0 && keys.every((key) => seenAtOpen.current!.has(key));
  const folded = unfolded === null ? allSeen : !unfolded;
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
  if (!data || !keys.length) return null;
  if (folded) {
    return (
      <div className="experts-now" data-now-experts="folded">
        <button type="button" className="team-now-band" aria-expanded={false} onClick={() => setUnfolded(true)}>
          <StateMark state={ROW_STATES.queued} size={15} />
          <span>전문가의 제안: {offers.length}</span>
          <span className="team-now-band-key">펼치기<Icon name="chevronDown" size={14} /></span>
        </button>
      </div>
    );
  }
  return (
    <div className="experts-now" ref={box} data-now-experts="open">
      {offers.map((proposal) => {
        const found = data.allCases.find((entry) => entry.id === proposal.caseId);
        const finder = found ? Object.values(state.works).find((work) => work.expertHome?.expertId === found.discoveries[0]?.expertId)?.title ?? null : null;
        return <OfferCard key={proposal.id} api={api} state={state} summary={proposal} finder={finder} onOpenSession={(session) => onOpenSession?.(session)} onChanged={() => { forgetExpertReads(); reload(); }} />;
      })}
      <div className="experts-now-foot"><span /><button type="button" className="text-button small team-fold" onClick={() => setUnfolded(false)}>접기</button></div>
    </div>
  );
}
