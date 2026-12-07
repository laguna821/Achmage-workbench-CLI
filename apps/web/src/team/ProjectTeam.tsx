import { useState, type ReactNode } from "react";
import type { DoneCriterion, EvidenceRef, RunAction, RunView, Session, Work, WorkflowStep } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { grantRowState, heldStepRowState, runRowState, stepRowState } from "../row-state.ts";
import { MemberToolStatus } from "./MemberToolStatus.tsx";
import { LOCAL_TEAM_ACCESS, TeamControls, MemberAccessPicker } from "./TeamControls.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { EngineMark } from "../components/EngineMark.tsx";
import { StateMark, StateWord } from "../components/StateMark.tsx";
import { Bento, BentoCell } from "../components/ui/Bento.tsx";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { Stat, StatRow } from "../components/ui/Stat.tsx";
import { errorLine, teamApi } from "./team-api.ts";
import { botsVersion, useWorkTeam, type WorkTeam } from "./use-team.ts";
import { CONTINUED, evidenceLabel, grantLines, outsideWarning, stepLine, untilWords, wasContinued, when } from "./team-words.ts";
import { LentExpert } from "../experts/LentExpert.tsx";
import { RunCards } from "./StepCards.tsx";
import { RunHands } from "./StepHands.tsx";
import { cardsApi } from "../cards/cards-api.ts";
import { PAUSED_REASON } from "../cards/card-words.ts";
import { forgetCardReads, useOpenWhenKnown } from "../cards/use-cards.ts";
import { AuditSheet } from "../experts/AuditSheet.tsx";
import { RunLedger } from "../ledger/Ledger.tsx";
import { RunSheetKeys } from "../sheets/Sheets.tsx";
import { CriterionOpen, RunResultsBlock } from "../results/Results.tsx";
import { AskBlock } from "../ask/Ask.tsx";
import { PC_COMMAND, usePhoneCommand, type PhoneCommand } from "../phone/phone-command.ts";
import { PHONE_TEAM_OLD } from "./TeamSection.tsx";
import { PhoneAmend } from "../amend/PhoneAmend.tsx";
import "./team.css";

// The project page (a management surface: rich but tidy, bento grammar): the 프로젝트 팀 tile (members, the step
// now, what waits), the run card (steps with states and the person's actions, the done criteria with their evidence
// and a tick), the 허락 범위 with 일시 멈춤 / 거두기, and 팀 해산 (confirmed, saying what stays).

type Props = {
  api: Api;
  state: State;
  workId: string;
  onOpenSession: (session: Session, itemId?: string | null) => void;
  onOpenDocument: (artifactId: string) => void;
  /** 0.5.7 D2: a lent expert's badge opens the expert's page. */
  onOpenWork?: (work: Work) => void;
};

