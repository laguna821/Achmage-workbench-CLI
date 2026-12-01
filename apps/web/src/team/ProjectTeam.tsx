import { useState, type ReactNode } from "react";
import type { DoneCriterion, EvidenceRef, RunAction, RunView, Session, Work, WorkflowStep } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { grantRowState, heldStepRowState, runRowState, stepRowState } from "../row-state.ts";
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
import { AuditSheet } from "../experts/AuditSheet.tsx";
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
  const [confirm, setConfirm] = useState<"disband" | "revoke" | null>(null);
  const [record, setRecord] = useState(false);
  if (status === "off" || status === "loading" || !data) {
    return status === "error" ? <section className="pn-block team-page" aria-label="프로젝트 팀"><SectionLabel>프로젝트 팀</SectionLabel><p className="pn-empty" role="status">{error} <button type="button" className="link small" onClick={reload}>다시 읽기</button></p></section> : null;
  }
  if (status === "pc") return <section className="pn-block team-page" aria-label="프로젝트 팀"><SectionLabel>프로젝트 팀</SectionLabel><p className="pn-empty">프로젝트 팀은 PC에서 봅니다.</p></section>;
  const { team, run } = data;
  if (!team) return data.disbanded ? <section className="pn-block team-page" aria-label="프로젝트 팀"><SectionLabel>프로젝트 팀</SectionLabel><p className="pn-empty">{`팀을 ${when(data.disbanded.disbandedAt ?? data.disbanded.updatedAt)}에 해산했습니다. 팀원 대화와 노트, 업무일지는 그대로 있습니다.`}</p></section> : null;
  const open = (sessionId: string | null | undefined, itemId?: string) => { const session = sessionId ? state.sessions[sessionId] : undefined; if (session) onOpenSession(session, itemId ?? null); };
  const creator = data.proposals.find((entry) => entry.id === team.proposalId)?.creatorSessionId ?? null;
  const act = (work: Promise<unknown>) => { setLine(null); void work.then(() => reload(), (reason) => setLine(errorLine(reason))); };
  const calls = teamApi(api);
  const members = team.members.filter((member) => member.state === "active");
  const words = new Map(run?.members.map((member) => [member.memberId, member]) ?? []);
  const steps = run?.run.steps ?? [];
  const now = steps.find((step) => !["verified", "skipped", "pending"].includes(step.state)) ?? null;
  const proposal = data.proposals.find((entry) => entry.id === team.proposalId);
  return (
    <section className="pn-block team-page" aria-label="프로젝트 팀">
      <SectionLabel action={creator && state.sessions[creator] ? <button type="button" className="link small" onClick={() => open(creator)}>작전지도 보기</button> : null}>프로젝트 팀</SectionLabel>
      <Bento label="팀과 일감" max={3}>
        <article className="ui-card team-tile" aria-label="팀원">
          <span className="ui-card-tags"><span className="team-badge">팀원 {members.length}</span>{team.state === "paused" ? <span>멈춤</span> : null}</span>
          <span className="ui-card-title">{now ? `지금: ${now.role ?? "팀원"}` : run?.run.state === "done" ? "일감을 마쳤습니다" : "지금 하는 일"}</span>
          <span className="ui-card-more">
            {members.map((member) => {
              const word = words.get(member.id);
              return (
                <span key={member.id} className="team-member-row">
                  <button type="button" className="team-member-line" onClick={() => open(member.sessionId)} title={`${member.name} 대화 열기`}>
                    <EngineMark provider={member.provider} size={14} />
                    <span className="team-member-name">{member.name}</span>
                    <StateWord state={(() => { const step = word?.stepId ? steps.find((entry) => entry.id === word.stepId) : undefined; return step ? heldStepRowState(step) : stepRowState(word?.state ?? null); })()} />
                  </button>
                  {member.expertId ? <LentExpert state={state} expertId={member.expertId} onOpenWork={onOpenWork} /> : null}
                </span>
              );
            })}
          </span>
          <span className="ui-card-foot">
            <span className="ui-card-foot-start">{proposal?.revisions ? `작전지도 ${proposal.revisions}판` : "작전지도"}</span>
            <span><button type="button" className="text-button small" onClick={() => setConfirm("disband")}>팀 해산</button></span>
          </span>
        </article>
        {run ? <BentoCell span={2}><RunCard api={api} state={state} view={run} onOpen={open} onOpenDocument={onOpenDocument} onActed={reload} onLine={setLine} /></BentoCell> : (
          <BentoCell span={2}><article className="ui-card"><span className="ui-card-title">일감이 아직 없습니다</span><span className="ui-card-text">팀을 만들면서 첫 단계를 보내지 못했습니다. 작전지도 대화에서 확인해 주세요.</span></article></BentoCell>
        )}
        {data.grant ? <BentoCell span={3}><GrantCard data={data} onPause={() => act(calls.grantAction(data.grant!.id, data.grant!.state === "paused" ? "resume" : "pause"))} onRevoke={() => setConfirm("revoke")} onRecord={() => setRecord(true)} /></BentoCell> : null}
      </Bento>
      {line ? <p className="team-line" role="alert">{line}</p> : null}
      {confirm === "disband" ? (
        <ConfirmDialog title="팀을 해산할까요?" confirmLabel="팀 해산" busyLabel="해산하는 중…"
          lines={["팀원에게 더는 일을 보내지 않고, 허락 범위를 끄고, 팀원 대화의 예약을 멈춥니다.", "프로젝트, 노트, 작전지도, 업무일지, 팀원 대화는 그대로 남습니다."]}
          onConfirm={() => calls.disband(team.id).then(() => reload())} onClose={() => setConfirm(null)} />
      ) : confirm === "revoke" && data.grant ? (
        <ConfirmDialog title="허락 범위를 거둘까요?" confirmLabel="거두기" busyLabel="거두는 중…"
          lines={["거두면 팀원은 이 범위로 묻지 않고 하던 일을 더는 하지 못합니다. 다시 켤 수 없습니다.", "팀원 대화와 일감, 업무일지는 그대로 남습니다."]}
          onConfirm={() => calls.grantAction(data.grant!.id, "revoke").then(() => reload())} onClose={() => setConfirm(null)} />
      ) : null}
      {record && data.grant ? <AuditSheet api={api} state={state} title="프로젝트 팀의 허락 범위" grantIds={[data.grant.id]} onClose={() => setRecord(false)} /> : null}
    </section>
  );
}

