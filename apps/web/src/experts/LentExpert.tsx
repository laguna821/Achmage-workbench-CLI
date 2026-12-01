import type { Work } from "@workbench/contracts";
import type { State } from "../state.ts";

// 0.5.7 D2: an expert lent to a project team — the member's row and the team tile name it (badge + name); pressing it
// opens the expert's page (its place's project view). Stops the press from reaching the member's own row.

export const expertWork = (state: State, expertId: string): Work | null => Object.values(state.works).find((work) => work.expertHome?.expertId === expertId) ?? null;

export function LentExpert({ state, expertId, onOpenWork }: { state: State; expertId: string; onOpenWork?: (work: Work) => void }) {
  const work = expertWork(state, expertId);
  const name = work?.title ?? "전문가";
  return (
    <button type="button" className="team-badge expert-lent" data-lent-expert={expertId} title={`빌려 온 전문가 「${name}」 — 전문가 화면 열기`}
      disabled={!work || !onOpenWork} onClick={(event) => { event.stopPropagation(); if (work) onOpenWork?.(work); }} onKeyDown={(event) => event.stopPropagation()}>
      전문가 「{name}」
    </button>
  );
}
