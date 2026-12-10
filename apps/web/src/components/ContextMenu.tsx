import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon.tsx";
import { lookStyle, NEUTRAL_LOOK, useAppearance } from "../appearance.ts";
import { menuItems, moveMenuFocus, restoreSurfaceFocus } from "./controls/menu-navigation.ts";
import { layerOwns } from "./ui/layers.ts";

// Right-click menus (sidebar rows, tabs): groups, submenus, shortcut hints, a red "danger" item.
// Opens at the pointer and stays inside the window; works fully from the keyboard (↑↓ move,
// → opens a submenu, ← closes it, Enter chooses, Esc closes).

/**
 * `leading`: a picture in the icon's place (a bookmark's site icon). `onContext`: the entry has a menu of its
 * own (right-click, or the menu key / Shift+F10 on it) — opened at that point; this menu closes for it.
 */
type EntryExtras = { leading?: ReactNode; onContext?: (x: number, y: number) => void };
export type MenuEntry =
  | ({ kind: "item"; label: string; icon?: IconName; hint?: string; danger?: boolean; disabled?: boolean; disabledReason?: string; checked?: boolean; onSelect: () => void;
      /** (0.6.3) The item a menu leads with (새 프로젝트 만들기): filled in the skin's key colour. */
      accent?: boolean } & EntryExtras)
  | ({ kind: "submenu"; label: string; icon?: IconName; items: MenuEntry[]; disabled?: boolean; disabledReason?: string } & EntryExtras)
  | { kind: "separator" }
  | { kind: "label"; label: string };

export type MenuRequest = { x: number; y: number; title?: string; items: MenuEntry[] };

const entryMenu = (entry: MenuEntry | undefined) => entry && (entry.kind === "item" || entry.kind === "submenu") && !entry.disabled ? entry.onContext : undefined;
const selectable = (entry: MenuEntry) => (entry.kind === "item" || entry.kind === "submenu") && !entry.disabled;

