import type { Artifact, DocSortGroup, DocSortPreview, ShelfPlace, ShelfReason } from "@workbench/contracts";
import { shelfOf, type ShelfEvidence } from "./doc-shelf.ts";

// 0.6.3 D 「문서 정리…」: the documents that piled up before (and any the rules placed) sorted by the same rules, from
// the stored records only (no model): the same records always give the same preview. Nothing moves until the person
// applies it, files never move, a person's own placement is never touched, and documents without evidence stay in 문서.

/** The reasons in the order the preview lists them. */
export const SORT_REASONS: ShelfReason[] = ["not-handed-over", "work-folder", "handover-doc", "handed-over", "team-result", "person-made", "asked-new", "person-edited", "no-evidence"];

/** Where each document would go and why (`kept`: placed by the person, left as it is). */
export function sortPlan(artifacts: Artifact[], evidence: (artifact: Artifact) => ShelfEvidence): { decided: { artifact: Artifact; place: ShelfPlace; reason: ShelfReason }[]; kept: Artifact[] } {
  const decided: { artifact: Artifact; place: ShelfPlace; reason: ShelfReason }[] = [];
  const kept: Artifact[] = [];
  for (const artifact of [...artifacts].sort((a, b) => a.id.localeCompare(b.id))) {
    if (artifact.removed || artifact.role === "project-note") continue;
    if (artifact.shelf?.by === "person") {
      kept.push(artifact);
      continue;
    }
    decided.push({ artifact, ...shelfOf(evidence(artifact)) });
  }
  return { decided, kept };
}

/** The preview: per project (by title), the groups by reason, the totals; the same records give the same preview. */
export function sortPreview(artifacts: Artifact[], evidence: (artifact: Artifact) => ShelfEvidence, title: (workId: string) => string): DocSortPreview {
  const { decided, kept } = sortPlan(artifacts, evidence);
  const works = new Map<string, { workId: string; title: string; docs: number; work: number; insufficient: number }>();
  const row = (workId: string) => {
    let entry = works.get(workId);
    if (!entry) works.set(workId, (entry = { workId, title: title(workId), docs: 0, work: 0, insufficient: 0 }));
    return entry;
  };
  const groups = new Map<ShelfReason, DocSortGroup>();
  for (const { artifact, place, reason } of decided) {
    const entry = row(artifact.workId);
    entry[place] += 1;
    if (reason === "no-evidence") entry.insufficient += 1;
    const group = groups.get(reason) ?? { reason, place, ids: [] };
    group.ids.push(artifact.id);
    groups.set(reason, group);
  }
  for (const artifact of kept) row(artifact.workId)[artifact.shelf!.place] += 1;
  const list = [...works.values()].sort((a, b) => a.title.localeCompare(b.title, "ko") || a.workId.localeCompare(b.workId));
  return {
    works: list,
    groups: SORT_REASONS.flatMap((reason) => (groups.has(reason) ? [groups.get(reason)!] : [])),
    total: list.reduce((sum, entry) => ({ docs: sum.docs + entry.docs, work: sum.work + entry.work, insufficient: sum.insufficient + entry.insufficient }), { docs: 0, work: 0, insufficient: 0 }),
    kept: kept.length,
  };
}
