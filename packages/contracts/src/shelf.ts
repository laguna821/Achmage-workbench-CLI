// 0.6.3 D: 「문서」 (what a person needs: finished results, what the person brought or wrote) and 「AI 작업 산출물」 (files an
// AI made while working: plans, drafts, notes, hand-over files). Files never move: each document only says where it
// shows. A person's own choice always stands; rules (at the end of the turn that made a file) and the 「문서 정리…」
// command (from the stored records only, no model) never change it. A document without `shelf` shows in 문서.

export type ShelfPlace = "docs" | "work";

export type ShelfReason =
  | "person"
  | "person-made"
  | "asked-new"
  | "person-edited"
  | "handover-doc"
  | "work-folder"
  | "team-result"
  | "handed-over"
  | "no-evidence"
  | "not-handed-over";

/** Where a document shows, who decided it (the person, a rule, the sort command), why, when, and the conversation that made it. */
export type DocShelf = { place: ShelfPlace; by: "person" | "rule" | "sort"; reason: ShelfReason; at: number; sessionId?: string | null };

export const shelfPlace = (artifact: { shelf?: DocShelf | null }): ShelfPlace => artifact.shelf?.place ?? "docs";

export const SHELF_PLACE_LABEL: Record<ShelfPlace, string> = { docs: "문서", work: "AI 작업 산출물" };

export const SHELF_REASON_LABEL: Record<ShelfReason, string> = {
  person: "사람이 직접 옮김",
  "person-made": "사람이 넣거나 만든 문서",
  "asked-new": "「새 문서」로 요청해 만든 문서",
  "person-edited": "AI가 만들고 사람이 고친 문서",
  "handover-doc": "팀의 인계 문서",
  "work-folder": "작업용 폴더 안의 파일",
  "team-result": "팀 단계가 결과로 넘긴 문서",
  "handed-over": "AI가 답에서 건넨 문서",
  "no-evidence": "판별 근거 부족",
  "not-handed-over": "AI가 만들고 답에서 건네지 않음",
};

/** 「문서 정리…」's reach: every project, the projects in a folder (and its subfolders), or one project. */
export type DocSortScope = { kind: "all" } | { kind: "folder"; id: string } | { kind: "work"; id: string };

/** The documents one reason sends to one place (a group the person can send to the other place as a whole). */
export type DocSortGroup = { reason: ShelfReason; place: ShelfPlace; ids: string[] };

/**
 * What 「문서 정리…」 would do: per project how many go to 문서 and to AI 작업 산출물 (and how many lack evidence, which stay
 * in 문서), the groups by reason, the totals, and how many the person placed by hand (untouched).
 */
export type DocSortPreview = {
  works: { workId: string; title: string; docs: number; work: number; insufficient: number }[];
  groups: DocSortGroup[];
  total: { docs: number; work: number; insufficient: number };
  kept: number;
};

/** What a bulk clear of AI work files did, and what it left (open in a tab, used by a running request, refused). */
export type WorkFilesCleared = { done: number; skipped: { open: number; busy: number; refused: number } };