function MenuList({
  items,
  x,
  y,
  title,
  depth,
  flipX,
  onClose,
  onBack,
}: {
  items: MenuEntry[];
  x: number;
  y: number;
  title?: string;
  depth: number;
  /** For a submenu: where its right edge goes when there is no room on the right (the parent's left). */
  flipX?: number;
  onClose: () => void;
  onBack?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const { appTheme } = useAppearance();
  const [position, setPosition] = useState({ left: x, top: y });
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState<{ index: number; x: number; y: number; flipX: number } | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);

  // Keep the menu inside the window (a submenu flips to the left when there is no room).
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    let left = x;
    let top = y;
    if (left + rect.width > window.innerWidth - 6) left = flipX !== undefined ? flipX - rect.width : window.innerWidth - rect.width - 6;
    if (top + rect.height > window.innerHeight - 6) top = Math.max(6, window.innerHeight - rect.height - 6);
    setPosition({ left: Math.max(6, left), top });
  }, [x, y, flipX]);

  useLayoutEffect(() => {
    if (ref.current) (menuItems(ref.current)[0] ?? ref.current).focus({ preventScroll: true });
    return () => window.clearTimeout(hoverTimer.current);
  }, []);

  const openSubmenu = (index: number) => {
    // By the entry's own index (separators and labels count in `items`, not among the buttons).
    const row = ref.current?.querySelector<HTMLElement>(`[data-menu-index="${index}"]`);
    const entry = items[index];
    if (!row || !entry || entry.kind !== "submenu" || entry.disabled) return;
    const rect = row.getBoundingClientRect();
    const menu = ref.current?.getBoundingClientRect();
    setOpen({ index, x: rect.right - 4, y: rect.top - 6, flipX: (menu?.left ?? rect.left) + 4 });
  };

  const choose = (index: number) => {
    const entry = items[index];
    if (!entry || !selectable(entry)) return;
    if (entry.kind === "submenu") return openSubmenu(index);
    if (entry.kind === "item") {
      onClose();
      entry.onSelect();
    }
  };

  return (
    <>
      <div
        ref={ref}
        role="menu"
        aria-label={title ?? "작업 메뉴"}
        tabIndex={-1}
        className="context-menu look-scope"
        data-theme={appTheme}
        style={{ ...lookStyle(NEUTRAL_LOOK[appTheme]), left: position.left, top: position.top }}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || open) return;
          if (moveMenuFocus(event.currentTarget, event.key)) { /* shared menu navigation */ }
          else if (event.key === "ArrowRight" && active >= 0 && items[active]?.kind === "submenu") openSubmenu(active);
          else if (event.key === "ArrowLeft" && onBack) onBack();
          else if ((event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) && active >= 0 && entryMenu(items[active])) {
            const row = ref.current?.querySelector<HTMLElement>(`[data-menu-index="${active}"]`)?.getBoundingClientRect();
            entryMenu(items[active])!(row?.left ?? x, row?.bottom ?? y);
          }
          else if (event.key === "Enter" || event.key === " ") {
            if (active >= 0) choose(active);
          } else if (event.key === "Escape") onClose();
          else if (event.key === "Tab") { onClose(); return; }
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {title ? <div className="context-menu-title">{title}</div> : null}
        {items.map((entry, index) => {
          if (entry.kind === "separator") return <div key={index} className="context-menu-separator" role="separator" />;
          if (entry.kind === "label") return <div key={index} className="context-menu-label">{entry.label}</div>;
          const isSubmenu = entry.kind === "submenu";
          const reasonId = `${menuId}-${index}-reason`;
          return (
            <button
              key={index}
              type="button"
              role={entry.kind === "item" && entry.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
              aria-checked={entry.kind === "item" ? entry.checked : undefined}
              aria-disabled={entry.disabled || undefined}
              aria-describedby={entry.disabled ? reasonId : undefined}
              tabIndex={-1}
              data-menu-item=""
              data-menu-index={index}
              aria-haspopup={isSubmenu ? "menu" : undefined}
              aria-expanded={isSubmenu ? open?.index === index : undefined}
              className={`context-menu-item${active === index ? " active" : ""}${entry.kind === "item" && entry.danger ? " danger" : ""}${entry.kind === "item" && entry.accent ? " accent" : ""}`}
              onFocus={() => setActive(index)}
              onPointerEnter={() => {
                setActive(index);
                window.clearTimeout(hoverTimer.current);
                if (isSubmenu) hoverTimer.current = window.setTimeout(() => openSubmenu(index), 120);
                else setOpen(null);
              }}
              onClick={() => choose(index)}
              onContextMenu={entry.onContext && !entry.disabled ? (event) => { event.preventDefault(); event.stopPropagation(); entry.onContext!(event.clientX, event.clientY); } : undefined}
            >
              <span className="context-menu-icon">{entry.leading ? entry.leading : entry.icon ? <Icon name={entry.icon} size={16} /> : entry.kind === "item" && entry.checked ? <Icon name="check" size={16} /> : null}</span>
              <span className="context-menu-text">{entry.label}{entry.disabled ? <small className="menu-disabled-reason" id={reasonId}>{entry.disabledReason ?? "지금은 사용할 수 없습니다."}</small> : null}</span>
              {entry.kind === "item" && entry.checked && entry.icon ? <Icon name="check" size={14} /> : null}
              {entry.kind === "item" && entry.hint ? <span className="context-menu-hint">{entry.hint}</span> : null}
              {isSubmenu ? <Icon name="chevronRight" size={14} className="context-menu-more" /> : null}
            </button>
          );
        })}
      </div>
      {open && items[open.index]?.kind === "submenu" ? (
        <MenuList
          key={open.index}
          items={(items[open.index] as Extract<MenuEntry, { kind: "submenu" }>).items}
          x={open.x}
          y={open.y}
          flipX={open.flipX}
          depth={depth + 1}
          onClose={onClose}
          onBack={() => {
            setOpen(null);
            ref.current?.querySelector<HTMLElement>(`[data-menu-index="${open.index}"]`)?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}

/** A right-click menu at the pointer; closes on choice, Esc, a click elsewhere, scroll or resize. */
export function ContextMenu({ request, onClose }: { request: MenuRequest; onClose: () => void }) {
  const layer = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const close = () => {
    restoreSurfaceFocus(opener.current, layer.current);
    closeRef.current();
  };
  useEffect(() => {
    const surface = layer.current;
    const onPointer = (event: PointerEvent) => {
      if (layerOwns(event)) return;
      if (!(event.target as HTMLElement).closest(".context-menu")) close();
    };
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      restoreSurfaceFocus(opener.current, surface);
    };
  }, []);
  return (
    <div className="context-menu-layer" ref={layer}>
      <MenuList items={request.items} x={request.x} y={request.y} title={request.title} depth={0} onClose={close} />
    </div>
  );
}
