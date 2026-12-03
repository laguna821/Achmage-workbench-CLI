import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AmendPreview, EvidenceRef, ProposalApproval, ProposalQuestion, ProposalRole, Session } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import type { State } from "../state.ts";
import { readyRowState, ROW_STATES } from "../row-state.ts";
import { Icon } from "../components/Icon.tsx";
import { EngineMark } from "../components/EngineMark.tsx";
import { StateWord } from "../components/StateMark.tsx";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { codeOf, errorLine, teamApi } from "./team-api.ts";
import { amendApi } from "../amend/amend-api.ts";
import { AmendPreviewBlock } from "../amend/AmendPreview.tsx";
import { botsVersion, useProposal } from "./use-team.ts";
import { BASIS_ICON, BASIS_WORD, clock, evidenceLabel, grantLines, outsideWarning } from "./team-words.ts";
import { ProvisionProgress } from "./ProvisionProgress.tsx";
import { EXPERT_PLAN_TITLE, ExpertPlanSections, expertNeedsGrant } from "../experts/ExpertPlan.tsx";
import { CARD_CHANGED, CREATOR_REENTRY_LABEL, isNoTeam, isReentry, NO_TEAM_LINE_PREFIX, PLAN_RUNG_LABEL, resultFormLine } from "@workbench/contracts";
import { cardsApi } from "../cards/cards-api.ts";
import { cardsVersion, recordDecision, useCards } from "../cards/use-cards.ts";
import { usePhoneCommand } from "../phone/phone-command.ts";
import "./team.css";

// The live 작전지도 beside the creator's conversation (plan § 2.3-4 "묻는 동안에도 계획이 옆에 보인다"): the
// proposal's current revision as the gateway keeps it, read again on every bots.changed. The approve key is bound
// to the revision on screen: it sends THAT revision's hash, and a 409 "제안이 바뀌었습니다" re-reads and says so here.

const ROLE_ROWS: { label: string; of: (role: ProposalRole) => ReactNode }[] = [
  { label: "맡길 책임", of: (role) => role.duty },
  { label: "읽을 자료", of: (role) => role.reads },
  { label: "쓸 방법", of: (role) => role.skills.length
    ? role.skills.map((skill) => <span key={skill.name} className="team-skill" data-state={skill.state}>{skill.name} <span className="team-muted">{skill.state === "ready" ? "준비됨" : skill.state === "visible" ? "보임, 준비 안 됨" : skill.state === "registered" ? "등록만 됨" : "없음"}</span></span>)
    : <span className="team-muted">스킬 없이</span> },
  // 0.5.8 53c (A2): why these skills — one line, when the creator wrote it.
  { label: "고른 까닭", of: (role) => role.skillWhy ?? <span className="team-muted">{role.skills.length ? "아직 안 적음" : "—"}</span> },
  { label: "남길 결과", of: (role) => role.leaves },
  { label: "실행 시점", of: (role) => role.when },
  { label: "사람이 판단할 부분", of: (role) => role.humanDecides },
  { label: "다른 역할과의 연결", of: (role) => role.linksTo },
];

/** The plan's readable minimum beside its conversation: below it the pane shows one at a time (대화 | 작전지도). */
export const PLAN_MIN = 480;

