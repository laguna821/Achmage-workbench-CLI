import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { RunView, Session, Work } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { heldStepRowState, leadState, ROW_STATES, runRowState, stepRowState } from "../row-state.ts";
import { Icon } from "../components/Icon.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { InsideSection } from "../components/nav/InsideSection.tsx";
import { botsVersion, openProposal, useWorkTeam } from "./use-team.ts";
import { runLine } from "./team-words.ts";
import { LentExpert } from "../experts/LentExpert.tsx";
import { cardsApi } from "../cards/cards-api.ts";
import { forgetCardReads } from "../cards/use-cards.ts";
import { errorLine } from "./team-api.ts";
import { usePhoneCommand } from "../phone/phone-command.ts";

/** An older PC that kept the team to its own screen refused this phone (since 0.5.8 54c the team is on the phone too). */
export const PHONE_TEAM_OLD = "이 PC의 Workbench가 프로젝트 팀을 휴대폰에 열지 않았습니다. PC의 Workbench를 새 판으로 올리면 여기서도 보입니다.";
import "../cards/cards.css";
import "./team.css";

// Inside a project's list column (R2 "왼쪽 사이드 패널에 메뉴"): 팀, with 프로젝트 노트 · 대화 · 문서 · 웹. A member
// is one row with ONE state word (row-state.ts), a second muted line only when its step waits for the person, then
// the run's one line. No team yet: one quiet row 「팀 꾸리기」 (entrance B). A paired phone (0.5.8 54c): the same, without
// 팀 꾸리기 (it starts the creator's conversation at the PC) and with 멈춤 / 이어 가기 as its level allows.

export function TeamSection({ api, state, work, folded, onFold, visibleSessionId, onOpenSession, onStart, onKey, onOpenWork }: {
  api: Api | null;
  state: State;
  work: Work;
  folded: boolean;
  onFold: () => void;
  visibleSessionId: string | null;
  onOpenSession: (session: Session) => void;
  /** 팀 꾸리기 (entrance B); absent where the app cannot start one. */
  onStart?: (work: Work) => void;
  onKey: (event: ReactKeyboardEvent) => void;
  /** 0.5.7 D2: a lent expert's badge opens its page. */
  onOpenWork?: (work: Work) => void;
}) {
  // Not in a messenger's, an expert's or the expert creator's place (0.5.7 C4): no project team there.
  const place = Boolean(work.messengerHome || work.expertHome || work.creatorHome);
  const { data, status, error, reload } = useWorkTeam(api, place ? null : work.id, botsVersion(state.pkm));
  // 0.5.8 54c: on a paired phone the team is here too; making one (팀 꾸리기: the creator's conversation) stays at the PC.
  const command = usePhoneCommand(api);
  const start = command.phone ? undefined : onStart;
  if (place || status === "off" || (status === "loading" && !data)) return null;
  if (status === "pc") return <div className="nav-inside-empty team-pc">{PHONE_TEAM_OLD}</div>;
  const open = (sessionId: string | null | undefined) => { const session = sessionId ? state.sessions[sessionId] : undefined; if (session) onOpenSession(session); };
  const row = (key: string, label: string, mark: Parameters<typeof StateMark>[0]["state"], trail: string | null, act: () => void, extra?: { line?: string | null; current?: boolean; title?: string; member?: boolean; expertId?: string | null }) => (
    <div key={key} className={`side-row team-row${extra?.current ? " current" : ""}`} role="button" tabIndex={-1} data-list-row="" data-team-row={key} data-kind={extra?.member ? "team-member" : "team"}
      aria-current={extra?.current ? "page" : undefined} title={extra?.title ?? label}
      onClick={act} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); act(); } else onKey(event); }}>
      {mark || extra?.member ? <StateMark state={mark} size={15} className="side-row-icon" /> : <Icon name="layers" size={15} className="side-row-icon" />}
      <span className="side-row-label">{label}</span>
      {extra?.expertId ? <LentExpert state={state} expertId={extra.expertId} onOpenWork={onOpenWork} /> : null}
      <span className="side-row-trail">{trail && mark ? <span className={`row-state tone-${mark.tone}`}>{trail}</span> : trail ? <span className="row-state">{trail}</span> : null}</span>
      {extra?.line ? <span className="team-row-line">{extra.line}</span> : null}
    </div>
  );

  if (status === "error" && !data) {
    return (
      <div className="nav-inside-empty team-error" role="status">
        팀을 읽지 못했습니다. <button type="button" className="link small" onClick={reload}>다시 읽기</button>
      </div>
    );
  }
  const team = data?.team ?? null;
  const proposal = data ? openProposal(data.proposals) : null;
  if (!team) {
    // Being made (approved, provisioning): the creator's conversation shows the progress.
    if (data?.making) {
      const creator = data.making.proposal.creatorSessionId;
      const stuck = data.making.provision?.state === "needs_person";
      return <div className="team-quiet">{row("making", "팀 만드는 중", stuck ? ROW_STATES.attention : ROW_STATES.running, stuck ? "확인 필요" : null, () => open(creator), { title: "팀을 만드는 과정을 작전지도 옆에서 봅니다" })}</div>;
    }
    const creator = proposal?.creatorSessionId ?? null;
    // A phone opens a creator's conversation that exists (to read the plan), but starts none.
    if (!start && !(creator && state.sessions[creator])) return null;
    return (
      <div className="team-quiet">
        {row("start", "팀 꾸리기", null, proposal ? `작전지도 ${proposal.revisions ? `${proposal.revisions}판` : "준비 중"}` : null,
          () => (creator && state.sessions[creator] ? open(creator) : start?.(work)),
          { title: proposal ? "작전지도를 만드는 대화 열기" : "팀 꾸리기: 이 프로젝트를 먼저 읽고 작전지도를 만듭니다" })}
      </div>
    );
  }
  const run = data?.run ?? null;
  const members = team.members.filter((member) => member.state === "active");
  const words = new Map(run?.members.map((member) => [member.memberId, member]) ?? []);
  const stateOfMember = (id: string) => {
    const word = words.get(id);
    const step = word?.stepId ? run?.run.steps.find(entry => entry.id === word.stepId) : undefined;
    return step ? heldStepRowState(step) : stepRowState(word?.state);
  };
  const lead = leadState(members, member => stateOfMember(member.id))?.state ?? runRowState(run?.run.state);
  const here = folded && members.some((member) => member.sessionId === visibleSessionId);
  return (
    <InsideSection id="team" label="팀" count={members.length} folded={folded} here={here} lead={lead && lead.id !== "done" && lead.id !== "queued" ? lead : null}
      onFold={onFold} addLabel={start ? "팀 꾸리기 (작전지도부터)" : ""} onAdd={() => start?.(work)} empty="팀원이 없습니다.">
      {members.length || run ? (
        <>
          {members.map((member) => {
            const word = words.get(member.id);
            const step = word?.stepId ? run?.run.steps.find((entry) => entry.id === word.stepId) : undefined;
            // 0.5.7 F1: a step held by a limit says so (never "작업 중").
            const mark = stateOfMember(member.id);
            // An ended run asks nothing any more, whatever its last step still records.
            const ended = run?.run.state === "done" || run?.run.state === "cancelled" || run?.run.state === "failed";
            const waiting = !ended && step?.state === "waiting_person" && step.waiting?.kind === "person" ? step.waiting.question : null;
            return row(member.id, member.name, mark, mark?.word ?? null, () => open(member.sessionId), {
              line: waiting, current: member.sessionId === visibleSessionId, member: true, expertId: member.expertId,
              title: `${member.name}${mark ? `: ${mark.word}` : ""}${step ? `\n${step.instruction}` : ""}`,
            });
          })}
          {run ? <div className="team-run-line" title={`일감: ${run.run.title}`}>{runLine(run.run)}</div> : null}
          {run && api && run.run.state !== "done" && run.run.state !== "cancelled" && command.may(run.run.paused ? "decide" : "halt") ? <PauseKey api={api} view={run} onDone={reload} /> : null}
        </>
      ) : null}
      {status === "error" && error ? <div className="nav-inside-empty" role="status">{error}</div> : null}
    </InsideSection>
  );
}

