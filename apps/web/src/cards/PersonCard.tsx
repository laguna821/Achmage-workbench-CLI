import { useId, useState, type ReactNode } from "react";
import { CARD_CHANGED, type CardChoice, type CardDecision, type CardPassage, type PersonCard, type Session } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { Icon } from "../components/Icon.tsx";
import { codeOf, errorLine, teamApi } from "../team/team-api.ts";
import { grantAdded, markContinued, when } from "../team/team-words.ts";
import { TeamStartSheet } from "../team/TeamStartSheet.tsx";
import { cardsApi } from "./cards-api.ts";
import { basisSize, showsRequest, decidedLine, kindTitle, LONG_BASIS, NOTHING_UNTIL_PRESSED, PASSAGE_TITLE, PAUSED_REASON, PRIMARY, REFRAME_EFFECT, REFRAME_LABEL, reframeOffered, revisionWord, sends, subjectLine, WIDENS } from "./card-words.ts";
import { extraFor, recordDecision } from "./use-cards.ts";
import "./cards.css";
import { usePhoneCommand } from "../phone/phone-command.ts";
import "../phone/phone.css";

// THE person's card (0.5.8 unit 51b; plan § 4 rule 4, HC-01): one component for every stop kind and every place that
// asks — 지금, the project page's run card, a member's conversation. It tells, by itself, 끝난 것 · 지금 멈춘 것 ·
// 고르면 일어날 일 (beside each choice) · 그만두면 지켜지는 것, with the whole basis (a long basis folds; it is never cut).
// A choice is sent bound to the revision shown; a stale card reloads and says 「바뀌었습니다. 다시 확인해 주세요.」.
// A decided card folds to one line: 「정함: … · 텔레그램에서 · 오후 3:10」. No ids or hashes on screen.
// 0.5.8 51f — the order a person reads it in: headline → the judgement in one line → the choices, each with its effect
// (the only thing the person came for; on a 1440 × 900 window they are on screen without scrolling) → the four lines →
// the basis (folded past about five lines, complete when opened). The basis says each thing once (the gateway's builder);
// the request block is left out when the headline already holds the request whole.

/** 53b: why 「내가 보낸다」 waits on a long draft. */
const UNREAD_DRAFT = "본문을 끝까지 펼친 뒤에 보낼 수 있습니다";

const ICON: Record<PersonCard["kind"], Parameters<typeof Icon>[0]["name"]> = {
  hold: "shield", limit_budget: "clock", limit_repeat: "refresh", question: "help", needs_check: "alert", step_failed: "alert", run_end: "checkSquare",
  plan_approval: "layers", case: "bulb", memory: "book", widen_suggestion: "unlock", withdraw_suggestion: "archive", outward: "send",
  // 0.5.8 55a.
  amend_approval: "layers", amend_inflight: "refresh", shorten_suggestion: "bulb",
};

type Props = {
  api: Api;
  card: PersonCard;
  /** Called after a stale answer (409): the place reads the list again. */
  onReload: () => void;
  /** Called with the decision (the place may keep the card settled). */
  onDecided?: (decision: CardDecision) => void;
  /** The run is paused: choices that would send are disabled with the gateway's reason. */
  paused?: boolean;
  /** One filled key per view: false shows the card "queued" (another card is the one to act on next). */
  first?: boolean;
  /** Extra quiet keys (계획 보기, 대화 열기). */
  aside?: ReactNode;
  /** 51f: opens the creator's conversation 「질문을 바꾼다」 started (absent: the card says where it is). */
  onCreator?: (session: Session) => void;
};

