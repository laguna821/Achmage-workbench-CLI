import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";

const OPEN_AFTER = 210;
const CLOSE_AFTER = 320;
const FINE = "(hover: hover) and (pointer: fine)";
const LAYERS = 'dialog[open], [role="menu"], .palette-backdrop, .popover';
type Mode = "closed" | "peek" | "pinned";
type Panel = "menu" | "list";

/** The mode, panel and hover timers belong to this window. They never write preferences. */
export function useFoldingSidebar(enabled: boolean, hover: boolean, overlay: boolean) {
  const [mode, setMode] = useState<Mode>("closed");
  const [panel, setPanel] = useState<Panel>("menu");
  const [listVisited, setListVisited] = useState(false);
  const dock = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const id = useId();
  const enter = useRef(0);
  const leave = useRef(0);
  const pauseHover = useRef(false);
  const visible = enabled && mode !== "closed";
  const clear = useCallback(() => { clearTimeout(enter.current); clearTimeout(leave.current); }, []);
  const close = useCallback(() => {
    clear();
    const target = dock.current;
    if (target?.contains(document.activeElement)) opener.current?.focus({ preventScroll: true });
    pauseHover.current = Boolean(target?.matches(":hover"));
    setMode("closed");
  }, [clear]);

  useEffect(() => {
    if (!enabled) close();
    return clear;
  }, [enabled, hover, mode, panel, clear, close]);

  useEffect(() => {
    if (!visible || (mode !== "peek" && !overlay)) return;
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== "Escape" || document.querySelector(LAYERS)) return;
      if (dock.current?.contains(document.activeElement) || document.activeElement === opener.current) event.preventDefault();
      close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [visible, mode, overlay, close]);

  const focusRail = (place?: string) => window.requestAnimationFrame(() => {
    const key = place && dock.current?.querySelector<HTMLButtonElement>(`.rail-key[data-rail="${place}"]`);
    (key || dock.current?.querySelector<HTMLButtonElement>('.rail-key[tabindex="0"]'))?.focus({ preventScroll: true });
  });
  const dismissAfterLeaving = () => {
    clearTimeout(leave.current);
    if (mode !== "peek" || !hover) return;
    leave.current = window.setTimeout(() => {
      const target = dock.current;
      if (target && !target.matches(":hover") && !target.contains(document.activeElement) && !document.querySelector(LAYERS)) close();
    }, CLOSE_AFTER);
  };
  const pointerEnter = (event: PointerEvent<HTMLDivElement>) => {
    clear();
    if (!enabled || visible || !hover || pauseHover.current || event.pointerType === "touch" || event.buttons ||
      !window.matchMedia(FINE).matches || document.querySelector(LAYERS)) return;
    enter.current = window.setTimeout(() => {
      if (!dock.current?.matches(":hover") || document.querySelector(LAYERS)) return;
      setPanel("menu");
      setMode("peek");
    }, OPEN_AFTER);
  };
  const pointerLeave = () => {
    clearTimeout(enter.current);
    pauseHover.current = false;
    dismissAfterLeaving();
  };
  const list = (pin: boolean) => {
    clear();
    setListVisited(true);
    setPanel("list");
    setMode((current) => pin || current === "pinned" ? "pinned" : "peek");
  };
  return {
    id, dock, opener, mode, panel, visible, listVisited, close, list, pointerEnter, pointerLeave,
    focusIn: clear, focusOut: dismissAfterLeaving,
    toggle(keyboard: boolean) {
      if (visible) close();
      else {
        clear();
        setPanel("menu");
        setMode("pinned");
        if (keyboard) focusRail();
      }
    },
    pin() {
      // On a narrow window a selection closes the overlay either way.
      if (mode === "pinned") setMode("peek");
      else { clear(); setMode("pinned"); }
    },
    back(place?: string) {
      clear();
      setPanel("menu");
      focusRail(place);
    },
  };
}

/** Observe the available body, not the working pane whose width changes while the panel animates. */
export function useNavBodyWidth(body: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [width, setWidth] = useState(() => window.innerWidth);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || !enabled) return;
    const read = () => setWidth(node.clientWidth || window.innerWidth);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(read) : null;
    observer?.observe(node);
    if (!observer) window.addEventListener("resize", read);
    read();
    return () => { observer?.disconnect(); window.removeEventListener("resize", read); };
  }, [body, enabled]);
  return width;
}
