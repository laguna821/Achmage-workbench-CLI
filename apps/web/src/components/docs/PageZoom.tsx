import { PAGE_ZOOMS, stepPageZoom } from "../../page-zoom.ts";
import { Icon } from "../Icon.tsx";

/** The size of a document's pages (page-zoom.ts): −, the size (맞춤 when fitted; pressing it fits again), +. At the bottom right, as the editors' own. */
export function PageZoomControl({ zoom, onZoom }: { zoom: number; onZoom: (next: number) => void }) {
  const smallest = zoom <= PAGE_ZOOMS[0], largest = zoom >= PAGE_ZOOMS[PAGE_ZOOMS.length - 1]!;
  return (
    <div className="page-zoom" role="group" aria-label="쪽 크기">
      <button type="button" onClick={() => onZoom(stepPageZoom(zoom, -1))} disabled={smallest} aria-label="축소" title="작게 (Ctrl + −, Ctrl + 휠)">−</button>
      <button type="button" className="page-zoom-value" onClick={() => onZoom(1)} aria-pressed={zoom === 1} title="창 폭에 맞추기 (Ctrl + 0)">{zoom === 1 ? "맞춤" : `${Math.round(zoom * 100)}%`}</button>
      <button type="button" onClick={() => onZoom(stepPageZoom(zoom, 1))} disabled={largest} aria-label="확대" title="크게 (Ctrl + +, Ctrl + 휠)"><Icon name="plus" size={14} /></button>
    </div>
  );
}
