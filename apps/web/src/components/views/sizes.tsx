import { useCallback, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { CARD_WIDTH, COLUMN_WIDTH, type BoardWidth, type HomeView, type PictureHeight } from "@workbench/contracts";

// 0.5.7 (크기): how big things are in a view, kept in the view — a card grid's card width (작게 · 보통 ·
// 크게 · 아주 크게 and, finer, a slider), how tall a card's picture or page preview is (글만 · 낮게 ·
// 보통 · 높게), a board's column width (좁게 · 보통 · 넓게), and a table's column widths (the line
// between two heads, dragged; double-click fits it to what it holds; Alt+←/→ from the keyboard).

export const CARD_STEP_LABELS = ["작게", "보통", "크게", "아주 크게"] as const;
export const PICTURE_LABELS: { id: PictureHeight | "normal"; label: string }[] = [
  { id: "none", label: "글만" },
  { id: "low", label: "낮게" },
  { id: "normal", label: "보통" },
  { id: "high", label: "높게" },
];
export const BOARD_LABELS: { id: BoardWidth | "normal"; label: string }[] = [
  { id: "narrow", label: "좁게" },
  { id: "normal", label: "보통" },
  { id: "wide", label: "넓게" },
];

/** A card grid's steps: 프로젝트's work cards or 문서's page tiles. */
export type CardSteps = readonly [number, number, number, number];

/** The word for a card width: its step's name, or the number when it is between steps. */
export function cardWidthLabel(width: number | undefined, steps: CardSteps): string {
  const at = steps.indexOf((width ?? steps[1]) as never);
  return at >= 0 ? CARD_STEP_LABELS[at]! : `${width}px`;
}

/** Project pictures' heights (px) and document previews' shapes, per step. */
const PROJECT_PICTURE: Record<PictureHeight | "normal", string> = { none: "0px", low: "88px", normal: "132px", high: "200px" };
const PAGE_SHAPE: Record<PictureHeight | "normal", string> = { none: "3 / 4", low: "4 / 3", normal: "3 / 4", high: "5 / 8" };

/**
 * The style a card grid takes from its view: `--card-w` (the narrowest a card may be; the grid never
 * makes one wider than the pane, and the phone keeps its own — see views.css) and the picture's height.
 */
export function cardGridStyle(view: Pick<HomeView, "cardWidth" | "pictureHeight">, kind: "projects" | "docs"): CSSProperties {
  const style: Record<string, string> = {};
  if (view.cardWidth !== undefined) style["--card-w"] = `${view.cardWidth}px`;
  if (view.pictureHeight) style[kind === "projects" ? "--pic-h" : "--page-shape"] = kind === "projects" ? PROJECT_PICTURE[view.pictureHeight] : PAGE_SHAPE[view.pictureHeight];
  return style as CSSProperties;
}

/** A view with every size back to the layout's own. */
export function withoutSizes(view: HomeView): HomeView {
  const next = { ...view };
  delete next.cardWidth;
  delete next.pictureHeight;
  delete next.boardWidth;
  delete next.columnWidths;
  return next;
}

export const hasSizes = (view: HomeView) => view.cardWidth !== undefined || view.pictureHeight !== undefined || view.boardWidth !== undefined || view.columnWidths !== undefined;

export function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="segmented small view-segments" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" role="radio" aria-checked={value === option.id} className={value === option.id ? "active" : ""} onClick={() => onChange(option.id)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The "크기" popover of a view: what the layout has. Presets in plain words first (the owner's
 * audience reads 작게 · 크게 faster than a number), and for the card width a slider under them for the
 * steps between.
 */
export function SizeMenu({
  view,
  onView,
  cards,
  picture,
  board = false,
  table = false,
}: {
  view: HomeView;
  onView: (view: HomeView) => void;
  /** The grid's steps when the layout shows cards. */
  cards?: CardSteps;
  /** The cards carry a picture ("picture") or a page preview ("page"). */
  picture?: "picture" | "page";
  board?: boolean;
  table?: boolean;
}) {
  const width = view.cardWidth ?? cards?.[1];
  const step = cards ? cards.indexOf(width as never) : -1;
  const set = (patch: Partial<HomeView>) => {
    const next: HomeView = { ...view, ...patch };
    for (const key of Object.keys(patch) as (keyof HomeView)[]) if (patch[key] === undefined) delete next[key];
    onView(next);
  };
  return (
    <>
      {cards ? (
        <>
          <div className="menu-label">카드 폭</div>
          <div className="view-pop-options">
            <Segments label="카드 폭" value={step >= 0 ? String(step) : ""} options={CARD_STEP_LABELS.map((label, index) => ({ id: String(index), label }))} onChange={(index) => set({ cardWidth: Number(index) === 1 ? undefined : cards[Number(index)] })} />
            <label className="slider-row view-range">
              <span>세밀하게</span>
              <input type="range" min={CARD_WIDTH.min} max={CARD_WIDTH.max} step={10} value={width} aria-label="카드 폭 (픽셀)" onChange={(event) => set({ cardWidth: Number(event.target.value) === cards[1] ? undefined : Number(event.target.value) })} />
              <span className="slider-value">{width}px</span>
            </label>
          </div>
        </>
      ) : null}
      {picture ? (
        <>
          <div className="menu-label">{picture === "page" ? "미리보기 높이" : "그림 높이"}</div>
          <div className="view-pop-options">
            <Segments label={picture === "page" ? "미리보기 높이" : "그림 높이"} value={view.pictureHeight ?? "normal"} options={PICTURE_LABELS} onChange={(value) => set({ pictureHeight: value === "normal" ? undefined : value })} />
          </div>
        </>
      ) : null}
      {board ? (
        <>
          <div className="menu-label">열 너비</div>
          <div className="view-pop-options">
            <Segments label="보드 열 너비" value={view.boardWidth ?? "normal"} options={BOARD_LABELS} onChange={(value) => set({ boardWidth: value === "normal" ? undefined : value })} />
          </div>
        </>
      ) : null}
      {table ? <p className="view-pop-note">표의 열 너비는 머리 사이의 선을 끌어 바꿉니다. 선을 두 번 누르면 내용에 맞추고, 머리에서 Alt+←/→로도 바꿉니다.</p> : null}
      {hasSizes(view) ? (
        <div className="view-pop-options">
          <button type="button" className="link small" onClick={() => onView(withoutSizes(view))}>
            기본 크기로
          </button>
        </div>
      ) : null}
    </>
  );
}

