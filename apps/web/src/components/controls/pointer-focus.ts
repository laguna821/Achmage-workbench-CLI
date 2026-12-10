import { useEffect, type RefObject } from "react";

// A reading region that takes the focus (the conversation and its 원문: tabIndex 0, so ↑↓ PgUp PgDn scroll it) draws
// its focus ring only when the person came to it with the keyboard. A click inside it focuses it too, silently; the
// browser may later count that focus as visible — a key pressed, the window left and come back to, a menu that gives
// the focus back — and the whole conversation got a frame in the accent colour (0.6.2 A1). Such a focus is marked
// `data-pointer-focus`, and the style sheet draws no ring for it (styles/hig-chat.css).

/** What the person used last: the pointer (mouse, pen, finger) or a key. Nothing yet: the pointer (no ring unasked). */
let lastInput: "pointer" | "key" = "pointer";
/** Counts inputs, so a focus can tell whether anything was pressed in the page since the window was left. */
let inputs = 0;
let watching = false;
const MODIFIERS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "OS", "Super", "Hyper", "CapsLock", "Fn"]);

function watchInput() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.addEventListener("pointerdown", () => { lastInput = "pointer"; inputs += 1; }, true);
  // A modifier alone moves nothing (Alt of Alt+Tab, Ctrl before a click).
  window.addEventListener("keydown", (event) => { if (!MODIFIERS.has(event.key)) { lastInput = "key"; inputs += 1; } }, true);
}

/** Marks the element's focus that did not come from the keyboard (`data-pointer-focus`); returns the cleanup. */
export function quietPointerFocus(element: HTMLElement): () => void {
  watchInput();
  /** The input count when the window was left while this element had the focus. */
  let leftAt: number | null = null;
  const focus = () => {
    // The window came back and nothing was pressed in the page since: the focus is as it was (its mark kept).
    const back = leftAt !== null && leftAt === inputs;
    leftAt = null;
    if (back) return;
    // Tab, or a key that moved the focus (a menu closed with Esc gives it back): the ring. A click, or the focus given
    // back after a menu chosen with the pointer: none.
    if (lastInput === "pointer") element.setAttribute("data-pointer-focus", "");
    else element.removeAttribute("data-pointer-focus");
  };
  const blur = () => {
    // Leaving the window takes the focus from the page as well: the mark stays for its return.
    if (typeof document.hasFocus === "function" && !document.hasFocus()) { leftAt = inputs; return; }
    leftAt = null;
    element.removeAttribute("data-pointer-focus");
  };
  // A press inside it while it has the focus already (reached with Tab, then clicked): the pointer took over.
  const press = () => { if (element.ownerDocument.activeElement === element) element.setAttribute("data-pointer-focus", ""); };
  element.addEventListener("focus", focus);
  element.addEventListener("blur", blur);
  element.addEventListener("pointerdown", press);
  if (element.ownerDocument.activeElement === element) focus();
  return () => {
    element.removeEventListener("focus", focus);
    element.removeEventListener("blur", blur);
    element.removeEventListener("pointerdown", press);
  };
}

/** `quietPointerFocus` for the element a ref holds (mounted once). */
export function useQuietPointerFocus(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    return element ? quietPointerFocus(element) : undefined;
  }, [ref]);
}