/** The small badge a team member's (팀원) or the creator's (작전지도) conversation carries in 대화. */
export function RoleBadge({ session }: { session: Session }) {
  // 0.5.7 C4: an expert's conversation (its desk, a mission's run) wherever conversations are listed.
  if (session.expert && !session.creator) return <span className="team-badge expert-badge" title={session.expert.missionId ? "전문가의 상시 임무 대화" : "전문가의 대화"}>전문가</span>;
  // The expert creator's conversation (its purpose is the gateway's 「전문가 만들기…」) writes a 전문가 계획.
  if (session.creator && session.purpose.startsWith("전문가 만들기")) return <span className="team-badge" title="전문가 계획을 만드는 대화">전문가 계획</span>;
  if (session.creator) return <span className="team-badge" title="작전지도를 만드는 대화">작전지도</span>;
  if (session.teamMember) return <span className="team-badge" title={`프로젝트 팀의 팀원: ${session.purpose}`}>팀원</span>;
  return null;
}

/**
 * 0.5.8 B5: 「멈춤」 / 「이어 가기」 for the team's run, in the list column. A passage, never a question: paused, the run
 * sends nothing new; the line says what stays as it is (the gateway's `pause.line`).
 */
function PauseKey({ api, view, onDone }: { api: Api; view: RunView; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const paused = Boolean(view.run.paused);
  const press = () => {
    setBusy(true); setLine(null);
    void (paused ? cardsApi(api).resume(view.run.id) : cardsApi(api).pause(view.run.id)).then(() => { forgetCardReads(); onDone(); }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(false));
  };
  return (
    <div className="team-pause" data-team-pause={paused ? "paused" : "running"}>
      {paused && view.pause ? <div className="team-run-line team-pause-line" role="status">{view.pause.line}</div> : null}
      <button type="button" className={paused ? "button small team-pause-key" : "text-button small team-pause-key"} disabled={busy} onClick={press}
        title={paused ? "멈춘 자리에서 이어 갑니다" : "새 요청을 보내지 않고 세웁니다. 끝난 결과는 그대로입니다"}>{busy ? "보내는 중…" : paused ? "이어 가기" : "멈춤"}</button>
      {line ? <div className="team-run-line team-line" role="alert">{line}</div> : null}
    </div>
  );
}
