import { useEffect, useMemo, useRef, useState } from "react";
import type { Session, Work } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { ROW_STATES } from "../row-state.ts";
import { Icon } from "../components/Icon.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { Bento, BentoCell } from "../components/ui/Bento.tsx";
import { CaseItem, proposeRouteExists } from "./ExpertPage.tsx";
import { OfferCard } from "./OfferCard.tsx";
import { expertsVersion, forgetExpertReads, useExperts } from "./use-experts.ts";
import "./experts.css";

// 지금 (home), in the team cards' `before` slot: the cases that want the person — one card per case the gateway
// offered (its own cap: five new notices per expert per hour; the rest wait in the expert's page) — and memory
// candidates as ONE quiet line per expert ("「이름」 기억 후보 3개"), never a wall. Once seen on screen they fold into one
// band like the team cards; something new unfolds them.

const SEEN_KEY = "workbench.now.experts.seen";
const readSeen = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[]); } catch { return new Set(); } };
const writeSeen = (keys: string[]) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(keys.slice(-200))); } catch { /* this view only */ } };

export function NowExperts({ api, state, onOpenExpert, onOpenProject, onOpenSession }: { api: Api; state: State; onOpenExpert: (work: Work) => void; onOpenProject?: (work: Work) => void;
  /** (D2) 계획 보기 on a 제안 card: the creator's conversation with its plan beside it. */
  onOpenSession?: (session: Session) => void }) {
  const { data, reload } = useExperts(api, expertsVersion(state.pkm));
  const [propose, setPropose] = useState(false);
  useEffect(() => { let live = true; void proposeRouteExists(api).then((exists) => { if (live) setPropose(exists); }); return () => { live = false; }; }, [api]);
  const cases = useMemo(() => (data?.cases ?? []).filter((entry) => entry.state === "offered"), [data]);
  const lines = useMemo(() => (data?.rows ?? []).filter((row) => row.candidates > 0 && row.expert.state !== "retired"), [data]);
  const offers = useMemo(() => data?.offers ?? [], [data]);
  const keys = useMemo(() => [...offers.map((proposal) => `offer:${proposal.id}:${proposal.hash ?? ""}`), ...cases.map((entry) => `case:${entry.id}:${entry.notice?.at ?? entry.updatedAt}`), ...lines.map((row) => `memory:${row.expert.id}:${row.candidates}`)], [offers, cases, lines]);
  const [unfolded, setUnfolded] = useState<boolean | null>(null);
  // What had been seen BEFORE this 지금 was opened, read once (see NowTeam: reading it at every render folded the cards
  // away as soon as they had been shown).
  const seenAtOpen = useRef<Set<string> | null>(null);
  if (seenAtOpen.current === null) seenAtOpen.current = readSeen();
  const allSeen = keys.length > 0 && keys.every((key) => seenAtOpen.current!.has(key));
  const folded = unfolded === null ? allSeen : !unfolded;
  const cards = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = cards.current;
    if (folded || !keys.length || !element) return;
    const mark = () => writeSeen([...new Set([...readSeen(), ...keys])]);
    if (typeof IntersectionObserver === "undefined") { mark(); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { mark(); observer.disconnect(); } });
    observer.observe(element);
    return () => observer.disconnect();
  }, [folded, keys]);
  if (!data || !keys.length) return null;
  const open = (expertId: string) => { const work = Object.values(state.works).find((entry) => entry.expertHome?.expertId === expertId); if (work) onOpenExpert(work); };
  if (folded) {
    const parts = [offers.length ? `제안 ${offers.length}` : null, cases.length ? `사안 ${cases.length}` : null, lines.length ? `기억 후보 ${lines.reduce((sum, row) => sum + row.candidates, 0)}` : null].filter(Boolean);
    return (
      <div className="experts-now" data-now-experts="folded">
        <button type="button" className="team-now-band" aria-expanded={false} onClick={() => setUnfolded(true)}>
          <StateMark state={cases.length ? ROW_STATES.attention : ROW_STATES.queued} size={15} />
          <span>전문가가 알린 것: {parts.join(", ")}</span>
          <span className="team-now-band-key">펼치기<Icon name="chevronDown" size={14} /></span>
        </button>
      </div>
    );
  }
  return (
    <div className="experts-now" ref={cards} data-now-experts="open">
      {offers.map((proposal) => {
        const found = data.allCases.find((entry) => entry.id === proposal.caseId);
        const finder = found ? Object.values(state.works).find((work) => work.expertHome?.expertId === found.discoveries[0]?.expertId)?.title ?? null : null;
        return <OfferCard key={proposal.id} api={api} state={state} summary={proposal} finder={finder} onOpenSession={(session) => onOpenSession?.(session)} onChanged={() => { forgetExpertReads(); reload(); }} />;
      })}
      {cases.length ? (
        <Bento label="전문가가 알린 사안" max={cases.length > 1 ? 2 : 1}>
          {cases.map((entry) => (
            <BentoCell key={entry.id}>
              <CaseItem api={api} state={state} entry={entry} phone={api.isRemote} propose={propose} compact onOpenSession={onOpenSession} onChanged={() => { forgetExpertReads(); reload(); }} onOpenProject={onOpenProject} />
            </BentoCell>
          ))}
        </Bento>
      ) : null}
      <div className="experts-now-foot">
        {lines.length ? (
          <ul className="experts-now-lines" aria-label="기억 후보">
            {lines.map((row) => (
              <li key={row.expert.id}>
                <button type="button" className="link" data-now-memory={row.expert.id} onClick={() => open(row.expert.id)}>「{row.expert.name}」 기억 후보 {row.candidates}개</button>
              </li>
            ))}
          </ul>
        ) : <span />}
        <button type="button" className="text-button small team-fold" onClick={() => setUnfolded(false)}>접기</button>
      </div>
    </div>
  );
}
