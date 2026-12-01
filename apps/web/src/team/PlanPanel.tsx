import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EvidenceRef, ProposalApproval, ProposalQuestion, ProposalRole, Session } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { readyRowState } from "../row-state.ts";
import { Icon } from "../components/Icon.tsx";
import { EngineMark } from "../components/EngineMark.tsx";
import { StateWord } from "../components/StateMark.tsx";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { codeOf, errorLine, teamApi } from "./team-api.ts";
import { botsVersion, useProposal } from "./use-team.ts";
import { BASIS_ICON, BASIS_WORD, clock, evidenceLabel, grantLines, outsideWarning } from "./team-words.ts";
import { ProvisionProgress } from "./ProvisionProgress.tsx";
import { EXPERT_PLAN_TITLE, ExpertPlanSections, expertNeedsGrant } from "../experts/ExpertPlan.tsx";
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
  { label: "남길 결과", of: (role) => role.leaves },
  { label: "실행 시점", of: (role) => role.when },
  { label: "사람이 판단할 부분", of: (role) => role.humanDecides },
  { label: "다른 역할과의 연결", of: (role) => role.linksTo },
];

/** The plan's readable minimum beside its conversation: below it the pane shows one at a time (대화 | 작전지도). */
export const PLAN_MIN = 480;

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
            {forExpert ? <ExpertPlanSections revision={revision} state={state} expertName={(id) => Object.values(state.works).find((work) => work.expertHome?.expertId === id)?.title ?? null} /> : <>
            <div className="team-plan-block">
              <SectionLabel>목표</SectionLabel>
              <p className="team-plan-goal">{revision.goal}</p>
            </div>
            <div className="team-plan-block">
              <SectionLabel count={revision.doneCriteria.length}>완료 기준</SectionLabel>
              <ul className="team-plan-list">{revision.doneCriteria.map((entry) => <li key={entry}><Icon name="checkSquare" size={15} />{entry}</li>)}</ul>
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
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            </>}
            <div className="team-plan-block">
              <SectionLabel>허락 범위</SectionLabel>
              {forExpert && !expertNeedsGrant(revision) ? <p className="team-quiet-line">허락 범위 안에서 하는 임무가 없습니다. 둘러보기(읽고 알리기)와 책상의 초안은 게이트웨이가 정한 좁은 범위로 돕니다. 바깥으로 보내는 일은 하지 않습니다.</p>
                : <ul className="team-plan-list plain">{grantLines(revision.grant).map((entry) => <li key={entry}>{entry}</li>)}</ul>}
              {outsideWarning(revision.grant) ? <p className="team-line" role="note" data-grant-warning="">{outsideWarning(revision.grant)}</p> : null}
            </div>
            <div className="team-plan-block">
              <SectionLabel count={view.readiness.length}>실행 준비 상태</SectionLabel>
              <ul className="team-ready">
                {view.readiness.map((item) => (
                  <li key={item.id} data-ok={item.ok}>
                    <StateWord state={readyRowState(item.ok)} />
                    <span>{item.label}</span>
                    {item.ok ? null : <span className="team-ready-fix">{[item.detail, item.fix ? `고치는 길: ${item.fix}` : null].filter(Boolean).join(" ")}</span>}
                  </li>
                ))}
              </ul>
            </div>
            {unanswered.length || answered.length ? (
              <div className="team-plan-block">
                <SectionLabel count={unanswered.length || undefined}>정할 것</SectionLabel>
                {unanswered.map((question) => <QuestionForm key={`${question.id}:${revision.hash}`} api={api} proposalId={proposal.id} hash={revision.hash} question={question} disabled={approved} onDone={reload} onLine={setLine} />)}
                {answered.length ? (
                  <ul className="team-plan-list plain team-answered">
                    {answered.map((question) => <li key={question.id}>{question.text} <strong>{question.answer}</strong> <span className="team-muted">({question.answeredBy === "person" ? "여기서 답함" : "대화에서 정함"})</span></li>)}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </>
        )}
        {made && approved ? <ProvisionProgress api={api} provisionId={made} version={version} first={approval?.provision ?? null} kind={forExpert ? "expert" : "team"} /> : null}
      </div>
      {revision && !approved && CLOSED_LINE[proposal.state] === undefined ? (
        <footer className="team-plan-foot">
          {ask !== null ? (
            <span className="team-plan-note" role="alert">답하지 않은 질문이 {ask}개 있습니다. 먼저 답하거나 그대로 진행할 수 있습니다.</span>
          ) : (
            <span className="team-plan-note">{line ?? (missing.length ? `안 된 것 ${missing.length}개는 승인 뒤 그 단계 전에 고쳐도 됩니다. ` : "") + "고칠 곳은 대화에서 말하면 새 판이 됩니다."}</span>
          )}
          {ask !== null ? <button type="button" className="button" disabled={busy} onClick={() => approve(true)}>그대로 진행</button> : null}
          <button type="button" className="button primary" data-hash={revision.hash} disabled={busy} aria-busy={busy || undefined}
            onClick={() => (unanswered.length && ask === null ? setAsk(unanswered.length) : approve(false))}>
            {busy ? "보내는 중…" : forExpert ? `이 판(${number}판)으로 ${revision.expert?.expertId ? "임무 더하기" : "전문가 만들기"}` : `이 판(${number}판)으로 팀 만들기`}
          </button>
        </footer>
      ) : CLOSED_LINE[proposal.state] ? (
        <footer className="team-plan-foot"><span className="team-plan-note">{CLOSED_LINE[proposal.state]}</span></footer>
      ) : line ? (
        <footer className="team-plan-foot"><span className="team-plan-note" role="alert">{line}</span></footer>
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
  const send = () => {
    if (!answer) return;
    setBusy(true); onLine(null);
    void teamApi(api).answerQuestion(proposalId, question.id, answer, hash).then(
      () => onDone(),
      (reason) => { onLine(codeOf(reason) === "proposal_changed" ? "제안이 바뀌었습니다. 새 판을 읽은 뒤 다시 답해 주세요." : errorLine(reason)); onDone(); },
    ).finally(() => setBusy(false));
  };
  return (
    <form className="team-question" aria-label={question.text} onSubmit={(event) => { event.preventDefault(); send(); }}>
      <p className="team-question-text">{question.text}</p>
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
