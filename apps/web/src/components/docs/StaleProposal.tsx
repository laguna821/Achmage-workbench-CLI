import { useState } from "react";
import type { ProposalMergePreview } from "@workbench/contracts";
import { DiffView } from "./DiffView.tsx";

export function StaleProposal({ base, current, proposed, preview, save }: {
  base: string; current: string; proposed: string; preview: ProposalMergePreview;
  save: (choices: ("current" | "proposed")[]) => Promise<void>;
}) {
  const [choices, setChoices] = useState<Record<number, "current" | "proposed">>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const apply = async () => {
    setSaving(true);
    try { await save(preview.conflicts.map((_, index) => choices[index]!)); }
    catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  };
  return <section className="doc-merge">
    <h3>먼저 반영된 변경 · r{preview.revision}</h3>
    <DiffView before={base} after={current} beforeLabel="공통 기준판" afterLabel="현재 판" />
    <details><summary>두 번째 수정안</summary><DiffView before={base} after={proposed} beforeLabel="공통 기준판" afterLabel="수정안" /></details>
    {preview.conflicts.map((region, index) => <fieldset key={index}><legend>겹치는 부분 · 기준판 {region.start + 1}행</legend>
      {(["current", "proposed"] as const).map((side) => <label key={side}><input type="radio" name={`proposal-region-${index}`} checked={choices[index] === side} onChange={() => setChoices((prev) => ({ ...prev, [index]: side }))} />
        {side === "current" ? "먼저 반영한 내용" : "이번 수정안"}<pre>{region[side] || "(삭제)"}</pre></label>)}
    </fieldset>)}
    <details><summary>겹치지 않는 변경 미리보기</summary><DiffView before={current} after={preview.suggested} beforeLabel="현재 판" afterLabel="합친 판" /></details>
    <button type="button" className="button small primary" disabled={saving || preview.conflicts.some((_, i) => !choices[i])} onClick={() => void apply()}>대조한 변경 합치기</button>
    {problem && <p role="alert">{problem}</p>}
  </section>;
}