export function CardView({ api, card, onReload, onDecided, paused = false, first = true, aside, onCreator }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [decided, setDecided] = useState<{ decision: CardDecision; extra: string[] } | null>(null);
  // 53b (review note): a long draft folded under its basis is read before it is handed over — 「내가 보낸다」 waits for one opening.
  const [opened, setOpened] = useState(false);
  const basisId = useId();
  // 0.5.8 54c: on a paired phone, what its level allows (the gateway decides it again); the basis starts folded there.
  const command = usePhoneCommand(api);
  const ownerTeam = !command.phone && card.subject.localAccessChoice === true;
  if (decided) return <DecidedLine card={card} decision={decided.decision} extra={decided.extra} />;
  const choose = (choice: CardChoice) => {
    if (choice.id === "approve" && ownerTeam) { setReviewing(true); return; }
    if (choice.text && choice.id === "answer" && !text.trim()) { setLine("답을 적어 주세요."); return; }
    if (choice.text && choice.id === "rewrite" && !text.trim()) { setLine("팀원에게 보낼 고칠 점을 한 줄 적어 주세요."); return; }
    setBusy(choice.id); setLine(null);
    void cardsApi(api).decide(card.id, { choiceId: choice.id, revision: card.revision, ...(choice.text && text.trim() ? { text: text.trim() } : {}) }).then(
      async (decision) => {
        // 0.5.7 kept: what 「범위에 추가」 put in, read from the grant's newest revision (the decision says only that it was chosen).
        const extra = card.kind === "hold" && choice.widens && card.subject.workId ? await addedLines(api, card.subject.workId, card.createdAt) : [];
        // 0.5.7 kept: a limit passed by the person's decision says so on the run card (「한도를 넘겨 한 번 더 보냈습니다」).
        if ((card.kind === "limit_budget" || card.kind === "limit_repeat") && choice.id === "continue" && card.subject.stepId) markContinued(card.subject.stepId);
        recordDecision(decision, extra);
        setDecided({ decision, extra });
        onDecided?.(decision);
      },
      (reason) => {
        if (codeOf(reason) === "card_changed") { setLine(CARD_CHANGED); onReload(); }
        else setLine(errorLine(reason));
      },
    ).finally(() => setBusy(null));
  };
  const reframe = () => {
    setBusy("reframe"); setLine(null);
    void teamApi(api).startReentry({ entrance: "reframe", runId: card.subject.runId!, stepId: card.subject.stepId! }).then(
      (answer) => { onCreator?.(answer.session); setLine(answer.problem ?? (onCreator ? "크리에이터 대화를 열었습니다. 이 카드는 그대로 기다립니다." : "크리에이터 대화를 만들었습니다(프로젝트의 대화 목록). 이 카드는 그대로 기다립니다.")); },
      (reason) => setLine(errorLine(reason)),
    ).finally(() => setBusy(null));
  };
  const primary = PRIMARY[card.kind];
  const textChoice = card.choices.find((choice) => choice.text) ?? null;
  const long = basisSize(card) > LONG_BASIS;
  const where = subjectLine(card.subject);
  return (
    <article className="entry person-card" data-kind="approval" data-card-kind={card.kind} data-card={card.id} data-state={first ? "waiting" : "queued"} aria-label={`${kindTitle(card)}: ${card.headline}`}>
      <div className="entry-head">
        <Icon name={ICON[card.kind]} size={15} />
        <span className="entry-who">{kindTitle(card)}{where ? <span className="person-card-where"> · {where}</span> : null}</span>
        <time className="entry-when">{when(card.createdAt)}</time>
      </div>
      <p className="entry-question person-card-headline">{card.headline}</p>
      <p className="entry-body person-card-judgement"><span className="person-card-label">정할 것</span> {card.judgement}</p>
      {card.systemInitiated ? <p className="entry-note person-card-quiet" data-nothing-until-pressed="">{NOTHING_UNTIL_PRESSED}</p> : null}
      <div className="person-card-choices" role="group" aria-label="고를 수 있는 것">
        {reviewing && ownerTeam && card.subject.proposalId && card.subject.proposalHash && <TeamStartSheet api={api} proposalId={card.subject.proposalId} hash={card.subject.proposalHash} onClose={() => setReviewing(false)} onStarted={() => { setReviewing(false); onReload(); }} />}
        {textChoice ? (
          <textarea className="team-answer-field person-card-text" rows={2} value={text} aria-label={textChoice.label} placeholder={textChoice.id === "answer" ? "답을 적어 주세요" : textChoice.id === "rewrite" ? "「고쳐서 다시」: 팀원에게 보낼 고칠 점 한 줄" : "적을 말 (없어도 됩니다)"}
            onChange={(event) => setText(event.target.value)} disabled={Boolean(busy) || (paused && sends(textChoice.id))} />
        ) : null}
        {card.choices.map((choice) => {
          const unread = card.kind === "outward" && choice.id === "send" && long && !opened;
          const notHere = !command.may("choice", choice.id);
          const off = (paused && sends(choice.id)) || unread || notHere;
          return (
            <div key={choice.id} className="person-card-choice" data-choice={choice.id} data-widens={choice.widens || undefined} data-not-here={notHere || undefined}>
              <button type="button" className={choice.id === primary || (!card.choices.some((entry) => entry.id === primary) && choice === card.choices[0]) ? "button primary" : "button"}
                disabled={Boolean(busy) || off || (choice.text === true && choice.id === "answer" && !text.trim())} aria-busy={busy === choice.id || undefined}
                title={notHere ? command.why : unread ? UNREAD_DRAFT : off ? PAUSED_REASON : undefined} aria-describedby={`${basisId}-${choice.id}`} onClick={() => choose(choice)}>
                {busy === choice.id ? "보내는 중…" : ownerTeam && choice.id === "approve" ? "팀 구성 검토" : choice.label}
              </button>
              <span className="person-card-effect" id={`${basisId}-${choice.id}`}>
                <span className="person-card-label">고르면</span> {ownerTeam && choice.id === "approve" ? "팀원별 목표·모델·권한을 확인하는 창을 엽니다." : choice.effect}
                {choice.widens ? <span className="person-card-widens" data-widens-line=""><Icon name="unlock" size={13} /> {WIDENS}</span> : null}
                {choice.outward ? <span className="person-card-widens">바깥으로 나갑니다</span> : null}
                {unread ? <span className="person-card-widens" data-unread-draft="">{UNREAD_DRAFT}</span> : null}
                {notHere ? <span className="person-card-widens" data-not-here-line="">{command.why}</span> : null}
              </span>
            </div>
          );
        })}
        {reframeOffered(card) && !command.phone ? (
          <div className="person-card-choice" data-choice="reframe" data-reframe="">
            <button type="button" className="button" disabled={Boolean(busy)} aria-busy={busy === "reframe" || undefined} aria-describedby={`${basisId}-reframe`} onClick={reframe}>
              {busy === "reframe" ? "여는 중…" : REFRAME_LABEL}
            </button>
            <span className="person-card-effect" id={`${basisId}-reframe`}><span className="person-card-label">고르면</span> {REFRAME_EFFECT}</span>
          </div>
        ) : null}
      </div>
      {paused ? <p className="entry-note" role="note">{PAUSED_REASON}</p> : null}
      {line ? <p className="entry-note person-card-line" role="alert">{line}</p> : null}
      <dl className="entry-cells person-card-lines">
        <div className="entry-cell wide" data-line="done"><dt>끝난 것</dt><dd>{card.done}</dd></div>
        <div className="entry-cell wide" data-line="stopped"><dt>지금 멈춘 것</dt><dd>{card.stopped}</dd></div>
        <div className="entry-cell wide" data-line="kept"><dt>그만두면 지켜지는 것</dt><dd>{card.kept}</dd></div>
      </dl>
      <details className="person-card-basis" open={!long && !command.phone} onToggle={(event) => { if ((event.currentTarget as HTMLDetailsElement).open) setOpened(true); }} aria-label="근거" data-basis-lines={basisSize(card)}>
        <summary><Icon name="list" size={14} /> 근거{long ? ` (${basisSize(card)}줄 — 펼치면 전부 보입니다)` : ""}</summary>
        <Basis card={card} id={basisId} />
      </details>
      {aside ? <div className="entry-keys person-card-aside"><span className="entry-aside">{aside}</span></div> : null}
    </article>
  );
}