/** 0.5.8 55a: what approving a re-entry's plan (남은 계획 고치기 · 질문을 바꾼다 · 더 짧게 · 도구가 바뀐 뒤) does. */
export const REENTRY_APPLIES = "승인하면 돌고 있는 일감의 남은 단계가 이 판으로 바뀝니다. 끝난 단계는 그대로입니다.";
export const REENTRY_KEPT = "승인하면 이 팀의 다음 일감부터 이 판으로 갑니다.";
/** After approving, by the amendment's state (the gateway's record). */
export const REENTRY_STATE_LINE: Record<string, string> = {
  applied: "고친 계획을 승인해 남은 단계를 이 판으로 바꾸었습니다. 끝난 단계는 그대로입니다.",
  kept: "고친 계획을 승인했습니다. 이 팀의 다음 일감부터 이 판으로 갑니다.",
  choosing: "고친 계획을 승인했습니다. 지금 일하는 단계를 어떻게 할지 「지금」의 카드에서 정해 주세요.",
  approved: "고친 계획을 승인했습니다. 적용하는 중입니다.",
  intent: "고친 계획을 승인했습니다. 적용하는 중입니다.",
  stale: "허락 범위가 그사이 바뀌어, 넓어지는 줄을 지금의 것으로 다시 승인해야 합니다(「지금」의 카드).",
};
/** 0.5.8 51f: who answered a question already answered, on screen. */
export const ANSWERED_BY: Record<string, string> = { person: "여기서 답함", creator: "대화에서 정함", record: "기록에서 확인" };
/** A readiness item that is a question (51d `ask`), never shown as 됨. */
const ASK_STATE = { ...ROW_STATES.attention, word: "물어볼 것" };

const CLOSED_LINE: Record<string, string> = {
  declined: "이 제안은 하지 않기로 했습니다.",
  superseded: "이 작전지도 뒤에 새로 시작한 작전지도가 있습니다. 새 팀 꾸리기 대화에서 봅니다.",
  expired: "이 제안은 기한이 지났습니다.",
};

