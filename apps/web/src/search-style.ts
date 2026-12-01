import { useEffect, useState } from "react";
import type { SearchStyle } from "@workbench/contracts";

// 0.5.7: the search style (빠르게 찾기 / 꼼꼼히 찾기), kept per device (this window's local storage),
// shared by the palette's switch and Settings › 일반 › 찾기. Default: the Fast Find style.

const KEY = "workbench.searchStyle";
const EVENT = "workbench-search-style";

export function readSearchStyle(): SearchStyle {
  try { return globalThis.localStorage?.getItem(KEY) === "relevance" ? "relevance" : "fast"; } catch { return "fast"; }
}

export function writeSearchStyle(style: SearchStyle) {
  try { globalThis.localStorage?.setItem(KEY, style); } catch { /* private mode: this window only */ }
  globalThis.dispatchEvent?.(new CustomEvent(EVENT, { detail: style }));
}

/** The style and its setter; every user of it follows a change made elsewhere in this window. */
export function useSearchStyle(): [SearchStyle, (style: SearchStyle) => void] {
  const [style, setStyle] = useState<SearchStyle>(readSearchStyle);
  useEffect(() => {
    const follow = () => setStyle(readSearchStyle());
    globalThis.addEventListener?.(EVENT, follow);
    globalThis.addEventListener?.("storage", follow);
    return () => { globalThis.removeEventListener?.(EVENT, follow); globalThis.removeEventListener?.("storage", follow); };
  }, []);
  return [style, (next) => { setStyle(next); writeSearchStyle(next); }];
}
