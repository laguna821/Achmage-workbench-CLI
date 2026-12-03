import type { AmendPreview as Preview } from "@workbench/contracts";
import { AMEND_NARROWS_LINE, AMEND_WIDENS_LINE } from "@workbench/contracts";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import "./amend.css";

// 0.5.8 unit 55a (B3): what approving a re-entry's revision does to the running team, BY RULE (the gateway's preview, the
// same lines its card carries): 바뀌는 것 old → new per step (finished steps as 그대로), the plan's own lines, and — apart,
// marked 「허락 범위가 넓어집니다」 — every line the grant widens. Nothing here changes anything.

const KIND_WORD: Record<string, string> = { same: "그대로", finished: "끝남 · 그대로", added: "추가", removed: "빠짐", moved: "순서", instruction: "지시", member: "맡은 사람", kind: "종류" };

export function AmendPreviewBlock({ preview }: { preview: Preview }) {
  const { widening, narrowing } = preview.grant;
  return (
    <div className="amend-preview" data-amend-preview={preview.proposalId}>
      <div className="team-plan-block">
        <SectionLabel count={preview.changes.length || undefined}>바뀌는 것</SectionLabel>
        {preview.line ? <p className="amend-lead">{preview.line}</p> : null}
        {preview.changes.length ? (
          <ol className="amend-changes">
            {preview.changes.map((change, index) => (
              <li key={index} data-change={change.kind} data-in-flight={change.inFlight ? "" : undefined}>
                <span className="team-badge">{KIND_WORD[change.kind] ?? change.kind}</span>
                <span className="amend-change-line">{change.line}</span>
              </li>
            ))}
          </ol>
        ) : null}
        {preview.plan.length ? <ul className="amend-plan-lines">{preview.plan.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
        {preview.inFlight.length ? <p className="amend-note" data-amend-inflight="">지금 일하는 단계 {preview.inFlight.length}개({preview.inFlight.map((entry) => `${entry.seq}단계 「${entry.role}」`).join(", ")})는 승인한 뒤 한 장의 카드로 「그대로 끝내게 둔다 / 멈추고 새 계획대로」를 묻습니다.</p> : null}
      </div>
      {widening.length ? (
        <div className="amend-grant amend-widens" data-amend-widens="" role="note">
          <strong>{AMEND_WIDENS_LINE}</strong>
          <span className="amend-grant-lead">이 판을 승인하면 아래 {widening.length}줄이 함께 허락 범위에 들어갑니다(이 승인 하나로).</span>
          <ul>{widening.map((line) => <li key={line}>+ {line}</li>)}</ul>
        </div>
      ) : null}
      {narrowing.length ? (
        <div className="amend-grant amend-narrows" data-amend-narrows="">
          <strong>{AMEND_NARROWS_LINE}</strong>
          <ul>{narrowing.map((line) => <li key={line}>− {line}</li>)}</ul>
        </div>
      ) : null}
      {!widening.length && !narrowing.length ? <p className="amend-note" data-amend-grant-same="">허락 범위: 그대로</p> : null}
    </div>
  );
}
