import { useCallback, useEffect, useState } from "react";

// 0.5.7 (qol-tabs): the size of a document's pages shown as pictures (a PDF, a Hangul or Word / PowerPoint
// document in 쪽 보기). 1 is "맞춤": the width the page took before (fitted to the tab, up to its usual
// width); the other steps make it smaller or larger than that. Kept per document on this device, so a tab
// opened again, after a reload or the next day, shows its pages at the size they were read at.

export const PAGE_ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;
const KEY = "workbench.pageZoom.v1";
/** The documents remembered (the most recently zoomed); an older one goes back to 맞춤. */
const KEEP = 200;

type Kept = Record<string, { zoom: number; at: number }>;
const readAll = (): Kept => {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Kept : {};
  } catch { return {}; }
};
const known = (zoom: unknown): zoom is number => typeof zoom === "number" && (PAGE_ZOOMS as readonly number[]).includes(zoom);

export function readPageZoom(id: string): number {
  const zoom = readAll()[id]?.zoom;
  return known(zoom) ? zoom : 1;
}

export function keepPageZoom(id: string, zoom: number) {
  const all = readAll();
  if (zoom === 1) delete all[id];
  else all[id] = { zoom, at: Date.now() };
  const kept = Object.entries(all).filter(([, entry]) => known(entry?.zoom)).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP);
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept))); } catch { /* storage full or off: the size is not kept */ }
}

/** One step larger (1) or smaller (-1), within the steps. */
export function stepPageZoom(zoom: number, direction: 1 | -1): number {
  if (direction > 0) return PAGE_ZOOMS.find((step) => step > zoom + 1e-6) ?? PAGE_ZOOMS[PAGE_ZOOMS.length - 1]!;
  return [...PAGE_ZOOMS].reverse().find((step) => step < zoom - 1e-6) ?? PAGE_ZOOMS[0];
}

/** Ctrl (⌘) with + / = (larger), − (smaller) or 0 (맞춤): what the key asks, or null for any other key. */
export function pageZoomKey(event: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "key" | "code">): 1 | -1 | 0 | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  if (event.key === "+" || event.key === "=" || event.code === "NumpadAdd") return 1;
  if (event.key === "-" || event.key === "_" || event.code === "NumpadSubtract") return -1;
  if (event.key === "0" || event.code === "Digit0" || event.code === "Numpad0") return 0;
  return null;
}

/** The zoom of one document's pages, kept. */
export function usePageZoom(id: string): [number, (next: number) => void] {
  const [zoom, setZoom] = useState(() => readPageZoom(id));
  useEffect(() => setZoom(readPageZoom(id)), [id]);
  const set = useCallback((next: number) => { setZoom(next); keepPageZoom(id, next); }, [id]);
  return [zoom, set];
}