/** Everything the judgement rests on, in full (rule 16 ①: the messenger shows the same). */
function Basis({ card }: { card: PersonCard; id: string }) {
  const { basis } = card;
  const docs = basis.documents.map((doc) => [doc.name, revisionWord(doc.revision)].filter(Boolean).join(" · "));
  return (
    <div className="person-card-basis-body">
      {showsRequest(card) ? <div className="person-card-request"><span className="person-card-label">요청 원문</span><pre>{basis.request!.text}</pre></div> : null}
      {basis.places.length ? <p><span className="person-card-label">하는 곳</span> {basis.places.join(", ")}</p> : null}
      {basis.rule ? <p><span className="person-card-label">걸린 규칙</span> {basis.rule}</p> : null}
      {docs.length ? <p><span className="person-card-label">문서</span> {docs.join(", ")}</p> : null}
      {basis.counts.length ? <p className="person-card-counts">{basis.counts.map((count) => <span key={count.label}>{count.label} <strong>{count.value}</strong></span>)}</p> : null}
      {basis.lines.length ? <div className="person-card-basis-lines">{basis.lines.map((entry, index) => <p key={index}>{entry || " "}</p>)}</div> : null}
      <p className="team-muted person-card-prevents"><span className="person-card-label">이 카드가 막는 것</span> {card.prevents}</p>
    </div>
  );
}