// ── Table columns ─────────────────────────────────────────────────────────────────────────────

/** A column without a saved width once the table has fixed ones (a field just shown). */
const NEW_COLUMN = 140;
/** The first column (the name) never goes under this: it stays readable. */
const FIRST_MIN = 120;
/** One Alt+←/→ step. */
export const KEY_STEP = 16;

const clampWidth = (width: number, first: boolean) => Math.round(Math.min(COLUMN_WIDTH.max, Math.max(first ? FIRST_MIN : COLUMN_WIDTH.min, width)));

/** What a cell holds, as wide as it would be on one line (for "fit to content"). */
function naturalWidth(cell: HTMLElement): number {
  const style = getComputedStyle(cell);
  const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  let widest = 0;
  for (const child of cell.children) widest += (child as HTMLElement).scrollWidth || child.getBoundingClientRect().width;
  if (!cell.children.length) {
    const range = document.createRange();
    range.selectNodeContents(cell);
    widest = range.getBoundingClientRect().width;
  }
  return Math.ceil(widest + pad + 2);
}

/**
 * A table's column widths, kept in the view. Without any saved, the table lays itself out as before;
 * the first drag fixes every column at the width it has then (so only the dragged one moves) and the
 * widths are saved ONCE, on release. `ids` are the columns in order, the first one being the name.
 */
export function useColumnSizer({ table, ids, saved, onSave }: { table: RefObject<HTMLTableElement | null>; ids: string[]; saved: Record<string, number> | undefined; onSave: (widths: Record<string, number>) => void }) {
  const [live, setLive] = useState<Record<string, number> | null>(null);
  const widths = live ?? saved ?? null;
  const measureAll = useCallback((): Record<string, number> => {
    const heads = [...(table.current?.tHead?.rows[0]?.cells ?? [])];
    const out: Record<string, number> = {};
    ids.forEach((id, index) => {
      const head = heads[index];
      out[id] = clampWidth(saved?.[id] ?? (head ? head.getBoundingClientRect().width : NEW_COLUMN), index === 0);
    });
    return out;
  }, [table, ids, saved]);
  const widthOf = (id: string) => (widths ? (widths[id] ?? NEW_COLUMN) : undefined);
  const total = widths ? ids.reduce((sum, id) => sum + (widths[id] ?? NEW_COLUMN), 0) : undefined;

  const start = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const first = ids.indexOf(id) === 0;
    const base = measureAll();
    const x0 = event.clientX;
    const from = base[id]!;
    let current = base;
    setLive(base);
    const move = (moved: PointerEvent) => {
      current = { ...current, [id]: clampWidth(from + moved.clientX - x0, first) };
      setLive(current);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      onSave(current);
      setLive(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const fit = (id: string) => {
    const index = ids.indexOf(id);
    const rows = [...(table.current?.rows ?? [])].filter((row) => row.cells.length === ids.length);
    const widest = Math.max(NEW_COLUMN / 2, ...rows.map((row) => naturalWidth(row.cells[index]!)));
    onSave({ ...measureAll(), [id]: clampWidth(widest, index === 0) });
  };

  const keys = (event: ReactKeyboardEvent<HTMLElement>, id: string) => {
    if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    event.stopPropagation();
    const base = measureAll();
    onSave({ ...base, [id]: clampWidth(base[id]! + (event.key === "ArrowLeft" ? -KEY_STEP : KEY_STEP), ids.indexOf(id) === 0) });
  };

  /** The line at a head's right edge. */
  const grip = (id: string, label: string): ReactNode => (
    <span
      className="col-grip"
      role="separator"
      aria-orientation="vertical"
      aria-label={`${label} 열 너비`}
      aria-valuenow={widthOf(id)}
      aria-valuemin={COLUMN_WIDTH.min}
      aria-valuemax={COLUMN_WIDTH.max}
      tabIndex={0}
      title="끌어서 열 너비 바꾸기 · 두 번 누르면 내용에 맞춤 · Alt+←/→"
      onPointerDown={(event) => start(event, id)}
      onDoubleClick={(event) => {
        event.stopPropagation();
        fit(id);
      }}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => keys(event, id)}
    />
  );

  return {
    /** The table has fixed widths (a class and a total width for it). */
    sized: Boolean(widths),
    tableStyle: total !== undefined ? ({ width: `${total}px` } as CSSProperties) : undefined,
    headStyle: (id: string): CSSProperties | undefined => (widths ? { width: `${widthOf(id)}px` } : undefined),
    grip,
    /** Alt+←/→ on a head (its sort button holds the focus). */
    headKeys: keys,
  };
}
