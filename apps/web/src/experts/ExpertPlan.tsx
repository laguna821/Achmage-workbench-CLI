import { PROVIDER_LABEL, TALK_FREQUENCY_LABEL, type ExpertDraft, type ProposalRevision } from "@workbench/contracts";
import type { State } from "../state.ts";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { when } from "../team/team-words.ts";
import { AUTONOMY_WORD, MIN_IMPACT_WORD, WAKE_WORD, watchWords, whenWords } from "./expert-words.ts";

// The expert plan's own sections inside the creator's live plan (team/PlanPanel.tsx: the SAME surface as the team's
// creator — head, what was understood, 정할 것, readiness, approve by the shown revision's hash, provisioning). Here
// only what differs for `new_expert`: 맡는 일 (name, engine, skills), each standing mission with the seven things in
// words, and the role note's first lines. Never an id or JSON.

export const EXPERT_PLAN_TITLE = "전문가 계획";

export function ExpertPlanSections({ revision, state, expertName }: { revision: ProposalRevision; state: State; expertName?: (id: string) => string | null }) {
  const expert = revision.expert as ExpertDraft | undefined;
  if (!expert) return <p className="team-quiet-line">전문가가 아직 정해지지 않았습니다.</p>;
  const more = Boolean(expert.expertId);
  const roleLines = expert.role.trim().split("\n").filter((line) => line.trim());
  return (
    <>
      <div className="team-plan-block" data-plan-section="맡는 일">
        <SectionLabel>맡는 일</SectionLabel>
        {more ? <p className="team-plan-goal">있는 전문가 「{expertName?.(expert.expertId!) ?? expert.name ?? "전문가"}」에게 상시 임무를 더합니다. 이름, 역할 노트, 엔진은 그대로입니다.</p> : (
          <dl className="expert-facts">
            <dt>이름</dt><dd><strong>{expert.name}</strong></dd>
            <dt>맡는 일</dt><dd>{expert.keeps}</dd>
            <dt>엔진</dt><dd>{expert.provider ? PROVIDER_LABEL[expert.provider] : "기본 엔진"}{expert.model ? ` · ${expert.model}` : ""}</dd>
            <dt>스킬</dt><dd>{expert.skills.length ? expert.skills.join(", ") : "없음"}</dd>
            <dt>먼저 말 거는 빈도</dt><dd data-plan-talk-frequency="">{TALK_FREQUENCY_LABEL[expert.talkFrequency ?? "on_call"]}{expert.talkFrequency ? "" : " (정하지 않으면 부를 때만)"} · 답하지 않은 이야깃거리는 사흘 뒤 사라집니다</dd>
          </dl>
        )}
      </div>
      <div className="team-plan-block" data-plan-section="상시 임무">
        <SectionLabel count={expert.missions.length}>상시 임무</SectionLabel>
        <ol className="expert-plan-missions">
          {expert.missions.map((mission, index) => (
            <li key={index}>
              <p className="team-plan-goal">{mission.purpose}</p>
              <dl className="expert-facts">
                <dt>읽는 자료</dt><dd>{mission.sources?.length ? mission.sources.map((source) => watchWords(source, state.works)).join(", ") : "부탁받은 것만"}</dd>
                <dt>깨어나는 때</dt><dd>{(mission.wakeOn ?? []).map((wake) => (wake === "schedule" && mission.schedule ? `예약(${whenWords(mission.schedule.when)})` : WAKE_WORD[wake])).join(", ")}</dd>
                <dt>알리는 기준</dt><dd>영향 {MIN_IMPACT_WORD[mission.notifyWhen?.minImpact ?? "medium"]}{mission.notifyWhen?.note ? ` · ${mission.notifyWhen.note}` : ""}</dd>
                <dt>스스로 하는 범위</dt><dd>{AUTONOMY_WORD[mission.autonomy ?? "read_only"]}</dd>
                <dt>참여 프로젝트</dt><dd>{mission.projects?.length ? mission.projects.map((id) => state.works[id]?.title ?? "찾지 못한 프로젝트").join(", ") : "정하지 않음"}</dd>
                <dt>다시 검토할 때</dt><dd>{mission.reviewAt ? when(mission.reviewAt) : "정하지 않음"}</dd>
                {mission.schedule ? <><dt>예약</dt><dd>{mission.schedule.on ? "켜고 시작(준비가 다 됐을 때만)" : "꺼 두고 시작 — 전문가 화면에서 켭니다"}</dd></> : null}
              </dl>
            </li>
          ))}
        </ol>
      </div>
      {!more ? (
        <div className="team-plan-block" data-plan-section="역할 노트 미리보기">
          <SectionLabel>역할 노트 미리보기</SectionLabel>
          <div className="expert-role-text expert-role-preview">{roleLines.slice(0, 10).map((line, index) => <p key={index} className={/^#/.test(line) ? "expert-role-heading" : undefined}>{line.replace(/^#+\s*/, "")}</p>)}{roleLines.length > 10 ? <p className="team-muted">…{roleLines.length - 10}줄 더</p> : null}</div>
        </div>
      ) : null}
    </>
  );
}

/** A plan with a within-grant mission shows the grant; otherwise one line says the narrow default holds. */
export const expertNeedsGrant = (revision: ProposalRevision) => Boolean(revision.expert?.missions.some((mission) => mission.autonomy === "within_grant"));
