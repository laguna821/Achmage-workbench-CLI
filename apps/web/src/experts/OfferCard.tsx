import { useState } from "react";
import { PROVIDER_LABEL, type ProposalOffer, type ProposalSummary, type Session } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { readyRowState } from "../row-state.ts";
import { StateWord } from "../components/StateMark.tsx";
import { errorLine } from "../team/team-api.ts";
import { botsVersion, useProposal } from "../team/use-team.ts";
import { grantLines, outsideWarning, when } from "../team/team-words.ts";
import { expertsApi } from "./experts-api.ts";

// 제안 on the PC (plan D2): one card per open proposal that came from a case — what the messenger's message says, and
// never less: 제목, 왜 지금, 완료 목표, 참여 역할 (a lent expert named), the WHOLE grant in plain words with the same warning
// when it holds tools that can write outside, readiness, the open question, and where the message went. Actions:
// 계획 보기 (the creator's conversation with its plan beside it), 그대로 진행 → 메신저로 보내기 (the revision on screen),
// 보류. Approving happens ONLY in the plan panel, bound to the hash of the revision on screen there.

export const OPEN_PROPOSAL = new Set(["draft", "offered", "interviewing"]);

/** Where the proposal's messenger message stands, in a person's words. */
export function offerWords(offer: ProposalOffer | null | undefined): string {
  if (offer === undefined) return "메신저 기능 없음";
  if (offer === null) return "메신저로 보내는 제안이 아님";
  switch (offer.state) {
    case "none": return "아직 메신저로 보내지 않음";
    case "off": return "메신저로 받기가 꺼져 있음";
    case "waiting": return "계획이 준비되면 메신저로 보냄";
    case "held": return "메신저가 잠겨 있어 보류됨(열리면 보냄)";
    case "sent": return `메신저로 보냄${offer.at ? ` · ${when(offer.at)}` : ""}`;
    case "approved": return "승인됨";
    case "snoozed": return "보류(나중에 다시 알림)";
    case "closed": return "닫힘";
  }
}

export function OfferCard({ api, state, summary, finder, onOpenSession, onChanged }: {
  api: Api; state: State; summary: ProposalSummary; finder?: string | null;
  onOpenSession: (session: Session) => void; onChanged: () => void;
}) {
  const { data: view, reload } = useProposal(api, summary.id, botsVersion(state.pkm));
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const revision = view?.proposal.revisions.at(-1) ?? null;
  const creator = summary.creatorSessionId ? state.sessions[summary.creatorSessionId] : undefined;
  const offer = view ? view.offer : summary.offer;
  const act = (key: string, action: () => Promise<unknown>, said: string) => {
    setBusy(key); setLine(null);
    void action().then(() => { setLine(said); reload(); onChanged(); }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(null));
  };
  const expertName = (id: string) => Object.values(state.works).find((work) => work.expertHome?.expertId === id)?.title ?? "전문가";
  const open = revision?.openQuestions.filter((question) => !question.answer) ?? [];
  const missing = view?.readiness.filter((item) => !item.ok) ?? [];
  const sendable = Boolean(revision && revision.roles.length && offer && (offer.state === "none" || offer.state === "waiting"));
  const warning = revision ? outsideWarning(revision.grant) : null;
  return (
    <article className="ui-card expert-offer" data-offer={summary.id} data-offer-state={offer?.state ?? "none"} aria-label={`제안: ${summary.title}`}>
      <span className="ui-card-tags"><span>제안</span>{finder ? <span>전문가 「{finder}」가 찾은 사안에서</span> : null}<span data-offer-where="">{offerWords(offer)}</span>{revision ? <span>{view!.proposal.revisions.length}판</span> : null}</span>
      <h3 className="expert-case-title">{revision?.title || summary.title || "계획을 쓰는 중"}</h3>
      {!revision ? <p className="team-quiet-line">크리에이터가 사안의 근거를 확인하고 계획을 쓰는 중입니다.</p> : (
        <dl className="expert-facts expert-offer-facts">
          {revision.why ? <><dt>왜 지금</dt><dd>{revision.why}</dd></> : null}
          <dt>완료 목표</dt><dd>{revision.goal}</dd>
          <dt>참여 역할</dt><dd>{revision.roles.length ? revision.roles.map((role) => `${role.name}(${PROVIDER_LABEL[role.provider]}${role.expertId ? ` · 전문가 「${expertName(role.expertId)}」` : ""})`).join(", ") : "아직 정하지 않음"}</dd>
          <dt>허락 범위</dt><dd><ul className="team-plan-list plain">{grantLines(revision.grant).map((text) => <li key={text}>{text}</li>)}</ul>{warning ? <p className="team-line" role="note" data-grant-warning="">{warning}</p> : null}</dd>
          <dt>준비</dt><dd>{missing.length ? <ul className="team-plan-list plain">{missing.map((item) => <li key={item.id}><StateWord state={readyRowState(false)} /> {item.label}{item.fix ? ` — ${item.fix}` : ""}</li>)}</ul> : <StateWord state={readyRowState(true)} />}</dd>
          {open.length ? <><dt>정할 것</dt><dd>{open[0]!.text}{open[0]!.recommended ? ` (권장: ${open[0]!.recommended})` : ""}{open.length > 1 ? ` 외 ${open.length - 1}개` : ""}</dd></> : null}
        </dl>
      )}
      {line ? <p className="team-quiet-line" role="status">{line}</p> : null}
      <div className="expert-mission-keys">
        {creator ? <button type="button" className="button small primary" data-offer-key="plan" onClick={() => onOpenSession(creator)}>계획 보기</button> : null}
        {sendable ? <button type="button" className="button small" data-offer-key="send" disabled={Boolean(busy)} title="답하지 않은 질문은 정하지 않은 채로 메신저에 보냅니다. 승인은 메신저나 계획 옆에서만 합니다."
          onClick={() => act("send", () => expertsApi(api).sendOffer(summary.id, revision!.hash), "메신저로 보냈습니다.")}>{busy === "send" ? "보내는 중…" : "그대로 진행 → 메신저로 보내기"}</button> : null}
        <button type="button" className="text-button small" data-offer-key="snooze" disabled={Boolean(busy)} onClick={() => act("snooze", () => expertsApi(api).snoozeProposal(summary.id), "보류했습니다. 내일 다시 알립니다.")}>보류</button>
      </div>
    </article>
  );
}

/** Open proposals that came from a case (the cards), newest first; snoozed ones wait. */
export const caseProposals = (proposals: ProposalSummary[], now = Date.now()) =>
  proposals.filter((proposal) => proposal.caseId && OPEN_PROPOSAL.has(proposal.state) && !(proposal.snoozedUntil && proposal.snoozedUntil > now)).sort((a, b) => b.updatedAt - a.updatedAt);
