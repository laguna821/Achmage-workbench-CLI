import { useMemo } from "react";
import type { CardPassage, PersonCard, Session } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { CardView, DecidedLine, PassageRow } from "../cards/PersonCard.tsx";
import { DecisionHistory } from "../components/DecisionHistory.tsx";
import { cardsVersion, useCards, useOpenWhenKnown, useSettled } from "../cards/use-cards.ts";
import { botsVersion, useWorkTeam } from "./use-team.ts";
import { RunHands } from "./StepHands.tsx";
import "./team.css";

// The cards where a team's stop is asked outside 지금 (0.5.8 unit 51b): a member's conversation (its own steps) and the
// project page's run card (the whole run). The SAME component as 지금 from the SAME list entry — one id: deciding in
// one place settles the others. 0.5.7's own cards here (held request, question, budget, reply, result check) are gone:
// their choices are the card's, each with what it does beside it. A decided card stays as its one line.

/** The cards and passages of a run, or of some of its steps; the decided ones as their line. */
export function RunCards({ api, state, runId, steps, onOpenSession, onOpenCreator, keep = false, withPause = true }: {
  api: Api; state: State; runId: string;
  /** 51f: opens the creator's conversation a card's 「질문을 바꾼다」 started. */
  onOpenCreator?: (session: Session) => void;
  /** Only these steps (a member's conversation); absent: the whole run. */
  steps?: Set<string>;
  onOpenSession?: (session: Session) => void;
  /** Keep cards decided before this place opened (a member's conversation keeps its record of the day). */
  keep?: boolean;
  /** The run's 멈춤 row (the project page's run card says it in its own line, with its own key). */
  withPause?: boolean;
}) {
  const { data, reload } = useCards(api, cardsVersion(state.pkm));
  const ours = (subject: PersonCard["subject"]) => subject.runId === runId && (!steps || (subject.stepId ? steps.has(subject.stepId) : false));
  const cards = useMemo(() => (data?.cards ?? []).filter((card) => ours(card.subject)), [data, runId, steps]);
  // The run's 멈춤 is shown in every place of the run (a member's conversation too).
  const passages = useMemo(() => (data?.passages ?? []).filter((passage: CardPassage) => (passage.kind === "paused" ? withPause && passage.subject.runId === runId : ours(passage.subject))), [data, runId, steps, withPause]);
  const settled = useSettled(data, cards, (card) => keep && ours(card.subject)).filter(({ card }) => ours(card.subject));
  const openCreator = useOpenWhenKnown(state, onOpenCreator);
  if (!cards.length && !passages.length && !settled.length) return null;
  const memberSession = (member: string | null | undefined, workId: string | null) => Object.values(state.sessions).find((session) => session.workId === workId && session.teamMember && session.purpose === member && !session.archivedAt) ?? null;
  return (
    <div className="run-cards" data-run-cards={runId}>
      {settled.length > 0 && <DecisionHistory key={runId} count={settled.length}>
        {settled.map(({ card, decision }) => <DecidedLine key={card.id} card={card} decision={decision} />)}
      </DecisionHistory>}
      {cards.map((card, index) => <CardView key={`${card.id}@${card.revision}`} api={api} card={card} first={index === 0} onReload={reload} onCreator={onOpenCreator ? openCreator : undefined} />)}
      {passages.length ? (
        <ul className="passage-rows" aria-label="저절로 가는 것">
          {passages.map((passage) => {
            const session = onOpenSession ? memberSession(passage.subject.member, passage.subject.workId) : null;
            return <PassageRow key={`${passage.id}@${passage.revision}`} api={api} passage={passage} onReload={reload} onOpen={session ? () => onOpenSession!(session) : undefined} />;
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** The cards a member's conversation shows for its own steps (at the end of its transcript). */
export function MemberCards({ api, state, session, onOpenDocument }: { api: Api; state: State; session: Session; /** 0.5.8 53a: 인계 문서 고치기 opens it in its tab. */ onOpenDocument?: (artifactId: string) => void }) {
  const { data, reload } = useWorkTeam(api, session.teamMember ? session.workId : null, botsVersion(state.pkm));
  const run = data?.run?.run;
  const steps = useMemo(() => new Set((run?.steps ?? []).filter((step) => step.sessionId === session.id || step.memberId === session.teamMember?.memberId).map((step) => step.id)), [run, session.id, session.teamMember?.memberId]);
  if (!session.teamMember || !run) return null;
  return <div className="team-member-cards"><RunCards key={session.id} api={api} state={state} runId={run.id} steps={steps} keep />{data?.run && onOpenDocument ? <RunHands api={api} view={data.run} steps={steps} onOpenDocument={onOpenDocument} onActed={reload} /> : null}</div>;
}
