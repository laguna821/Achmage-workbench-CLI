import { useEffect, useState } from "react";
import { CARD_LINK_KEY } from "@workbench/contracts";

// 0.5.8 54c — 「화면에서 열기」: a messenger card's link opens the phone screen at `#card=<id>`. The page reads it once,
// takes it out of the address (a reload does not jump again), opens 지금 and, once that card is drawn, scrolls to it and
// marks it. Nothing is decided by opening; a card that is no longer open is simply not found (지금 says what waits now).

let pending: string | null = null;
/** The card the last link named, once reached: 지금 keeps it unfolded while it waits (a remount must not fold it away). */
let reached: string | null = null;
/** 지금s that wait for a link (a tab already open when the link came in: a hash change, no new load). */
const listeners = new Set<() => void>();

/** Reads `#card=` from an address; null when it is not one. */
export function cardLinkOf(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const value = params.get(CARD_LINK_KEY);
  return value && value.length <= 400 ? value : null;
}

/** Called once when the page starts: the card the address names, kept until 지금 shows it. */
export function takeCardLink(): string | null {
  if (typeof window === "undefined") return null;
  const found = cardLinkOf(window.location.hash);
  if (found) {
    pending = found;
    for (const listener of [...listeners]) listener();
    try { window.history.replaceState(null, "", window.location.pathname + window.location.search); } catch { /* the address stays */ }
  }
  return pending;
}

export const pendingCardLink = () => pending;
/** The card a link names now or named last (null: none). */
export const linkedCard = () => pending ?? reached;

/** In 지금: when the linked card is drawn, scroll to it and mark it (once). `ids`: the cards shown now. */
export function useCardLinkTarget(ids: string[]) {
  const [bump, setBump] = useState(0);
  useEffect(() => { const listener = () => setBump((value) => value + 1); listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
  const key = `${ids.join("\n")}#${bump}`;
  useEffect(() => {
    if (!pending || !ids.includes(pending)) return;
    const target = pending;
    const frame = window.requestAnimationFrame(() => {
      const element = Array.from(document.querySelectorAll<HTMLElement>(".person-card[data-card]")).find((entry) => entry.dataset.card === target);
      if (!element) return;
      pending = null;
      reached = target;
      element.classList.add("phone-card-target");
      element.scrollIntoView?.({ block: "start" });
      // Review F8: the card's heading takes the focus — never a choice (a link must not land on 승인 or 범위에 추가).
      const heading = element.querySelector<HTMLElement>(".person-card-headline") ?? element;
      if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus?.({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/** Tests. */
export const forgetCardLink = () => { pending = null; reached = null; };
