import { useState } from "react";
import { isNoTeam, type PersonCard } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { errorLine } from "../team/team-api.ts";
import { useProposal } from "../team/use-team.ts";
import { expertsApi } from "../experts/experts-api.ts";

// 0.5.8 51g item 5: 「메신저로 보내기」 on a plan card. 51b let 지금 show a case-born proposal ONCE, as its 「작전지도 승인」
// card, and the 0.5.7 offer card with this key went with it. It is given back here as a QUIET action beside the card
// (not one of its choices: sending the plan to the messenger decides nothing — the approval there stays bound to the
// revision it shows, as in 0.5.7). Shown only when the offers module would send it now (a messenger proposal not sent
// yet) and only for the 판 the card shows.

export const PLAN_SEND_LABEL = "메신저로 보내기";
export const PLAN_SEND_TITLE = "이 판을 메신저로 보냅니다. 답하지 않은 질문은 정하지 않은 채로 갑니다. 승인은 메신저나 계획 옆에서 합니다.";

export function PlanSend({ api, card, version }: { api: Api; card: Pick<PersonCard, "kind" | "subject" | "basis">; version: number }) {
  const proposalId = card.kind === "plan_approval" ? card.subject.proposalId ?? null : null;
  const { data: view, reload } = useProposal(api, proposalId, version);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  if (!proposalId || !view) return null;
  const number = card.basis.documents[0]?.revision;
  const revision = view.proposal.revisions.at(-1) ?? null;
  const offer = view.offer;
  // The card's 판 is the current one; a messenger proposal not sent yet (as the 0.5.7 offer card's 「그대로 진행 → 메신저로 보내기」).
  const sendable = Boolean(revision && number === view.proposal.revisions.length && (revision.roles.length || isNoTeam(revision))
    && offer && (offer.state === "none" || offer.state === "waiting"));
  if (!sendable && !line) return null;
  const send = () => {
    setBusy(true); setLine(null);
    void expertsApi(api).sendOffer(proposalId, revision!.hash).then(
      () => { setLine("메신저로 보냈습니다."); reload(); },
      (reason) => setLine(errorLine(reason)),
    ).finally(() => setBusy(false));
  };
  return (
    <span className="plan-send" data-plan-send="">
      {sendable ? <button type="button" className="text-button small" data-offer-key="send" disabled={busy} title={PLAN_SEND_TITLE} onClick={send}>{busy ? "보내는 중…" : PLAN_SEND_LABEL}</button> : null}
      {line ? <span className="team-quiet-line" role="status"> {line}</span> : null}
    </span>
  );
}