/** A decided card: one ruled line of the record (work-entry.css .entry-line). */
export function DecidedLine({ card, decision, extra = extraFor(decision.cardId) }: { card: PersonCard | null; decision: CardDecision; extra?: string[] }) {
  return (
    <article className="entry entry-line person-card-decided" data-card={decision.cardId} data-card-kind={card?.kind} data-state="settled" aria-label={card ? `${kindTitle(card)}: 정함` : "정함"}>
      <div className="entry-head">
        <Icon name="check" size={15} />
        <span className="entry-who" role="status">{decidedLine(card, decision)}{card ? <span className="person-card-where"> · {kindTitle(card)}{subjectLine(card.subject) ? ` · ${subjectLine(card.subject)}` : ""}</span> : null}</span>
      </div>
      {[decision.line, ...extra].filter(Boolean).map((entry) => <p key={entry} className="entry-body person-card-said">{entry}</p>)}
    </article>
  );
}

/** A passage: a quiet row that goes on by itself; its actions are never required. */
export function PassageRow({ api, passage, onReload, onOpen, paused = false }: { api: Api; passage: CardPassage; onReload: () => void; onOpen?: () => void; paused?: boolean }) {
  const command = usePhoneCommand(api);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const act = (action: CardChoice) => {
    setBusy(action.id); setLine(null);
    void cardsApi(api).decide(passage.id, { choiceId: action.id, revision: passage.revision }).then(
      (decision) => { setSaid(decision.line); recordDecision(decision); },
      (reason) => { if (codeOf(reason) === "card_changed") { setLine(CARD_CHANGED); onReload(); } else setLine(errorLine(reason)); },
    ).finally(() => setBusy(null));
  };
  const where = subjectLine(passage.subject);
  return (
    <li className="passage-row" data-passage={passage.kind} data-passage-id={passage.id}>
      <span className="passage-what"><Icon name={passage.kind === "paused" ? "stop" : passage.kind === "answered_again" ? "check" : "clock"} size={14} /> <strong>{PASSAGE_TITLE[passage.kind]}</strong></span>
      <span className="passage-line">{passage.line}</span>
      <span className="passage-where">{where ? `${where} · ` : ""}{when(passage.since)}</span>
      {said ? <span className="passage-where" role="status">{said}</span> : (
        <span className="passage-keys">
          {passage.actions.map((action) => {
            const notHere = !command.may("choice", action.id);
            const off = (paused && sends(action.id)) || notHere;
            return <button key={action.id} type="button" className={action.id === "resume" || action.id === "arrived" ? "button small" : "text-button small"} disabled={Boolean(busy) || off}
              title={notHere ? command.why : off ? PAUSED_REASON : action.effect} onClick={() => act(action)}>{busy === action.id ? "보내는 중…" : action.label}</button>;
          })}
          {passage.kind === "answered_again" && onOpen ? <button type="button" className="text-button small" title="팀원 대화를 열어 다른 답을 보냅니다" onClick={onOpen}>다시 답하기</button> : null}
        </span>
      )}
      {line ? <span className="team-line" role="alert">{line}</span> : null}
    </li>
  );
}

/** What 「범위에 추가」 put in: the project grant's newest revision compared with the one before (made after the card). */
async function addedLines(api: Api, workId: string, askedAt: number): Promise<string[]> {
  try {
    const { grants } = await teamApi(api).grants(workId);
    const grant = [...grants].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!grant) return [];
    const { revisions } = await teamApi(api).grant(grant.id);
    const last = revisions.at(-1), before = revisions.at(-2);
    if (!last || !before || last.at < askedAt) return ["범위에 더한 것이 없습니다. 이 요청은 범위에 넣을 수 없는 종류입니다(이유는 허락 범위 기록에 남습니다)."];
    const lines = grantAdded(before.draft, last.draft);
    return lines.length ? [`허락 범위 ${last.revision}판에 더했습니다.`, ...lines] : [`허락 범위가 ${last.revision}판이 되었습니다.`];
  } catch {
    return [];
  }
}
