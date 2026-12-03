import { useState } from "react";
import type { AmendPreview, PriorResultReview } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { saveBlobAs } from "../mobile-platform.ts";

function ResultRow({ result, save, open, api }: {
  result: PriorResultReview; save?: (choice: "keep" | "revise", reason: string) => Promise<void>; open: (id: string) => void; api: Api;
}) {
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const download = async () => {
    if (!result.artifactId || result.revision === null) return;
    setPending(true); setError("");
    try {
      const bytes = await api.raw(result.artifactId, result.revision);
      saveBlobAs(new Blob([bytes]), result.path?.split(/[\\/]/).pop() || "결과");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setPending(false); }
  };
  const decide = async (choice: "keep" | "revise") => {
    if (!save) return;
    setPending(true);
    try { await save(choice, reason); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setPending(false); }
  };
  return <li>
    <strong>{{ affected: "다시 볼 곳", unknown: "아직 모름", unchanged: "기록상 변경 없음" }[result.state]}</strong>
    {" · "}{result.path ?? `${result.seq}단계 결과`}{result.revision != null ? ` · r${result.revision}` : ""} · {result.attempt}번째 시도
    <p>{result.reasons.join(" / ")}</p>
    <details><summary>당시 판과 결과 해시</summary>작전지도 <code>{result.planHash ?? "모름"}</code><br />SHA-256 <code>{result.sha256 ?? "모름"}</code></details>
    {result.artifactId && result.revision !== null && <button type="button" className="link small" disabled={pending} onClick={() => void download()}>당시 결과 r{result.revision} 내려받기</button>}
    {result.artifactId && <button type="button" className="link small" onClick={() => open(result.artifactId!)}>현재 결과 문서 열기</button>}
    {result.decision ? <p>내 판단 · {result.decision.choice === "keep" ? "그대로 사용" : "필요한 부분 수정"} · {result.decision.reason}</p> :
      save && result.state !== "unchanged" && <div>
        <input aria-label="결과를 그대로 쓰거나 고칠 이유" maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} />
        <button type="button" disabled={pending || !reason.trim()} onClick={() => void decide("keep")}>그대로 사용</button>
        <button type="button" disabled={pending || !reason.trim()} onClick={() => void decide("revise")}>고칠 부분 남기기</button>
      </div>}
    {error && <p role="alert">{error}</p>}
  </li>;
}

export function ResultReview({ preview, api, canWrite, update, open }: {
  preview: AmendPreview; api: Api; canWrite: boolean; update: (next: AmendPreview) => void; open: (id: string) => void;
}) {
  if (!preview.results?.length) return null;
  const approved = canWrite && (preview.state === "applied" || preview.state === "kept");
  return <section className="team-plan-block"><h3>이전 결과와 바뀐 전제</h3><ul>{preview.results.map((result) =>
    <ResultRow key={result.id} result={result} open={open} api={api} save={approved ? async (choice, reason) =>
      update(await api.request<AmendPreview>("POST", `/api/bots/amend/proposals/${encodeURIComponent(preview.proposalId)}/results/${encodeURIComponent(result.id)}`, { choice, reason, hash: preview.hash })) : undefined} />)}</ul></section>;
}