export function ProjectTeam({ api, state, workId, onOpenSession, onOpenDocument, onOpenWork }: Props) {
  const { data, status, error, reload } = useWorkTeam(api, workId, botsVersion(state.pkm));
  const [line, setLine] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"revoke" | null>(null);
  const [removingMember, setRemovingMember] = useState<string | null>(null);
  const [replacement, setReplacement] = useState("");
  const [forgettingTeam, setForgettingTeam] = useState(false);
  const [record, setRecord] = useState(false);
  const openCreator = useOpenWhenKnown(state, (session) => onOpenSession(session));
  // 0.5.8 54c: a paired phone sees the same page; what stays at the PC (팀 해산, the grant's 일시 멈춤 / 거두기, 남은 계획
  // 고치기, 건너뛰기, the criteria's tick, 여기까지 — the run_end card decides that) is not offered there.
  const command = usePhoneCommand(api);
  if (status === "off" || status === "loading" || !data) {
    return status === "error" ? <section className="pn-block team-page" aria-label="프로젝트 팀"><SectionLabel>프로젝트 팀</SectionLabel><p className="pn-empty" role="status">{error} <button type="button" className="link small" onClick={reload}>다시 읽기</button></p></section> : null;
  }
  if (status === "pc") return <section className="pn-block team-page" aria-label="프로젝트 팀"><SectionLabel>프로젝트 팀</SectionLabel><p className="pn-empty">{PHONE_TEAM_OLD}</p></section>;
  const { team, run } = data;
  if (!team) return data.disbanded ? <section className="pn-block team-page" aria-label="프로젝트 팀"><SectionLabel>프로젝트 팀</SectionLabel><p className="pn-empty">{`팀을 ${when(data.disbanded.disbandedAt ?? data.disbanded.updatedAt)}에 해산했습니다. 팀원 대화와 노트, 업무일지는 그대로 있습니다.`}</p>
    {!command.phone && <button className="text-button danger" onClick={() => setForgettingTeam(true)}>팀 기록 삭제…</button>}
    {forgettingTeam && <ConfirmDialog title="해산한 팀의 등록을 삭제할까요?" lines={["이 팀의 등록을 삭제합니다. 팀원 대화, 프로젝트 결과물과 업무일지는 보존됩니다."]} confirmLabel="팀 기록 삭제" onConfirm={async () => { await teamApi(api).forget(data.disbanded!.id); reload(); }} onClose={() => setForgettingTeam(false)} />}</section> : null;
  const open = (sessionId: string | null | undefined, itemId?: string) => { const session = sessionId ? state.sessions[sessionId] : undefined; if (session) onOpenSession(session, itemId ?? null); };
  const creator = data.proposals.find((entry) => entry.id === team.proposalId)?.creatorSessionId ?? null;
  const act = (work: Promise<unknown>) => { setLine(null); void work.then(() => reload(), (reason) => setLine(errorLine(reason))); };
  const calls = teamApi(api);
  const members = team.members.filter((member) => member.state === "active");
  const words = new Map(run?.members.map((member) => [member.memberId, member]) ?? []);
  const steps = run?.run.steps ?? [];
  const now = steps.find((step) => !["verified", "skipped", "pending"].includes(step.state)) ?? null;
  const removing = members.find(member => member.id === removingMember);
  const proposal = data.proposals.find((entry) => entry.id === team.proposalId);
  return (
    <section className="pn-block team-page" aria-label="프로젝트 팀">
      <SectionLabel action={creator && state.sessions[creator] ? <button type="button" className="link small" onClick={() => open(creator)}>작전지도 보기</button> : null}>프로젝트 팀</SectionLabel>
      <Bento label="팀과 일감" max={3}>
        <article className="ui-card team-tile" aria-label="팀원">
          <span className="ui-card-tags"><span className="team-badge">팀원 {members.length}</span>{team.state === "paused" ? <span>멈춤</span> : null}</span>
          <span className="ui-card-title">{now ? `지금: ${now.role ?? "팀원"}` : run?.run.state === "done" ? "일감을 마쳤습니다" : "지금 하는 일"}</span>
          <span className="ui-card-more">
            {removing && <ConfirmDialog title={"「" + removing.name + "」 팀원 빼기"}
              lines={["아직 시작하지 않은 단계는 선택한 팀원에게 넘깁니다. 완료된 결과와 대화는 보존됩니다."]}
              confirmLabel="팀원 빼기" onConfirm={async () => { await calls.removeMember(team.id, removing.id, replacement || null, team.revision); reload(); }} onClose={() => setRemovingMember(null)}><label>이후 단계 담당 <select value={replacement} onChange={e => setReplacement(e.target.value)}><option value="">재배정 안 함</option>{members.filter(m => m.id !== removing.id).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label></ConfirmDialog>}
            {members.map((member) => {
              const word = words.get(member.id);
              return (
                <span key={member.id} className="team-member-row">
                  <button type="button" className="team-member-line" onClick={() => open(member.sessionId)} title={`${member.name} 대화 열기`}>
                    <EngineMark provider={member.provider} size={14} />
                    <span className="team-member-name">{member.name}</span>
                    <StateWord state={(() => { const step = word?.stepId ? steps.find((entry) => entry.id === word.stepId) : undefined; return step ? heldStepRowState(step) : stepRowState(word?.state ?? null); })()} />
                  </button>
                  {!command.phone && <details className="team-start-member-config"><summary>실행 설정</summary>
                    <button className="text-button danger" onClick={() => { setReplacement(""); setRemovingMember(member.id); }}>팀원 빼기…</button>
                    <MemberAccessPicker api={api} team={team} member={member} onChange={reload} />
                    <small>승인한 모델 · {member.startSettings?.model ?? "엔진·프로필 기본값"} / {member.startSettings?.effort ?? "기본 강도"}</small>
                    <small>최근 엔진 보고 · {(member.sessionId && state.sessions[member.sessionId]?.engineModel) || "아직 보고 없음"}{member.sessionId && state.sessions[member.sessionId]?.engineEffort ? " / " + state.sessions[member.sessionId]?.engineEffort : ""}</small>
                  </details>}
                  {member.expertId ? <LentExpert state={state} expertId={member.expertId} onOpenWork={onOpenWork} /> : null}
                </span>
              );
            })}
          </span>
          {!command.phone && <MemberToolStatus key={team.id} api={api} team={team} />}
          <span className="ui-card-foot">
            <span className="ui-card-foot-start">{proposal?.revisions ? `작전지도 ${proposal.revisions}판` : "작전지도"}</span>
            {command.phone ? null : <TeamControls api={api} team={team} onChange={reload} />}
          </span>
        </article>
        {run ? <BentoCell span={2}><RunCard api={api} state={state} view={run} phone={command} onOpen={open} onOpenCreator={openCreator} onOpenDocument={onOpenDocument} onActed={reload} onLine={setLine} /></BentoCell> : (
          <BentoCell span={2}><article className="ui-card"><span className="ui-card-title">일감이 아직 없습니다</span><span className="ui-card-text">팀을 만들면서 첫 단계를 보내지 못했습니다. 작전지도 대화에서 확인해 주세요.</span></article></BentoCell>
        )}
        {data.grant ? <BentoCell span={3}><GrantCard data={data} phone={command.phone} onPause={() => act(calls.grantAction(data.grant!.id, data.grant!.state === "paused" ? "resume" : "pause"))} onRevoke={() => setConfirm("revoke")} onRecord={() => setRecord(true)} /></BentoCell> : null}
      </Bento>
      {line ? <p className="team-line" role="alert">{line}</p> : null}
      {confirm === "revoke" && data.grant ? (
        <ConfirmDialog title="허락 범위를 거둘까요?" confirmLabel="거두기" busyLabel="거두는 중…"
          lines={["거두면 팀원은 이 범위로 묻지 않고 하던 일을 더는 하지 못합니다. 다시 켤 수 없습니다.", "팀원 대화와 일감, 업무일지는 그대로 남습니다."]}
          onConfirm={() => calls.grantAction(data.grant!.id, "revoke").then(() => reload())} onClose={() => setConfirm(null)} />
      ) : null}
      {record && data.grant ? <AuditSheet api={api} state={state} title="프로젝트 팀의 허락 범위" grantIds={[data.grant.id]} onClose={() => setRecord(false)} /> : null}
    </section>
  );
}

function GrantCard({ data, phone = false, onPause, onRevoke, onRecord }: { data: WorkTeam; phone?: boolean; onPause: () => void; onRevoke: () => void; onRecord: () => void }) {
  const grant = data.grant!;
  const mark = grantRowState(grant.state);
  const ended = grant.state === "revoked" || grant.state === "expired" || grant.state === "exhausted";
  return (
      <article className="ui-card team-grant" aria-label="허락 범위">
        <span className="ui-card-tags"><span>허락 범위</span><StateWord state={mark} />{grant.revision > 1 ? <span>{grant.revision}판</span> : null}</span>
        {data.team?.localAccess && <p className="team-line">팀 풀오토. {LOCAL_TEAM_ACCESS} 아래는 이 팀의 기본 작전지도입니다.</p>}
        <ul className="team-plan-list plain">{grantLines(grant).map((entry) => <li key={entry}>{entry}</li>)}</ul>
        {outsideWarning(grant) ? <p className="team-line" role="note" data-grant-warning="">{outsideWarning(grant)}</p> : null}
        <span className="ui-card-foot">
          <span className="ui-card-foot-start">{when(grant.updatedAt)}에 바뀜 · <button type="button" className="link small" data-grant-record="" onClick={onRecord}>기록 보기</button></span>
          {ended || phone ? <span /> : (
            <span className="team-keys">
              <button type="button" className="button small" onClick={onPause}>{grant.state === "paused" ? "다시 켜기" : "일시 멈춤"}</button>
              <button type="button" className="text-button small" onClick={onRevoke}>거두기</button>
            </span>
          )}
        </span>
      </article>
  );
}

const can = (actions: RunAction[], action: RunAction) => actions.includes(action);
/** What 「남은 계획 고치기」 does (the key's title). */
export const AMEND_TITLE = "크리에이터를 다시 불러 남은 단계를 고친 새 판을 씁니다. 승인하면 이 일감의 남은 단계가 바뀝니다. 끝난 단계는 그대로이고, 이 일감은 그동안에도 계속 갑니다.";

function RunCard({ api, state, view, phone = PC_COMMAND, onOpen, onOpenCreator, onOpenDocument, onActed, onLine }: {
  api: Api; state: State; view: RunView; phone?: PhoneCommand; onOpen: (sessionId: string | null | undefined, itemId?: string) => void; onOpenCreator: (session: Session) => void; onOpenDocument: (artifactId: string) => void; onActed: () => void; onLine: (line: string | null) => void;
}) {
  const run = view.run;
  const calls = teamApi(api);
  const [busy, setBusy] = useState<string | null>(null);
  const act = (key: string, work: () => Promise<unknown>) => {
    setBusy(key); onLine(null);
    void work().then(() => onActed(), (reason) => onLine(errorLine(reason))).finally(() => setBusy(null));
  };
  const ended = run.steps.filter((step) => step.state === "verified" || step.state === "skipped").length;
  const person = run.steps.filter((step) => step.state === "waiting_person").length;
  const reply = run.steps.filter((step) => step.state === "waiting_external").length;
  const met = run.doneCriteria.filter((entry) => entry.state === "met").length;
  const current = view.current;
  const names = { session: (id: string) => state.sessions[id]?.purpose ?? null, document: (id: string) => state.artifacts[id]?.name ?? null };
  const openRef = (ref: EvidenceRef) => (ref.kind === "item" ? onOpen(ref.sessionId, ref.itemId) : ref.kind === "document" ? onOpenDocument(ref.artifactId) : undefined);
  // 0.5.8 51b: the step's decision is the card below (the same card as 지금 and the member's conversation: 회신 옴,
  // 원본 확인 턴, 다시 실행, the held request's and the limit's choices). The row keeps 건너뛰기 (it sends nothing).
  const stepKeys = (step: WorkflowStep) => {
    const actions = current?.stepId === step.id ? current.actions : [];
    const keys: ReactNode[] = [];
    if (can(actions, "skip") && !phone.phone) keys.push(<button key="skip" type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act(`skip:${step.id}`, () => calls.stepAction(run.id, step.id, "skip"))}>건너뛰기</button>);
    return keys;
  };
  const live = run.state !== "done" && run.state !== "cancelled";
  const pauseKey = live && phone.may(run.paused ? "decide" : "halt") ? (
    run.paused
      ? <button type="button" className="button small" data-run-resume="" disabled={Boolean(busy)} onClick={() => act("resume", () => cardsApi(api).resume(run.id).then(() => forgetCardReads()))}>{busy === "resume" ? "보내는 중…" : "이어 가기"}</button>
      : <button type="button" className="text-button small" data-run-pause="" disabled={Boolean(busy)} title="새 요청을 보내지 않고 세웁니다. 끝난 결과는 그대로입니다" onClick={() => act("pause", () => cardsApi(api).pause(run.id).then(() => forgetCardReads()))}>{busy === "pause" ? "보내는 중…" : "멈춤"}</button>
  ) : null;
  // 0.5.8 51f (B3): 「남은 계획 고치기」 — the creator called back for the running team (entrance amend); its new plan is
  // approved in its panel or on its card (0.5.8 55a: approving applies it to this run; finished steps stay).
  // 0.5.8 55a: on the phone the key is a text box doing the same (the creator called back with the person's line).
  const phoneAmend = live && phone.phone && phone.may("decide") ? <PhoneAmend api={api} runId={run.id} /> : null;
  const amendKey = live && !phone.phone ? (
    <button type="button" className="text-button small" data-run-amend="" disabled={Boolean(busy)} title={AMEND_TITLE}
      onClick={() => { setBusy("amend"); onLine(null); void calls.startReentry({ entrance: "amend", runId: run.id }).then((answer) => { onOpenCreator(answer.session); if (answer.problem) onLine(answer.problem); }, (reason) => onLine(errorLine(reason))).finally(() => setBusy(null)); }}>
      {busy === "amend" ? "여는 중…" : "남은 계획 고치기"}
    </button>
  ) : null;
  const tick = (criterion: DoneCriterion) => act(`tick:${criterion.id}`, () => calls.criterion(run.id, criterion.id, criterion.state === "met" ? "open" : "met"));
  return (
    <article className="ui-card team-run" aria-label={`일감 ${run.title}`}>
      <span className="ui-card-tags"><span className="team-badge">일감</span><StateWord state={runRowState(run.state)} />{run.paused ? <span data-run-paused="">멈춤</span> : null}{run.endedBy === "person" ? <span>사람이 마침</span> : null}</span>
      <span className="ui-card-title">{run.title}</span>
      <StatRow label="일감 현황">
        <Stat label="단계">{ended}/{run.steps.length}</Stat>
        <Stat label="사람 기다림" tone={person ? "attention" : undefined}>{person}</Stat>
        <Stat label="회신 기다림">{reply}</Stat>
        <Stat label="완료 기준">{met}/{run.doneCriteria.length}</Stat>
      </StatRow>
      <ol className="team-run-steps">
        {run.steps.map((step) => (
          <li key={step.id} data-step={step.id} data-state={step.state}>
            <StateMark state={heldStepRowState(step)} size={15} />
            <span className="team-run-step" title={`${step.role ?? "팀원"}: ${stepLine(step)}`}>
              <strong>{step.role ?? "팀원"}</strong> {stepLine(step)}{step.attempt > 1 ? <span className="team-muted"> ({step.attempt}번째)</span> : null}
              {step.waiting?.kind === "person" && step.waiting.budget?.cause === "usage" && untilWords(step.waiting.budget.until) ? <span className="team-muted" data-limit-until=""> · {untilWords(step.waiting.budget.until)}. 그때 저절로 이어집니다.</span> : null}
              {wasContinued(step.id) && step.state !== "waiting_person" ? <span className="team-muted" data-continued=""> · {CONTINUED}</span> : null}
            </span>
            <span className="team-keys">{stepKeys(step)}</span>
          </li>
        ))}
      </ol>
      <RunHands api={api} view={view} onOpenDocument={onOpenDocument} onActed={onActed} />
      {run.doneCriteria.length ? (
        <ul className="team-criteria" aria-label="완료 기준">
          {run.doneCriteria.map((criterion) => (
            <li key={criterion.id} data-state={criterion.state}>
              <label className="team-criterion">
                <input type="checkbox" checked={criterion.state === "met"} disabled={Boolean(busy) || !can(view.actions, "tick") || phone.phone} onChange={() => tick(criterion)} />
                <span>{criterion.text}</span>
              </label>
              <CriterionOpen state={state} run={run} criterion={criterion} onOpenDocument={onOpenDocument} />
              <span className="team-evidence">
                {criterion.evidence.length ? criterion.evidence.map((ref, index) => ref.kind === "item" || ref.kind === "document"
                  ? <button key={index} type="button" className="link small" onClick={() => openRef(ref)}>{evidenceLabel(ref, names)}</button>
                  : <span key={index} className="team-muted">{evidenceLabel(ref, names)}</span>)
                  : <span className="team-muted">{criterion.state === "unmet" ? "확인 단계가 아직 아니라고 했습니다" : "근거 없음"}</span>}
                {criterion.checkedBy === "person" ? <span className="team-muted">사람이 체크함</span> : criterion.checkedBy === "verify" ? <span className="team-muted">확인 단계가 체크함</span> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {run.journalProblem ? <p className="team-muted" role="status">{run.journalProblem}</p> : null}
      {view.pause ? <p className="run-pause-line" role="status" data-pause-line="">{view.pause.line} <span className="team-muted">답하기 · 회신 옴 · 원본 확인 턴 · 다시 실행: {PAUSED_REASON}</span></p> : null}
      <RunCards api={api} state={state} runId={run.id} withPause={false} onOpenSession={(session) => onOpen(session.id)} onOpenCreator={onOpenCreator} />
      <RunResultsBlock api={api} state={state} runId={run.id} onOpenDocument={onOpenDocument} />
      <RunLedger api={api} state={state} runId={run.id} />
      {/* 0.5.8 55c: 넘겨주는 글 만들기 · 보여 줄 한 장 — pages made by rule, saved as documents of the project. */}
      <RunSheetKeys api={api} runId={run.id} open={{ onOpenDocument }} />
      {/* 0.5.8 54b: 이 일에 대해 묻기 — one quiet key; a read-only conversation about this run (nothing waits for it). */}
      <AskBlock api={api} state={state} about={{ kind: "run", runId: run.id }} onOpenSession={(session) => onOpen(session.id)} />
      {phoneAmend}
      {(can(view.actions, "end") && !phone.phone) || pauseKey || amendKey ? (
        <span className="ui-card-foot">
          <span className="ui-card-foot-start">{run.endedAt ? `${when(run.endedAt)}에 끝남` : `${when(run.createdAt)}에 시작`}</span>
          <span className="team-keys">
            {amendKey}
            {pauseKey}
            {can(view.actions, "end") && !phone.phone ? <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act("end", () => calls.end(run.id))} title="완료 기준이 다 차지 않아도 이 일감을 여기서 마칩니다">여기까지</button> : null}
          </span>
        </span>
      ) : null}
    </article>
  );
}
