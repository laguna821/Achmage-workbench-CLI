import { useSyncExternalStore } from "react";

// 0.5.7 (qol-tabs): the terminals' text size, Ctrl + / − / 0 (or Ctrl + wheel) in a terminal tab. One size for every
// terminal on this device (as a terminal app has), kept across reloads; every open terminal follows a change.

export const TERMINAL_FONT = { min: 10, max: 24, initial: 14 } as const;
const KEY = "workbench.terminalFontSize";
const listeners = new Set<() => void>();

export function readTerminalFontSize(): number {
  try {
    const value = Number(localStorage.getItem(KEY));
    return Number.isInteger(value) && value >= TERMINAL_FONT.min && value <= TERMINAL_FONT.max ? value : TERMINAL_FONT.initial;
  } catch { return TERMINAL_FONT.initial; }
}

export function keepTerminalFontSize(size: number) {
  const next = Math.min(TERMINAL_FONT.max, Math.max(TERMINAL_FONT.min, Math.round(size)));
  try {
    if (next === TERMINAL_FONT.initial) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(next));
  } catch { /* storage off: the size holds until the window closes */ }
  listeners.forEach((listener) => listener());
}

/** A step of the keys: 1 larger, -1 smaller, 0 back to the first size. */
export const stepTerminalFontSize = (size: number, step: 1 | -1 | 0) => step === 0 ? TERMINAL_FONT.initial : Math.min(TERMINAL_FONT.max, Math.max(TERMINAL_FONT.min, size + step));

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useTerminalFontSize = () => useSyncExternalStore(subscribe, readTerminalFontSize, () => TERMINAL_FONT.initial);