export function PlanPanel({ api, state, proposalId, onOpenSession, onOpenDocument }: {
  api: Api;
  state: State;
  proposalId: string;
  onOpenSession: (session: Session, itemId?: string) => void;
  onOpenDocument: (artifactId: string) => void;
}) {
  const version = botsVersion(state.pkm);
  const { data: view, status, error, reload } = useProposal(api, proposalId, version);
  const [line, setLine] = useState<string | null>(null);
  const [ask, setAsk] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [approval, setApproval] = useState<ProposalApproval | null>(null);
  const revision = view?.proposal.revisions.at(-1) ?? null;
  const number = view?.proposal.revisions.length ?? 0;
  // 0.5.8 51b: the approval goes through the plan's card (「작전지도 승인」, the same card 지금 and the messenger show) when
  // it is listed for THIS revision: with open 정할 것 it is ONE press 「그대로 승인(정할 것 N개는 추천대로)」 (0.5.7: 승인,
  // then 그대로 진행). The card's decision is the same hash-bound approval; without the card the 0.5.7 path stays.
  const { data: cards, reload: reloadCards } = useCards(api, cardsVersion(state.pkm));
  // 0.5.8 55a: a re-entry's revision is the amended plan's card (its approval applies it to the running team).
  const card = (cards?.cards ?? []).find((entry) => (entry.kind === "plan_approval" || entry.kind === "amend_approval") && entry.subject.proposalId === proposalId && entry.basis.documents[0]?.revision === number) ?? null;
  const approveChoice = card?.choices.find((choice) => choice.id === "approve") ?? null;
  // 0.5.8 54c: a paired phone reads the plan; it approves only through the plan's card (and only at the level 전부).
  const command = usePhoneCommand(api);
  // 0.5.8 55a: a re-entry's preview (what approving does to the running team), read again with the plan.
  const [preview, setPreview] = useState<AmendPreview | null>(null);
  const [previewBump, setPreviewBump] = useState(0);
  const reloadPreview = () => setPreviewBump((value) => value + 1);
  const reentryNow = isReentry(view?.proposal.entrance) ? view?.proposal.entrance : null;
  const previewKey = reentryNow ? `${proposalId}:${view?.proposal.revisions.at(-1)?.hash ?? ""}:${view?.proposal.state ?? ""}:${version}:${previewBump}` : null;
  useEffect(() => {
    if (!previewKey) return;
    let live = true;
    void amendApi(api).preview(proposalId).then((value) => { if (live) setPreview(value); }, () => undefined);
    return () => { live = false; };
  }, [api, proposalId, previewKey]);
  // The revision first shown here: a newer one arriving is said in the head (the key then sends the newer hash).
  const firstSeen = useRef<string | null>(null);
  if (revision && !firstSeen.current) firstSeen.current = revision.hash;
  // A NEW revision (not the first one arriving) takes back a pending 「그대로 진행」 question: it asked about the old one.
  // (Reset only on a change from a hash already shown: the first arrival's effect may flush after a fast first press.)
  const shownHash = useRef<string | null>(null);
  useEffect(() => {
    const hash = revision?.hash ?? null;
    if (shownHash.current && hash && hash !== shownHash.current) setAsk(null);
    if (hash) shownHash.current = hash;
  }, [revision?.hash]);

  if (!view) {
    return (
      <section className="team-plan" aria-label="작전지도">
        <div className="team-plan-scroll">
          <h2 className="team-plan-title">작전지도</h2>
          <p className="team-quiet-line" role="status">{status === "error" ? <>{error} <button type="button" className="link small" onClick={reload}>다시 읽기</button></> : status === "pc" ? "작전지도는 PC에서 봅니다." : "작전지도를 읽는 중입니다."}</p>
        </div>
      </section>
    );
  }
  const proposal = view.proposal;
  const names = {
    session: (id: string) => state.sessions[id]?.purpose ?? null,
    document: (id: string) => state.artifacts[id]?.name ?? null,
  };
  const openEvidence = (ref: EvidenceRef) => {
    if (ref.kind === "item") { const session = state.sessions[ref.sessionId]; if (session) onOpenSession(session, ref.itemId); }
    else if (ref.kind === "document" && state.artifacts[ref.artifactId]) onOpenDocument(ref.artifactId);
  };
  const openable = (ref: EvidenceRef) => (ref.kind === "item" && Boolean(state.sessions[ref.sessionId])) || (ref.kind === "document" && Boolean(state.artifacts[ref.artifactId]));
  const unanswered = revision?.openQuestions.filter((question) => !question.answer) ?? [];
  const answered = revision?.openQuestions.filter((question) => question.answer) ?? [];
  const missing = view.readiness.filter((item) => !item.ok);
  const made = approval?.provisionId ?? proposal.provisionId;
  const approved = ["approved", "provisioning", "active"].includes(proposal.state);
  // 0.5.7 C4: an expert plan (entrance A, or a mission more) on the same surface: its own sections, its own words.
  const forExpert = revision?.kind === "new_expert" || proposal.entrance === "expert";
  const title = forExpert ? EXPERT_PLAN_TITLE : "작전지도";
  // 0.5.8 51f: the creator's answer may need no team (없애기 · 도구 하나): taken with 「이대로 받기」, never made into a team.
  const noTeam = Boolean(revision && !forExpert && isNoTeam(revision));
  const noTeamLine = revision && noTeam ? `${NO_TEAM_LINE_PREFIX}${(revision.way?.instead ?? "").replace(/\s+/g, " ").trim()}` : "";
  // 0.5.8 51f: a re-entry (남은 계획 고치기, 질문을 바꾼다): approved through the 0.5.7 route, which keeps it without making a team.
  const reentry = isReentry(proposal.entrance) ? proposal.entrance : null;
  // 0.5.8 55a: what approving it does (바뀌는 것 and the grant's lines apart), read from the gateway's preview.
  const amendPreview = reentry && preview?.hash === (approved ? proposal.approvedHash : revision?.hash) ? preview : null;
  const approveReentry = () => {
    if (!revision) return;
    setBusy(true); setLine(null);
    void amendApi(api).approve(proposal.id, revision.hash, unanswered.length > 0, amendPreview?.grantRevision ?? null).then(
      (answer) => { setApproval(answer); if (answer.provisionProblem) setLine(answer.provisionProblem); reload(); reloadPreview(); reloadCards(); },
      (reason) => { const code = codeOf(reason); if (code === "proposal_changed" || code === "grant_changed") { setLine(errorLine(reason)); reload(); reloadPreview(); } else setLine(errorLine(reason)); },
    ).finally(() => setBusy(false));
  };

  const approve = (proceed: boolean) => {
    if (!revision) return;
    const hash = revision.hash;
    setBusy(true); setLine(null);
    void teamApi(api).approve(proposal.id, hash, proceed).then(
      (answer) => { setApproval(answer); setAsk(null); if (answer.provisionProblem) setLine(answer.provisionProblem); reload(); },
      (reason) => {
        const code = codeOf(reason);
        if (code === "proposal_changed") { setAsk(null); setLine("제안이 바뀌었습니다. 새 판을 읽은 뒤 다시 눌러 주세요."); reload(); }
        else if (code === "proposal_questions") { setAsk(unanswered.length || 1); }
        else setLine(errorLine(reason));
      },
    ).finally(() => setBusy(false));
  };

  const accept = () => {
    if (!revision) return;
    setBusy(true); setLine(null);
    void teamApi(api).acceptNoTeam(proposal.id, revision.hash, unanswered.length > 0).then(
      (answer) => { setLine(answer.problem ? `받았습니다. 노트에는 아직 적지 못했습니다: ${answer.problem}` : `받았습니다. 프로젝트 노트에 남겼습니다: ${answer.line}`); reload(); reloadCards(); },
      (reason) => { const code = codeOf(reason); if (code === "proposal_changed") { setLine("제안이 바뀌었습니다. 새 판을 읽은 뒤 다시 눌러 주세요."); reload(); } else setLine(errorLine(reason)); },
    ).finally(() => setBusy(false));
  };

  const approveByCard = () => {
    if (!card || !approveChoice) return;
    setBusy(true); setLine(null);
    // 51f: the plan card's revision also moves with what is around the plan (readiness: logins, free slots) without an event,
    // so the window's list may be a moment old. The press is the person's judgement on THIS plan revision (판 on screen):
    // read the card now and decide it only when it is still that revision; another revision is 「제안이 바뀌었습니다」.
    void cardsApi(api).list().then((list) => {
      const fresh = list.cards.find((entry) => (entry.kind === "plan_approval" || entry.kind === "amend_approval") && entry.subject.proposalId === proposalId && entry.basis.documents[0]?.revision === number) ?? null;
      if (!fresh) throw new ApiRequestError(409, { code: "proposal_changed", message: "제안이 바뀌었습니다. 새 판을 읽은 뒤 다시 눌러 주세요." });
      return cardsApi(api).decide(fresh.id, { choiceId: approveChoice.id, revision: fresh.revision });
    }).then(
      (decision) => { recordDecision(decision); setAsk(null); if (!/승인했습니다\. 만드는 중입니다\./.test(decision.line)) setLine(decision.line.replace(/^PC에서 승인했습니다\. /, "")); reload(); reloadCards(); reloadPreview(); },
      (reason) => {
        const code = codeOf(reason);
        if (code === "card_changed") { setLine(CARD_CHANGED); reload(); reloadCards(); }
        else if (code === "team_exists" || code === "proposal_changed") { setLine(errorLine(reason)); reload(); reloadCards(); }
        else setLine(errorLine(reason));
      },
    ).finally(() => setBusy(false));
  };

  return (
    <section className="team-plan" aria-label={title} data-plan-kind={forExpert ? "expert" : "team"}>
      <div className="team-plan-scroll">
        <header className="team-plan-head">
          <h2 className="team-plan-title">{title}</h2>
          {number ? <span className="team-badge">{number}판</span> : null}
          {revision ? <span className="team-plan-meta">{firstSeen.current && firstSeen.current !== revision.hash ? `방금 ${number}판으로 바뀜, ` : ""}{clock(revision.at)}</span> : null}
        </header>
        {!revision ? (
          <p className="team-quiet-line" role="status">{forExpert ? "크리에이터가 설명과 프로젝트 목록, 있는 전문가를 읽고 있습니다. 첫 전문가 계획이 나오면 여기에 보입니다." : "크리에이터가 이 프로젝트의 노트와 대화를 읽고 있습니다. 첫 작전지도가 나오면 여기에 보입니다."}</p>
        ) : (
          <>
            {revision.title ? <p className="team-plan-name">{revision.title}</p> : null}
            {revision.understanding.length ? (
              <div className="team-plan-block">
                <SectionLabel count={revision.understanding.length}>제가 파악한 것</SectionLabel>
                <ul className="team-basis-list">
                  {revision.understanding.map((entry, index) => (
                    <li key={index} data-basis={entry.basis}>
                      <span className="team-badge team-basis"><Icon name={BASIS_ICON[entry.basis]} size={12} />{BASIS_WORD[entry.basis]}</span>
                      <span>{entry.text}</span>
                      <span className="team-evidence">
                        {entry.evidence.map((ref, at) => openable(ref)
                          ? <button key={at} type="button" className="link small" title={`근거 열기: ${evidenceLabel(ref, names)}`} onClick={() => openEvidence(ref)}>{evidenceLabel(ref, names)}</button>
                          : <span key={at} className="team-muted">{evidenceLabel(ref, names)}</span>)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {forExpert ? <ExpertPlanSections revision={revision} state={state} expertName={(id) => Object.values(state.works).find((work) => work.expertHome?.expertId === id)?.title ?? null} /> : noTeam ? (
              // 51f: a no-team answer shows what is taken — the result, the way and why, what goes away — not an empty team.
              <div className="team-plan-block" data-plan-way="">
                <SectionLabel>팀 없이 끝나는 답</SectionLabel>
                <p className="team-plan-goal">{revision.goalAsResult ?? revision.goal}</p>
                <ul className="team-plan-list plain">
                  <li><strong>{PLAN_RUNG_LABEL[revision.way!.rung]}</strong> — {revision.way!.instead ?? ""}</li>
                  <li>왜: {revision.way!.why}</li>
                  {revision.way!.notCheaper ? <li>더 줄일 수 없는 까닭: {revision.way!.notCheaper}</li> : null}
                  {(revision.removed ?? []).map((entry) => <li key={entry.what}>{entry.how === "merged" ? "합침" : "없앰"}: {entry.what} — {entry.why}</li>)}
                </ul>
              </div>
            ) : <>
            <div className="team-plan-block">
              <SectionLabel>목표</SectionLabel>
              <p className="team-plan-goal">{revision.goal}</p>
            </div>
            <div className="team-plan-block">
              <SectionLabel count={revision.doneCriteria.length}>완료 기준</SectionLabel>
              <ul className="team-plan-list">{revision.doneCriteria.map((entry, index) => {
                // 0.5.8 53c (C2): 「무엇을 열어 보면 아는가」 — the file the plan names for this criterion.
                const open = revision.criteriaOpen?.find((item) => item.n === index + 1)?.open;
                return <li key={entry}><Icon name="checkSquare" size={15} />{entry}{open ? <span className="team-muted" data-plan-criterion-open={index + 1}> — 열어 볼 것: {open}</span> : null}</li>;
              })}</ul>
            </div>
            <div className="team-plan-block">
              <SectionLabel count={revision.roles.length}>역할</SectionLabel>
              <div className="team-role-wrap">
                <table className="team-role-table">
                  <thead><tr><th scope="col"><span className="visually-hidden">항목</span></th>{revision.roles.map((role) => <th key={role.name} scope="col"><EngineMark provider={role.provider} size={13} /> {role.name}</th>)}</tr></thead>
                  <tbody>{ROLE_ROWS.map((row) => <tr key={row.label}><th scope="row">{row.label}</th>{revision.roles.map((role) => <td key={role.name}>{row.of(role)}</td>)}</tr>)}</tbody>
                </table>
              </div>
            </div>
            <div className="team-plan-block">
              <SectionLabel count={revision.steps.length}>단계</SectionLabel>
              <ol className="team-steps">
                {revision.steps.map((step) => (
                  <li key={step.seq}>
                    <span className="team-step-no">{step.seq}</span>
                    <span><strong>{step.role}</strong> {step.instruction}{step.kind !== "work" ? <span className="team-muted"> ({step.kind === "review" ? "검토" : "확인"})</span> : null}
                      {step.handsOver.length ? <span className="team-step-hand"><Icon name="arrowRight" size={13} />넘기는 것: {step.handsOver.join(", ")}</span> : null}
                      {resultFormLine(step, revision.steps) ? <span className="team-step-hand" data-plan-form={step.seq}>{resultFormLine(step, revision.steps)}</span> : null}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            </>}
            {noTeam ? null : <div className="team-plan-block">
              <SectionLabel>허락 범위</SectionLabel>
              {forExpert && !expertNeedsGrant(revision) ? <p className="team-quiet-line">허락 범위 안에서 하는 임무가 없습니다. 둘러보기(읽고 알리기)와 책상의 초안은 게이트웨이가 정한 좁은 범위로 돕니다. 바깥으로 보내는 일은 하지 않습니다.</p>
                : <ul className="team-plan-list plain">{grantLines(revision.grant).map((entry) => <li key={entry}>{entry}</li>)}</ul>}
              {outsideWarning(revision.grant) ? <p className="team-line" role="note" data-grant-warning="">{outsideWarning(revision.grant)}</p> : null}
            </div>}
            <div className="team-plan-block">
              <SectionLabel count={view.readiness.length}>실행 준비 상태</SectionLabel>
              <ul className="team-ready">
                {view.readiness.map((item) => (
                  <li key={item.id} data-ok={item.ok} data-ask={item.ask ? "" : undefined}>
                    <StateWord state={item.ask ? ASK_STATE : readyRowState(item.ok)} />
                    <span>{item.ask ? item.ask : item.label}</span>
                    {item.ask ? <span className="team-ready-fix">{[item.detail, "승인하면 이대로 진행합니다. 줄이려면 대화에서 말해 주세요."].filter(Boolean).join(" ")}</span>
                      : item.ok ? null : <span className="team-ready-fix">{[item.detail, item.fix ? `고치는 길: ${item.fix}` : null].filter(Boolean).join(" ")}</span>}
                  </li>
                ))}
              </ul>
            </div>
            {unanswered.length || answered.length ? (
              <div className="team-plan-block">
                <SectionLabel count={unanswered.length || undefined}>정할 것</SectionLabel>
                {unanswered.map((question) => <QuestionForm key={`${question.id}:${revision.hash}`} api={api} proposalId={proposal.id} hash={revision.hash} question={question} disabled={approved || command.phone} onDone={reload} onLine={setLine} />)}
                {command.phone && unanswered.length ? <p className="team-quiet-line" data-plan-phone-questions="">정할 것에 따로 답하는 것은 PC에서 합니다. 휴대폰에서 승인하면 추천대로 둡니다.</p> : null}
                {answered.length ? (
                  <ul className="team-plan-list plain team-answered">
                    {answered.map((question) => <li key={question.id}>{question.text} <strong>{question.answer}</strong> <span className="team-muted" data-answered-by={question.answeredBy ?? "creator"}>({ANSWERED_BY[question.answeredBy ?? "creator"] ?? ANSWERED_BY.creator})</span></li>)}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </>
        )}
        {reentry && amendPreview && !approved ? <AmendPreviewBlock preview={amendPreview} /> : null}
        {made && approved ? <ProvisionProgress api={api} provisionId={made} version={version} first={approval?.provision ?? null} kind={forExpert ? "expert" : "team"} /> : null}
      </div>
      {command.phone && revision && !approved && CLOSED_LINE[proposal.state] === undefined && (!approveChoice || noTeam || reentry || !command.may("choice", "approve")) ? (
        <footer className="team-plan-foot" data-plan-phone="">
          <span className="team-plan-note">{line ?? (!command.may("choice", card?.choices[0]?.id ?? "approve") ? command.why : card ? "휴대폰에서는 이 판을 지금의 「작전지도 승인」 카드에서 정합니다." : "이 판은 PC에서 승인합니다.")}</span>
        </footer>
      ) : revision && !approved && CLOSED_LINE[proposal.state] === undefined && noTeam ? (
        <footer className="team-plan-foot" data-plan-no-team="">
          <span className="team-plan-note" data-plan-effect="">{line ?? `고르면: 팀을 만들지 않고, 프로젝트 노트에 「${noTeamLine}」 한 줄을 남깁니다.${unanswered.length ? ` 정할 것 ${unanswered.length}개는 추천대로 둡니다.` : ""} 고칠 곳은 대화에서 말하면 새 판이 됩니다.`}</span>
          <button type="button" className="button primary" data-hash={revision.hash} data-plan-accept="" disabled={busy} aria-busy={busy || undefined} onClick={accept}>
            {busy ? "보내는 중…" : unanswered.length ? `이대로 받기(정할 것 ${unanswered.length}개는 추천대로)` : "이대로 받기"}
          </button>
        </footer>
      ) : revision && !approved && CLOSED_LINE[proposal.state] === undefined && reentry ? (
        <footer className="team-plan-foot" data-plan-reentry={reentry}>
          <span className="team-plan-note" data-plan-effect="">{line ?? (approveChoice ? `고르면: ${approveChoice.effect}` : `${CREATOR_REENTRY_LABEL[reentry]}: ${amendPreview && !amendPreview.runId ? REENTRY_KEPT : REENTRY_APPLIES}${amendPreview?.grant.widening.length ? ` 허락 범위가 위의 ${amendPreview.grant.widening.length}줄만큼 넓어집니다.` : ""}${unanswered.length ? ` 정할 것 ${unanswered.length}개는 추천대로 둡니다.` : ""}`)}</span>
          <button type="button" className="button primary" data-hash={revision.hash} data-plan-reentry-approve="" disabled={busy || (!approveChoice && !amendPreview)} aria-busy={busy || undefined} onClick={approveChoice ? approveByCard : approveReentry}>
            {busy ? "보내는 중…" : unanswered.length ? `그대로 승인(정할 것 ${unanswered.length}개는 추천대로)` : `이 판(${number}판)으로 바꾸기`}
          </button>
        </footer>
      ) : revision && !approved && CLOSED_LINE[proposal.state] === undefined ? (
        <footer className="team-plan-foot">
          {approveChoice ? (
            <span className="team-plan-note" data-plan-effect="">{line ?? `고르면: ${approveChoice.effect} 고칠 곳은 대화에서 말하면 새 판이 됩니다.`}</span>
          ) : ask !== null ? (
            <span className="team-plan-note" role="alert">답하지 않은 질문이 {ask}개 있습니다. 먼저 답하거나 그대로 진행할 수 있습니다.</span>
          ) : (
            <span className="team-plan-note">{line ?? (missing.length ? `안 된 것 ${missing.length}개는 승인 뒤 그 단계 전에 고쳐도 됩니다. ` : "") + "고칠 곳은 대화에서 말하면 새 판이 됩니다."}</span>
          )}
          {!approveChoice && ask !== null ? <button type="button" className="button" disabled={busy} onClick={() => approve(true)}>그대로 진행</button> : null}
          {approveChoice ? (
            <button type="button" className="button primary" data-hash={revision.hash} data-plan-card="" disabled={busy} aria-busy={busy || undefined} onClick={approveByCard}>
              {busy ? "보내는 중…" : unanswered.length ? approveChoice.label : forExpert ? `이 판(${number}판)으로 ${revision.expert?.expertId ? "임무 더하기" : "전문가 만들기"}` : `이 판(${number}판)으로 팀 만들기`}
            </button>
          ) : (
          <button type="button" className="button primary" data-hash={revision.hash} disabled={busy} aria-busy={busy || undefined}
            onClick={() => (unanswered.length && ask === null ? setAsk(unanswered.length) : approve(false))}>
            {busy ? "보내는 중…" : forExpert ? `이 판(${number}판)으로 ${revision.expert?.expertId ? "임무 더하기" : "전문가 만들기"}` : `이 판(${number}판)으로 팀 만들기`}
          </button>
          )}
        </footer>
      ) : CLOSED_LINE[proposal.state] ? (
        <footer className="team-plan-foot"><span className="team-plan-note">{CLOSED_LINE[proposal.state]}</span></footer>
      ) : line ? (
        <footer className="team-plan-foot"><span className="team-plan-note" role="alert">{line}</span></footer>
      ) : approved && noTeam ? (
        <footer className="team-plan-foot" data-plan-no-team="taken"><span className="team-plan-note">이 답을 받았습니다. 팀은 만들지 않았고, 프로젝트 노트에 「{noTeamLine}」가 남아 있습니다.</span></footer>
      ) : approved && reentry ? (
        <footer className="team-plan-foot" data-plan-reentry="approved" data-amend-state={amendPreview?.state ?? ""}><span className="team-plan-note">{REENTRY_STATE_LINE[amendPreview?.state ?? "approved"] ?? REENTRY_STATE_LINE.approved}</span></footer>
      ) : null}
    </section>
  );
}

/** One open question answered from the plan's side (it becomes a new revision; the creator is told in its conversation). */
function QuestionForm({ api, proposalId, hash, question, disabled, onDone, onLine }: {
  api: Api; proposalId: string; hash: string; question: ProposalQuestion; disabled: boolean; onDone: () => void; onLine: (line: string | null) => void;
}) {
  const [picked, setPicked] = useState(question.recommended && question.choices?.includes(question.recommended) ? question.recommended : "");
  const [own, setOwn] = useState<string | null>(question.choices?.length ? null : "");
  const [busy, setBusy] = useState(false);
  const answer = (own ?? picked).trim();
  const send = (given = answer) => {
    if (!given) return;
    setBusy(true); onLine(null);
    void teamApi(api).answerQuestion(proposalId, question.id, given, hash).then(
      () => onDone(),
      (reason) => { onLine(codeOf(reason) === "proposal_changed" ? "제안이 바뀌었습니다. 새 판을 읽은 뒤 다시 답해 주세요." : errorLine(reason)); onDone(); },
    ).finally(() => setBusy(false));
  };
  return (
    <form className="team-question" aria-label={question.text} onSubmit={(event) => { event.preventDefault(); send(); }}>
      <p className="team-question-text">{question.text}</p>
      {question.earlierAnswer ? (
        <p className="team-question-earlier" data-earlier-answer="">
          <span>전에 이렇게 답하셨습니다: <strong>{question.earlierAnswer}</strong></span>
          <button type="button" className="button small" disabled={disabled || busy} onClick={() => send(question.earlierAnswer)} title="같은 답을 이 질문의 답으로 보냅니다">이 답 그대로</button>
        </p>
      ) : null}
      {question.choices?.length && own === null ? (
        <div className="team-choices" role="radiogroup" aria-label={question.text}>
          {question.choices.map((choice) => (
            <label key={choice} className={`team-choice${picked === choice ? " picked" : ""}`}>
              <input type="radio" name={`q-${question.id}`} checked={picked === choice} onChange={() => setPicked(choice)} disabled={disabled || busy} />
              <span>{choice}</span>
              {choice === question.recommended ? <span className="team-badge">권장</span> : null}
            </label>
          ))}
        </div>
      ) : (
        <textarea className="team-answer-field" rows={2} value={own ?? ""} placeholder={question.recommended ? `권장: ${question.recommended}` : "답을 적어 주세요"} aria-label={`${question.text} 답`} onChange={(event) => setOwn(event.target.value)} disabled={disabled || busy} />
      )}
      <div className="team-question-keys">
        {question.choices?.length ? <button type="button" className="text-button small" onClick={() => setOwn(own === null ? "" : null)}>{own === null ? "직접 쓰기" : "보기에서 고르기"}</button> : <span />}
        <button type="submit" className="button small" disabled={disabled || busy || !answer} aria-busy={busy || undefined}>{busy ? "보내는 중…" : "이렇게 답하기"}</button>
      </div>
    </form>
  );
}