function GrantCard({ data, onPause, onRevoke, onRecord }: { data: WorkTeam; onPause: () => void; onRevoke: () => void; onRecord: () => void }) {
  const grant = data.grant!;
  const mark = grantRowState(grant.state);
  const ended = grant.state === "revoked" || grant.state === "expired" || grant.state === "exhausted";
  return (
      <article className="ui-card team-grant" aria-label="허락 범위">
        <span className="ui-card-tags"><span>허락 범위</span><StateWord state={mark} />{grant.revision > 1 ? <span>{grant.revision}판</span> : null}</span>
        <ul className="team-plan-list plain">{grantLines(grant).map((entry) => <li key={entry}>{entry}</li>)}</ul>
        {outsideWarning(grant) ? <p className="team-line" role="note" data-grant-warning="">{outsideWarning(grant)}</p> : null}
        <span className="ui-card-foot">
          <span className="ui-card-foot-start">{when(grant.updatedAt)}에 바뀜 · <button type="button" className="link small" data-grant-record="" onClick={onRecord}>기록 보기</button></span>
          {ended ? <span /> : (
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

function RunCard({ api, state, view, onOpen, onOpenDocument, onActed, onLine }: {
  api: Api; state: State; view: RunView; onOpen: (sessionId: string | null | undefined, itemId?: string) => void; onOpenDocument: (artifactId: string) => void; onActed: () => void; onLine: (line: string | null) => void;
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
  const stepKeys = (step: WorkflowStep) => {
    const actions = current?.stepId === step.id ? current.actions : [];
    const keys: ReactNode[] = [];
    if (step.state === "waiting_external" && can(actions, "arrived")) keys.push(<button key="arrived" type="button" className="button small" disabled={Boolean(busy)} onClick={() => act(`arrived:${step.id}`, () => calls.arrived(run.id, step.id, ""))}>{busy === `arrived:${step.id}` ? "보내는 중…" : "회신 옴"}</button>);
    if (step.state === "waiting_person" && can(actions, "answer")) keys.push(<button key="answer" type="button" className="button small" onClick={() => onOpen(step.sessionId)} title="팀원 대화에서 정합니다">정하기</button>);
    if (step.state === "needs_check") {
      if (can(actions, "check_turn")) keys.push(<button key="check" type="button" className="button small" disabled={Boolean(busy) || Boolean(step.checking)} onClick={() => act(`check:${step.id}`, () => calls.stepAction(run.id, step.id, "check"))}>{step.checking ? "확인하는 중" : "원본 확인 턴"}</button>);
      if (can(actions, "retry")) keys.push(<button key="retry" type="button" className="button small" disabled={Boolean(busy)} onClick={() => act(`retry:${step.id}`, () => calls.stepAction(run.id, step.id, "retry"))}>다시 실행</button>);
    }
    if (can(actions, "skip")) keys.push(<button key="skip" type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act(`skip:${step.id}`, () => calls.stepAction(run.id, step.id, "skip"))}>건너뛰기</button>);
    return keys;
  };
  const tick = (criterion: DoneCriterion) => act(`tick:${criterion.id}`, () => calls.criterion(run.id, criterion.id, criterion.state === "met" ? "open" : "met"));
  return (
    <article className="ui-card team-run" aria-label={`일감 ${run.title}`}>
      <span className="ui-card-tags"><span className="team-badge">일감</span><StateWord state={runRowState(run.state)} />{run.endedBy === "person" ? <span>사람이 마침</span> : null}</span>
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
      {run.doneCriteria.length ? (
        <ul className="team-criteria" aria-label="완료 기준">
          {run.doneCriteria.map((criterion) => (
            <li key={criterion.id} data-state={criterion.state}>
              <label className="team-criterion">
                <input type="checkbox" checked={criterion.state === "met"} disabled={Boolean(busy) || !can(view.actions, "tick")} onChange={() => tick(criterion)} />
                <span>{criterion.text}</span>
              </label>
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
      {can(view.actions, "end") ? (
        <span className="ui-card-foot">
          <span className="ui-card-foot-start">{run.endedAt ? `${when(run.endedAt)}에 끝남` : `${when(run.createdAt)}에 시작`}</span>
          <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act("end", () => calls.end(run.id))} title="완료 기준이 다 차지 않아도 이 일감을 여기서 마칩니다">여기까지</button>
        </span>
      ) : null}
    </article>
  );
}
