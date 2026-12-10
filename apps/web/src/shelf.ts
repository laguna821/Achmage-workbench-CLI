import { useSyncExternalStore } from "react";
import { shelfPlace, type Artifact, type ShelfPlace } from "@workbench/contracts";

// 0.6.3 D: 「문서」 (what a person needs) and 「AI 작업 산출물」 (files an AI made while working). The gateway says where each
// document shows (Artifact.shelf; absent: 문서). 보기 › 「나누지 않고 모두 문서로 보기」 puts everything back in 문서.

const KEY = "workbench.docs.split";
const listeners = new Set<() => void>();

/** Whether documents and AI work files show apart (on unless the person chose to see everything as 문서). */
export function docsSplit(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function setDocsSplit(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // A window without storage keeps the default.
  }
  for (const listener of listeners) listener();
}

export function useDocsSplit(): boolean {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, docsSplit, () => true);
}

/** Which documents a list shows: 문서, AI 작업 산출물 or both. */
export type DocsShown = ShelfPlace | "all";

/** Whether a document shows in a list of `shown` (with the split off, 문서 shows everything and 산출물 nothing). */
export function inShown(artifact: Pick<Artifact, "shelf">, shown: DocsShown, split = docsSplit()): boolean {
  if (shown === "all") return true;
  if (!split) return shown === "docs";
  return shelfPlace(artifact) === shown;
}

export const DOCS_SHOWN_OPTIONS: { value: DocsShown; label: string }[] = [
  { value: "docs", label: "문서" },
  { value: "work", label: "AI 작업 산출물" },
  { value: "all", label: "전체" },
];
